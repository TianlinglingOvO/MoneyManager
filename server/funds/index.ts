import { randomUUID } from "node:crypto";
import type { Account, Transaction } from "../../shared/types";
import { accountPatchSchema, transactionRefundSchema } from "../../shared/schemas";
import { ConflictError } from "../errors";
import {
  normalizeAccountName,
  hashRequest,
  nextIsoAfter,
  type AccountPatchInput,
  type RefundInput,
  type SourceType,
  type ExportRow,
  type FundsExport
} from "./base";
import { AdjustmentFunds } from "./adjustments";

export type { FundsExport } from "./base";

/**
 * The funds service used by REST routes, MCP tools, matters and health checks. Methods live in one
 * file per concern, layered base → accounts → movements → transfers → adjustments, each calling only
 * the ones below it; operations that span several concerns (an account edit that calibrates, the full
 * reconcile, refunds, the export) sit here.
 */
export class FundsService extends AdjustmentFunds {
  updateAccount(id: string, rawInput: AccountPatchInput): Account {
    const input = accountPatchSchema.parse(rawInput);
    const balanceRequestKey = input.balanceChange
      ? `funds.account_balance_request.${input.balanceChange.requestId}`
      : null;
    const balanceRequestHash = input.balanceChange
      ? hashRequest({
          accountId: id,
          name: input.name,
          icon: input.icon,
          currency: input.currency,
          aliases: input.aliases,
          balanceChange: input.balanceChange
        })
      : null;
    if (balanceRequestKey && balanceRequestHash) {
      const replay = this.persistentRequest<Account>(balanceRequestKey);
      if (replay) {
        if (replay.hash !== balanceRequestHash) throw new ConflictError("requestId 已用于另一笔账户余额修改");
        return replay.result;
      }
    }
    return this.savepoint(() => {
      const current = this.getAccount(id);
      if (current.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("账户已经更新，请刷新后重试");

      const name = input.name ?? current.name;
      const aliases = input.aliases ?? current.aliases;
      const currency = input.currency ?? current.currency;
      const isUnused = this.isAccountUnused(id);
      const isDefault = [
        this.setting("funds.default_expense_account_id"),
        this.setting("funds.default_income_account_id")
      ].includes(id);

      if (currency !== current.currency) {
        if (isDefault) throw new ConflictError("默认账户不能修改币种，请先更换默认账户");
        if (!isUnused) throw new ConflictError("已有资金流水或业务引用的账户不能修改币种");
      }
      if (input.balanceChange && current.isArchived) {
        throw new ConflictError("停用账户不能校准余额");
      }

      this.assertAccountIdentityAvailable(name, aliases, id);
      const openingBalanceMinor =
        input.balanceChange && isUnused ? input.balanceChange.targetBalanceMinor : current.openingBalanceMinor;
      const now = nextIsoAfter(current.updatedAt);
      const result = this.database
        .prepare(
          `UPDATE accounts SET name = ?, normalized_name = ?, icon = ?, currency = ?,
        opening_balance_minor = ?, updated_at = ? WHERE id = ? AND updated_at = ?`
        )
        .run(
          name,
          normalizeAccountName(name),
          input.icon ?? current.icon,
          currency,
          openingBalanceMinor,
          now,
          id,
          input.expectedUpdatedAt
        );
      if (Number(result.changes) !== 1) throw new ConflictError("账户已经更新，请刷新后重试");

      if (input.aliases) {
        this.database.prepare("DELETE FROM account_aliases WHERE account_id = ?").run(id);
        const insert = this.database.prepare(
          "INSERT INTO account_aliases(id, account_id, alias, normalized_alias, created_at) VALUES (?, ?, ?, ?, ?)"
        );
        aliases.forEach((alias) => insert.run(randomUUID(), id, alias, normalizeAccountName(alias), now));
      }

      if (input.balanceChange && !isUnused && input.balanceChange.targetBalanceMinor !== current.balanceMinor) {
        this.createAdjustment(
          {
            accountId: id,
            targetBalanceMinor: input.balanceChange.targetBalanceMinor,
            localDate: input.balanceChange.localDate,
            note: input.balanceChange.note,
            requestId: input.balanceChange.requestId
          },
          "user"
        );
      }

      this.ledger.audit("user", "account.update", "account", id, {
        changedFields: Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      });
      const updated = this.getAccount(id);
      if (balanceRequestKey && balanceRequestHash) {
        this.setPersistentRequest(
          balanceRequestKey,
          {
            hash: balanceRequestHash,
            result: updated,
            status: "applied"
          },
          now
        );
      }
      return updated;
    });
  }

  reconcileAllSources(operationId?: string | null): void {
    const refs = new Map<string, { sourceType: SourceType; sourceId: string }>();
    const remember = (sourceType: SourceType, sourceId: string) =>
      refs.set(`${sourceType}:${sourceId}`, { sourceType, sourceId });
    (
      this.database.prepare("SELECT DISTINCT source_type, source_id FROM account_movements").all() as unknown as Array<{
        source_type: SourceType;
        source_id: string;
      }>
    ).forEach((row) => remember(row.source_type, row.source_id));
    (
      this.database
        .prepare(
          `SELECT 'transaction' AS source_type, id AS source_id FROM transactions
      UNION ALL SELECT 'loan', id FROM loans
      UNION ALL SELECT 'loan_repayment', id FROM loan_repayments
      UNION ALL SELECT 'transfer', id FROM transfers
      UNION ALL SELECT 'adjustment', id FROM account_adjustments`
        )
        .all() as unknown as Array<{ source_type: SourceType; source_id: string }>
    ).forEach((row) => remember(row.source_type, row.source_id));

    refs.forEach(({ sourceType, sourceId }) => {
      if (sourceType === "transaction") {
        this.reconcileTransaction(sourceId, null, operationId);
        return;
      }
      if (sourceType === "transfer") {
        const row = this.database.prepare("SELECT id FROM transfers WHERE id = ?").get(sourceId);
        if (row) this.reconcileTransfer(sourceId, null);
        else this.reconcileSource(sourceType, sourceId, new Map(), this.today(), null, operationId);
        return;
      }
      if (sourceType === "loan") {
        const row = this.database
          .prepare("SELECT account_id, principal_minor, local_date, deleted_at FROM loans WHERE id = ?")
          .get(sourceId) as
          | { account_id: string | null; principal_minor: number; local_date: string; deleted_at: string | null }
          | undefined;
        const active = Boolean(row && !row.deleted_at && this.startedOn() && row.local_date >= this.startedOn()!);
        this.reconcileSource(
          sourceType,
          sourceId,
          row ? this.desiredLoanImpact(row.account_id, Number(row.principal_minor), active) : new Map(),
          row?.local_date ?? this.today(),
          null,
          operationId
        );
        return;
      }
      if (sourceType === "loan_repayment") {
        const row = this.database
          .prepare("SELECT account_id, amount_minor, local_date, deleted_at FROM loan_repayments WHERE id = ?")
          .get(sourceId) as
          | { account_id: string | null; amount_minor: number; local_date: string; deleted_at: string | null }
          | undefined;
        const active = Boolean(row && !row.deleted_at && this.startedOn() && row.local_date >= this.startedOn()!);
        this.reconcileSource(
          sourceType,
          sourceId,
          row ? this.desiredRepaymentImpact(row.account_id, Number(row.amount_minor), active) : new Map(),
          row?.local_date ?? this.today(),
          null,
          operationId
        );
        return;
      }
      const row = this.database
        .prepare("SELECT account_id, delta_minor, local_date FROM account_adjustments WHERE id = ?")
        .get(sourceId) as { account_id: string; delta_minor: number; local_date: string } | undefined;
      this.reconcileSource(
        sourceType,
        sourceId,
        row ? new Map([[row.account_id, Number(row.delta_minor)]]) : new Map(),
        row?.local_date ?? this.today(),
        null,
        operationId
      );
    });
  }

  refundTransaction(id: string, rawInput: RefundInput): Transaction {
    const input = transactionRefundSchema.parse(rawInput);
    const transaction = this.ledger.getTransaction(id, false);
    if (transaction.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("这笔账已经更新，请刷新后重试");
    if (transaction.refundedAt) throw new ConflictError("这笔账已经退款");
    const linkedPayment = this.database
      .prepare(
        `SELECT p.id, p.subscription_id, p.created_at,
      p.next_billing_date_before, p.next_billing_date_after, s.next_billing_date AS subscription_next
      FROM subscription_payments p JOIN subscriptions s ON s.id = p.subscription_id
      WHERE p.ledger_transaction_id = ? AND p.deleted_at IS NULL AND p.refunded_at IS NULL`
      )
      .get(id) as
      | {
          id: string;
          subscription_id: string;
          created_at: string;
          next_billing_date_before: string | null;
          next_billing_date_after: string | null;
          subscription_next: string | null;
        }
      | undefined;
    if (linkedPayment) {
      const later = this.database
        .prepare(
          `SELECT COUNT(*) AS count FROM subscription_payments
        WHERE subscription_id = ? AND id <> ? AND deleted_at IS NULL AND refunded_at IS NULL AND created_at > ?`
        )
        .get(linkedPayment.subscription_id, linkedPayment.id, linkedPayment.created_at) as { count: number };
      if (Number(later.count) > 0) throw new ConflictError("这笔订阅付款之后已有新续费，不能直接退款");
      if (
        linkedPayment.next_billing_date_before !== linkedPayment.next_billing_date_after &&
        linkedPayment.subscription_next !== linkedPayment.next_billing_date_after
      ) {
        throw new ConflictError("订阅续费日期后来已经改变，不能覆盖新状态");
      }
    }
    let refundAccountId = transaction.accountId;
    if (!transaction.accountId || !this.shouldTrackTransaction(transaction.id, transaction.localDate)) {
      if (!input.accountId) throw new ConflictError("这笔旧账退款时需要选择实际收款账户");
      const refundAccount = this.activeAccount(input.accountId);
      if (refundAccount.currency !== "CNY") throw new ConflictError("旧账退款只能使用人民币账户");
      refundAccountId = refundAccount.id;
    }
    return this.savepoint(() => {
      const now = nextIsoAfter(input.expectedUpdatedAt);
      const result = this.database
        .prepare(
          `UPDATE transactions SET refunded_at = ?, refund_account_id = ?, updated_at = ?
        WHERE id = ? AND updated_at = ? AND refunded_at IS NULL AND deleted_at IS NULL`
        )
        .run(now, refundAccountId, now, id, input.expectedUpdatedAt);
      if (Number(result.changes) !== 1) throw new ConflictError("这笔账已经更新，请刷新后重试");
      if (linkedPayment) {
        this.database
          .prepare("UPDATE subscription_payments SET refunded_at = ?, updated_at = ? WHERE id = ?")
          .run(now, now, linkedPayment.id);
        if (linkedPayment.next_billing_date_before !== linkedPayment.next_billing_date_after) {
          this.database
            .prepare("UPDATE subscriptions SET next_billing_date = ?, updated_at = ? WHERE id = ?")
            .run(linkedPayment.next_billing_date_before, now, linkedPayment.subscription_id);
        }
      }
      this.reconcileTransaction(id, input.requestId);
      this.ledger.audit("user", "transaction.refund", "transaction", id);
      return this.ledger.getTransaction(id);
    });
  }

  undoTransactionRefund(id: string, rawInput: RefundInput): Transaction {
    const input = transactionRefundSchema.parse(rawInput);
    const transaction = this.ledger.getTransaction(id, false);
    if (transaction.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("这笔账已经更新，请刷新后重试");
    if (!transaction.refundedAt) throw new ConflictError("这笔账尚未退款");
    const linkedPayment = this.database
      .prepare(
        `SELECT p.id, p.subscription_id,
      p.next_billing_date_before, p.next_billing_date_after, s.next_billing_date AS subscription_next
      FROM subscription_payments p JOIN subscriptions s ON s.id = p.subscription_id
      WHERE p.ledger_transaction_id = ? AND p.deleted_at IS NULL AND p.refunded_at IS NOT NULL`
      )
      .get(id) as
      | {
          id: string;
          subscription_id: string;
          next_billing_date_before: string | null;
          next_billing_date_after: string | null;
          subscription_next: string | null;
        }
      | undefined;
    if (
      linkedPayment &&
      linkedPayment.next_billing_date_before !== linkedPayment.next_billing_date_after &&
      linkedPayment.subscription_next !== linkedPayment.next_billing_date_before
    ) {
      throw new ConflictError("订阅续费日期后来已经改变，不能撤销退款");
    }
    return this.savepoint(() => {
      const now = nextIsoAfter(input.expectedUpdatedAt);
      const result = this.database
        .prepare(
          `UPDATE transactions SET refunded_at = NULL, refund_account_id = NULL, updated_at = ?
        WHERE id = ? AND updated_at = ? AND refunded_at IS NOT NULL AND deleted_at IS NULL`
        )
        .run(now, id, input.expectedUpdatedAt);
      if (Number(result.changes) !== 1) throw new ConflictError("这笔账已经更新，请刷新后重试");
      if (linkedPayment) {
        this.database
          .prepare("UPDATE subscription_payments SET refunded_at = NULL, updated_at = ? WHERE id = ?")
          .run(now, linkedPayment.id);
        if (linkedPayment.next_billing_date_before !== linkedPayment.next_billing_date_after) {
          this.database
            .prepare("UPDATE subscriptions SET next_billing_date = ?, updated_at = ? WHERE id = ?")
            .run(linkedPayment.next_billing_date_after, now, linkedPayment.subscription_id);
        }
      }
      this.reconcileTransaction(id, input.requestId);
      this.ledger.audit("user", "transaction.refund.undo", "transaction", id);
      return this.ledger.getTransaction(id);
    });
  }

  exportData(): { funds: FundsExport } {
    const accounts = this.database
      .prepare(
        `SELECT id, name, icon, currency, opening_balance_minor AS openingBalanceMinor,
      opened_on AS openedOn, is_archived AS isArchived, created_at AS createdAt, updated_at AS updatedAt
      FROM accounts ORDER BY created_at, id`
      )
      .all() as ExportRow[];
    const aliases = this.database
      .prepare(
        `SELECT account_id AS accountId, alias, created_at AS createdAt
      FROM account_aliases ORDER BY account_id, created_at, id`
      )
      .all() as ExportRow[];
    const movements = this.database
      .prepare(
        `SELECT m.id, m.account_id AS accountId, a.currency,
      m.delta_minor AS deltaMinor, m.source_type AS sourceType, m.source_id AS sourceId,
      m.local_date AS localDate, m.request_id AS requestId, m.operation_id AS operationId,
      m.reversal_of_id AS reversalOfId, m.created_at AS createdAt
      FROM account_movements m JOIN accounts a ON a.id = m.account_id ORDER BY m.created_at, m.rowid`
      )
      .all() as ExportRow[];
    const transfers = this.database
      .prepare(
        `SELECT t.id, t.from_account_id AS fromAccountId,
      t.to_account_id AS toAccountId, a.currency, t.debited_minor AS debitedMinor,
      t.credited_minor AS creditedMinor, t.fee_transaction_id AS feeTransactionId,
      t.local_date AS localDate, t.note, t.request_id AS requestId, t.created_at AS createdAt,
      t.updated_at AS updatedAt, t.deleted_at AS deletedAt, b.currency AS toCurrency FROM transfers t
      JOIN accounts a ON a.id = t.from_account_id JOIN accounts b ON b.id = t.to_account_id
      ORDER BY t.created_at, t.id`
      )
      .all() as ExportRow[];
    const adjustments = this.database
      .prepare(
        `SELECT x.id, x.account_id AS accountId, a.currency,
      x.target_balance_minor AS targetBalanceMinor, x.delta_minor AS deltaMinor, x.local_date AS localDate,
      x.note, x.request_id AS requestId, x.created_at AS createdAt, x.updated_at AS updatedAt
      FROM account_adjustments x JOIN accounts a ON a.id = x.account_id ORDER BY x.created_at, x.id`
      )
      .all() as ExportRow[];
    const baselineTransactions = this.database
      .prepare(
        `SELECT transaction_id AS transactionId, captured_at AS capturedAt
      FROM funds_baseline_transactions ORDER BY captured_at, transaction_id`
      )
      .all() as ExportRow[];
    return {
      funds: {
        enabled: this.isEnabled(),
        startedOn: this.startedOn(),
        accounts,
        aliases,
        movements,
        transfers,
        adjustments,
        baselineTransactions
      }
    };
  }
}
