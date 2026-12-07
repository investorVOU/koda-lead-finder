import { z } from "zod";
import nodemailer from "nodemailer";
import type { Config } from "./config.js";
import { settings, activity, type Database, type Db } from "./db.js";
import { definition, integrationRegistry } from "./integration-registry.js";
import { seal, unseal, hash } from "./security.js";
import { runtimeConfig } from "./runtime-config.js";
import { apiJson, publicFetch, validateUrl } from "./network.js";
import { gmailToken } from "./providers.js";
import { searchBusinesses, searchHealth } from "./search.js";
import { emailField, legacyEmailOwner, isEmailProvider, mailbox, checkProviderSender, SenderIdentityError, replyMonitoring } from "./email-identity.js";

export async function saveIntegration(db: Db, base: Config, id: string, input: unknown) {
  const def = definition(id);
  const body = z
    .object({
      enabled: z.boolean(),
      revision: z.number().int().min(0),
      values: z.record(z.string(), z.string().max(8000).nullable()),
    })
    .strict()
    .parse(input);
  if (isEmailProvider(id)) {
    for (const [oldKey, suffix] of [["EMAIL_FROM", "FROM"], ["EMAIL_REPLY_TO", "REPLY_TO"], ["INBOUND_WEBHOOK_SECRET", "INBOUND_WEBHOOK_SECRET"]]) {
      if (Object.hasOwn(body.values, oldKey)) {
        if (!Object.hasOwn(body.values,`${id.toUpperCase()}_${suffix}`)) body.values[`${id.toUpperCase()}_${suffix}`] = body.values[oldKey];
        delete body.values[oldKey];
      }
    }
  }
  if (Object.keys(body.values).some((key) => !def.fields.some((f) => f.key === key)))
    throw Object.assign(new Error("Unsupported configuration field"), { statusCode: 400 });
  const existing = (await db.query("SELECT * FROM integration_configs WHERE id=$1", [id])).rows[0];
  const values = existing ? JSON.parse(unseal(existing.encrypted_values, base.ENCRYPTION_KEY)) : {};
  for (const [key, value] of Object.entries(body.values)) {
    if (value === "") continue; // Empty input preserves an existing value; null explicitly clears fallback.
    if (value && /[\r\n]/.test(value))
      throw Object.assign(new Error("Multiline credential values are not supported"), {
        statusCode: 400,
      });
    values[key] = value;
  }
  const candidate = {
    ...base.integrations,
    ...Object.fromEntries(def.fields.filter((f) => f.default).map((f) => [f.key, f.default])),
    ...values,
  };
  if (isEmailProvider(id)) {
    const owner = await legacyEmailOwner(db, (await settings(db)).emailProvider);
    for (const suffix of ["FROM", "REPLY_TO", "INBOUND_WEBHOOK_SECRET"])
      candidate[`${id.toUpperCase()}_${suffix}`] = emailField(values, base.integrations, id, suffix, owner).value;
    for (const suffix of ["FROM", "REPLY_TO"]) {
      const value = candidate[`${id.toUpperCase()}_${suffix}`];
      if (value) { try { mailbox(value, suffix === "FROM"); } catch { throw Object.assign(new SenderIdentityError("Use a single valid From mailbox and a bare Reply-To email; multiple addresses and header injection are rejected."),{statusCode:400}); } }
    }
    if (candidate[`${id.toUpperCase()}_SENDER_VERIFIED`] && !["true", "false"].includes(candidate[`${id.toUpperCase()}_SENDER_VERIFIED`])) throw new Error("Sender verification must be true or false");
    const monitor = candidate[`${id.toUpperCase()}_REPLY_MONITOR`];
    if (monitor && !["manual", "gmail", ...(id === "resend" ? ["resend"] : []), ...(["smtp", "brevo"].includes(id) ? ["gateway"] : [])].includes(monitor)) throw new Error("Invalid reply monitoring mode");
  }
  if (body.enabled && def.fields.some((f) => f.required && !candidate[f.key]))
    throw Object.assign(new Error("Complete the required fields before enabling"), {
      statusCode: 400,
    });
  if (values.GROQ_BASE_URL && values.GROQ_BASE_URL !== "https://api.groq.com/openai/v1")
    throw Object.assign(new Error("Use the Groq Cloud endpoint"), { statusCode: 400 });
  for (const key of ["SEARXNG_URL", "OVERPASS_URL"])
    if (values[key]) {
      if (
        key === "SEARXNG_URL" &&
        values[key] === "http://127.0.0.1:8080" &&
        (base.integrations.BUNDLED_SEARXNG === "true" ||
          base.integrations.ALLOW_LOCAL_SEARXNG === "true")
      )
        continue;
      if (!String(values[key]).startsWith("https://"))
        throw Object.assign(new Error("Use a public HTTPS endpoint"), { statusCode: 400 });
      await validateUrl(values[key]);
    }
  for (const key of [
    "SEARXNG_DAILY_SEARCHES",
    "SEARXNG_SEARCHES_PER_MINUTE",
    "SEARXNG_CACHE_HOURS",
  ])
    if (values[key] && (!/^\d+$/.test(values[key]) || Number(values[key]) > 1000))
      throw Object.assign(new Error("Invalid search limit"), { statusCode: 400 });
  for (const key of ["EMAIL_FROM", "EMAIL_REPLY_TO"])
    if (values[key]) {
      const address = String(values[key]).match(/<([^>]+)>$/)?.[1] ?? values[key];
      if (!z.string().email().safeParse(address).success)
        throw Object.assign(new Error("Invalid sender address"), { statusCode: 400 });
    }
  if (values.SMTP_PORT && ![465, 587, 2525].includes(Number(values.SMTP_PORT)))
    throw Object.assign(new Error("Use SMTP port 465, 587 or 2525"), { statusCode: 400 });
  if (values.SMTP_SECURE && !["true", "false"].includes(values.SMTP_SECURE))
    throw Object.assign(new Error("SMTP_SECURE must be true or false"), { statusCode: 400 });
  if (values.META_GRAPH_VERSION && !/^v\d+\.\d+$/.test(values.META_GRAPH_VERSION))
    throw Object.assign(new Error("Invalid Graph version"), { statusCode: 400 });
  for (const key of ["WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID"])
    if (values[key] && !/^\d+$/.test(values[key]))
      throw Object.assign(new Error("Meta IDs must be numeric"), { statusCode: 400 });
  if (values.TELEGRAM_CHAT_ID && !/^-?\d+$/.test(values.TELEGRAM_CHAT_ID))
    throw Object.assign(new Error("Invalid Telegram chat ID"), { statusCode: 400 });
  if (values.TELEGRAM_USER_IDS && !/^\d+(\s*,\s*\d+)*$/.test(values.TELEGRAM_USER_IDS))
    throw Object.assign(new Error("Invalid Telegram user IDs"), { statusCode: 400 });
  const encrypted = seal(JSON.stringify(values), base.ENCRYPTION_KEY);
  const result = existing
    ? await db.query(
        "UPDATE integration_configs SET enabled=$2,encrypted_values=$3,revision=revision+1,status='untested',webhook_verified_at=NULL,updated_at=now() WHERE id=$1 AND revision=$4 RETURNING id",
        [id, body.enabled, encrypted, body.revision],
      )
    : await db.query(
        "INSERT INTO integration_configs(id,enabled,encrypted_values) SELECT $1,$2,$3 WHERE $4=0 ON CONFLICT DO NOTHING RETURNING id",
        [id, body.enabled, encrypted, body.revision],
      );
  if (!result.rows.length)
    throw Object.assign(new Error("Configuration changed; reload and try again"), {
      statusCode: 409,
    });
  await activity(db, "security", "Integration configuration updated", null, {
    integration: id,
    enabled: body.enabled,
  });
}
export async function integrationList(db: Db, base: Config) {
  const rows = (await db.query("SELECT * FROM integration_configs")).rows;
  const s = await settings(db);
  const owner = await legacyEmailOwner(db, s.emailProvider);
  const resolved = await runtimeConfig(db, base);
  const lastPoll =
    (await db.query("SELECT value FROM cursors WHERE key='gmail-last-success'")).rows[0]?.value ??
    null;
  return Promise.all(integrationRegistry.map(async (def) => {
    const row = rows.find((r) => r.id === def.id);
    const values = row ? JSON.parse(unseal(row.encrypted_values, base.ENCRYPTION_KEY)) : {};
    const identityField = (key: string) => isEmailProvider(def.id) && /_(FROM|REPLY_TO|INBOUND_WEBHOOK_SECRET)$/.test(key) ? emailField(values, base.integrations, def.id, key.slice(def.id.length+1), owner) : null;
    const configured = (key: string) => identityField(key) ? !!identityField(key)!.value :
      Object.hasOwn(values, key)
        ? !!values[key]
        : !!(base.integrations[key] ?? def.fields.find((f) => f.key === key)?.default);
    const credentialReady = def.fields.filter((f) => f.required).every((f) => configured(f.key));
    const webhook = !def.webhook
      ? undefined
      : def.id === "gmail"
        ? `${base.APP_URL}/api/integrations/gmail/oauth/callback`
        : `${base.APP_URL}/api/webhooks/${def.webhook}`;
    return {
      ...def,
      webhook,
      enabled: row?.enabled ?? credentialReady,
      revision: row?.revision ?? 0,
      status: row?.status ?? "untested",
      lastSuccess: row?.last_success_at ?? null,
      recentErrors: row?.recent_errors ?? [],
      webhookVerifiedAt: row?.webhook_verified_at ?? null,
      inboundLastSuccess: def.id === "gmail" ? lastPoll : (row?.webhook_verified_at ?? null),
      fields: def.fields.map((f) => ({
        ...f,
        ...(!f.secret ? {value:identityField(f.key)?.value ?? (Object.hasOwn(values,f.key) ? values[f.key] ?? "" : base.integrations[f.key] ?? f.default ?? "")} : {}),
        configured: configured(f.key),
        source: identityField(f.key)?.source ?? (Object.hasOwn(values, f.key)
          ? values[f.key] === null
            ? "cleared"
            : "database"
          : base.integrations[f.key]
            ? "environment"
            : f.default
              ? "default"
              : "missing"),
      })),
      activeEmail: s.emailProvider === def.id,
      replyMonitoring: isEmailProvider(def.id) ? await replyMonitoring(db, resolved, s, def.id) : undefined,
      pricingChecked: ["resend", "groq", "telegram"].includes(def.id) ? "2026-12-05" : null,
    };
  }));
}
export async function markWebhook(db: Db, id: string) {
  await db.query("UPDATE integration_configs SET webhook_verified_at=now() WHERE id=$1", [id]);
}
export async function testIntegration(db: Database, base: Config, id: string) {
  definition(id);
  const c = await runtimeConfig(db, base, isEmailProvider(id) ? id : undefined);
  const e = c.integrations;
  const current = (await integrationList(db, base)).find((x) => x.id === id)!;
  if (!current.enabled)
    throw Object.assign(new Error("Enable and save the integration first"), { statusCode: 400 });
  let detail = "Connection verified. No client message sent.";
  let setupError: string | undefined;
  try {
    if (id === "groq") {
      const r = await apiJson(`${e.GROQ_BASE_URL}/models`, {
        headers: { Authorization: `Bearer ${e.GROQ_API_KEY}` },
      });
      if (
        [e.GROQ_FAST_MODEL, e.GROQ_REASONING_MODEL].some(
          (m) => !r.data?.some((x: any) => x.id === m),
        )
      )
        throw new Error("Model unavailable");
      detail = "API key and both configured models verified. No inference tokens consumed.";
    } else if (id === "resend") detail = (await checkProviderSender(c, id)).detail;
    else if (id === "gmail") {
      const result = await checkProviderSender(c, "gmail", await gmailToken(c));
      await db.query("INSERT INTO cursors(key,value) VALUES('gmail-mailbox',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({mailboxHash:result.mailboxHash,at:new Date().toISOString()})]);
      const r = { emailAddress: c.integrations.GMAIL_REPLY_TO! };
      await db.query(
        "INSERT INTO operator_destinations(kind,encrypted_address) SELECT 'email',$1 WHERE $2=($3::text) ON CONFLICT(kind) DO NOTHING",
        [seal(r.emailAddress.toLowerCase(), c.ENCRYPTION_KEY), result.mailboxHash, hash(r.emailAddress.toLowerCase())],
      );
      detail = "OAuth mailbox access verified. Incoming polling is reported separately.";
    } else if (id === "smtp") {
      await validateUrl(`https://${e.SMTP_HOST}`);
      const transport = nodemailer.createTransport({
        host: e.SMTP_HOST,
        port: Number(e.SMTP_PORT ?? 465),
        secure: e.SMTP_SECURE !== "false",
        requireTLS: e.SMTP_SECURE === "false",
        auth: { user: e.SMTP_USER, pass: e.SMTP_PASSWORD },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        tls: { rejectUnauthorized: true },
      });
      try {
        await transport.verify();
      } finally {
        transport.close();
      }
      detail = "SMTP authentication verified. Incoming replies require an external gateway.";
    } else if (id === "brevo") detail = (await checkProviderSender(c,id)).detail;
    else if (id === "telegram") {
      const r = await telegramApi(c, "getMe");
      const hook = await telegramApi(c, "getWebhookInfo");
      if (!e.TELEGRAM_CHAT_ID || !e.TELEGRAM_USER_IDS || !e.TELEGRAM_WEBHOOK_SECRET ||
          hook.url !== `${c.APP_URL}/api/webhooks/telegram`) {
        setupError = "Bot token works, but command delivery is disconnected. Complete owner pairing or refresh the command menu after saving owner IDs and the webhook secret.";
        throw new Error(setupError);
      }
      detail = `Bot identity and command webhook verified: @${r.username}. Pending updates: ${hook.pending_update_count ?? 0}.`;
    } else if (id === "whatsapp") {
      const r = await apiJson(
        `https://graph.facebook.com/${e.META_GRAPH_VERSION}/${e.WHATSAPP_PHONE_NUMBER_ID}?fields=id,display_phone_number,verified_name`,
        { headers: { Authorization: `Bearer ${e.WHATSAPP_ACCESS_TOKEN}` } },
      );
      if (String(r.id) !== e.WHATSAPP_PHONE_NUMBER_ID) throw new Error("Invalid phone ID");
      detail =
        "Cloud API access and phone number ID verified. Webhook and template eligibility are separate checks.";
    } else if (id === "places")
      await apiJson("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": e.GOOGLE_PLACES_API_KEY!,
          "X-Goog-FieldMask": "places.id",
        },
        body: JSON.stringify({ textQuery: "business in Lagos Nigeria", pageSize: 1 }),
      });
    else if (id === "pagespeed")
      await apiJson(
        `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=https%3A%2F%2Fexample.com&key=${encodeURIComponent(e.PAGESPEED_API_KEY!)}`,
      );
    else if (id === "brave")
      await apiJson("https://api.search.brave.com/res/v1/web/search?q=business&count=1", {
        headers: { "X-Subscription-Token": e.BRAVE_SEARCH_API_KEY! },
      });
    else if (id === "searxng") {
      const health = await searchHealth(db, c);
      if (!health.available) throw new Error("Search server unavailable");
      const r = await searchBusinesses(db, c, "business Nigeria");
      detail = `JSON API operational (${health.mode}); ${r.results.length} results, ${r.unresponsive_engines.length} upstream failures. Empty results do not imply matching businesses exist.`;
    } else if (id === "overpass") {
      const u = new URL(e.OVERPASS_URL!);
      u.pathname = u.pathname.replace(/interpreter$/, "status");
      const r = await publicFetch(u.href);
      if (r.status !== 200) throw new Error("Endpoint unavailable");
    }
    await db.query(
      "UPDATE integration_configs SET status='connected',last_success_at=now(),recent_errors='[]' WHERE id=$1",
      [id],
    );
    // Persist health for environment-only configurations without copying their values to plaintext.
    await db.query(
      "INSERT INTO integration_configs(id,enabled,encrypted_values,status,last_success_at) VALUES($1,true,$2,'connected',now()) ON CONFLICT DO NOTHING",
      [id, seal("{}", base.ENCRYPTION_KEY)],
    );
    return { ok: true, detail };
  } catch (failure) {
    const error = setupError ?? (failure instanceof SenderIdentityError ? failure.message : undefined) ??
      "Connection check failed. Check credentials, permissions, quota and network access. No provider payload or secret was retained.";
    await db.query(
      "UPDATE integration_configs SET status='error',recent_errors=(jsonb_build_array(jsonb_build_object('at',now(),'message',$2::text)) || recent_errors) - 5 WHERE id=$1",
      [id, error],
    );
    return {
      ok: false,
      detail:
        id === "resend"
          ? `${error} Send-only Resend keys cannot list domains; use an owner test email instead.`
          : error,
    };
  }
}
export async function telegramApi(c: Config, method: string, body: object = {}) {
  if (!c.integrations.TELEGRAM_BOT_TOKEN) throw new Error("Telegram is not configured");
  const r = await apiJson(
    `https://api.telegram.org/bot${c.integrations.TELEGRAM_BOT_TOKEN}/${method}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
  if (!r.ok) throw new Error("Telegram operation failed");
  return r.result as any;
}
