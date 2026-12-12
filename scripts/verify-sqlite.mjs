import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { sqliteChecks } from "./sqlite-backup.mjs";

const input = process.argv[2];
if (!input) {
  console.error("usage: node verify-sqlite.mjs <database.sqlite>");
  process.exit(2);
}

const databasePath = path.resolve(input);
let database;
try {
  database = new DatabaseSync(databasePath, { readOnly: true });
  const { integrity, foreignKeyIssues } = sqliteChecks(database);
  if (integrity !== "ok" || foreignKeyIssues !== 0) {
    console.error("failed");
    process.exitCode = 1;
  } else {
    console.log("ok");
  }
} catch {
  console.error("failed");
  process.exitCode = 1;
} finally {
  database?.close();
}
