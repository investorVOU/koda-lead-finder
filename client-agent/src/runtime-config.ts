import { AsyncLocalStorage } from "node:async_hooks";
import type { Config } from "./config.js";
import { settings, type Db } from "./db.js";
import { integrationRegistry } from "./integration-registry.js";
import { unseal } from "./security.js";
import { emailField, legacyEmailOwner, isEmailProvider, type EmailProvider } from "./email-identity.js";

// No global mutable credential cache: concurrent requests receive isolated snapshots.
export async function runtimeConfig(db: Db, base: Config, emailProvider?: EmailProvider): Promise<Config> {
  const rows = (await db.query("SELECT id,enabled,encrypted_values FROM integration_configs")).rows;
  const e = { ...base.integrations };
  const s = await settings(db);
  const owner = await legacyEmailOwner(db, s.emailProvider);
  const active = emailProvider ?? s.emailProvider;
  e.EMAIL_LEGACY_PROVIDER = owner;
  for (const def of integrationRegistry) {
    const row = rows.find((x) => x.id === def.id);
    e[`INTEGRATION_${def.id.toUpperCase()}_ENABLED`] = row ? String(row.enabled) : undefined;
    const values: Record<string, string | null> = row
      ? JSON.parse(unseal(row.encrypted_values, base.ENCRYPTION_KEY))
      : {};
    for (const f of def.fields) {
      if (isEmailProvider(def.id) && f.key.startsWith(`${def.id.toUpperCase()}_`) && /_(FROM|REPLY_TO|INBOUND_WEBHOOK_SECRET)$/.test(f.key)) {
        e[f.key] = row && !row.enabled ? undefined : emailField(values, base.integrations, def.id, f.key.slice(def.id.length + 1), owner).value;
        continue;
      }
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
  e.EMAIL_FROM = e[`${active.toUpperCase()}_FROM`];
  e.EMAIL_REPLY_TO = e[`${active.toUpperCase()}_REPLY_TO`];
  e.INBOUND_WEBHOOK_SECRET = e[`${active.toUpperCase()}_INBOUND_WEBHOOK_SECRET`];
  e.EMAIL_IDENTITY_PROVIDER = active;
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
