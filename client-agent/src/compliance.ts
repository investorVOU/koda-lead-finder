import type { Config, Profile, Settings } from "./config.js";
import { addressHash, hash } from "./security.js";
import type { Db } from "./db.js";
import { senderApproval, replyMonitoring } from "./email-identity.js";

export function withinHours(timezone: string | null, s: Settings, now = new Date()) {
  if (!timezone) return false;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      hourCycle: "h23",
      weekday: "short",
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      parts.find((p) => p.type === "weekday")?.value ?? "",
    );
    return (
      s.businessHours.weekdays.includes(weekday) &&
      hour >= s.businessHours.start &&
      hour < s.businessHours.end
    );
  } catch {
    return false;
  }
}
export type Eligibility = { allowed: boolean; reason: string; retryable?: boolean };
const no = (reason: string, retryable = false): Eligibility => ({
  allowed: false,
  reason,
  retryable,
});
export async function contactPolicy(
  db: Db,
  c: Config,
  s: Settings,
  lead: any,
  contact: any,
  evidence?: { suppressed: boolean; consent: any },
): Promise<Eligibility> {
  if (["Suppressed", "Lost"].includes(lead.stage)) return no("Business is closed or suppressed");
  if (evidence ? evidence.suppressed :
    (
      await db.query("SELECT 1 FROM suppressions WHERE address_hash=$1", [
        addressHash(contact.address, c.ENCRYPTION_KEY),
      ])
    ).rows.length
  )
    return no("Recipient permanently suppressed");
  const policy = s.countryPolicies[lead.country];
  if (!policy?.enabled || policy.reviewNote.length < 10)
    return no("Country policy requires owner review");
  const consent = evidence ? evidence.consent : (
    await db.query(
      "SELECT * FROM consent WHERE contact_id=$1 ORDER BY recorded_at DESC,id DESC LIMIT 1",
      [contact.id],
    )
  ).rows[0];
  if (
    !consent ||
    consent.basis === "revoked" ||
    (consent.expires_at && new Date(consent.expires_at) <= new Date())
  )
    return no("No current documented eligibility evidence");
  if (!consent.evidence || !consent.evidence_url) return no("Eligibility evidence incomplete");
  if (policy.basis === "explicit_opt_in" && consent.basis !== "explicit_opt_in")
    return no("Country policy requires explicit opt-in");
  if (contact.channel === "email") {
    if (
      !contact.validation?.syntax ||
      !contact.validation?.domainValid ||
      contact.validation?.mxStatus !== "mx_present"
    )
      return no(
        "Valid syntax, domain and MX records required; mailbox existence remains unverified",
      );
    if (
      !contact.validated_at ||
      Date.now() - new Date(contact.validated_at).getTime() > 7 * 86400000
    )
      return no("DNS validation needs refreshing");
    if (
      ["resend", "brevo", "gmail"].includes(s.emailProvider) &&
      consent.basis !== "explicit_opt_in"
    )
      return no(`${s.emailProvider} integration is restricted to documented opt-in communication`);
    if (
      consent.basis !== "explicit_opt_in" &&
      (!contact.public_business ||
        !s.providerAllowsBusinessOutreach ||
        !/^https:\/\//.test(s.providerPolicyUrl))
    )
      return no("Reviewed business-contact basis and explicit provider permission required");
  } else if (contact.channel === "whatsapp" && consent.basis !== "explicit_opt_in")
    return no("WhatsApp requires opt-in");
  if (lead.contacted_channel && lead.contacted_channel !== contact.channel)
    return no("Cross-channel pursuit disabled");
  return {
    allowed: true,
    reason:
      "Documented contact basis meets configured provider and country policy; operational sending gates still apply",
  };
}
export async function eligible(
  db: Db,
  c: Config,
  s: Settings,
  p: Profile,
  lead: any,
  contact: any,
  message: any,
  body: string,
  now = new Date(),
): Promise<Eligibility> {
  const policyDecision = await contactPolicy(db, c, s, lead, contact);
  if (!policyDecision.allowed) return policyDecision;
  if (s.operation.emergencyStop || (s.operation.overrideEnvironment && (!s.operation.outboundEnabled || s.operation.dryRun))) return no("Live outbound is disabled", true);
  if (c.OUTBOUND_ENABLED !== "true" || c.DRY_RUN === "true")
    return no("Environment outbound activation is disabled");
  if ((s.mode === "research" && !message.mode) || !s.activated || s.paused)
    return no("Agent is paused or not activated", true);
  if (
    (contact.channel === "email" && s.emailPaused) ||
    (contact.channel === "whatsapp" && s.whatsappPaused)
  )
    return no("Channel paused", true);
  if (lead.takeover || ["Won", "Lost", "Suppressed"].includes(lead.stage))
    return no("Human takeover or closed lead");
  if (!["email", "whatsapp"].includes(contact.channel)) return no("Unsupported channel");
  if (!p.name || !p.businessName || !p.postalAddress)
    return no("Complete sender identity and postal address");
  if (!withinHours(lead.timezone, s, now))
    return no("Recipient timezone missing or outside local business hours", !!lead.timezone);
  if (
    (
      await db.query("SELECT 1 FROM suppressions WHERE address_hash=$1", [
        addressHash(contact.address, c.ENCRYPTION_KEY),
      ])
    ).rows.length
  )
    return no("Recipient suppressed");
  if (lead.contacted_channel && lead.contacted_channel !== contact.channel)
    return no("Cross-channel pursuit is disabled");
  const policy = s.countryPolicies[lead.country];
  if (!policy?.enabled || policy.reviewNote.length < 10)
    return no("Country policy needs explicit review");
  const consent = (
    await db.query(
      "SELECT * FROM consent WHERE contact_id=$1 ORDER BY recorded_at DESC,id DESC LIMIT 1",
      [contact.id],
    )
  ).rows[0];
  if (
    !consent ||
    consent.basis === "revoked" ||
    (consent.expires_at && new Date(consent.expires_at) <= now)
  )
    return no("No current eligibility evidence");
  if (!consent.evidence || !consent.evidence_url) return no("Eligibility evidence is incomplete");
  if (policy.basis === "explicit_opt_in" && consent.basis !== "explicit_opt_in")
    return no("Country policy requires explicit opt-in");
  if (contact.channel === "email") {
    if (
      !senderApproval(c, s) ||
      !(await replyMonitoring(db, c, s)).ready ||
      !c.integrations.EMAIL_FROM ||
      !c.integrations.EMAIL_REPLY_TO
    )
      return no("Verify sending domain and monitored reply mailbox");
    if (s.emailProvider === "resend" && consent.basis !== "explicit_opt_in")
      return no("Resend requires explicit recipient opt-in");
    if (
      consent.basis !== "explicit_opt_in" &&
      (!contact.public_business ||
        !s.providerAllowsBusinessOutreach ||
        !/^https:\/\//.test(s.providerPolicyUrl))
    )
      return no("Provider permission and business contact review required");
  } else {
    if (consent.basis !== "explicit_opt_in")
      return no("WhatsApp requires opt-in; public listing is insufficient");
    const windowOpen =
      contact.last_inbound_at &&
      now.getTime() - new Date(contact.last_inbound_at).getTime() < 24 * 3600000;
    if (
      !windowOpen &&
      (!message.template?.name ||
        message.template?.approved !== true ||
        !message.template?.language)
    )
      return no("Outside WhatsApp conversation window: approved template required");
    if (message.media && !windowOpen)
      return no("Free-form media requires an open WhatsApp conversation window");
  }
  if ((message.mode === "review" || (!message.mode && s.mode === "approval")) && (!message.approved_at || message.approved_hash !== hash(body)))
    return no("Approval required for this exact message");
  if (message.kind === "initial") {
    const previous = await db.query(
      "SELECT 1 FROM messages WHERE (business_id=$1 OR contact_id=$3 OR cc ? $4 OR bcc ? $4) AND direction='outbound' AND kind='initial' AND (status IN ('sent','sending','uncertain') OR external_opened_at IS NOT NULL) AND id<>$2",
      [lead.id, message.id,contact.id,contact.address],
    );
    if (previous.rows.length) return no("Business has already received initial outreach");
  }
  if (message.kind === "followup" && lead.last_inbound_at)
    return no("Follow-ups cancelled after reply");
  return { allowed: true, reason: "Eligible under configured policy" };
}
export async function suppressBusiness(db: Db, config: Config, businessId: string, reason: string) {
  const contacts = (
    await db.query("SELECT address FROM contacts WHERE business_id=$1", [businessId])
  ).rows;
  for (const c of contacts)
    await db.query(
      "INSERT INTO suppressions(address_hash,reason) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [addressHash(c.address, config.ENCRYPTION_KEY), reason],
    );
  await db.query("UPDATE businesses SET stage='Suppressed',takeover=true WHERE id=$1", [
    businessId,
  ]);
  await db.query(
    "UPDATE followups SET status='cancelled' WHERE business_id=$1 AND status IN ('pending','prepared')",
    [businessId],
  );
  await db.query(
    "UPDATE messages SET status='cancelled',blocked_reason=$2 WHERE business_id=$1 AND direction='outbound' AND status IN ('draft','queued')",
    [businessId, reason],
  );
}
