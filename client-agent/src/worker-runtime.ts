import { randomUUID } from "node:crypto";
import type { Config } from "./config.js";
import { activity, settings, type Database } from "./db.js";
import { runOne, enqueue } from "./queue.js";
import { handlers, tick } from "./supervisor.js";
import { runtimeConfig } from "./runtime-config.js";
import { redact } from "./security.js";
import { DeferredJob } from "./ai.js";
import { registerWorker, workerIncident } from "./worker-health.js";

export function startWorker(
  db: Database,
  base: Config,
  options: { pollMs?: number; tickMs?: number; heartbeatMs?: number } = {},
) {
  const id = randomUUID();
  const concurrency = Math.max(1, Math.min(2, Number(base.integrations.WORKER_CONCURRENCY ?? 1)));
  if (!Number.isInteger(concurrency)) throw new Error("WORKER_CONCURRENCY must be 1 or 2");
  let stopping = false,
    running = true,
    registered = false,
    beating = false;
  let lastTick = 0,
    lastBeat = 0,
    lastProgress = Date.now();
  let issue:
    | { id: string; message: string; kind: "loop" | "heartbeat" | "database"; recorded?: boolean }
    | undefined;
  const active = new Map<number, string>();
  const wakes = new Set<() => void>();
  const failure = (error: unknown, kind: "loop" | "heartbeat" | "database") => {
    issue ??= { id: `runtime:${id}:${Date.now()}`, message: redact(error), kind };
  };
  const recordIssue = async (recovered: boolean) => {
    if (!issue) return;
    const current = issue;
    await workerIncident(
      db,
      base,
      current.id,
      id,
      "runtime_outage",
      "Worker database or loop operation failed and retried with backoff.",
      recovered,
    );
    if (!current.recorded) {
      await db.query(
        "UPDATE worker_health SET last_error=$2,last_error_at=now(),error_count=error_count+1 WHERE id=$1",
        [id, current.message],
      );
      current.recorded = true;
    }
    if (recovered && issue === current) {
      issue = undefined;
      await db.query("UPDATE worker_health SET status=$2 WHERE id=$1", [
        id,
        stopping ? "draining" : "running",
      ]);
    }
  };
  const beat = async () => {
    if (!registered || beating || !running) return;
    beating = true;
    try {
      const old = (await db.query("SELECT status FROM worker_health WHERE id=$1", [id])).rows[0];
      if (!old) await registerWorker(db, base, id);
      await db.query(
        "UPDATE worker_health SET heartbeat=now(),status=$2,active_jobs=$3,last_progress_at=$4,rss_bytes=$5 WHERE id=$1",
        [
          id,
          stopping ? "draining" : issue?.kind === "loop" ? "degraded" : "running",
          active.size,
          new Date(lastProgress),
          process.memoryUsage().rss,
        ],
      );
      lastBeat = Date.now();
      if (old?.status === "failed")
        await workerIncident(
          db,
          base,
          `heartbeat:${id}`,
          id,
          "heartbeat_expired",
          "An expected active worker missed its heartbeat lease.",
          true,
        );
      if (issue) await recordIssue(issue.kind !== "loop");
    } catch (error) {
      failure(error, "heartbeat");
    } finally {
      beating = false;
    }
  };
  const heartbeat = setInterval(() => void beat(), options.heartbeatMs ?? 20000);
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        wakes.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      wakes.add(finish);
    });
  const done = (async () => {
    try {
      while (!registered && !stopping) {
        try {
          await registerWorker(db, base, id);
          const state = await settings(db);
          if (!state.paused && !state.operation.emergencyStop && state.finder.scheduled && !state.finder.paused)
            await enqueue(db, "finder", {}, `finder-startup:${id}`);
          registered = true;
          lastBeat = Date.now();
        } catch (error) {
          failure(error, "database");
          if (!stopping) await wait(5000);
        }
      }
      const lane = async (index: number) => {
        while (!stopping) {
          try {
            const c = await runtimeConfig(db, base);
            if (index === 0 && Date.now() - lastTick >= (options.tickMs ?? 60000)) {
              await tick(db, c);
              lastTick = Date.now();
            }
            if (stopping) break;
            const operating = await settings(db);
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
                      "telegram-sync",
                      "telegram-command",
                    ].includes(kind)
                  )
                    throw new DeferredJob(30, "Agent paused");
                  await handlers(db, config)[kind](payload);
                },
              ]),
            );
            const worked = await runOne(db, fresh, id, {
              allowedKinds:
                operating.paused || operating.operation.emergencyStop
                  ? [
                      "event",
                      "conversation",
                      "gmail",
                      "notify",
                      "notifications",
                      "report",
                      "retention",
                      "telegram-sync",
                      "telegram-command",
                    ]
                  : undefined,
              claimed: (job) => {
                active.set(index, job.id);
                lastProgress = Date.now();
              },
              finished: () => {
                active.delete(index);
                lastProgress = Date.now();
              },
            });
            lastProgress = Date.now();
            if (issue) await recordIssue(true);
            if (!worked && !stopping) await wait(options.pollMs ?? 2000);
          } catch (error) {
            failure(error, "loop");
            console.error(redact(error));
            if (!stopping) await wait(5000);
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, (_, i) => lane(i)));
    } finally {
      running = false;
      clearInterval(heartbeat);
      if (registered)
        await db
          .query("UPDATE worker_health SET status=$2,stopped_at=now(),active_jobs=0 WHERE id=$1", [
            id,
            stopping ? "stopped" : "failed",
          ])
          .catch(() => {});
    }
  })();
  return {
    id,
    done,
    snapshot: () => ({
      id,
      running,
      registered,
      stopping,
      concurrency,
      activeJobs: [...active.values()],
      lastHeartbeat: lastBeat || null,
      lastProgress,
      recentError: issue?.message ?? null,
    }),
    async stop() {
      stopping = true;
      for (const wake of [...wakes]) wake();
      // Deregister before waiting for slow in-flight work; forced host termination cannot leave an active-looking worker.
      if (registered)
        await db
          .query("UPDATE worker_health SET status='draining',stopped_at=now() WHERE id=$1", [id])
          .catch(() => {});
      await done;
      await activity(db, "supervisor", "Worker drained gracefully", null, { workerId: id });
    },
  };
}
