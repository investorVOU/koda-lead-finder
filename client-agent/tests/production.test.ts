import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { testDb, reset, testConfig, fixtureLead, fixtureProfile } from "./helpers.js";
import type { Database } from "../src/db.js";
import { settingsSchema } from "../src/config.js";
import { settings } from "../src/db.js";
import { saveIntegration, integrationList } from "../src/integrations.js";
import { runtimeConfig } from "../src/runtime-config.js";
import { buildApp } from "../src/app.js";
import { setOperation, operatingState } from "../src/operations.js";
import { parsePublicContacts, persistPublicContacts, relevantSearchResult, isDirectory } from "../src/contact-pipeline.js";
import { normalizePhone } from "../src/phones.js";
import { whatsAppLink } from "../src/manual-whatsapp.js";
import { ingest } from "../src/leads.js";
import { contactRows, finderDiscovery, extractEmails } from "../src/email-finder.js";
import { notify } from "../src/notifications.js";
import { searchBusinesses } from "../src/search.js";
import { startWorker } from "../src/worker-runtime.js";
let db: Database;
before(async () => { db = await testDb(); });
after(async () => { await db.close(); });
beforeEach(async () => { await reset(db); await db.query("TRUNCATE integration_configs,operator_challenges,operator_destinations,notification_deliveries,channel_costs"); });
test("database integration credentials are encrypted, masked, live and disable environment fallback", async () => {
  const base = { ...testConfig, integrations: { GROQ_API_KEY: "environment-key" } };
  await saveIntegration(db, base, "groq", { enabled: true, revision: 0, values: { GROQ_API_KEY: "private-new-key", GROQ_FAST_MODEL: "openai/gpt-oss-20b", GROQ_REASONING_MODEL: "openai/gpt-oss-120b" } });
  const row = (await db.query("SELECT * FROM integration_configs")).rows[0];
  assert.ok(!JSON.stringify(row).includes("private-new-key"));
  assert.ok(!JSON.stringify(await integrationList(db, base)).includes("private-new-key"));
  assert.equal((await runtimeConfig(db, base)).integrations.GROQ_API_KEY, "private-new-key");
  await saveIntegration(db, base, "groq", { enabled: false, revision: 1, values: {} });
  assert.equal((await runtimeConfig(db, base)).integrations.GROQ_API_KEY, undefined);
  await assert.rejects(() => saveIntegration(db, base, "groq", { enabled: true, revision: 1, values: {} }), /changed/);
});
test("credential clearing is explicit and settings cannot store unknown core credentials", async () => {
  await assert.rejects(() => saveIntegration(db, testConfig, "telegram", { enabled: false, revision: 0, values: { ENCRYPTION_KEY: "override" } }), /Unsupported/);
  await saveIntegration(db, testConfig, "telegram", { enabled: true, revision: 0, values: { TELEGRAM_BOT_TOKEN: "fixture-token" } });
  await saveIntegration(db, testConfig, "telegram", { enabled: false, revision: 1, values: { TELEGRAM_BOT_TOKEN: null } });
  assert.equal((await integrationList(db, testConfig)).find((x) => x.id === "telegram")!.fields[0].configured, false);
});
test("per-request snapshots see new credentials without leaking into API responses", async () => {
  const app = await buildApp(db, testConfig, false);
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { origin: testConfig.APP_URL }, payload: { password: "fixture-owner-password" } });
  const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const headers = { cookie, origin: testConfig.APP_URL, "x-csrf-token": login.json().csrf };
  const update = await app.inject({ method: "PUT", url: "/api/integrations/telegram", headers, payload: { enabled: true, revision: 0, values: { TELEGRAM_BOT_TOKEN: "private-bot-key", TELEGRAM_WEBHOOK_SECRET: "secret-for-webhook", TELEGRAM_USER_IDS: "123", TELEGRAM_CHAT_ID: "123" } } });
  assert.equal(update.statusCode, 200);
  assert.ok(!(await app.inject({ url: "/api/integrations", headers })).body.includes("private-bot-key"));
  // A fresh request accepts the new secret, then enforces owner IDs without calling Telegram.
  const hook = await app.inject({ method: "POST", url: "/api/webhooks/telegram", headers: { "x-telegram-bot-api-secret-token": "secret-for-webhook" }, payload: { message: { from: { id: 999 }, chat: { id: 123 } } } });
  assert.equal(hook.statusCode, 403);
  const state = (await app.inject({ url: "/api/state", headers })).json();
  const forged = structuredClone(state.settings); forged.operation.overrideEnvironment = true; forged.operation.dryRun = false; forged.operation.outboundEnabled = true;
  assert.equal((await app.inject({ method: "PUT", url: "/api/settings", headers, payload: forged })).statusCode, 409);
  assert.equal((await app.inject({ url: "/api/integrations" })).statusCode, 401);
  assert.equal((await app.inject({ url: "/internal/search/places?q=test" })).statusCode, 404);
  await app.close();
});
test("research and dry run persist independently of env flags; live requires explicit owner confirmation", async () => {
  await setOperation(db, testConfig, { action: "start" });
  let state = await operatingState(db, testConfig); assert.equal(state.live, false); assert.equal(state.paused, false);
  assert.equal((await settings(db)).finder.paused, false);
  await setOperation(db, testConfig, { action: "dry-run" });
  state = await operatingState(db, testConfig); assert.equal(state.mode, "autonomous"); assert.equal(state.dryRun, true);
  await assert.rejects(() => setOperation(db, testConfig, { action: "live" }), /Type ENABLE/);
  await assert.rejects(() => setOperation(db, testConfig, { action: "live", confirmation: "ENABLE LIVE OUTBOUND" }), /Configure the active email provider/);
  await db.query("UPDATE profile SET value=$1", [JSON.stringify(fixtureProfile)]);
  const s = await settings(db); s.senderVerified = true; s.monitoredMailbox = true; s.countryPolicies = { Nigeria: { enabled: true, basis: "explicit_opt_in", reviewNote: "Owner-reviewed Nigerian opt-in policy" } };
  await db.query("UPDATE settings SET value=$1", [JSON.stringify(s)]);
  const c = { ...testConfig, integrations: { RESEND_API_KEY: "fixture-only", EMAIL_FROM: "owner@example.org", EMAIL_REPLY_TO: "owner@example.org" } };
  await setOperation(db, c, { action: "live", confirmation: "ENABLE LIVE OUTBOUND" });
  assert.equal((await operatingState(db, c)).live, true);
  await setOperation(db, c, { action: "emergency-stop" });
  assert.equal((await runtimeConfig(db, c)).OUTBOUND_ENABLED, "false");
  await assert.rejects(() => setOperation(db, c, { action: "resume" }), /Emergency stop/);
  await setOperation(db, c, { action: "research" }); assert.equal((await operatingState(db, c)).live, false);
});
test("public contact parser covers JSON-LD, footer, mailto, tel, WhatsApp, social and forms", () => {
  const parsed = parsePublicContacts(`<html><head><title>Fixture Motors</title><script type="application/ld+json">{"@type":"AutoDealer","name":"Fixture Motors","email":"business@fixture.example","telephone":"0803 123 4567","address":{"addressCountry":"NG"},"sameAs":["https://www.instagram.com/fixture"]}</script></head><body><footer>info@fixture.example +44 20 7946 0018</footer><a href="mailto:sales@fixture.example">Email</a><a href="tel:08031234567">Call</a><a href="https://wa.me/2348031234567">WhatsApp</a><a href="/contact">Contact us</a><form id="contact"><input type="email"><textarea></textarea></form></body></html>`, "https://fixture.example/");
  for (const channel of ["email", "phone", "whatsapp", "social", "contact_form"]) assert.ok(parsed.contacts.some((c) => c.channel === channel), channel);
  assert.ok(parsed.contacts.some((c) => c.address === "+2348031234567"));
  assert.equal(parsed.country, "Nigeria");
  assert.ok(parsed.contacts.every((c) => c.sourceUrl === "https://fixture.example/"));
  assert.equal(parsed.links[0], "https://fixture.example/contact");
});
test("phone normalization never guesses a local number's country", () => {
  assert.equal(normalizePhone("08031234567"), null);
  assert.equal(normalizePhone("08031234567", "NG"), "+2348031234567");
  assert.equal(normalizePhone("+44 (20) 7946 0018"), "+442079460018");
  assert.match(whatsAppLink("+2348031234567", "Hello & welcome"), /^https:\/\/wa.me\/2348031234567\?text=Hello%20%26%20welcome$/);
});
test("adjacent website sections cannot concatenate into invented email addresses", () => {
  const contacts = extractEmails('<body><footer><a href="mailto:info@fixture.ng">info@fixture.ng</a><div>Services</div></footer></body>', "https://fixture.ng");
  assert.deepEqual(contacts.map((c) => c.address), ["info@fixture.ng"]);
  assert.equal(relevantSearchResult({ url: "https://irrelevant.example/", title: "Lagos Nigeria travel news", content: "Lagos Nigeria car dealerships" }, "Nigeria", "Lagos", "car dealerships"), false);
  const socials = parsePublicContacts('<body><a href="https://x.com/en/privacy">Privacy</a><a href="https://help.x.com/en/rules">Help</a><a href="https://instagram.com/fixture_business">Business</a></body>', "https://fixture.ng").contacts.filter((c) => c.channel === "social");
  assert.equal(socials.length, 1);
});
test("contact persistence deduplicates, keeps exact provenance and queues DNS without consent", async () => {
  const lead = await ingest(db, { ...fixtureLead, contacts: [] });
  const contacts = parsePublicContacts('<body><footer>info@fixture.example</footer><a href="https://wa.me/2348031234567">WhatsApp</a></body>', "https://fixture-business.example/contact").contacts;
  await persistPublicContacts(db, testConfig, lead.id!, contacts);
  await persistPublicContacts(db, testConfig, lead.id!, contacts);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM contacts")).rows[0].n, 2);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM contact_evidence")).rows[0].n, 2);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM consent")).rows[0].n, 0);
  const rows = await contactRows(db, testConfig, { channel: "all" }); assert.equal(rows.length, 2);
  assert.equal(rows.find(r=>r.channel==="email")?.eligibility,"research_only"); // DNS validation is still pending.
  assert.equal(rows.find(r=>r.channel==="whatsapp")?.eligibility,"eligible");
  assert.ok((await db.query("SELECT kind FROM jobs")).rows.some((r) => r.kind === "validate-email"));
});
test("irrelevant search results are rejected and directories are not misidentified as companies", () => {
  assert.equal(relevantSearchResult({ url: "https://news.example/news/cars/", title: "car dealers Lagos", content: "" }, "Nigeria", "Lagos"), false);
  assert.equal(relevantSearchResult({ url: "https://dealer.example", title: "Car Dealer Toronto", content: "Canada" }, "Nigeria", "Lagos"), false);
  assert.equal(relevantSearchResult({ url: "https://dealer.example", title: "Car Dealer Lagos", content: "Nigeria" }, "Nigeria", "Lagos"), true);
  assert.equal(isDirectory("https://www.businesslist.com.ng/location/lagos"), true);
});
test("bundled search caches results, records upstream failures and discovery queues contact extraction without Groq", async () => {
  const c = { ...testConfig, integrations: { BUNDLED_SEARXNG: "true", SEARXNG_URL: "http://127.0.0.1:8080" } };
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ results: [{ title: "Fixture Motors Lagos", url: "https://fixture-motors.example/", content: "A Nigerian car dealership in Lagos", engines: ["mwmbl"] }], unresponsive_engines: [["other", "timeout"]] }), { status: 200 }); };
  try {
    const s = settingsSchema.parse({ countries: ["Nigeria"], cities: ["Lagos"], industries: ["car dealerships"], paused: false, finder: { paused: false, keywords: [], searxngEnabled: true, osmEnabled: false } });
    await db.query("UPDATE settings SET value=$1", [JSON.stringify(s)]);
    await finderDiscovery(db, c, s);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM businesses")).rows[0].n, 1);
    assert.ok((await db.query("SELECT kind FROM jobs")).rows.some((r) => r.kind === "find-email"));
    const result = await searchBusinesses(db, c, "car dealerships Lagos Nigeria"); assert.equal(result.cached, true); assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
test("failed SearXNG advances the cursor so an Overpass source is not starved", async () => {
  const original = globalThis.fetch; globalThis.fetch = async () => { throw new Error("fixture timeout"); };
  try {
    const s = settingsSchema.parse({ paused: false, finder: { paused: false, osmEnabled: true, searxngEnabled: true, osmAreas: [{ country: "Nigeria", city: "Lagos", south: 6.4, north: 6.5, west: 3.3, east: 3.4, tag: "shop=car" }] } });
    await finderDiscovery(db, { ...testConfig, integrations: { BUNDLED_SEARXNG: "true", SEARXNG_URL: "http://127.0.0.1:8080" } }, s);
    assert.equal((await db.query("SELECT value FROM cursors WHERE key='finder'")).rows[0].value.index, 1);
    assert.ok((await db.query("SELECT kind FROM jobs")).rows.some((r) => r.kind === "finder"));
  } finally { globalThis.fetch = original; }
});
test("notification minimum scores and per-event preferences persist without sending", async () => {
  await notify(db, testConfig, { type: "high_quality_lead", text: "Low score", score: 50 });
  await notify(db, testConfig, { type: "interested", text: "Interested business" });
  await notify(db, testConfig, { type: "interested", text: "Interested business" });
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notification_deliveries")).rows[0].n, 1);
});
test("integrated worker starts a heartbeat and drains without a second server", async () => {
  const worker = startWorker(db, testConfig, { pollMs: 10 });
  await new Promise((r) => setTimeout(r, 400));
  await worker.stop();
  assert.equal((await db.query("SELECT status FROM worker_health")).rows[0].status, "stopped");
  assert.ok((await db.query("SELECT 1 FROM activity WHERE action='Worker drained gracefully'")).rows.length);
});
