# Verification results

## Communication upgrade — December 8, 2026

- All seven application SQL scripts deployed to the configured Supabase PostgreSQL database. Verified required schema columns, quotation uniqueness index, private runtime policies and RLS on the new encrypted draft/template tables.
- Before/after digests confirmed existing developer settings and encrypted integration credentials were unchanged by migration. A temporary encrypted probe was read through an independent database connection and then removed; no existing record was deleted or reset.
- Full automated suite: 110 tests passed, including 22 communication/persistence regressions and the existing autonomous, provider, compliance, worker and Telegram tests.
- Lint, application/server type checking and production build passed.
- Fixture browser checks covered profile autosave, refresh/navigation hydration, masked SMTP credentials with visible saved non-secret settings, Mail draft save/reload, automatic evidence/source prefill without opt-in, mobile WhatsApp navigation, Outreach Center and absence of browser runtime errors. Dark-mode surfaces and mobile viewport overflow are explicitly checked.
- Sales Pipeline styling verified in desktop light/dark mode and a 390px mobile viewport: stage counts, distinct column accents, business cards, communication actions, empty states and horizontal scrolling contained within the board. Existing stage and communication actions are retained.
- Browser fixtures and transport tests do not send real prospect messages. Provider-specific receiving, delivery/read events, sender authorization and quota still require the configured provider account and authenticated webhook/API access.

Deployment and capability details: [Communication workspace](COMMUNICATION_WORKSPACE.md).

## Previous verification

Verified on December 5, 2026. No real outbound messages were sent.

## Automated checks

- Lint: passed for client-agent source, dashboard, scripts and tests.
- TypeScript: passed for both application/test sources and production server compilation.
- Automated tests: 48 passed, including real PostgreSQL semantics through PGlite.
- Production Vite/server build: passed.
- Dry run: passed complete discovery-fixture → evidence → message → reply/follow-up workflow
  with outbound disabled and fixture transports.
- npm production dependency audit: zero reported vulnerabilities at verification time.
- NGN/USD PDF fixtures: generated, text extracted and every page rendered with Poppler for
  visual inspection. Naira glyphs and the 150,000–350,000 / 300–800 ranges were verified.
  Headings remain with their content; page numbers and indicative/approval status are included.

The pricing tests cover Nigerian/international/custom selection, manual overrides, unknown
locations, disabled services, boundaries, regional minimum budgets, currencies, recurring
versus project pipeline, proposal terms, explicit quotation approval and legacy-data migration.
A queue test verifies that a deferred Groq task does not stop an independent discovery job.

## Browser verification

- Empty temporary database: login, contact import, selection, Excel download, eligibility
  filtering, settings and desktop/mobile page width passed.
- Real database: generated owner password authenticated through the all-in-one dev proxy;
  the dashboard displayed real persisted Supabase contacts without browser errors.
- Regional UI on a separate temporary database: profile price edits persisted, an owner-reviewed
  Nigerian scope produced the correct NGN range, and the mobile layout passed overflow checks.
  Fixture businesses and edited fixture prices were never inserted into production.
- The live dev launcher started API, React dashboard and worker together. Duplicate API-port
  launches now fail before spawning a competing set of processes.

## Real public-source workflow

- Began from a business/country/city/industry search; no business website URLs were entered.
- Official Google Places discovery using the existing KodarAi key persisted 10 genuine businesses.
- Five discovered business websites were researched and audited.
- Seven public business email contacts were collected; five had MX records. Mailbox existence
  remained unverified and none were treated as having consent merely because they were found.
- CSV, XLSX, TXT and JSON exports were generated from those real contacts.
- Groq GPT-OSS 120B performed two successful real business-analysis/proposal requests in the
  initial workflow check (710 input / 377 output tokens recorded at that point).
- A real nonbinding proposal PDF was generated. Database reconnection preserved all 10 businesses.
- A subsequent official Places address lookup verified an actual discovered UK business's country;
  deterministic selection chose the international USD profile. No project value was invented
  where a relevant service/scope had not yet been established.
- Public Overpass returned upstream errors during live attempts. Its adapter remains configurable;
  sustained availability of a public instance is not guaranteed. No refusal or access restriction
  was bypassed. No SearXNG instance was configured for this live run.

## Supabase and environment

- The private initial, Email Finder and regional SQL were applied to KodarAi's existing Supabase
  project. There are now 27 private tables with RLS enabled.
- A generated `client_agent_runtime` login uses explicit private-schema grants/policies and
  has no superuser, role-creation, database-creation, replication or RLS-bypass privileges.
- Verification confirmed it cannot read `public.profiles` or create objects in `public`.
- Full TLS certificate/hostname verification uses the official bundled Supabase CA.
- `.env` contains generated owner password/hash, independent session/encryption secrets,
  runtime database credentials and copied available KodarAi provider credentials. It is ignored.
- `.env.render` excludes the privileged migration connection, database-role creation password
  and plaintext initial dashboard password. It is ignored and still needs the final Render APP_URL.
- The public app's existing modified source files were left untouched.

## External configuration still required

The verified runtime remains in research mode with real outbound disabled. Complete the developer
identity, postal address, monitored Reply-To, Resend inbound webhook/domain setup and existing
recipient opt-in evidence before activation. Autonomous mode then sends eligible messages,
handles routine replies, cancels or schedules follow-ups and prepares nonbinding proposals
without routine draft approval. Binding quotations/payment terms still require explicit owner
approval as requested. No real email/WhatsApp delivery was exercised without those prerequisites.

Render web/worker configuration and a private environment export are provided; no Render
service was created or published during this task. Always-on hosting, provider DNS setup,
jurisdiction review and gateway-specific inbound configuration remain external responsibilities.
