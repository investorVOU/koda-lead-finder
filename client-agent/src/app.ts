import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import staticFiles from "@fastify/static";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Resend } from "resend";
import { z } from "zod";
import type { Config } from "./config.js";
import { stages } from "./config.js";
import { saveConfiguration } from "./persistence.js";
import { communicationApi } from "./communication.js";
import { evidenceApi, visibleSignal } from "./evidence.js";
import { activity, profile, settings, type Database } from "./db.js";
import {
  csvCell,
  equal,
  hash,
  optoutToken,
  seal,
  token,
  unseal,
  verifyMeta,
  verifyPassword,
} from "./security.js";
import { getLead, ingest, normalizeContact } from "./leads.js";
import { enqueue } from "./queue.js";
import { approve, deleteLead } from "./outreach.js";
import { suppressBusiness } from "./compliance.js";
import { providerStatus } from "./providers.js";
import { inboundSchema } from "./inbox.js";
import { analytics } from "./analytics.js";
import { proposalPdf } from "./proposals.js";
import { contactRows, exportContacts, parseContactImport } from "./email-finder.js";
import { regionalApi } from "./regional-api.js";
import { pricingProfiles } from "./pricing.js";
import { requestConfig, runtimeConfig } from "./runtime-config.js";
import { integrationApi } from "./integration-api.js";
import { setOperation } from "./operations.js";
import { markWebhook } from "./integrations.js";
import { manualWhatsAppApi } from "./manual-whatsapp.js";
import { placesSearchBridge } from "./search.js";
import { workerDiagnostics } from "./worker-health.js";
import {businessCommunicationApi} from "./business-communication.js";

