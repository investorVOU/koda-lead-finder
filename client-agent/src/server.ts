import { loadConfig } from "./config.js";
import { connect } from "./db.js";
import { buildApp } from "./app.js";
import { startWorker } from "./worker-runtime.js";
import { startSelfCheck } from "./self-check.js";
const config = loadConfig();
const db = connect(config.DATABASE_URL);
const app = await buildApp(db, config);
await app.listen({ host: config.HOST, port: config.PORT });
console.log(`Private client-agent listening on port ${config.PORT}`);
const worker = config.integrations.INTEGRATED_WORKER === "false" ? undefined : startWorker(db, config);
const stopSelfCheck = startSelfCheck(db, config);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  stopSelfCheck();
  const deadline = setTimeout(() => process.exit(1), 25000);
  deadline.unref();
  await Promise.all([app.close(), worker?.stop()]);
  await db.close();
  clearTimeout(deadline);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
