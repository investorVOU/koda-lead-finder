import { spawnSync } from "node:child_process";
// Run the fixture-backed full workflow with no external providers and an ephemeral PostgreSQL engine.
const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", "--test-name-pattern=full dry-run", "tests/core.test.ts"],
  { stdio: "inherit", env: { ...process.env, OUTBOUND_ENABLED: "false", DRY_RUN: "true" } },
);
process.exitCode = result.status ?? 1;
