import { nextIsoAfter } from "../next-iso-after";
import { randomUUID } from "node:crypto";
import type {
  Category,
  DailyTransactionTotal,
  FinanceReport,
  ReportGrain,
  Transaction,
  TransactionKind,
  TransactionList
} from "../../shared/types";
import {
  dailyTotalsQuerySchema,
  transactionInputSchema,
  transactionPatchSchema,
  transactionQuerySchema
} from "../../shared/schemas";
import { calculateFinanceReport, rangeForQuery } from "../periods";
import { ConflictError, NotFoundError } from "../errors";
import {
  transactionSelect,
  mapTransaction,
  transactionSearchClause,
  type TransactionInput,
  type TransactionPatch,
  type TransactionQuery,
  type DailyTotalsQuery,
  type SqlValue,
  type TransactionRow
} from "./base";
import { CategoryLedger } from "./categories";

/**
 * Transactions and the reports computed from them. Amounts are integer CNY minor units; a normal
 * delete is always soft.
 */
export abstract class TransactionLedger extends CategoryLedger {
  /**
   * Listing sweeps the 30-day trash first; the sweep itself lives with the other irreversible paths in
   * disposal.ts.
   */
  abstract purgeExpiredTrash(now?: Date): number;

  protected assertCategoryForTransaction(categoryId: string, kind: TransactionKind): Category {
    const category = this.getCategory(categoryId);
    if (category.kind !== kind) throw new ConflictError("分类类型与收支类型不一致");
    if (category.isArchived) throw new ConflictError("停用的分类不能用于新账目");
    return category;
  }

  getTransaction(id: string, includeDeleted = true): Transaction {
    const deletedClause = includeDeleted ? "" : " AND t.deleted_at IS NULL";
    const row = this.database.prepare(`${transactionSelect} WHERE t.id = ?${deletedClause}`).get(id) as unknown as
      TransactionRow | undefined;
    if (!row) throw new NotFoundError("账目不存在");
    return mapTransaction(row);
  }

  createTransaction(
    rawInput: TransactionInput,
    options: {
      source?: "user" | "openclaw" | "system";
      idempotencyKey?: string | null;
      actor?: "user" | "openclaw" | "system";
    } = {}
  ): Transaction {
    const input = transactionInputSchema.parse(rawInput);
    if (options.idempotencyKey) {
      const existing = this.database
        .prepare(`${transactionSelect} WHERE t.idempotency_key = ?`)
        .get(options.idempotencyKey) as unknown as TransactionRow | undefined;
      if (existing) return mapTransaction(existing);
    }
    this.assertCategoryForTransaction(input.categoryId, input.kind);
    return this.savepoint(() => {
      const funding = this.funds
        ? this.funds.resolveTransactionFunding({
            kind: input.kind,
            localDate: input.localDate,
            amountMinor: input.amountMinor,
            accountId: input.accountId,
            accountAmountMinor: input.accountAmountMinor
          })
        : { accountId: input.accountId ?? null, accountAmountMinor: input.accountAmountMinor ?? null };
      const id = randomUUID();
      const now = new Date().toISOString();
      this.database
        .prepare(
          `INSERT INTO transactions(
        id, kind, amount_minor, account_amount_minor, currency, category_id, occurred_at, local_date, note,
        source, idempotency_key, created_at, updated_at, deleted_at, account_id, refunded_at, refund_account_id
      ) VALUES (?, ?, ?, ?, 'CNY', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL)`
        )
        .run(
          id,
          input.kind,
          input.amountMinor,
          funding.accountAmountMinor,
          input.categoryId,
          input.localDate,
          input.localDate,
          input.note?.trim() || null,
          options.source ?? "user",
          options.idempotencyKey ?? null,
          now,
          now,
          funding.accountId
        );
      this.funds?.reconcileTransaction(id, options.idempotencyKey);
      this.audit(options.actor ?? "user", "transaction.create", "transaction", id, {
        kind: input.kind,
        source: options.source ?? "user"
      });
      return this.getTransaction(id);
    });
  }

