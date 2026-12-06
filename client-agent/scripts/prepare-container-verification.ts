import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { randomBytes } from "node:crypto";
import { passwordHash } from "../src/security.js";
const existing = parseEnv(readFileSync(".env", "utf8"));
const password = randomBytes(24).toString("base64url"),
  databasePassword = randomBytes(24).toString("base64url");
mkdirSync(".tmp", { recursive: true });
const env = (path: string, values: Record<string, string>) =>
  writeFileSync(
    path,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n",
    { mode: 0o600 },
  );
env(".tmp/fixture-db.env", {
  POSTGRES_DB: "client_agent",
  POSTGRES_USER: "client_agent",
  POSTGRES_PASSWORD: databasePassword,
});
env(".tmp/fixture.env", {
  NODE_ENV: "production",
  HOST: "0.0.0.0",
  PORT: "4310",
  APP_URL: "https://fixture.invalid",
  DATABASE_URL: `postgresql://client_agent:${databasePassword}@kodarai-fixture-db:5432/client_agent`,
  SESSION_SECRET: randomBytes(32).toString("hex"),
  ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  ADMIN_PASSWORD_HASH: passwordHash(password),
  OUTBOUND_ENABLED: "false",
  DRY_RUN: "true",
  OUTBOUND_HARD_DISABLED: "true",
  BUNDLED_SEARXNG: "true",
  INTEGRATED_WORKER: "true",
  WORKER_CONCURRENCY: "1",
  WORKER_NOTIFICATIONS: "false",
  GOOGLE_PLACES_API_KEY: existing.GOOGLE_PLACES_API_KEY ?? "",
  SEARXNG_PLACES_ENABLED: "true",
  SEARXNG_RESULTS_PER_QUERY: "4",
  CONTACT_MAX_PAGES: "4",
});
env(".tmp/fixture-client.env", {
  VERIFY_AGENT_URL: "http://localhost:4320",
  VERIFY_AGENT_ORIGIN: "https://fixture.invalid",
  VERIFY_OWNER_PASSWORD: password,
  VERIFY_REPORT_PREFIX: "container-bundled",
});
console.log(
  "Prepared ignored, isolated container verification configuration; no production database or outbound credentials were copied.",
);
