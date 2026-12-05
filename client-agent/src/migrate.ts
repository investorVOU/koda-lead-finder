import { connect, migrate, provisionRuntimeRole } from "./db.js";
import { loadConfig } from "./config.js";
const config = loadConfig();
const db = connect(config.integrations.MIGRATION_DATABASE_URL ?? config.DATABASE_URL);
try {
  await migrate(db);
  if (config.integrations.CLIENT_AGENT_DB_ROLE && config.integrations.CLIENT_AGENT_DB_PASSWORD)
    await provisionRuntimeRole(
      db,
      config.integrations.CLIENT_AGENT_DB_ROLE,
      config.integrations.CLIENT_AGENT_DB_PASSWORD,
    );
  console.log("Private client_agent schema is ready.");
} finally {
  await db.close();
}
