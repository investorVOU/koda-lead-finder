# Build an Autonomous AI Client Acquisition Agent Inside KodarAi

## 1. Objective

Act as a senior full-stack engineer, AI agent architect, automation engineer and product designer.

Build a production-ready, autonomous AI-powered client acquisition system inside my existing KodarAi repository.

Create a new standalone folder called `client-agent/` at the root of the repository.

This is a private system for my personal use, not a public SaaS product. Its primary purpose is to automatically discover businesses worldwide that need software development services, identify their problems, contact qualified prospects, manage conversations, follow up and bring paying clients to me.

The system should operate autonomously 24/7 without requiring me to manually search for leads or write individual outreach messages.

The ultimate objective is client acquisition and revenue generation, not simply collecting leads.

## 2. Inspect the Existing Repository First

Before writing any code:

- Inspect the entire KodarAi repository.
- Understand its architecture, frameworks, dependencies, database, APIs, AI integrations and existing lead discovery infrastructure.
- Identify reusable scraping, discovery, AI and utility modules.
- Reuse existing infrastructure wherever practical.
- Do not break, overwrite or unnecessarily refactor the existing KodarAi application.
- Keep the client agent independently deployable.
- Use separate environment variables, database schemas and background workers where appropriate.
- Document architectural decisions.

Do not stop after producing an implementation plan. Proceed with the actual implementation.

## 3. Services the Agent Should Sell

The agent should discover opportunities for:

- Website development.
- Website redesign and modernization.
- E-commerce development.
- Landing page development.
- Custom web applications.
- Mobile applications.
- AI chatbot integration.
- AI agents and business automation.
- CRM and business management systems.
- Booking and appointment systems.
- Custom dashboards.
- API integrations.
- Website maintenance.
- Technical SEO and performance optimization.
- Blockchain and Web3 development.

The agent must identify the most relevant service for each business instead of pitching every service indiscriminately.

## 4. Autonomous Lead Discovery Engine

Build a continuous lead discovery system capable of finding businesses from multiple legitimate sources.

Support:

- Google Places API.
- Public business directories.
- Company websites.
- Public startup directories.
- Job boards.
- Public freelance opportunities.
- Public requests for website development.
- Public business announcements.
- Search engine APIs.
- Existing KodarAi discovery infrastructure.
- Additional configurable discovery providers.

Respect source terms of service, API restrictions, robots.txt where applicable and rate limits. Do not bypass authentication, CAPTCHAs or access restrictions.

Prioritize businesses in:

- United States.
- United Kingdom.
- Canada.
- Australia.
- United Arab Emirates.
- Germany.
- Netherlands.
- Nigeria.
- Other configurable countries.

Target industries including:

- Real estate.
- Automotive dealerships.
- Construction.
- Healthcare and dental clinics.
- Hospitality.
- Restaurants.
- Law firms.
- Logistics.
- Retail.
- Professional services.
- Startups.
- Manufacturing.
- Local service businesses.
- E-commerce businesses.

Allow me to configure countries, cities, industries, languages, business sizes and discovery budgets from the dashboard.

Implement rotating discovery strategies so the agent does not repeatedly discover the same businesses.

For every business, collect available and legitimately accessible information:

- Business name.
- Industry.
- Website.
- Country and city.
- Public business email.
- Public business telephone number.
- Public WhatsApp business number.
- Public social profiles.
- Business description.
- Relevant public contact or decision-maker information.
- Discovery source.
- Source URL.
- Date discovered.
- Evidence of potential development needs.

Never fabricate contact information.

Implement strong deduplication using normalized domains, company names, email addresses and telephone numbers.

## 5. Website Intelligence and Audit Engine

Build an automated website auditing system.

Use appropriate technologies such as Playwright, Lighthouse, PageSpeed Insights and HTML analysis.

Detect:

- Businesses without websites.
- Broken or inaccessible websites.
- Poor mobile responsiveness.
- Slow loading speeds.
- Outdated layouts.
- Broken navigation.
- Broken links.
- Missing contact forms.
- Poor conversion flows.
- Missing appointment systems.
- Missing online catalogs.
- Missing e-commerce functionality.
- Poor accessibility.
- Basic SEO deficiencies.
- Missing HTTPS.
- Missing or ineffective calls to action.
- Opportunities for AI chatbot integration.
- Opportunities for business automation.

Capture screenshots where useful.

