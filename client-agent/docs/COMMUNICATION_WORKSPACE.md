# Communication workspace and persistence

The Communication sidebar section contains Outreach Center, Mail and WhatsApp. All use the existing private `client_agent` schema, contacts, businesses, messages, worker, authentication and signed webhook routes. There is no second contact database or conversation store and no additional service to deploy.

## Deployment

1. Keep the existing Supabase PostgreSQL connection, `SESSION_SECRET` and **unchanged** `ENCRYPTION_KEY`. Rotating or losing the encryption key prevents decryption of existing credentials, messages and drafts.
2. Run `npm run migrate` using the existing migration connection/role. This loads `supabase/migrations/20261207081536_communication_workspace.sql` and grants the configured private runtime role access through the existing provisioner. The migration adds columns, indexes, encrypted draft/template tables, and changes signal uniqueness to preserve each distinct quotation. It does not delete or reset saved configurations, credentials, leads or history. Re-running is supported.
3. Run `npm run check`, then build the existing Render Docker web service. The Docker image already copies migrations, and the integrated worker handles send, sync, evidence and follow-up jobs. No Redis, extra worker service, mailbox subscription or paid infrastructure is introduced.
4. Verify Settings hydration, configured integration sources, Mail folders and WhatsApp manual access after signing in. Live outbound still requires the existing activation and operation controls. This change does not activate sending automatically.

Render restarts/redeployments do not remove PostgreSQL records. Store configuration in the dashboard, not in an ephemeral container file. Apply migrations before starting a version that requires the new columns. Avoid running old and new application versions against the same live queue during a rolling upgrade.

## Modes and sending

- **Manual Compose:** checks country/provider policy, contact validation, evidence, suppression, sender profile, local contact hours, cross-channel pursuit and duplicates before returning a Gmail, mailto or wa.me link. It works without a sending API credential. The selected email provider's recipient policy still applies. Opening a link reserves the communication and records an unconfirmed external composition. Record sent manually, not sent, replied or opt-out afterward. Owner-reported sending is labeled separately from provider acceptance. External compose links cannot transfer attachments; attach files yourself outside the workspace or send them with a supported dashboard provider.
- **Review & Send:** saves and edits the actual message before submitting it to the existing durable worker queue. It pins the selected provider and requires approval of the exact message. Live activation, pause, timezones, sender verification, consent, suppression, limits and all existing sending checks are applied again at delivery. Changing the agent's discovery mode does not change an individual reviewed message's mode.
- **Autonomous:** existing automatic discovery, research, composition and follow-up processing remain available. A workspace message can also be explicitly queued for autonomous delivery. Saving a draft alone never sends it. The worker evaluates eligibility when the job runs, and ambiguous submissions remain uncertain until manually reconciled.

Every CC/BCC address needs its own contact and eligibility evidence. Initial-outreach duplicate checks include copied recipients. Unknown manual recipients must be linked to an existing business; the composer adds them through the existing contacts table and queues DNS validation. Entering an address never establishes consent.

## Provider capabilities

| Provider | Dashboard sending | Incoming synchronization | Status, threads and limitations |
| --- | --- | --- | --- |
| Gmail API | Text, CC/BCC, supported attachments | Gmail readonly OAuth; paginated initial seven-day inbox scan, then incremental polling with overlap and idempotent message IDs | Gmail thread/reply IDs; no fabricated delivery/read receipts. Workspace read/archive states are local and do not modify Gmail labels. |
| Resend | Text, CC/BCC, supported attachments | Configured Receiving domain/MX plus signed received webhook, or connected monitored Gmail | Signed delivery/bounce/complaint/failure events when configured. Sending-domain verification does not enable receiving. |
| Brevo | Text, CC/BCC, supported attachments | Existing signed normalized gateway contract | Native raw Brevo incoming payloads are unsupported. Gateway events are displayed only when actually received. |
| SMTP | Text, CC/BCC, supported attachments | Existing signed normalized gateway, or monitored Gmail | SMTP has no native inbox/read API. Render Free may block standard SMTP ports; choose an existing HTTP provider when needed. |
| WhatsApp manual | wa.me prefill and owner-reported outcomes | Unsynchronized | No Meta credentials needed. Phone numbers require international format. Opening a link does not prove account existence or delivery. A manually reported reply does not open a Cloud API service window. |
| WhatsApp Cloud API | Text in the open service window; approved static text templates outside it | Existing signed Meta webhook | Opt-in, actual inbound timestamps, template approval and exact template preview are checked. Parameter/media templates are explicitly unsupported in this composer. Delivery/read events display when received; older events do not regress status. |

