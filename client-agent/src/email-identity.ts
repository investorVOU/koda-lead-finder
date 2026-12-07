import { z } from "zod";
import type { Config, Settings } from "./config.js";
import type { Db } from "./db.js";
import { apiJson } from "./network.js";
import { hash } from "./security.js";
export const emailProviders = ["resend", "gmail", "brevo", "smtp"] as const;
export type EmailProvider = typeof emailProviders[number];
export const isEmailProvider = (value: string): value is EmailProvider => emailProviders.includes(value as EmailProvider);
export function mailbox(value: string, displayName = false) {
  if (!value || /[\r\n\0]/.test(value)) throw new Error("A single valid email address is required");
  const match = displayName ? value.trim().match(/^(?:"[^"]*"|[^<>,;@]*)\s*<([^<>]+)>$/) : null;
  const address = (match?.[1] ?? value).trim().toLowerCase();
  if (!/^[^\s<>(),;:]+@[^\s<>(),;:]+$/.test(address) || !z.string().email().safeParse(address)) throw new Error("A single valid email address is required");
  return address;
}
// Pin the legacy environment identity once, before a provider switch. No secrets
// are copied into the cursor; existing encrypted provider rows remain untouched.
export async function legacyEmailOwner(db: Db, selected: EmailProvider) {
  const old = (await db.query("SELECT value FROM cursors WHERE key='email-legacy-owner'")).rows[0]?.value;
  if (isEmailProvider(old?.provider ?? "")) return old.provider as EmailProvider;
  await db.query("INSERT INTO cursors(key,value) VALUES('email-legacy-owner',$1) ON CONFLICT DO NOTHING", [JSON.stringify({ provider: selected })]);
  return (await db.query("SELECT value FROM cursors WHERE key='email-legacy-owner'")).rows[0].value.provider as EmailProvider;
}
export function emailField(values: Record<string, string | null>, env: Config["integrations"], provider: EmailProvider, suffix: string, owner: EmailProvider) {
  const key = `${provider.toUpperCase()}_${suffix}`;
  const legacy = suffix === "FROM" ? "EMAIL_FROM" : suffix === "REPLY_TO" ? "EMAIL_REPLY_TO" : suffix === "INBOUND_WEBHOOK_SECRET" ? "INBOUND_WEBHOOK_SECRET" : "";
  if (Object.hasOwn(values, key)) return { value: values[key] ?? undefined, source: values[key] === null ? "cleared" : "database" };
  if (legacy && Object.hasOwn(values, legacy)) return { value: values[legacy] ?? undefined, source: "legacy database" };
  if (env[key]) return { value: env[key], source: "environment" };
  const legacyOwner = suffix === "INBOUND_WEBHOOK_SECRET" && owner === "resend" ? "smtp" : owner;
  if (legacy && provider === legacyOwner && env[legacy]) return { value: env[legacy], source: "legacy environment" };
  return { value: undefined, source: "missing" };
}
export function senderIdentity(c: Config, provider: EmailProvider) {
  const prefix = provider.toUpperCase();
  const alias = c.integrations.EMAIL_IDENTITY_PROVIDER;
  const legacy = alias ? alias === provider : (c.integrations.EMAIL_LEGACY_PROVIDER ?? "resend") === provider;
  const from = c.integrations[`${prefix}_FROM`] ?? (legacy ? c.integrations.EMAIL_FROM : undefined) ?? "";
  const replyTo = c.integrations[`${prefix}_REPLY_TO`] ?? (legacy ? c.integrations.EMAIL_REPLY_TO : undefined) ?? "";
  return { from, replyTo, address: mailbox(from, true), replyAddress: mailbox(replyTo) };
}
export function senderApproval(c: Config, s: Settings) {
  const configured = c.integrations[`${s.emailProvider.toUpperCase()}_SENDER_VERIFIED`];
  const legacy = !c.integrations.EMAIL_LEGACY_PROVIDER || c.integrations.EMAIL_LEGACY_PROVIDER === s.emailProvider;
  return configured === "true" || (configured === undefined && legacy && s.senderVerified);
}
export class SenderIdentityError extends Error {}
export async function checkProviderSender(c: Config, provider: EmailProvider, access?: string) {
  const identity = senderIdentity(c, provider);
  if (provider === "gmail") {
    const headers = { Authorization: `Bearer ${access}` };
    const profile = await apiJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers });
    const primary = mailbox(profile.emailAddress);
    if (identity.address !== primary) {
      const aliases = await apiJson("https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs", { headers });
      if (!aliases.sendAs?.some((a: any) => a.sendAsEmail?.toLowerCase() === identity.address && a.verificationStatus === "accepted"))
        throw new SenderIdentityError("Gmail From must be the connected account or an accepted Send As alias. Reconnect Gmail with settings scope to inspect aliases.");
    }
    return { detail: "Gmail account and authorized From verified.", mailboxHash: hash(primary) };
  }
  if (provider === "resend") {
    const response = await fetch("https://api.resend.com/domains?limit=100", { headers: { Authorization: `Bearer ${c.integrations.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15000) });
    if (response.status === 403) return { detail: "Domain inspection unavailable for this key. Resend enforces From authorization on submission; use the owner test email to verify a send-only key." };
    if (!response.ok) throw new Error("Resend domain check failed");
    let data = await response.json() as any;
    const domain = identity.address.split("@")[1];
    let found = data.data?.find((d: any) => d.name === domain);
    for (let page=0; !found && data.has_more && page<10; page++) {
      data = await apiJson(`https://api.resend.com/domains?limit=100&after=${encodeURIComponent(data.data.at(-1).id)}`, { headers: { Authorization: `Bearer ${c.integrations.RESEND_API_KEY}` } });
      found = data.data?.find((d: any) => d.name === domain);
    }
    if (!found || found.status !== "verified" || found.capabilities?.sending === "disabled") throw new SenderIdentityError("Resend From must use a verified sending domain in this Resend account.");
    return { detail: "Resend From domain verified. Receiving is configured independently." };
  }
  if (provider === "brevo") {
    const data = await apiJson("https://api.brevo.com/v3/senders", { headers: { "api-key": c.integrations.BREVO_API_KEY! } });
    if (!data.senders?.some((sender: any) => sender.email?.toLowerCase() === identity.address && sender.active === true)) throw new SenderIdentityError("Brevo From must be an active verified sender in this Brevo account.");
    return { detail: "Brevo active sender verified. Incoming replies require a separately monitored mailbox or gateway." };
  }
  return { detail: "SMTP authentication does not prove From authorization. Confirm your host permits this sender and test delivery to your verified owner mailbox." };
}
export async function replyMonitoring(db: Db, c: Config, s: Settings, provider: EmailProvider = s.emailProvider) {
  const legacy = !c.integrations.EMAIL_LEGACY_PROVIDER || c.integrations.EMAIL_LEGACY_PROVIDER === provider;
  const mode = c.integrations[`${provider.toUpperCase()}_REPLY_MONITOR`] ?? (legacy && s.monitoredMailbox ? "manual" : provider === "gmail" ? "gmail" : "none");
  if (mode === "manual") return { mode, ready: true, detail: "Owner-confirmed manual mailbox monitoring; automatic incoming processing is not implied." };
  let target: string;
  try { target = hash(senderIdentity(c, provider).replyAddress); } catch { return { mode, ready: false, detail: "Configure this provider's Reply-To mailbox." }; }
  const key = mode === "gmail" ? "gmail-mailbox" : `email-inbound:${mode === "resend" ? "resend" : provider}`;
  const value = (await db.query("SELECT value FROM cursors WHERE key=$1", [key])).rows[0]?.value;
  const credential = mode === "gmail" ? c.integrations.GMAIL_REFRESH_TOKEN : mode === "resend" ? c.integrations.RESEND_WEBHOOK_SECRET : c.integrations[`${provider.toUpperCase()}_INBOUND_WEBHOOK_SECRET`];
  const ready = !!credential && value?.mailboxHash === target && (mode === "gmail" ? Date.parse(value?.at) > Date.now()-86400000 : value?.credentialHash === hash(credential));
  return { mode, ready, detail: ready ? "Authenticated inbound monitoring matches this Reply-To mailbox." : "Automatic reply monitoring is not verified for this Reply-To. Connect the matching mailbox/gateway or explicitly confirm manual monitoring." };
}
