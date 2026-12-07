# KodarAi private client agent

A standalone, authenticated business-development workspace with a durable worker, public
business contact discovery, website evidence, Groq intelligence and consent-gated communication.
It lives entirely inside `client-agent/`; the existing KodarAi app and its customer tables are unchanged.

**Initial state:** research mode, paused, outbound disabled, dry run enabled. Autonomous mode
automatically submits eligible messages without individual approval after explicit activation.
No outreach is sent by installing, building, testing or running the setup script.

Mail, WhatsApp and Outreach Center share persisted communication history, editable drafts,
research-based AI assistance, templates, eligibility checks and the existing autonomous worker.
See [Communication workspace deployment and persistence](docs/COMMUNICATION_WORKSPACE.md)
for the migration, provider capabilities and data-hydration audit.

## Start locally

Requires Node 22+, npm and PostgreSQL 17 (Docker is the simplest local option).

For this checkout, `.env` has already been generated using KodarAi's Supabase server and
the private schema has been deployed. Start all development services with:

```powershell
cd C:\Users\Admin\koda-lead-finder\client-agent
npm run dev
```

The command starts the API, React dashboard and worker together, prints the dashboard URL
(normally http://localhost:5174), and stops its child processes on Ctrl+C. The generated
first-login password is `DASHBOARD_INITIAL_PASSWORD` in the ignored `.env`; the app authenticates
with its scrypt hash. Keep this file private. The restricted runtime database role can access
only the private schema; migration credentials are excluded from `.env.render`.

For a fresh independent installation:

```powershell
cd C:\Users\Admin\koda-lead-finder\client-agent
npm ci
npm run setup
docker compose up -d db
npm run migrate
npm run build
npm start
```

Open **http://localhost:4310** and sign in with the password chosen during setup. For UI hot
reload run `npm run dev` (API with integrated worker plus Vite), normally on http://localhost:5174.
The server starts its worker automatically; `npm run worker` is an optional advanced deployment
with `INTEGRATED_WORKER=false` on the server. Use `localhost`, not a different loopback hostname,
so the configured origin and session cookies match.

`npm run setup` creates an ignored `.env`, generates separate session/encryption secrets and
copies available Groq, Resend and other approved provider credentials from KodarAi's parent
`.env` without displaying them. It never imports the parent application's auth/session keys or
outbound activation flags. Local execution also supports read-only fallback to the parent
environment. Nonempty client-agent environment variables take precedence. An independent
Docker/cloud deployment can use encrypted database integration settings configured after login.
Saved values override environment fallbacks; disabled integrations cannot use fallback credentials.

No `DATABASE_URL` was present in the inspected parent environment. The authorized checkout
configuration reused KodarAi's existing database connection and generated a restricted role.
Interactive setup on a fresh installation instead creates a local PostgreSQL connection. To use another server, replace
`DATABASE_URL` with a direct or session-pool connection using an appropriately restricted role;
the private `client_agent` schema must remain outside exposed Data API schemas.

## What is implemented

- Owner authentication, database sessions, secure cookies in production, origin and CSRF checks.
- Google Places and Brave adapters; configurable JSON, RSS/Atom, structured business directory
  and KodarAi export sources; permitted SearXNG and bounded OSM Overpass discovery.
- Rotating country/industry/city/keyword/service targets, normalized identity deduplication,
  provenance, source attribution, contact history and database persistence.
- Native Email Finder: public role/organization email extraction, contact-page crawling,
  DNS/MX checks and caching, search and filters, bulk selection, clipboard actions, import,
  duplicate prevention, scheduled runs and discovery history.
- One supervised production container with private pinned SearXNG, Fastify/React and integrated
  durable worker. Search-to-contact extraction requires no Groq; all public contact channels,
  source pages and scraping progress appear in Businesses/Leads and Contacts.
- Settings → Integrations with encrypted, live credential updates, connection/search tests,
  webhook URLs, setup guides, guided Telegram owner pairing and optional Gmail OAuth setup.
- Free manual WhatsApp message preparation, public phone normalization, wa.me links, outcome
  tracking and suppression; official Cloud API remains independently configurable.
- Research versus communication-eligible CSV, XLSX, TXT and JSON exports. Structured exports
  include source, date, validation, opportunity evidence, eligibility and attribution. XLSX is
  a real SpreadsheetML workbook with string cells, a frozen header and filters.
- Website HTML audits, limited internal-link checks, optional PageSpeed mobile/accessibility
  results, dated public buying signals and explainable configurable scoring.
- Groq Cloud GPT-OSS 20B for routine classification; GPT-OSS 120B for opportunity analysis,
  pitch opportunity selection and proposal planning; strict JSON plus Zod validation,
  encrypted response caching, usage records, conservative quota reservations and durable 429 retries.
- Editable developer profile, approved portfolio/pricing, context-specific outreach, routine
  conversation responses, human takeover and nonbinding proposal PDF generation.
- Resend, Brevo, Gmail OAuth and TLS SMTP sending adapters; email reply threading; verified
  Resend webhooks, Gmail polling and an authenticated normalized inbound bridge for SMTP/Brevo.
- Official WhatsApp Cloud API text/template/media sending, verified webhooks, status events,
  opt-in and service-window checks. Public phone numbers never grant messaging permission.
- Global/channel pause, permanent suppression, immediate opt-out processing, daily limits,
  business-hour checks and bounded day 4/day 10 follow-ups cancelled after replies.
- Durable PostgreSQL job leases, retries, dead letters, interrupted-send reconciliation,
  scheduler, worker health, retention and Telegram notifications/authorized commands.
- Responsive overview, leads, opportunities, inbox, pipeline, activity and settings; actual
  revenue recording kept separate from estimated USD pipeline values.

## Configure and activate

1. Complete your professional identity, biography, skills, services, portfolio and postal address.
2. Choose target countries/industries, keywords and a permitted discovery source. Paid lead
   subscriptions are optional. Docker bundles SearXNG; its default Mwmbl API has limited regional
   coverage. Optional existing Places API access is budgeted. Imports remain available.
3. Review country policies in Settings. Example shape (only use a basis you have reviewed):

   ```json
   { "United States": { "enabled": true, "basis": "explicit_opt_in", "reviewNote": "Describe your actual reviewed process and evidence here." } }
   ```

4. Configure a sending domain, a real monitored Reply-To mailbox and inbound processing.
   Confirm domain authentication and mailbox monitoring in Settings.
5. Record genuine channel eligibility evidence for each contact, including evidence URL.
   Set the recipient's IANA timezone. Domain/MX validity does not establish mailbox existence
   or recipient consent. The agent never sends verification probes.
6. Use the dashboard operating controls to start research or dry run. When ready, type
   `ENABLE LIVE OUTBOUND` to activate eligible autonomous communication. Settings persist in
   PostgreSQL and take effect without redeployment. Limits and eligibility are rechecked
   immediately before every provider submission. Emergency stop revokes activation.

The agent will not send through Resend to unsolicited cold contacts. Its current policy
prohibits that use. Brevo/Gmail adapters are also deliberately opt-in-only in this installation.
A separately reviewed SMTP provider can support a documented business-contact basis only
when both the provider's terms and the configured country policy permit it. There is no
automatic provider fallback to evade restrictions. Unsupported contacts remain searchable
research records with their genuine public contact links.

## Groq configuration

```dotenv
AI_PROVIDER=groq
GROQ_API_KEY=
GROQ_BASE_URL=https://api.groq.com/openai/v1
GROQ_FAST_MODEL=openai/gpt-oss-20b
GROQ_REASONING_MODEL=openai/gpt-oss-120b
```

Both model IDs were verified against the live Groq model-list API using the existing KodarAi
key during implementation on December 5, 2026. `npm run verify:groq` repeats this read-only check.
Environment model overrides take precedence; clear them to use dashboard model choices.
No OpenAI subscription, Ollama, local model, GPU or automatic billing upgrade is used.

Set conservative limits below your account's actual Groq organization quotas, accounting for
KodarAi's concurrent use of the same key. Quotas are shared with other applications using the
same organization. Retry-After and provider rate headers are recorded; deferrals remain in
PostgreSQL across restarts rather than being silently discarded.

## Sources, architecture, deployment and verification

- [Architecture and repository reuse](docs/ARCHITECTURE.md)
- [Deployment, DNS, webhooks, backup and recovery](docs/OPERATIONS.md)
- [Exact Render deployment settings](OPERATIONS.md)
- [Combined image and real-source verification](docs/PRODUCTION_VERIFICATION.md)
- [Provider policies, free tiers and cost estimates](docs/PROVIDERS.md)
- [Implementation checklist and limitations](docs/IMPLEMENTATION.md)
- [Regional pricing, scope, proposals and multi-currency analytics](docs/REGIONAL_PRICING.md)
- [.env.example](.env.example) — complete implemented provider configuration

```powershell
npm run check
npm run dry-run
npm audit --omit=dev
```

The test suite uses labeled fixtures and an ephemeral PostgreSQL engine (PGlite). It exercises
real SQL, authentication, queues, encryption, exports and the send workflow using fixture
transports. It makes no real deliveries. Production provider delivery, DNS/domain setup,
deployment networking and jurisdiction review still require your external configuration.

## Folder structure

```text
client-agent/
  src/              API, auth, discovery, audits, Groq, eligibility, providers and workers
  ui/               React private dashboard
  migrations/       Isolated PostgreSQL schema and Email Finder extension
  supabase/migrations/  Additive regional-pricing migration
  tests/            Labeled fixtures and workflow/security tests
  scripts/          Setup, Groq verification, dry run and local UI checks
  config/           Optional private SearXNG configuration
  docs/             Architecture, operations, policies and implementation status
  Dockerfile
  compose.yaml
  render.yaml
  .env.example
```
