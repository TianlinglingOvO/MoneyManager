import { randomUUID } from "node:crypto";
import type { AccountCurrency, Transfer } from "../../shared/types";
import { transferInputSchema, transferPatchSchema } from "../../shared/schemas";
import { transferAmountError, transferFeeMinor } from "../../shared/transfer-amounts";
import { ConflictError, NotFoundError } from "../errors";
import { isoNow, nextIsoAfter, type TransferInput, type TransferPatch, type TransferRow } from "./base";
import { MovementFunds } from "./movements";

/**
 * Post each side in its account currency. Only transfers between CNY accounts can create a fee expense.
 */
export abstract class TransferFunds extends MovementFunds {
  protected transferFromRow(row: TransferRow): Transfer {
    return {
      id: row.id,
      fromAccountId: row.from_account_id,
      toAccountId: row.to_account_id,
      currency: row.currency,
      toCurrency: row.to_currency,
      debitedMinor: Number(row.debited_minor),
      creditedMinor: Number(row.credited_minor),
      feeMinor: transferFeeMinor(row.currency, row.to_currency, Number(row.debited_minor), Number(row.credited_minor)),
      feeTransactionId: row.fee_transaction_id,
      localDate: row.local_date,
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at
    };
  }

  getTransfer(id: string): Transfer {
    const row = this.database
      .prepare(
        `SELECT t.*, source.currency, destination.currency AS to_currency FROM transfers t
      JOIN accounts source ON source.id = t.from_account_id
      JOIN accounts destination ON destination.id = t.to_account_id WHERE t.id = ?`
      )
      .get(id) as TransferRow | undefined;
    if (!row) throw new NotFoundError("转账不存在");
    return this.transferFromRow(row);
  }

  listTransfers(includeDeleted = false): Transfer[] {
    const where = includeDeleted ? "" : "WHERE t.deleted_at IS NULL";
    return (
      this.database
        .prepare(
          `SELECT t.*, source.currency, destination.currency AS to_currency FROM transfers t
      JOIN accounts source ON source.id = t.from_account_id
      JOIN accounts destination ON destination.id = t.to_account_id
      ${where} ORDER BY t.local_date DESC, t.created_at DESC`
        )
        .all() as unknown as TransferRow[]
    ).map((row) => this.transferFromRow(row));
  }

  protected reconcileTransfer(id: string, requestId?: string | null): void {
    const transfer = this.getTransfer(id);
    const desired = new Map<string, number>();
    if (!transfer.deletedAt) {
      desired.set(transfer.fromAccountId, -(transfer.debitedMinor - transfer.feeMinor));
      desired.set(transfer.toAccountId, transfer.creditedMinor);
    }
    this.reconcileSource("transfer", id, desired, transfer.localDate, requestId);
  }

  protected validateTransferAmounts(
    fromCurrency: AccountCurrency,
    toCurrency: AccountCurrency,
    debitedMinor: number,
    creditedMinor: number
  ): number {
    const error = transferAmountError(fromCurrency, toCurrency, debitedMinor, creditedMinor);
    if (error) throw new ConflictError(error);
    return transferFeeMinor(fromCurrency, toCurrency, debitedMinor, creditedMinor);
  }

