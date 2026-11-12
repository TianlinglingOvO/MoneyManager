import { randomUUID } from "node:crypto";
import type { Category, TransactionKind } from "../../shared/types";
import { categoryInputSchema, categoryOrderSchema, categoryPatchSchema } from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import {
  categorySelect,
  mapCategory,
  type CategoryInput,
  type CategoryPatch,
  type CategoryOrder,
  type SqlValue,
  type CategoryRow
} from "./base";
import { LedgerBase } from "./base";

/**
 * Income and expense categories: listing, creating, editing and ordering. Removing or merging a
 * category is in disposal.ts.
 */
export abstract class CategoryLedger extends LedgerBase {
  listCategories(kind?: TransactionKind, includeArchived = false): Category[] {
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (kind) {
      clauses.push("kind = ?");
      values.push(kind);
    }
    if (!includeArchived) clauses.push("is_archived = 0");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.database
      .prepare(`${categorySelect} ${where} ORDER BY kind, sort_order, name`)
      .all(...values) as unknown as CategoryRow[];
    return rows.map(mapCategory);
  }

  getCategory(id: string): Category {
    const row = this.database.prepare(`${categorySelect} WHERE categories.id = ?`).get(id) as unknown as
      CategoryRow | undefined;
    if (!row) throw new NotFoundError("分类不存在");
    return mapCategory(row);
  }

  createCategory(rawInput: CategoryInput, actor: "user" | "openclaw" = "user"): Category {
    const input = categoryInputSchema.parse(rawInput);
    if (input.isFixed && input.kind !== "expense") throw new ConflictError("只有支出分类可以标记为固定支出");
    const duplicate = this.database
      .prepare("SELECT id FROM categories WHERE kind = ? AND name = ? COLLATE NOCASE")
      .get(input.kind, input.name);
    if (duplicate) throw new ConflictError("同类型下已经有这个分类名称");
    const maxRow = this.database
      .prepare("SELECT COALESCE(MAX(sort_order), -1) AS value FROM categories WHERE kind = ?")
      .get(input.kind) as { value: number };
    const now = new Date().toISOString();
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO categories(id, kind, name, icon, color, sort_order, is_archived, is_fixed, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(
        id,
        input.kind,
        input.name,
        input.icon,
        input.color,
        input.sortOrder ?? Number(maxRow.value) + 1,
        input.isFixed ? 1 : 0,
        now,
        now
      );
    this.audit(actor, "category.create", "category", id, { kind: input.kind, fixed: Boolean(input.isFixed) });
    return this.getCategory(id);
  }

  updateCategory(id: string, rawPatch: CategoryPatch, actor: "user" | "openclaw" = "user"): Category {
    const current = this.getCategory(id);
    const patch = categoryPatchSchema.parse(rawPatch);
    if (patch.isFixed && current.kind !== "expense") throw new ConflictError("只有支出分类可以标记为固定支出");
    const next = { ...current, ...patch };
    if (patch.name) {
      const duplicate = this.database
        .prepare("SELECT id FROM categories WHERE kind = ? AND name = ? COLLATE NOCASE AND id != ?")
        .get(current.kind, patch.name, id);
      if (duplicate) throw new ConflictError("同类型下已经有这个分类名称");
    }
    this.database
      .prepare(
        `UPDATE categories SET name = ?, icon = ?, color = ?, sort_order = ?, is_archived = ?, is_fixed = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        next.name,
        next.icon,
        next.color,
        next.sortOrder,
        next.isArchived ? 1 : 0,
        next.isFixed ? 1 : 0,
        new Date().toISOString(),
        id
      );
    this.audit(actor, "category.update", "category", id, { archived: next.isArchived, fixed: Boolean(next.isFixed) });
    return this.getCategory(id);
  }

  /** Rewrites the order of every category of one kind in a single transaction. */
  reorderCategories(rawInput: CategoryOrder, actor: "user" | "openclaw" = "user"): Category[] {
    const input = categoryOrderSchema.parse(rawInput);
    const existing = this.listCategories(input.kind, true);
    const existingIds = new Set(existing.map((category) => category.id));
    if (existing.length !== input.categoryIds.length || input.categoryIds.some((id) => !existingIds.has(id))) {
      throw new ConflictError("分类列表已经变化，请刷新后再调整顺序");
    }
    return this.savepoint(() => {
      const now = new Date().toISOString();
      // Only rows whose position changes get a new updatedAt, so unrelated version checks stay valid.
      const update = this.database.prepare(
        "UPDATE categories SET sort_order = ?, updated_at = ? WHERE id = ? AND kind = ? AND sort_order != ?"
      );
      input.categoryIds.forEach((id, index) => update.run(index, now, id, input.kind, index));
      this.audit(actor, "category.reorder", "category", null, { kind: input.kind, count: input.categoryIds.length });
      return this.listCategories(input.kind, true);
    });
  }
}