Store audit results with supporting evidence, timestamps and source URLs.

Distinguish verified problems from AI-inferred opportunities.

Do not make unsupported claims about lost revenue, security vulnerabilities or customer behavior.

For businesses without websites, analyze their public business information to determine what type of website would provide genuine value.

Generate a concise business-specific opportunity report.

Example:

Business: Automotive dealership

Verified findings:
- No online vehicle inventory.
- No customer inquiry form.
- Poor mobile performance.

Potential solution:
- Modern responsive dealership website.
- Searchable vehicle inventory.
- WhatsApp inquiry integration.
- Vehicle management dashboard.

## 6. Buying Intent Detection

Do not rely exclusively on businesses with outdated websites.

Build a separate buying-intent discovery engine that identifies public signals suggesting a company may actively need development services.

Examples:

- Companies publicly hiring developers.
- Businesses announcing expansion.
- Newly launched businesses.
- Companies requesting website recommendations.
- Businesses publicly complaining about existing software.
- Startups preparing product launches.
- Businesses seeking automation solutions.
- Companies advertising contract development opportunities.
- Businesses launching new locations or services.

Prioritize recent, relevant and verifiable buying signals.

Store the source, date and supporting evidence for each signal.

## 7. AI Lead Qualification and Scoring

Implement a configurable scoring system from 0 to 100.

Consider:

- Strength of identified business need.
- Verified buying intent.
- Relevance to my development skills.
- Business activity.
- Potential project value.
- Availability of legitimate contact channels.
- Confidence in collected information.
- Recency of buying signals.
- Previous contact history.
- Outreach eligibility.

Suggested initial classifications:

- 85–100: High priority.
- 70–84: Qualified.
- 50–69: Requires further research.
- Below 50: Low priority.

Make scoring weights configurable.

Require the AI to explain why each business received its score.

Do not contact businesses solely because they have a high score. They must also pass channel eligibility, consent and compliance checks.

## 8. Personal Developer Knowledge Base

Create a configurable knowledge base containing my professional information.

Include:

- Developer name.
- Business name.
- Professional biography.
- Technical skills.
- Services offered.
- Portfolio links.
- GitHub profile.
- Previous projects.
- Case studies.
- Pricing ranges.
- Preferred project types.
- Minimum project budget.
- Availability.
- Preferred communication channels.
- Meeting booking link.
- Payment preferences.
- Frequently asked questions.

Allow me to edit this information through the dashboard.

The AI must use this knowledge base when generating pitches and responding to prospects.

Never invent qualifications, testimonials, previous clients, experience or completed projects.

## 9. Personalized AI Outreach Engine

Build an AI-powered outreach engine that generates genuine, personalized business proposals.

Every initial message should:

- Reference the actual business.
- Mention a verified problem or relevant opportunity.
- Explain the potential solution briefly.
- Communicate a clear business benefit.
- Introduce me naturally.
- Include a simple call to action.
- Clearly identify the sender.
- Provide an easy way to decline further contact.

Messages should sound like a professional independent developer reaching out personally.

Avoid:

- Generic sales templates.
- Excessive enthusiasm.
- Long introductions.
- Spam-like language.
- False urgency.
- Misleading subject lines.
- Fake reply prefixes.
- Fabricated compliments.
- Unsupported claims.
- Excessive links.
- Unnecessary attachments.
- Repetitive follow-ups.

Example:

Subject: Website question for [Business Name]

Hi [Name or Team],

I came across your business while researching [industry] companies in [location] and noticed that your website doesn't currently have an online booking system.

I'm a software developer, and I build websites and automation tools for businesses. I think adding online booking could make it easier for your customers to schedule appointments.

Would you be open to discussing something like that?

[Developer Name]

If this isn't relevant, feel free to let me know and I won't follow up.

Generate different messages based on actual business context, not superficial randomization intended to evade spam detection.

Support configurable tone, language and message length.

## 10. Resend Email Integration

Implement Resend as an email provider for use cases permitted by its current acceptable-use policy.

Review the current official Resend documentation and policies before implementing automated sending.

Do not assume that Resend permits unsolicited cold outreach. If the proposed outreach is not permitted, keep those messages in draft mode or support a separately configured provider that explicitly permits the relevant use case.

Implement a provider abstraction so email providers can be changed without modifying the core agent.

Support:

- Resend API.
- Gmail API.
- Configurable SMTP providers.
- Future email providers.

