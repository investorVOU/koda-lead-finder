-- Preserve legacy records for diagnostics; do not reinterpret unscoped IDs as live failures.
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS service_key text NOT NULL DEFAULT 'legacy';
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS instance_key text NOT NULL DEFAULT 'legacy';
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS deployment_key text NOT NULL DEFAULT 'legacy';
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'legacy';
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS started_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS stopped_at timestamptz;
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS last_progress_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS active_jobs integer NOT NULL DEFAULT 0;
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS restart_count integer NOT NULL DEFAULT 0;
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS last_error_at timestamptz;
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS error_count integer NOT NULL DEFAULT 0;
ALTER TABLE client_agent.worker_health ADD COLUMN IF NOT EXISTS rss_bytes bigint;
CREATE INDEX IF NOT EXISTS worker_health_service ON client_agent.worker_health(service_key,status,heartbeat);
CREATE TABLE IF NOT EXISTS client_agent.worker_incidents (
 id text PRIMARY KEY,worker_id uuid,service_key text NOT NULL,instance_key text NOT NULL,
 kind text NOT NULL,message text NOT NULL,started_at timestamptz NOT NULL DEFAULT now(),
 recovered_at timestamptz,failure_notified_at timestamptz,recovery_notified_at timestamptz
);
ALTER TABLE client_agent.worker_incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_agent.worker_incidents FROM PUBLIC;
-- Historical heartbeat-only alerts cannot accurately describe a present incident.
UPDATE client_agent.notification_deliveries SET status='expired'
 WHERE kind='worker_failure' AND status='pending' AND created_at<now()-interval '15 minutes';
UPDATE client_agent.jobs SET state='done',finished_at=now(),last_error='Expired historical unscoped worker warning'
 WHERE kind='notify' AND state='pending' AND payload->>'type'='worker_failure' AND created_at<now()-interval '15 minutes';
