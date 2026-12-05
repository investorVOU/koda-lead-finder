import { z } from "zod";
import type { Db } from "./db.js";

export const moneySchema = z.number().finite().min(0).max(1e12);
export const currencySchema = z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code");
export const priceServiceSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,100}$/),
    name: z.string().min(1).max(150),
    aliases: z.array(z.string().max(160)).max(30).default([]),
    min: moneySchema,
    max: moneySchema,
    maxPlus: z.boolean().default(false),
    enabled: z.boolean().default(true),
    recurring: z.boolean().default(false),
    timeline: z.string().max(500).default("To be agreed after scope review"),
  })
  .refine((v) => v.min <= v.max, "Minimum must not exceed maximum");
export const pricingProfileSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,100}$/),
    name: z.string().min(1).max(120),
    enabled: z.boolean().default(true),
    currency: currencySchema,
    symbol: z.string().min(1).max(12),
    countries: z.array(z.string().min(2).max(100)).max(100),
    fallback: z.boolean().default(false),
    priority: z.number().int().min(0).max(10000).default(100),
    minimumProjectBudget: moneySchema.default(0),
    paymentMethods: z.array(z.string().max(300)).max(20).default([]),
    paymentTerms: z
      .object({
        upfrontPercent: z.number().min(0).max(100).default(50),
        completionPercent: z.number().min(0).max(100).default(50),
        milestones: z
          .string()
          .max(1500)
          .default("Milestone-based payments can be agreed for larger projects."),
        requiresConfirmation: z.literal(true).default(true),
      })
      .prefault({})
      .refine(
        (v) => v.upfrontPercent + v.completionPercent === 100,
        "Payment percentages must total 100",
      ),
    communication: z
      .object({
        tone: z.enum(["approachable", "professional", "formal"]).default("professional"),
        language: z.string().max(80).default("English"),
        notes: z
          .string()
          .max(1200)
          .default("Use natural, specific business language. No unapproved promises."),
      })
      .prefault({}),
    hostingCosts: z
      .string()
      .max(1500)
      .default(
        "Hosting, domains and third-party subscriptions are separate; confirm actual costs with the client.",
      ),
    services: z.array(priceServiceSchema).min(1).max(100),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (new Set(p.services.map((s) => s.id)).size !== p.services.length)
      ctx.addIssue({
        code: "custom",
        path: ["services"],
        message: "Service IDs must be unique within a profile",
      });
  });
export type PricingProfile = z.infer<typeof pricingProfileSchema>;
export const overrideSchema = z
  .object({
    profileId: z.string().max(100).optional(),
    serviceId: z.string().max(100),
    currency: currencySchema,
    symbol: z.string().min(1).max(12),
    min: moneySchema,
    max: moneySchema,
    reason: z.string().min(10).max(2000),
  })
  .strict()
  .refine((v) => v.min <= v.max, "Minimum must not exceed maximum");
export const requirementsSchema = z
  .object({
    serviceId: z.string().max(100).default(""),
    scope: z.string().max(6000).default(""),
    timeline: z.string().max(1000).default(""),
    confirmed: z.boolean().default(false),
  })
  .strict();

