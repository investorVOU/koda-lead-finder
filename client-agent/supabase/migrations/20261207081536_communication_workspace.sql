SET search_path=client_agent,public;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS mode text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS read_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivery_status text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS external_opened_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS cc jsonb NOT NULL DEFAULT '[]';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS bcc jsonb NOT NULL DEFAULT '[]';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS encrypted_attachments text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;
ALTER TABLE signals ADD COLUMN IF NOT EXISTS requested_service text NOT NULL DEFAULT '';
ALTER TABLE signals ADD COLUMN IF NOT EXISTS invited_channel text;
ALTER TABLE signals ADD COLUMN IF NOT EXISTS evidence_type text NOT NULL DEFAULT 'buying_intent';
ALTER TABLE signals ADD COLUMN IF NOT EXISTS confidence numeric NOT NULL DEFAULT 0;
ALTER TABLE signals ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pending';
ALTER TABLE signals ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE signals ADD COLUMN IF NOT EXISTS encrypted_evidence text;
-- Preserve every distinct quotation on a page, rather than one quotation per kind.
ALTER TABLE signals DROP CONSTRAINT IF EXISTS signals_business_id_source_url_kind_key;
CREATE UNIQUE INDEX IF NOT EXISTS signals_source_quotation ON signals(business_id,source_url,kind,md5(evidence));
CREATE INDEX IF NOT EXISTS signals_active_requests ON signals(business_id,published_at DESC) WHERE review_status<>'rejected';
CREATE INDEX IF NOT EXISTS messages_workspace ON messages(channel,created_at DESC);
CREATE TABLE IF NOT EXISTS message_templates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, channel text NOT NULL CHECK(channel IN ('email','whatsapp')),
 subject text NOT NULL DEFAULT '', encrypted_body text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS form_drafts (
 key text PRIMARY KEY, encrypted_value text NOT NULL, revision integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE message_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON message_templates,form_drafts FROM PUBLIC;
