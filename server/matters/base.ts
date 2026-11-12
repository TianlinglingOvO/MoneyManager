import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import type { z } from "zod";
import type { LedgerLink, MatterCurrency } from "../../shared/types";
import {
  borrowerInputSchema,
  borrowerPatchSchema,
  ledgerLinkInputSchema,
  loanCreateInputSchema,
  loanInputSchema,
  loanPatchSchema,
  matterQuerySchema,
  planCompleteSchema,
  planInputSchema,
  planPatchSchema,
  planQuerySchema,
  repaymentInputSchema,
  repaymentPatchSchema,
  subscriptionInputSchema,
  subscriptionPatchSchema,
  subscriptionPaymentInputSchema,
  subscriptionPaymentPatchSchema
} from "../../shared/schemas";
import type { FundsService } from "../funds";
import { ConflictError } from "../errors";
import { ledgerDate, resolveTimezone, type TimezoneSource } from "../ledger-date";
import { LedgerRepository } from "../repository";

export type BorrowerInput = z.infer<typeof borrowerInputSchema>;
export type BorrowerPatch = z.infer<typeof borrowerPatchSchema>;
export type MatterQuery = z.infer<typeof matterQuerySchema>;
export type LoanInput = z.infer<typeof loanInputSchema>;
export type LoanCreateInput = z.infer<typeof loanCreateInputSchema>;
export type LoanPatch = z.infer<typeof loanPatchSchema>;
export type RepaymentInput = z.infer<typeof repaymentInputSchema>;
export type RepaymentPatch = z.infer<typeof repaymentPatchSchema>;
export type SubscriptionInput = z.infer<typeof subscriptionInputSchema>;
export type SubscriptionPatch = z.infer<typeof subscriptionPatchSchema>;
export type PaymentInput = z.infer<typeof subscriptionPaymentInputSchema>;
export type PaymentPatch = z.infer<typeof subscriptionPaymentPatchSchema>;
export type PlanInput = z.input<typeof planInputSchema>;
export type PlanPatch = z.input<typeof planPatchSchema>;
export type PlanCompleteInput = z.input<typeof planCompleteSchema>;
export type PlanQuery = z.input<typeof planQuerySchema>;
export type LinkInput = z.infer<typeof ledgerLinkInputSchema>;

export type Actor = "user" | "openclaw" | "system";
export type IdempotencyOptions = { idempotencyKey?: string | null; actor?: Actor };
export type SqlValue = string | number | null;

export interface BorrowerRow {
  id: string;
  name: string;
  note: string | null;
  is_archived: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  total_lent_minor?: number;
  total_repaid_minor?: number;
  outstanding_minor?: number;
}

export interface LoanRow {
  id: string;
  borrower_id: string;
  borrower_name?: string;
  principal_minor: number;
  local_date: string;
  purpose: string | null;
  note: string | null;
  ledger_link_mode: "none" | "existing" | "create";
  ledger_transaction_id: string | null;
  created_at: string;
  account_id: string | null;
  updated_at: string;
  deleted_at: string | null;
  repaid_minor?: number;
}

export interface RepaymentRow {
  id: string;
  loan_id: string;
  amount_minor: number;
  local_date: string;
  note: string | null;
  ledger_link_mode: "none" | "existing" | "create";
  ledger_transaction_id: string | null;
  created_at: string;
  account_id: string | null;
  updated_at: string;
  deleted_at: string | null;
}

