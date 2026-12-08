import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testDb, reset, testConfig, fixtureLead } from "./helpers.js";
import type { Database } from "../src/db.js";
import { settings } from "../src/db.js";
import {
  registerWorker,
  monitorWorkers,
  workerIdentity,
  workerIncident,
} from "../src/worker-health.js";
import { startWorker } from "../src/worker-runtime.js";
import { telegramCommand, telegramCommands, syncTelegramCommands } from "../src/telegram-agent.js";
import { seal } from "../src/security.js";
import { ingest } from "../src/leads.js";
import { buildApp } from "../src/app.js";
import { enqueue, runOne } from "../src/queue.js";
import { DeferredJob } from "../src/ai.js";
let db: Database;
before(async () => {
  db = await testDb();
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await reset(db);
  await db.query("TRUNCATE notification_deliveries,integration_configs,operator_challenges");
});
const c = {
  ...testConfig,
  integrations: {
    RENDER_SERVICE_ID: "fixture-service",
    RENDER_INSTANCE_ID: "fixture-instance",
    RENDER_GIT_COMMIT: "fixture-commit",
    TELEGRAM_BOT_TOKEN: "fixture-bot",
    TELEGRAM_CHAT_ID: "123",
    TELEGRAM_USER_IDS: "456",
  },
};
const message = (text: string, id = 1) => ({
  text: seal(text, c.ENCRYPTION_KEY),
  userId: "456",
  chatId: "123",
  updateId: id,
  requestedAt: Date.now(),
});
test("legacy and gracefully retired workers do not produce false failure alerts", async () => {
  await db.query("INSERT INTO worker_health(id,heartbeat) VALUES($1,now()-interval '1 day')", [
    randomUUID(),
  ]);
  const id = randomUUID();
  await registerWorker(db, c, id);
  await monitorWorkers(db, c);
  await monitorWorkers(db, c);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM worker_incidents")).rows[0].n, 0);
  assert.equal(
    (await db.query("SELECT status FROM worker_health WHERE service_key='legacy'")).rows[0].status,
    "retired",
  );
});
test("single-instance redeploy retires old instances without reporting them as crashed", async () => {
  const old = randomUUID();
  await registerWorker(
    db,
    { ...c, integrations: { ...c.integrations, RENDER_INSTANCE_ID: "old-instance" } },
    old,
  );
  await db.query(
    "UPDATE worker_health SET heartbeat=now()-interval '10 minutes',started_at=now()-interval '1 hour' WHERE id=$1",
    [old],
  );
  await registerWorker(db, c, randomUUID());
  await monitorWorkers(db, c);
  assert.equal(
    (await db.query("SELECT status FROM worker_health WHERE id=$1", [old])).rows[0].status,
    "retired",
  );
  assert.equal(
    (await db.query("SELECT count(*)::int AS n FROM notification_deliveries")).rows[0].n,
    0,
  );
});
test("an observed same-container process crash records one failure and one recovery", async () => {
  const id = randomUUID();
  await registerWorker(db, c, id);
  const restarted = { ...c, integrations: { ...c.integrations, AGENT_RESTART_COUNT: "1" } };
  await registerWorker(db, restarted, randomUUID());
  const incident = (await db.query("SELECT * FROM worker_incidents")).rows[0];
  assert.ok(incident.recovered_at);
  await workerIncident(db, restarted, incident.id, id, "process_restart", "Duplicate", true);
  const events = (
    await db.query(
      "SELECT kind,count(*)::int AS n FROM notification_deliveries GROUP BY kind ORDER BY kind",
    )
  ).rows;
  assert.deepEqual(events, [
    { kind: "worker_failure", n: 1 },
    { kind: "worker_recovery", n: 1 },
  ]);
});
test("expected active worker lease failures are scoped and deduplicated", async () => {
  const expected = { ...c, integrations: { ...c.integrations, WORKER_EXPECTED_INSTANCES: "2" } };
  const id = randomUUID();
  await registerWorker(
    db,
    {
      ...expected,
      integrations: { ...expected.integrations, RENDER_INSTANCE_ID: "missing-instance" },
    },
    id,
  );
  await db.query("UPDATE worker_health SET heartbeat=now()-interval '10 minutes' WHERE id=$1", [
    id,
  ]);
  await registerWorker(db, expected, randomUUID());
  await monitorWorkers(db, expected);
  await monitorWorkers(db, expected);
  assert.equal(
    (await db.query("SELECT status FROM worker_health WHERE id=$1", [id])).rows[0].status,
    "failed",
  );
  assert.equal((await db.query("SELECT count(*)::int AS n FROM worker_incidents")).rows[0].n, 1);
  assert.equal(
    workerIdentity({ ...c, APP_URL: "http://other.example", integrations: {} }).service ===
      workerIdentity(c).service,
    false,
  );
});
test("transient database heartbeat failure recovers with one persisted incident and graceful deregistration", async () => {
  let failed = false;
  const proxy: Database = {
    ...db,
    query: async (sql, args) => {
      if (!failed && sql.startsWith("UPDATE worker_health SET heartbeat")) {
        failed = true;
        throw new Error("fixture database outage");
      }
      return db.query(sql, args);
    },
  };
  const worker = startWorker(proxy, testConfig, { pollMs: 10, heartbeatMs: 25 });
  // Wait for recovery itself rather than a short wall-clock sleep: parallel
  // PGlite startup can delay registration and heartbeats on small machines.
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await db.query("SELECT count(*)::int AS n FROM worker_incidents WHERE recovered_at IS NOT NULL")).rows[0].n === 1) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await worker.stop();
  assert.equal(failed, true);
  assert.equal(
    (await db.query("SELECT status FROM worker_health WHERE id=$1", [worker.id])).rows[0].status,
    "stopped",
  );
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM worker_incidents WHERE recovered_at IS NOT NULL",
      )
    ).rows[0].n,
    1,
  );
});
test("Telegram registers the owner command menu and only authorized operators can execute commands", async () => {
  const original = globalThis.fetch;
  const calls: any[] = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(String(options?.body)) });
    return new Response(JSON.stringify({ ok: true, result: true }));
  };
  try {
    await syncTelegramCommands(db, c);
    assert.equal(calls[0].body.scope.chat_id, 123);
    assert.equal(calls[0].body.commands.length, telegramCommands.length);
    await telegramCommand(db, c, { ...message("/status"), userId: "intruder" });
    assert.equal(calls.length, 2);
    for (const [i, command] of [
      "/start",
      "/help",
      "/status",
      "/leads",
      "/interested",
      "/report",
      "/pause",
      "/resume",
      "/costs",
      "/settings",
      "/diagnostics",
    ].entries())
      await telegramCommand(db, c, message(command, i + 10));
    assert.ok(calls.some((call) => call.body.text?.includes("/discover")));
    assert.ok(calls.every((call) => call.url.startsWith("https://api.telegram.org/")));
  } finally {
    globalThis.fetch = original;
  }
});
test("Telegram repairs a missing production webhook without dropping messages or exposing its secret", async () => {
  const original = globalThis.fetch;
  const calls: any[] = [];
  const config = { ...c, APP_URL: "https://agent.example", integrations: {
    ...c.integrations, TELEGRAM_WEBHOOK_SECRET: "fixture-private-secret",
  } };
  let webhook = "";
  globalThis.fetch = async (url, options) => {
    const method = String(url).split("/").pop();
    const body = JSON.parse(String(options?.body));
    calls.push({ method, body });
    if (method === "setWebhook") webhook = body.url;
    return new Response(JSON.stringify({ ok: true, result: method === "getWebhookInfo" ? {
      url: webhook, pending_update_count: 7,
    } : true }));
  };
  try {
    await syncTelegramCommands(db, config);
    const registration = calls.find((x) => x.method === "setWebhook");
    assert.equal(registration.body.url, "https://agent.example/api/webhooks/telegram");
    assert.equal(registration.body.secret_token, config.integrations.TELEGRAM_WEBHOOK_SECRET);
    assert.equal(registration.body.drop_pending_updates, false);
    assert.equal(registration.body.max_connections, 4);
    const saved = (await db.query("SELECT value FROM cursors WHERE key='telegram-command-menu'")).rows[0].value;
    assert.ok(!JSON.stringify(saved).includes(config.integrations.TELEGRAM_WEBHOOK_SECRET));
    calls.length = 0;
    await syncTelegramCommands(db, config);
    assert.equal(calls.filter((x) => x.method === "setWebhook").length, 0);
    webhook = "";
    calls.length = 0;
    await syncTelegramCommands(db, config);
    assert.equal(calls.filter((x) => x.method === "setWebhook").length, 1);
    webhook = "https://other.example/webhook";
    calls.length = 0;
    await assert.rejects(syncTelegramCommands(db, config), /another webhook/);
    assert.equal(calls.filter((x) => x.method === "setWebhook").length, 0);
    assert.equal(calls.filter((x) => x.method === "setMyCommands").length, 0);
  } finally {
    globalThis.fetch = original;
  }
});
test("a persistent loop error does not emit repeated failure and false recovery notifications", async () => {
  const proxy: Database = {
    ...db,
    query: async (sql, args) => {
      if (sql.startsWith("SELECT id,enabled,encrypted_values FROM integration_configs"))
        throw new Error("fixture persistent configuration failure");
      return db.query(sql, args);
    },
  };
  const worker = startWorker(proxy, testConfig, { pollMs: 10, heartbeatMs: 25 });
  await new Promise((r) => setTimeout(r, 500));
  await worker.stop();
  assert.equal((await db.query("SELECT count(*)::int AS n FROM worker_incidents")).rows[0].n, 1);
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM notification_deliveries WHERE kind='worker_recovery'",
      )
    ).rows[0].n,
    0,
  );
});
test("paused research backlog cannot starve control and notification work", async () => {
  for (let i = 0; i < 30; i++)
    await enqueue(db, "research", { businessId: randomUUID() }, `paused-backlog:${i}`);
  await enqueue(db, "notifications", {}, "priority-owner-notification");
  const worker = startWorker(db, testConfig, { pollMs: 10 });
  await new Promise((r) => setTimeout(r, 500));
  await worker.stop();
  assert.equal(
    (await db.query("SELECT state FROM jobs WHERE dedupe_key='priority-owner-notification'"))
      .rows[0].state,
    "done",
  );
  assert.equal(
    (await db.query("SELECT max(attempts)::int AS attempts FROM jobs WHERE kind='research'"))
      .rows[0].attempts,
    0,
  );
});
test("Telegram research actions use bounded persistent jobs and do not bypass live activation", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, result: true }));
  try {
    await telegramCommand(db, c, message("/research"));
    await telegramCommand(db, c, message("/discover car dealerships | Lagos | Nigeria", 2));
    await telegramCommand(db, c, message("/discover car dealerships | Lagos | Nigeria", 2));
    const target = (
      await db.query("SELECT payload FROM jobs WHERE dedupe_key='telegram-discover:2'")
    ).rows;
    assert.equal(target.length, 1);
    assert.deepEqual(target[0].payload.target, {
      industry: "car dealerships",
      city: "Lagos",
      country: "Nigeria",
    });
    const lead = await ingest(db, fixtureLead);
    await telegramCommand(db, c, message(`/audit ${lead.id}`, 3));
    assert.ok(
      (await db.query("SELECT id FROM jobs WHERE dedupe_key='telegram-audit:3'")).rows.length,
    );
    await telegramCommand(db, c, message("/stop", 4));
    await telegramCommand(db, c, message("/resume", 5));
    assert.equal((await settings(db)).operation.emergencyStop, true);
    assert.equal((await settings(db)).activated, false);
  } finally {
    globalThis.fetch = original;
  }
});
test("Groq owner questions return validated intelligence and rate limits retain only AI work", async () => {
  const original = globalThis.fetch;
  let responseText = "";
  const ai = {
    ...c,
    integrations: { ...c.integrations, GROQ_API_KEY: "fixture-key", AI_PROVIDER: "groq" },
  };
  globalThis.fetch = async (url, options) => {
    if (String(url).includes("groq.com"))
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  action: "answer",
                  answer: "No confirmed revenue has been recorded.",
                  businessId: null,
                  industry: null,
                  city: null,
                  country: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 50, completion_tokens: 50 },
        }),
      );
    responseText = JSON.parse(String(options?.body)).text ?? responseText;
    return new Response(JSON.stringify({ ok: true, result: true }));
  };
  try {
    await telegramCommand(db, ai, message("/ask How much confirmed revenue is recorded?"));
    assert.match(responseText, /No confirmed revenue/);
    globalThis.fetch = async (url) =>
      String(url).includes("groq.com")
        ? new Response("{}", { status: 429, headers: { "Retry-After": "65" } })
        : new Response(JSON.stringify({ ok: true, result: true }));
    await enqueue(
      db,
      "telegram-command",
      message("/ask Summarize opportunities", 2),
      "tg-capacity",
    );
    await runOne(db, { "telegram-command": async (p) => telegramCommand(db, ai, p) });
    assert.equal(
      (await db.query("SELECT state FROM jobs WHERE dedupe_key='tg-capacity'")).rows[0].state,
      "pending",
    );
    const marker = await db.query("SELECT key FROM cursors WHERE key='telegram-ai-deferred:2'");
    assert.equal(marker.rows.length, 1);
    assert.ok(DeferredJob);
  } finally {
    globalThis.fetch = original;
  }
});
test("dashboard diagnostics require authentication while public health stays minimal", async () => {
  const app = await buildApp(db, testConfig, false);
  assert.deepEqual((await app.inject({ url: "/health" })).json(), { ok: true });
  assert.equal((await app.inject({ url: "/api/diagnostics" })).statusCode, 401);
  assert.equal((await app.inject({ url: "/internal/worker-health" })).statusCode, 404);
  await app.close();
});
