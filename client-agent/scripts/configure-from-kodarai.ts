import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { inheritedEnvironment } from "../src/config.js";
import { passwordHash } from "../src/security.js";
if (existsSync(".env"))
  throw new Error(
    "Existing .env preserved; edit it deliberately rather than regenerating encryption keys",
  );
const e = inheritedEnvironment(process.env);
const source = readFileSync("../scripts/migrate.mjs", "utf8");
const property = (name: string) => {
  const match = source.match(new RegExp(`${name}:\\s*"([^"\\r\\n]+)"`));
  if (!match) throw new Error(`Existing KodarAi database ${name} not found`);
  return match[1];
};
const migration = new URL("postgresql://localhost/postgres");
migration.hostname = property("host");
migration.port = "5432";
migration.username = property("user");
migration.password = property("password");
const ref = property("user").split(".").slice(1).join(".");
if (!ref) throw new Error("Linked KodarAi Supabase project reference not found");
const role = "client_agent_runtime";
const dbPassword = randomBytes(32).toString("base64url");
const runtime = new URL(migration);
runtime.username = `${role}.${ref}`;
runtime.password = dbPassword;
const initialPassword = randomBytes(24).toString("base64url");
const values: Record<string, string> = {
  NODE_ENV: "development",
  HOST: "127.0.0.1",
  PORT: "4310",
  APP_URL: "http://localhost:4310",
  DATABASE_URL: runtime.href,
  MIGRATION_DATABASE_URL: migration.href,
  CLIENT_AGENT_DB_ROLE: role,
  CLIENT_AGENT_DB_PASSWORD: dbPassword,
  DASHBOARD_INITIAL_PASSWORD: initialPassword,
  ADMIN_PASSWORD_HASH: passwordHash(initialPassword),
  SESSION_SECRET: randomBytes(32).toString("hex"),
  ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  OUTBOUND_ENABLED: "false",
  DRY_RUN: "true",
  AI_PROVIDER: "groq",
  GROQ_BASE_URL: "https://api.groq.com/openai/v1",
  GROQ_FAST_MODEL: "openai/gpt-oss-20b",
  GROQ_REASONING_MODEL: "openai/gpt-oss-120b",
};
for (const key of [
  "GROQ_API_KEY",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "EMAIL_REPLY_TO",
  "GOOGLE_PLACES_API_KEY",
  "PAGESPEED_API_KEY",
  "RESEND_WEBHOOK_SECRET",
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
])
  if (e[key]) values[key] = e[key]!;
writeFileSync(
  ".env",
  Object.entries(values)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join("\n") + "\n",
  { mode: 0o600, flag: "wx" },
);
console.log(
  "Created ignored .env: generated dashboard password/hash, session/encryption keys, restricted database-role credentials, and copied available KodarAi provider credentials. No secret values displayed.",
);