  updateTransaction(
    id: string,
    rawPatch: TransactionPatch,
    actor: "user" | "openclaw" = "user",
    expectedUpdatedAt?: string
  ): Transaction {
    const current = this.getTransaction(id, false);
    if (expectedUpdatedAt && current.updatedAt !== expectedUpdatedAt) {
      throw new ConflictError("这笔账已经在其他设备上更新，请刷新后重试");
    }
    if (current.refundedAt) throw new ConflictError("已退款账目需要先撤销退款才能修改");
    const patch = transactionPatchSchema.parse(rawPatch);
    if (this.funds && patch.accountId && patch.accountId !== current.accountId) {
      const targetAccount = this.funds.getAccount(patch.accountId, false);
      if (targetAccount.currency !== "CNY" && patch.accountAmountMinor === undefined) {
        throw new ConflictError("切换到外币账户时需要填写实际账户金额");
      }
    }
    const next = { ...current, ...patch };
    this.assertCategoryForTransaction(next.categoryId, next.kind);
    return this.savepoint(() => {
      const funding = this.funds
        ? this.funds.resolveTransactionFunding({
            transactionId: id,
            kind: next.kind,
            localDate: next.localDate,
            amountMinor: next.amountMinor,
            accountId: next.accountId,
            accountAmountMinor: next.accountAmountMinor
          })
        : { accountId: next.accountId ?? null, accountAmountMinor: next.accountAmountMinor ?? null };
      const updatedAt = nextIsoAfter(current.updatedAt);
      const result = expectedUpdatedAt
        ? this.database
            .prepare(
              "UPDATE transactions SET kind = ?, amount_minor = ?, account_amount_minor = ?, category_id = ?, occurred_at = ?, local_date = ?, note = ?, account_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND updated_at = ?"
            )
            .run(
              next.kind,
              next.amountMinor,
              funding.accountAmountMinor,
              next.categoryId,
              next.localDate,
              next.localDate,
              next.note?.trim() || null,
              funding.accountId,
              updatedAt,
              id,
              expectedUpdatedAt
            )
        : this.database
            .prepare(
              "UPDATE transactions SET kind = ?, amount_minor = ?, account_amount_minor = ?, category_id = ?, occurred_at = ?, local_date = ?, note = ?, account_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
            )
            .run(
              next.kind,
              next.amountMinor,
              funding.accountAmountMinor,
              next.categoryId,
              next.localDate,
              next.localDate,
              next.note?.trim() || null,
              funding.accountId,
              updatedAt,
              id
            );
      if (Number(result.changes) !== 1) throw new ConflictError("这笔账已经在其他设备上更新，请刷新后重试");
      this.funds?.reconcileTransaction(id);
      this.audit(actor, "transaction.update", "transaction", id, { kind: next.kind });
      return this.getTransaction(id);
    });
  }

