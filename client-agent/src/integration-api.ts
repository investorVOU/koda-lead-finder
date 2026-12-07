import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Config } from "./config.js";
import { activity, settings, type Database } from "./db.js";
import { integrationList, saveIntegration, testIntegration, telegramApi } from "./integrations.js";
import { runtimeConfig } from "./runtime-config.js";
import { seal, unseal, token, hash, equal } from "./security.js";
import { operatingState, setOperation } from "./operations.js";
import { sendEmail, sendWhatsApp } from "./providers.js";
import { apiJson } from "./network.js";
import { searchBusinesses, searchHealth } from "./search.js";
import { syncTelegramCommands } from "./telegram-agent.js";
import { senderIdentity } from "./email-identity.js";

const session = (req: any) => req.session.digest as string;
export function integrationApi(app: FastifyInstance, db: Database, base: Config) {
  app.post("/api/integrations/telegram/commands", async () => { await syncTelegramCommands(db, await runtimeConfig(db, base)); return { ok: true, detail: "Telegram command menu refreshed for the authorized owner chat." }; });
  app.get("/api/integrations/searxng/health", async () =>
    searchHealth(db, await runtimeConfig(db, base)),
  );
  app.post("/api/integrations/searxng/search", async (req) => {
    const { query } = z.object({ query: z.string().min(2).max(300) }).parse(req.body);
    return searchBusinesses(db, await runtimeConfig(db, base), query);
  });
  app.get("/api/integrations", async () => ({
    integrations: await integrationList(db, base),
    precedence:
      "Saved database values > environment fallback > documented defaults. Blank fields preserve values; Clear removes the fallback. Disabled integrations cannot use environment credentials. Secrets are never returned.",
    verifiedEmail: !!(await db.query("SELECT 1 FROM operator_destinations WHERE kind='email'")).rows
      .length,
  }));
  app.put("/api/integrations/:id", async (req) => {
    await saveIntegration(db, base, z.string().parse((req.params as any).id), req.body);
    return { ok: true };
  });
  app.post(
    "/api/integrations/:id/test",
    { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } },
    async (req) => testIntegration(db, base, (req.params as any).id),
  );
  app.post("/api/integrations/email/active", async (req) => {
    const { provider } = z
      .object({ provider: z.enum(["resend", "gmail", "smtp", "brevo"]) })
      .parse(req.body);
    const candidate = await runtimeConfig(db, base, provider);
    senderIdentity(candidate, provider);
    await db.query(
      "UPDATE settings SET value=jsonb_set(value,'{emailProvider}',$1::jsonb),updated_at=now() WHERE id=true",
      [JSON.stringify(provider)],
    );
    return { ok: true };
  });
  app.get("/api/operation", () => operatingState(db, base));
  app.post("/api/operation", async (req) => setOperation(db, base, req.body));
  async function challenge(req: any, id: string, kind: string) {
    const r = (
      await db.query(
        "SELECT * FROM operator_challenges WHERE id=$1 AND kind=$2 AND session_digest=$3 AND expires_at>now() AND consumed_at IS NULL",
        [id, kind, session(req)],
      )
    ).rows[0];
    if (!r)
      throw Object.assign(new Error("Setup challenge expired or belongs to another session"), {
        statusCode: 400,
      });
    return { row: r, data: JSON.parse(unseal(r.encrypted_payload, base.ENCRYPTION_KEY)) };
  }
  async function newChallenge(req: any, kind: string, data: object) {
    const id = token();
    await db.query(
      "INSERT INTO operator_challenges(id,kind,session_digest,encrypted_payload,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')",
      [id, kind, session(req), seal(JSON.stringify(data), base.ENCRYPTION_KEY)],
    );
    return id;
  }
  async function updateCredential(id: string, values: Record<string, string>, c: Config = base) {
    const row = (await integrationList(db, c)).find((r) => r.id === id)!;
    await saveIntegration(db, c, id, { enabled: true, revision: row.revision, values });
  }
  app.post("/api/integrations/telegram/pair/start", async (req) => {
    const c = await runtimeConfig(db, base);
    const me = await telegramApi(c, "getMe");
    const hook = await telegramApi(c, "getWebhookInfo");
    if (hook.url)
      throw Object.assign(
        new Error(
          "This bot already has a webhook. Use a dedicated bot or explicitly disconnect its webhook first.",
        ),
        { statusCode: 409 },
      );
    const nonce = token();
    const id = await newChallenge(req, "telegram", {
      nonce,
      tokenHash: hash(c.integrations.TELEGRAM_BOT_TOKEN!),
      candidate: null,
    });
    return {
      id,
      link: `https://t.me/${me.username}?start=${nonce}`,
      instruction:
        "Open this link in your private bot chat, press Start, then Detect pairing. The link expires in 10 minutes.",
    };
  });
  app.post("/api/integrations/telegram/pair/detect", async (req) => {
    const { id } = z.object({ id: z.string().max(100) }).parse(req.body);
    const { data } = await challenge(req, id, "telegram");
    const c = await runtimeConfig(db, base);
    if (data.tokenHash !== hash(c.integrations.TELEGRAM_BOT_TOKEN!))
      throw Object.assign(new Error("Bot configuration changed; restart pairing"), {
        statusCode: 409,
      });
    const updates = await telegramApi(c, "getUpdates", {
      timeout: 0,
      limit: 100,
      allowed_updates: ["message"],
    });
    const found = updates.find(
      (u: any) =>
        u.message?.chat?.type === "private" &&
        String(u.message?.text) === `/start ${data.nonce}` &&
        String(u.message?.from?.id) === String(u.message?.chat?.id),
    );
    if (!found)
      return {
        detected: false,
        instruction:
          "No matching private pairing message yet. Open the pairing link and press Start.",
      };
    data.candidate = {
      chatId: String(found.message.chat.id),
      userId: String(found.message.from.id),
      name: String(found.message.from.first_name ?? "Owner").slice(0, 100),
      updateId: found.update_id,
    };
    await db.query(
      "UPDATE operator_challenges SET encrypted_payload=$2 WHERE id=$1 AND consumed_at IS NULL",
      [id, seal(JSON.stringify(data), base.ENCRYPTION_KEY)],
    );
    return { detected: true, candidate: data.candidate };
  });
  app.post("/api/integrations/telegram/pair/confirm", async (req) => {
    const { id, confirmation } = z
      .object({ id: z.string().max(100), confirmation: z.literal("CONFIRM TELEGRAM OWNER") })
      .parse(req.body);
    void confirmation;
    const { data } = await challenge(req, id, "telegram");
    if (!data.candidate || !base.APP_URL.startsWith("https://"))
      throw Object.assign(
        new Error(
          "Detect your owner identity and configure a deployed HTTPS APP_URL before registering the webhook",
        ),
        { statusCode: 400 },
      );
    const c = await runtimeConfig(db, base);
    if (data.tokenHash !== hash(c.integrations.TELEGRAM_BOT_TOKEN!))
      throw Object.assign(new Error("Bot configuration changed; restart pairing"), {
        statusCode: 409,
      });
    const claimed = await db.query(
      "UPDATE operator_challenges SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL RETURNING id",
      [id],
    );
    if (!claimed.rows.length)
      throw Object.assign(new Error("Pairing already consumed"), { statusCode: 409 });
    const secret = token();
    // Keep the nonce-bound confirmation even if registration fails; never silently authorize a different chat.
    await updateCredential("telegram", {
      TELEGRAM_CHAT_ID: data.candidate.chatId,
      TELEGRAM_USER_IDS: data.candidate.userId,
      TELEGRAM_WEBHOOK_SECRET: secret,
    });
    const fresh = await runtimeConfig(db, base);
    await syncTelegramCommands(db, fresh);
    const hook = await telegramApi(fresh, "getWebhookInfo");
    if (hook.url !== `${base.APP_URL}/api/webhooks/telegram`)
      throw new Error("Webhook registration not verified");
    await telegramApi(fresh, "sendMessage", {
      chat_id: data.candidate.chatId,
      text: "KodarAi owner paired. Notifications and authorized commands are connected. Use /help for commands.",
    });
    await db.query(
      "UPDATE integration_configs SET status='connected',last_success_at=now() WHERE id='telegram'",
    );
    await activity(db, "security", "Owner explicitly confirmed Telegram pairing");
    return {
      ok: true,
      detail:
        "Webhook registered and test notification sent. Callback receipt will be shown after your next command.",
    };
  });
  app.post("/api/integrations/telegram/disconnect", async (req) => {
    z.object({ confirmation: z.literal("DISCONNECT BOT WEBHOOK") }).parse(req.body);
    await telegramApi(await runtimeConfig(db, base), "deleteWebhook", {
      drop_pending_updates: false,
    });
    const row = (await integrationList(db, base)).find((x) => x.id === "telegram")!;
    await saveIntegration(db, base, "telegram", {
      enabled: false,
      revision: row.revision,
      values: {},
    });
    return { ok: true };
  });
  app.post("/api/integrations/gmail/oauth/start", async (req) => {
    const c = await runtimeConfig(db, base);
    if (!c.integrations.GMAIL_CLIENT_ID || !c.integrations.GMAIL_CLIENT_SECRET)
      throw Object.assign(new Error("Save the Gmail client ID and secret first"), {
        statusCode: 400,
      });
    const state = await newChallenge(req, "gmail-oauth", {
      clientHash: hash(c.integrations.GMAIL_CLIENT_ID),
      pending: false,
    });
    const params = new URLSearchParams({
      client_id: c.integrations.GMAIL_CLIENT_ID,
      redirect_uri: `${base.APP_URL}/api/integrations/gmail/oauth/callback`,
      response_type: "code",
      scope:
        "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.settings.basic",
      access_type: "offline",
      prompt: "consent",
      state,
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
  });
  // The callback is public but cannot install credentials: completion requires the original owner session + CSRF.
  app.get("/api/integrations/gmail/oauth/callback", async (req, reply) => {
    const q = z
      .object({ state: z.string().max(100), code: z.string().max(4000) })
      .safeParse(req.query);
    if (!q.success)
      return reply
        .code(400)
        .type("text/plain")
        .send("OAuth authorization failed. Return to Settings and try again.");
    const r = (
      await db.query(
        "SELECT * FROM operator_challenges WHERE id=$1 AND kind='gmail-oauth' AND expires_at>now() AND consumed_at IS NULL",
        [q.data.state],
      )
    ).rows[0];
    if (!r) return reply.code(400).send({ error: "Invalid OAuth state" });
    const data = JSON.parse(unseal(r.encrypted_payload, base.ENCRYPTION_KEY));
    if (data.pending) return reply.code(409).send({ error: "OAuth callback already received" });
    const c = await runtimeConfig(db, base);
    if (hash(c.integrations.GMAIL_CLIENT_ID ?? "") !== data.clientHash)
      return reply.code(409).send({ error: "OAuth client changed" });
    const tokens = await apiJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: c.integrations.GMAIL_CLIENT_ID!,
        client_secret: c.integrations.GMAIL_CLIENT_SECRET!,
        redirect_uri: `${base.APP_URL}/api/integrations/gmail/oauth/callback`,
        code: q.data.code,
        grant_type: "authorization_code",
      }),
    });
    if (
      !tokens.refresh_token ||
      !String(tokens.scope).includes("gmail.readonly") ||
      !String(tokens.scope).includes("gmail.send")
    )
      throw new Error("Both Gmail scopes and a refresh token are required");
    await db.query(
      "UPDATE operator_challenges SET encrypted_payload=$2 WHERE id=$1 AND consumed_at IS NULL",
      [
        q.data.state,
        seal(
          JSON.stringify({ ...data, pending: true, refreshToken: tokens.refresh_token }),
          base.ENCRYPTION_KEY,
        ),
      ],
    );
    return reply.redirect(`/?gmail_setup=${encodeURIComponent(q.data.state)}`);
  });
  app.post("/api/integrations/gmail/oauth/complete", async (req) => {
    const { id } = z.object({ id: z.string().max(100) }).parse(req.body);
    const { data } = await challenge(req, id, "gmail-oauth");
    if (!data.pending || !data.refreshToken)
      throw Object.assign(new Error("Google authorization has not completed"), { statusCode: 400 });
    const claimed = await db.query(
      "UPDATE operator_challenges SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL RETURNING id",
      [id],
    );
    if (!claimed.rows.length)
      throw Object.assign(new Error("Authorization already consumed"), { statusCode: 409 });
    await updateCredential("gmail", { GMAIL_REFRESH_TOKEN: data.refreshToken });
    return testIntegration(db, base, "gmail");
  });
  app.post(
    "/api/integrations/email/verify/start",
    { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } },
    async (req) => {
      const { provider } = z.object({ confirmation: z.literal("SEND OWNER VERIFICATION EMAIL"), provider: z.enum(["resend","gmail","brevo","smtp"]).optional() }).parse(req.body);
      const c = await runtimeConfig(db, base, provider);
      const selected = provider ?? (await settings(db)).emailProvider;
      const to = z.string().email().parse(c.integrations.EMAIL_REPLY_TO);
      const code = token().slice(0, 12);
      const id = await newChallenge(req, "owner-email", { to, codeHash: hash(code), attempts: 0 });
      await sendEmail({ ...c, OUTBOUND_ENABLED: "true", DRY_RUN: "false" }, { ...await settings(db), emailProvider: selected }, {
        id: randomUUID(),
        to,
        subject: "Verify your KodarAi owner mailbox",
        text: `Your one-time owner verification code is: ${code}\n\nExpires in ten minutes. This confirms the dashboard's owner test destination only.`,
        unsubscribeUrl: base.APP_URL,
      });
      await activity(db, "security", "Owner requested mailbox verification message");
      return {
        id,
        detail:
          "Verification code sent to your configured Reply-To. This operator action is separate from prospect outbound mode.",
      };
    },
  );
  app.post("/api/integrations/email/verify/confirm", async (req) => {
    const { id, code } = z
      .object({ id: z.string().max(100), code: z.string().max(100) })
      .parse(req.body);
    const { data } = await challenge(req, id, "owner-email");
    const result = await db.query(
      "UPDATE operator_challenges SET encrypted_payload=$2 WHERE id=$1 AND consumed_at IS NULL RETURNING id",
      [id, seal(JSON.stringify({ ...data, attempts: data.attempts + 1 }), base.ENCRYPTION_KEY)],
    );
    if (!result.rows.length || data.attempts >= 5 || !equal(hash(code), data.codeHash))
      throw Object.assign(new Error("Invalid or exhausted verification code"), { statusCode: 400 });
    await db.query(
      "INSERT INTO operator_destinations(kind,encrypted_address) VALUES('email',$1) ON CONFLICT(kind) DO UPDATE SET encrypted_address=EXCLUDED.encrypted_address,verified_at=now()",
      [seal(data.to, base.ENCRYPTION_KEY)],
    );
    await db.query("UPDATE operator_challenges SET consumed_at=now() WHERE id=$1", [id]);
    return { ok: true };
  });
  app.post(
    "/api/integrations/email/test-send",
    { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } },
    async (req) => {
      const { provider } = z.object({ confirmation: z.literal("SEND TEST TO VERIFIED OWNER"), provider: z.enum(["resend","gmail","brevo","smtp"]).optional() }).parse(req.body);
      const destination = (await db.query("SELECT * FROM operator_destinations WHERE kind='email'"))
        .rows[0];
      if (!destination)
        throw Object.assign(new Error("Verify your owner mailbox first"), { statusCode: 400 });
      const c = await runtimeConfig(db, base, provider);
      const receipt = await sendEmail(
        { ...c, OUTBOUND_ENABLED: "true", DRY_RUN: "false" },
        { ...await settings(db), ...(provider ? { emailProvider: provider } : {}) },
        {
          id: randomUUID(),
          to: unseal(destination.encrypted_address, base.ENCRYPTION_KEY),
          subject: "KodarAi owner connection test",
          text: "Your email provider can send operator test mail. Prospect sending still follows the dashboard operating mode and eligibility checks.",
          unsubscribeUrl: base.APP_URL,
        },
      );
      await activity(db, "integrations", "Owner test email accepted by provider", null, {
        providerId: receipt.id,
      });
      return {
        ok: true,
        detail: "Provider accepted the owner test email; inbox delivery is not yet confirmed.",
      };
    },
  );
  app.get("/api/integrations/whatsapp/templates", async () => {
    const c = await runtimeConfig(db, base);
    const e = c.integrations;
    if (!e.WHATSAPP_BUSINESS_ACCOUNT_ID || !e.WHATSAPP_ACCESS_TOKEN)
      return {
        templates: [],
        detail: "Save a business account ID and token to load approved templates.",
      };
    const r = await apiJson(
      `https://graph.facebook.com/${e.META_GRAPH_VERSION}/${e.WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates?fields=id,name,status,language,components&limit=100`,
      { headers: { Authorization: `Bearer ${e.WHATSAPP_ACCESS_TOKEN}` } },
    );
    return {
      templates: (r.data ?? [])
        .filter((t: any) => t.status === "APPROVED")
        .map((t: any) => ({
          id: t.id,
          name: t.name,
          language: t.language,
          components: t.components,
        })),
    };
  });
  app.post(
    "/api/integrations/whatsapp/test-send",
    { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } },
    async (req) => {
      const { template, language } = z
        .object({
          confirmation: z.literal("SEND TO MY OPTED-IN TEST PHONE"),
          template: z.string().regex(/^[a-z0-9_]+$/),
          language: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
        })
        .parse(req.body);
      const c = await runtimeConfig(db, base);
      const e = c.integrations;
      const to = z
        .string()
        .regex(/^\+[1-9]\d{6,14}$/)
        .parse(e.WHATSAPP_TEST_RECIPIENT);
      if (!e.WHATSAPP_BUSINESS_ACCOUNT_ID)
        throw Object.assign(
          new Error("Configure the business account ID to verify approved templates"),
          { statusCode: 400 },
        );
      const list = await apiJson(
        `https://graph.facebook.com/${e.META_GRAPH_VERSION}/${e.WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates?fields=name,status,language,components&limit=100`,
        { headers: { Authorization: `Bearer ${e.WHATSAPP_ACCESS_TOKEN}` } },
      );
      const approved = list.data?.find(
        (t: any) => t.name === template && t.language === language && t.status === "APPROVED",
      );
      if (
        !approved ||
        JSON.stringify(approved.components ?? []).includes("{{") ||
        (approved.components ?? []).some((x: any) => x.type === "HEADER" && x.format !== "TEXT")
      )
        throw Object.assign(
          new Error(
            "Choose an approved template with no required variables or media for this simple test",
          ),
          { statusCode: 400 },
        );
      const receipt = await sendWhatsApp(
        { ...c, OUTBOUND_ENABLED: "true", DRY_RUN: "false" },
        {
          id: randomUUID(),
          to,
          subject: "",
          text: "",
          unsubscribeUrl: base.APP_URL,
          template: { name: template, language },
        },
      );
      await activity(
        db,
        "integrations",
        "Owner opted-in WhatsApp test accepted by provider",
        null,
        { providerId: receipt.id },
      );
      return {
        ok: true,
        detail:
          "Meta accepted the test template. Delivery may incur fees; acceptance is not delivery.",
      };
    },
  );
}
