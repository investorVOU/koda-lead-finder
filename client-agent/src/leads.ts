import { z } from "zod";
import { activity, settings, type Database, type Db } from "./db.js";
import { enqueue } from "./queue.js";

export const leadSchema = z.object({
  name: z.string().min(1).max(200),
  website: z.string().url().max(1000).nullable().optional(),
  country: z.string().min(2).max(100),
  city: z.string().max(120).default(""),
  industry: z.string().max(100).default(""),
  timezone: z
    .string()
    .max(100)
    .nullable()
    .optional()
    .refine((v) => {
      try {
        if (v) new Intl.DateTimeFormat("en", { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }, "Invalid IANA timezone"),
  description: z.string().max(6000).default(""),
  source: z.string().max(200).default("manual"),
  sourceUrl: z.string().url().max(2000),
  attribution: z.string().max(1000).default(""),
  sourceExpiresAt: z.string().datetime().nullable().optional(),
  externalId: z.string().max(200).optional(),
  locationVerified: z.boolean().default(false),
  locationSourceUrl: z.string().url().optional(),
  strategyId: z.string().max(100).nullable().optional(),
  contacts: z
    .array(
      z.object({
        channel: z.enum(["email", "phone", "whatsapp", "social", "contact_form"]),
        address: z.string().min(3).max(500),
        sourceUrl: z.string().url(),
        publicBusiness: z.boolean().default(false),
      }),
    )
    .max(30)
    .default([]),
});
export type LeadInput = z.infer<typeof leadSchema>;
export function domain(input?: string | null) {
  if (!input) return null;
  try {
    const h = new URL(input).hostname.toLowerCase().replace(/^www\./, "");
    return /(^|\.)(facebook|instagram|linkedin|google|youtube|linktr|tiktok)\.(com|ee)$/.test(h)
      ? null
      : h;
  } catch {
    return null;
  }
}
export function normalizeContact(channel: string, address: string) {
  if (channel === "email") {
    const email = address.trim().toLowerCase();
    if (!z.string().email().safeParse(email).success) throw new Error("Invalid email");
    return email;
  }
  if (channel === "phone" || channel === "whatsapp") {
    const phone = address.replace(/[\s().-]/g, "");
    if (!/^\+[1-9]\d{6,14}$/.test(phone))
      throw new Error("Phone requires international +country code");
    return phone;
  }
  return new URL(address).href;
}
export async function ingest(db: Database, raw: unknown) {
  const lead = leadSchema.parse(raw);
  const host = domain(lead.website);
  if (!lead.timezone) {
    const s = await settings(db);
    lead.timezone =
      s.timezones[`${lead.city}, ${lead.country}`] ?? s.timezones[lead.country] ?? null;
  }
  const normalized = lead.contacts.map((c) => ({
    ...c,
    address: normalizeContact(c.channel, c.address),
  }));
  const keys = [
    {
      kind: "name-location",
      value: [lead.name, lead.country, lead.city]
        .map((s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""))
        .join(":"),
    },
    ...(host ? [{ kind: "domain", value: host }] : []),
    ...(lead.externalId ? [{ kind: lead.source, value: lead.externalId }] : []),
    ...normalized
      .filter((c) => c.channel !== "social")
      .map((c) => ({ kind: c.channel === "whatsapp" ? "phone" : c.channel, value: c.address })),
  ].sort((a, b) => `${a.kind}:${a.value}`.localeCompare(`${b.kind}:${b.value}`));
  return db.transaction(async (tx) => {
    // Stable ordering prevents concurrent imports from producing partial duplicate identities.
    for (const k of keys)
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${k.kind}:${k.value}`]);
    const found = await tx.query(
      "SELECT DISTINCT business_id FROM identifiers WHERE (kind,value) IN (SELECT x.kind,x.value FROM jsonb_to_recordset($1::jsonb) x(kind text,value text))",
      [JSON.stringify(keys)],
    );
    if (found.rows.length > 1) {
      await activity(tx, "discovery", "Identity conflict requires review", null, {
        source: lead.source,
      });
      return { id: null, created: false, conflict: true };
    }
    let id = found.rows[0]?.business_id as string | undefined;
    const created = !id;
    if (!id)
      id = (
        await tx.query(
          `INSERT INTO businesses(name,domain,website,country,city,industry,timezone,description,source,source_url,source_attribution,source_expires_at,location_verified,location_source_url,location_verified_at,discovery_strategy_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,CASE WHEN $13 THEN now() ELSE NULL END,$15) RETURNING id`,
          [
            lead.name,
            host,
            lead.website,
            lead.country,
            lead.city,
            lead.industry,
            lead.timezone,
            lead.description,
            lead.source,
            lead.sourceUrl,
            lead.attribution,
            lead.sourceExpiresAt,
            lead.locationVerified && !!lead.locationSourceUrl,
            lead.locationSourceUrl,
            lead.strategyId,
          ],
        )
      ).rows[0].id;
    for (const k of keys)
      await tx.query(
        "INSERT INTO identifiers(kind,value,business_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [k.kind, k.value, id],
      );
    for (const c of normalized)
      await tx.query(
        "INSERT INTO contacts(business_id,channel,address,source_url,public_business) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        [id, c.channel, c.address, c.sourceUrl, c.publicBusiness],
      );
    if (created) {
      await activity(tx, "discovery", "Business discovered", id, { source: lead.source });
      await enqueue(tx, "find-email", { businessId: id }, `find-email:${id}`);
      await enqueue(tx, "research", { businessId: id }, `research:${id}`);
      await enqueue(tx, "evidence", { businessId: id,sourceUrl:lead.sourceUrl }, `source-evidence:${id}`);
      await tx.query("INSERT INTO contact_scrapes(business_id,state) VALUES($1,'pending') ON CONFLICT DO NOTHING", [id]);
    }
    return { id, created, conflict: false };
  });
}
export async function getLead(db: Db, id: string) {
  const lead = (await db.query("SELECT * FROM businesses WHERE id=$1", [id])).rows[0];
  if (!lead) return null;
  const contacts = (await db.query("SELECT * FROM contacts WHERE business_id=$1", [id])).rows;
  const audits = (
    await db.query("SELECT * FROM audits WHERE business_id=$1 ORDER BY created_at DESC LIMIT 5", [
      id,
    ])
  ).rows;
  const signals = (
    await db.query(
      "SELECT * FROM signals WHERE business_id=$1 ORDER BY discovered_at DESC LIMIT 20",
      [id],
    )
  ).rows;
  const scraping = (await db.query("SELECT * FROM contact_scrapes WHERE business_id=$1", [id])).rows[0] ?? null;
  return { ...lead, contacts, audits, signals, scraping };
}
