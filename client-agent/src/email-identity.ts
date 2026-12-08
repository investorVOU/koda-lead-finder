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
  if (!/^[^\s<>(),;:]+@[^\s<>(),;:]+$/.test(address) || !z.string().email().safeParse(address).success) throw new Error("A single valid email address is required");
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
export class SenderIdentityError extends Error {}
export async function checkProviderSender(c: Config, provider: EmailProvider, access?: string) {
  senderIdentity(c, provider); // Syntax only; provider APIs enforce their own sender requirements.
  if (provider === "gmail") {
    const profile = await apiJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: {Authorization: `Bearer ${access}`} });
    return {detail: "Gmail API connection verified.", mailboxHash: hash(mailbox(profile.emailAddress))};
  }
  if (provider === "resend") {
    const response = await fetch("https://api.resend.com/domains?limit=1", {headers: {Authorization: `Bearer ${c.integrations.RESEND_API_KEY}`}, signal: AbortSignal.timeout(15000)});
    if (response.status === 403) return {detail: "Domain inspection unavailable for a send-only key. Use the owner test email to verify sending."};
    if (!response.ok) throw new Error("Resend API connection failed");
    return {detail: "Resend API connection verified."};
  }
  if (provider === "brevo") {
    await apiJson("https://api.brevo.com/v3/account", {headers: {"api-key": c.integrations.BREVO_API_KEY!}});
    return {detail: "Brevo API connection verified."};
  }
  return {detail: "SMTP authentication is tested independently. Incoming replies require a connected inbox or gateway."};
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
  return { mode, ready, detail: ready ? "Authenticated inbound monitoring matches this Reply-To mailbox." : "Automatic reply monitoring is not verified for this Reply-To. Connect the matching mailbox/gateway to process replies automatically. Sending is configured independently." };
}
