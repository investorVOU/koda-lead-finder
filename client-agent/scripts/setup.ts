import { createInterface } from "node:readline/promises";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { passwordHash } from "../src/security.js";
import { inheritedEnvironment } from "../src/config.js";
if (existsSync(".env"))
  throw new Error(
    ".env already exists; edit it or use npm run password to rotate the owner password",
  );
const input = createInterface({ input: process.stdin, output: process.stdout });
const password = await input.question(
  "Choose the private dashboard password (visible locally; at least 14 characters): ",
);
input.close();
if (password.length < 14) throw new Error("Use at least 14 characters");
const e = inheritedEnvironment(process.env);
const pgPassword = randomBytes(24).toString("hex");
const values: Record<string, string> = {
  NODE_ENV: "development",
  HOST: "127.0.0.1",
  PORT: "4310",
  APP_URL: "http://localhost:4310",
  POSTGRES_PASSWORD: pgPassword,
  DATABASE_URL: `postgresql://client_agent:${pgPassword}@localhost:5433/client_agent`,
  ADMIN_PASSWORD_HASH: passwordHash(password),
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
  "Created ignored client-agent/.env with private secrets and available KodarAi provider credentials. Outbound is disabled.",
);
