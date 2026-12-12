import { DatabaseSync } from "node:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { backupDirectory, commandArgs, databasePath } from "./storage-paths.mjs";
import { requireLedger, sqliteChecks } from "./sqlite-backup.mjs";

const label = (commandArgs[0] ?? "manual").replace(/[^a-z0-9-]/gi, "-").slice(0, 48) || "manual";
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.join(backupDirectory, `money-${label}-${stamp}.sqlite`);

const database = new DatabaseSync(databasePath, { readOnly: true });
try {
  requireLedger(database);
  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  database.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
} finally {
  database.close();
}

const snapshot = new DatabaseSync(target, { readOnly: true });
const { integrity, foreignKeyIssues } = sqliteChecks(snapshot);
snapshot.close();

if (integrity !== "ok" || foreignKeyIssues !== 0) {
  rmSync(target, { force: true });
  throw new Error("SQLite snapshot integrity verification failed");
}

console.log(JSON.stringify({ target, integrity, foreignKeyIssues }));
