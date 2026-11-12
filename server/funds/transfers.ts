import { randomUUID } from "node:crypto";
import type { AccountCurrency, Transfer } from "../../shared/types";
import { transferInputSchema, transferPatchSchema } from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import { isoNow, type TransferInput, type TransferPatch, type TransferRow } from "./base";
import { MovementFunds } from "./movements";

/**
 * Transfers between accounts. Principal moves between the two accounts; only a CNY debit/credit
 * difference becomes one fee expense.
 */
export abstract class TransferFunds extends MovementFunds {
  protected transferFromRow(row: TransferRow): Transfer {
    return {
      id: row.id,
      fromAccountId: row.from_account_id,
      toAccountId: row.to_account_id,
      currency: row.currency,
      debitedMinor: Number(row.debited_minor),
      creditedMinor: Number(row.credited_minor),
      feeMinor: Number(row.debited_minor) - Number(row.credited_minor),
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
        `SELECT t.*, a.currency FROM transfers t
      JOIN accounts a ON a.id = t.from_account_id WHERE t.id = ?`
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
          `SELECT t.*, a.currency FROM transfers t JOIN accounts a ON a.id = t.from_account_id
      ${where} ORDER BY t.local_date DESC, t.created_at DESC`
        )
        .all() as unknown as TransferRow[]
    ).map((row) => this.transferFromRow(row));
  }

  protected reconcileTransfer(id: string, requestId?: string | null): void {
    const transfer = this.getTransfer(id);
    const desired = new Map<string, number>();
    if (!transfer.deletedAt) {
      desired.set(transfer.fromAccountId, -transfer.creditedMinor);
      desired.set(transfer.toAccountId, transfer.creditedMinor);
    }
    this.reconcileSource("transfer", id, desired, transfer.localDate, requestId);
  }

  protected validateTransferAccounts(
    fromId: string,
    toId: string,
    debitedMinor: number,
    creditedMinor: number
  ): AccountCurrency {
    const from = this.activeAccount(fromId);
    const to = this.activeAccount(toId);
    if (from.currency !== to.currency) throw new ConflictError("转账账户币种必须相同");
    if (from.currency !== "CNY" && debitedMinor !== creditedMinor) {
      throw new ConflictError("外币账户转账暂不支持手续费，扣款与到账金额必须相同");
    }
    return from.currency;
  }

  createTransfer(rawInput: TransferInput): Transfer {
    const input = transferInputSchema.parse(rawInput);
    const existing = this.database.prepare("SELECT id FROM transfers WHERE request_id = ?").get(input.requestId) as
      { id: string } | undefined;
    if (existing) return this.getTransfer(existing.id);
    if (!this.isEnabled()) throw new ConflictError("请先启用资金追踪");
    this.validateTransferAccounts(input.fromAccountId, input.toAccountId, input.debitedMinor, input.creditedMinor);
    return this.savepoint(() => {
      const feeMinor = input.debitedMinor - input.creditedMinor;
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
    this.validateTransferAccounts(merged.fromAccountId, merged.toAccountId, merged.debitedMinor, merged.creditedMinor);
    return this.savepoint(() => {
      const feeMinor = merged.debitedMinor - merged.creditedMinor;
      let feeTransactionId = current.feeTransactionId;
      if (feeMinor === 0 && feeTransactionId) {
        const fee = this.ledger.getTransaction(feeTransactionId, true);
        if (!fee.deletedAt) this.ledger.softDeleteTransaction(fee.id, "user", fee.updatedAt);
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
      const now = isoNow();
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
      const now = isoNow();
      if (transfer.feeTransactionId) {
        const fee = this.ledger.getTransaction(transfer.feeTransactionId, false);
        this.ledger.softDeleteTransaction(fee.id, "user", fee.updatedAt);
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
    return this.savepoint(() => {
      if (transfer.feeTransactionId) this.ledger.restoreTransaction(transfer.feeTransactionId);
      const now = isoNow();
      this.database.prepare("UPDATE transfers SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.reconcileTransfer(id, input.requestId);

      this.ledger.audit("user", "transfer.restore", "transfer", id);
      return this.getTransfer(id);
    });
  }
}