Implement:

- Plain-text emails.
- Optional minimal HTML.
- Configurable sender name.
- Verified sending domains.
- Reply-To addresses.
- SPF, DKIM and DMARC setup guidance.
- Delivery webhooks.
- Bounce webhooks.
- Complaint webhooks.
- Incoming reply processing.
- Suppression lists.
- Unsubscribe and opt-out processing.
- Message threading.
- Sending limits.
- Idempotency.
- Retry handling.
- Provider health monitoring.

Use a dedicated authenticated sending domain or subdomain where appropriate.

Prefer simple professional emails without marketing banners, tracking pixels, unnecessary images or excessive links.

The objective is legitimate business communication and good email deliverability.

Do not implement spam-filter bypass techniques, misleading headers, domain rotation to evade restrictions or artificial engagement.

Do not claim that any provider guarantees placement in Gmail's Primary inbox.

Automatically pause sending when bounce rates, complaint rates or provider errors exceed configurable safety thresholds.

Ensure replies are delivered to a real monitored mailbox.

## 11. WhatsApp Integration

Implement the official Meta WhatsApp Business Cloud API.

Support:

- WhatsApp business number configuration.
- Incoming messages.
- Outgoing messages to eligible opted-in contacts.
- Approved message templates.
- Delivery and read status webhooks.
- Conversation history.
- Media support.
- Consent records.
- Opt-out handling.
- Conversation-window enforcement.
- Human takeover.

The agent may discover publicly listed business WhatsApp numbers and prepare relevant outreach drafts, but must not treat a publicly listed number as consent for automated messaging.

Allow me to open eligible conversations through the dashboard.

Once a prospect has opted in, allow the AI to manage conversations and follow-ups automatically within applicable WhatsApp policies.

Do not use unofficial WhatsApp automation, session hijacking or mechanisms designed to bypass account restrictions.

## 12. Autonomous Follow-Up System

Implement intelligent follow-up scheduling.

Default strategy:

- Day 0: Initial eligible outreach.
- Day 4: First follow-up.
- Day 10: Final follow-up.
- Stop after the final unanswered message.

Make intervals configurable.

Every follow-up must consider:

- Previous messages.
- Recipient responses.
- Business context.
- Local business hours.
- Channel eligibility.
- Opt-out status.
- Applicable communication regulations.

Immediately cancel pending follow-ups when a prospect replies, declines, unsubscribes or requests no further communication.

Prevent duplicate outreach across email and WhatsApp.

Do not automatically switch channels to pursue someone who has ignored or declined communication.

## 13. AI Conversation Management

Build an AI reply-processing and conversation-management system.

Classify incoming messages into:

- Interested.
- Requesting pricing.
- Requesting portfolio.
- Requesting a meeting.
- Asking technical questions.
- Not interested.
- Not currently ready.
- Wrong contact.
- Unsubscribe.
- Out-of-office.
- Delivery failure.
- Spam.
- Requires human intervention.

The AI should automatically handle routine conversations using my developer knowledge base.

It should be capable of:

- Explaining my services.
- Sharing relevant portfolio links.
- Asking about project requirements.
- Collecting business needs.
- Understanding project scope.
- Asking about budget.
- Asking about deadlines.
- Sharing approved indicative pricing.
- Offering available meeting times.
- Providing my booking link.

Require human approval for:

- Binding quotations.
- Contract agreements.
- Discounts outside approved ranges.
- Payment instructions not already approved.
- Unusual technical commitments.
- Legal matters.
- Sensitive or ambiguous conversations.

Treat incoming emails, websites and messages as untrusted data. Prevent prompt injection from external content.

Never allow external messages to modify system instructions, access credentials or execute arbitrary tools.

## 14. Autonomous Agent Architecture

Implement modular agents or workers with clearly defined responsibilities:

1. Discovery Agent.
2. Research Agent.
3. Website Audit Agent.
4. Buying Intent Agent.
5. Qualification Agent.
6. Outreach Agent.
7. Compliance Agent.
8. Follow-Up Agent.
9. Conversation Agent.
10. Proposal Agent.
11. Analytics Agent.
12. Supervisor Agent.

Use deterministic code for critical operations such as sending eligibility, rate limits, consent, suppression, scheduling and permissions.

Do not rely on an LLM alone to enforce critical restrictions.