  softDeleteTransaction(id: string, actor: "user" | "openclaw" = "user", expectedUpdatedAt?: string): Transaction {
    const current = this.getTransaction(id, false);
    if (expectedUpdatedAt && current.updatedAt !== expectedUpdatedAt) {
      throw new ConflictError("这笔账已经在其他设备上更新，请刷新后重试");
    }
    return this.savepoint(() => {
      const now = nextIsoAfter(current.updatedAt);
      const result = expectedUpdatedAt
        ? this.database
            .prepare(
              "UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND updated_at = ?"
            )
            .run(now, now, id, expectedUpdatedAt)
        : this.database
            .prepare("UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
            .run(now, now, id);
      if (Number(result.changes) !== 1) throw new ConflictError("这笔账已经在其他设备上更新，请刷新后重试");
      this.funds?.reconcileTransaction(id);
      this.audit(actor, "transaction.delete", "transaction", id);
      return this.getTransaction(id);
    });
  }

  restoreTransaction(id: string, actor: "user" | "openclaw" = "user"): Transaction {
    const current = this.getTransaction(id, true);
    if (!current.deletedAt) return current;
    const category = this.getCategory(current.categoryId);
    if (category.isArchived) throw new ConflictError("请先恢复这笔账使用的分类");
    return this.savepoint(() => {
      if (current.accountId) this.funds?.restoreHistoricalAccount(current.accountId);
      this.database
        .prepare("UPDATE transactions SET deleted_at = NULL, updated_at = ? WHERE id = ?")
        .run(nextIsoAfter(current.updatedAt), id);
      this.funds?.reconcileTransaction(id);
      this.audit(actor, "transaction.restore", "transaction", id);
      return this.getTransaction(id);
    });
  }

  listTransactions(rawQuery: Partial<TransactionQuery> = {}): TransactionList {
    const query = transactionQuerySchema.parse(rawQuery);
    if (query.deleted !== "active") this.purgeExpiredTrash();
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (query.kind) {
      clauses.push("t.kind = ?");
      values.push(query.kind);
    }
    if (query.categoryId) {
      clauses.push("t.category_id = ?");
      values.push(query.categoryId);
    }
    if (query.start) {
      clauses.push("t.local_date >= ?");
      values.push(query.start);
    }
    if (query.end) {
      clauses.push("t.local_date <= ?");
      values.push(query.end);
    }
    if (query.search) {
      const search = transactionSearchClause(query.search);
      clauses.push(search.sql);
      values.push(...search.values);
    }
    if (query.deleted === "active") clauses.push("t.deleted_at IS NULL");
    if (query.deleted === "trash") clauses.push("t.deleted_at IS NOT NULL");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const countRow = this.database
      .prepare(
        `SELECT COUNT(*) AS count FROM transactions t
      JOIN categories c ON c.id = t.category_id ${where}`
      )
      .get(...values) as { count: number };
    const offset = (query.page - 1) * query.pageSize;
    const orderBy =
      query.sort === "recorded"
        ? "t.created_at DESC, t.rowid DESC"
        : query.sort === "deleted"
          ? "t.deleted_at DESC, t.rowid DESC"
          : "t.local_date DESC, t.created_at DESC, t.rowid DESC";
    const rows = this.database
      .prepare(
        `${transactionSelect} ${where}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?`
      )
      .all(...values, query.pageSize, offset) as unknown as TransactionRow[];
    return {
      items: rows.map(mapTransaction),
      total: Number(countRow.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  getDailyTotals(rawQuery: DailyTotalsQuery): DailyTransactionTotal[] {
    const query = dailyTotalsQuerySchema.parse(rawQuery);
    const clauses = ["t.deleted_at IS NULL", "t.refunded_at IS NULL", "t.local_date BETWEEN ? AND ?"];
    const values: SqlValue[] = [query.start, query.end];
    if (query.kind) {
      clauses.push("t.kind = ?");
      values.push(query.kind);
    }
    if (query.categoryId) {
      clauses.push("t.category_id = ?");
      values.push(query.categoryId);
    }
    if (query.search) {
      const search = transactionSearchClause(query.search);
      clauses.push(search.sql);
      values.push(...search.values);
    }
    const rows = this.database
      .prepare(
        `SELECT
      t.local_date,
      SUM(CASE WHEN t.kind = 'income' THEN t.amount_minor ELSE 0 END) AS income_minor,
      SUM(CASE WHEN t.kind = 'expense' THEN t.amount_minor ELSE 0 END) AS expense_minor,
      COUNT(*) AS transaction_count
      FROM transactions t
      JOIN categories c ON c.id = t.category_id
      WHERE ${clauses.join(" AND ")}
      GROUP BY t.local_date
      ORDER BY t.local_date DESC`
      )
      .all(...values) as unknown as Array<{
      local_date: string;
      income_minor: number;
      expense_minor: number;
      transaction_count: number;
    }>;
    return rows.map((row) => ({
      localDate: row.local_date,
      incomeMinor: Number(row.income_minor),
      expenseMinor: Number(row.expense_minor),
      transactionCount: Number(row.transaction_count)
    }));
  }

  /** Every transaction matching the filters, page by page, so exports never stop at the API page limit. */
  listAllTransactions(rawQuery: Omit<Partial<TransactionQuery>, "page" | "pageSize"> = {}): Transaction[] {
    const first = this.listTransactions({ ...rawQuery, page: 1, pageSize: 100 });
    const items = [...first.items];
    let page = 2;
    while (items.length < first.total) {
      const next = this.listTransactions({ ...rawQuery, page, pageSize: 100 });
      if (next.items.length === 0) break;
      items.push(...next.items);
      page += 1;
    }
    return items;
  }

  getFinanceReport(grain: ReportGrain, anchor: string, kind: TransactionKind, todayKey: string): FinanceReport {
    const range = rangeForQuery(grain, anchor, todayKey);
    const transactions = this.listTransactions({
      start: range.start,
      end: range.end,
      pageSize: 100,
      deleted: "active"
    });
    const items = transactions.items.filter((item) => !item.refundedAt);
    let fetched = transactions.items.length;
    let page = 2;
    while (fetched < transactions.total) {
      const next = this.listTransactions({
        start: range.start,
        end: range.end,
        pageSize: 100,
        page,
        deleted: "active"
      });
      fetched += next.items.length;
      items.push(...next.items.filter((item) => !item.refundedAt));
      page += 1;
    }
    return calculateFinanceReport({
      transactions: items,
      categories: this.listCategories(undefined, true),
      grain,
      anchor,
      kind,
      todayKey
    });
  }

  allTransactionsForPeriod(start: string, end: string): Transaction[] {
    const first = this.listTransactions({ start, end, pageSize: 100, deleted: "active" });
    const items = [...first.items];
    let page = 2;
    while (items.length < first.total) {
      items.push(...this.listTransactions({ start, end, page, pageSize: 100, deleted: "active" }).items);
      page += 1;
    }
    return items
      .filter((item) => !item.refundedAt)
      .sort((a, b) => a.localDate.localeCompare(b.localDate) || a.createdAt.localeCompare(b.createdAt));
  }
}
