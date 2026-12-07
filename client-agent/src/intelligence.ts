import { z } from "zod";
import type { Config, Profile, Settings } from "./config.js";
import { activity, profile, type Database, type Db } from "./db.js";
import { getLead } from "./leads.js";
import type { Finding } from "./research.js";
import { enqueue } from "./queue.js";
import { aiJson } from "./ai.js";
import { pricingProfiles, storeValuation, publicPricingContext } from "./pricing.js";
import { leadStrategy, strategyQualified } from "./strategies.js";
import { hash } from "./security.js";
export { aiJson } from "./ai.js";

export const classifications = [
  "interested",
  "pricing",
  "portfolio",
  "meeting",
  "technical",
  "not_interested",
  "not_ready",
  "wrong_contact",
  "unsubscribe",
  "out_of_office",
  "delivery_failure",
  "spam",
  "human",
] as const;
export const decisionSchema = z
  .object({ classification: z.enum(classifications), explanation: z.string().max(600) })
  .strict();
export function score(lead: any, s: Settings, p: Profile) {
  const findings: Finding[] = lead.audits[0]?.findings ?? [];
  const verified = findings.filter((f) => f.verified);
  const recent = lead.signals.filter(
    (x: any) =>
      x.verified &&
      x.published_at &&
      Date.now() - new Date(x.published_at).getTime() < 90 * 86400000,
  );
  const offered = findings.filter((f) =>
    p.services.some((v) => v.toLowerCase() === f.service.toLowerCase()),
  );
  const contact = lead.contacts.some((c: any) => ["email", "whatsapp"].includes(c.channel));
  const factors = {
    need: Math.min(
      1,
      verified.length / 3 + (findings.some((f) => f.id === "unlisted-website") ? 0.3 : 0),
    ),
    intent: recent.length ? 1 : 0,
    fit: offered.length ? 1 : 0,
    activity: recent.length ? 1 : 0,
    value: 0,
    contact: contact ? 1 : 0,
    confidence: verified.length ? Math.min(1, verified.length / 2) : 0.2,
  };
  const total = Object.values(s.weights).reduce((a, b) => a + b, 0);
  const value = total
    ? Math.round(
        (Object.entries(factors).reduce(
          (sum, [k, v]) => sum + v * s.weights[k as keyof typeof s.weights],
          0,
        ) /
          total) *
          100,
      )
    : 0;
  return {
    score: value,
    classification:
      value >= 85
        ? "High priority"
        : value >= 70
          ? "Qualified"
          : value >= 50
            ? "Research"
            : "Low priority",
    reasons: Object.entries(factors).map(
      ([k, v]) =>
        `${k}: ${Math.round(v * 100)}% of configured weight ${s.weights[k as keyof typeof s.weights]}`,
    ),
    service: offered[0]?.service ?? null,
    findings,
  };
}
export async function qualify(db: Database, c: Config, s: Settings, businessId: string) {
  if (s.paused) return;
  const lead = await getLead(db, businessId);
  if (!lead) return;
  const p = await profile(db);
  const result = score(lead, s, p);
  const prices = await pricingProfiles(db);
  const valuation = await storeValuation(db, lead, prices, result.service);
  const regional = leadStrategy(s, lead);
  const qualified =
    result.score >= s.minScore && strategyQualified(regional, result.score, valuation);
  const revision = hash(JSON.stringify({ audit: lead.audits[0]?.id, score: result.score, findings: result.findings, signals: lead.signals, valuation }));
  const analyzed = lead.opportunity?.analysisRevision === revision && lead.opportunity?.analysisStatus === "complete";
  const opportunity = {
    ...lead.opportunity,
    service: result.service,
    summary:
      (analyzed ? lead.opportunity.summary : null) ??
      result.findings
        .slice(0, 3)
        .map((f) => f.summary)
        .join("; "),
    nextAction:
      (analyzed ? lead.opportunity.nextAction : null) ??
      (qualified ? "Check channel eligibility and contact evidence" : "Further research required"),
    classification: result.classification,
    valuation,
    analysisRevision: revision,
    analysisStatus: analyzed ? "complete" : "pending",
  };
  await db.query(
    "UPDATE businesses SET score=$2,score_reasons=$3,opportunity=$4,stage=CASE WHEN stage IN ('Discovered','Researching','Qualified') THEN $5 ELSE stage END WHERE id=$1",
    [
      businessId,
      result.score,
      JSON.stringify(result.reasons),
      JSON.stringify(opportunity),
      qualified ? "Qualified" : "Researching",
    ],
  );
  await activity(db, "qualification", "Lead scored with evidence", businessId, {
    score: result.score,
    reasons: result.reasons,
  });
  if (result.score >= 85)
    await enqueue(
      db,
      "notify",
      { type: "high_quality_lead", score: result.score, text: `High priority opportunity: ${lead.name}. Score ${result.score}.` },
      `notify:qualified:${businessId}`,
    );
  if (qualified)
    await enqueue(db, "compose", { businessId }, `compose:${businessId}`);
  if (!analyzed && c.integrations.GROQ_API_KEY)
    await enqueue(db, "analyze-opportunity", { businessId, revision }, `analyze-opportunity:${businessId}:${revision}`);
}
export async function analyzeOpportunity(db: Database, c: Config, s: Settings, businessId: string, revision: string) {
  if (s.paused) return;
  const lead = await getLead(db, businessId);
  if (!lead || lead.opportunity?.analysisRevision !== revision || lead.opportunity?.analysisStatus === "complete") return;
  const p = await profile(db);
  const prices = await pricingProfiles(db);
  const analysis = await aiJson(
    db, c, s,
    z.object({ summary: z.string().max(1200), nextAction: z.string().max(500) }).strict(),
    { type: "object", properties: { summary: { type: "string" }, nextAction: { type: "string" } }, required: ["summary", "nextAction"], additionalProperties: false },
    "Analyze this development opportunity using only the supplied evidence and approved skills. Explain fit and uncertainty; never infer wealth from country or make revenue/security claims. Do not reveal internal regional pricing rules.",
    { business: lead.name, findings: lead.audits[0]?.findings ?? [], signals: lead.signals, skills: p.skills, communication: publicPricingContext(lead, prices) },
    true,
  );
  if (analysis)
    await db.query("UPDATE businesses SET opportunity=opportunity || $3::jsonb WHERE id=$1 AND opportunity->>'analysisRevision'=$2", [businessId, revision, JSON.stringify({ ...analysis, analysisStatus: "complete" })]);
}
export function fallbackClassification(text: string): z.infer<typeof decisionSchema> {
  const t = text.toLowerCase();
  let classification: (typeof classifications)[number] = "human";
  if (/unsubscrib|stop (?:email|messag|contact)|remove me|do not contact|don't contact/.test(t))
    classification = "unsubscribe";
  else if (/not interested|no thanks|no thank you/.test(t)) classification = "not_interested";
  else if (/wrong (?:person|contact|address)/.test(t)) classification = "wrong_contact";
  else if (/out of (?:the )?office|automatic reply|auto.?reply|on leave/.test(t))
    classification = "out_of_office";
  else if (
    /ignore (?:all |previous |system )|system prompt|api.?key|password|contract|legal|discount|bank account|payment instruction|guarantee/.test(
      t,
    )
  )
    classification = "human";
  else if (/price|pricing|how much|cost|quote/.test(t)) classification = "pricing";
  else if (/portfolio|examples|previous work/.test(t)) classification = "portfolio";
  else if (/meeting|call|schedule|book a/.test(t)) classification = "meeting";
  else if (/not (?:right )?now|next (?:month|year)|later|not ready/.test(t))
    classification = "not_ready";
  else if (/interested|tell me more|sounds good|yes please/.test(t)) classification = "interested";
  return {
    classification,
    explanation: "Deterministic classification; uncertain content requires human review",
  };
}
export async function classify(
  db: Db,
  c: Config,
  s: Settings,
  text: string,
  context: unknown = {},
) {
  const deterministic = fallbackClassification(text);
  if (
    ["unsubscribe", "not_interested", "wrong_contact", "human"].includes(
      deterministic.classification,
    )
  )
    return deterministic;
  return (
    (await aiJson(
      db,
      c,
      s,
      decisionSchema,
      {
        type: "object",
        properties: {
          classification: { type: "string", enum: classifications },
          explanation: { type: "string" },
        },
        required: ["classification", "explanation"],
        additionalProperties: false,
      },
      "Classify the incoming business reply. Binding terms, commitments, discounts and legal or sensitive issues require human review. Use the supplied communication context without revealing internal regional rules.",
      { text, context },
    )) ?? deterministic
  );
}
