CREATE TABLE IF NOT EXISTS client_agent.contact_scrapes (
 business_id uuid PRIMARY KEY REFERENCES client_agent.businesses ON DELETE CASCADE,
 state text NOT NULL DEFAULT 'pending', pages integer NOT NULL DEFAULT 0,
 contacts integer NOT NULL DEFAULT 0, reason text NOT NULL DEFAULT '',
 current_url text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS client_agent.contact_evidence (
 contact_id uuid NOT NULL REFERENCES client_agent.contacts ON DELETE CASCADE,
 source_url text NOT NULL, method text NOT NULL, discovered_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(contact_id,source_url)
);
ALTER TABLE client_agent.contacts DROP CONSTRAINT IF EXISTS contacts_channel_check;
ALTER TABLE client_agent.contacts ADD CONSTRAINT contacts_channel_check CHECK(channel IN ('email','whatsapp','phone','social','contact_form'));
ALTER TABLE client_agent.businesses ADD COLUMN IF NOT EXISTS website_status text NOT NULL DEFAULT 'candidate';
ALTER TABLE client_agent.businesses ADD COLUMN IF NOT EXISTS website_evidence_url text;
ALTER TABLE client_agent.contact_scrapes ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_agent.contact_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_agent.contact_scrapes,client_agent.contact_evidence FROM PUBLIC;
