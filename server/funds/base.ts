import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { AccountCurrency, AccountMovement, TransactionKind } from "../../shared/types";
import {
  accountCreateSchema,
  accountAdjustmentQuerySchema,
  accountMovementQuerySchema,
  accountPatchSchema,
  adjustmentInputSchema,
  fundsActivationSchema,
  transferInputSchema,
  transferPatchSchema,
  transactionRefundSchema
} from "../../shared/schemas";
import { ConflictError } from "../errors";
import type { LedgerRepository } from "../repository";

export type ActivationInput = z.infer<typeof fundsActivationSchema>;
export type AccountCreateInput = z.infer<typeof accountCreateSchema>;
export type AccountPatchInput = z.infer<typeof accountPatchSchema>;
export type AdjustmentQuery = z.infer<typeof accountAdjustmentQuerySchema>;
export type MovementQuery = z.infer<typeof accountMovementQuerySchema>;
export type TransferInput = z.infer<typeof transferInputSchema>;
export type TransferPatch = z.infer<typeof transferPatchSchema>;
export type AdjustmentInput = z.infer<typeof adjustmentInputSchema>;
export type RefundInput = z.infer<typeof transactionRefundSchema>;
export type SourceType = AccountMovement["sourceType"];

export interface AccountRow {
  id: string;
  name: string;
  icon: string;
  currency: AccountCurrency;
  opening_balance_minor: number;
  opened_on: string;
  is_archived: number;
  created_at: string;
  updated_at: string;
  balance_minor?: number;
}

export interface MovementRow {
  id: string;
  account_id: string;
  account_name?: string;
  currency: AccountCurrency;
  delta_minor: number;
  source_type: SourceType;
  source_id: string;
  local_date: string;
  request_id: string | null;
  operation_id: string | null;
  reversal_of_id: string | null;
  created_at: string;
}

export interface MovementDetailRow extends MovementRow {
  revision_seq: number;
  running_after: number;
  tx_note: string | null;
  tx_deleted_at: string | null;
  tx_refunded_at: string | null;
  tx_category_name: string | null;
  tx_category_icon: string | null;
  transfer_from_name: string | null;
  transfer_to_name: string | null;
  transfer_deleted_at: string | null;
  loan_borrower_name: string | null;
  loan_purpose: string | null;
  loan_deleted_at: string | null;
  repayment_borrower_name: string | null;
  repayment_deleted_at: string | null;
}

export interface TransferRow {
  id: string;
  from_account_id: string;
  to_account_id: string;
  currency: AccountCurrency;
  to_currency: AccountCurrency;
  debited_minor: number;
  credited_minor: number;
  fee_transaction_id: string | null;
  local_date: string;
  note: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface AdjustmentRow {
  id: string;
  account_id: string;
  account_name: string;
  currency: AccountCurrency;
  can_undo: number;
  request_id: string | null;
  target_balance_minor: number;
  delta_minor: number;
  local_date: string;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface TransactionFundingInput {
  transactionId?: string;
  kind: TransactionKind;
  localDate: string;
  amountMinor: number;
  accountId?: string | null;
  accountAmountMinor?: number | null;
}

export interface TransactionAssignmentInput {
  accountId: string;
  transactions: Array<{ id: string; expectedUpdatedAt: string }>;
}

export interface AssignableTransactionRow {
  id: string;
  local_date: string;
  account_id: string | null;
  refunded_at: string | null;
  deleted_at: string | null;
  updated_at: string;
}

export type DesiredImpact = Map<string, number>;
export type ExportRow = Record<string, unknown>;

/** Raw funds tables as written to the full JSON export and the funds CSV files. */
export interface FundsExport {
  enabled: boolean;
  startedOn: string | null;
  accounts: ExportRow[];
  aliases: ExportRow[];
  movements: ExportRow[];
  transfers: ExportRow[];
  adjustments: ExportRow[];
  baselineTransactions: ExportRow[];
}

export function normalizeAccountName(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
}

export interface PersistentRequestRecord<T> {
  hash: string;
  result: T;
  status?: "applied" | "undone";
}

export function hashRequest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function nextIsoAfter(current: string): string {
  const currentMs = Date.parse(current);
  const minimum = Number.isFinite(currentMs) ? currentMs + 1 : Date.now();
  return new Date(Math.max(Date.now(), minimum)).toISOString();
}

export function isoNow(): string {
  return new Date().toISOString();
}

/**
 * Shared plumbing for funds tracking: one SQLite savepoint per write, the settings rows that hold the
 * activation state, and replay-safe requests.
 */
export abstract class FundsBase {
  constructor(
    protected readonly database: DatabaseSync,
    protected readonly ledger: LedgerRepository,
    protected readonly today: () => string
  ) {}

  protected savepoint<T>(work: () => T): T {
    const name = `funds_${randomUUID().replaceAll("-", "")}`;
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

  protected setting(key: string): string | null {
    const row = this.database.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
      { value: string } | undefined;
    return row?.value ?? null;
  }

  protected setSetting(key: string, value: string, now = isoNow()): void {
    this.database
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, now);
  }

  // These records are intentionally retained: expiring them would make an old
  // requestId reusable and could apply the same balance effect again.
  protected persistentRequest<T>(key: string): PersistentRequestRecord<T> | null {
    const value = this.setting(key);
    if (!value) return null;
    try {
      const parsed = JSON.parse(value) as PersistentRequestRecord<T>;
      if (!parsed || typeof parsed.hash !== "string" || !("result" in parsed)) throw new Error("invalid");
      return parsed;
    } catch {
      throw new ConflictError("资金请求记录损坏，请检查账本健康状态");
    }
  }

  protected setPersistentRequest<T>(key: string, record: PersistentRequestRecord<T>, now = isoNow()): void {
    this.setSetting(key, JSON.stringify(record), now);
  }

  isEnabled(): boolean {
    return Boolean(this.setting("funds.started_on"));
  }

  startedOn(): string | null {
    return this.setting("funds.started_on");
  }
}
