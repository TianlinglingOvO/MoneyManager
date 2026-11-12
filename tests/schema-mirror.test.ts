import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { createTestContext, type TestContext } from "./helpers";

/**
 * db/schema.ts is a hand-written reference of the current schema; the runtime
 * only ever runs db/migrations.ts. This keeps the reference honest: a migration
 * that adds, renames or drops a table or column must update schema.ts as well.
 */
describe("db/schema.ts 与迁移后的数据库保持一致", () => {
  let context: TestContext;
  beforeEach(() => {
    context = createTestContext();
  });
  afterEach(() => {
    context.cleanup();
  });

  it("每张表和每个字段都能在两边对上", () => {
    const declared = new Map<string, string[]>();
    for (const value of Object.values(schema)) {
      const config = getTableConfig(value);
      declared.set(config.name, config.columns.map((column) => column.name).sort());
    }

    const migrated = new Map<string, string[]>();
    const tables = context.database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    for (const { name } of tables) {
      const columns = context.database.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>;
      migrated.set(name, columns.map((column) => column.name).sort());
    }

    expect(Object.fromEntries([...declared].sort())).toEqual(Object.fromEntries([...migrated].sort()));
  });
});
