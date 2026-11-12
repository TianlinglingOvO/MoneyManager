import { randomUUID } from "node:crypto";
import type { AccountMovement, AccountMovementList, Transaction, TransactionKind } from "../../shared/types";
import { accountMovementQuerySchema } from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import {
  isoNow,
  type MovementQuery,
  type SourceType,
  type MovementDetailRow,
  type TransactionFundingInput,
  type TransactionAssignmentInput,
  type AssignableTransactionRow,
  type DesiredImpact
} from "./base";
import { AccountFunds } from "./accounts";

/**
 * Append-only account movements. Every business change is reconciled by appending the difference,
 * never by rewriting a row.
 */
export abstract class MovementFunds extends AccountFunds {
  protected isBaselineTransaction(id: string | undefined): boolean {
    if (!id) return false;
    return Boolean(this.database.prepare("SELECT 1 FROM funds_baseline_transactions WHERE transaction_id = ?").get(id));
  }

  protected shouldTrackTransaction(id: string | undefined, localDate: string): boolean {
    const startedOn = this.startedOn();
    return Boolean(startedOn && localDate >= startedOn && !this.isBaselineTransaction(id));
  }

  resolveTransactionFunding(input: TransactionFundingInput): {
    accountId: string | null;
    accountAmountMinor: number | null;
  } {
    if (!this.shouldTrackTransaction(input.transactionId, input.localDate)) {
      return { accountId: null, accountAmountMinor: null };
    }
    const accountId =
      input.accountId ||
      this.setting(input.kind === "expense" ? "funds.default_expense_account_id" : "funds.default_income_account_id");
    if (!accountId) throw new ConflictError("请先设置默认资金账户");
    const account = this.activeAccount(accountId);
    if (account.currency === "CNY") return { accountId, accountAmountMinor: null };
    if (!Number.isSafeInteger(input.accountAmountMinor) || Number(input.accountAmountMinor) <= 0) {
      throw new ConflictError("外币账户需要填写实际账户金额");
    }
    return { accountId, accountAmountMinor: Number(input.accountAmountMinor) };
  }

  resolveTransactionAccount(kind: TransactionKind, localDate: string, requested?: string | null): string | null {
    const startedOn = this.startedOn();
    if (!startedOn || localDate < startedOn) return null;
    const accountId =
      requested ||
      this.setting(kind === "expense" ? "funds.default_expense_account_id" : "funds.default_income_account_id");
    if (!accountId) throw new ConflictError("请先设置默认资金账户");
    if (this.activeAccount(accountId).currency !== "CNY") throw new ConflictError("这类资金变化只能使用人民币账户");
    return accountId;
  }

  assignTransactionsAccount(input: TransactionAssignmentInput): { transactions: Transaction[] } {
    if (new Set(input.transactions.map((transaction) => transaction.id)).size !== input.transactions.length) {
      throw new ConflictError("批量补录中不能包含重复账目");
    }
    const account = this.activeAccount(input.accountId);
    if (account.currency !== "CNY") throw new ConflictError("批量补录只能使用人民币账户");
    if (!this.startedOn()) throw new ConflictError("请先启用资金追踪");
    return this.savepoint(() => {
      const rows = input.transactions.map((transaction) => {
        const row = this.database
          .prepare(
            `SELECT id, local_date, account_id, refunded_at, deleted_at, updated_at
          FROM transactions WHERE id = ?`
          )
          .get(transaction.id) as AssignableTransactionRow | undefined;
        if (!row) throw new NotFoundError("批量补录中的账目不存在");
        if (row.deleted_at) throw new ConflictError("已删除账目不能补录资金账户");
        if (row.refunded_at) throw new ConflictError("已退款账目不能补录资金账户");
        if (row.account_id) throw new ConflictError("已有资金账户的账目不能重复补录");
        if (!this.shouldTrackTransaction(row.id, row.local_date))
          throw new ConflictError("历史基线或启用前账目不能补录资金账户");
        if (row.updated_at !== transaction.expectedUpdatedAt)
          throw new ConflictError("批量补录中的账目已经更新，请刷新后重试");
        return row;
      });
      const now = isoNow();
      const update = this.database
        .prepare(`UPDATE transactions SET account_id = ?, account_amount_minor = NULL, updated_at = ?
        WHERE id = ? AND updated_at = ? AND account_id IS NULL AND deleted_at IS NULL AND refunded_at IS NULL`);
      rows.forEach((row) => {
        const result = update.run(input.accountId, now, row.id, row.updated_at);
        if (Number(result.changes) !== 1) throw new ConflictError("批量补录中的账目已经更新，请刷新后重试");
      });
      rows.forEach((row) => this.reconcileTransaction(row.id));
      this.ledger.audit("user", "transaction.assign_account.batch", "account", input.accountId, {
        transactionCount: rows.length
      });
      return { transactions: rows.map((row) => this.ledger.getTransaction(row.id)) };
    });
  }

