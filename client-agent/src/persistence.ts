import { z } from "zod";
import { profileSchema, settingsSchema } from "./config.js";
import { activity, type Database } from "./db.js";

export function mergeFields(current: any, patch: any): any {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Invalid field");
    next[key] = mergeFields(current?.[key], value);
  }
  return next;
}
export async function saveConfiguration(db: Database, table: "settings" | "profile", raw: unknown) {
  const patch = z.record(z.string(), z.unknown()).parse(raw);
  const expected=patch._expected;
  delete patch._expected;
  return db.transaction(async tx => {
    const row = (await tx.query(`SELECT value FROM ${table} WHERE id=true FOR UPDATE`)).rows[0];
    if (!row) throw new Error("Configuration row missing; run migrations");
    const schema = table === "settings" ? settingsSchema : profileSchema;
    const previous = schema.parse(row.value) as any;
    const matches=(actual:any,wanted:any):boolean=>{
      if(wanted && typeof wanted==="object" && !Array.isArray(wanted))return Object.entries(wanted).every(([key,value])=>matches(actual?.[key],value));
      return JSON.stringify(actual)===JSON.stringify(wanted);
    };
    if(expected!==undefined&&!matches(previous,expected))throw Object.assign(new Error("An edited field changed in another window. Reload and review before saving."),{statusCode:409});
    const value = schema.parse(mergeFields(previous, patch)) as any;
    if (table === "settings") {
      if (JSON.stringify(value.operation) !== JSON.stringify(previous.operation))
        throw Object.assign(new Error("Use the dedicated operation controls to change live operation"), { statusCode: 409 });
      if (value.activated && !previous.activated)
        throw Object.assign(new Error("Use explicit activation control to enable outbound"), { statusCode: 400 });
      if (value.followupDays.some((x: number, i: number) => i > 0 && x <= value.followupDays[i - 1]))
        throw Object.assign(new Error("Follow-up days must be increasing"), { statusCode: 400 });
    }
    await tx.query(`UPDATE ${table} SET value=$1,updated_at=now() WHERE id=true`, [JSON.stringify(value)]);
    await activity(tx, "settings", `${table} fields saved by owner`);
    return value;
  });
}