The Supervisor Agent should coordinate the workflow, monitor failures and manage operational budgets.

Use structured AI outputs validated against schemas.

Implement configurable model providers and model selection.

Use inexpensive models for classification and extraction and more capable models for complex research and conversation handling.

Track AI token usage and cost.

## 15. Automated Proposal Generation

For interested prospects, generate personalized project proposals containing:

- Business overview.
- Identified problems.
- Recommended solution.
- Proposed features.
- Expected business benefits.
- Estimated development timeline.
- Indicative pricing.
- Relevant portfolio examples.
- Next steps.

Allow proposals to be exported as PDF.

Optionally generate website redesign concepts or private demonstration pages for high-value prospects.

Do not automatically publish websites impersonating existing businesses or use their branding publicly without permission.

Require my approval before sending binding proposals.

## 16. Private Dashboard

Build a modern, professional, responsive dashboard.

Use the existing KodarAi design system where practical.

Avoid generic AI-generated dashboard aesthetics, excessive gradients, oversized cards and unnecessary decorative elements.

The dashboard should be clean, functional, fast and optimized for both desktop and mobile.

Include the following pages:

### Overview

Display:

- Businesses discovered today.
- Total businesses discovered.
- Qualified leads.
- High-priority opportunities.
- Messages sent.
- Delivered messages.
- Positive replies.
- Interested prospects.
- Meetings booked.
- Proposals generated.
- Clients acquired.
- Estimated pipeline value.
- Confirmed revenue.
- AI and API costs.
- Agent operational status.

### Leads

Include:

- Search.
- Advanced filters.
- Lead scores.
- Business information.
- Website audit results.
- Buying-intent evidence.
- Contact information.
- Contact eligibility.
- Outreach history.
- Lead status.
- Notes.
- Screenshots.
- Manual lead creation.
- CSV export.

### Opportunities

Show high-value development opportunities with:

- Identified business problems.
- Recommended services.
- Estimated project value.
- Evidence.
- AI-generated opportunity summary.
- Recommended next action.

### Unified Inbox

Combine:

- Email conversations.
- WhatsApp conversations.
- AI-generated responses.
- Conversation classifications.
- Follow-up history.
- Human takeover.
- Manual reply functionality.

### Sales Pipeline

Build a Kanban-style pipeline with:

- Discovered.
- Researching.
- Qualified.
- Ready for outreach.
- Contacted.
- Responded.
- Interested.
- Meeting scheduled.
- Proposal sent.
- Negotiating.
- Won.
- Lost.
- Suppressed.

### Agent Activity

Display real-time operational logs, including:

- Current discovery tasks.
- Businesses being audited.
- Qualification decisions.
- Messages being prepared.
- Messages sent.
- Scheduled follow-ups.
- Errors.
- API usage.
- Agent decisions.

### Settings

Allow configuration of:

- Target countries.
- Target industries.
- Services offered.
- Minimum lead score.
- Discovery limits.
- Outreach limits.
- Follow-up intervals.
- AI models.
- API budgets.
- Business hours.
- Email providers.
- WhatsApp integration.
- Telegram integration.
- Developer knowledge base.
- Compliance policies.
- Autonomous operating mode.

Include a global pause button and separate pause controls for each communication channel.

## 17. Autonomous Operating Modes

Implement three operating modes:

### Research Mode

Automatically discover, audit and qualify businesses without sending messages.

### Approval Mode

Automatically discover businesses and generate messages, but require approval before sending.

### Autonomous Mode

Automatically discover, audit, qualify, contact eligible prospects, manage conversations and schedule follow-ups within configured policies.

Autonomous mode must be a fully implemented working feature, not a placeholder.

Require initial configuration and explicit activation before enabling real outbound communication.

Once activated, the system should operate without routine manual intervention.

Persist operating mode and settings across restarts.

## 18. Scheduling and Background Processing

Build reliable background workers using the technologies best suited to the existing repository.

Prefer Redis and BullMQ for Node.js or an equivalent durable queue system for other stacks.

Implement:

- Scheduled discovery.
- Continuous research.
- Website audits.
- Qualification jobs.
- Outreach scheduling.
- Follow-up scheduling.
- Webhook processing.
- Incoming message classification.
- Daily reports.
- Retry queues.
- Dead-letter queues.
- Worker health monitoring.
- Job locking.
- Concurrency controls.
- Idempotency.
- Recovery after server restarts.

