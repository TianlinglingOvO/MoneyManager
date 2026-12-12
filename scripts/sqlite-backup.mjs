import { existsSync, lstatSync } from "node:fs";
import schemaHistory from "../db/schema-history.json" with { type: "json" };

export function sqliteChecks(database) {
  return {
    integrity: database.prepare("PRAGMA integrity_check").get().integrity_check,
    foreignKeyIssues: database.prepare("PRAGMA foreign_key_check").all().length
  };
}

export function requireLedger(database) {
  const tables = new Set(
    database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .all()
      .map(({ name }) => name)
  );
  if (!tables.has("schema_migrations")) throw new Error("该文件缺少 SMB 账本表：schema_migrations。");
  const versions = database
    .prepare("SELECT * FROM schema_migrations ORDER BY 1")
    .all()
    .map((row) => row.migration_version ?? row.version);
  if (versions.length === 0 || versions.some((version, index) => version !== index + 1)) {
    throw new Error("SMB 快照的数据库迁移记录缺失或不连续。");
  }
  const appliedVersion = versions.length;
  if (appliedVersion > schemaHistory.length) throw new Error("快照来自较新的 SMB，请升级后重试。");
  const expected = new Map();
  for (const { tables: changes } of schemaHistory.slice(0, appliedVersion)) {
    for (const [name, columns] of Object.entries(changes)) {
      if (columns === null) expected.delete(name);
      else expected.set(name, columns);
    }
  }
  const missingTables = [...expected.keys()].filter((name) => !tables.has(name));
  if (missingTables.length > 0) throw new Error(`该文件缺少 SMB 账本表：${missingTables.join("、")}。`);

  const tableColumns = database.prepare("SELECT name FROM pragma_table_xinfo(?)");
  const missingColumns = [];
  for (const [table, columns] of expected) {
    const present = new Set(tableColumns.all(table).map(({ name }) => name));
    for (const column of columns) {
      if (!present.has(column)) missingColumns.push(`${table}.${column}`);
    }
  }
  if (missingColumns.length > 0) throw new Error(`该文件缺少 SMB 账本列：${missingColumns.join("、")}。`);
}

export function requireStandaloneSnapshot(file) {
  const sidecars = ["-wal", "-shm", "-journal"];
  if (sidecars.some((suffix) => existsSync(file + suffix))) {
    throw new Error("文件旁仍有 SQLite WAL 或日志，请使用 SMB 生成的一致性快照，或另选新的恢复路径。");
  }
}

export function requireUnusedPath(file) {
  if (lstatSync(file, { throwIfNoEntry: false })) {
    throw new Error("恢复目标已存在，请选用新的文件路径。");
  }
  requireStandaloneSnapshot(file);
}
