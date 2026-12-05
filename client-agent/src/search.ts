import type { Config } from "./config.js";
import { activity, reserve, settings, usage, type Db } from "./db.js";
import { apiJson, publicFetch } from "./network.js";
import { hash, seal, unseal } from "./security.js";
import { DeferredJob } from "./ai.js";
const LOCAL = "http://127.0.0.1:8080";
export function searchEndpoint(c: Config) {
  const url = c.integrations.SEARXNG_URL;
  if (!url) return null;
  if (
    url.replace(/\/$/, "") === LOCAL &&
    (c.integrations.BUNDLED_SEARXNG === "true" || c.integrations.ALLOW_LOCAL_SEARXNG === "true")
  )
    return LOCAL;
  return url;
}
export async function searchHealth(db: Db, c: Config) {
  const url = searchEndpoint(c);
  if (!url) return { available: false, mode: "unconfigured" };
  try {
    const result =
      url === LOCAL
        ? await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) })
        : await publicFetch(`${url.replace(/\/$/, "")}/healthz`);
    const ok = "ok" in result ? result.ok : result.status === 200;
    return { available: ok, mode: url === LOCAL ? "bundled/local" : "external" };
  } catch {
    return { available: false, mode: url === LOCAL ? "bundled/local" : "external" };
  }
}
export async function searchBusinesses(db: Db, c: Config, query: string) {
  const endpoint = searchEndpoint(c);
  if (!endpoint) throw new Error("SearXNG is not configured");
  const cacheKey = `searxng-v2:${hash(endpoint + query)}`;
  const cached = (
    await db.query("SELECT value FROM cache WHERE key=$1 AND expires_at>now()", [cacheKey])
  ).rows[0];
  if (cached) return { ...JSON.parse(unseal(cached.value, c.ENCRYPTION_KEY)), cached: true };
  const daily = Math.max(0, Math.min(1000, Number(c.integrations.SEARXNG_DAILY_SEARCHES ?? 25)));
  const perMinute = Math.max(
    1,
    Math.min(30, Number(c.integrations.SEARXNG_SEARCHES_PER_MINUTE ?? 6)),
  );
  if (!(await reserve(db, `searxng-minute:${Math.floor(Date.now() / 60000)}`, 1, perMinute)))
    throw new DeferredJob(65, "Search rate limit");
  // Default 25/day stays below Mwmbl's 1,000/month anonymous quota for a single agent.
  if (!(await reserve(db, "searxng-search", 1, daily)))
    throw new DeferredJob(3600, "Daily search limit");
  const url = `${endpoint.replace(/\/$/, "")}/search?q=${encodeURIComponent(query.slice(0, 300))}&format=json&categories=general`;
  try {
    const res =
      endpoint === LOCAL
        ? await fetch(url, { signal: AbortSignal.timeout(15000) })
        : await publicFetch(url);
    const status = res.status;
    if (status === 429 || status >= 500) throw new Error("Search temporarily unavailable");
    if (status !== 200) throw new Error("Search request rejected");
    const data = "json" in res ? await res.json() : JSON.parse(res.text);
    if (!Array.isArray(data.results)) throw new Error("Search did not return JSON results");
    const value = {
      results: data.results
        .slice(0, 20)
        .map((r: any) => ({
          title: String(r.title ?? "").slice(0, 200),
          url: String(r.url ?? ""),
          content: String(r.content ?? "").slice(0, 3000),
          engines: (r.engines ?? [r.engine]).filter(Boolean),
        })),
      unresponsive_engines: (data.unresponsive_engines ?? []).map((r: any) =>
        String(r[0] ?? r).slice(0, 80),
      ),
    };
    const cacheHours = Math.max(0, Math.min(24, Number(c.integrations.SEARXNG_CACHE_HOURS ?? 12)));
    if (cacheHours)
      await db.query(
        "INSERT INTO cache(key,value,expires_at) VALUES($1,$2,now()+($3::integer*interval '1 hour')) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,expires_at=EXCLUDED.expires_at",
        [cacheKey, seal(JSON.stringify(value), c.ENCRYPTION_KEY), cacheHours],
      );
    await db.query(
      "INSERT INTO cursors(key,value) VALUES('searxng-health',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
      [
        JSON.stringify({
          available: true,
          at: new Date().toISOString(),
          results: value.results.length,
          engineFailures: value.unresponsive_engines,
        }),
      ],
    );
    return { ...value, cached: false };
  } catch (error) {
    await db.query(
      "INSERT INTO cursors(key,value) VALUES('searxng-health',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
      [
        JSON.stringify({
          available: false,
          at: new Date().toISOString(),
          reason: "Search unavailable or upstream engines failed",
        }),
      ],
    );
    await activity(
      db,
      "discovery",
      "SearXNG unavailable; other configured sources remain scheduled",
    );
    throw error;
  }
}
export async function placesSearchBridge(db: Db, c: Config, query: string) {
  if (c.integrations.SEARXNG_PLACES_ENABLED !== "true" || !c.integrations.GOOGLE_PLACES_API_KEY)
    return { results: [] };
  const s = await settings(db);
  if (!(await reserve(db, "api", s.discoveryCallCost, s.dailyApiBudget))) return { results: [] };
  const r = await apiJson("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": c.integrations.GOOGLE_PLACES_API_KEY,
      "X-Goog-FieldMask": "places.displayName,places.websiteUri,places.formattedAddress",
    },
    body: JSON.stringify({ textQuery: query, pageSize: 10 }),
  });
  await usage(db, "api", "searxng-google-places", s.discoveryCallCost);
  return {
    results: (r.places ?? [])
      .filter((p: any) => p.websiteUri)
      .map((p: any) => ({
        title: p.displayName?.text ?? "Business",
        url: p.websiteUri,
        content: p.formattedAddress ?? "",
      })),
  };
}
