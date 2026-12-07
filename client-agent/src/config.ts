import { z } from "zod";
import { readFileSync, existsSync } from "node:fs";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import { discoveryStrategySchema, defaultStrategies } from "./strategies.js";

const inheritedKeys = [
  "GROQ_API_KEY",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "EMAIL_REPLY_TO",
  "RESEND_WEBHOOK_SECRET",
  "GOOGLE_PLACES_API_KEY",
  "PAGESPEED_API_KEY",
  "DATABASE_URL",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "META_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "BREVO_API_KEY",
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASSWORD",
];
export function inheritedEnvironment(input: Record<string, string | undefined>) {
  const compiled = import.meta.url.replaceAll("\\", "/").includes("/dist/server/");
  const path = fileURLToPath(new URL(compiled ? "../../../.env" : "../../.env", import.meta.url));
  const fallback = path;
  const parent = existsSync(path)
    ? parseEnv(readFileSync(path, "utf8"))
    : existsSync(fallback)
      ? parseEnv(readFileSync(fallback, "utf8"))
      : {};
  const shared = Object.fromEntries(
    inheritedKeys.filter((k) => parent[k]).map((k) => [k, parent[k]]),
  );
  if (!shared.WHATSAPP_ACCESS_TOKEN && parent.WHATSAPP_CLOUD_ACCESS_TOKEN)
    shared.WHATSAPP_ACCESS_TOKEN = parent.WHATSAPP_CLOUD_ACCESS_TOKEN;
  return {
    ...shared,
    ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== "")),
  };
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).default(4310),
  HOST: z.string().default("127.0.0.1"),
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().url().default("http://localhost:4310"),
  SESSION_SECRET: z.string().min(32),
  ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i),
  ADMIN_PASSWORD_HASH: z.string().startsWith("scrypt:"),
  OUTBOUND_ENABLED: z.enum(["true", "false"]).default("false"),
  DRY_RUN: z.enum(["true", "false"]).default("true"),
});
export type Config = z.infer<typeof envSchema> & {
  integrations: Record<string, string | undefined>;
};
export function loadConfig(input = process.env): Config {
  const merged = inheritedEnvironment(input);
  const config = envSchema.parse(merged);
  if (config.NODE_ENV === "production" && !config.APP_URL.startsWith("https://"))
    throw new Error("Production APP_URL must use HTTPS");
  return {
    ...config,
    integrations: {
      AI_PROVIDER: "groq",
      GROQ_BASE_URL: "https://api.groq.com/openai/v1",
      ...merged,
    },
  };
}
export const stages = [
  "Discovered",
  "Researching",
  "Qualified",
  "Ready for outreach",
  "Contacted",
  "Responded",
  "Interested",
  "Meeting scheduled",
  "Proposal sent",
  "Negotiating",
  "Won",
  "Lost",
  "Suppressed",
] as const;
export const countryPolicySchema = z.object({
  enabled: z.boolean({ error: "expected boolean true or false" }),
  basis: z.enum(["explicit_opt_in", "reviewed_business_contact"], {
    error: 'expected "explicit_opt_in" or "reviewed_business_contact"',
  }),
  reviewNote: z.string()
    .min(10, "expected 10–2000 characters of jurisdiction review evidence")
    .max(2000, "expected 10–2000 characters of jurisdiction review evidence"),
}).strict();
export const recipientTimezonesSchema = z.record(
  z.string().min(2).max(100),
  z.string().refine((v) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  }, "expected a valid IANA timezone, for example Africa/Lagos or America/New_York"),
);
export const qualificationWeightsSchema = z
  .object({
    need: z.number().min(0).default(30),
    intent: z.number().min(0).default(25),
    fit: z.number().min(0).default(15),
    activity: z.number().min(0).default(5),
    value: z.number().min(0).default(5),
    contact: z.number().min(0).default(10),
    confidence: z.number().min(0).default(10),
  })
  .strict();
