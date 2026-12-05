# Implementation checklist

The application is implemented, with external activation and deployment configuration still
required. This checklist distinguishes working code from integrations actually exercised live.

- [x] Inspect existing app, discovery/email/scraper utilities, auth, database and deployment.
- [x] Standalone package; isolated PostgreSQL schema; private owner authentication.
- [x] Native business/contact discovery and Email Finder; multiple source adapters.
- [x] Public email extraction, phone/contact links, provenance and atomic deduplication.
- [x] Syntax/domain/DNS/MX checks, caching, explicit mailbox-unverified labeling.
- [x] Country/city/industry/keyword/service targets and durable scheduled discovery.
- [x] Groq 20B/120B, strict schemas, cache, request/token monitoring, persistent quota deferral.
- [x] Evidence audits, buying signals, deterministic scoring and AI opportunity analysis.
- [x] Profile, portfolio, indicative pricing, pitches and routine conversation responses.
- [x] Provider-specific eligibility, suppression, opt-outs, pauses and bounded follow-ups.
- [x] Resend/Brevo/Gmail/SMTP sending; Resend/Gmail replies and signed generic inbound/events.
- [x] Official WhatsApp text/template/media API and verified incoming/status events.
- [x] Telegram commands and notifications; nonbinding PDF proposals; revenue/pipeline.
- [x] Responsive dashboard with Email Finder copy, selection, imports and four export formats.
- [x] Durable leases/retry/dead-letter recovery, retention, health, Docker and Render configuration.
- [x] Generated ignored .env, generated owner password/hash and separate session/encryption keys.
- [x] Editable regional profiles, country verification, scoped currency-aware replies/proposals,
  prospect overrides, approval boundaries, regional strategies and multi-currency analytics.
- [x] Reused available KodarAi credentials without embedding their values in tracked code.
- [x] Applied isolated SQL to the existing KodarAi Supabase database; restricted runtime role.
- [x] Verified runtime role can access private settings and cannot read public profiles or create in public.
- [x] Browser checks: owner login, import, selection, XLSX download, eligibility filtering, settings and mobile width.
- [x] Automated tests cover SQL, discovery parsing, identity, audits, scoring, schemas, prompt injection,
  consent, suppression, budgets, follow-ups, provider uncertainty, signed ingress, sessions and exports.
- [ ] Operator completes identity, target policies/timezones, sending domain and inbound configuration.
- [ ] Operator enables outbound environment and explicitly activates real communication.
- [ ] Continuous cloud deployment and real opted-in delivery/webhook acceptance on configured accounts.

## Boundaries and remaining configuration

- No purchase of paid lead subscriptions, OpenAI subscription, local GPU or Ollama is needed.
  Groq is the implemented AI provider. No automatic billing upgrades are implemented.
- Native Cheerio parsing is the low-cost equivalent of BeautifulSoup. Scrapy/BeautifulSoup
  crawlers can supply normalized JSON to the existing source/import contract. They are not
  mandatory installed Python runtimes. Playwright verifies the dashboard; arbitrary business
  browser automation and full browser-based Lighthouse screenshots are not included. JavaScript-only
  website features are not declared missing based on static HTML. Optional PageSpeed supplies
  real mobile/accessibility lab evidence when its key is configured.
- Search-engine results and directory entries can be ambiguous; research retains evidence and
  marks inference. Official website links supplied by Places/OSM are used without guessing domains.
- Public Overpass and third-party search instances can be unavailable or restrict usage. Their
  failures appear in history/activity. Configure sources permitted for your use; no public
  instance is promised to support sustained commercial automation or bypass restrictions.
- Gmail polling is intentionally bounded to 50 recent inbox messages; heavy-volume ingestion
  needs a history/watch adapter. SMTP/Brevo need the documented authenticated normalization bridge
  for replies/delivery/complaints. The app does not pretend an SMTP server provides an inbox API.
- The simple dashboard reply composer is text-only; approved WhatsApp template/media fields
  are supported by its authenticated backend reply endpoint. Incoming media requires human review.
- Meeting links come from the profile; actual bookings and received payments are explicitly
  recorded by the owner. There is no invented calendar availability, payment confirmation,
  contract signature or autonomous binding quote.
- Jurisdiction rules are explicit operator configuration and consent evidence. This is a
  conservative enforcement mechanism, not a legal eligibility oracle. DNS/MX checks are never
  represented as mailbox verification or permission. Unknown eligibility stays research-only.
- Business timezones come from source input, per-lead owner data or configured country/city
  timezone mappings. Missing timezone blocks sending rather than assuming a timezone for a
  multi-zone country. No routine draft approval is needed in autonomous mode once these inputs
  are configured.
- Dashboard lists show 100 businesses at a time; contact searches/exports cap at 10,000 rows,
  imports at 1,000 rows. Deletion preserves keyed suppression to prevent later accidental contact.
- An in-flight provider submission cannot be recalled by global pause. Unknown provider outcomes
  need owner reconciliation; retrying the worker must not duplicate an email.
- Source retention can delete Google-derived records after 29 days. Obtain independently
  permitted business evidence if a longer record is needed. OSM exports include attribution.
- The private dashboard shell/login can be served publicly, but all business data and actions
  require server authentication. No fixtures or fabricated performance values are seeded into
  the real Supabase database.

Live verification results are recorded separately in `VERIFICATION.md` after the final run.
