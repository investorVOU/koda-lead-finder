import { randomUUID } from "node:crypto";
import type { Database, Db } from "./db.js";
import { activity } from "./db.js";
import { redact } from "./security.js";
import { DeferredJob } from "./ai.js";

export async function enqueue(
  db: Db,
  kind: string,
  payload: object,
  key: string,
  runAt = new Date(),
) {
  await db.query(
    "INSERT INTO jobs(kind,payload,dedupe_key,run_at) VALUES($1,$2,$3,$4) ON CONFLICT(dedupe_key) DO NOTHING",
    [kind, JSON.stringify(payload), key, runAt],
  );
}
export type Job = {
  id: string;
  kind: string;
  payload: any;
  attempts: number;
  owner: string;
  max_attempts: number;
};
export async function recover(db: Db) {
  // An interrupted non-idempotent provider call must never be automatically re-sent.
  await db.query(`UPDATE messages SET status='uncertain',blocked_reason='Interrupted provider submission; reconcile manually' WHERE status='sending' AND EXISTS
    (SELECT 1 FROM jobs WHERE state='running' AND lease_until<now() AND payload->>'messageId'=messages.id::text)`);
  await db.query(
    `UPDATE jobs j SET state=CASE WHEN (j.kind='send' AND EXISTS(SELECT 1 FROM messages m WHERE m.id::text=j.payload->>'messageId' AND m.status IN ('sending','uncertain'))) OR attempts>=max_attempts THEN 'dead' ELSE 'pending' END,
    last_error=CASE WHEN j.kind='send' AND EXISTS(SELECT 1 FROM messages m WHERE m.id::text=j.payload->>'messageId' AND m.status='uncertain') THEN 'Ambiguous outbound submission; manual reconciliation required' ELSE last_error END,
    owner=NULL,lease_until=NULL WHERE state='running' AND lease_until<now()`,
  );
}
export async function claim(db: Db, owner: string, allowedKinds?: string[]): Promise<Job | undefined> {
  return (
    await db.query<Job>(
      `UPDATE jobs SET state='running',owner=$1,lease_until=now()+interval '120 seconds',attempts=attempts+1
    WHERE id=(SELECT id FROM jobs WHERE state='pending' AND run_at<=now() AND ($2::text[] IS NULL OR kind=ANY($2)) ORDER BY CASE WHEN kind IN ('event','conversation','telegram-command','telegram-sync','notify','notifications') THEN 0 WHEN kind IN ('finder','discover') THEN 1 WHEN kind IN ('find-email','directory-discovery','validate-email','research','qualify','verify-location') THEN 2 ELSE 3 END,run_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
      [owner, allowedKinds ?? null],
    )
  ).rows[0];
}
export async function runOne(
  db: Database,
  handlers: Record<string, (payload: any) => Promise<void>>,
  owner: string = randomUUID(),
  hooks?: { claimed: (job: Job) => void; finished: () => void; allowedKinds?: string[] },
) {
  await recover(db);
  const job = await claim(db, owner, hooks?.allowedKinds);
  if (!job) return false;
  hooks?.claimed(job);
  const heartbeat = setInterval(() => {
    void db
      .query(
        "UPDATE jobs SET lease_until=now()+interval '120 seconds' WHERE id=$1 AND owner=$2 AND state='running'",
        [job.id, owner],
      )
      .catch(() => {});
  }, 20000);
  try {
    if (!handlers[job.kind]) throw new Error("Unknown job handler");
    await handlers[job.kind](job.payload);
    await db.query(
      "UPDATE jobs SET state='done',finished_at=now(),lease_until=NULL WHERE id=$1 AND owner=$2",
      [job.id, owner],
    );
  } catch (e) {
    if (e instanceof DeferredJob) {
      await db.query(
        "UPDATE jobs SET state='pending',attempts=GREATEST(0,attempts-1),run_at=now()+($3::integer*interval '1 second'),last_error='Provider capacity deferred',lease_until=NULL WHERE id=$1 AND owner=$2",
        [job.id, owner, e.delaySeconds],
      );
      return true;
    }
    await db.query(
      `UPDATE jobs SET state=CASE WHEN attempts>=max_attempts THEN 'dead' ELSE 'pending' END,
      run_at=now()+($3::integer*interval '1 second'),last_error=$4,lease_until=NULL WHERE id=$1 AND owner=$2`,
      [job.id, owner, Math.min(3600, 2 ** job.attempts * 15), redact(e)],
    );
    await activity(
      db,
      "supervisor",
      job.attempts >= job.max_attempts ? "Job moved to dead-letter queue" : "Job retry scheduled",
      null,
      { kind: job.kind },
    );
  } finally {
    clearInterval(heartbeat);
    hooks?.finished();
  }
  return true;
}
