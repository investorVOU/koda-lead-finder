import { loadConfig } from "../src/config.js";
import { connect, settings } from "../src/db.js";
import { verifyPlaceLocation } from "../src/locations.js";
import { getLead } from "../src/leads.js";
import { pricingProfiles, selectPricingProfile, storeValuation } from "../src/pricing.js";
import { analytics } from "../src/analytics.js";
import { mkdir, writeFile } from "node:fs/promises";
const c = loadConfig();
const db = connect(c.DATABASE_URL);
try {
  const row = (
    await db.query(
      "SELECT id FROM businesses WHERE source='google-places' AND EXISTS(SELECT 1 FROM audits WHERE business_id=businesses.id) ORDER BY discovered_at LIMIT 1",
    )
  ).rows[0];
  if (!row) throw new Error("No real discovered/audited business available");
  await verifyPlaceLocation(db, c, await settings(db), row.id);
  const lead = await getLead(db, row.id);
  const profiles = await pricingProfiles(db);
  const price = selectPricingProfile(lead, profiles);
  const valuation = await storeValuation(
    db,
    lead,
    profiles,
    lead.project_requirements?.serviceId || lead.opportunity?.service,
  );
  const a = await analytics(db);
  const report = {
    checkedAt: new Date().toISOString(),
    realBusinessLocationVerified: lead.location_verified,
    verifiedCountry: lead.country,
    locationEvidenceStored: !!lead.location_source_url,
    selectedProfile: price?.id ?? null,
    currency: price?.currency ?? null,
    estimatedMinimum: valuation.min,
    estimatedMaximum: valuation.max,
    service: valuation.serviceId,
    billingPeriod: valuation.recurring ? "Monthly" : "Project",
    regionalPipelineGroups: a.regionalPipeline.length,
    combinedFinancialPipelineAbsent: !("pipeline" in a),
    existingBusinessCount: a.total,
    publicEmailContacts: (
      await db.query("SELECT count(*)::int n FROM contacts WHERE channel='email'")
    ).rows[0].n,
    outboundEnvironment: c.OUTBOUND_ENABLED,
  };
  await mkdir(".tmp", { recursive: true });
  await writeFile(".tmp/live-regional-report.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await db.close();
}
