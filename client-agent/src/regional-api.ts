import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Database } from "./db.js";
import { activity } from "./db.js";
import { getLead } from "./leads.js";
import {
  pricingProfiles,
  pricingProfileSchema,
  overrideSchema,
  requirementsSchema,
  storeValuation,
  estimateOpportunity,
  selectPricingProfile,
  currencySchema,
} from "./pricing.js";
import { hash } from "./security.js";
import { enqueue } from "./queue.js";
import { mergeFields } from "./persistence.js";
const id = z.string().uuid();
export function regionalApi(app: FastifyInstance, db: Database) {
  app.get("/api/pricing-profiles", () => pricingProfiles(db));
  app.put("/api/pricing-profiles/:id", async (req) => {
    const patch=z.record(z.string(),z.unknown()).parse(req.body);
    const profileId=z.string().regex(/^[a-z0-9_-]{1,100}$/).parse((req.params as any).id);
    return db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(9012030)");
      const current=(await tx.query("SELECT value FROM pricing_profiles WHERE id=$1 FOR UPDATE",[profileId])).rows[0]?.value;
      const value=pricingProfileSchema.parse(mergeFields(current??{id:profileId},patch));
      if(value.id!==profileId)throw Object.assign(new Error("Profile ID must match the route"),{statusCode:400});
      const others = (await pricingProfiles(tx)).filter((x) => x.id !== value.id);
      if (value.enabled && value.fallback && others.some((x) => x.enabled && x.fallback))
        throw Object.assign(new Error("Disable the previous fallback before enabling a new one"), {
          statusCode: 400,
        });
      await tx.query(
        "INSERT INTO pricing_profiles(id,value) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",
        [value.id, JSON.stringify(value)],
      );
      await activity(tx, "pricing", "Owner updated regional pricing profile", null, {
        id: value.id,
        currency: value.currency,
      });
      await enqueue(
        tx,
        "revalue-profile",
        { offset: 0, revision: Date.now() },
        `revalue-pricing:${value.id}:${Date.now()}`,
      );
      return value;
    });
  });
  app.delete("/api/pricing-profiles/:id", async (req) => {
    const profileId = z
      .string()
      .regex(/^[a-z0-9_-]{1,100}$/)
      .parse((req.params as any).id);
    await db.query("DELETE FROM pricing_profiles WHERE id=$1", [profileId]);
    await enqueue(
      db,
      "revalue-profile",
      { offset: 0, revision: Date.now() },
      `revalue-delete:${profileId}:${Date.now()}`,
    );
    await activity(db, "pricing", "Owner deleted pricing profile", null, { id: profileId });
    return { ok: true };
  });
  app.put("/api/leads/:id/location", async (req) => {
    const businessId = id.parse((req.params as any).id);
    const input = z
      .object({
        country: z.string().min(2).max(100),
        city: z.string().max(120).default(""),
        sourceUrl: z.string().url(),
        evidence: z.string().min(10).max(2000),
        verified: z.boolean(),
      })
      .strict()
      .parse(req.body);
    await db.transaction(async (tx) => {
      await tx.query(
        "UPDATE businesses SET country=$2,city=$3,location_verified=$4,location_source_url=$5,location_verified_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$1",
        [businessId, input.country, input.city, input.verified, input.sourceUrl],
      );
      await activity(tx, "pricing", "Owner reviewed business location", businessId, {
        evidence: input.evidence,
        sourceUrl: input.sourceUrl,
        verified: input.verified,
      });
    });
    const lead = await getLead(db, businessId);
    return storeValuation(db, lead, await pricingProfiles(db));
  });
  app.put("/api/leads/:id/pricing", async (req) => {
    const businessId = id.parse((req.params as any).id);
    const input = z
      .object({ override: overrideSchema.nullable(), requirements: requirementsSchema.optional() })
      .strict()
      .parse(req.body);
    const lead = await getLead(db, businessId);
    if (!lead) throw Object.assign(new Error("Unknown business"), { statusCode: 404 });
    await db.query(
      "UPDATE businesses SET pricing_override=$2,project_requirements=COALESCE($3::jsonb,project_requirements),updated_at=now() WHERE id=$1",
      [
        businessId,
        JSON.stringify(input.override),
        input.requirements ? JSON.stringify(input.requirements) : null,
      ],
    );
    const updated = await getLead(db, businessId);
    const value = await storeValuation(
      db,
      updated,
      await pricingProfiles(db),
      updated.project_requirements?.serviceId || updated.opportunity?.service,
    );
    await activity(db, "pricing", "Owner updated prospect pricing/scope", businessId, {
      override: !!input.override,
    });
    return value;
  });
  app.get("/api/leads/:id/pricing", async (req) => {
    const lead = await getLead(db, id.parse((req.params as any).id));
    if (!lead) throw Object.assign(new Error("Unknown business"), { statusCode: 404 });
    const profiles = await pricingProfiles(db);
    return {
      valuation: estimateOpportunity(
        lead,
        profiles,
        lead.project_requirements?.serviceId || lead.opportunity?.service,
      ),
      profile: selectPricingProfile(lead, profiles),
    };
  });
  app.post("/api/proposals/:id/approve", async (req) => {
    const proposalId = id.parse((req.params as any).id);
    const input = z
      .object({
        confirmation: z.literal("APPROVE BINDING QUOTATION"),
        amount: z.number().positive(),
        currency: currencySchema,
        paymentTermsConfirmed: z.literal(true),
      })
      .strict()
      .parse(req.body);
    return db.transaction(async (tx) => {
      const row = (await tx.query("SELECT * FROM proposals WHERE id=$1 FOR UPDATE", [proposalId]))
        .rows[0];
      if (!row) throw Object.assign(new Error("Proposal not found"), { statusCode: 404 });
      const v = row.content.valuation;
      if (
        !v ||
        v.min === null ||
        v.max === null ||
        input.currency !== v.currency ||
        input.amount < v.min ||
        input.amount > v.max
      )
        throw Object.assign(
          new Error(
            "Approval must use the proposal currency and lie within its stored range; create an explicit prospect override and regenerate to change the range",
          ),
          { statusCode: 400 },
        );
      const lead = (await tx.query("SELECT * FROM businesses WHERE id=$1", [row.business_id]))
        .rows[0];
      if (!lead.location_verified || !lead.location_source_url)
        throw Object.assign(new Error("Verify business location first"), { statusCode: 400 });
      const content = {
        ...row.content,
        quotationStatus: "approved",
        approvedAmount: input.amount,
        approvedAt: new Date().toISOString(),
        disclaimer:
          "Quotation approved by the developer for the scope and payment terms shown. Client acceptance is still required; this document alone does not execute a contract.",
      };
      await tx.query("UPDATE proposals SET content=$2,binding=true,approved_at=now() WHERE id=$1", [
        proposalId,
        JSON.stringify(content),
      ]);
      await activity(
        tx,
        "proposal",
        "Owner explicitly approved quotation and payment terms",
        row.business_id,
        {
          proposalId,
          amount: input.amount,
          currency: input.currency,
          contentHash: hash(JSON.stringify(content)),
        },
      );
      return { ok: true };
    });
  });
}
