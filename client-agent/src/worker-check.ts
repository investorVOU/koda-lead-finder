import { connect } from "./db.js";
import { loadConfig } from "./config.js";
const db = connect(loadConfig().DATABASE_URL);
try {
  const r = await db.query(
    "SELECT 1 FROM worker_health WHERE heartbeat>now()-interval '90 seconds' LIMIT 1",
  );
  process.exitCode = r.rows.length ? 0 : 1;
} finally {
  await db.close();
}
