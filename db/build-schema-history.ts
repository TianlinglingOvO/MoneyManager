import { DatabaseSync } from "node:sqlite";
import { migrations } from "./migrations";

export function buildSchemaHistory() {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  let previous = new Map<string, string[]>();
  try {
    return migrations.map(({ version, statements }) => {
      for (const statement of statements) database.exec(statement);
      const tables = database
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name")
        .all() as { name: string }[];
      const tableColumns = database.prepare("SELECT name FROM pragma_table_xinfo(?) ORDER BY cid");
      const current = new Map(
        tables.map(({ name }) => [name, (tableColumns.all(name) as { name: string }[]).map((column) => column.name)])
      );
      const changes: Record<string, string[] | null> = {};
      for (const [name, columns] of current) {
        if (JSON.stringify(previous.get(name)) !== JSON.stringify(columns)) changes[name] = columns;
      }
      for (const name of previous.keys()) {
        if (!current.has(name)) changes[name] = null;
      }
      previous = current;
      return { version, tables: changes };
    });
  } finally {
    database.close();
  }
}
