# Deployment and operation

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

## Docker / VPS

```powershell
npm run setup
docker compose up --build -d
docker compose logs -f worker
```

To enable optional private SearXNG, configure only engines permitted for your use, set
`SEARXNG_URL=http://searxng:8080` in `.env`, enable SearXNG in dashboard sources and run:

```powershell
docker compose --profile search up --build -d
```

Only the web app and local development database ports bind to loopback. Put a TLS reverse
proxy (Caddy/Nginx) in front of the web port; set `APP_URL` to its exact HTTPS origin and
`NODE_ENV=production`. The dashboard requires its owner session; provider webhooks expose
only signature-verified ingress routes. Back up secrets separately from source code.

Compose starts migration once, then web and worker independently with restart policies.
The dashboard tab can be closed. Deploy to a continuously running server to operate with
your personal computer switched off. Sleeping/free web hosting does not guarantee a 24/7 worker.

## Render / Railway

Use `client-agent` as the service root. The supplied Render blueprint describes separate web
and worker Docker services; manually supply a persistent PostgreSQL URL and identical private
environment to both. Run the migration image/one-off command **before** starting the services.
In Render, use the one-off job/shell or a pre-deploy migration command supported by your plan.
On Railway create PostgreSQL, web and worker services from the same Dockerfile; set the worker
command to `node dist/server/worker.js`. Set APP_URL to the final HTTPS web origin on both.
Provider credentials copied from local KodarAi are not magically available in cloud hosting.

`GET /health` tests database connectivity without exposing configuration. The dashboard
shows worker heartbeat health. `node dist/server/worker-check.js` exits nonzero without a
recent worker heartbeat. Configure external uptime alerts separately if required.

## Sending domains and real replies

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

For Telegram, configure bot token, operator chat ID, comma-separated authorized user IDs and
webhook secret. Register `/api/webhooks/telegram` with Telegram's `secret_token`. Both sender
and chat must match. Commands: `/status`, `/leads`, `/interested`, `/report`, `/pause`, `/resume`,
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
