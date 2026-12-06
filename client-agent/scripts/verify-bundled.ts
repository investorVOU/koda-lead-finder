import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { parseEnv } from "node:util";
// Owner-authorized real-source verification. Never activates outbound or uses Groq.
const env = parseEnv(readFileSync(".env", "utf8"));
const base = process.env.VERIFY_AGENT_URL ?? "http://localhost:4320";
const origin = process.env.VERIFY_AGENT_ORIGIN ?? base;
const prefix = process.env.VERIFY_REPORT_PREFIX ?? "bundled";
let csrf = "", cookie = "";
async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch(`${base}/api${path}`, { method, headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie, "X-CSRF-Token": csrf }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  if (path === "/login") cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  const data = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${data.error ?? "Request failed"}`);
  return data;
}
const login = await api("/login", "POST", { password: process.env.VERIFY_OWNER_PASSWORD ?? env.DASHBOARD_INITIAL_PASSWORD }); csrf = login.csrf;
const original = (await api("/state")).settings;
mkdirSync(".tmp", { recursive: true });
writeFileSync(`.tmp/${prefix}-settings.before.json`, JSON.stringify(original), { mode: 0o600 });
const report: any = { startedAt: new Date().toISOString(), queries: [], observations: [], outbound: "disabled", groq: "disabled in test container" };
const latencies: number[] = [];
const monitor = setInterval(() => {
  const start = Date.now();
  void fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) }).then((r) => { if (r.ok) latencies.push(Date.now() - start); else report.observations.push(`Health HTTP ${r.status}`); }).catch(() => report.observations.push("Health request failed"));
}, 2000);
try {
  await api("/operation", "POST", { action: "pause" });
  for (const [industry, city] of [["car dealerships", "Lagos"], ["real estate companies", "Abuja"], ["construction companies", "Port Harcourt"]]) {
    const current = (await api("/state")).settings;
    await api("/settings", "PUT", { ...current, mode: "research", activated: false, paused: true, countries: ["Nigeria"], cities: [city], industries: [industry], strategies: current.strategies.map((s: any) => ({ ...s, enabled: false })), dailyAudits: 0, finder: { ...current.finder, paused: false, scheduled: false, keywords: [], services: [], searxngEnabled: true, osmEnabled: false } });
    const query = `${industry} ${city} Nigeria`;
    const search = await api("/integrations/searxng/search", "POST", { query });
    report.queries.push({ query, jsonResults: search.results.length, upstreamFailures: search.unresponsive_engines, cached: search.cached });
    // Start the durable worker through the same owner control used by the dashboard, with no URLs supplied.
    await api("/finder/control", "POST", { action: "start", keyword: "" });
    const before = Date.now();
    let found: any[] = [];
    while (Date.now() - before < 360000) {
      const leads = await api(`/leads?search=&country=Nigeria`);
      found = leads.filter((l: any) => l.source === "searxng" && l.city === city && l.industry === industry);
      const finished = found.filter((l: any) => ["done", "blocked", "no_contacts"].includes(l.scraping?.state));
      if (found.length && finished.length === found.length) break;
      if (Date.now() - before > 120000 && found.some((l: any) => (l.contacts?.length ?? 0) > 0)) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
    const rows = await api(`/finder/contacts?channel=all&country=Nigeria`);
    const ids = new Set(found.map((l: any) => l.id));
    const contacts = rows.filter((r: any) => ids.has(r.business_id));
    Object.assign(report.queries[report.queries.length - 1], { businesses: found.map((l: any) => ({ id: l.id, name: l.name, website: l.website, contacts: l.contacts?.length ?? 0, scraping: l.scraping })), contacts: contacts.map((r: any) => ({ business: r.name, channel: r.channel, address: r.address, sourceUrl: r.source_url, mxStatus: r.validation?.mxStatus, eligibility: r.eligibility })) });
    console.log(`${query}: ${found.length} businesses; ${contacts.length} actual public contacts persisted`);
    writeFileSync(`.tmp/${prefix}-verification.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  }
} finally {
  clearInterval(monitor);
  const latest = (await api("/state")).settings;
  await api("/settings", "PUT", { ...original, operation: latest.operation, activated: false, paused: true });
  report.finishedAt = new Date().toISOString();
  report.healthChecks = { samples: latencies.length, maxMs: Math.max(0, ...latencies), averageMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0 };
  writeFileSync(`.tmp/${prefix}-verification.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
}
console.log(JSON.stringify({ queries: report.queries.map((r: any) => ({ query: r.query, businesses: r.businesses.length, contacts: r.contacts.length })), health: report.healthChecks, state: "original targets restored; paused, research-only, outbound disabled" }));
