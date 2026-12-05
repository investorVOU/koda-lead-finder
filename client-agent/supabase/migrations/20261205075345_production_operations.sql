-- Additive, private operational configuration. Credentials never enter settings JSON.
CREATE TABLE IF NOT EXISTS client_agent.integration_configs (
  id text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
  encrypted_values text NOT NULL, revision integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'untested', last_success_at timestamptz,
  recent_errors jsonb NOT NULL DEFAULT '[]', webhook_verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS client_agent.operator_challenges (
  id text PRIMARY KEY, kind text NOT NULL, session_digest text NOT NULL,
  encrypted_payload text NOT NULL, expires_at timestamptz NOT NULL,
  consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS operator_challenges_expiry ON client_agent.operator_challenges(expires_at);
CREATE TABLE IF NOT EXISTS client_agent.operator_destinations (
  kind text PRIMARY KEY CHECK(kind IN ('email','whatsapp')), encrypted_address text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS client_agent.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, encrypted_text text NOT NULL,
  score numeric, dedupe_key text UNIQUE NOT NULL, status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS notification_pending ON client_agent.notification_deliveries(created_at) WHERE status='pending';
CREATE TABLE IF NOT EXISTS client_agent.manual_communications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES client_agent.businesses(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES client_agent.contacts(id) ON DELETE CASCADE,
  outcome text NOT NULL, encrypted_message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS client_agent.channel_costs (
  provider_id text PRIMARY KEY, channel text NOT NULL, currency text,
  amount numeric CHECK(amount IS NULL OR amount>=0), pricing jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE client_agent.integration_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_agent.operator_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_agent.operator_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_agent.notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_agent.manual_communications ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_agent.channel_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_agent.integration_configs,client_agent.operator_challenges,client_agent.operator_destinations,client_agent.notification_deliveries,client_agent.manual_communications,client_agent.channel_costs FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
 REVOKE ALL ON ALL TABLES IN SCHEMA client_agent FROM anon;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
 REVOKE ALL ON ALL TABLES IN SCHEMA client_agent FROM authenticated;
 END IF;
END $$;
