import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { Account, Category, Proposal, ProposalStatus, Transaction, TransactionKind } from "../../shared/types";
import type { z } from "zod";
import {
  categoryDispositionSchema,
  categoryInputSchema,
  categoryOrderSchema,
  categoryPatchSchema,
  dailyTotalsQuerySchema,
  proposalInputSchema,
  proposalRevisionInputSchema,
  transactionInputSchema,
  transactionPatchSchema,
  transactionQuerySchema
} from "../../shared/schemas";
import type { FundsService } from "../funds";

export type TransactionInput = z.infer<typeof transactionInputSchema>;
export type TransactionPatch = z.infer<typeof transactionPatchSchema>;
export type CategoryInput = z.infer<typeof categoryInputSchema>;
export type CategoryPatch = z.infer<typeof categoryPatchSchema>;
export type CategoryDisposition = z.infer<typeof categoryDispositionSchema>;
export type CategoryOrder = z.infer<typeof categoryOrderSchema>;
export type TransactionQuery = z.infer<typeof transactionQuerySchema>;
export type DailyTotalsQuery = z.infer<typeof dailyTotalsQuerySchema>;
export type ProposalInput = z.infer<typeof proposalInputSchema>;
export type ProposalRevisionInput = z.infer<typeof proposalRevisionInputSchema>;
export type SqlValue = string | number | null;

export interface ProposalCreateOptions {
  requestId?: string | null;
  requestHash?: string | null;
}

export interface CategoryRow {
  id: string;
  kind: TransactionKind;
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  is_archived: number;
  is_fixed?: number;
  transaction_count?: number;
  created_at: string;
  updated_at: string;
}

export interface TransactionRow {
  id: string;
  kind: TransactionKind;
  amount_minor: number;
  account_amount_minor: number | null;
  currency: "CNY";
  category_id: string;
  local_date: string;
  note: string | null;
  source: "user" | "openclaw" | "system";
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  account_id: string | null;
  refunded_at: string | null;
  refund_account_id: string | null;
  funds_baseline: number;
  account_name?: string | null;
  account_icon?: string | null;
  account_currency?: Account["currency"] | null;
  category_name?: string;
  category_icon?: string;
  category_color?: string;
}

export interface ProposalRow {
  id: string;
  action: "create" | "update" | "delete";
  target_transaction_id: string | null;
  payload: string;
  reason: string | null;
  source: "openclaw" | "system";
  status: ProposalStatus;
  revision: number;
  request_id: string | null;
  request_hash: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface LinkedMatterRow {
  tableName: "loans" | "loan_repayments" | "subscription_payments" | "plans";
  entityType: "loan" | "loan_repayment" | "subscription_payment" | "plan";
  id: string;
  updatedAt: string;
}

export const categorySelect = `SELECT categories.*,
  (SELECT COUNT(*) FROM transactions WHERE transactions.category_id = categories.id) AS transaction_count
  FROM categories`;

export const transactionSelect = `SELECT t.id, t.kind, t.amount_minor, t.account_amount_minor, t.currency, t.category_id,
  t.local_date, t.note, t.source, t.created_at, t.updated_at, t.deleted_at,
  t.account_id, t.refunded_at, t.refund_account_id,
  CASE WHEN fb.transaction_id IS NULL THEN 0 ELSE 1 END AS funds_baseline,
  c.name AS category_name, c.icon AS category_icon, c.color AS category_color,
  a.name AS account_name, a.icon AS account_icon, a.currency AS account_currency
  FROM transactions t
  JOIN categories c ON c.id = t.category_id
  LEFT JOIN accounts a ON a.id = t.account_id
  LEFT JOIN funds_baseline_transactions fb ON fb.transaction_id = t.id`;

export function mapCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    icon: row.icon,
    color: row.color,
    sortOrder: Number(row.sort_order),
    isArchived: Boolean(row.is_archived),
    isFixed: Boolean(row.is_fixed),
    transactionCount: Number(row.transaction_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function mapTransaction(row: TransactionRow): Transaction {
  return {
    id: row.id,
    kind: row.kind,
    amountMinor: Number(row.amount_minor),
    accountAmountMinor: row.account_amount_minor === null ? null : Number(row.account_amount_minor),
    currency: "CNY",
    categoryId: row.category_id,
    category: row.category_name
      ? {
          id: row.category_id,
          name: row.category_name,
          icon: row.category_icon ?? "✦",
          color: row.category_color ?? "#7A7A73"
        }
      : undefined,
    accountId: row.account_id,
    account:
      row.account_id && row.account_name
        ? {
            id: row.account_id,
            name: row.account_name,
            icon: row.account_icon ?? "账",
            currency: row.account_currency ?? "CNY"
          }
        : null,
    fundsBaseline: Boolean(row.funds_baseline),
    refundedAt: row.refunded_at,
    refundAccountId: row.refund_account_id,
    localDate: row.local_date,
    note: row.note,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at
  };
}

export function mapProposal(row: ProposalRow): Proposal {
  return {
    id: row.id,
    action: row.action,
    targetTransactionId: row.target_transaction_id,
    payload: JSON.parse(row.payload) as Record<string, unknown>,
    reason: row.reason,
    source: row.source,
    status: row.status,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at
  };
}

/**
 * Transaction search matches the note, the category name, or an exact amount
 * ("35", "35.5", "¥35.50"). Callers must join categories as `c`.
 */
export function transactionSearchClause(search: string): { sql: string; values: SqlValue[] } {
  const term = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  const textMatch = "COALESCE(t.note, '') LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\'";
  const amount = /^[¥￥]?\s*(\d{1,9})(?:\.(\d{1,2}))?$/.exec(search.trim());
  if (!amount) return { sql: `(${textMatch})`, values: [term, term] };
  const amountMinor = Number(amount[1]) * 100 + Number((amount[2] ?? "").padEnd(2, "0"));
  return { sql: `(${textMatch} OR t.amount_minor = ?)`, values: [term, term, amountMinor] };
}

/**
 * Shared plumbing for the ledger: the database handle, one SQLite savepoint per write, the audit log,
 * and the funds service attached after construction.
 */
export abstract class LedgerBase {
  protected funds: FundsService | null = null;

  constructor(protected readonly database: DatabaseSync) {}

  attachFundsService(funds: FundsService): void {
    this.funds = funds;
  }

  protected savepoint<T>(work: () => T): T {
    const name = `ledger_${randomUUID().replaceAll("-", "")}`;
    this.database.exec(`SAVEPOINT ${name}`);
    try {
      const result = work();
      this.database.exec(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      this.database.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      this.database.exec(`RELEASE SAVEPOINT ${name}`);
      throw error;
    }
  }

  audit(
    actor: "user" | "openclaw" | "system",
    action: string,
    entity: string,
    entityId?: string | null,
    metadata?: Record<string, unknown>
  ): void {
    this.database
      .prepare(
        `INSERT INTO audit_logs(id, actor, action, entity, entity_id, metadata, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        actor,
        action,
        entity,
        entityId ?? null,
        metadata ? JSON.stringify(metadata) : null,
        new Date().toISOString()
      );
  }
}
