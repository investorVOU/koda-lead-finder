import { connect, settings } from "../src/db.js";
import { loadConfig } from "../src/config.js";
const c = loadConfig();
const db = connect(c.DATABASE_URL);
try {
  const identity = (await db.query("SELECT current_user")).rows[0].current_user;
  const tables = (
    await db.query(
      "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='client_agent' AND rowsecurity",
    )
  ).rows[0].n;
  const s = await settings(db);
  const regionalColumns = [
    "location_verified",
    "location_source_url",
    "location_verified_at",
    "pricing_override",
    "project_requirements",
    "estimated_min",
    "estimated_max",
    "estimate_currency",
    "pricing_profile_id",
    "recommended_service_id",
    "estimation_confidence",
    "estimation_explanation",
    "estimate_recurring",
    "discovery_strategy_id",
  ];
  const columns = (
    await db.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='client_agent' AND table_name='businesses'",
    )
  ).rows.map((x) => x.column_name);
  const pricingRows = (await db.query("SELECT count(*)::int n FROM pricing_profiles")).rows[0].n;
  const messageSnapshot =
    (
      await db.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema='client_agent' AND table_name='messages' AND column_name='pricing_snapshot'",
      )
    ).rows.length > 0;
  const publicDenied = !(
    await db.query("SELECT has_schema_privilege(current_user,'public','CREATE') AS allowed")
  ).rows[0].allowed;
  const access = (
    await db.query("SELECT has_table_privilege(current_user,'public.profiles','SELECT') AS allowed")
  ).rows[0].allowed;
  const regionalComplete =
    regionalColumns.every((name) => columns.includes(name)) && pricingRows >= 2 && messageSnapshot;
  console.log(
    JSON.stringify(
      {
        runtimeRole: identity,
        privateRlsTables: tables,
        regionalMigrationVerified: regionalComplete,
        pricingProfiles: pricingRows,
        mode: s.mode,
        paused: s.paused,
        publicSchemaCreateDenied: publicDenied,
        publicProfilesReadDenied: !access,
        outboundEnvironment: c.OUTBOUND_ENABLED,
      },
      null,
      2,
    ),
  );
  if (!regionalComplete) throw new Error("Regional migration is incomplete");
} finally {
  await db.close();
}
