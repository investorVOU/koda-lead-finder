# Regional pricing and business communication

Two editable database profiles contain the exact NGN and USD service ranges requested by the
owner. These are independent prices, not exchange-rate conversions. Open **Regional Pricing**
to add/delete profiles, assign countries, configure currency codes/symbols, enable services,
edit ranges, minimum project budgets, aliases, timelines, payment methods and milestones.
NGN, USD, GBP, EUR, CAD, AUD and other three-letter codes are accepted. The Unicode font in
PDFs supports naira and the common international currency symbols.

## Deterministic selection

1. Require a verified business country and provenance URL. A search target, email suffix or
   telephone prefix is insufficient. Places country address components, OSM address country,
   official-site organization address metadata or an owner-reviewed source can provide it.
2. Honor an explicit prospect profile/range override recorded by the owner.
3. Use the highest-priority enabled profile assigned to that country.
4. Use the enabled international fallback for other verified countries. If Nigeria's profile
   is missing/disabled, quoting stops instead of silently switching it to USD.
5. Require a matching enabled service. Respect its regional minimum budget for project work;
   monthly maintenance retains its separately configured recurring range.

Unknown or unverified location produces no automatic estimate. The system asks for location
and scope rather than assuming a currency. It never assumes project affordability from country.

In a lead, open **Pricing & scope** to verify location, record actual requirements/timeline,
review scope or save a prospect-specific range and its reason. Overrides are indicative; they
do not themselves approve a binding quote. The previous single pricing note remains in the
profile as preserved reference data and is no longer used to quote automatically.

## Intelligence and outbound communication

Groq receives business evidence, approved skills and only the selected communication context,
not the full regional price matrix. Deterministic code supplies monetary values. Initial
outreach contains no price. A pricing reply first establishes a service and actual scope;
then it can share only that service's indicative range in the selected currency. Requests for
binding terms, discounts, banking details or unusual commitments require human intervention.

Nigerian communication defaults to approachable professional English; international communication
defaults to natural professional English. All tone/language notes are editable. Regional payment
options default to local NGN bank transfer for Nigeria and approved international methods / USDC
where explicitly agreed for international prospects. No account numbers, wallet addresses or
payment instructions are invented. Proposed 50% upfront / 50% before handover and larger-project
milestones remain subject to owner confirmation and client agreement.

Queued automatic pricing replies carry an estimate snapshot. Immediately before submission,
the sender rechecks the current location, profile and range. If those changed, it cancels and
regenerates the response. Profile edits schedule background revaluation without calling Groq.
This does not weaken the original Resend opt-in, suppression, business-hour or activation gates.

## Proposals and financial reporting

Each proposal stores its own immutable estimate context: currency, symbol, service, range,
scope, features, timeline, suggested payment milestones, optional maintenance and external costs.
The initial document is nonbinding. **Approve quotation and payment terms** requires an explicit
owner confirmation and an amount inside the stored range in its exact currency. To change
that range, save an explicit prospect override and regenerate. Approval records an audit hash;
client acceptance is still required and no contract is executed automatically.

Opportunity rows store minimum/maximum value, currency, service ID, profile ID, confidence and
an explanation. Dashboard filters support country, currency, profile, service and value range.
Analytics group pipeline by currency, billing period and region/profile, actual receipts by currency/service,
conversions by country, and discovery by region/strategy/source. They never combine currencies
into a single financial total. No implicit FX conversion is implemented. Prior unlabeled
estimatedValue fields are retained but excluded from new currency totals.

## Regional discovery strategies

Settings include separate Nigeria and International strategy defaults, initially disabled to
preserve the previous targets. Each can set countries, cities, industries, preferred service IDs,
API budget, daily discovery/outreach caps, minimum score and a minimum project value with an
explicit currency. Enabled strategies rotate. Global budgets still apply and cannot be raised
by AI. Strategies target opportunities; they are not assertions of a prospect's wealth.

## Migration and preservation

`supabase/migrations/20261205065844_regional_pricing.sql` adds pricing profiles, verified-location
fields, range/currency columns, scope/override fields, revenue dimensions and message pricing
snapshots inside `client_agent`. Run `npm run migrate` with MIGRATION_DATABASE_URL where the
runtime role has no DDL permission. It refreshes grants/RLS policies for the restricted role.
The migration has been applied to the existing KodarAi Supabase project for this checkout.

Existing profile information, pricing notes, leads, contacts, conversations, settings, proposals
and revenue are retained. Historical location targets are not silently marked verified, and
old proposals are not rewritten. Default profiles seed once; subsequent migration runs do not
overwrite edits or resurrect deleted profiles. The private migration runner is separate from
the public app's migration history and deployment.
