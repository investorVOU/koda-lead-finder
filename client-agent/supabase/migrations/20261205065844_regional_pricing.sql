SET search_path TO client_agent, public;
CREATE TABLE IF NOT EXISTS pricing_profiles (
 id text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pricing_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pricing_profiles FROM PUBLIC;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS location_verified boolean NOT NULL DEFAULT false;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS location_source_url text;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS location_verified_at timestamptz;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS pricing_override jsonb;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS project_requirements jsonb NOT NULL DEFAULT '{}';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS estimated_min numeric(16,2);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS estimated_max numeric(16,2);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS estimate_currency text;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS pricing_profile_id text;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS recommended_service_id text;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS estimation_confidence numeric(4,3) NOT NULL DEFAULT 0;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS estimation_explanation text NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS estimate_recurring boolean NOT NULL DEFAULT false;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS discovery_strategy_id text;
ALTER TABLE revenue ADD COLUMN IF NOT EXISTS service_id text;
ALTER TABLE revenue ADD COLUMN IF NOT EXISTS region text;
ALTER TABLE revenue ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS pricing_snapshot jsonb;
CREATE INDEX IF NOT EXISTS businesses_regional_estimates ON businesses(estimate_currency,pricing_profile_id,recommended_service_id,estimated_min);
CREATE INDEX IF NOT EXISTS businesses_strategy ON businesses(discovery_strategy_id,discovered_at DESC);
-- Preserve existing profile.pricing, minBudget and payment preferences as legacy owner data.
-- Do not infer verified locations or currencies for historical leads from search targets,
-- domains, phone prefixes, or unlabelled estimatedValue fields. Existing proposals stay intact.
