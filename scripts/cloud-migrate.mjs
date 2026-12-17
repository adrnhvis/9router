#!/usr/bin/env node
// Cloud Edition migration CLI.
//
// Usage (Node >= 20.6):
//   node --env-file=.env.cloud scripts/cloud-migrate.mjs            # apply pending
//   node --env-file=.env.cloud scripts/cloud-migrate.mjs --status   # list applied
//   node --env-file=.env.cloud scripts/cloud-migrate.mjs --down     # roll back last

import {
  runMigrations,
  rollbackLastMigration,
  getAppliedVersions,
  MIGRATIONS,
} from "../src/cloud/db/migrations.js";
import { closePool } from "../src/cloud/db/client.js";

const args = process.argv.slice(2);
const command = args.includes("--down")
  ? "down"
  : args.includes("--status")
    ? "status"
    : "up";

let exitCode = 0;
try {
  if (!process.env.CLOUD_DATABASE_URL && !process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
    console.error("CLOUD_DATABASE_URL (or DATABASE_URL) is required");
    exitCode = 1;
  } else if (command === "up") {
    const toIdx = args.indexOf("--to");
    const to = toIdx !== -1 ? Number(args[toIdx + 1]) : null;
    if (to !== null && !Number.isInteger(to)) {
      console.error("--to requires an integer migration version");
      exitCode = 1;
    } else {
      const result = await runMigrations({ to });
      if (result.applied.length === 0) {
        console.log("No pending migrations.");
      } else {
        for (const m of result.applied) console.log(`Applied ${m.version} ${m.name}`);
      }
      console.log(`Latest available version: ${MIGRATIONS[MIGRATIONS.length - 1].version}`);
    }
  } else if (command === "down") {
    const result = await rollbackLastMigration();
    if (!result.rolledBack) console.log("Nothing to roll back.");
    else console.log(`Rolled back ${result.rolledBack.version} ${result.rolledBack.name}`);
  } else {
    const applied = await getAppliedVersions();
    if (applied.length === 0) console.log("No migrations applied.");
    for (const row of applied) console.log(`${row.version}\t${row.name}\t${row.applied_at}`);
  }
} catch (error) {
  console.error("Migration failed:", error?.message || error);
  exitCode = 1;
} finally {
  await closePool();
}
process.exitCode = exitCode;
