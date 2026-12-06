import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
const local = parseEnv(readFileSync(".env", "utf8"));
const origin = process.env.VERIFY_APP_URL ?? "https://kodarai-client-agent.onrender.com";
let cookie = "",
  csrf = "";
async function request(path: string, body?: object) {
  const r = await fetch(origin + path, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      Cookie: cookie,
      "X-CSRF-Token": csrf,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (path === "/api/login") cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  if (!r.ok) throw new Error(`Production ${path} returned HTTP ${r.status}`);
  return r.json();
}
const health = await request("/health");
csrf = (await request("/api/login", { password: local.DASHBOARD_INITIAL_PASSWORD })).csrf;
const state = await request("/api/state");
const integrations = await request("/api/integrations");
const operation = await request("/api/operation");
let commandMenu: any = null;
if (process.env.SYNC_TELEGRAM_COMMANDS === "true")
  commandMenu = await request("/api/integrations/telegram/commands", {});
let diagnostics: any = null;
try {
  diagnostics = await request("/api/diagnostics");
} catch {
  /* The pre-fix deployment does not have this endpoint. */
}
console.log(
  JSON.stringify({
    health,
    operating: {
      mode: state.settings.mode,
      paused: state.settings.paused,
      activated: state.settings.activated,
      activationErrors: operation.activationErrors,
    },
    commandMenu,
    providers: {
      groq: state.providers.ai,
      telegram: state.providers.telegram,
      searxng: state.providers.searxng,
    },
    telegram: integrations.integrations
      .find((i: any) => i.id === "telegram")
      ?.fields.map((f: any) => ({ key: f.key, configured: f.configured, source: f.source })),
    diagnostics,
  }),
);
