import type { Config } from "./config.js";
import { settings, type Database, type Db } from "./db.js";
import { seal, unseal, hash } from "./security.js";
import { telegram } from "./providers.js";
export async function notify(
  db: Db,
  c: Config,
  input: { type?: string; text: string; score?: number; key?: string },
) {
  const type = input.type ?? "agent_error";
  const s = await settings(db);
  if (
    !s.notifications.enabled ||
    s.notifications.events[type] === false ||
    (type === "high_quality_lead" && (input.score ?? 0) < s.notifications.minLeadScore)
  )
    return;
  await db.query(
    "INSERT INTO notification_deliveries(kind,encrypted_text,score,dedupe_key) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [
      type,
      seal(input.text.slice(0, 1500), c.ENCRYPTION_KEY),
      input.score ?? null,
      input.key ?? `${type}:${hash(input.text)}:${new Date().toISOString().slice(0, 10)}`,
    ],
  );
}
export async function flushNotifications(db: Database, c: Config) {
  const s = await settings(db);
  if (
    !s.notifications.enabled ||
    !c.integrations.TELEGRAM_BOT_TOKEN ||
    !c.integrations.TELEGRAM_CHAT_ID
  )
    return;
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(9012034)");
    await tx.query(
      "UPDATE notification_deliveries SET status='expired' WHERE status='pending' AND kind IN ('worker_failure','worker_recovery') AND created_at<now()-interval '15 minutes'",
    );
    const cursor = (await tx.query("SELECT value FROM cursors WHERE key='notification-last'"))
      .rows[0]?.value;
    if (cursor?.at && Date.now() - Number(cursor.at) < s.notifications.frequencyMinutes * 60000)
      return;
    const rows = (
      await tx.query(
        "SELECT * FROM notification_deliveries WHERE status='pending' ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED",
      )
    ).rows;
    if (!rows.length) return;
    const eligible = rows.filter(
      (r) =>
        s.notifications.events[r.kind] !== false &&
        (r.kind !== "high_quality_lead" || Number(r.score) >= s.notifications.minLeadScore),
    );
    const sent: string[] = [];
    let text = "";
    for (const r of eligible) {
      const line = `[${r.kind}] ${unseal(r.encrypted_text, c.ENCRYPTION_KEY)}\n\n`;
      if (text.length + line.length > 3800) break;
      text += line;
      sent.push(r.id);
    }
    if (text) await telegram(c, text);
    for (const r of rows.filter((r) => !eligible.includes(r)))
      await tx.query("UPDATE notification_deliveries SET status='disabled' WHERE id=$1", [r.id]);
    if (sent.length) {
      await tx.query(
        "UPDATE notification_deliveries SET status='delivered',delivered_at=now() WHERE id=ANY($1::uuid[])",
        [sent],
      );
      await tx.query(
        "INSERT INTO cursors(key,value) VALUES('notification-last',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
        [JSON.stringify({ at: Date.now() })],
      );
    }
  });
}
