import { loadConfig } from "./config.js";
import { connect } from "./db.js";
import { buildApp } from "./app.js";
const config = loadConfig();
const db = connect(config.DATABASE_URL);
const app = await buildApp(db, config);
await app.listen({ host: config.HOST, port: config.PORT });
console.log(`Private client-agent listening on port ${config.PORT}`);
async function stop() {
  await app.close();
  await db.close();
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
