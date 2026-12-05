# Architecture and repository inspection

## Existing repository

The inspected KodarAi application uses React 19, TanStack Start/Router, Vite, TypeScript,
Tailwind/shadcn components and Supabase PostgreSQL/Auth. It has public marketing routes,
authenticated customer routes, account credits, billing, phone/SMS services and a separate
`Kodarai-builder` workspace. The Render web process serves the public app; several GitHub
Actions trigger existing reminders/campaign tasks. Those routes and their data are not changed.

Relevant existing modules:

| Existing file | Reuse / decision |
| --- | --- |
| `src/lib/search.functions.ts` | Reuse official Places text-search mapping. Do not import customer billing/auth gates or synthetic demo fallback. Missing agent keys disable the adapter. |
| `src/lib/business-email.functions.ts` | Adapt the pure public-email extraction algorithm; extend to multiple addresses, role/organization filtering, provenance and DNS checks. |
| `src/lib/scraper.functions.ts` | Reuse public-page research approach, strengthen DNS pinning, reserved-address blocking, redirect checks and robots enforcement. |
| `src/lib/lead-scoring.ts` | Extend explainable deterministic qualification with configurable weights, evidence confidence, buying signals and channel availability. |
| `src/lib/email.server.ts` | Preserve plain text, sender identification and unsubscribe conventions; separate agent contacts from existing customer campaigns. |
| `src/lib/whatsapp.server.ts` | Reuse official Cloud API approach with separate opt-in and service-window enforcement. |
| `src/lib/telegram.server.ts` | Reuse Bot API notification approach, with explicit authorized user IDs and webhook secret. |
| `src/styles.css` | Reuse restrained green palette, compact typography and spacing in independent dashboard CSS. |

These existing functions contain framework, Supabase admin, subscription and account-specific
dependencies. Importing the handlers directly would make a standalone service depend on the
public SaaS deployment and its credentials. The agent therefore adapts small pure algorithms
and API mappings, supports KodarAi JSON imports, and shares only allowlisted provider secrets.
No customer credit usage or customer discovery records are silently imported.

## Services and workflow

```text
Authenticated React dashboard -> Fastify API -> private PostgreSQL schema
                                             -> persistent jobs
Worker supervisor -> discover -> research / email finder -> qualify -> compose
                                                               -> eligibility -> provider
Provider webhook -> signature verification -> durable event -> inbox -> conversation
                                                    -> cancel follow-ups / suppression
Scheduler -> discovery / follow-ups / inbox polling / reports / retention
```

Workers have deterministic functions for discovery, research, audit, intent, qualification,
outreach, compliance, follow-up, conversations, proposals, analytics and supervision. They
are code modules and durable job types rather than unrestricted LLM tool agents. AI never
gets a shell, provider keys, arbitrary tool access or permission to modify operating policy.

## Durable queue choice

Use PostgreSQL `FOR UPDATE SKIP LOCKED` and leased rows as the durable queue. This is the
equivalent durable queue permitted by the brief, avoiding mandatory Redis/BullMQ hosting for
a private low-volume agent. Each worker handles one task at a time; additional workers can
claim separate tasks. Atomic budgets, send gates and discovery cursors are database-backed.
Lease heartbeats run every 20 seconds with a 120-second lease. Queue retries use exponential
backoff and five attempts; provider capacity deferrals do not consume the failure allowance.

Submissions are committed as `sending` **before** the provider network request. If the worker
dies during a submission, the recovered job marks the message uncertain. Non-idempotent
Gmail/SMTP/WhatsApp submissions are never automatically repeated after an ambiguous outcome.
Resend additionally receives a stable idempotency key. Provider acceptance is distinguished
from verified delivery. The operator reconciles uncertain submissions in the provider console.

## Data and security

The non-exposed `client_agent` schema contains businesses, normalized identifiers, contacts,
consent history, suppression hashes, audits, buying signals, messages, follow-ups, proposals,
meetings, clients, revenue, usage, budgets, events, activity, sessions, caches and job leases.
Related entities use foreign keys and cascading deletion. Indexes support score ranking,
contact lookups, due jobs, follow-ups and recent events. All tables enable RLS; the private
service uses the schema owner or a deliberately granted server role. Browser database roles
receive no policies or grants.

Messages, webhook payloads and AI caches use AES-256-GCM. Environment variables hold provider
credentials; there is no credential editing endpoint that could accidentally store them in
ordinary settings. Opaque sessions are hashed in PostgreSQL. Suppression stores a keyed hash
of a normalized address and survives lead deletion. Keep ENCRYPTION_KEY backed up and stable;
rotating it requires re-encrypting records and preserving suppression lookup compatibility.

URL fetching resolves all addresses, refuses private/reserved networks and nonstandard ports,
pins the validated DNS result to the actual connection, validates every redirect and limits
bytes/time. Robots uncertainty fails closed. A proxy/firewall denying private destination
networks remains recommended deployment defense in depth. No CAPTCHAs or logins are bypassed.

## AI boundary

Extraction, email checks, deduplication, scoring, consent, suppression, rate accounting,
follow-up cancellation and send eligibility are ordinary code. GPT-OSS 20B classifies routine
replies; GPT-OSS 120B analyzes opportunities and plans proposals/pitch focus. Structured
outputs undergo runtime validation; cached values undergo the same validation on reuse.
Uncertain conversation content or commitments require owner takeover. Approved profile
information controls pricing, portfolios, booking links and payment preferences.

The delivery engine re-reads policy and recipient state rather than trusting an AI score or
previously prepared message. A request already accepted by a provider cannot be recalled by
the pause button; pause stops subsequent submissions.