  protected currentImpact(sourceType: SourceType, sourceId: string): DesiredImpact {
    const rows = this.database
      .prepare(
        `SELECT account_id, SUM(delta_minor) AS total FROM account_movements
      WHERE source_type = ? AND source_id = ? GROUP BY account_id`
      )
      .all(sourceType, sourceId) as unknown as Array<{ account_id: string; total: number }>;
    return new Map(rows.map((row) => [row.account_id, Number(row.total)]));
  }

  reconcileSource(
    sourceType: SourceType,
    sourceId: string,
    desired: DesiredImpact,
    localDate: string,
    requestId?: string | null,
    operationId?: string | null
  ): void {
    const current = this.currentImpact(sourceType, sourceId);
    const accountIds = new Set([...current.keys(), ...desired.keys()]);
    const now = isoNow();
    const insert = this.database.prepare(`INSERT INTO account_movements(
      id, account_id, delta_minor, source_type, source_id, local_date, request_id, operation_id, reversal_of_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`);
    accountIds.forEach((accountId) => {
      const difference = (desired.get(accountId) ?? 0) - (current.get(accountId) ?? 0);
      if (difference !== 0)
        insert.run(
          randomUUID(),
          accountId,
          difference,
          sourceType,
          sourceId,
          localDate,
          requestId ?? null,
          operationId ?? null,
          now
        );
    });
  }

  reconcileTransaction(id: string, requestId?: string | null, operationId?: string | null): void {
    const row = this.database
      .prepare(
        `SELECT id, kind, amount_minor, account_amount_minor, local_date,
      account_id, refunded_at, refund_account_id, deleted_at FROM transactions WHERE id = ?`
      )
      .get(id) as
      | {
          id: string;
          kind: TransactionKind;
          amount_minor: number;
          account_amount_minor: number | null;
          local_date: string;
          account_id: string | null;
          refunded_at: string | null;
          refund_account_id: string | null;
          deleted_at: string | null;
        }
      | undefined;
    if (!row) {
      this.reconcileSource("transaction", id, new Map(), this.today(), requestId, operationId);
      return;
    }
    const desired = new Map<string, number>();
    const tracked = this.shouldTrackTransaction(row.id, row.local_date);
    if (!row.deleted_at && this.isEnabled()) {
      if (!row.refunded_at && tracked && row.account_id) {
        const account = this.getAccount(row.account_id);
        const amount = account.currency === "CNY" ? Number(row.amount_minor) : Number(row.account_amount_minor);
        if (!Number.isSafeInteger(amount) || amount <= 0) throw new ConflictError("外币账户交易缺少实际账户金额");
        desired.set(row.account_id, row.kind === "expense" ? -amount : amount);
      } else if (row.refunded_at && (!tracked || !row.account_id) && row.refund_account_id) {
        const account = this.getAccount(row.refund_account_id);
        if (account.currency !== "CNY") throw new ConflictError("旧账退款只能使用人民币账户");
        desired.set(
          row.refund_account_id,
          row.kind === "expense" ? Number(row.amount_minor) : -Number(row.amount_minor)
        );
      }
    }
    this.reconcileSource("transaction", id, desired, row.local_date, requestId, operationId);
  }

  preparePermanentTransactionDeletion(id: string): void {
    this.reconcileSource("transaction", id, new Map(), this.today());
    const net = this.database
      .prepare(
        "SELECT COALESCE(SUM(delta_minor), 0) AS total FROM account_movements WHERE source_type = 'transaction' AND source_id = ?"
      )
      .get(id) as { total: number };
    if (Number(net.total) !== 0) throw new ConflictError("账目资金流水尚未归零，不能永久删除");
    this.database.prepare("DELETE FROM account_movements WHERE source_type = 'transaction' AND source_id = ?").run(id);
  }