Dashboard attachments are encrypted in PostgreSQL and currently limited to five files and 500 KB combined to fit the existing API request budget. Supported types: PDF, TXT, CSV, PNG, JPEG, WebP, DOCX and XLSX. Incoming attachment downloads are not implemented; existing unsupported/media messages remain marked for review.

Mailbox search and conversations use bounded 200-message result pages. Narrow the provider/contact/date filters to inspect older history. Manual, review and autonomous activity appears in Leads, Contacts, Outreach and Analytics through their existing shared records.

## Evidence Discovery

Discovery searches rotate developer, mobile, freelance, redesign, software-proposal, Web3, AI/automation and quotation requests through the existing permitted search providers. A durable evidence job fetches the original accessible source using the existing robots/SSRF protections. It records exact supporting text, original URL, publication date when present, requested service, invited channel when stated, evidence type, heuristic confidence, business association and review state. Search snippets alone are not promoted to verified source evidence.

Owner review is separate from channel permission. Accepting evidence does not create consent. The eligibility form can be prefilled with the actual quotation and source URL; its basis must still be reviewed and saved explicitly. Public email addresses and valid MX records never become opt-in. Undated requests stay undated and are excluded from the active dated-request filter. The Leads filter supports active requests, pending review, invitations, buying intent and inbound inquiries, and dated active requests sort first.

Actual incoming inquiries and consultation requests are captured as encrypted supporting evidence and linked to the original stored message. Unmatched incoming senders enter the existing contact/business system with unknown jurisdiction; they do not receive automatic opt-in. Replies and opt-outs cancel pending/prepared follow-ups immediately, independently of Groq availability. Provider timestamps prevent old synchronized replies from opening a fresh WhatsApp service window.

## Persistence audit

The root causes were whole-document settings/profile replacement after parsing partial input (which reapplied defaults), all integration values being hidden including non-secrets, stale component snapshots, and local-only drafts. Configuration updates now lock and merge changed fields, validate the resulting full document, and preserve omitted siblings. Optional expected-field comparisons reject concurrent edits to the same configuration fields. Pricing updates also merge partial fields. Seed operations remain insert-only on conflict.

| Form / record | Persisted source | Hydration and save behavior |
| --- | --- | --- |
| Developer profile | `profile.value` | Read before page render; debounced field updates with save state and explicit save |
| Country policies, timezones, strategies, weights, discovery, outreach and automation | `settings.value` | Validated partial merge; background polling preserves edits; dedicated operation controls retain activation restrictions |
| Gmail, Resend, Brevo, SMTP, Groq, WhatsApp, Telegram and search integrations | `integration_configs.encrypted_values` | Non-secret fields hydrate with database/environment/default source; credentials remain blank with Configured indicators; explicit credential save; blank inputs preserve stored secrets |
| Evidence permission records | `consent` and `signals` | Original basis/text/URL/date stay visible after save; owner review state persists |
| Unsaved evidence and reply forms | `form_drafts.encrypted_value` | Load gate, debounced database autosave, revision conflict protection |
| Pricing profiles | `pricing_profiles.value` | Canonical saved prices hydrate from database; regional editor drafts autosave separately; explicit profile save applies prices |
| Mail and WhatsApp drafts | Existing `messages` table | Encrypted content/attachments, debounced autosave, revision conflicts; sending locks the draft |
| Reusable message templates | `message_templates` | Encrypted body; database retrieval on composer load; no browser storage |

Saving, Saved, Unsaved changes and Save failed states are shown on editable configuration/drafts. Navigation flushes registered form work; browser refresh warns when non-sensitive work is still unsaved. Credentials never enter browser storage or API responses. Credential forms deliberately require an explicit save.

## Verification

`tests/communication.test.ts` exercises partial saves and retrieval, application restart/logout, encrypted/masked integration values, draft/template hydration, revision conflicts, eligibility, external compose duplicate reservations, per-message provider pinning, CC/BCC evidence, scheduling, folders, read/archive, source evidence versus consent, new inbound inquiry linkage, reply/opt-out cancellation, manual WhatsApp without credentials, event ordering and encrypted form drafts. Existing autonomous/provider/worker tests remain part of `npm run check`.

No test sends messages to real prospects. Provider acceptance and webhook processing are exercised with fixture transports/events; live provider behavior depends on the account's saved credentials, sender authorization, webhook configuration and quota.
