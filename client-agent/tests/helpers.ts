import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { defaults, profileSchema, type Config } from "../src/config.js";
import type { Database, Db } from "../src/db.js";
import { passwordHash } from "../src/security.js";
import { seedPricing } from "../src/pricing.js";

export const testConfig: Config = {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: 4310,
  DATABASE_URL: "postgresql://fixture-only",
  APP_URL: "http://localhost:4310",
  SESSION_SECRET: "test-session-secret-000000000000000000000",
  ENCRYPTION_KEY: "a".repeat(64),
  ADMIN_PASSWORD_HASH: passwordHash("fixture-owner-password"),
  OUTBOUND_ENABLED: "false",
  DRY_RUN: "true",
  integrations: { AI_PROVIDER: "groq" },
};
export async function testDb(regional = true): Promise<Database> {
  const p = new PGlite();
  await p.waitReady;
  for (const name of ["001_initial.sql", "002_email_finder.sql"])
    await p.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  if (regional)
    await p.exec(
      await readFile(
        new URL("../supabase/migrations/20261205065844_regional_pricing.sql", import.meta.url),
        "utf8",
      ),
    );
  await p.exec("SET search_path=client_agent,public");
  for (const name of ["20261205075345_production_operations.sql", "20261205082011_contact_pipeline.sql", "20261206145019_worker_lifecycle.sql", "20261207081536_communication_workspace.sql"])
    await p.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8"));
  const query: Db["query"] = async (sql, args) => {
    if (!args && sql.includes(";")) {
      const result = await p.exec(sql);
      const r = result[result.length - 1];
      return { rows: (r?.rows ?? []) as any[], rowCount: r?.affectedRows };
    }
    const r = await p.query(sql, args);
    return { rows: r.rows as any[], rowCount: r.affectedRows };
  };
  let chain: Promise<void> = Promise.resolve();
  const db: Database = {
    query,
    async transaction(work) {
      let release!: () => void;
      const previous = chain;
      chain = new Promise<void>((r) => {
        release = r;
      });
      await previous;
      try {
        return await p.transaction((tx) =>
          work({
            query: async (sql, args) => {
              const r = await tx.query(sql, args);
              return { rows: r.rows as any[], rowCount: r.affectedRows };
            },
          }),
        );
      } finally {
        release();
      }
    },
    close: () => p.close(),
  };
  await db.query("INSERT INTO settings(id,value) VALUES(true,$1)", [JSON.stringify(defaults)]);
  await db.query("INSERT INTO profile(id,value) VALUES(true,$1)", [
    JSON.stringify(profileSchema.parse({})),
  ]);
  if (regional) await seedPricing(db);
  return db;
}
export async function reset(db: Database) {
  await db.query(
    "TRUNCATE businesses,suppressions,jobs,activity,usage,budgets,provider_events,sessions,cache,ai_windows,cursors,finder_runs,worker_health,worker_incidents CASCADE",
  );
  await db.query("UPDATE settings SET value=$1", [JSON.stringify(defaults)]);
  await db.query("UPDATE profile SET value=$1", [JSON.stringify(profileSchema.parse({}))]);
  await db.query("DELETE FROM pricing_profiles");
  await seedPricing(db);
}
export const fixtureLead = {
  name: "FIXTURE ONLY Dental Business",
  country: "United States",
  city: "Fixture City",
  industry: "dental clinics",
  timezone: "UTC",
  website: "https://fixture-business.example",
  source: "test-fixture",
  sourceUrl: "https://fixture-business.example/contact",
  contacts: [
    {
      channel: "email",
      address: "info@fixture-business.example",
      sourceUrl: "https://fixture-business.example/contact",
      publicBusiness: true,
    },
  ],
};
export const fixtureProfile = profileSchema.parse({
  name: "Fixture Developer",
  businessName: "Fixture Software",
  bio: "an independent software developer",
  postalAddress: "Fixture postal address",
  skills: ["TypeScript"],
  pricing: "USD 1,000–3,000 for scoped website projects",
});
