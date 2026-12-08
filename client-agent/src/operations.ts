import { z } from "zod";
import type { Config } from "./config.js";
import { activity, settings, type Database } from "./db.js";
import { runtimeConfig } from "./runtime-config.js";
import { activationCheck } from "./supervisor.js";
import { providerStatus } from "./providers.js";
import { enqueue } from "./queue.js";
import { senderIdentity } from "./email-identity.js";

export async function operatingState(db: Database, base: Config) {
  const s = await settings(db);
  const c = await runtimeConfig(db, base);
  const dryRun = c.DRY_RUN === "true";
  const live =
    c.OUTBOUND_ENABLED === "true" &&
    !dryRun &&
    s.activated &&
    s.mode === "autonomous" &&
    !s.paused &&
    !s.operation.emergencyStop;
  return {
    mode: s.mode,
    paused: s.paused,
    emergencyStop: s.operation.emergencyStop,
    dryRun,
    outboundEnabled: c.OUTBOUND_ENABLED === "true",
    live,
    label: s.operation.emergencyStop
      ? "Emergency stopped"
      : s.paused
        ? "Paused"
        : live
          ? "Live autonomous"
          : s.mode === "research"
            ? "Research only"
            : dryRun
              ? "Dry run — messages prepared, no client sends"
              : "Outbound inactive",
    source: s.operation.overrideEnvironment ? "database" : "environment fallback",
    worker: (
      await db.query(
        "SELECT id,heartbeat,status,(status='running' AND heartbeat>now()-interval '90 seconds') AS healthy FROM worker_health ORDER BY heartbeat DESC LIMIT 10",
      )
    ).rows,
    activationErrors: await activationCheck(db, {
      ...c,
      OUTBOUND_ENABLED: "true",
      DRY_RUN: "false",
    }),
  };
}
export async function setOperation(db: Database, base: Config, input: unknown) {
  const { action, confirmation } = z
    .object({
      action: z.enum(["start", "pause", "resume", "research", "dry-run", "live", "emergency-stop"]),
      confirmation: z.string().max(100).optional(),
    })
    .strict()
    .parse(input);
  await db.transaction(async (tx) => {
    await tx.query("SELECT value FROM settings WHERE id=true FOR UPDATE");
    const s = await settings(tx);
    if (action === "live") {
      if (base.integrations.OUTBOUND_HARD_DISABLED === "true")
        throw Object.assign(
          new Error("Outbound is hard-disabled by this host's verification configuration"),
          { statusCode: 400 },
        );
      if (confirmation !== "ENABLE LIVE OUTBOUND")
        throw Object.assign(
          new Error(
            "Type ENABLE LIVE OUTBOUND to confirm eligible autonomous client communication",
          ),
          { statusCode: 400 },
        );
      const c = await runtimeConfig(tx, base);
      const errors = await activationCheck(
        { ...db, query: tx.query.bind(tx) },
        { ...c, OUTBOUND_ENABLED: "true", DRY_RUN: "false" },
      );
      if (!providerStatus(c, s)[s.emailProvider]) errors.push("Configure the active email provider");
      try { senderIdentity(c, s.emailProvider); }
      catch { errors.push("Configure valid From and Reply-To email addresses"); }
      if (errors.length) throw Object.assign(new Error(errors.join("; ")), { statusCode: 400 });
      s.mode = "autonomous";
      s.activated = true;
      s.paused = false;
      s.operation = {
        overrideEnvironment: true,
        dryRun: false,
        outboundEnabled: true,
        emergencyStop: false,
      };
    } else if (action === "emergency-stop") {
      s.paused = true;
      s.activated = false;
      s.operation = {
        overrideEnvironment: true,
        dryRun: true,
        outboundEnabled: false,
        emergencyStop: true,
      };
    } else if (action === "pause") s.paused = true;
    else if (action === "resume") {
      if (s.operation.emergencyStop)
        throw Object.assign(
          new Error(
            "Emergency stop is active. Select research or dry run, or explicitly confirm live operation.",
          ),
          { statusCode: 409 },
        );
      s.paused = false;
    } else {
      s.mode = action === "dry-run" ? "autonomous" : "research";
      s.activated = false;
      s.paused = false;
      s.operation = {
        overrideEnvironment: true,
        dryRun: true,
        outboundEnabled: false,
        emergencyStop: false,
      };
    }
    if (!s.paused && action !== "resume") s.finder.paused = false;
    await tx.query("UPDATE settings SET value=$1,updated_at=now() WHERE id=true", [
      JSON.stringify(s),
    ]);
    await activity(tx, "supervisor", `Owner operating control: ${action}`);
    if (!s.paused) await enqueue(tx, "finder", {}, `operation-finder:${Date.now()}`);
  });
  return operatingState(db, base);
}
