import { hostname } from "node:os";
import { readFile } from "node:fs/promises";
import type { Config } from "./config.js";
import type { Db, Database } from "./db.js";
import { activity } from "./db.js";
import { hash } from "./security.js";
import { notify } from "./notifications.js";

export function workerIdentity(c: Config) {
  return {
    service:
      c.integrations.RENDER_SERVICE_ID ?? `app:${hash(new URL(c.APP_URL).origin).slice(0, 20)}`,
    instance:
      c.integrations.RENDER_INSTANCE_ID ??
      c.integrations.AGENT_CONTAINER_BOOT_ID ??
      `local:${hostname()}`,
    deployment:
      c.integrations.RENDER_GIT_COMMIT ??
      c.integrations.AGENT_CONTAINER_BOOT_ID ??
      "local-development",
    restarts: Math.max(0, Number(c.integrations.AGENT_RESTART_COUNT ?? 0)),
  };
}
export async function workerIncident(
  db: Db,
  c: Config,
  id: string,
  workerId: string,
  kind: string,
  message: string,
  recovered = false,
) {
  const identity = workerIdentity(c);
  const inserted = await db.query(
    "INSERT INTO worker_incidents(id,worker_id,service_key,instance_key,kind,message) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id",
    [id, workerId, identity.service, identity.instance, kind, message],
  );
  const notificationsEnabled = c.integrations.WORKER_NOTIFICATIONS !== "false";
  if (inserted.rows.length && notificationsEnabled) {
    await notify(db, c, {
      type: "worker_failure",
      text: `${message} Open Settings → Diagnostics for details.`,
      key: `worker-failure:${id}`,
    });
    await db.query("UPDATE worker_incidents SET failure_notified_at=now() WHERE id=$1", [id]);
  }
  if (recovered) {
    const changed = await db.query(
      "UPDATE worker_incidents SET recovered_at=COALESCE(recovered_at,now()),recovery_notified_at=now() WHERE id=$1 AND recovery_notified_at IS NULL RETURNING id",
      [id],
    );
    if (changed.rows.length && notificationsEnabled)
      await notify(db, c, {
        type: "worker_recovery",
        text: "Background worker recovered and its database heartbeat is healthy. Jobs follow the current operating mode; ambiguous outbound submissions remain held for review.",
        key: `worker-recovery:${id}`,
      });
  }
}
export async function registerWorker(db: Database, c: Config, id: string) {
  const identity = workerIdentity(c);
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `worker-register:${identity.service}:${identity.instance}`,
    ]);
    const previous = (
      await tx.query(
        "SELECT id,status FROM worker_health WHERE service_key=$1 AND instance_key=$2 AND status IN ('starting','running','draining','failed','degraded') ORDER BY started_at DESC",
        [identity.service, identity.instance],
      )
    ).rows;
    for (const row of previous) {
      await tx.query(
        "UPDATE worker_health SET status='retired',stopped_at=now(),active_jobs=0 WHERE id=$1",
        [row.id],
      );
      if (identity.restarts > 0 && row.status !== "draining")
        await workerIncident(
          tx,
          c,
          `restart:${identity.instance}:${identity.restarts}`,
          id,
          "process_restart",
          "The process supervisor observed an unexpected agent process exit and restarted it.",
          true,
        );
    }
    const reason = c.integrations.AGENT_RESTART_REASON;
    if (identity.restarts > 0 && reason && !["initial_start", "SIGTERM", "exit_0"].includes(reason))
      await workerIncident(
        tx,
        c,
        `restart:${identity.instance}:${identity.restarts}`,
        id,
        "process_restart",
        "The process supervisor observed an unexpected agent process exit and restarted it.",
        true,
      );
    await tx.query(
      "INSERT INTO worker_health(id,heartbeat,service_key,instance_key,deployment_key,status,restart_count,rss_bytes) VALUES($1,now(),$2,$3,$4,'running',$5,$6)",
      [
        id,
        identity.service,
        identity.instance,
        identity.deployment,
        identity.restarts,
        process.memoryUsage().rss,
      ],
    );
    await activity(tx, "supervisor", "Worker registered", null, {
      workerId: id,
      service: identity.service,
      instance: identity.instance,
      deployment: identity.deployment,
      restarts: identity.restarts,
    });
  });
}
export async function monitorWorkers(db: Database, c: Config) {
  const identity = workerIdentity(c);
  const expected = Math.max(1, Math.min(4, Number(c.integrations.WORKER_EXPECTED_INSTANCES ?? 1)));
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `worker-monitor:${identity.service}`,
    ]);
    // Legacy rows have no deployment identity; retain them as retired history without an alert.
    await tx.query(
      "UPDATE worker_health SET status='retired',stopped_at=now() WHERE status='legacy' AND heartbeat<now()-interval '5 minutes'",
    );
    const stale = (
      await tx.query(
        "SELECT * FROM worker_health WHERE service_key=$1 AND status IN ('running','starting','degraded') AND heartbeat<now()-interval '180 seconds' FOR UPDATE",
        [identity.service],
      )
    ).rows;
    for (const row of stale) {
      const replacement =
        (
          await tx.query(
            "SELECT id FROM worker_health WHERE service_key=$1 AND instance_key<>$2 AND status='running' AND heartbeat>now()-interval '90 seconds' AND started_at>$3 LIMIT 1",
            [identity.service, row.instance_key, row.started_at],
          )
        ).rows.length > 0;
      if (expected === 1 && replacement) {
        await tx.query(
          "UPDATE worker_health SET status='retired',stopped_at=now(),active_jobs=0 WHERE id=$1",
          [row.id],
        );
        await activity(tx, "supervisor", "Retired worker replaced by healthy instance", null, {
          workerId: row.id,
        });
      } else {
        await tx.query(
          "UPDATE worker_health SET status='failed',last_error='Heartbeat lease expired for an expected active worker',last_error_at=now() WHERE id=$1",
          [row.id],
        );
        await workerIncident(
          tx,
          c,
          `heartbeat:${row.id}`,
          row.id,
          "heartbeat_expired",
          "An expected active worker missed its heartbeat lease.",
        );
      }
    }
  });
}
export async function memoryStatus() {
  const read = async (name: string) =>
    readFile(`/sys/fs/cgroup/${name}`, "utf8")
      .then((s) => s.trim())
      .catch(() => null);
  const [current, peak, limit, events] = await Promise.all([
    read("memory.current"),
    read("memory.peak"),
    read("memory.max"),
    read("memory.events"),
  ]);
  return {
    nodeRssBytes: process.memoryUsage().rss,
    containerBytes: current && /^\d+$/.test(current) ? Number(current) : null,
    containerPeakBytes: peak && /^\d+$/.test(peak) ? Number(peak) : null,
    containerLimitBytes: limit && /^\d+$/.test(limit) ? Number(limit) : null,
    oomEvents: events
      ? Object.fromEntries(
          events.split("\n").map((line) => {
            const [k, v] = line.split(" ");
            return [k, Number(v)];
          }),
        )
      : null,
  };
}
export async function workerDiagnostics(db: Database, c: Config) {
  const identity = workerIdentity(c);
  let supervisor: any = null;
  try {
    supervisor = JSON.parse(await readFile("/tmp/kodarai-runtime-status.json", "utf8"));
  } catch {}
  return {
    service: identity.service,
    instance: identity.instance,
    deployment: identity.deployment,
    workers: (
      await db.query(
        "SELECT id,service_key,instance_key,deployment_key,status,heartbeat,started_at,stopped_at,last_progress_at,active_jobs,restart_count,last_error,last_error_at,error_count,rss_bytes,(status='running' AND heartbeat>now()-interval '90 seconds') AS healthy FROM worker_health ORDER BY heartbeat DESC LIMIT 30",
      )
    ).rows,
    activeJobs: (
      await db.query(
        "SELECT id,kind,owner,attempts,lease_until,created_at FROM jobs WHERE state='running' ORDER BY created_at LIMIT 30",
      )
    ).rows,
    incidents: (
      await db.query(
        "SELECT id,kind,message,started_at,recovered_at FROM worker_incidents WHERE service_key=$1 ORDER BY started_at DESC LIMIT 20",
        [identity.service],
      )
    ).rows,
    recentErrors: (
      await db.query(
        "SELECT id,kind,last_error,run_at,state FROM jobs WHERE last_error IS NOT NULL AND state IN ('dead','pending') ORDER BY created_at DESC LIMIT 20",
      )
    ).rows,
    ambiguousSubmissions: (
      await db.query(
        "SELECT id,channel,provider,status,blocked_reason FROM messages WHERE status='uncertain' ORDER BY created_at DESC LIMIT 30",
      )
    ).rows,
    memory: await memoryStatus(),
    supervisor,
    concurrency: Math.max(1, Math.min(2, Number(c.integrations.WORKER_CONCURRENCY ?? 1))),
    note: "Retired/draining workers are not failures. Render suspension stops all in-container monitors; a new healthy instance retires replaced instances. Only observed process exits, database outages, or an expected active worker missing its lease create incidents.",
  };
}
