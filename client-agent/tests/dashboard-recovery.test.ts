import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildApp } from "../src/app.js";
import { saveIntegration } from "../src/integrations.js";
import { testConfig, testDb } from "./helpers.js";

test("dashboard remains readable when provider configuration is unavailable", async (t) => {
  const db = await testDb();
  t.after(() => db.close());
  // A fixture encrypted with another key represents an unreadable saved row.
  await saveIntegration(db, { ...testConfig, ENCRYPTION_KEY: "b".repeat(64) }, "groq", {
    enabled: true,
    revision: 0,
    values: { GROQ_API_KEY: "fixture-integration-key" },
  });
  const cwd = process.cwd();
  const fixture = await mkdtemp(join(tmpdir(), "koda-dashboard-"));
  t.after(async () => {
    process.chdir(cwd);
    await rm(fixture, { recursive: true, force: true });
  });
  await mkdir(join(fixture, "dist/ui/assets"), { recursive: true });
  await writeFile(join(fixture, "dist/ui/index.html"), "<html>Dashboard shell</html>");
  await writeFile(join(fixture, "dist/ui/assets/main.js"), "/* dashboard asset */");
  process.chdir(fixture);
  // Even if the environment allows outbound, a failed snapshot must not
  // enable it or let a request run against those environment credentials.
  const app = await buildApp(db, { ...testConfig, OUTBOUND_ENABLED: "true", DRY_RUN: "false" });
  t.after(() => app.close());

  const health = await app.inject("/health");
  assert.deepEqual(health.json(), { ok: true });
  const shell = await app.inject("/");
  assert.equal(shell.statusCode, 200);
  assert.match(shell.body, /Dashboard shell/);
  assert.ok(shell.headers["content-security-policy"]);
  assert.match((await app.inject("/assets/main.js")).body, /dashboard asset/);
  assert.equal((await app.inject("/api/state")).statusCode, 401);
  assert.equal((await app.inject("/api/integrations")).statusCode, 401);

  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { origin: testConfig.APP_URL },
    payload: { password: "fixture-owner-password" },
  });
  assert.equal(login.statusCode, 200);
  const cookie = login.cookies.map((c) => c.name + "=" + c.value).join("; ");
  const headers = { cookie, origin: testConfig.APP_URL, "x-csrf-token": login.json().csrf };
  assert.equal((await app.inject({ url: "/api/me", headers })).statusCode, 200);
  const state = await app.inject({ url: "/api/state", headers });
  assert.equal(state.statusCode, 200);
  assert.equal(state.json().integrationConfigAvailable, false);
  assert.equal(state.json().providers.outboundEnvironment, false);
  assert.ok(!state.body.includes("fixture-integration-key"));
  assert.equal((await app.inject({ url: "/api/analytics", headers })).statusCode, 200);
  assert.equal((await app.inject({ url: "/api/leads", headers })).statusCode, 200);
  const integrations = await app.inject({ url: "/api/integrations", headers });
  assert.equal(integrations.statusCode, 503);
  assert.deepEqual(integrations.json(), { error: "Integration configuration unavailable." });
  assert.equal((await app.inject({
    method: "POST", url: "/api/logout", headers: { cookie, origin: testConfig.APP_URL },
  })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/api/logout", headers })).statusCode, 200);
});

test("workspace failures log the registered route and a safe category only", async (t) => {
  const db = await testDb();
  t.after(() => db.close());
  const diagnostic = t.mock.method(console, "error", () => undefined);
  const fixtureError = Object.assign(new Error("fixture-sensitive-detail"), { code: "42703" });
  const fault = {
    ...db,
    query: async (sql: string, params?: Parameters<typeof db.query>[1]) => {
      if (sql.includes("SELECT b.*")) throw fixtureError;
      return db.query(sql, params);
    },
  };
  const app = await buildApp(fault, testConfig, false);
  t.after(() => app.close());
  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { origin: testConfig.APP_URL },
    payload: { password: "fixture-owner-password" },
  });
  assert.equal(login.statusCode, 200);
  const cookie = login.cookies.map((c) => c.name + "=" + c.value).join("; ");
  const response = await app.inject({
    url: "/api/leads?search=fixture-private-query",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), {
    error: "Operation failed. Check configuration and agent activity.",
  });
  const [entry] = diagnostic.mock.calls;
  assert.equal(entry.arguments[0], "[client-agent] workspace request failed");
  assert.equal(entry.arguments[1].route, "/api/leads");
  assert.equal(entry.arguments[1].kind, "missing_database_column");
  const log = JSON.stringify(entry.arguments);
  assert.doesNotMatch(log, /fixture-sensitive-detail|fixture-private-query/);
});
