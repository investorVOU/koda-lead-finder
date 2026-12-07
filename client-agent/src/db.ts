import pg from "pg";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defaults, profileSchema, settingsSchema, type Profile, type Settings } from "./config.js";
import { seedPricing } from "./pricing.js";

export interface Db {
  query<T = any>(sql: string, args?: any[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}
export interface Database extends Db {
  transaction<T>(work: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export function connect(url: string): Database {
  const host = new URL(url).hostname;
  const supabase = host.endsWith(".supabase.com") || host.endsWith(".supabase.co");
  const ca = supabase ? readFileSync("config/supabase-ca.crt", "utf8") : undefined;
  const pool = new pg.Pool({
    connectionString: url,
    max: Math.max(2, Math.min(10, Number(process.env.DATABASE_POOL_MAX) || 4)),
    options: "-c search_path=client_agent,public",
    ssl: supabase ? { rejectUnauthorized: true, ca } : undefined,
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
  });
  return {
    query: async <T = any>(sql: string, args?: any[]) => {
      const result = await pool.query(sql, args);
      return { rows: result.rows as T[], rowCount: result.rowCount };
    },
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const value = await work(client);
        await client.query("COMMIT");
        return value;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
export async function provisionRuntimeRole(db: Database, role: string, password: string) {
  if (!/^client_agent_[a-z0-9_]+$/.test(role) || password.length < 24)
    throw new Error("Invalid private database role configuration");
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(9012029)");
    const existing = (
      await tx.query(
        "SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,rolinherit FROM pg_roles WHERE rolname=$1",
        [role],
      )
    ).rows[0];
    if (existing && Object.values(existing).some(Boolean))
      throw new Error(
        "Existing private runtime role has excessive privileges; review it before deployment",
      );
    if (!existing) {
      const command = (
        await tx.query(
          "SELECT format('CREATE ROLE %I LOGIN NOBYPASSRLS NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',$1::text,$2::text) AS sql",
          [role, password],
        )
      ).rows[0].sql;
      await tx.query(command);
    }
    await tx.query(`GRANT USAGE ON SCHEMA client_agent TO ${role}`);
    await tx.query(
      `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA client_agent TO ${role}`,
    );
    await tx.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA client_agent TO ${role}`);
    for (const t of (
      await tx.query("SELECT tablename FROM pg_tables WHERE schemaname='client_agent' ORDER BY tablename")
    ).rows) {
      if (!/^[a-z_]+$/.test(t.tablename)) throw new Error("Invalid schema identifier");
      const policy=(await tx.query("SELECT roles,qual,with_check FROM pg_policies WHERE schemaname='client_agent' AND tablename=$1 AND policyname='private_runtime'",[t.tablename])).rows[0];
      // Existing policies need no DDL. Replacing every policy during a live
      // migration acquired exclusive locks across tables used by worker jobs.
      if(policy){
        if(!policy.roles.includes(role)||policy.qual!=="true"||policy.with_check!=="true")throw new Error("Existing private runtime policy differs; review before deployment");
        continue;
      }
      await tx.query(
        `CREATE POLICY private_runtime ON client_agent.${t.tablename} TO ${role} USING(true) WITH CHECK(true)`,
      );
    }
  });
}
export async function migrate(db: Database) {
  const scripts = ["001_initial.sql", "002_email_finder.sql"];
  const sql = (
    await Promise.all(
      scripts.map((name) =>
        readFile(fileURLToPath(new URL(`../migrations/${name}`, import.meta.url)), "utf8").catch(
          () => readFile(`migrations/${name}`, "utf8"),
        ),
      ),
    )
  ).join("\n");
  const regional = await readFile(
    "supabase/migrations/20261205065844_regional_pricing.sql",
    "utf8",
  );
  const operations = await readFile(
    "supabase/migrations/20261205075345_production_operations.sql",
    "utf8",
  );
  const contacts = await readFile(
    "supabase/migrations/20261205082011_contact_pipeline.sql",
    "utf8",
  );
  const workers = await readFile("supabase/migrations/20261206145019_worker_lifecycle.sql", "utf8");
  const communication = await readFile("supabase/migrations/20261207081536_communication_workspace.sql", "utf8");
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(9012026)");
    await tx.query(sql);
    await tx.query(regional);
    await tx.query(operations);
    await tx.query(contacts);
    await tx.query(workers);
    await tx.query(communication);
    await tx.query("INSERT INTO settings(id,value) VALUES(true,$1) ON CONFLICT DO NOTHING", [
      JSON.stringify(defaults),
    ]);
    await tx.query("INSERT INTO profile(id,value) VALUES(true,$1) ON CONFLICT DO NOTHING", [
      JSON.stringify(profileSchema.parse({})),
    ]);
    await seedPricing(tx);
  });
}
export async function settings(db: Db): Promise<Settings> {
  return settingsSchema.parse(
    (await db.query("SELECT value FROM settings WHERE id=true")).rows[0]?.value ?? defaults,
  );
}
export async function profile(db: Db): Promise<Profile> {
  return profileSchema.parse(
    (await db.query("SELECT value FROM profile WHERE id=true")).rows[0]?.value ?? {},
  );
}
export async function activity(
  db: Db,
  agent: string,
  action: string,
  businessId: string | null = null,
  details = {},
) {
  await db.query("INSERT INTO activity(agent,action,business_id,details) VALUES($1,$2,$3,$4)", [
    agent,
    action,
    businessId,
    JSON.stringify(details),
  ]);
}
export async function reserve(
  db: Db,
  kind: string,
  amount: number,
  limit: number,
): Promise<boolean> {
  if (amount <= 0 || limit <= 0) return false;
  const r = await db.query(
    `INSERT INTO budgets(day,kind,amount) SELECT CURRENT_DATE,$1,$2 WHERE $2::numeric <= $3::numeric
    ON CONFLICT(day,kind) DO UPDATE SET amount=budgets.amount+EXCLUDED.amount
    WHERE budgets.amount+EXCLUDED.amount <= $3::numeric RETURNING amount`,
    [kind, amount, limit],
  );
  return r.rows.length > 0;
}
export async function usage(
  db: Db,
  kind: string,
  provider: string,
  cost: number,
  model?: string,
  input = 0,
  output = 0,
) {
  await db.query(
    "INSERT INTO usage(kind,provider,cost,model,input_tokens,output_tokens) VALUES($1,$2,$3,$4,$5,$6)",
    [kind, provider, cost, model, input, output],
  );
}
