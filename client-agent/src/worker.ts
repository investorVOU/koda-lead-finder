import { randomUUID } from "node:crypto";
import { loadConfig } from "./config.js";
import { connect } from "./db.js";
import { runOne } from "./queue.js";
import { handlers, tick } from "./supervisor.js";
import { redact } from "./security.js";

const config = loadConfig();
const db = connect(config.DATABASE_URL);
const id = randomUUID();
let stopped = false;
let lastTick = 0;
process.on("SIGTERM", () => {
  stopped = true;
});
process.on("SIGINT", () => {
  stopped = true;
});
const beat = setInterval(() => {
  void db
    .query(
      "INSERT INTO worker_health(id,heartbeat) VALUES($1,now()) ON CONFLICT(id) DO UPDATE SET heartbeat=now()",
      [id],
    )
    .catch(() => {});
}, 20000);
try {
  while (!stopped) {
    try {
      await db.query(
        "INSERT INTO worker_health(id,heartbeat) VALUES($1,now()) ON CONFLICT(id) DO UPDATE SET heartbeat=now()",
        [id],
      );
      if (Date.now() - lastTick > 60000) {
        await tick(db, config);
        lastTick = Date.now();
      }
      const worked = await runOne(db, handlers(db, config), id);
      if (!worked) await new Promise((r) => setTimeout(r, 2000));
    } catch (e) {
      console.error(redact(e));
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
} finally {
  clearInterval(beat);
  await db.query("DELETE FROM worker_health WHERE id=$1", [id]).catch(() => {});
  await db.close();
}
