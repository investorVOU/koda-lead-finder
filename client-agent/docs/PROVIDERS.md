# Provider policies and operating costs

Reviewed December 5, 2026. Account-specific limits and policies can change; verify them before
activation. No subscription purchases, billing changes or automatic paid upgrades exist in code.

| Provider | Configuration / low-cost allowance | Enforced behavior |
| --- | --- | --- |
| Groq Cloud | GPT-OSS 20B/120B verified available. Published free-plan table lists 30 RPM, 1,000 RPD, 8,000 TPM and 200,000 TPD for each model; the account's actual Limits page takes precedence. | Defaults reserve below those limits: 20 RPM, 900 RPD, 7,000 TPM, 180,000 TPD. Persistent 429 deferral, Retry-After, encrypted response cache and usage/token accounting. Other KodarAi traffic shares organization limits. |
| Resend | Free sending currently includes 100/day and 3,000/month. Configure verified domain and receiving webhook. | No unsolicited cold outreach. Explicit opt-in plus current contact/country eligibility required. |
| Brevo | Free plan currently includes 300/day and provider branding. | This adapter uses explicit opt-in only. Brevo's published guidance rejects scraped and third-party lists. Some documented B2B relationships differ, but this implementation does not automatically expand permission to them. |
| Gmail API | Uses your existing mailbox. Consumer Gmail may limit sending above 500/day; Workspace limits differ. | Conservative opt-in-only adapter, OAuth, per-recipient messages, threading, monitored inbox polling. Quota is never a permission to send unsolicited campaigns. |
| SMTP | Depends on the operator's chosen authenticated provider. | Opt-in or a specifically reviewed business-contact basis with a documented provider policy URL; country policy must independently permit the basis. No fallback or domain rotation to evade restrictions. |
| SearXNG | Open source; host a private instance or obtain explicit API permission. | JSON API and query caching. Configure only permitted engines; a meta-search instance does not erase upstream restrictions. No mandatory commercial search subscription. |
| OpenStreetMap | Open data under ODbL; optional bounded Overpass queries, cached seven days. | Small configured bounding boxes and specific business tags; no systematic worldwide POI extraction. Preserve attribution. No public Nominatim bulk geocoder is used. |
| Places / Brave | Optional existing keys; API charges depend on fields, requests and account tier. | Per-day call budget, rotating targets, deduplication and source attribution. Google-derived records have conservative 29-day expiry. |
| WhatsApp | Official Meta Cloud API; account/template/country pricing applies. | Explicit WhatsApp opt-in, 24-hour free-form window, approved templates outside it. No unofficial session automation. |
| Telegram | Bot API with operator IDs and secret token. | Short operational notifications and authorized commands only. |

Primary references:

- [Groq models and prices](https://console.groq.com/docs/models), [rate limits](https://console.groq.com/docs/rate-limits), [structured outputs](https://console.groq.com/docs/structured-outputs).
- [Resend acceptable use](https://resend.com/legal/acceptable-use), [pricing](https://resend.com/pricing), [verified webhooks](https://resend.com/docs/webhooks/verify-webhooks-requests).
- [Brevo legitimate contact guidance](https://help.brevo.com/hc/en-us/articles/213405965-Build-a-legitimate-contacts-database-for-optimal-deliverability-and-compliance), [free plan](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan).
- [Gmail sending limits](https://support.google.com/mail/answer/22839), [sender requirements](https://support.google.com/mail/answer/81126).
- [SearXNG search API](https://docs.searxng.org/dev/search_api.html), [OSM copyright/ODbL](https://www.openstreetmap.org/copyright), [Overpass public instances](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances).
- [Places policies](https://developers.google.com/maps/documentation/places/web-service/policies), [WhatsApp business policy](https://business.whatsapp.com/policy).
- [Supabase SSL verification](https://supabase.com/docs/guides/platform/ssl-enforcement). The bundled public CA comes from `https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt`; it is a public trust certificate, not a private key.

## Cost model

Native extraction, normalization, DNS/MX checks, filtering, deduplication and basic HTML audits
make **zero AI calls**. PostgreSQL replaces an additional hosted Redis queue. Contact and search
caches avoid repeatedly fetching the same pages. AI rate saturation does not stop discovery:
only AI jobs are deferred to a future `run_at`; other due discovery/research/validation work
can still be claimed. Provider call failures remain visible and retry or become dead letters.

With a free Groq account staying inside its quotas and permitted free discovery sources,
incremental inference/discovery API spend can be $0. Server hosting, storage, bandwidth,
domains and your existing mailbox may still cost money. A continuously running Render worker
needs a plan that does not sleep; the application cannot provide always-on hosting for free.

If **you independently choose** a paid Groq plan later, currently published per-million-token
rates are $0.17 input / $0.36 output for 20B and $0.33 input / $0.71 output for 120B. As a
configurable illustration, 100 calls/day of 1,500 input + 250 output tokens cost about
$0.0345/day on 20B; 20 calls/day with the same token sizes cost $0.01345/day on 120B, roughly
$1.44 for 30 days combined. These are assumptions, not promised actual spend, and exclude
reasoning tokens, hosting, email, Places and WhatsApp. Free quotas may limit achievable volume.

Dashboard costs come from stored provider usage and operator-configured token prices;
defaults use zero token prices for the intended free tier. Budget reservations are deliberately
conservative and may exceed observed charges. Configure actual rates if your account is paid;
no code automatically changes your plan or raises limits. Settings separately cap AI reserves,
optional paid discovery calls and outbound attempts.
