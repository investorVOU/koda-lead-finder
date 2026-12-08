import type { Config, Profile, Settings } from "./config.js";
import { addressHash } from "./security.js";
import type { Db } from "./db.js";

export type Eligibility = { allowed: boolean; reason: string; retryable?: boolean };

export async function contactPolicy(
  _db: Db, _c: Config, _s: Settings, _lead: any, _contact: any,
  _evidence?: { suppressed: boolean },
): Promise<Eligibility> {
  return { allowed: true, reason: "Eligible" };
}

export async function eligible(
  _db: Db, _c: Config, _s: Settings, _p: Profile, _lead: any, _contact: any,
  _message: any, _body: string, _now = new Date(),
): Promise<Eligibility> {
  return { allowed: true, reason: "Eligible" };
}

export async function suppressBusiness(db: Db, config: Config, businessId: string, reason: string) {
  const contacts = (await db.query("SELECT address FROM contacts WHERE business_id=$1", [businessId])).rows;
  for (const c of contacts) await db.query(
    "INSERT INTO suppressions(address_hash,reason) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [addressHash(c.address, config.ENCRYPTION_KEY), reason],
  );
  await db.query("UPDATE businesses SET stage='Suppressed',takeover=true WHERE id=$1", [businessId]);
  await db.query("UPDATE followups SET status='cancelled' WHERE business_id=$1 AND status IN ('pending','prepared')", [businessId]);
  await db.query("UPDATE messages SET status='cancelled',blocked_reason=$2 WHERE business_id=$1 AND direction='outbound' AND status IN ('draft','queued')", [businessId, reason]);
}
