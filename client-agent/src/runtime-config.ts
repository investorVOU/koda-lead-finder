import { AsyncLocalStorage } from "node:async_hooks";
import type { Config } from "./config.js";
import { settings, type Db } from "./db.js";
import { integrationRegistry } from "./integration-registry.js";
import { unseal } from "./security.js";

// No global mutable credential cache: concurrent requests receive isolated snapshots.
export async function runtimeConfig(db: Db, base: Config): Promise<Config> {
  const rows = (await db.query("SELECT id,enabled,encrypted_values FROM integration_configs")).rows;
  const e = { ...base.integrations };
  const s = await settings(db);
  for (const def of integrationRegistry) {
    const row = rows.find((x) => x.id === def.id);
    e[`INTEGRATION_${def.id.toUpperCase()}_ENABLED`] = row ? String(row.enabled) : undefined;
    const values: Record<string, string | null> = row
      ? JSON.parse(unseal(row.encrypted_values, base.ENCRYPTION_KEY))
      : {};
    for (const f of def.fields) {
      // Shared sender/gateway values belong to the selected email provider.
      if (
        ["EMAIL_FROM", "EMAIL_REPLY_TO", "INBOUND_WEBHOOK_SECRET"].includes(f.key) &&
        s.emailProvider !== def.id
      )
        continue;
      if (row && !row.enabled) e[f.key] = undefined;
      else if (Object.hasOwn(values, f.key)) e[f.key] = values[f.key] ?? undefined;
      else e[f.key] ??= f.default;
    }
  }
  const op = s.operation;
  const hardDisabled = base.integrations.OUTBOUND_HARD_DISABLED === "true";
  return {
    ...base,
    integrations: e,
    OUTBOUND_ENABLED:
      op.emergencyStop || hardDisabled
        ? "false"
        : op.overrideEnvironment
          ? op.outboundEnabled
            ? "true"
            : "false"
          : base.OUTBOUND_ENABLED,
    DRY_RUN:
      op.emergencyStop || hardDisabled
        ? "true"
        : op.overrideEnvironment
          ? op.dryRun
            ? "true"
            : "false"
          : base.DRY_RUN,
  };
}
export function requestConfig(base: Config) {
  const context = new AsyncLocalStorage<Config>();
  const config = new Proxy(base, {
    get: (_target, key) => Reflect.get(context.getStore() ?? base, key),
  });
  return { context, config };
}
