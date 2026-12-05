import { randomUUID } from "node:crypto";
import type { Config } from "./config.js";
import { activity, settings, type Database } from "./db.js";
import { runOne, enqueue } from "./queue.js";
import { handlers, tick } from "./supervisor.js";
import { runtimeConfig } from "./runtime-config.js";
import { redact } from "./security.js";
import { DeferredJob } from "./ai.js";

// One asynchronous job lane per process. No browser pool, busy loop or in-memory queue.
export function startWorker(
  db: Database,
  base: Config,
  options: { pollMs?: number; tickMs?: number } = {},
) {
  const id = randomUUID();
  let stopping = false;
  let wake: (() => void) | undefined;
  let lastTick = 0;
  let heartbeatError = false;
  const beat = async () => {
    await db.query(
      "INSERT INTO worker_health(id,heartbeat) VALUES($1,now()) ON CONFLICT(id) DO UPDATE SET heartbeat=now()",
      [id],
    );
  };
  const heartbeat = setInterval(() => {
    void beat().catch(() => {
      heartbeatError = true;
    });
  }, 20000);
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wake = undefined;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      };
    });
  const done = (async () => {
    try {
      while (!stopping) {
        try {
          await beat();
          const c = await runtimeConfig(db, base);
          if (Date.now() - lastTick >= (options.tickMs ?? 60000)) {
            await tick(db, c);
            lastTick = Date.now();
          }
          const fresh = Object.fromEntries(
            Object.keys(handlers(db, c)).map((kind) => [
              kind,
              async (payload: any) => {
                const config = await runtimeConfig(db, base);
                const state = await settings(db);
                if (
                  (state.paused || state.operation.emergencyStop) &&
                  ![
                    "event",
                    "conversation",
                    "gmail",
                    "notify",
                    "notifications",
                    "report",
                    "retention",
                  ].includes(kind)
                )
                  throw new DeferredJob(30, "Agent paused");
                await handlers(db, config)[kind](payload);
              },
            ]),
          );
          const worked = await runOne(db, fresh, id);
          if (heartbeatError) {
            await enqueue(
              db,
              "notify",
              {
                type: "worker_failure",
                text: "Worker heartbeat recovered after a database error.",
              },
              `worker-heartbeat:${id}`,
            );
            heartbeatError = false;
          }
          if (!worked && !stopping) await wait(options.pollMs ?? 2000);
        } catch (error) {
          console.error(redact(error));
          await enqueue(
            db,
            "notify",
            {
              type: "worker_failure",
              text: "Background worker encountered an error and is retrying. Check worker health and jobs.",
            },
            `worker-error:${Math.floor(Date.now() / 3600000)}`,
          ).catch(() => {});
          if (!stopping) await wait(5000);
        }
      }
    } finally {
      clearInterval(heartbeat);
      await db.query("DELETE FROM worker_health WHERE id=$1", [id]).catch(() => {});
    }
  })();
  return {
    id,
    done,
    async stop() {
      stopping = true;
      wake?.();
      await done;
      await activity(db, "supervisor", "Worker drained gracefully");
    },
  };
}
