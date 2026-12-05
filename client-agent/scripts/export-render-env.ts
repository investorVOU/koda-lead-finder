import { parseEnv } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
const e = parseEnv(readFileSync(".env", "utf8"));
const exclude = new Set([
  "MIGRATION_DATABASE_URL",
  "CLIENT_AGENT_DB_PASSWORD",
  "CLIENT_AGENT_DB_ROLE",
  "DASHBOARD_INITIAL_PASSWORD",
  "POSTGRES_PASSWORD",
]);
const values = {
  ...Object.fromEntries(Object.entries(e).filter(([key]) => !exclude.has(key))),
  NODE_ENV: "production",
  HOST: "0.0.0.0",
  APP_URL: process.env.RENDER_APP_URL ?? "https://REPLACE-WITH-YOUR-RENDER-SERVICE.onrender.com",
};
writeFileSync(
  ".env.render",
  Object.entries(values)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join("\n") + "\n",
  { mode: 0o600 },
);
console.log(
  "Wrote ignored .env.render for import into BOTH Render services. Replace APP_URL with your final HTTPS URL. Privileged migration credentials and the initial owner password were excluded.",
);
