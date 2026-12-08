import { z } from "zod";
import type { Config, Profile, Settings } from "./config.js";
import { addressHash } from "./security.js";
import type { Db } from "./db.js";
import { senderIdentity } from "./email-identity.js";
import { normalizePhone } from "./phones.js";
import { providerStatus } from "./providers.js";

export type Eligibility = { allowed: boolean; reason: string; retryable?: boolean };
const no = (reason: string, retryable = false): Eligibility => ({ allowed: false, reason, retryable });

// Contact readiness is deliberately independent of location, consent records and
// provider policy attestations. DNS results do not prove that a mailbox exists.
export async function contactPolicy(
  db: Db, c: Config, _s: Settings, lead: any, contact: any,
  evidence?: { suppressed: boolean },
): Promise<Eligibility> {
  if (!contact || !lead) return no("Recipient or business missing");
  if (lead.stage === "Suppressed") return no("Business suppressed");
  if (contact.channel === "email") {
    if (!z.email().safeParse(contact.address).success) return no("Invalid recipient email");
    if (!contact.validation?.syntax || !contact.validation?.domainValid || contact.validation?.mxStatus !== "mx_present")
      return no("Valid syntax, domain and MX records required; mailbox existence remains unverified");
    if (!contact.validated_at || Date.now() - new Date(contact.validated_at).getTime() > 7 * 86400000)
      return no("DNS validation needs refreshing");
  } else if (["whatsapp", "phone"].includes(contact.channel)) {
    if (!normalizePhone(contact.address)) return no("Invalid international recipient phone number");
  } else return no("Unsupported communication channel");
  const suppressed = evidence ? evidence.suppressed : (await db.query(
    "SELECT 1 FROM suppressions WHERE address_hash=$1", [addressHash(contact.address, c.ENCRYPTION_KEY)],
  )).rows.length > 0;
  if (suppressed) return no("Recipient permanently suppressed");
  return { allowed: true, reason: "Recipient validation and suppression checks pass" };
}

export async function eligible(
  db: Db, c: Config, s: Settings, _p: Profile, lead: any, contact: any,
  message: any, _body: string, _now = new Date(),
): Promise<Eligibility> {
  const recipient = await contactPolicy(db, c, s, lead, contact);
  if (!recipient.allowed) return recipient;
  if (c.integrations.OUTBOUND_HARD_DISABLED === "true" || s.operation.emergencyStop)
    return no("Emergency stop active");
  if (c.OUTBOUND_ENABLED !== "true" || c.DRY_RUN === "true" ||
      (s.operation.overrideEnvironment && (!s.operation.outboundEnabled || s.operation.dryRun)))
    return no("Live outbound is disabled", true);
  if (!s.activated || s.paused || (s.mode === "research" && !message.mode))
    return no("Agent is paused or not activated", true);
  if (lead.takeover) return no("Business paused for human takeover", true);
  if ((contact.channel === "email" && s.emailPaused) || (contact.channel === "whatsapp" && s.whatsappPaused))
    return no("Channel paused", true);
  if (!["email", "whatsapp"].includes(contact.channel)) return no("Unsupported channel");
  const provider = contact.channel === "email" ? s.emailProvider : "whatsapp";
  if (!providerStatus(c, s)[provider]) return no("Selected provider is not configured");
  if (contact.channel === "email") {
    let sender: ReturnType<typeof senderIdentity>;
    try { sender = senderIdentity(c, s.emailProvider); }
    catch { return no("Configure a valid provider From and Reply-To identity"); }
    if ((await db.query("SELECT 1 FROM suppressions WHERE address_hash=ANY($1::text[])",
      [[sender.address, sender.replyAddress].map(address => addressHash(address, c.ENCRYPTION_KEY))])).rows.length)
      return no("Sender suppressed");
  }
  // Retain submission deduplication: uncertain external outcomes must never
  // result in automatic duplicate messages when leases recover.
  if (message.kind === "initial") {
    const previous = await db.query(
      "SELECT 1 FROM messages WHERE (business_id=$1 OR contact_id=$3 OR cc ? $4 OR bcc ? $4) AND direction='outbound' AND kind='initial' AND (status IN ('sent','sending','uncertain') OR external_opened_at IS NOT NULL) AND id<>$2",
      [lead.id, message.id, contact.id, contact.address],
    );
    if (previous.rows.length) return no("Business has already received initial outreach");
  }
  if (message.kind === "followup" && lead.last_inbound_at) return no("Follow-ups cancelled after reply");
  return { allowed: true, reason: "Operational sending checks pass" };
}

export async function suppressBusiness(db: Db, config: Config, businessId: string, reason: string) {
  const contacts = (await db.query("SELECT address FROM contacts WHERE business_id=$1", [businessId])).rows;
  for (const c of contacts) await db.query(
    "INSERT INTO suppressions(address_hash,reason) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [addressHash(c.address, config.ENCRYPTION_KEY), reason],
  );
  await db.query("UPDATE businesses SET stage='Suppressed',takeover=true WHERE id=$1", [businessId]);
  await db.query("UPDATE followups SET status='cancelled' WHERE business_id=$1 AND status IN ('pending','prepared')", [businessId]);
  await db.query("UPDATE messages SET status='cancelled',blocked_reason=$2 WHERE business_id=$1 AND direction='outbound' AND status IN ('draft','queued')", [businessId, reason]);
}
