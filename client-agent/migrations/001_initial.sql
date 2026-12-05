CREATE SCHEMA IF NOT EXISTS client_agent;
REVOKE ALL ON SCHEMA client_agent FROM PUBLIC;
SET search_path TO client_agent, public;

CREATE TABLE IF NOT EXISTS settings (id boolean PRIMARY KEY DEFAULT true CHECK (id), value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS profile (id boolean PRIMARY KEY DEFAULT true CHECK (id), value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions (digest text PRIMARY KEY, csrf text NOT NULL, expires_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS businesses (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, domain text, website text,
 country text NOT NULL, city text NOT NULL DEFAULT '', industry text NOT NULL DEFAULT '',
 timezone text, description text NOT NULL DEFAULT '', source text NOT NULL, source_url text NOT NULL,
 source_attribution text NOT NULL DEFAULT '', discovered_at timestamptz NOT NULL DEFAULT now(),
 source_expires_at timestamptz, stage text NOT NULL DEFAULT 'Discovered', score integer NOT NULL DEFAULT 0 CHECK(score BETWEEN 0 AND 100),
 score_reasons jsonb NOT NULL DEFAULT '[]', opportunity jsonb NOT NULL DEFAULT '{}',
 notes text NOT NULL DEFAULT '', takeover boolean NOT NULL DEFAULT false, last_inbound_at timestamptz,
 contacted_channel text CHECK(contacted_channel IN ('email','whatsapp')), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS businesses_score ON businesses(score DESC,discovered_at DESC);
CREATE INDEX IF NOT EXISTS businesses_stage ON businesses(stage);
CREATE TABLE IF NOT EXISTS identifiers (kind text NOT NULL, value text NOT NULL, business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE, PRIMARY KEY(kind,value));
CREATE INDEX IF NOT EXISTS identifiers_business ON identifiers(business_id);
CREATE TABLE IF NOT EXISTS contacts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE,
 channel text NOT NULL CHECK(channel IN ('email','whatsapp','phone','social')), address text NOT NULL,
 source_url text NOT NULL, public_business boolean NOT NULL DEFAULT false, last_inbound_at timestamptz,
 UNIQUE(channel,address)
);
CREATE INDEX IF NOT EXISTS contacts_business ON contacts(business_id);
CREATE TABLE IF NOT EXISTS consent (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_id uuid NOT NULL REFERENCES contacts ON DELETE CASCADE,
 basis text NOT NULL CHECK(basis IN ('explicit_opt_in','reviewed_business_contact','revoked')),
 evidence text NOT NULL, evidence_url text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz
);
CREATE INDEX IF NOT EXISTS consent_contact ON consent(contact_id,recorded_at DESC);
-- Suppression is deliberately independent of deletable businesses and stores keyed hashes only.
CREATE TABLE IF NOT EXISTS suppressions (address_hash text PRIMARY KEY, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS audits (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE,
 source_url text NOT NULL, findings jsonb NOT NULL, metrics jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audits_business ON audits(business_id,created_at DESC);
CREATE TABLE IF NOT EXISTS signals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE,
 kind text NOT NULL, evidence text NOT NULL, source_url text NOT NULL, published_at timestamptz,
 verified boolean NOT NULL DEFAULT false, discovered_at timestamptz NOT NULL DEFAULT now(), UNIQUE(business_id,source_url,kind)
);
CREATE TABLE IF NOT EXISTS messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE,
 contact_id uuid NOT NULL REFERENCES contacts ON DELETE CASCADE,
 channel text NOT NULL CHECK(channel IN ('email','whatsapp')), direction text NOT NULL CHECK(direction IN ('inbound','outbound')),
 kind text NOT NULL DEFAULT 'initial', subject text NOT NULL DEFAULT '', body text NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','queued','sending','sent','received','failed','uncertain','cancelled')),
 provider text, provider_id text, rfc_message_id text, thread_id text, in_reply_to text,
 classification text, approved_at timestamptz, approved_hash text, blocked_reason text,
 template jsonb, media jsonb, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
 UNIQUE(provider,provider_id)
);
CREATE INDEX IF NOT EXISTS messages_business ON messages(business_id,created_at DESC);
CREATE INDEX IF NOT EXISTS messages_sent ON messages(sent_at) WHERE direction='outbound';
CREATE TABLE IF NOT EXISTS followups (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE,
 contact_id uuid NOT NULL REFERENCES contacts ON DELETE CASCADE, initial_id uuid NOT NULL REFERENCES messages ON DELETE CASCADE,
 step integer NOT NULL CHECK(step BETWEEN 1 AND 3), due_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'pending', message_id uuid REFERENCES messages ON DELETE SET NULL,
 UNIQUE(initial_id,step)
);
CREATE INDEX IF NOT EXISTS followups_due ON followups(due_at) WHERE status='pending';
CREATE TABLE IF NOT EXISTS proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE,
 content jsonb NOT NULL, binding boolean NOT NULL DEFAULT false, approved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS meetings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE, starts_at timestamptz NOT NULL, url text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS clients (business_id uuid PRIMARY KEY REFERENCES businesses ON DELETE CASCADE, acquired_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS revenue (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses ON DELETE CASCADE, amount numeric(14,2) NOT NULL CHECK(amount>0), currency text NOT NULL CHECK(length(currency)=3), reference text NOT NULL UNIQUE, received_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS activity (id bigserial PRIMARY KEY, agent text NOT NULL, action text NOT NULL, business_id uuid REFERENCES businesses ON DELETE SET NULL, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS activity_recent ON activity(created_at DESC);
CREATE TABLE IF NOT EXISTS jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
 dedupe_key text NOT NULL UNIQUE, state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','done','dead')),
 run_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 5,
 owner text, lease_until timestamptz, last_error text, created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs(run_at) WHERE state='pending';
CREATE INDEX IF NOT EXISTS jobs_lease ON jobs(lease_until) WHERE state='running';
CREATE TABLE IF NOT EXISTS usage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, provider text NOT NULL,
 model text, input_tokens integer NOT NULL DEFAULT 0, output_tokens integer NOT NULL DEFAULT 0,
 cost numeric(14,6) NOT NULL DEFAULT 0, estimated boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_date ON usage(kind,created_at);
CREATE TABLE IF NOT EXISTS budgets (day date NOT NULL, kind text NOT NULL, amount numeric(14,6) NOT NULL DEFAULT 0, PRIMARY KEY(day,kind));
CREATE TABLE IF NOT EXISTS provider_events (
 id text PRIMARY KEY, provider text NOT NULL, kind text NOT NULL, provider_id text,
 payload text NOT NULL, processed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_events_health ON provider_events(provider,kind,created_at);
CREATE TABLE IF NOT EXISTS worker_health (id text PRIMARY KEY, heartbeat timestamptz NOT NULL DEFAULT now(), current_job uuid);
CREATE TABLE IF NOT EXISTS cursors (key text PRIMARY KEY, value jsonb NOT NULL);

-- No browser-facing database permissions, even if deployed in a Supabase project.
DO $$ DECLARE t record; r text; BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='client_agent' LOOP
   EXECUTE format('ALTER TABLE client_agent.%I ENABLE ROW LEVEL SECURITY',t.tablename);
 END LOOP;
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
     EXECUTE format('REVOKE ALL ON SCHEMA client_agent FROM %I',r);
     EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA client_agent FROM %I',r);
     EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA client_agent FROM %I',r);
   END IF;
 END LOOP;
END $$;
