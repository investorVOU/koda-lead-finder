export type IntegrationField = {
  key: string;
  label: string;
  secret?: boolean;
  required?: boolean;
  default?: string;
  options?: string[];
};
export type IntegrationDefinition = {
  id: string;
  name: string;
  fields: IntegrationField[];
  steps: string[];
  links: { label: string; url: string }[];
  pricing: string;
  webhook?: string;
  inbound?: string;
};
const field = (
  key: string,
  label: string,
  secret = false,
  required = false,
  value?: string,
): IntegrationField => ({ key, label, secret, required, default: value });
const sender = (provider: string) => [
  field(`${provider}_FROM`, "From (this provider's authorized sender)", false, true),
  field(`${provider}_REPLY_TO`, "Reply-To (this provider's monitored mailbox)", false, true),
  { ...field(`${provider}_SENDER_VERIFIED`, "I verified this provider authorizes this From address"), options: ["true", "false"] },
  { ...field(`${provider}_REPLY_MONITOR`, "Reply monitoring (manual means I monitor this mailbox myself)"), options: ["manual", "gmail", ...(provider === "RESEND" ? ["resend"] : []), ...(["SMTP", "BREVO"].includes(provider) ? ["gateway"] : [])] },
];
const gateway = (provider: string) => field(`${provider}_INBOUND_WEBHOOK_SECRET`, "External gateway signing secret", true);
export const integrationRegistry: IntegrationDefinition[] = [
  {
    id: "groq",
    name: "Groq Cloud",
    fields: [
      field("GROQ_API_KEY", "API key", true, true),
      field("GROQ_BASE_URL", "API base URL", false, true, "https://api.groq.com/openai/v1"),
      field("GROQ_FAST_MODEL", "Routine model", false, true, "openai/gpt-oss-20b"),
      field("GROQ_REASONING_MODEL", "Reasoning model", false, true, "openai/gpt-oss-120b"),
    ],
    steps: [
      "Create a free Groq Cloud account and API key.",
      "Choose available models. Connection test checks both model IDs.",
      "Configure conservative request/token budgets in Settings. Limit exhaustion queues AI work; discovery continues. No paid upgrades occur.",
    ],
    links: [
      { label: "API keys", url: "https://console.groq.com/keys" },
      { label: "Rate limits", url: "https://console.groq.com/docs/rate-limits" },
    ],
    pricing:
      "Free plan available; limits vary by model/account. Check your console. Local budget estimates are not invoices.",
  },
  {
    id: "resend",
    name: "Resend",
    fields: [
      field("RESEND_API_KEY", "API key", true, true),
      field("RESEND_WEBHOOK_SECRET", "Webhook signing secret", true),
      ...sender("RESEND"),
    ],
    webhook: "resend",
    inbound:
      "Native Receiving API requires a receiving domain/MX and email.received webhook. Sending-domain verification alone does not enable replies.",
    steps: [
      "Verify your sending domain with the DNS records shown by Resend (SPF/DKIM; configure DMARC).",
      "Create an API key. A full-access key allows the read-only domain test; send-only keys cannot verify domain status.",
      "Add the callback URL as a webhook for delivery, bounce, complaint and received events; paste its signing secret.",
      "Configure a receiving domain and MX, or monitor Reply-To in connected Gmail. Resend prohibits unsolicited email; consent evidence remains required.",
    ],
    links: [
      { label: "Keys & domains", url: "https://resend.com/api-keys" },
      { label: "Receiving setup", url: "https://resend.com/docs/dashboard/receiving/introduction" },
      { label: "Pricing", url: "https://resend.com/pricing" },
    ],
    pricing:
      "Published free sending tier: 3,000/month and 100/day. Account restrictions and receiving quotas may differ; verify dashboard.",
  },
  {
    id: "gmail",
    name: "Gmail OAuth",
    fields: [
      field("GMAIL_CLIENT_ID", "OAuth client ID", true, true),
      field("GMAIL_CLIENT_SECRET", "OAuth client secret", true, true),
      field("GMAIL_REFRESH_TOKEN", "Refresh token (or use Connect Gmail)", true),
      ...sender("GMAIL"),
      gateway("GMAIL"),
    ],
    inbound:
      "Native polling when OAuth grants gmail.readonly and gmail.send. Last successful poll is shown separately.",
    steps: [
      "Enable Gmail API in Google Cloud and create a Web OAuth client.",
      "Add the displayed OAuth callback URL to Authorized redirect URIs. Add yourself as a test user if the app is in testing.",
      "Save client ID/secret, then use Connect Gmail. Authorize only your own mailbox. Testing-mode refresh tokens can expire after 7 days.",
      "The account profile test verifies access; inbox polling also needs gmail.readonly.",
    ],
    links: [
      { label: "Google credentials", url: "https://console.cloud.google.com/apis/credentials" },
      { label: "Sending limits", url: "https://support.google.com/a/answer/166852" },
    ],
    webhook: "gmail/oauth/callback",
    pricing:
      "Gmail API has quota-based access, with mailbox sending limits. No additional mailbox subscription is purchased by this agent.",
  },
  {
    id: "smtp",
    name: "SMTP",
    fields: [
      field("SMTP_HOST", "Server hostname", false, true),
      field("SMTP_PORT", "Port", false, true, "465"),
      field("SMTP_SECURE", "Implicit TLS (true/false)", false, true, "true"),
      field("SMTP_USER", "Username", true, true),
      field("SMTP_PASSWORD", "Password / app password", true, true),
      ...sender("SMTP"),
      gateway("SMTP"),
    ],
    webhook: "smtp",
    inbound:
      "Requires an external inbound gateway posting the documented signed normalized payload. SMTP itself has no incoming reply support.",
    steps: [
      "Obtain SMTP settings from your mailbox provider. Use an app password when supported.",
      "Use port 465 with implicit TLS or 587 with required STARTTLS.",
      "Verify sending-domain SPF, DKIM and DMARC with your provider.",
      "For replies, connect Gmail or deploy the signed inbound adapter described in Operations. Saving a signing secret alone does not make a gateway operational.",
    ],
    links: [{ label: "SMTP/TLS guide", url: "https://nodemailer.com/smtp" }],
    pricing:
      "Determined by your mail host. Test verifies SMTP login without sending mail. Render Free blocks outbound SMTP ports 25, 465 and 587.",
  },
  {
    id: "brevo",
    name: "Brevo",
    fields: [field("BREVO_API_KEY", "API key", true, true), ...sender("BREVO"), gateway("BREVO")],
    webhook: "provider",
    inbound:
      "Requires an external adapter for signed normalized delivery events and incoming messages. Native inbound is not configured by this agent.",
    steps: [
      "Create an API key and authenticate a sending domain in Brevo.",
      "Use only permission-based contacts permitted by Brevo.",
      "Configure a gateway/adapter using the Operations contract for bounce/complaint events and replies. Do not point raw Brevo payloads at the normalized endpoint.",
    ],
    links: [
      { label: "API keys", url: "https://app.brevo.com/settings/keys/api" },
      { label: "Pricing", url: "https://www.brevo.com/pricing/" },
    ],
    pricing:
      "Published free tier: up to 300 emails/day, subject to account restrictions. Verify your account.",
  },
  {
    id: "whatsapp",
    name: "WhatsApp Cloud API",
    fields: [
      field("WHATSAPP_ACCESS_TOKEN", "Access token", true, true),
      field("WHATSAPP_PHONE_NUMBER_ID", "Phone number ID", false, true),
      field("WHATSAPP_VERIFY_TOKEN", "Webhook verification token", true),
      field("META_APP_SECRET", "Meta app secret", true, true),
      field("META_GRAPH_VERSION", "Graph API version", false, true, "v23.0"),
      field("WHATSAPP_BUSINESS_ACCOUNT_ID", "Business account ID (templates)"),
      field("WHATSAPP_TEST_RECIPIENT", "Your authorized opted-in test phone (+country code)"),
    ],
    webhook: "whatsapp",
    inbound:
      "Native signed Cloud API webhooks; Meta callback verification and authenticated incoming events are tracked independently.",
    steps: [
      "Free manual WhatsApp tools work without enabling this integration.",
      "Create a Meta developer business app, add WhatsApp, and obtain a phone number ID and permanent system-user token.",
      "Save credentials, generate a verification token, copy it once into Meta, and subscribe to messages at the callback URL.",
      "Select an approved template for business-initiated conversations outside the 24-hour inbound window. Record opt-in evidence.",
      "Test only your own opted-in authorized recipient. Cloud API delivery may incur Meta fees.",
    ],
    links: [
      { label: "Meta console", url: "https://developers.facebook.com/apps/" },
      {
        label: "Cloud API setup",
        url: "https://developers.facebook.com/docs/whatsapp/cloud-api/get-started",
      },
      { label: "Pricing", url: "https://developers.facebook.com/docs/whatsapp/pricing" },
    ],
    pricing:
      "Official API template-message charges depend on category, recipient country and volume. Service-window rules apply. Exact rates are not estimated automatically.",
  },
  {
    id: "telegram",
    name: "Telegram owner notifications",
    fields: [
      field("TELEGRAM_BOT_TOKEN", "Bot token", true, true),
      field("TELEGRAM_CHAT_ID", "Authorized chat ID"),
      field("TELEGRAM_USER_IDS", "Authorized user IDs (comma separated)"),
      field("TELEGRAM_WEBHOOK_SECRET", "Webhook secret", true),
    ],
    webhook: "telegram",
    steps: [
      "Open @BotFather in Telegram, choose /newbot and follow the prompts.",
      "Paste the bot token here and save; then start the guided pairing wizard.",
      "Open the secure pairing link, press Start, return here and detect the pairing.",
      "Confirm the displayed owner identity. The app generates a secret, registers the HTTPS callback and sends a test notification.",
    ],
    links: [
      { label: "BotFather", url: "https://t.me/BotFather" },
      { label: "Bot setup", url: "https://core.telegram.org/bots/tutorial" },
    ],
    pricing:
      "Ordinary Bot API notifications are free within Telegram rate limits. Paid broadcasts are never enabled.",
  },
  {
    id: "places",
    name: "Google Places",
    fields: [field("GOOGLE_PLACES_API_KEY", "API key", true, true)],
    steps: [
      "Enable Places API (New), create and restrict an API key to required APIs.",
      "Google may require billing. Set Google Cloud quotas/alerts AND the local discovery budget before enabling.",
      "Connection test makes one minimal Text Search request and may consume billable quota. Source retention/attribution policies still apply.",
    ],
    links: [
      {
        label: "API credentials",
        url: "https://console.cloud.google.com/google/maps-apis/credentials",
      },
      { label: "Pricing", url: "https://developers.google.com/maps/billing-and-pricing/pricing" },
    ],
    pricing:
      "SKU-specific free monthly usage and pay-as-you-go rates. A billing account may be required. Exact cost estimate is unverified; no subscription is purchased.",
  },
  {
    id: "pagespeed",
    name: "Google PageSpeed",
    fields: [field("PAGESPEED_API_KEY", "API key", true, true)],
    steps: [
      "Enable PageSpeed Insights API in Google Cloud and restrict the API key.",
      "Save the key. Test audits example.com once and consumes quota.",
      "Quotas vary by project; the agent limits website audits independently.",
    ],
    links: [
      {
        label: "Get started / key",
        url: "https://developers.google.com/speed/docs/insights/v5/get-started",
      },
    ],
    pricing:
      "Generally available without a separate subscription, subject to Google project quotas. Verify your console.",
  },
  {
    id: "brave",
    name: "Brave Search",
    fields: [field("BRAVE_SEARCH_API_KEY", "API key", true, true)],
    steps: [
      "Choose a current Brave API plan and obtain a key.",
      "Confirm the plan permits the intended discovery use and set hard provider quotas.",
      "Test performs one search. No upgrade or paid plan is selected by this application.",
    ],
    links: [{ label: "API dashboard & plans", url: "https://api-dashboard.search.brave.com/" }],
    pricing:
      "Plans and credits change. Free availability is not assumed; check the current dashboard before enabling.",
  },
  {
    id: "searxng",
    name: "SearXNG",
    fields: [
      field(
        "SEARXNG_URL",
        "Search URL (bundled automatically uses http://127.0.0.1:8080)",
        false,
        true,
      ),
      field("SEARXNG_DAILY_SEARCHES", "Daily search limit", false, false, "25"),
      field("SEARXNG_SEARCHES_PER_MINUTE", "Searches per minute", false, false, "6"),
      field("SEARXNG_CACHE_HOURS", "Search cache hours (0 disables)", false, false, "12"),
    ],
    steps: [
      "Docker bundled mode runs a private search instance automatically. Enable discovery under Email Finder.",
      "Default upstream is the permitted Mwmbl API (anonymous 1,000/month, 1/second); its regional business coverage is limited. Optional Google Places engine uses existing credentials/budgets only when SEARXNG_PLACES_ENABLED=true.",
      "For an external instance use a permitted public HTTPS URL; observe its operator and upstream policies. Only the exact loopback endpoint is allowed in explicitly enabled bundled/local mode.",
      "Use Test search to see real results, then Start discovery to queue automatic contact extraction. Upstream errors never authorize bypassing access restrictions.",
    ],
    links: [
      { label: "Instance documentation", url: "https://docs.searxng.org/" },
      { label: "Mwmbl API terms", url: "https://developer.mwmbl.org/terms/" },
    ],
    pricing:
      "SearXNG has no license fee. Mwmbl anonymous API is free within its quota; regional coverage may be sparse. Optional Places consumes Google quota and may incur charges. No paid plan is activated.",
  },
  {
    id: "overpass",
    name: "OpenStreetMap Overpass",
    fields: [
      field(
        "OVERPASS_URL",
        "Permitted endpoint",
        false,
        true,
        "https://overpass-api.de/api/interpreter",
      ),
    ],
    steps: [
      "Choose an endpoint permitting your workload and review its usage policy.",
      "Configure small bounded country/city bounding boxes in discovery settings. Do not request global scans.",
      "Respect OpenStreetMap attribution/ODbL and cache public business results. Connection test reads status only.",
    ],
    links: [
      { label: "Overpass usage policy", url: "https://wiki.openstreetmap.org/wiki/Overpass_API" },
    ],
    pricing:
      "Public endpoints have no API fee but are shared, rate-limited and may be unavailable. Self-hosting is optional.",
  },
];
export function definition(id: string) {
  const value = integrationRegistry.find((x) => x.id === id);
  if (!value) throw Object.assign(new Error("Unknown integration"), { statusCode: 404 });
  return value;
}
