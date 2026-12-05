// Local UI verification only. Empty, ephemeral database; no production credentials or sends.
import { testDb, testConfig } from "../tests/helpers.js";
import { buildApp } from "../src/app.js";
const db = await testDb();
const app = await buildApp(db, testConfig, true);
await app.listen({ host: "127.0.0.1", port: 4310 });
console.log("UI test server: http://localhost:4310 (ephemeral, outbound disabled)");
async function stop() {
  await app.close();
  await db.close();
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