const serviceDefinitions = [
  ["landing-page", "Landing page", ["Landing pages"], 80000, 150000, 150, 350],
  ["business-website", "Business website", ["Website development"], 150000, 350000, 300, 800],
  [
    "website-redesign",
    "Website redesign",
    ["Website modernization", "Website redesign"],
    100000,
    300000,
    250,
    800,
  ],
  ["ecommerce", "E-commerce website", ["E-commerce development"], 250000, 700000, 500, 1500],
  ["booking-system", "Booking system", ["Booking systems"], 200000, 500000, 400, 1200],
  ["ai-chatbot", "AI chatbot", ["AI chatbot integration"], 150000, 400000, 250, 750],
  [
    "automation",
    "Business automation",
    ["Business automation", "CRM systems", "API integrations"],
    200000,
    800000,
    300,
    1500,
  ],
  ["dashboard", "Custom dashboard", ["Custom dashboards"], 300000, 1000000, 500, 2000],
  [
    "web-application",
    "Custom web application",
    ["Custom web applications"],
    500000,
    3000000,
    800,
    5000,
  ],
  [
    "maintenance",
    "Monthly maintenance",
    ["Website maintenance", "Technical SEO"],
    25000,
    100000,
    50,
    200,
  ],
] as const;
export function defaultPricingProfiles(): PricingProfile[] {
  return [
    pricingProfileSchema.parse({
      id: "nigeria",
      name: "Nigeria",
      currency: "NGN",
      symbol: "₦",
      countries: ["Nigeria"],
      fallback: false,
      priority: 100,
      minimumProjectBudget: 80000,
      paymentMethods: ["Local bank transfer in NGN"],
      communication: {
        tone: "approachable",
        language: "English",
        notes:
          "Be natural, professional and approachable. Recommend only solutions justified by the actual business requirements.",
      },
      services: serviceDefinitions.map(([id, name, aliases, min, max]) => ({
        id,
        name,
        aliases: [...aliases],
        min,
        max,
        maxPlus: id === "web-application",
        recurring: id === "maintenance",
      })),
    }),
    pricingProfileSchema.parse({
      id: "international",
      name: "International",
      currency: "USD",
      symbol: "$",
      countries: [],
      fallback: true,
      priority: 0,
      minimumProjectBudget: 150,
      paymentMethods: [
        "Approved international payment methods, agreed with the client",
        "USDC where appropriate and explicitly agreed",
      ],
      services: serviceDefinitions.map(([id, name, aliases, , , min, max]) => ({
        id,
        name,
        aliases: [...aliases],
        min,
        max,
        maxPlus: id === "web-application",
        recurring: id === "maintenance",
      })),
    }),
  ];
}
export async function pricingProfiles(db: Db): Promise<PricingProfile[]> {
  return (await db.query("SELECT value FROM pricing_profiles ORDER BY id")).rows.map((r) =>
    pricingProfileSchema.parse(r.value),
  );
}
export async function seedPricing(db: Db) {
  if ((await db.query("SELECT 1 FROM cursors WHERE key='pricing-defaults-seeded'")).rows.length)
    return;
  for (const p of defaultPricingProfiles())
    await db.query("INSERT INTO pricing_profiles(id,value) VALUES($1,$2) ON CONFLICT DO NOTHING", [
      p.id,
      JSON.stringify(p),
    ]);
  await db.query(
    "INSERT INTO cursors(key,value) VALUES('pricing-defaults-seeded','{}') ON CONFLICT DO NOTHING",
  );
}
const countryKey = (v: string) => {
  const s = v.trim().toLowerCase();
  const alias = (
    {
      ng: "nigeria",
      nga: "nigeria",
      nigeria: "nigeria",
      us: "united states",
      usa: "united states",
      uk: "united kingdom",
      gb: "united kingdom",
    } as Record<string, string>
  )[s];
  if (alias) return alias;
  if (/^[a-z]{2}$/.test(s)) {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(s.toUpperCase());
    return !name || name === s.toUpperCase() || name === "Unknown Region" ? "" : name.toLowerCase();
  }
  return s;
};
export function verifiedLocation(lead: any) {
  return (
    lead.location_verified === true &&
    !!lead.country?.trim() &&
    !!countryKey(lead.country) &&
    !/^(unknown|unverified|not known|n\/?a|tbd|international|global|worldwide|other)$/i.test(
      lead.country.trim(),
    ) &&
    !!lead.location_source_url
  );
}
export function selectPricingProfile(lead: any, profiles: PricingProfile[]): PricingProfile | null {
  if (!verifiedLocation(lead)) return null;
  const enabled = profiles.filter((p) => p.enabled);
  const country = countryKey(lead.country);
  const override = overrideSchema.safeParse(lead.pricing_override);
  if (override.success && override.data.profileId) {
    const selected = enabled.find((p) => p.id === override.data.profileId);
    if (selected) return selected;
    return null;
  }
  const exact = enabled
    .filter((p) => p.countries.some((c) => countryKey(c) === country))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  if (exact[0]) return exact[0];
  // Removing/disabling Nigeria's price profile must never silently quote USD to Nigerian contacts.
  if (country === "nigeria") return null;
  return (
    enabled
      .filter((p) => p.fallback)
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))[0] ?? null
  );
}
export function matchingService(profile: PricingProfile, service?: string | null) {
  const key = service?.toLowerCase().trim();
  return (
    profile.services.find(
      (s) =>
        s.enabled &&
        (s.id === service ||
          s.name.toLowerCase() === key ||
          s.aliases.some((a) => a.toLowerCase() === key)),
    ) ?? null
  );
}
export function formatMoney(value: number, currency: string, symbol?: string) {
  if (!Number.isFinite(value) || value < 0) throw new Error("Invalid money");
  currencySchema.parse(currency);
  return `${symbol ?? currency} ${new Intl.NumberFormat("en-US", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }).format(value)}`;
}
export function formatRange(
  min: number,
  max: number,
  currency: string,
  symbol?: string,
  maxPlus = false,
) {
  if (min > max) throw new Error("Invalid price range");
  return `${formatMoney(min, currency, symbol)}–${formatMoney(max, currency, symbol)}${maxPlus ? "+" : ""}`;
}
export type Valuation = {
  min: number | null;
  max: number | null;
  currency: string | null;
  symbol: string | null;
  profileId: string | null;
  serviceId: string | null;
  serviceName: string | null;
  confidence: number;
  explanation: string;
  maxPlus: boolean;
  recurring: boolean;
};
export function estimateOpportunity(
  lead: any,
  profiles: PricingProfile[],
  service?: string | null,
): Valuation {
  const empty: Valuation = {
    min: null,
    max: null,
    currency: null,
    symbol: null,
    profileId: null,
    serviceId: null,
    serviceName: null,
    confidence: 0,
    explanation:
      "Verified business location and a relevant enabled service are required before estimating.",
    maxPlus: false,
    recurring: false,
  };
  const p = selectPricingProfile(lead, profiles);
  if (!p) return empty;
  const override = overrideSchema.safeParse(lead.pricing_override);
  const item = matchingService(
    p,
    override.success
      ? override.data.serviceId
      : (service ??
          lead.project_requirements?.serviceId ??
          lead.recommended_service_id ??
          lead.opportunity?.service),
  );
  if (!item)
    return {
      ...empty,
      profileId: p.id,
      currency: p.currency,
      symbol: p.symbol,
      explanation: "No matching enabled regional service; clarify scope or configure a service.",
    };
  if (override.success)
    return {
      min: override.data.min,
      max: override.data.max,
      currency: override.data.currency,
      symbol: override.data.symbol,
      profileId: p.id,
      serviceId: item.id,
      serviceName: item.name,
      confidence: 0.95,
      explanation: `Owner-approved prospect estimate override: ${override.data.reason}. This is still nonbinding until a quotation is explicitly approved.`,
      maxPlus: false,
      recurring: item.recurring,
    };
  const minimum = item.recurring ? item.min : Math.max(item.min, p.minimumProjectBudget);
  if (minimum > item.max)
    return {
      ...empty,
      profileId: p.id,
      currency: p.currency,
      symbol: p.symbol,
      serviceId: item.id,
      serviceName: item.name,
      explanation: "Regional minimum budget exceeds this service range; owner review required.",
    };
  const findings = lead.audits?.[0]?.findings ?? [];
  const verified = findings.some((f: any) => f.verified);
  const scoped = lead.project_requirements?.confirmed === true;
  return {
    min: minimum,
    max: item.max,
    currency: p.currency,
    symbol: p.symbol,
    profileId: p.id,
    serviceId: item.id,
    serviceName: item.name,
    confidence: scoped ? 0.8 : verified ? 0.6 : 0.35,
    explanation: `Independent ${p.currency} service range for ${item.name}, selected using a verified business location${scoped ? " and owner-reviewed scope" : "; scope needs confirmation"}. This reflects the configured service, not an assumption about the business budget.`,
    maxPlus: item.maxPlus,
    recurring: item.recurring,
  };
}
export async function storeValuation(
  db: Db,
  lead: any,
  profiles: PricingProfile[],
  service?: string | null,
) {
  const v = estimateOpportunity(lead, profiles, service);
  await db.query(
    `UPDATE businesses SET estimated_min=$2,estimated_max=$3,estimate_currency=$4,pricing_profile_id=$5,recommended_service_id=$6,estimation_confidence=$7,estimation_explanation=$8,estimate_recurring=$9 WHERE id=$1`,
    [
      lead.id,
      v.min,
      v.max,
      v.currency,
      v.profileId,
      v.serviceId,
      v.confidence,
      v.explanation,
      v.recurring,
    ],
  );
  return v;
}
export function publicPricingContext(lead: any, profiles: PricingProfile[]) {
  const p = selectPricingProfile(lead, profiles);
  if (!p)
    return {
      locationConfirmed: false,
      mayQuote: false,
      instructions: "Ask for the business location and scope before discussing prices.",
    };
  return {
    locationConfirmed: true,
    mayQuote: !!lead.project_requirements?.scope,
    currency: p.currency,
    tone: p.communication.tone,
    language: p.communication.language,
    communicationNotes: p.communication.notes,
    serviceNames: p.services.filter((x) => x.enabled).map((x) => ({ id: x.id, name: x.name })),
    instructions:
      "Do not disclose profile selection rules or other regional prices. Never promise a binding quote, discount or payment instructions. Initial outreach must not include pricing.",
  };
}
export function pricingReply(lead: any, profiles: PricingProfile[], service?: string | null) {
  const p = selectPricingProfile(lead, profiles);
  if (!p)
    return "Before discussing pricing, could you confirm where your business operates and what you would like to build?";
  const scope = lead.project_requirements?.scope?.trim();
  const valuation = estimateOpportunity(lead, profiles, service);
  if (!scope || scope.length < 30 || valuation.min === null || valuation.max === null)
    return "I'd like to understand your requirements first. What would you like to build, which features matter most, and what timeline and budget range do you have in mind?";
  return `For ${valuation.serviceName?.toLowerCase()}, an indicative estimate is ${formatRange(valuation.min, valuation.max, valuation.currency!, valuation.symbol!, valuation.maxPlus)}${valuation.recurring ? " per month" : ""}. The final scope, timeline and quote need my review and your agreement. Could you confirm the features and timeline you have in mind?`;
}