export interface SubscriptionRow {
  id: string;
  name: string;
  plan: string | null;
  start_date: string;
  recurring_amount_minor: number;
  currency: MatterCurrency;
  cycle: "month" | "year" | "custom";
  custom_days: number | null;
  next_billing_date: string | null;
  reminder_days: number;
  status: "active" | "paused" | "cancelled";
  website: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PlanRow {
  id: string;
  title: string;
  amount_minor: number | null;
  due_date: string | null;
  reminder_days: number;
  status: "open" | "completed" | "cancelled";
  note: string | null;
  completed_at: string | null;
  ledger_link_mode: "none" | "existing" | "create";
  ledger_transaction_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PaymentRow {
  id: string;
  subscription_id: string;
  amount_minor: number;
  currency: MatterCurrency;
  local_date: string;
  note: string | null;
  payment_type: "initial" | "renewal" | "manual";
  ledger_link_mode: "none" | "existing" | "create";
  ledger_transaction_id: string | null;
  refunded_at: string | null;
  next_billing_date_before: string | null;
  next_billing_date_after: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export function mapLink(
  mode: "none" | "existing" | "create",
  transactionId: string | null,
  amountMinor: number | null,
  currency: MatterCurrency,
  accountAmountMinor: number | null = null
): LedgerLink {
  return {
    mode,
    transactionId,
    amountMinor: amountMinor == null ? null : Number(amountMinor),
    accountAmountMinor,
    currency
  };
}

/**
 * What every matter domain shares: the ledger clock, one SQLite savepoint per write,
 * idempotent replays, auditing, version checks and ledger-link validation.
 */
export abstract class MattersBase {
  constructor(
    protected readonly database: DatabaseSync,
    protected readonly ledger: LedgerRepository,
    protected readonly timezone: TimezoneSource = "Asia/Shanghai",
    protected readonly funds: FundsService | null = null
  ) {}

  /** Today in the ledger timezone, read live so a timezone change applies without a restart. */
  protected today(): string {
    return ledgerDate(resolveTimezone(this.timezone));
  }

  protected transaction<T>(work: () => T): T {
    const savepoint = `matter_${randomUUID().replaceAll("-", "")}`;
    this.database.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = work();
      this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  }

  protected executeIdempotent<T>(options: IdempotencyOptions, operation: string, request: unknown, work: () => T): T {
    const key = options.idempotencyKey?.trim() || null;
    if (!key) return this.transaction(work);
    if (key.length > 128) throw new ConflictError("幂等键过长");
    const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    const existing = this.database
      .prepare("SELECT operation, request_hash, result_json FROM matter_idempotency WHERE idempotency_key = ?")
      .get(key) as { operation: string; request_hash: string; result_json: string } | undefined;
    if (existing) {
      if (existing.operation !== operation || existing.request_hash !== hash)
        throw new ConflictError("幂等键已经用于其他请求");
      return JSON.parse(existing.result_json) as T;
    }
    return this.transaction(() => {
      const race = this.database
        .prepare("SELECT operation, request_hash, result_json FROM matter_idempotency WHERE idempotency_key = ?")
        .get(key) as { operation: string; request_hash: string; result_json: string } | undefined;
      if (race) {
        if (race.operation !== operation || race.request_hash !== hash)
          throw new ConflictError("幂等键已经用于其他请求");
        return JSON.parse(race.result_json) as T;
      }
      const result = work();
      this.database
        .prepare(
          "INSERT INTO matter_idempotency(idempotency_key, operation, request_hash, result_json, created_at) VALUES (?, ?, ?, ?, ?)"
        )
        .run(key, operation, hash, JSON.stringify(result), new Date().toISOString());
      return result;
    });
  }

  protected audit(actor: Actor, action: string, entity: string, entityId: string | null, fields?: string[]): void {
    this.ledger.audit(actor, action, entity, entityId, fields ? { changedFields: fields } : undefined);
  }

  protected assertExpected(current: string, expected?: string | null): void {
    if (expected && current !== expected) throw new ConflictError("记录已经更新，请刷新后重试");
  }

  protected getLedgerLinkTransaction(
    link: LinkInput | undefined,
    expectedKind: "expense" | "income",
    amountMinor: number,
    currency: MatterCurrency,
    localDate: string,
    note: string | null = null
  ): { mode: "none" | "existing" | "create"; transactionId: string | null; amountMinor: number | null } {
    const input = ledgerLinkInputSchema.parse(link ?? { mode: "none" });
    if (input.mode === "none") return { mode: "none", transactionId: null, amountMinor: null };
    if (input.mode === "existing") {
      const transaction = this.ledger.getTransaction(input.transactionId!, false);
      if (transaction.kind !== expectedKind) throw new ConflictError("关联账目的收支类型不正确");
      if (currency === "CNY" && transaction.amountMinor !== amountMinor)
        throw new ConflictError("关联账目金额必须与事项金额一致");
      this.assertLedgerTransactionUnused(input.transactionId!);
      return { mode: "existing", transactionId: input.transactionId!, amountMinor: transaction.amountMinor };
    }
    const ledgerAmount = currency === "CNY" ? amountMinor : input.ledgerAmountMinor;
    let accountAmountMinor = input.accountAmountMinor;
    if (input.accountId && this.funds) {
      const account = this.funds.getAccount(input.accountId, false);
      if (account.currency === "CNY") accountAmountMinor = undefined;
      else if (account.currency === "USD" && currency === "USD" && accountAmountMinor === undefined)
        accountAmountMinor = amountMinor;
    }
    if (!ledgerAmount) throw new ConflictError("美元事项创建账目时必须填写实际人民币金额");
    const transaction = this.ledger.createTransaction(
      {
        kind: expectedKind,
        amountMinor: ledgerAmount,
        categoryId: input.categoryId!,
        localDate,
        note,
        accountId: input.accountId,
        accountAmountMinor
      },
      { source: "user", actor: "user", idempotencyKey: `matter-ledger:${randomUUID()}` }
    );
    return { mode: "create", transactionId: transaction.id, amountMinor: transaction.amountMinor };
  }

  protected assertLedgerTransactionUnused(transactionId: string): void {
    const row = this.database
      .prepare(
        `SELECT 1 AS value FROM loans WHERE ledger_transaction_id = ?
      UNION ALL SELECT 1 FROM loan_repayments WHERE ledger_transaction_id = ?
      UNION ALL SELECT 1 FROM subscription_payments WHERE ledger_transaction_id = ?
      UNION ALL SELECT 1 FROM plans WHERE ledger_transaction_id = ? LIMIT 1`
      )
      .get(transactionId, transactionId, transactionId, transactionId);
    if (row) throw new ConflictError("这个账目已经关联了其他财务事项");
  }

  protected resolveMatterAccount(
    kind: "expense" | "income",
    localDate: string,
    requested?: string | null
  ): string | null {
    return this.funds ? this.funds.resolveTransactionAccount(kind, localDate, requested) : (requested ?? null);
  }

  protected allPages<T>(
    fetchPage: (page: number) => { items: T[]; total: number; page: number; pageSize: number }
  ): T[] {
    const items: T[] = [];
    let page = 1;
    while (true) {
      const result = fetchPage(page);
      items.push(...result.items);
      if (items.length >= result.total || result.items.length === 0) return items;
      page += 1;
    }
  }

  /** Drops matter records that have sat in the trash for more than 30 days. */
  purgeExpiredTrash(now = new Date()): number {
    const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const result = this.transaction(() => {
      let count = 0;
      count += Number(
        this.database.prepare("DELETE FROM loan_repayments WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff)
          .changes
      );
      count += Number(
        this.database
          .prepare("DELETE FROM subscription_payments WHERE deleted_at IS NOT NULL AND deleted_at < ?")
          .run(cutoff).changes
      );
      count += Number(
        this.database.prepare("DELETE FROM loans WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff).changes
      );
      count += Number(
        this.database.prepare("DELETE FROM subscriptions WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff)
          .changes
      );
      count += Number(
        this.database.prepare("DELETE FROM plans WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff).changes
      );
      count += Number(
        this.database.prepare("DELETE FROM borrowers WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff)
          .changes
      );
      count += Number(this.database.prepare("DELETE FROM matter_idempotency WHERE created_at < ?").run(cutoff).changes);
      return count;
    });
    return result;
  }
}
