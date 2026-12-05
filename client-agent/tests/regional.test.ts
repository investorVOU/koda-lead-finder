import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Database } from "../src/db.js";
import {
  defaultPricingProfiles,
  selectPricingProfile,
  estimateOpportunity,
  pricingProfileSchema,
  overrideSchema,
  formatMoney,
  formatRange,
  seedPricing,
  pricingProfiles,
  storeValuation,
  pricingReply,
  publicPricingContext,
} from "../src/pricing.js";
import { testDb, reset, testConfig, fixtureLead, fixtureProfile } from "./helpers.js";
import { ingest, getLead } from "../src/leads.js";
import { analytics } from "../src/analytics.js";
import { proposalContent, proposalPdf } from "../src/proposals.js";
import { buildApp } from "../src/app.js";
import { strategyQualified, defaultStrategies } from "../src/strategies.js";
import { defaults } from "../src/config.js";
import { deliver } from "../src/outreach.js";
import { seal } from "../src/security.js";
import { runOne, enqueue } from "../src/queue.js";
import { DeferredJob } from "../src/ai.js";
import { discover } from "../src/discovery.js";

let db: Database;
before(async () => {
  db = await testDb();
});
after(async () => db.close());
beforeEach(async () => reset(db));
const ng = {
  country: "Nigeria",
  location_verified: true,
  location_source_url: "https://fixture.example/location",
  opportunity: { service: "Website development" },
  project_requirements: {
    serviceId: "business-website",
    scope: "A five-page business website with services, project gallery and contact inquiry form.",
    confirmed: true,
  },
};
const uk = { ...ng, country: "United Kingdom" };
test("Nigeria receives the supplied independent NGN default prices", () => {
  const profiles = defaultPricingProfiles();
  const p = selectPricingProfile(ng, profiles);
  assert.equal(p?.currency, "NGN");
  const v = estimateOpportunity(ng, profiles, "Website development");
  assert.equal(v.min, 150000);
  assert.equal(v.max, 350000);
  assert.equal(v.profileId, "nigeria");
  assert.equal(v.currency, "NGN");
  const landing = estimateOpportunity(ng, profiles, "landing-page");
  assert.equal(landing.min, 80000);
  assert.equal(landing.max, 150000);
});
test("verified international locations use USD fallback without converting prices", () => {
  const p = defaultPricingProfiles();
  for (const country of [
    "United States",
    "United Kingdom",
    "Canada",
    "Australia",
    "Germany",
    "Netherlands",
    "United Arab Emirates",
  ]) {
    const v = estimateOpportunity({ ...uk, country }, p, "business-website");
    assert.equal(v.currency, "USD");
    assert.equal(v.min, 300);
    assert.equal(v.max, 800);
  }
});
test("custom country profiles take precedence and support GBP/EUR/CAD/AUD", () => {
  for (const [currency, symbol] of [
    ["GBP", "£"],
    ["EUR", "€"],
    ["CAD", "C$"],
    ["AUD", "A$"],
  ]) {
    const p = pricingProfileSchema.parse({
      ...defaultPricingProfiles()[1],
      id: `custom-${currency.toLowerCase()}`,
      name: "Custom region",
      countries: ["United Kingdom"],
      fallback: false,
      currency,
      symbol,
      priority: 200,
      services: [
        {
          id: "business-website",
          name: "Business website",
          aliases: ["Website development"],
          min: 555,
          max: 999,
        },
      ],
    });
    const v = estimateOpportunity(uk, [...defaultPricingProfiles(), p], "business-website");
    assert.equal(v.currency, currency);
    assert.equal(v.min, 555);
    assert.equal(v.max, 999);
  }
});
test("owner prospect override is explicit, currency-aware and not treated as binding", () => {
  const lead = {
    ...ng,
    pricing_override: {
      profileId: "nigeria",
      serviceId: "business-website",
      currency: "GBP",
      symbol: "£",
      min: 900,
      max: 1200,
      reason: "Owner agreed an indicative GBP range with this prospect",
    },
  };
  const v = estimateOpportunity(lead, defaultPricingProfiles());
  assert.equal(v.currency, "GBP");
  assert.equal(v.min, 900);
  assert.match(v.explanation, /nonbinding/);
});
test("unknown/unverified locations never use email suffixes or telephone prefixes for quoting", () => {
  for (const lead of [
    { ...ng, location_verified: false, email: "info@business.ng", phone: "+23412345678" },
    { ...ng, location_source_url: null },
    { ...ng, country: "" },
  ]) {
    assert.equal(selectPricingProfile(lead, defaultPricingProfiles()), null);
    assert.equal(estimateOpportunity(lead, defaultPricingProfiles(), "business-website").min, null);
    assert.match(pricingReply(lead, defaultPricingProfiles()), /confirm where/);
  }
});
test("missing Nigerian profile never silently falls back to USD", () => {
  assert.equal(
    selectPricingProfile(
      ng,
      defaultPricingProfiles().filter((p) => p.id !== "nigeria"),
    ),
    null,
  );
});
test("disabled services, invalid boundaries, duplicate IDs and inconsistent payment percentages fail closed", () => {
  const profiles = defaultPricingProfiles();
  profiles[0].services.find((x) => x.id === "business-website")!.enabled = false;
  assert.equal(estimateOpportunity(ng, profiles, "business-website").min, null);
  assert.equal(
    overrideSchema.safeParse({
      serviceId: "x",
      currency: "NGN",
      symbol: "₦",
      min: 100,
      max: 1,
      reason: "Owner reason for test",
    }).success,
    false,
  );
  assert.equal(
    pricingProfileSchema.safeParse({
      ...profiles[1],
      paymentTerms: { upfrontPercent: 60, completionPercent: 60, requiresConfirmation: true },
    }).success,
    false,
  );
  assert.equal(
    pricingProfileSchema.safeParse({
      ...profiles[1],
      services: [profiles[1].services[0], profiles[1].services[0]],
    }).success,
    false,
  );
  assert.throws(() => formatMoney(-1, "USD"));
  assert.throws(() => formatRange(20, 10, "USD"));
});
test("regional minimum budget affects project estimates but not monthly maintenance", () => {
  const profiles = defaultPricingProfiles();
  profiles[0].minimumProjectBudget = 200000;
  assert.equal(estimateOpportunity(ng, profiles, "business-website").min, 200000);
  assert.equal(estimateOpportunity(ng, profiles, "maintenance").min, 25000);
  profiles[0].minimumProjectBudget = 400000;
  assert.equal(estimateOpportunity(ng, profiles, "business-website").min, null);
});
test("monthly recurring and one-time pipeline estimates remain separate even in the same currency", async () => {
  for (const service of ["business-website", "maintenance"]) {
    const r = await ingest(db, {
      ...fixtureLead,
      name: `FIXTURE ${service}`,
      website: `https://fixture-${service}.example`,
      country: "Nigeria",
      locationVerified: true,
      locationSourceUrl: "https://fixture.example/location",
      contacts: [],
    });
    await storeValuation(db, await getLead(db, r.id!), defaultPricingProfiles(), service);
  }
  const a = await analytics(db);
  assert.equal(a.regionalPipeline.length, 2);
  assert.deepEqual(a.regionalPipeline.map((x: any) => x.billing_period).sort(), [
    "Monthly",
    "Project",
  ]);
  assert.equal(a.regionalPipeline.find((x: any) => x.billing_period === "Monthly").minimum, 25000);
});
test("currency formatting preserves naira, pound, euro, custom symbols and open-ended ranges", () => {
  assert.equal(formatMoney(80000, "NGN", "₦"), "₦ 80,000");
  assert.equal(formatMoney(150.5, "GBP", "£"), "£ 150.50");
  assert.match(formatRange(800, 5000, "USD", "$", true), /5,000\+$/);
  assert.equal(formatMoney(250, "XYZ", "¤"), "¤ 250");
});
test("conversation pricing needs actual scope and only exposes the selected service range", () => {
  const p = defaultPricingProfiles();
  assert.match(
    pricingReply({ ...ng, project_requirements: {} }, p, "business-website"),
    /understand your requirements/,
  );
  const reply = pricingReply(ng, p, "business-website");
  assert.match(reply, /₦ 150,000/);
  assert.doesNotMatch(reply, /USD|international|profile|50%|USDC/);
  const context = JSON.stringify(publicPricingContext(ng, p));
  assert.doesNotMatch(context, /80000|150000|international|USD/);
});
test("NGN and USD proposal snapshots contain correct costs, editable milestones and no binding quote by default", () => {
  for (const [lead, currency, minimum] of [
    [ng, "NGN", 150000],
    [uk, "USD", 300],
  ] as const) {
    const content = proposalContent(
      { ...lead, name: "FIXTURE ONLY proposal", industry: "fixture", city: "Fixture", audits: [] },
      fixtureProfile,
      defaultPricingProfiles(),
    );
    assert.equal(content.currency, currency);
    assert.equal(content.valuation.min, minimum);
    assert.equal(content.quotationStatus, "indicative");
    assert.match(content.paymentMilestones, /50% upfront; 50% upon completion/);
    assert.match(content.paymentMilestones, /confirmation/);
    assert.ok(content.maintenance);
    assert.ok(content.thirdPartyCosts);
    const pdf = proposalPdf(content);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(pdf.length > 50000, "Unicode font is embedded");
  }
});
test("multi-currency analytics never reports a combined monetary pipeline", async () => {
  for (const [country, service] of [
    ["Nigeria", "business-website"],
    ["United Kingdom", "business-website"],
  ]) {
    const r = await ingest(db, {
      ...fixtureLead,
      name: `FIXTURE ${country}`,
      website: `https://fixture-${country === "Nigeria" ? "ng" : "uk"}.example`,
      country,
      locationVerified: true,
      locationSourceUrl: "https://fixture.example/location",
      contacts: [],
    });
    const lead = await getLead(db, r.id!);
    await storeValuation(db, lead, defaultPricingProfiles(), service);
    await db.query(
      "INSERT INTO revenue(business_id,amount,currency,reference,service_id,country) VALUES($1,$2,$3,$4,$5,$6)",
      [
        r.id,
        country === "Nigeria" ? 50000 : 100,
        country === "Nigeria" ? "NGN" : "USD",
        `fixture-${country}`,
        service,
        country,
      ],
    );
  }
  const a = await analytics(db);
  assert.equal("pipeline" in a, false);
  assert.equal(a.regionalPipeline.length, 2);
  assert.equal(a.revenue.length, 2);
  assert.equal(a.regionalPipeline.find((x: any) => x.currency === "NGN").minimum, 150000);
  assert.equal(a.regionalPipeline.find((x: any) => x.currency === "USD").minimum, 300);
  assert.equal(a.revenueByService.length, 2);
});
test("default profiles seed once; edited and deleted profiles survive future migration runs", async () => {
  await db.query(
    "UPDATE pricing_profiles SET value=jsonb_set(value,'{name}','\"Edited Nigeria\"') WHERE id='nigeria'",
  );
  await seedPricing(db);
  assert.equal((await pricingProfiles(db)).find((x) => x.id === "nigeria")!.name, "Edited Nigeria");
  await db.query("DELETE FROM pricing_profiles WHERE id='nigeria'");
  await seedPricing(db);
  assert.equal(
    (await pricingProfiles(db)).some((x) => x.id === "nigeria"),
    false,
  );
});
test("existing data migration preserves legacy developer profile, contacts, messages, settings and old proposals", async () => {
  const old = await testDb(false);
  try {
    const businessId = randomUUID(),
      contactId = randomUUID();
    const legacyProfile = {
      ...fixtureProfile,
      pricing: "Preserve this legacy owner-approved note",
      paymentPreferences: "Preserve original payment data",
    };
    await old.query("UPDATE profile SET value=$1", [JSON.stringify(legacyProfile)]);
    await old.query(
      "INSERT INTO businesses(id,name,country,source,source_url,opportunity) VALUES($1,'FIXTURE historical business','Nigeria','fixture','https://fixture.example',$2)",
      [businessId, JSON.stringify({ estimatedValue: 12345 })],
    );
    await old.query(
      "INSERT INTO contacts(id,business_id,channel,address,source_url) VALUES($1,$2,'email','info@fixture.example','https://fixture.example')",
      [contactId, businessId],
    );
    const body = seal("Historical conversation", testConfig.ENCRYPTION_KEY);
    await old.query(
      "INSERT INTO messages(business_id,contact_id,channel,direction,body) VALUES($1,$2,'email','inbound',$3)",
      [businessId, contactId, body],
    );
    await old.query("INSERT INTO proposals(business_id,content) VALUES($1,$2)", [
      businessId,
      JSON.stringify({ legacy: true }),
    ]);
    const migration = await readFile(
      new URL("../supabase/migrations/20261205065844_regional_pricing.sql", import.meta.url),
      "utf8",
    );
    await old.query(migration);
    await seedPricing(old);
    const b = (await old.query("SELECT * FROM businesses WHERE id=$1", [businessId])).rows[0];
    assert.equal(b.location_verified, false);
    assert.equal(b.estimated_min, null);
    assert.equal(b.opportunity.estimatedValue, 12345);
    assert.equal(
      (await old.query("SELECT value FROM profile")).rows[0].value.pricing,
      legacyProfile.pricing,
    );
    assert.equal((await old.query("SELECT body FROM messages")).rows[0].body, body);
    assert.equal((await old.query("SELECT content FROM proposals")).rows[0].content.legacy, true);
    assert.equal((await pricingProfiles(old)).length, 2);
  } finally {
    await old.close();
  }
});
test("regional strategies enforce their own scores, services and value currency without assuming wealth", () => {
  const region = {
    ...defaultStrategies()[0],
    enabled: true,
    minScore: 75,
    minProjectValue: 150000,
    preferredServices: ["business-website"],
  };
  assert.equal(
    strategyQualified(region, 80, { min: 150000, currency: "NGN", serviceId: "business-website" }),
    true,
  );
  assert.equal(
    strategyQualified(region, 80, { min: 1000000, currency: "USD", serviceId: "business-website" }),
    false,
  );
  assert.equal(
    strategyQualified(region, 60, { min: 1000000, currency: "NGN", serviceId: "business-website" }),
    false,
  );
});
test("Groq saturation defers only AI work while an independent discovery job still executes", async () => {
  await db.query("DELETE FROM jobs");
  await enqueue(db, "ai", {}, "fixture-ai");
  await enqueue(db, "discover", {}, "fixture-discovery");
  let discovered = false;
  await runOne(db, {
    ai: async () => {
      throw new DeferredJob(3600);
    },
    discover: async () => {
      discovered = true;
    },
  });
  await runOne(db, {
    ai: async () => {
      throw new DeferredJob(3600);
    },
    discover: async () => {
      discovered = true;
    },
  });
  assert.equal(discovered, true);
});
test("official Places discovery verifies country from address components rather than target text", async () => {
  const original = globalThis.fetch;
  let mask = "";
  globalThis.fetch = async (_url, init) => {
    mask = String((init?.headers as any)["X-Goog-FieldMask"]);
    return new Response(
      JSON.stringify({
        places: [
          {
            id: "fixture-place",
            displayName: { text: "FIXTURE UK business" },
            addressComponents: [
              { longText: "United Kingdom", shortText: "GB", types: ["country"] },
            ],
            websiteUri: "https://fixture-public.example",
            googleMapsUri: "https://maps.google.com/?cid=fixture",
          },
        ],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    await discover(
      db,
      { ...testConfig, integrations: { GOOGLE_PLACES_API_KEY: "fixture" } },
      { ...defaults, paused: false, countries: ["Nigeria"], industries: ["fixture"], cities: [] },
    );
    const b = (await db.query("SELECT * FROM businesses")).rows[0];
    assert.equal(b.country, "United Kingdom");
    assert.equal(b.location_verified, true);
    assert.ok(mask.includes("places.addressComponents"));
    assert.equal(
      estimateOpportunity(b, defaultPricingProfiles(), "business-website").currency,
      "USD",
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("queued pricing reply is cancelled if regional prices changed before submission", async () => {
  const r = await ingest(db, {
    ...fixtureLead,
    country: "Nigeria",
    locationVerified: true,
    locationSourceUrl: "https://fixture.example/location",
  });
  const lead = await getLead(db, r.id!);
  await db.query("UPDATE businesses SET project_requirements=$2 WHERE id=$1", [
    lead.id,
    JSON.stringify(ng.project_requirements),
  ]);
  lead.project_requirements = ng.project_requirements;
  const snapshot = estimateOpportunity(lead, defaultPricingProfiles(), "business-website");
  const messageId = randomUUID();
  await db.query(
    "INSERT INTO messages(id,business_id,contact_id,channel,direction,kind,body,status,pricing_snapshot) VALUES($1,$2,$3,'email','outbound',$4,$5,'queued',$6)",
    [
      messageId,
      lead.id,
      lead.contacts[0].id,
      `reply:${randomUUID()}`,
      seal("Fixture indicative reply", testConfig.ENCRYPTION_KEY),
      JSON.stringify(snapshot),
    ],
  );
  const p = defaultPricingProfiles()[0];
  p.services.find((x) => x.id === "business-website")!.min = 200000;
  await db.query("UPDATE pricing_profiles SET value=$1 WHERE id='nigeria'", [JSON.stringify(p)]);
  await deliver(db, testConfig, messageId, {
    email: async () => {
      throw new Error("Must not submit stale price");
    },
    whatsapp: async () => {
      throw new Error("Must not send");
    },
  });
  assert.equal(
    (await db.query("SELECT status FROM messages WHERE id=$1", [messageId])).rows[0].status,
    "cancelled",
  );
});
test("owner APIs persist custom profiles and require exact explicit quotation approval within boundaries", async () => {
  const app = await buildApp(db, testConfig, false);
  try {
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers: { origin: testConfig.APP_URL },
      payload: { password: "fixture-owner-password" },
    });
    const headers = {
      origin: testConfig.APP_URL,
      cookie: String(login.headers["set-cookie"]).split(";")[0],
      "x-csrf-token": login.json().csrf,
    };
    const p = pricingProfileSchema.parse({
      ...defaultPricingProfiles()[1],
      id: "gbp",
      name: "UK pricing",
      countries: ["United Kingdom"],
      fallback: false,
      currency: "GBP",
      symbol: "£",
      priority: 200,
    });
    assert.equal(
      (await app.inject({ method: "PUT", url: "/api/pricing-profiles/gbp", headers, payload: p }))
        .statusCode,
      200,
    );
    const r = await ingest(db, {
      ...fixtureLead,
      country: "Nigeria",
      locationVerified: true,
      locationSourceUrl: "https://fixture.example/location",
    });
    const lead = { ...(await getLead(db, r.id!)), project_requirements: ng.project_requirements };
    const content = proposalContent(lead, fixtureProfile, defaultPricingProfiles());
    const proposal = (
      await db.query("INSERT INTO proposals(business_id,content) VALUES($1,$2) RETURNING id", [
        r.id,
        JSON.stringify(content),
      ])
    ).rows[0];
    const payload = {
      confirmation: "APPROVE BINDING QUOTATION",
      amount: 10000,
      currency: "NGN",
      paymentTermsConfirmed: true,
    };
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `/api/proposals/${proposal.id}/approve`,
          headers,
          payload,
        })
      ).statusCode,
      400,
    );
    payload.amount = 200000;
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `/api/proposals/${proposal.id}/approve`,
          headers,
          payload,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await db.query("SELECT binding FROM proposals WHERE id=$1", [proposal.id])).rows[0].binding,
      true,
    );
  } finally {
    await app.close();
  }
});
