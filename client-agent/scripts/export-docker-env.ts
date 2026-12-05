import { parseEnv } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
const source = parseEnv(readFileSync(".env", "utf8"));
const excluded = new Set(["MIGRATION_DATABASE_URL", "CLIENT_AGENT_DB_PASSWORD", "CLIENT_AGENT_DB_ROLE", "DASHBOARD_INITIAL_PASSWORD", "POSTGRES_PASSWORD"]);
const values = { ...Object.fromEntries(Object.entries(source).filter(([key]) => !excluded.has(key))), NODE_ENV: "production", HOST: "0.0.0.0", BUNDLED_SEARXNG: "true", INTEGRATED_WORKER: "true" };
if (Object.values(values).some((value) => /[\r\n]/.test(value))) throw new Error("Docker env values must be single-line");
writeFileSync(".env.docker", Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600 });
console.log("Created ignored .env.docker for Docker --env-file; privileged migration credentials and initial password were excluded.");