const uuid = z.string().uuid();
const dashboardReads = new Set(["/api/me", "/api/state", "/api/analytics", "/api/leads"]);
function requestFailureKind(error: unknown) {
  if (error instanceof z.ZodError) return "invalid_settings";
  if (error instanceof SyntaxError) return "invalid_stored_config";
  if (typeof error === "object" && error !== null && "code" in error) {
    switch (error.code) {
      case "42P01": return "missing_database_table";
      case "42703": return "missing_database_column";
      case "42501": return "database_permission";
      case "ECONNREFUSED":
      case "ETIMEDOUT": return "database_connection";
    }
  }
  return "unexpected_error";
}
export async function buildApp(
  db: Database,
  base: Config,
  serveUi = true,
  workerState?: () => unknown,
) {
  const { context, config: c } = requestConfig(base);
  async function loadRuntimeSnapshot() {
    try {
      return await runtimeConfig(db, base);
    } catch (error) {
      // Do not log errors verbatim: they can contain provider values or SQL data.
      console.error("[client-agent] runtime configuration unavailable", requestFailureKind(error));
      return null;
    }
  }
  const app = Fastify({ logger: false, bodyLimit: 1_000_000, trustProxy: false });
  await app.register(cookie);
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    try {
      (request as any).rawBody = body;
      done(null, JSON.parse(body as string));
    } catch {
      done(new Error("Invalid JSON"));
    }
  });
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      )
      .header("Cache-Control", "no-store");
    if (c.NODE_ENV === "production")
      reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    const path = req.url.split("?")[0];
    const publicRoute =
      path === "/health" ||
      path === "/api/login" ||
      path === "/api/integrations/gmail/oauth/callback" ||
      /^\/api\/webhooks\/(resend|whatsapp|smtp|provider|telegram)$/.test(path) ||
      /^\/api\/webhooks\/email\/(smtp|brevo)$/.test(path) ||
      /^\/api\/unsubscribe\/[a-f0-9-]+$/.test(path);
    if (!path.startsWith("/api/") || publicRoute) return;
    const raw = req.cookies.client_agent_session;
    const session = raw
      ? (
          await db.query("SELECT * FROM sessions WHERE digest=$1 AND expires_at>now()", [
            hash(raw + c.SESSION_SECRET),
          ])
        ).rows[0]
      : null;
    if (!session) return reply.code(401).send({ error: "Sign in required" });
    (req as any).session = session;
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const allowedOrigin = new URL(c.APP_URL).origin;
      const origin = req.headers.origin;
      if (
        !origin ||
        !(
          origin === allowedOrigin ||
          (c.NODE_ENV === "development" &&
            origin === (c.integrations.DEV_UI_ORIGIN ?? "http://localhost:5174"))
        ) ||
        !equal(String(req.headers["x-csrf-token"] ?? ""), session.csrf)
      )
        return reply.code(403).send({ error: "Invalid origin or CSRF token" });
    }
  });
  // Authenticate and enforce CSRF before loading provider settings. Public UI
  // assets and DB-only dashboard operations must not depend on provider secrets.
  app.addHook("preHandler", (req, reply, done) => {
    const path = req.url.split("?")[0];
    const read = req.method === "GET" || req.method === "HEAD";
    if (
      (!path.startsWith("/api/") && !path.startsWith("/internal/")) ||
      path === "/internal/worker-health" ||
      (req.method === "POST" && (path === "/api/login" || path === "/api/logout")) ||
      (read && dashboardReads.has(path))
    )
      return context.run(base, done);
    void loadRuntimeSnapshot().then(
      (snapshot) => {
        if (snapshot) return context.run(snapshot, done);
        reply.code(503).send({ error: "Integration configuration unavailable." });
      },
      () => done(new Error("Runtime configuration unavailable")),
    );
  });
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof z.ZodError)
      return reply.code(400).send({
        error: "Validation failed",
        fields: error.issues.map((x) => {
          const path = x.path.length ? x.path.join(".") : "request";
          const issue = x as unknown as { input?: unknown };
          const invalid = issue.input;
          const invalidValue = invalid === undefined
            ? "missing"
            : typeof invalid === "string"
              ? JSON.stringify(invalid)
              : JSON.stringify(invalid);
          return { path, invalidValue, message: x.message };
        }),
      });
    const err = error as { statusCode?: number; message?: string };
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    const route = req.routeOptions.url;
    if (status === 500 && route && (dashboardReads.has(route) || route === "/api/login")) {
      // Use a registered route and a fixed category; don't log the raw error,
      // request query, headers, credentials, SQL or provider payloads.
      console.error("[client-agent] workspace request failed", {
        route,
        kind: requestFailureKind(error),
      });
    }
    reply.code(status).send({
      error:
        status === 500 ? "Operation failed. Check configuration and agent activity." : err.message,
    });
  });
  app.get("/internal/worker-health", async (req, reply) => {
    const expected = base.integrations.INTERNAL_SUPERVISOR_TOKEN;
    if (
      !expected ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip) ||
      !equal(String(req.headers["x-supervisor-token"] ?? ""), expected)
    )
      return reply.code(404).send({ error: "Not found" });
    return {
      configured: base.integrations.INTEGRATED_WORKER !== "false",
      worker: workerState?.() ?? null,
    };
  });
  app.get("/health", async (_req, reply) => {
    try {
      await db.query("SELECT 1");
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
  app.get("/internal/search/places", async (req, reply) => {
    const expected = c.integrations.INTERNAL_SEARCH_TOKEN;
    if (
      !expected ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip) ||
      !equal(String(req.headers["x-internal-search-token"] ?? ""), expected)
    )
      return reply.code(404).send({ error: "Not found" });
    const { q } = z.object({ q: z.string().min(2).max(300) }).parse(req.query);
    return placesSearchBridge(db, c, q);
  });
  app.post(
    "/api/login",
    { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
    async (req, reply) => {
      const origin = req.headers.origin;
      const expected = new URL(c.APP_URL).origin;
      if (
        origin !== expected &&
        !(
          c.NODE_ENV === "development" &&
          origin === (c.integrations.DEV_UI_ORIGIN ?? "http://localhost:5174")
        )
      )
        return reply.code(403).send({
          error: "Invalid origin",
          ...(c.NODE_ENV === "development"
            ? {
                expectedOrigins: [
                  expected,
                  c.integrations.DEV_UI_ORIGIN ?? "http://localhost:5174",
                ],
              }
            : {}),
        });
      const { password } = z.object({ password: z.string().min(1).max(1000) }).parse(req.body);
      if (!verifyPassword(password, c.ADMIN_PASSWORD_HASH))
        return reply.code(401).send({ error: "Invalid credentials" });
      const raw = token();
      const csrf = token();
      await db.query(
        "INSERT INTO sessions(digest,csrf,expires_at) VALUES($1,$2,now()+interval '12 hours')",
        [hash(raw + c.SESSION_SECRET), csrf],
      );
      reply.setCookie("client_agent_session", raw, {
        httpOnly: true,
        secure: c.NODE_ENV === "production",
        sameSite: "strict",
        path: "/",
        maxAge: 43200,
      });
      await activity(db, "security", "Owner signed in");
      return { csrf };
    },
  );
  app.get("/api/me", async (req) => ({ csrf: (req as any).session.csrf }));
  regionalApi(app, db);
  app.get("/api/diagnostics", () => workerDiagnostics(db, c));
  integrationApi(app, db, base);
  manualWhatsAppApi(app, db, c);
  communicationApi(app, db, base);
  evidenceApi(app, db, c);
  businessCommunicationApi(app, db, c);
  app.post("/api/logout", async (req, reply) => {
    await db.query("DELETE FROM sessions WHERE digest=$1", [(req as any).session.digest]);
    reply.clearCookie("client_agent_session", { path: "/" });
    return { ok: true };
  });
  app.get("/api/state", async () => {
    const saved = await settings(db);
    const snapshot = await loadRuntimeSnapshot();
    // This object is used for display only; never run an action with a fallback.
    const status = snapshot ?? { ...base, integrations: {}, OUTBOUND_ENABLED: "false", DRY_RUN: "true" } as Config;
    return {
      settings: saved,
      profile: await profile(db),
      pricingProfiles: await pricingProfiles(db),
      providers: providerStatus(status, saved),
      integrationConfigAvailable: snapshot !== null,
      stages,
    };
  });
  app.put("/api/profile", async (req) => {
    return saveConfiguration(db, "profile", req.body);
  });
  app.put("/api/settings", async (req) => {
    return saveConfiguration(db, "settings", req.body);
  });
  app.post("/api/activate", async (req, reply) => {
    z.object({ confirmation: z.literal("ACTIVATE ELIGIBLE OUTBOUND") }).parse(req.body);
    void reply;
    return setOperation(db, base, { action: "live", confirmation: "ENABLE LIVE OUTBOUND" });
  });
  app.post("/api/pause", async (req) => {
    const { paused } = z.object({ paused: z.boolean() }).parse(req.body);
    return setOperation(db, base, { action: paused ? "pause" : "resume" });
  });
  app.get("/api/analytics", () => analytics(db));
  app.get("/api/finder/contacts", async (req) => contactRows(db, c, req.query));
  app.get("/api/finder/history", async () => ({
    runs: (await db.query("SELECT * FROM finder_runs ORDER BY created_at DESC LIMIT 100")).rows,
    aiLimits:
      (await db.query("SELECT value FROM cursors WHERE key='groq-rate-limits'")).rows[0]?.value ??
      null,
  }));
  app.post("/api/finder/control", async (req) => {
    const { action, keyword } = z
      .object({
        action: z.enum(["start", "pause", "resume"]),
        keyword: z.string().max(200).optional(),
      })
      .parse(req.body);
    await db.query(
      "UPDATE settings SET value=jsonb_set(value,'{finder,paused}',$1::jsonb) WHERE id=true",
      [JSON.stringify(action === "pause")],
    );
    if (action !== "pause") {
      const state = await settings(db);
      if (state.operation.emergencyStop)
        throw Object.assign(
          new Error("Release emergency stop using research, dry run or confirmed live controls"),
          { statusCode: 409 },
        );
      await db.query("UPDATE settings SET value=jsonb_set(value,'{paused}','false') WHERE id=true");
      await enqueue(db, "finder", { keyword }, `finder-owner:${Date.now()}`);
    }
    await activity(db, "email-finder", `Email finder ${action} requested`);
    return { ok: true };
  });
  app.post("/api/finder/export", async (req, reply) => {
    const { format, filter } = z
      .object({ format: z.enum(["csv", "xlsx", "txt", "json"]), filter: z.unknown() })
      .parse(req.body);
    const rows = await contactRows(db, c, filter);
    const file = await exportContacts(rows, format);
    return reply
      .type(file.type)
      .header(
        "Content-Disposition",
        `attachment; filename="contacts-${(filter as any)?.scope === "eligible" ? "eligible" : "research"}.${format}"`,
      )
      .send(file.body);
  });
  app.post("/api/finder/import", async (req) => {
    const { text, format } = z
      .object({ text: z.string().max(800000), format: z.enum(["csv", "json"]) })
      .parse(req.body);
    const rows = parseContactImport(text, format);
    let created = 0;
    let duplicate = 0;
    for (const row of rows) {
      const r = await ingest(db, row);
      if (r.created) created++;
      else duplicate++;
    }
    return { created, duplicate, total: rows.length };
  });
  app.post("/api/finder/deduplicate", async () => {
    // Unique(channel,address) and normalized ingestion prevent duplicates atomically.
    const duplicates = (
      await db.query(
        "SELECT channel,address,count(*)::int count FROM contacts GROUP BY channel,address HAVING count(*)>1",
      )
    ).rows;
    await activity(db, "email-finder", "Duplicate check completed", null, {
      duplicateGroups: duplicates.length,
    });
    return {
      removed: 0,
      duplicateGroups: duplicates.length,
      reason: "Normalized identities are deduplicated at ingestion by database constraints",
    };
  });
  app.get("/api/leads", async (req) => {
    const q = z
      .object({
        search: z.string().max(200).default(""),
        stage: z.string().max(100).default(""),
        country: z.string().max(100).default(""),
        currency: z.string().max(3).default(""),
        pricingProfile: z.string().max(100).default(""),
        service: z.string().max(100).default(""),
        minValue: z.coerce.number().min(0).default(0),
        maxValue: z.coerce.number().min(0).default(1e12),
        minScore: z.coerce.number().min(0).max(100).default(0),
        offset: z.coerce.number().int().min(0).default(0),
        evidence:z.enum(["","active","pending","invitation_to_respond","inbound_inquiry","buying_intent"]).default(""),
      })
      .parse(req.query);
    return (
      await db.query(
        `SELECT b.*, (SELECT count(*)::int FROM contacts WHERE business_id=b.id) contact_count,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id',ct.id,'channel',ct.channel,'address',ct.address,'sourceUrl',ct.source_url)) FROM contacts ct WHERE ct.business_id=b.id),'[]'::jsonb) AS contacts,
        (SELECT row_to_json(cs) FROM contact_scrapes cs WHERE cs.business_id=b.id) AS scraping FROM businesses b
      WHERE (name ILIKE $1 OR industry ILIKE $1) AND ($2='' OR stage=$2) AND ($3='' OR country=$3) AND score>=$4 AND ($6='' OR estimate_currency=$6) AND ($7='' OR pricing_profile_id=$7) AND ($8='' OR recommended_service_id=$8) AND ($9::numeric=0 OR estimated_min>=$9) AND ($10::numeric=1000000000000 OR estimated_max<=$10)
      AND ($11='' OR EXISTS(SELECT 1 FROM signals sig WHERE sig.business_id=b.id AND sig.review_status<>'rejected' AND CASE WHEN $11='active' THEN sig.published_at BETWEEN now()-interval '90 days' AND now() AND sig.kind='service_request' WHEN $11='pending' THEN sig.review_status='pending' ELSE sig.evidence_type=$11 END))
      ORDER BY EXISTS(SELECT 1 FROM signals sig WHERE sig.business_id=b.id AND sig.kind='service_request' AND sig.review_status<>'rejected' AND sig.published_at BETWEEN now()-interval '90 days' AND now()) DESC, score DESC,discovered_at DESC LIMIT 100 OFFSET $5`,
        [
          `%${q.search}%`,
          q.stage,
          q.country,
          q.minScore,
          q.offset,
          q.currency,
          q.pricingProfile,
          q.service,
          q.minValue,
          q.maxValue,
          q.evidence,
        ],
      )
    ).rows;
  });
  app.post("/api/leads", async (req) => ingest(db, req.body));
  app.get("/api/leads.csv", async (_req, reply) => {
    const rows = (
      await db.query(
        "SELECT name,industry,country,city,website,score,stage,source,source_url FROM businesses ORDER BY discovered_at DESC LIMIT 10000",
      )
    ).rows;
    const keys = [
      "name",
      "industry",
      "country",
      "city",
      "website",
      "score",
      "stage",
      "source",
      "source_url",
    ];
    reply
      .header("Content-Disposition", 'attachment; filename="private-leads.csv"')
      .type("text/csv");
    return [
      keys.map(csvCell).join(","),
      ...rows.map((row) => keys.map((k) => csvCell(row[k])).join(",")),
    ].join("\r\n");
  });
  app.get("/api/leads/:id", async (req, reply) => {
    const id = uuid.parse((req.params as any).id);
    const lead = await getLead(db, id);
    if (!lead) return reply.code(404).send({ error: "Lead not found" });
    lead.signals = lead.signals.map((signal: any) => visibleSignal(signal,c));
    const messages = (
      await db.query("SELECT * FROM messages WHERE business_id=$1 ORDER BY created_at", [id])
    ).rows.map((m) => ({ ...m, body: unseal(m.body, c.ENCRYPTION_KEY) }));
    const consents = (
      await db.query(
        "SELECT cn.* FROM consent cn JOIN contacts ct ON cn.contact_id=ct.id WHERE ct.business_id=$1 ORDER BY recorded_at DESC",
        [id],
      )
    ).rows;
    const followups = (
      await db.query("SELECT * FROM followups WHERE business_id=$1 ORDER BY due_at", [id])
    ).rows;
    const proposals = (
      await db.query("SELECT * FROM proposals WHERE business_id=$1 ORDER BY created_at DESC", [id])
    ).rows;
    return { ...lead, messages, consents, followups, proposals };
  });
  app.patch("/api/leads/:id", async (req, reply) => {
    const id = uuid.parse((req.params as any).id);
    const input = z
      .object({
        stage: z.enum(stages).optional(),
        notes: z.string().max(10000).optional(),
        timezone: z
          .string()
          .max(100)
          .optional()
          .refine((v) => {
            try {
              if (v) new Intl.DateTimeFormat("en", { timeZone: v });
              return true;
            } catch {
              return false;
            }
          }, "Invalid IANA timezone"),
        takeover: z.boolean().optional(),
        estimatedValue: z.number().min(0).max(10000000).optional(),
      })
      .strict()
      .parse(req.body);
    if (input.stage === "Suppressed") {
      await db.transaction((tx) => suppressBusiness(tx, c, id, "Owner suppression"));
      return { ok: true };
    }
    const result = await db.query(
      `UPDATE businesses SET stage=COALESCE($2,stage),notes=COALESCE($3,notes),timezone=COALESCE($4,timezone),takeover=COALESCE($5,takeover),
      opportunity=CASE WHEN $6::numeric IS NULL THEN opportunity ELSE jsonb_set(opportunity,'{estimatedValue}',to_jsonb($6::numeric)) END,updated_at=now() WHERE id=$1 RETURNING id`,
      [id, input.stage, input.notes, input.timezone, input.takeover, input.estimatedValue],
    );
    if (!result.rows.length) return reply.code(404).send({ error: "Lead not found" });
    if (input.takeover)
      await db.query(
        "UPDATE followups SET status='cancelled' WHERE business_id=$1 AND status='pending'",
        [id],
      );
    if (input.stage === "Won")
      await db.query("INSERT INTO clients(business_id) VALUES($1) ON CONFLICT DO NOTHING", [id]);
    await activity(db, "pipeline", "Lead updated by owner", id);
    return { ok: true };
  });
  app.delete("/api/leads/:id", async (req) => {
    const id = uuid.parse((req.params as any).id);
    await deleteLead(db, c, id);
    return { ok: true };
  });
  app.post("/api/leads/:id/contacts", async (req) => {
    const id = uuid.parse((req.params as any).id);
    const input = z
      .object({
        channel: z.enum(["email", "whatsapp", "phone", "social", "contact_form"]),
        address: z.string().max(500),
        sourceUrl: z.string().url(),
        publicBusiness: z.boolean(),
      })
      .parse(req.body);
    await db.query(
      "INSERT INTO contacts(business_id,channel,address,source_url,public_business) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [
        id,
        input.channel,
        normalizeContact(input.channel, input.address),
        input.sourceUrl,
        input.publicBusiness,
      ],
    );
    return { ok: true };
  });
  app.post("/api/consent", async (req) => {
    const input = z
      .object({
        contactId: uuid,
        basis: z.enum(["explicit_opt_in", "reviewed_business_contact", "revoked"]),
        evidence: z.string().min(10).max(3000),
        evidenceUrl: z.string().url(),
        expiresAt: z.string().datetime().nullable().default(null),
      })
      .strict()
      .parse(req.body);
    await db.transaction(async (tx) => {
      const contact = (await tx.query("SELECT * FROM contacts WHERE id=$1", [input.contactId]))
        .rows[0];
      if (!contact) throw new Error("Unknown contact");
      await tx.query(
        "INSERT INTO consent(contact_id,basis,evidence,evidence_url,expires_at) VALUES($1,$2,$3,$4,$5)",
        [input.contactId, input.basis, input.evidence, input.evidenceUrl, input.expiresAt],
      );
      if (input.basis === "revoked")
        await suppressBusiness(tx, c, contact.business_id, "Consent revoked");
      await activity(
        tx,
        "compliance",
        "Owner recorded channel eligibility evidence",
        contact.business_id,
        { basis: input.basis },
      );
    });
    return { ok: true };
  });
  app.post("/api/leads/:id/research", async (req) => {
    const id = uuid.parse((req.params as any).id);
    await enqueue(db, "research", { businessId: id }, `manual-research:${id}:${Date.now()}`);
    return { ok: true };
  });
  app.post("/api/leads/:id/compose", async (req) => {
    const id = uuid.parse((req.params as any).id);
    await enqueue(db, "compose", { businessId: id }, `manual-compose:${id}:${Date.now()}`);
    return { ok: true };
  });
  app.post("/api/leads/:id/send-mail", async (req) => {
    const id = uuid.parse((req.params as any).id);
    await enqueue(db, "compose", { businessId: id }, `manual-send-mail:${id}:${Date.now()}`);
    await activity(db, "outreach", "Owner requested email preparation and sending checks", id);
    return { ok: true };
  });
  app.post("/api/leads/send-mail", async (req) => {
    const input = z.object({ ids: z.array(z.string().uuid()).max(100).default([]) }).parse(req.body);
    let queued = 0;
    for (const id of input.ids) {
      await enqueue(db, "compose", { businessId: id }, `manual-send-mail:${id}:${Date.now()}`);
      queued++;
    }
    await activity(db, "outreach", "Owner requested bulk email preparation", null, { queued });
    return { ok: true, queued };
  });
  app.post("/api/messages/:id/approve", async (req) => {
    await approve(db, c, uuid.parse((req.params as any).id));
    return { ok: true };
  });
  app.post("/api/leads/:id/reply", async (req) => {
    const businessId = uuid.parse((req.params as any).id);
    const input = z
      .object({
        contactId: uuid,
        subject: z.string().max(250),
        text: z.string().min(1).max(10000),
        template: z
          .object({
            name: z.string().min(1).max(100),
            language: z.string().max(20),
            approved: z.literal(true),
            components: z.array(z.unknown()).default([]),
          })
          .optional(),
        media: z
          .object({
            type: z.enum(["image", "document", "audio", "video"]),
            id: z.string().max(500),
            caption: z.string().max(1000).optional(),
          })
          .optional(),
      })
      .strict()
      .parse(req.body);
    const contact = (
      await db.query("SELECT * FROM contacts WHERE id=$1 AND business_id=$2", [
        input.contactId,
        businessId,
      ])
    ).rows[0];
    if (!contact || !["email", "whatsapp"].includes(contact.channel))
      throw new Error("Invalid recipient");
    const last = (
      await db.query(
        "SELECT * FROM messages WHERE business_id=$1 AND direction='inbound' ORDER BY created_at DESC LIMIT 1",
        [businessId],
      )
    ).rows[0];
    const id = randomUUID();
    await db.query(
      "INSERT INTO messages(id,business_id,contact_id,channel,direction,kind,subject,body,status,approved_at,approved_hash,in_reply_to,thread_id,template,media) VALUES($1,$2,$3,$4,'outbound','manual',$5,$6,'queued',now(),$7,$8,$9,$10,$11)",
      [
        id,
        businessId,
        contact.id,
        contact.channel,
        input.subject,
        seal(input.text, c.ENCRYPTION_KEY),
        hash(input.text),
        last?.rfc_message_id,
        last?.thread_id,
        JSON.stringify(input.template ?? null),
        JSON.stringify(input.media ?? null),
      ],
    );
    await enqueue(db, "send", { messageId: id }, `send:${id}`);
    return { id };
  });
  app.get("/api/activity", async () => ({
    activity: (await db.query("SELECT * FROM activity ORDER BY id DESC LIMIT 200")).rows,
    jobs: (
      await db.query(
        "SELECT id,kind,state,attempts,run_at,last_error FROM jobs WHERE state<>'done' ORDER BY created_at DESC LIMIT 100",
      )
    ).rows,
  }));
  app.post("/api/jobs/:id/retry", async (req) => {
    const id = uuid.parse((req.params as any).id);
    await db.query(
      "UPDATE jobs SET state='pending',attempts=0,run_at=now(),lease_until=NULL,owner=NULL WHERE id=$1 AND state='dead'",
      [id],
    );
    await activity(db, "supervisor", "Owner retried dead-letter job");
    return { ok: true };
  });
  app.post("/api/discover", async () => {
    await enqueue(db, "discover", {}, `manual-discover:${Date.now()}`);
    await enqueue(db, "finder", {}, `manual-finder:${Date.now()}`);
    return { ok: true };
  });
  app.post("/api/leads/:id/proposals", async (req) => {
    const id = uuid.parse((req.params as any).id);
    await enqueue(db, "proposal", { businessId: id }, `proposal:${id}:${Date.now()}`);
    return { queued: true };
  });
  app.get("/api/proposals/:id/pdf", async (req, reply) => {
    const id = uuid.parse((req.params as any).id);
    const p = (await db.query("SELECT * FROM proposals WHERE id=$1", [id])).rows[0];
    if (!p) return reply.code(404).send({ error: "Not found" });
    reply
      .type("application/pdf")
      .header("Content-Disposition", `attachment; filename="proposal-${id}.pdf"`);
    return proposalPdf(p.content);
  });
  app.post("/api/leads/:id/meetings", async (req) => {
    const id = uuid.parse((req.params as any).id);
    const input = z
      .object({ startsAt: z.string().datetime(), url: z.string().url().optional() })
      .parse(req.body);
    await db.transaction(async (tx) => {
      await tx.query("INSERT INTO meetings(business_id,starts_at,url) VALUES($1,$2,$3)", [
        id,
        input.startsAt,
        input.url,
      ]);
      await tx.query("UPDATE businesses SET stage='Meeting scheduled' WHERE id=$1", [id]);
    });
    return { ok: true };
  });
  app.post("/api/leads/:id/revenue", async (req) => {
    const id = uuid.parse((req.params as any).id);
    const input = z
      .object({
        amount: z.number().positive(),
        currency: z.string().regex(/^[A-Z]{3}$/),
        reference: z.string().min(3).max(200),
        serviceId: z.string().max(100).optional(),
      })
      .parse(req.body);
    const lead = (await db.query("SELECT * FROM businesses WHERE id=$1", [id])).rows[0];
    await db.query(
      "INSERT INTO revenue(business_id,amount,currency,reference,service_id,region,country) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        id,
        input.amount,
        input.currency,
        input.reference,
        input.serviceId ?? lead?.recommended_service_id,
        lead?.location_verified
          ? lead.country === "Nigeria"
            ? "Nigeria"
            : "International"
          : "Unknown",
        lead?.country,
      ],
    );
    await activity(db, "analytics", "Owner recorded confirmed revenue", id, {
      amount: input.amount,
      currency: input.currency,
    });
    return { ok: true };
  });
  const unsubscribe = async (req: any, reply: any) => {
    const id = uuid.parse(req.params.id);
    const signature = String(req.query.token ?? "");
    if (!equal(signature, optoutToken(id, c.SESSION_SECRET)))
      return reply.code(403).send("Invalid unsubscribe link");
    const contact = (await db.query("SELECT * FROM contacts WHERE id=$1", [id])).rows[0];
    if (contact)
      await db.transaction((tx) =>
        suppressBusiness(tx, c, contact.business_id, "Recipient used unsubscribe link"),
      );
    return reply.type("text/plain").send("You will receive no further outreach.");
  };
  app.get("/api/unsubscribe/:id", unsubscribe);
  app.post("/api/unsubscribe/:id", unsubscribe);
  async function storeEvent(
    provider: string,
    id: string,
    kind: string,
    payload: any,
    providerId?: string,
  ) {
    await db.transaction(async (tx) => {
      const inserted = await tx.query(
        "INSERT INTO provider_events(id,provider,kind,payload,provider_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id",
        [
          `${provider}:${id}`,
          provider,
          kind,
          seal(JSON.stringify(payload), c.ENCRYPTION_KEY),
          providerId,
        ],
      );
      if (inserted.rows.length)
        await enqueue(tx, "event", { eventId: `${provider}:${id}` }, `event:${provider}:${id}`);
    });
  }
  app.post("/api/webhooks/resend", async (req, reply) => {
    if (!c.integrations.RESEND_WEBHOOK_SECRET)
      return reply.code(503).send({ error: "Webhook is not configured" });
    let event: any;
    try {
      event = new Resend(c.integrations.RESEND_API_KEY).webhooks.verify({
        payload: (req as any).rawBody,
        headers: {
          id: String(req.headers["svix-id"] ?? ""),
          timestamp: String(req.headers["svix-timestamp"] ?? ""),
          signature: String(req.headers["svix-signature"] ?? ""),
        },
        webhookSecret: c.integrations.RESEND_WEBHOOK_SECRET,
      });
    } catch {
      return reply.code(401).send({ error: "Invalid signature" });
    }
    await storeEvent(
      "resend",
      String(req.headers["svix-id"]),
      event.type,
      event,
      event.data?.email_id,
    );
    await markWebhook(db, "resend");
    return { ok: true };
  });
  app.get("/api/webhooks/whatsapp", async (req, reply) => {
    const q = req.query as any;
    if (
      !c.integrations.WHATSAPP_VERIFY_TOKEN ||
      q["hub.mode"] !== "subscribe" ||
      !equal(String(q["hub.verify_token"] ?? ""), c.integrations.WHATSAPP_VERIFY_TOKEN)
    )
      return reply.code(403).send("Invalid verify token");
    await markWebhook(db, "whatsapp");
    return reply.type("text/plain").send(String(q["hub.challenge"]));
  });
  app.post("/api/webhooks/whatsapp", async (req, reply) => {
    if (
      !verifyMeta(
        (req as any).rawBody ?? "",
        String(req.headers["x-hub-signature-256"] ?? ""),
        c.integrations.META_APP_SECRET ?? "",
      )
    )
      return reply.code(401).send({ error: "Invalid signature" });
    const payload = req.body as any;
    await markWebhook(db, "whatsapp");
    await storeEvent("whatsapp", hash((req as any).rawBody), "messages", payload);
    for (const entry of payload.entry ?? [])
      for (const change of entry.changes ?? [])
        if (change.value?.metadata?.phone_number_id === c.integrations.WHATSAPP_PHONE_NUMBER_ID)
          for (const status of change.value?.statuses ?? [])
            await storeEvent(
              "whatsapp",
              `${status.id}:${status.status}`,
              String(status.status),
              { status },
              status.id,
            );
    return { ok: true };
  });
  app.post("/api/webhooks/smtp", async (req, reply) => {
    const timestamp = String(req.headers["x-agent-timestamp"] ?? "");
    const signature = String(req.headers["x-agent-signature"] ?? "");
    const secret = c.integrations.SMTP_INBOUND_WEBHOOK_SECRET ?? "";
    if (
      Math.abs(Date.now() - Number(timestamp) * 1000) > 300000 ||
      !/^\d+$/.test(timestamp) ||
      !verifyMeta(`${timestamp}.${(req as any).rawBody}`, signature, secret)
    )
      return reply.code(401).send({ error: "Invalid signature" });
    const payload = inboundSchema.parse(req.body);
    if (payload.to) await db.query("INSERT INTO cursors(key,value) VALUES('email-inbound:smtp',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({mailboxHash:hash(payload.to.toLowerCase()),credentialHash:hash(secret),at:new Date().toISOString()})]);
    await storeEvent("smtp", payload.id, "incoming", { ...payload, provider: "smtp" });
    await markWebhook(db, "smtp");
    return { ok: true };
  });
  app.post("/api/webhooks/provider", async (req, reply) => {
    const provider = z.enum(["brevo", "smtp", "gmail"]).parse((req.body as any)?.provider);
    const timestamp = String(req.headers["x-agent-timestamp"] ?? "");
    if (
      !/^\d+$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp) * 1000) > 300000 ||
      !verifyMeta(
        `${timestamp}.${(req as any).rawBody}`,
        String(req.headers["x-agent-signature"] ?? ""),
        c.integrations[`${provider.toUpperCase()}_INBOUND_WEBHOOK_SECRET`] ?? "",
      )
    )
      return reply.code(401).send({ error: "Invalid signature" });
    const event = z
      .object({
        provider: z.enum(["brevo", "smtp", "gmail"]),
        id: z.string().min(1).max(500),
        kind: z.enum(["email.delivered", "email.bounced", "email.complained", "email.failed"]),
        providerId: z.string().min(1).max(500),
      })
      .strict()
      .parse(req.body);
    await storeEvent(event.provider, event.id, event.kind, event, event.providerId);
    await markWebhook(db, event.provider);
    return { ok: true };
  });
  app.post("/api/webhooks/email/:provider", async (req, reply) => {
    const provider = z.enum(["smtp", "brevo"]).parse((req.params as any).provider);
    const timestamp = String(req.headers["x-agent-timestamp"] ?? "");
    const secret = c.integrations[`${provider.toUpperCase()}_INBOUND_WEBHOOK_SECRET`] ?? "";
    if (!secret || !/^\d+$/.test(timestamp) || Math.abs(Date.now()-Number(timestamp)*1000)>300000 || !verifyMeta(`${timestamp}.${(req as any).rawBody}`,String(req.headers["x-agent-signature"]??""),secret)) return reply.code(401).send({error:"Invalid signature"});
    const payload = inboundSchema.extend({to:z.string().email(),channel:z.literal("email")}).parse(req.body);
    await storeEvent(provider,payload.id,"incoming",{...payload,provider});
    await db.query("INSERT INTO cursors(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",[`email-inbound:${provider}`,JSON.stringify({mailboxHash:hash(payload.to.toLowerCase()),credentialHash:hash(secret),at:new Date().toISOString()})]);
    await markWebhook(db,provider);
    return {ok:true};
  });
  app.post("/api/webhooks/telegram", async (req, reply) => {
    const e = c.integrations;
    if (
      !e.TELEGRAM_WEBHOOK_SECRET ||
      !equal(
        String(req.headers["x-telegram-bot-api-secret-token"] ?? ""),
        e.TELEGRAM_WEBHOOK_SECRET,
      )
    )
      return reply.code(401).send({ error: "Invalid signature" });
    const body = req.body as any;
    const message = body.message;
    if (
      !message ||
      !(e.TELEGRAM_USER_IDS ?? "")
        .split(",")
        .map((x) => x.trim())
        .includes(String(message.from?.id)) ||
      String(message.chat?.id) !== e.TELEGRAM_CHAT_ID
    )
      return reply.code(403).send({ error: "Unauthorized operator" });
    const updateId = z.number().int().nonnegative().parse(body.update_id);
    await markWebhook(db, "telegram");
    await db.transaction(async (tx) => {
      const inserted = await tx.query(
        "INSERT INTO cursors(key,value) VALUES($1,'{}') ON CONFLICT DO NOTHING RETURNING key",
        [`telegram-command:${updateId}`],
      );
      if (!inserted.rows.length) return;
      await enqueue(
        tx,
        "telegram-command",
        {
          text: seal(String(message.text ?? "/help").slice(0, 3000), c.ENCRYPTION_KEY),
          userId: String(message.from.id),
          chatId: String(message.chat.id),
          updateId,
          requestedAt: Date.now(),
        },
        `telegram-command:${updateId}`,
      );
    });
    return { ok: true };
  });
  if (serveUi && existsSync(resolve("dist/ui"))) {
    await app.register(staticFiles, { root: resolve("dist/ui"), prefix: "/" });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith("/api/")
        ? reply.code(404).send({ error: "Not found" })
        : reply.sendFile("index.html"),
    );
  }
  return app;
}