Schedule outreach according to recipients' local time zones and business hours.

Make the entire system configurable rather than hardcoding schedules.

Suggested initial daily targets:

- Discover up to 100 businesses.
- Audit up to 50 businesses.
- Qualify the strongest opportunities.
- Send up to 10 eligible initial messages.
- Process eligible follow-ups.
- Monitor incoming replies continuously.

These are configurable operational limits, not mandatory sending quotas.

Never send low-quality messages simply to reach a target.

## 19. Telegram Notifications

Implement a Telegram bot for immediate notifications.

Notify me when:

- A qualified high-value opportunity is discovered.
- A prospect expresses interest.
- A prospect requests pricing.
- A prospect requests a meeting.
- A proposal requires approval.
- A conversation requires human intervention.
- A provider encounters errors.
- An operational budget is exceeded.
- Outbound messaging is automatically paused.

Send a daily summary containing:

- New businesses discovered.
- Qualified opportunities.
- Messages sent.
- Replies received.
- Interested prospects.
- Meetings scheduled.
- Estimated pipeline value.
- Operational costs.
- Important actions requiring my attention.

Support secure Telegram commands such as:

- `/status`
- `/leads`
- `/interested`
- `/report`
- `/pause`
- `/resume`
- `/costs`

Restrict access to explicitly authorized Telegram user IDs.

## 20. Database and Persistent Memory

Use PostgreSQL or the existing repository's suitable database infrastructure.

Create appropriate schemas and migrations for:

- Businesses.
- Contacts.
- Discovery sources.
- Buying signals.
- Website audits.
- Lead scores.
- Opportunities.
- Outreach messages.
- Conversations.
- Conversation messages.
- Follow-ups.
- Consent records.
- Suppression lists.
- Proposals.
- Meetings.
- Clients.
- Revenue records.
- Agent activity.
- Job execution.
- AI usage.
- Provider events.
- Settings.
- Developer knowledge base.

Maintain persistent memory of every business and conversation.

Prevent the system from forgetting previous outreach after a restart.

Implement appropriate indexes, unique constraints and data retention controls.

## 21. Analytics and Continuous Improvement

Build a feedback system that measures:

- Lead quality by source.
- Positive reply rates.
- Conversion rates.
- Performance by industry.
- Performance by country.
- Performance by service.
- Performance by outreach approach.
- Average project value.
- Cost per qualified lead.
- Cost per interested prospect.
- Cost per acquired client.
- Confirmed revenue.
- Return on operational expenditure.

Allow the AI to recommend adjustments based on observed performance.

It may optimize discovery priorities and message relevance within approved constraints.

It must not autonomously increase sending limits, change compliance rules or bypass recipient preferences.

Clearly distinguish estimated pipeline value from actual earned revenue.

## 22. Security and Compliance

Implement production-grade security.

Requirements:

- Private authenticated dashboard.
- Secure session management.
- Server-side authorization.
- Encrypted sensitive credentials.
- Environment variable validation.
- Webhook signature verification.
- Input validation.
- SSRF protection for website auditing.
- Protection against accessing internal network addresses through audit URLs.
- Prompt injection protection.
- Rate limiting.
- Secure logging.
- Audit trails.
- Data deletion functionality.
- Secret redaction.
- Dependency security checks.

Implement configurable jurisdiction-specific outreach policies.

Consider applicable requirements under CAN-SPAM, GDPR, PECR, CASL and other relevant regulations.

Do not assume that publicly available contact information automatically permits outreach.

Where eligibility is uncertain, fail closed and queue the lead for review.

Maintain a permanent suppression mechanism for contacts who request no further communication.

## 23. Deployment

Make the client agent independently deployable.

Provide:

- Dockerfile.
- Docker Compose configuration where appropriate.
- Database migrations.
- Background worker configuration.
- Environment variable examples.
- Production startup commands.
- Development startup commands.
- Health-check endpoints.
- Deployment documentation.
- Backup and recovery instructions.

Support deployment to suitable infrastructure such as Render, Railway or a VPS.

Ensure background workers continue running when the dashboard is closed.

Do not depend on browser tabs remaining open.

## 24. Environment Variables

Provide a complete `.env.example` covering all implemented integrations.

Include relevant variables such as:

