import { parseEnv } from "node:util";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { inheritedEnvironment } from "../src/config.js";
import { integrationRegistry } from "../src/integration-registry.js";
const local = parseEnv(readFileSync(".env", "utf8"));
const previous = existsSync(".env.render") ? parseEnv(readFileSync(".env.render", "utf8")) : {};
const nonempty = (e: Record<string, string | undefined>) =>
  Object.fromEntries(
    Object.entries(e).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "",
    ),
  );
// Existing cloud credentials win; never replace a working cloud secret with an empty local value.
const values: Record<string, string> = {
  ...nonempty(inheritedEnvironment(local)),
  ...nonempty(previous),
};
for (const key of [
  "MIGRATION_DATABASE_URL",
  "CLIENT_AGENT_DB_PASSWORD",
  "CLIENT_AGENT_DB_ROLE",
  "DASHBOARD_INITIAL_PASSWORD",
  "POSTGRES_PASSWORD",
])
  delete values[key];
const live =
  process.argv.includes("--live") ||
  (!process.argv.includes("--research") &&
    values.OUTBOUND_ENABLED === "true" &&
    values.DRY_RUN === "false");
Object.assign(values, {
  NODE_ENV: "production",
  HOST: "0.0.0.0",
  APP_URL: process.env.RENDER_APP_URL ?? "https://kodarai-client-agent.onrender.com",
  AI_PROVIDER: "groq",
  BUNDLED_SEARXNG: "true",
  INTEGRATED_WORKER: "true",
  WORKER_NOTIFICATIONS: "true",
  SELF_HEALTHCHECK_ENABLED: "true",
  SELF_HEALTHCHECK_INTERVAL_SECONDS: "300",
  WORKER_CONCURRENCY: "1",
  WORKER_EXPECTED_INSTANCES: "1",
  DATABASE_POOL_MAX: "4",
  SEARXNG_URL: "http://127.0.0.1:8080",
  SEARXNG_PLACES_ENABLED: values.GOOGLE_PLACES_API_KEY ? "true" : "false",
  OUTBOUND_ENABLED: String(live),
  DRY_RUN: String(!live),
  OUTBOUND_HARD_DISABLED: "false",
});
values.SEARXNG_SECRET_KEY ||= randomBytes(32).toString("hex");
values.WHATSAPP_VERIFY_TOKEN ||= randomBytes(32).toString("hex");
values.INBOUND_WEBHOOK_SECRET ||= randomBytes(32).toString("hex");
for (const integration of integrationRegistry)
  for (const field of integration.fields) if (field.default) values[field.key] ||= field.default;
for (const key of ["DATABASE_URL", "ADMIN_PASSWORD_HASH", "SESSION_SECRET", "ENCRYPTION_KEY"])
  if (!values[key])
    throw new Error(
      `Missing canonical ${key}; run setup without rotating existing database encryption keys`,
    );
writeFileSync(
  ".env.render",
  Object.entries(values)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join("\n") + "\n",
  { mode: 0o600 },
);
const missing = integrationRegistry.flatMap((i) =>
  i.fields
    .filter((f) => f.required && !values[f.key])
    .map((f) => `${i.name}: ${f.key} — obtain from ${i.links[0]?.url ?? "your provider"}`),
);
// These are provider-issued secrets, not values that can be fabricated locally.
if (!values.RESEND_WEBHOOK_SECRET)
  missing.push(
    "Resend: RESEND_WEBHOOK_SECRET — copy the signing secret from the existing Resend webhook; preserve any value already configured in Render.",
  );
writeFileSync(".env.render.missing.txt", missing.join("\n") + "\n", { mode: 0o600 });
console.log(
  JSON.stringify({
    file: ".env.render (ignored)",
    appUrl: values.APP_URL,
    liveOutboundPermitted: live,
    dryRun: !live,
    serviceFlags:
      "bundled search, integrated worker, notifications and 5-minute self-checks enabled",
    missingProviderFields: missing.length,
    note: "Existing cloud credentials and core keys preserved. Missing provider-issued credentials were omitted, not fabricated or blanked. Review .env.render.missing.txt. Dashboard activation and per-contact eligibility still apply.",
  }),
);
