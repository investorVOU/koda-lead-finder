import { connect } from "./db.js";
import { loadConfig } from "./config.js";
import { workerIdentity } from "./worker-health.js";
const c = loadConfig();
const db = connect(c.DATABASE_URL);
try {
  const r = await db.query(
    "SELECT 1 FROM worker_health WHERE service_key=$1 AND status='running' AND heartbeat>now()-interval '90 seconds' LIMIT 1",
    [workerIdentity(c).service],
  );
  process.exitCode = r.rows.length ? 0 : 1;
} finally {
  await db.close();
}
