import type { Config } from "./config.js";
import { activity, type Db } from "./db.js";
export function startSelfCheck(db: Db, c: Config, request: typeof fetch = fetch) {
  if (c.integrations.SELF_HEALTHCHECK_ENABLED !== "true") return () => {};
  const seconds = Math.max(60, Math.min(3600, Number(c.integrations.SELF_HEALTHCHECK_INTERVAL_SECONDS ?? 300)));
  let active = true;
  let checking = false;
  const check = async () => {
    if (!active || checking) return;
    checking = true;
    try {
      const result = await request(`${c.APP_URL.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(15000), redirect: "error", cache: "no-store" });
      if (!result.ok) throw new Error("Health check failed");
      await result.body?.cancel();
    } catch {
      await activity(db, "health", "Public application self-check failed; external monitoring may be needed").catch(() => {});
    } finally { checking = false; }
  };
  const timer = setInterval(() => void check(), seconds * 1000);
  timer.unref();
  return () => { active = false; clearInterval(timer); };
}