  protected movementFromRow(row: MovementDetailRow): AccountMovement {
    const runningAfter = Number(row.running_after);
    const revision: AccountMovement["revision"] =
      Number(row.revision_seq) === 1
        ? "original"
        : runningAfter === 0
          ? "reversal"
          : runningAfter - Number(row.delta_minor) === 0
            ? "restore"
            : "change";
    let description: string | null = null;
    if (row.source_type === "transaction" && row.tx_category_name) {
      description =
        `${row.tx_category_icon ?? ""} ${row.tx_category_name}${row.tx_note ? ` · ${row.tx_note}` : ""}`.trim();
      if (row.tx_refunded_at) description += "（已退款）";
    } else if (row.source_type === "transfer" && row.transfer_from_name) {
      description = `${row.transfer_from_name} → ${row.transfer_to_name ?? "账户"}`;
    } else if (row.source_type === "loan" && row.loan_borrower_name) {
      description = `借给 ${row.loan_borrower_name}${row.loan_purpose ? ` · ${row.loan_purpose}` : ""}`;
    } else if (row.source_type === "loan_repayment" && row.repayment_borrower_name) {
      description = `${row.repayment_borrower_name} 还款`;
    } else if (row.source_type === "adjustment") {
      description = "余额校准";
    }
    return {
      id: row.id,
      accountId: row.account_id,
      accountName: row.account_name,
      currency: row.currency,
      deltaMinor: Number(row.delta_minor),
      sourceType: row.source_type,
      sourceId: row.source_id,
      localDate: row.local_date,
      requestId: row.request_id,
      operationId: row.operation_id,
      reversalOfId: row.reversal_of_id,
      createdAt: row.created_at,
      description,
      revision,
      sourceDeleted: Boolean(
        row.tx_deleted_at || row.transfer_deleted_at || row.loan_deleted_at || row.repayment_deleted_at
      )
    };
  }

  listMovements(rawQuery: Partial<MovementQuery> = {}): AccountMovementList {
    const query = accountMovementQuerySchema.parse(rawQuery);
    const clauses: string[] = [];
    if (!query.sourceType) clauses.push("m.source_type <> 'adjustment'");
    const values: Array<string | number> = [];
    if (query.accountId) {
      clauses.push("m.account_id = ?");
      values.push(query.accountId);
    }
    if (query.sourceType) {
      clauses.push("m.source_type = ?");
      values.push(query.sourceType);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const total = this.database
      .prepare(`SELECT COUNT(*) AS count FROM account_movements m ${where}`)
      .get(...values) as { count: number };
    const order =
      query.sort === "oldest"
        ? "ORDER BY m.local_date ASC, m.created_at ASC, m.movement_rowid ASC"
        : "ORDER BY m.local_date DESC, m.created_at DESC, m.movement_rowid DESC";
    // Movements are append-only, so an edit appends a difference and a delete appends a reversal. The window
    // over each source and account labels those follow-ups; the joins describe what the money was for.
    const rows = this.database
      .prepare(
        `WITH ranked AS (
        SELECT m.*, m.rowid AS movement_rowid,
          ROW_NUMBER() OVER (PARTITION BY m.source_type, m.source_id, m.account_id ORDER BY m.rowid) AS revision_seq,
          SUM(m.delta_minor) OVER (PARTITION BY m.source_type, m.source_id, m.account_id ORDER BY m.rowid
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_after
        FROM account_movements m
      )
      SELECT m.*, a.name AS account_name, a.currency,
        t.note AS tx_note, t.deleted_at AS tx_deleted_at, t.refunded_at AS tx_refunded_at,
        c.name AS tx_category_name, c.icon AS tx_category_icon,
        fa.name AS transfer_from_name, ta.name AS transfer_to_name, tr.deleted_at AS transfer_deleted_at,
        lb.name AS loan_borrower_name, l.purpose AS loan_purpose, l.deleted_at AS loan_deleted_at,
        rb.name AS repayment_borrower_name, r.deleted_at AS repayment_deleted_at
      FROM ranked m
      JOIN accounts a ON a.id = m.account_id
      LEFT JOIN transactions t ON m.source_type = 'transaction' AND t.id = m.source_id
      LEFT JOIN categories c ON c.id = t.category_id
      LEFT JOIN transfers tr ON m.source_type = 'transfer' AND tr.id = m.source_id
      LEFT JOIN accounts fa ON fa.id = tr.from_account_id
      LEFT JOIN accounts ta ON ta.id = tr.to_account_id
      LEFT JOIN loans l ON m.source_type = 'loan' AND l.id = m.source_id
      LEFT JOIN borrowers lb ON lb.id = l.borrower_id
      LEFT JOIN loan_repayments r ON m.source_type = 'loan_repayment' AND r.id = m.source_id
      LEFT JOIN loans rl ON rl.id = r.loan_id
      LEFT JOIN borrowers rb ON rb.id = rl.borrower_id
      ${where} ${order} LIMIT ? OFFSET ?`
      )
      .all(...values, query.pageSize, (query.page - 1) * query.pageSize) as unknown as MovementDetailRow[];
    return {
      items: rows.map((row) => this.movementFromRow(row)),
      total: Number(total.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  desiredLoanImpact(accountId: string | null, amountMinor: number, active: boolean): DesiredImpact {
    return active && accountId ? new Map([[accountId, -amountMinor]]) : new Map();
  }

  desiredRepaymentImpact(accountId: string | null, amountMinor: number, active: boolean): DesiredImpact {
    return active && accountId ? new Map([[accountId, amountMinor]]) : new Map();
  }
}
