# Render deployment settings

Deploy **one Web Service** from `feat/visitor-telegram`, runtime **Docker**, root directory
`client-agent`, Dockerfile `./Dockerfile`, build context `.`, health check `/health`.
Leave the Docker command override empty so the image supervisor starts everything.
Render supplies `PORT`; do not expose SearXNG's private port 8080.

Keep the existing private Supabase `DATABASE_URL`, `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`
and `ENCRYPTION_KEY`; set `APP_URL` to the exact deployed HTTPS origin. Do not upload migration
credentials or the plaintext initial password. The two new SQL migrations have been applied
to this checkout's KodarAi Supabase private schema.

Use the environment defaults in [render.yaml](render.yaml). Configure provider credentials
after login at **Settings → Integrations**. Start with research/dry run and explicitly confirm
live outbound only after sender configuration and actual contact eligibility are recorded.

Bundled search defaults to the free Mwmbl API, whose Nigerian coverage is limited.
`SEARXNG_PLACES_ENABLED=true` optionally enables your existing Google Places API through
SearXNG and the agent's API budget; Google quota/charges may apply.

Five-minute self-checks are enabled in the blueprint. External GitHub checks additionally
require the workflow on the default branch and the repository variables
`CLIENT_AGENT_HEALTHCHECK_URL=https://YOUR-SERVICE.onrender.com/health` and
`CLIENT_AGENT_HEALTHCHECK_ENABLED=true`. Review Actions compute costs before enabling.

See [full operations, limits, pings, webhooks and recovery](docs/OPERATIONS.md) and
[verification results](docs/PRODUCTION_VERIFICATION.md). Render Free can suspend the entire
container; pings are not an uptime guarantee.