  createTransfer(rawInput: TransferInput): Transfer {
    const input = transferInputSchema.parse(rawInput);
    const existing = this.database.prepare("SELECT id FROM transfers WHERE request_id = ?").get(input.requestId) as
      { id: string } | undefined;
    if (existing) return this.getTransfer(existing.id);
    if (!this.isEnabled()) throw new ConflictError("请先启用资金追踪");
    const feeMinor = this.validateTransferAmounts(
      this.activeAccount(input.fromAccountId).currency,
      this.activeAccount(input.toAccountId).currency,
      input.debitedMinor,
      input.creditedMinor
    );
    return this.savepoint(() => {
      let feeTransactionId: string | null = null;
      if (feeMinor > 0) {
        const categoryId = input.feeCategoryId ?? this.setting("funds.default_fee_category_id");
        if (!categoryId) throw new ConflictError("请先选择手续费支出分类");
        const category = this.ledger.getCategory(categoryId);
        if (category.kind !== "expense" || category.isArchived)
          throw new ConflictError("手续费分类必须是可用的支出分类");
        const fee = this.ledger.createTransaction(
          {
            kind: "expense",
            amountMinor: feeMinor,
            categoryId,
            localDate: input.localDate,
            note: input.note ? `转账手续费：${input.note}` : "转账手续费",
            accountId: input.fromAccountId
          },
          { source: "user", actor: "user", idempotencyKey: `transfer-fee:${input.requestId}` }
        );
        feeTransactionId = fee.id;
      }
      const now = isoNow();
      const id = randomUUID();
      this.database
        .prepare(
          `INSERT INTO transfers(
        id, from_account_id, to_account_id, debited_minor, credited_minor, fee_transaction_id,
        local_date, note, request_id, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          id,
          input.fromAccountId,
          input.toAccountId,
          input.debitedMinor,
          input.creditedMinor,
          feeTransactionId,
          input.localDate,
          input.note?.trim() || null,
          input.requestId,
          now,
          now
        );
      this.reconcileTransfer(id, input.requestId);
      this.ledger.audit("user", "transfer.create", "transfer", id, { hasFee: feeMinor > 0 });
      return this.getTransfer(id);
    });
  }

  updateTransfer(id: string, rawPatch: TransferPatch): Transfer {
    const input = transferPatchSchema.parse(rawPatch);
    const current = this.getTransfer(id);
    if (current.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("转账已经更新，请刷新后重试");
    if (current.deletedAt) throw new ConflictError("请先恢复这笔转账再修改");
    const merged = transferInputSchema.parse({
      fromAccountId: input.fromAccountId ?? current.fromAccountId,
      toAccountId: input.toAccountId ?? current.toAccountId,
      debitedMinor: input.debitedMinor ?? current.debitedMinor,
      creditedMinor: input.creditedMinor ?? current.creditedMinor,
      feeCategoryId: input.feeCategoryId,
      localDate: input.localDate ?? current.localDate,
      note: input.note === undefined ? current.note : input.note,
      requestId: input.requestId
    });
    const fromCurrency = this.activeAccount(merged.fromAccountId).currency;
    const toCurrency = this.activeAccount(merged.toAccountId).currency;
    if (fromCurrency !== current.currency && input.debitedMinor === undefined) {
      throw new ConflictError(`转出账户币种已变更，请填写实际扣款金额（${fromCurrency}）`);
    }
    if (toCurrency !== current.toCurrency && input.creditedMinor === undefined) {
      throw new ConflictError(`转入账户币种已变更，请填写实际到账金额（${toCurrency}）`);
    }
    const feeMinor = this.validateTransferAmounts(fromCurrency, toCurrency, merged.debitedMinor, merged.creditedMinor);
    return this.savepoint(() => {
      let feeTransactionId = current.feeTransactionId;
      if (feeMinor === 0 && feeTransactionId) {
        const fee = this.ledger.getTransaction(feeTransactionId, true);
        if (!fee.deletedAt) this.ledger.softDeleteTransaction(fee.id, "user", fee.updatedAt);
        feeTransactionId = null;
      } else if (feeMinor > 0) {
        let categoryId = merged.feeCategoryId ?? this.setting("funds.default_fee_category_id");
        if (!categoryId && feeTransactionId) {
          categoryId = this.ledger.getTransaction(feeTransactionId, true).categoryId;
        }
        if (!categoryId) throw new ConflictError("请先选择手续费支出分类");
        const category = this.ledger.getCategory(categoryId);
        if (category.kind !== "expense" || category.isArchived)
          throw new ConflictError("手续费分类必须是可用的支出分类");
        if (feeTransactionId) {
          let fee = this.ledger.getTransaction(feeTransactionId, true);
          if (fee.deletedAt) fee = this.ledger.restoreTransaction(fee.id);
          this.ledger.updateTransaction(
            fee.id,
            {
              amountMinor: feeMinor,
              categoryId,
              localDate: merged.localDate,
              accountId: merged.fromAccountId,
              note: merged.note ? `转账手续费：${merged.note}` : "转账手续费"
            },
            "user"
          );
        } else {
          feeTransactionId = this.ledger.createTransaction(
            {
              kind: "expense",
              amountMinor: feeMinor,
              categoryId,
              localDate: merged.localDate,
              note: merged.note ? `转账手续费：${merged.note}` : "转账手续费",
              accountId: merged.fromAccountId
            },
            { source: "user", actor: "user", idempotencyKey: `transfer-fee:${input.requestId}` }
          ).id;
        }
      }
      const now = nextIsoAfter(current.updatedAt);
      this.database
        .prepare(
          `UPDATE transfers SET from_account_id = ?, to_account_id = ?, debited_minor = ?,
        credited_minor = ?, fee_transaction_id = ?, local_date = ?, note = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          merged.fromAccountId,
          merged.toAccountId,
          merged.debitedMinor,
          merged.creditedMinor,
          feeTransactionId,
          merged.localDate,
          merged.note?.trim() || null,
          now,
          id
        );
      this.reconcileTransfer(id, input.requestId);
      this.ledger.audit("user", "transfer.update", "transfer", id, { hasFee: feeMinor > 0 });
      return this.getTransfer(id);
    });
  }

  deleteTransfer(id: string, input: { expectedUpdatedAt: string; requestId: string }): Transfer {
    const transfer = this.getTransfer(id);
    if (transfer.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("转账已经更新，请刷新后重试");
    if (transfer.deletedAt) return transfer;
    return this.savepoint(() => {
      const now = nextIsoAfter(transfer.updatedAt);
      if (transfer.feeMinor > 0 && transfer.feeTransactionId) {
        const fee = this.ledger.getTransaction(transfer.feeTransactionId, true);
        if (!fee.deletedAt) this.ledger.softDeleteTransaction(fee.id, "user", fee.updatedAt);
      }
      this.database.prepare("UPDATE transfers SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
      this.reconcileTransfer(id, input.requestId);
      this.ledger.audit("user", "transfer.delete", "transfer", id);
      return this.getTransfer(id);
    });
  }

  restoreTransfer(id: string, input: { expectedUpdatedAt: string; requestId: string }): Transfer {
    const transfer = this.getTransfer(id);
    if (transfer.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("转账已经更新，请刷新后重试");
    if (!transfer.deletedAt) return transfer;
    if (transfer.feeMinor > 0 && !transfer.feeTransactionId) {
      throw new ConflictError("这笔转账的手续费账目已永久删除，无法恢复转账");
    }
    return this.savepoint(() => {
      if (transfer.feeMinor > 0 && transfer.feeTransactionId) this.ledger.restoreTransaction(transfer.feeTransactionId);
      const now = nextIsoAfter(transfer.updatedAt);
      this.database.prepare("UPDATE transfers SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.reconcileTransfer(id, input.requestId);

      this.ledger.audit("user", "transfer.restore", "transfer", id);
      return this.getTransfer(id);
    });
  }
}
