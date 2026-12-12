import { DatabaseSync } from "node:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { migrations } from "../db/migrations";
import type { AppConfig } from "./config";

let singleton: DatabaseSync | null = null;
let singletonPath = "";

function sqliteLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

function readAppliedMigrations(database: DatabaseSync): Set<number> {
  const hasMigrationTable = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!hasMigrationTable) return new Set();
  const rows = database.prepare("SELECT * FROM schema_migrations").all() as Array<
    { migration_version: number } | { version: number }
  >;
  return new Set(rows.map((row) => ("migration_version" in row ? row.migration_version : row.version)));
}

function createPreMigrationBackupIfNeeded(database: DatabaseSync, config: AppConfig, applied: Set<number>): void {
  const applicationTables = database
    .prepare(
      `SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'`
    )
    .get() as { count: number };
  if (Number(applicationTables.count) === 0) return;

  if (!migrations.some((migration) => !applied.has(migration.version))) return;

  mkdirSync(config.backupLocalDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(config.backupLocalDir, `money-pre-migration-${stamp}.sqlite`);
  database.exec(`VACUUM INTO '${sqliteLiteral(backupPath)}'`);
  const snapshot = new DatabaseSync(backupPath, { readOnly: true });
  const result = snapshot.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
  const foreignKeyIssues = snapshot.prepare("PRAGMA foreign_key_check").all();
  snapshot.close();
  if (result.integrity_check !== "ok" || foreignKeyIssues.length > 0) {
    rmSync(backupPath, { force: true });
    throw new Error("数据库升级前备份未通过完整性或外键检查，已停止迁移");
  }
}

function applyMigrations(database: DatabaseSync, applied: Set<number>): void {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  const pending = migrations.filter((migration) => !applied.has(migration.version));
  if (pending.length === 0) return;

  database.exec("PRAGMA foreign_keys = OFF");
  try {
    for (const migration of pending) {
      database.exec("BEGIN IMMEDIATE");
      try {
        for (const statement of migration.statements) {
          database.exec(statement);
        }
        // The first column keeps its position when migration 15 renames it.
        database
          .prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)")
          .run(migration.version, migration.name, new Date().toISOString());
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    }
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }

  const issues = database.prepare("PRAGMA foreign_key_check").all();
  if (issues.length > 0) {
    throw new Error(`数据库迁移后外键检查失败: ${JSON.stringify(issues)}`);
  }
}

function seedSettings(database: DatabaseSync, timezone: string): void {
  database
    .prepare(
      `INSERT INTO settings(key, value, updated_at)
    VALUES ('timezone', ?, ?)
    ON CONFLICT(key) DO NOTHING`
    )
    .run(timezone, new Date().toISOString());
  database
    .prepare(
      `INSERT INTO settings(key, value, updated_at)
    VALUES ('timezone.initialized', 'false', ?)
    ON CONFLICT(key) DO NOTHING`
    )
    .run(new Date().toISOString());
}

export function createDatabase(config: AppConfig): DatabaseSync {
  mkdirSync(path.dirname(config.databasePath), { recursive: true });
  const database = new DatabaseSync(config.databasePath);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    const applied = readAppliedMigrations(database);
    const latest = migrations.at(-1)!.version;
    if ([...applied].some((version) => version > latest)) {
      throw new Error("账本来自较新的 SMB，请使用兼容版本或恢复升级前的快照。");
    }
    database.exec("PRAGMA foreign_keys = ON");
    database.exec("PRAGMA journal_mode = WAL");
    database.exec("PRAGMA synchronous = FULL");
    createPreMigrationBackupIfNeeded(database, config, applied);
    applyMigrations(database, applied);
    seedSettings(database, config.timezone);
    database.exec("PRAGMA optimize");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function getDatabase(config: AppConfig): DatabaseSync {
  if (!singleton || singletonPath !== config.databasePath) {
    singleton?.close();
    singleton = createDatabase(config);
    singletonPath = config.databasePath;
  }
  return singleton;
}

export function closeDatabase(): void {
  singleton?.close();
  singleton = null;
  singletonPath = "";
}
