# Deployment and operation

For Mail, WhatsApp, Outreach Center, Evidence Discovery, encrypted drafts and the persistence
audit, follow [Communication workspace](COMMUNICATION_WORKSPACE.md). This release requires
the additive communication migration before startup; the existing single Render service is retained.

## Independent email identities

Settings → Integrations now keeps separate `RESEND_FROM`/`RESEND_REPLY_TO`,
`GMAIL_FROM`/`GMAIL_REPLY_TO`, `BREVO_FROM`/`BREVO_REPLY_TO` and
`SMTP_FROM`/`SMTP_REPLY_TO`. Save and test each provider separately, then select
“Use for email”. Connection and owner-test buttons never change the active provider.
Credentials remain encrypted with the existing ENCRYPTION_KEY. Do not rotate that key.

No new SQL is needed for sender identities: existing encrypted integration records and
cursors are reused. On first configuration load, the currently selected provider is
recorded as the owner of legacy EMAIL_FROM/EMAIL_REPLY_TO environment fallbacks.
Those values do not leak into another provider after switching. Legacy EMAIL_FROM and
EMAIL_REPLY_TO inside an encrypted provider record still belong to that record. Explicit
provider fields take precedence; blank inputs preserve values and Clear removes fallback.

Confirm each provider's `*_SENDER_VERIFIED` after checking its authorized sender.
Gmail checks the connected account or an accepted Send As alias (reconnect OAuth for
gmail.settings.basic when using aliases). Resend checks verified sending domains;
send-only API keys cannot inspect domains and must be tested using owner test mail.
Resend still authorizes From at submission. Brevo checks active sender registration.
SMTP login cannot prove an arbitrary From is authorized; verify it with the mail host
and send an owner test. Existing legacy sender/mailbox confirmations remain valid only
for the legacy provider, preserving the current Resend setup.

Choose `*_REPLY_MONITOR` independently: `manual` explicitly confirms owner monitoring;
`gmail` requires the exact Reply-To to match the connected mailbox's successful polling;
`resend` requires an authenticated received event for that Reply-To; `gateway` requires
authenticated matching recipient evidence. Manual monitoring does not imply automatic
reply processing. Gmail polling and Resend webhooks remain connected when another
provider is selected for outbound messages.

SMTP/Brevo gateways POST normalized inbound email to `/api/webhooks/email/smtp` or
`/api/webhooks/email/brevo` using that provider's `*_INBOUND_WEBHOOK_SECRET`,
`x-agent-timestamp` (Unix seconds) and `x-agent-signature` (sha256 HMAC of
`timestamp.rawBody`, same contract as the existing gateway). Include `to`, `from`,
`provider`, `id`, `channel: "email"`, `text`, and optional subject/thread headers.
Native Brevo payloads need an adapter. Existing `/api/webhooks/smtp` remains supported;
legacy shared gateway environment credentials stay with their original provider
(SMTP when legacy outbound is Resend). Sending domains alone do not enable inbound mail.

The sales pipeline opens each business's Email, WhatsApp manual and Communication
progress tabs. Prefills use actual research; an external compose window is not delivery
confirmation. Progress lists live gates, contact eligibility, extraction, AI state,
jobs, errors and provider submissions. Consent, suppression, quota, live-mode and
ambiguous-submission safeguards continue to apply.