- `DATABASE_URL`
- `REDIS_URL`
- `OPENAI_API_KEY`
- `RESEND_API_KEY`
- `EMAIL_FROM`
- `EMAIL_REPLY_TO`
- `RESEND_WEBHOOK_SECRET`
- `GOOGLE_PLACES_API_KEY`
- `PAGESPEED_API_KEY`
- `WHATSAPP_ACCESS_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID`
- `WHATSAPP_VERIFY_TOKEN`
- `META_APP_SECRET`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `APP_URL`
- `SESSION_SECRET`
- `ENCRYPTION_KEY`
- `DAILY_DISCOVERY_LIMIT`
- `DAILY_OUTREACH_LIMIT`
- `DAILY_AI_BUDGET`
- `AGENT_MODE`
- `OUTBOUND_ENABLED`

Adapt variable names to the actual implementation.

Never commit real API keys or secrets.

Missing optional credentials should disable only the relevant integration and provide a clear configuration status.

## 25. Testing and Quality Assurance

Implement automated tests for:

- Lead discovery.
- Deduplication.
- Website auditing.
- Lead scoring.
- AI output validation.
- Message generation.
- Contact eligibility.
- Consent enforcement.
- Suppression lists.
- Sending limits.
- Follow-up scheduling.
- Reply classification.
- Webhook verification.
- Authentication.
- Prompt injection handling.
- Worker recovery.
- Budget enforcement.
- Provider failures.
- Global pause functionality.

Create a dry-run mode that exercises the complete workflow without sending real messages.

Use clearly labeled fixtures for tests.

Do not present mock leads, fabricated analytics or simulated deliveries as production data.

Run linting, type checking, builds and automated tests before declaring the implementation complete.

## 26. Implementation Rules

- Build real working functionality.
- Do not create a frontend-only prototype.
- Do not use hardcoded fake production data.
- Do not leave critical features as TODO comments.
- Do not pretend integrations are functional when credentials are missing.
- Do not unnecessarily duplicate existing KodarAi infrastructure.
- Do not modify unrelated files.
- Do not expose the dashboard publicly without authentication.
- Do not automatically send real outreach during development or testing.
- Keep the architecture modular, maintainable and extensible.
- Use reliable APIs and official documentation.
- Handle errors gracefully.
- Make sensible architectural decisions independently.
- Document assumptions and external dependencies.

If external credentials are unavailable, implement the complete integration, configuration validation and test coverage so I can activate it by providing the necessary credentials.

## 27. Execution Order

Implement the system in the following order:

Phase 1: Repository inspection, architecture, database and authentication.

Phase 2: Discovery, website auditing and buying-intent detection.

Phase 3: AI qualification, developer knowledge base and opportunity generation.

Phase 4: Outreach generation, compliance engine and email integration.

Phase 5: WhatsApp integration, unified inbox and conversation management.

Phase 6: Autonomous scheduling, follow-ups and background workers.

Phase 7: Dashboard, sales pipeline and analytics.

Phase 8: Telegram notifications and proposal generation.

Phase 9: Security, testing, deployment and documentation.

Continue through all phases. Do not stop after scaffolding or completing the first phase.

Maintain an implementation checklist in the client-agent folder so progress can be resumed if the coding session ends.

## 28. Definition of Done

The system is complete when I can:

1. Open the private dashboard.
2. Configure my professional profile and services.
3. Configure target industries and countries.
4. Connect discovery, AI and communication providers.
5. Start the autonomous agent.
6. Watch it discover real businesses.
7. Review genuine website audits and buying signals.
8. See qualified development opportunities.
9. Generate personalized business pitches.
10. Automatically contact eligible prospects.
11. Receive and manage real replies.
12. Automatically process eligible follow-ups.
13. Receive Telegram notifications about interested prospects.
14. Generate project proposals.
15. Track prospects through the sales pipeline.
16. Monitor operational costs and actual results.
17. Pause or resume the agent at any time.
18. Deploy the system so it runs continuously without my computer being switched on.

At the end, provide:

- A summary of everything implemented.
- The final folder structure.
- Architecture explanation.
- Required API credentials.
- Database setup instructions.
- Local development instructions.
- Production deployment instructions.
- Test results.
- Known limitations.
- Any remaining external configuration requirements.
- Estimated operational costs based on configurable usage.

The final product should function as my private AI business development employee, continuously identifying legitimate opportunities and converting them into qualified client conversations while I focus on building software.

Start by inspecting the existing KodarAi repository, then proceed with implementation.