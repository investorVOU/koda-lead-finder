import { loadConfig } from "./config.js";
import { connect } from "./db.js";
import { startWorker } from "./worker-runtime.js";
const config = loadConfig();
const db = connect(config.DATABASE_URL);
const worker = startWorker(db, config);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => process.exit(1), 25000);
  deadline.unref();
  await worker.stop();
  await db.close();
  clearTimeout(deadline);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