export const settingsSchema = z
  .object({
    mode: z.enum(["research", "approval", "autonomous"]).default("research"),
    activated: z.boolean().default(false),
    paused: z.boolean().default(true),
    emailPaused: z.boolean().default(false),
    whatsappPaused: z.boolean().default(false),
    operation: z
      .object({
        overrideEnvironment: z.boolean().default(false),
        dryRun: z.boolean().default(true),
        outboundEnabled: z.boolean().default(false),
        emergencyStop: z.boolean().default(false),
      })
      .prefault({}),
    notifications: z
      .object({
        enabled: z.boolean().default(true),
        frequencyMinutes: z.number().int().min(0).max(1440).default(0),
        minLeadScore: z.number().min(0).max(100).default(80),
        events: z
          .record(z.string(), z.boolean())
          .default({
            high_quality_lead: true,
            interested: true,
            email_reply: true,
            whatsapp_reply: true,
            proposal_request: true,
            meeting: true,
            daily_report: true,
            agent_error: true,
            quota_exhaustion: true,
            worker_failure: true,
          })
          .transform((value): Record<string, boolean> => ({ worker_recovery: true, ...value })),
      })
      .prefault({}),
    countries: z
      .array(z.string().min(2).max(80))
      .min(1)
      .max(50)
      .default([
        "United States",
        "United Kingdom",
        "Canada",
        "Australia",
        "United Arab Emirates",
        "Germany",
        "Netherlands",
        "Nigeria",
      ]),
    cities: z.array(z.string().max(100)).max(100).default([]),
    industries: z
      .array(z.string().min(2).max(100))
      .min(1)
      .max(100)
      .default([
        "dental clinics",
        "real estate",
        "automotive dealerships",
        "construction",
        "hospitality",
        "restaurants",
        "law firms",
        "logistics",
        "retail",
        "professional services",
        "startups",
        "manufacturing",
        "local services",
        "e-commerce",
      ]),
    languages: z.array(z.string().max(50)).min(1).default(["English"]),
    businessSizes: z.array(z.string().max(80)).default(["small business", "medium business"]),
    timezones: recipientTimezonesSchema.default({}),
    strategies: z.array(discoveryStrategySchema).max(30).default(defaultStrategies()),
    tone: z.enum(["direct", "friendly", "formal"]).default("direct"),
    messageMaxWords: z.number().int().min(60).max(400).default(160),
    minScore: z.number().min(0).max(100).default(70),
    dailyDiscovery: z.number().int().min(0).max(1000).default(100),
    dailyAudits: z.number().int().min(0).max(500).default(50),
    dailyOutreach: z.number().int().min(0).max(100).default(10),
    dailyAiBudget: z.number().min(0).max(1000).default(2),
    dailyApiBudget: z.number().min(0).max(1000).default(5),
    discoveryCallCost: z.number().min(0).max(10).default(0.1),
    aiInputPerMillion: z.number().min(0).default(0),
    aiOutputPerMillion: z.number().min(0).default(0),
    aiReservePerCall: z.number().positive().max(10).default(0.05),
    model: z.string().min(1).max(100).default("openai/gpt-oss-20b"),
    conversationModel: z.string().min(1).max(100).default("openai/gpt-oss-120b"),
    groqRpm: z.number().int().min(1).max(1000).default(20),
    groqRpd: z.number().int().min(1).max(10000).default(900),
    groqTpm: z.number().int().min(1000).max(1000000).default(7000),
    groqTpd: z.number().int().min(1000).max(10000000).default(180000),
    weights: qualificationWeightsSchema.prefault({}),
    followupDays: z.array(z.number().int().min(1).max(60)).max(3).default([4, 10]),
    businessHours: z
      .object({
        start: z.number().int().min(0).max(23),
        end: z.number().int().min(1).max(24),
        weekdays: z.array(z.number().int().min(0).max(6)).min(1),
      })
      .refine((v) => v.start < v.end, "Start must precede end")
      .default({ start: 9, end: 17, weekdays: [1, 2, 3, 4, 5] }),
    countryPolicies: z.record(z.string().min(2).max(100), countryPolicySchema).default({}),
    emailProvider: z.enum(["resend", "brevo", "gmail", "smtp"]).default("resend"),
    providerAllowsBusinessOutreach: z.boolean().default(false),
    providerPolicyUrl: z.string().max(1000).default(""),
    senderVerified: z.boolean().default(false),
    monitoredMailbox: z.boolean().default(false),
    bounceThreshold: z.number().min(0).max(0.04).default(0.03),
    complaintThreshold: z.number().min(0).max(0.0008).default(0.0005),
    errorThreshold: z.number().int().min(1).max(20).default(3),
    discoveryIntervalMinutes: z.number().int().min(5).max(1440).default(60),
    retentionDays: z.number().int().min(30).max(3650).default(365),
    sources: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          kind: z.enum(["json", "rss", "directory", "kodarai"]),
          url: z.string().url(),
          termsAccepted: z.boolean(),
          attribution: z.string().max(1000).default(""),
        }),
      )
      .max(30)
      .default([]),
    finder: z
      .object({
        paused: z.boolean().default(true),
        scheduled: z.boolean().default(true),
        keywords: z
          .array(z.string().max(150))
          .default(["website redesign", "looking for a developer"]),
        services: z.array(z.string().max(150)).default([]),
        searxngEnabled: z.boolean().default(true),
        osmEnabled: z.boolean().default(false),
        osmAreas: z
          .array(
            z.object({
              country: z.string().max(100),
              city: z.string().max(100),
              south: z.number().min(-90).max(90),
              west: z.number().min(-180).max(180),
              north: z.number().min(-90).max(90),
              east: z.number().min(-180).max(180),
              tag: z.string().regex(/^[a-z_]+=[a-z_]+$/),
            }),
          )
          .max(50)
          .default([]),
        dailyPages: z.number().int().min(0).max(2000).default(100),
      })
      .prefault({}),
  })
  .strict();
export type Settings = z.infer<typeof settingsSchema>;
export const defaults = settingsSchema.parse({});
export const profileSchema = z
  .object({
    name: z.string().max(160).default(""),
    businessName: z.string().max(160).default(""),
    bio: z.string().max(3000).default(""),
    postalAddress: z.string().max(500).default(""),
    skills: z.array(z.string().max(100)).max(100).default([]),
    services: z
      .array(z.string().max(160))
      .max(50)
      .default([
        "Website development",
        "Website modernization",
        "E-commerce development",
        "Landing pages",
        "Custom web applications",
        "Mobile applications",
        "AI chatbot integration",
        "Business automation",
        "CRM systems",
        "Booking systems",
        "Custom dashboards",
        "API integrations",
        "Website maintenance",
        "Technical SEO",
        "Blockchain development",
      ]),
    portfolio: z
      .array(
        z.object({
          title: z.string().max(200),
          url: z.string().url(),
          description: z.string().max(2000),
        }),
      )
      .max(50)
      .default([]),
    github: z.string().max(500).default(""),
    caseStudies: z.string().max(6000).default(""),
    pricing: z.string().max(3000).default(""),
    minBudget: z.number().min(0).default(0),
    preferredProjects: z.string().max(2000).default(""),
    availability: z.string().max(1000).default(""),
    channels: z.array(z.string().max(50)).default(["email"]),
    bookingUrl: z.string().max(1000).default(""),
    paymentPreferences: z.string().max(2000).default(""),
    faq: z.string().max(5000).default(""),
  })
  .strict();
export type Profile = z.infer<typeof profileSchema>;