Provider references: [Resend domains](https://resend.com/docs/api-reference/domains/list-domains),
[Gmail aliases](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs/list),
[Brevo senders](https://developers.brevo.com/docs/getting-started-with-senders-and-domains).

## PostgreSQL

Use a dedicated PostgreSQL database when possible. Run `npm run migrate` from this directory,
or `node dist/server/migrate.js` in the production image. Migrations are idempotent and run
under an advisory transaction lock. They only create/update the `client_agent` schema.
Do not use a public Supabase browser key as a database password. Keep the schema outside
Supabase Data API exposed schemas. Use a direct/session-pool connection, not transaction
pooling that discards required connection settings.

For a dedicated runtime role, after migrations run as the schema owner, grant only what is
needed and create corresponding RLS policies for the server role. The shipped single-owner
interactive setup can use the schema owner connection. The configured KodarAi checkout instead
uses its generated restricted runtime role and the migration-only owner connection separately.
Never grant anonymous or customer roles access.

## Single-container Docker / Render (current deployment)

The production image contains pinned SearXNG **2026.12.4-e734a72f5** (immutable digest in
Dockerfile), Node/Fastify, the compiled React dashboard and an integrated one-lane worker.
`tini` reaps orphan processes; `docker/start.mjs` supervises and restarts search and agent
independently with exponential backoff. SIGTERM drains the worker and stops child process
groups within the hosting shutdown window. Interrupted jobs recover from PostgreSQL leases;
ambiguous provider submissions remain `uncertain` and are never blindly resent.

There is **one Render web service** in `render.yaml`. No production PostgreSQL, Redis,
separate worker, search service, Docker socket or Docker-in-Docker is started. Existing
Supabase runtime credentials remain unchanged. Run migrations first using the migration-only
connection (`npm run migrate` locally); the runtime role cannot apply schema changes.

| Render setting | Value |
|---|---|
| Service | Web Service |
| Repository branch | `feat/visitor-telegram` |
| Runtime | Docker |
| Root directory | `client-agent` |
| Dockerfile path / build context | `./Dockerfile` / `.` (relative to root directory) |
| Docker command override | Leave empty; the image starts its supervisor |
| Health check | `/health` |
| Instance | Free for evaluation; choose an always-running instance for uninterrupted work |
| Disk / extra services | None; records and queues live in Supabase |
| Port | Render supplies `PORT`; only Fastify binds `0.0.0.0:$PORT` |

Required private environment: `DATABASE_URL` (restricted runtime URL), `APP_URL` (the exact
deployed HTTPS URL), `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`, `ENCRYPTION_KEY`. Preserve the
existing encryption key. Never deploy `MIGRATION_DATABASE_URL`, database-owner passwords or
`DASHBOARD_INITIAL_PASSWORD`. Provider credentials can be configured after login in
**Settings → Integrations**; existing env keys remain fallback values.

Set `BUNDLED_SEARXNG=true`, `INTEGRATED_WORKER=true`, `SEARXNG_CONCURRENCY=1`,
`SEARXNG_SEARCH_TIMEOUT=8`, `OUTBOUND_ENABLED=false`, `DRY_RUN=true` initially. Bundled startup
sets `SEARXNG_URL=http://127.0.0.1:8080`; never publish port 8080 or proxy search paths through
Fastify. A random SearXNG secret is generated privately at startup; optionally supply a
separate `SEARXNG_SECRET_KEY`. The existing local SearXNG secret is excluded from Git and
Docker context. Set `BUNDLED_SEARXNG=false` to omit the search process; use an optional permitted
external HTTPS URL in Integrations. No Docker memory limit or Node heap cap is imposed.

For a local full-image check against the configured Supabase server:

```powershell
node --import tsx scripts/export-docker-env.ts
docker build -t kodarai-client-agent .
docker run --rm --env-file .env.docker -e APP_URL=https://YOUR-HOST -p 127.0.0.1:4310:4310 kodarai-client-agent
```

`.env.docker` is ignored, contains unquoted Docker-compatible env values and excludes migration
credentials. Do not pass the quoted local `.env` directly to `docker --env-file`. The local
Compose file is optional development infrastructure; its database is not used on Render.

### Search engines, limits and contact extraction

Default search uses the Mwmbl official anonymous API: currently 1,000 searches/month, 1/second,
with limited regional coverage. Local defaults are 25 searches/day and 6/minute, with a
12-hour encrypted result cache. Limits cover test searches and directory fallbacks too.
No Google/DuckDuckGo/Brave search-result-page scraping engines are silently enabled.
Mwmbl API [terms](https://developer.mwmbl.org/terms/) permit commercial applications within
quota. Poor/no results are reported honestly and are never turned into invented contacts.

Optional `SEARXNG_PLACES_ENABLED=true` adds the **official Google Places API** through a
private, loopback-only authenticated backend bridge. It reuses the enabled Google Places
integration and existing API budgets. It may consume billable Google quota; default is
**false**, and no paid plan is enabled. Both adapters are AGPL-licensed source files shipped
with this image. Upstream API keys never enter search-result responses.

Discovery rotates country/city/industry/keyword targets. Relevant company results queue
public contact extraction before deeper analysis. Directories are checked for labelled
official websites or structured business entries rather than being labelled as businesses.
Contact jobs crawl a bounded set of homepage/contact/about/company pages using the existing
robots-aware, SSRF-protected fetcher. Footer/body, mailto/tel, JSON-LD, WhatsApp/social links
and contact forms are normalized and stored with exact page provenance. Emails queue DNS/MX
checks, with mailbox existence and consent explicitly unverified. No Groq dependency exists
in discovery/contact extraction. Search failure advances the cursor and other configured
sources remain scheduled, including bounded Overpass areas.

`SEARXNG_RESULTS_PER_QUERY` (default 10, maximum 20), `CONTACT_MAX_PAGES` (default 6, maximum 8),
search timeouts, concurrency, daily discovery/page/API budgets and caching bound resource
use. Playwright fallback is opt-in (`CONTACT_JS_RENDERING=true`) and requires an existing
sandbox-capable Chromium binary via `PLAYWRIGHT_EXECUTABLE_PATH`. The small default image does
not ship Chromium. JS-only or blocked sites report the limitation; no CAPTCHA or access
restriction is bypassed. Rendering remains single-job and all browser requests are routed
through public-only, robots-checked fetching; third-party resources and submissions are blocked.

### Render Free and health pings

[Render documents](https://render.com/docs/free) suspension after 15 minutes without inbound
traffic, cold starts, ephemeral filesystems and 750 shared free instance hours/month. Its
Free instance has 512 MB RAM / 0.1 CPU; check current plan specifications in your dashboard.
The scheduler and worker stop while the container is suspended. Supabase keeps data and jobs;
recovery occurs when the process wakes. HTTP SMTP ports 25/465/587 are blocked on Render Free;
prefer the existing Resend HTTPS integration. No uninterrupted free-tier operation is promised.

At the owner's request, `SELF_HEALTHCHECK_ENABLED=true` enables a public APP_URL health GET
every 300 seconds (configurable with `SELF_HEALTHCHECK_INTERVAL_SECONDS`). It records failures
without logging secrets. This timer cannot run when suspended and cannot wake its own process.
The Render blueprint enables it; local development defaults off.

The repository workflow `.github/workflows/client-agent-health.yml` also schedules a GET every
five minutes. In GitHub **Settings → Secrets and variables → Actions → Variables**, configure:

- `CLIENT_AGENT_HEALTHCHECK_URL=https://YOUR-SERVICE.onrender.com/health`
- `CLIENT_AGENT_HEALTHCHECK_ENABLED=true`

No runner is allocated until both are configured. GitHub schedules run from the default
branch only and can be delayed or dropped under load. The feature-branch commit must reach
the default branch before scheduled runs occur. Pings are best-effort monitoring, not an
uptime guarantee. At five-minute intervals there can be approximately 8,640 runs per 30 days.
Private repository runners consume your account's included/billable compute; review
[GitHub billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
and set a spending budget before enabling. No GitHub budget or paid plan is changed by code.

### Optional standalone worker / local database

```powershell
npm run setup
docker compose up --build -d
docker compose logs -f web
```

The web container already includes private SearXNG. For local Node development, preserve your
existing standalone SearXNG instance at `127.0.0.1:8080`, set `ALLOW_LOCAL_SEARXNG=true` and
`SEARXNG_URL=http://127.0.0.1:8080`, and run `npm run dev`. A permitted external HTTPS instance
is also supported. The optional Compose search profile requires its own private secret:

```powershell
docker compose --profile search up --build -d
```

Only the web app and local development database ports bind to loopback. Put a TLS reverse
proxy (Caddy/Nginx) in front of the web port; set `APP_URL` to its exact HTTPS origin and
`NODE_ENV=production`. The dashboard requires its owner session; provider webhooks expose
only signature-verified ingress routes. Back up secrets separately from source code.

Compose starts migration once, then the web container with its integrated worker.
For advanced standalone workers set `INTEGRATED_WORKER=false` on the web service and run
`npm run worker`, or enable Compose's `standalone-worker` profile. Share the same database,
encryption/session keys and integration settings. This is optional and can incur hosting cost.
The dashboard tab can be closed. Deploy to a continuously running server to operate with
your personal computer switched off. Sleeping/free web hosting does not guarantee a 24/7 worker.

`GET /health` tests database connectivity without exposing configuration. The dashboard
shows worker heartbeat health. `node dist/server/worker-check.js` exits nonzero without a
recent worker heartbeat. Configure external uptime alerts separately if required.

## Sending domains and real replies

Configure integrations through the dashboard. Database values override environment fallbacks
field-by-field; an empty edit preserves a value, **Clear** suppresses fallback, and Disable
prevents using the integration's env credentials. Secrets are AES-256-GCM encrypted with the
existing ENCRYPTION_KEY and are never returned by APIs. Changes apply to the next request or
job without redeploying. Preserve this key across restarts and back it up separately.

Use the operating controls for Start/Pause/Resume/Research/Dry run/Live/Emergency stop.
Research and dry run allow all research/storage/export/preparation steps; live sends require
the exact owner confirmation, complete sender configuration, consent and channel policies.
Emergency stop revokes activation; Resume cannot release it. Provider-accepted sends cannot
be recalled. Operator-requested owner verification/test messages and Telegram pairing send
only after explicit button confirmation, independently of prospect dry-run mode.

Use a dedicated authenticated subdomain if appropriate. Add your provider's exact SPF and
DKIM records; publish a DMARC policy after verifying alignment and monitoring reports.
Avoid multiple competing SPF TXT records. Verify sender ownership in the provider console.
Set EMAIL_FROM to a verified sender and EMAIL_REPLY_TO to a real monitored mailbox. A checkbox
in the dashboard is an operator assertion, not a DNS authentication service or inbox-placement
guarantee. No Primary-inbox guarantee, tracking pixels or spam-filter bypass is implemented.

### Resend

Configure `/api/webhooks/resend` for `email.received`, `email.delivered`, `email.bounced`,
`email.complained` and delivery failures. Store its signing key as RESEND_WEBHOOK_SECRET.
Raw-body Svix signatures are verified with the official SDK. Duplicate event IDs are ignored.
Receiving webhooks provide metadata; the worker retrieves the body through Resend's receiving
API. Configure the domain's receiving/MX route carefully; do not replace your existing main
mailbox MX accidentally. Check domain and receiving permissions on the API key.

### Gmail

Create a Google OAuth application and authorize your own monitored mailbox for sending and
reading messages. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN. OAuth access
tokens are refreshed server-side. Gmail polls the latest 50 inbox messages from seven days
every minute and deduplicates provider IDs. This is suitable for the intended small volume;
large backlogs require a Gmail history/watch ingestion adapter. A read-only Gmail connection
in ChatGPT is not a substitute for these application credentials.

### SMTP and Brevo normalized inbound bridge

SMTP sends with TLS. Brevo sends with its transactional API. For their inbound messages and
provider events, connect an **operator-managed gateway** that verifies the upstream provider
signature/authentication and normalizes a message to:

```json
{"provider":"smtp","id":"unique-upstream-message-id","channel":"email","from":"contact@company.example","text":"Reply text","subject":"Subject","messageId":"<rfc-message-id>","inReplyTo":"<previous-message-id>"}
```

POST raw JSON to `/api/webhooks/smtp` with:

- `X-Agent-Timestamp`: current Unix seconds.
- `X-Agent-Signature`: `sha256=` plus hex HMAC-SHA256 of `timestamp + "." + rawBody`,
  using INBOUND_WEBHOOK_SECRET.

The ingress rejects timestamps outside five minutes and deduplicates provider message IDs.
This is a real normalized ingress contract, not native IMAP polling or a promise that every
SMTP service provides inbound webhooks. Resend or Gmail is the simplest complete email reply
setup. Native Brevo delivery/complaint mapping is not included; use the signed provider-event
bridge documented below. Configure monitoring before choosing SMTP/Brevo for autonomous use.

For normalized SMTP/Brevo/Gmail delivery events, use the same timestamp/HMAC headers at
`/api/webhooks/provider` with `provider`, unique `id`, `providerId` (the sending API receipt)
and `kind` (`email.delivered`, `email.bounced`, `email.complained` or `email.failed`). The gateway
must first authenticate the actual upstream event. Bounce/complaint events suppress the
matched business; failures and rate thresholds pause channels. Do not expose a gateway that
signs arbitrary unauthenticated input.

## WhatsApp and Telegram

Configure Meta's callback `/api/webhooks/whatsapp`, subscribe to messages, provide the verify
token and Meta app secret, and match WHATSAPP_PHONE_NUMBER_ID. Incoming signatures are checked
against the raw body. Configure a supported META_GRAPH_VERSION for your app. An explicit
WhatsApp opt-in is necessary even for publicly listed business numbers. Within 24 hours of
the last inbound contact message, free-form text/media is available; otherwise the owner must
choose an approved template through the reply API. Media references are provider IDs; no
untrusted attachments are fetched or executed. Template and media fields are available through
`POST /api/leads/:id/reply`; the simple inbox composer currently sends plain text.

For Telegram use Settings → Integrations → Telegram's guided pairing: save token, open the
nonce-bound deep link in a private chat, Detect, explicitly confirm the displayed owner,
then register the webhook and receive a test notification. The deployed APP_URL must use HTTPS.
No terminal/API URL construction is necessary. Existing env IDs/secrets remain supported.
Both sender and chat must match. Commands: `/start`, `/help`, `/status`, `/leads`, `/interested`, `/report`, `/pause`, `/resume`,
`/costs`. Resume retains all existing outbound activation and eligibility gates. It cannot
raise quotas or activate new sending permission. Notifications contain short business status,
not message bodies or credentials.

## Backups, recovery and deletion

Back up the PostgreSQL database plus the ENCRYPTION_KEY and SESSION_SECRET in separate secure
storage. A PostgreSQL server backup and tested restore are preferable for complete recovery.
For a dedicated Compose database:

```powershell
docker compose exec -T db pg_dump -U client_agent -d client_agent -Fc -f /tmp/client-agent.dump
docker compose cp db:/tmp/client-agent.dump ./backups/client-agent.dump
```

Create the ignored `backups` directory first. Transfer the file to encrypted offsite storage.
To restore a dedicated database while web/worker are stopped:

```powershell
docker compose stop web worker
docker compose cp ./backups/client-agent.dump db:/tmp/client-agent.dump
docker compose exec -T db pg_restore -U client_agent -d client_agent --clean --if-exists /tmp/client-agent.dump
docker compose up -d web worker
```

Test restoration on a separate database before relying on the backup. Restore the same
encryption key. Owner sessions can be revoked with `DELETE FROM client_agent.sessions`.
Changing SESSION_SECRET also invalidates existing unsubscribe links, so preserve it or support
a deliberate transition before rotation. Rotate provider API keys in the provider console and
update both services. Never paste secrets into activity notes or commit database dumps.

After a worker crash, leases expire and safe jobs retry. Review `uncertain` message submissions
against provider logs before taking any further action; there is intentionally no blind
resend button. Failed jobs appear in Agent Activity and can be retried by the owner. Pause
channels first when investigating abnormal bounce/complaint rates. Hashed suppression remains
after erasure, so deleting a lead does not make it eligible for another campaign.

Retention deletes expired source records, old inactive research, caches, old events and
activity. Google Places-derived records expire after 29 days in this conservative adapter;
they must be re-researched from independently permitted sources to be kept longer. Contacts
being erased are suppressed by hash. Do not treat OSM attribution or provider-specific data
retention terms as optional when sharing exports.
