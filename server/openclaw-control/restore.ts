import type {} from "../../shared/types";
import type { Account } from "../../shared/types";
import type { BudgetSnapshot } from "../budgets";
import { ConflictError } from "../errors";
import { sql, snapshotField, ledgerLinkValues, type OperationItemRow, type MatterSnapshotValues } from "./snapshots";
import { OpenClawStore } from "./snapshots";

/**
 * Undo: puts each snapshotted row back, but only while the row still matches what the operation left
 * behind, so later edits are never overwritten.
 */
export abstract class OpenClawRestorer extends OpenClawStore {
  protected restoreItem(item: OperationItemRow): void {
    const before = item.before_json ? (JSON.parse(item.before_json) as Record<string, unknown>) : null;
    const after = item.after_json ? (JSON.parse(item.after_json) as Record<string, unknown>) : null;
    if (item.entity_type === "transaction") return this.restoreTransactionSnapshot(item.entity_id, before, after);
    if (item.entity_type === "category") return this.restoreCategorySnapshot(item.entity_id, before, after);
    if (item.entity_type === "proposal") return this.restoreProposalSnapshot(item.entity_id, before, after);
    if (item.entity_type === "borrower") return this.restoreBorrowerSnapshot(item.entity_id, before, after);
    if (item.entity_type === "loan") return this.restoreLoanSnapshot(item.entity_id, before, after);
    if (item.entity_type === "loan_repayment") return this.restoreLoanRepaymentSnapshot(item.entity_id, before, after);
    if (item.entity_type === "subscription") return this.restoreSubscriptionSnapshot(item.entity_id, before, after);
    if (item.entity_type === "subscription_payment")
      return this.restoreSubscriptionPaymentSnapshot(item.entity_id, before, after);
    if (item.entity_type === "plan") return this.restorePlanSnapshot(item.entity_id, before, after);
    if (item.entity_type === "account") return this.restoreAccountSnapshot(item.entity_id, before, after);
    if (item.entity_type === "transfer") return this.restoreTransferSnapshot(item.entity_id, before, after);
    if (item.entity_type === "account_adjustment") return this.restoreAdjustmentSnapshot(item.entity_id, before, after);
    if (item.entity_type === "budget") {
      if (!this.budgets) throw new ConflictError("预算服务尚未启用");
      this.budgets.restoreSnapshot(
        item.entity_id,
        before as unknown as BudgetSnapshot | null,
        after as unknown as BudgetSnapshot | null
      );
      return;
    }
    this.restoreSettingSnapshot(item.entity_id, before, after);
  }

  protected restoreAccountSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    if (!this.funds) throw new ConflictError("资金服务尚未启用");
    const current = this.funds.getAccount(id);
    if (!before && after) {
      if (current.updatedAt !== after.updatedAt) throw new ConflictError("账户后来已经改变，不能撤销创建");
      const defaults = this.funds.summary();
      if ([defaults.defaultExpenseAccountId, defaults.defaultIncomeAccountId].includes(id))
        throw new ConflictError("账户已经成为默认账户，不能撤销创建");
      this.funds.assertAccountUnused(id);
      this.database.prepare("DELETE FROM accounts WHERE id = ?").run(id);
      return;
    }
    if (!before || !after || current.updatedAt !== after.updatedAt)
      throw new ConflictError("账户后来已经改变，不能覆盖新内容");
    let restored = this.funds.updateAccount(id, {
      name: String(before.name),
      icon: String(before.icon),
      currency: before.currency === undefined ? current.currency : (String(before.currency) as Account["currency"]),
      aliases: Array.isArray(before.aliases) ? before.aliases.map(String) : [],
      expectedUpdatedAt: current.updatedAt
    });
    if (Boolean(before.isArchived) && !restored.isArchived)
      restored = this.funds.archiveAccount(id, { expectedUpdatedAt: restored.updatedAt });
    if (!before.isArchived && restored.isArchived)
      this.funds.restoreAccount(id, { expectedUpdatedAt: restored.updatedAt });
  }

  protected restoreTransferSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    if (!this.funds) throw new ConflictError("资金服务尚未启用");
    if (before || !after) throw new ConflictError("转账恢复快照不完整");
    const current = this.funds.getTransfer(id);
    if (current.updatedAt !== after.updatedAt || current.deletedAt !== after.deletedAt)
      throw new ConflictError("转账后来已经改变，不能撤销");
    this.funds.deleteTransfer(id, { expectedUpdatedAt: current.updatedAt, requestId: `undo-transfer:${id}` });
  }

  protected restoreAdjustmentSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    if (!this.funds) throw new ConflictError("资金服务尚未启用");
    if (before || !after) throw new ConflictError("校准恢复快照不完整");
    const current = this.database.prepare("SELECT updated_at FROM account_adjustments WHERE id = ?").get(id) as
      { updated_at: string } | undefined;
    if (!current || current.updated_at !== after.updatedAt) throw new ConflictError("余额校准后来已经改变，不能撤销");
    this.funds.undoAdjustment(id);
  }

  protected restoreTransactionSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    if (!before && after) {
      const current = this.repository.getTransaction(id, true);
      if (current.updatedAt !== after.updatedAt || current.deletedAt !== after.deletedAt)
        throw new ConflictError("账目后来已经改变，不能覆盖新内容");
      const now = new Date().toISOString();
      this.database.prepare("UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
      return;
    }
    if (!before || !after) throw new ConflictError("账目恢复快照不完整");
    const current = this.repository.getTransaction(id, true);
    if (current.updatedAt !== after.updatedAt || current.deletedAt !== after.deletedAt)
      throw new ConflictError("账目后来已经改变，不能覆盖新内容");
    this.database
      .prepare(
        `UPDATE transactions SET kind = ?, amount_minor = ?, account_amount_minor = ?, category_id = ?, occurred_at = ?,
      local_date = ?, note = ?, source = ?, account_id = ?, refunded_at = ?, refund_account_id = ?, updated_at = ?, deleted_at = ? WHERE id = ?`
      )
      .run(
        sql(before.kind),
        sql(before.amountMinor),
        sql(snapshotField(before, "accountAmountMinor")),
        sql(before.categoryId),
        sql(before.localDate),
        sql(before.localDate),
        sql(before.note),
        sql(before.source),
        sql(before.accountId),
        sql(before.refundedAt),
        sql(before.refundAccountId),
        sql(before.updatedAt),
        sql(before.deletedAt),
        id
      );
  }

  protected restoreCategorySnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    const currentRow = this.database.prepare("SELECT * FROM categories WHERE id = ?").get(id) as
      Record<string, unknown> | undefined;
    if (!before && after) {
      if (!currentRow || currentRow.updated_at !== after.updatedAt)
        throw new ConflictError("分类后来已经改变，不能覆盖新内容");
      const used = this.database
        .prepare("SELECT COUNT(*) AS count FROM transactions WHERE category_id = ?")
        .get(id) as { count: number };
      if (Number(used.count) > 0) throw new ConflictError("新分类已经被账目使用，不能撤销创建");
      const budgetUses = this.database
        .prepare("SELECT COUNT(*) AS count FROM category_monthly_budgets WHERE category_id = ?")
        .get(id) as { count: number };
      if (Number(budgetUses.count) > 0) throw new ConflictError("新分类已经被预算使用，不能撤销创建");
      this.database.prepare("DELETE FROM categories WHERE id = ?").run(id);
      return;
    }
    if (!before) throw new ConflictError("分类恢复快照不完整");
    if (after && currentRow?.updated_at !== after.updatedAt)
      throw new ConflictError("分类后来已经改变，不能覆盖新内容");
    // Snapshots written before 2.9.0 carry no isFixed; keep the category's current flag for those.
    const isFixed = before.isFixed === undefined ? Number(currentRow?.is_fixed ?? 0) : before.isFixed ? 1 : 0;
    this.database
      .prepare(
        `INSERT INTO categories(id, kind, name, icon, color, sort_order, is_archived, is_fixed, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, icon=excluded.icon, color=excluded.color,
        sort_order=excluded.sort_order, is_archived=excluded.is_archived, is_fixed=excluded.is_fixed, updated_at=excluded.updated_at`
      )
      .run(
        id,
        sql(before.kind),
        sql(before.name),
        sql(before.icon),
        sql(before.color),
        sql(before.sortOrder),
        before.isArchived ? 1 : 0,
        isFixed,
        sql(before.createdAt),
        sql(before.updatedAt)
      );
  }

  protected restoreProposalSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    if (!before || !after) throw new ConflictError("提案恢复快照不完整");
    const current = this.repository.getProposal(id);
    if (current.updatedAt !== after.updatedAt || current.revision !== after.revision)
      throw new ConflictError("提案后来已经改变，不能覆盖新内容");
    this.database
      .prepare(
        `UPDATE proposals SET payload = ?, status = ?, revision = ?, updated_at = ?, resolved_at = ? WHERE id = ?`
      )
      .run(
        JSON.stringify(before.payload),
        sql(before.status),
        sql(before.revision),
        sql(before.updatedAt),
        sql(before.resolvedAt),
        id
      );
  }

  /** Restore a matter row without going through the matter service.  Direct
   * matter operations already execute inside the same SQLite transaction as
   * the operation log, so using the small fixed SQL maps here keeps undo
   * atomic and avoids a second repository dependency. */
  protected restoreMatterRecord(
    table: "borrowers" | "loans" | "loan_repayments" | "subscriptions" | "subscription_payments" | "plans",
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    columns: string[],
    values: MatterSnapshotValues
  ): void {
    const current = this.database.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as
      { updated_at?: string } | undefined;
    if (!before && after) {
      if (!current || current.updated_at !== after.updatedAt) throw new ConflictError("事项后来已经改变，不能撤销");
      this.database.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
      return;
    }
    if (!before) throw new ConflictError("事项恢复快照不完整");
    if (after && (!current || current.updated_at !== after.updatedAt)) {
      throw new ConflictError("事项后来已经改变，不能覆盖新内容");
    }
    const rowValues = values(before);
    if (!current) {
      this.database
        .prepare(`INSERT INTO ${table}(id, ${columns.join(", ")}) VALUES (?, ${columns.map(() => "?").join(", ")})`)
        .run(id, ...rowValues);
      return;
    }
    this.database
      .prepare(`UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`)
      .run(...rowValues, id);
  }

  protected restoreBorrowerSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    this.restoreMatterRecord(
      "borrowers",
      id,
      before,
      after,
      ["name", "note", "is_archived", "created_at", "updated_at", "deleted_at"],
      (snapshot) => [
        sql(snapshotField(snapshot, "name")),
        sql(snapshotField(snapshot, "note")),
        sql(snapshotField(snapshot, "isArchived") ? 1 : 0),
        sql(snapshotField(snapshot, "createdAt")),
        sql(snapshotField(snapshot, "updatedAt")),
        sql(snapshotField(snapshot, "deletedAt"))
      ]
    );
  }

  protected restoreLoanSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    this.restoreMatterRecord(
      "loans",
      id,
      before,
      after,
      [
        "borrower_id",
        "principal_minor",
        "local_date",
        "purpose",
        "note",
        "ledger_link_mode",
        "ledger_transaction_id",
        "account_id",
        "created_at",
        "updated_at",
        "deleted_at"
      ],
      (snapshot) => {
        const [mode, transactionId] = ledgerLinkValues(snapshot);
        return [
          sql(snapshotField(snapshot, "borrowerId")),
          sql(snapshotField(snapshot, "principalMinor")),
          sql(snapshotField(snapshot, "localDate")),
          sql(snapshotField(snapshot, "purpose")),
          sql(snapshotField(snapshot, "note")),
          mode,
          transactionId,
          sql(snapshotField(snapshot, "accountId")),
          sql(snapshotField(snapshot, "createdAt")),
          sql(snapshotField(snapshot, "updatedAt")),
          sql(snapshotField(snapshot, "deletedAt"))
        ];
      }
    );
  }

  protected restoreLoanRepaymentSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    this.restoreMatterRecord(
      "loan_repayments",
      id,
      before,
      after,
      [
        "loan_id",
        "amount_minor",
        "local_date",
        "note",
        "ledger_link_mode",
        "ledger_transaction_id",
        "account_id",
        "created_at",
        "updated_at",
        "deleted_at"
      ],
      (snapshot) => {
        const [mode, transactionId] = ledgerLinkValues(snapshot);
        return [
          sql(snapshotField(snapshot, "loanId")),
          sql(snapshotField(snapshot, "amountMinor")),
          sql(snapshotField(snapshot, "localDate")),
          sql(snapshotField(snapshot, "note")),
          mode,
          transactionId,
          sql(snapshotField(snapshot, "accountId")),
          sql(snapshotField(snapshot, "createdAt")),
          sql(snapshotField(snapshot, "updatedAt")),
          sql(snapshotField(snapshot, "deletedAt"))
        ];
      }
    );
  }

  protected restoreSubscriptionSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    this.restoreMatterRecord(
      "subscriptions",
      id,
      before,
      after,
      [
        "name",
        "plan",
        "start_date",
        "recurring_amount_minor",
        "currency",
        "cycle",
        "custom_days",
        "next_billing_date",
        "reminder_days",
        "status",
        "website",
        "note",
        "created_at",
        "updated_at",
        "deleted_at"
      ],
      (snapshot) => [
        sql(snapshotField(snapshot, "name")),
        sql(snapshotField(snapshot, "plan")),
        sql(snapshotField(snapshot, "startDate")),
        sql(snapshotField(snapshot, "recurringAmountMinor")),
        sql(snapshotField(snapshot, "currency")),
        sql(snapshotField(snapshot, "cycle")),
        sql(snapshotField(snapshot, "customDays")),
        sql(snapshotField(snapshot, "nextBillingDate")),
        sql(snapshotField(snapshot, "reminderDays")),
        sql(snapshotField(snapshot, "status")),
        sql(snapshotField(snapshot, "website")),
        sql(snapshotField(snapshot, "note")),
        sql(snapshotField(snapshot, "createdAt")),
        sql(snapshotField(snapshot, "updatedAt")),
        sql(snapshotField(snapshot, "deletedAt"))
      ]
    );
  }

  protected restoreSubscriptionPaymentSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    this.restoreMatterRecord(
      "subscription_payments",
      id,
      before,
      after,
      [
        "subscription_id",
        "amount_minor",
        "currency",
        "local_date",
        "note",
        "payment_type",
        "ledger_link_mode",
        "ledger_transaction_id",
        "next_billing_date_before",
        "next_billing_date_after",
        "refunded_at",
        "created_at",
        "updated_at",
        "deleted_at"
      ],
      (snapshot) => {
        const [mode, transactionId] = ledgerLinkValues(snapshot);
        return [
          sql(snapshotField(snapshot, "subscriptionId")),
          sql(snapshotField(snapshot, "amountMinor")),
          sql(snapshotField(snapshot, "currency")),
          sql(snapshotField(snapshot, "localDate")),
          sql(snapshotField(snapshot, "note")),
          sql(snapshotField(snapshot, "paymentType")),
          mode,
          transactionId,
          sql(snapshotField(snapshot, "nextBillingDateBefore")),
          sql(snapshotField(snapshot, "nextBillingDateAfter")),
          sql(snapshotField(snapshot, "refundedAt")),
          sql(snapshotField(snapshot, "createdAt")),
          sql(snapshotField(snapshot, "updatedAt")),
          sql(snapshotField(snapshot, "deletedAt"))
        ];
      }
    );
  }

  protected restorePlanSnapshot(
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    this.restoreMatterRecord(
      "plans",
      id,
      before,
      after,
      [
        "title",
        "amount_minor",
        "due_date",
        "reminder_days",
        "status",
        "note",
        "completed_at",
        "ledger_link_mode",
        "ledger_transaction_id",
        "created_at",
        "updated_at",
        "deleted_at"
      ],
      (snapshot) => {
        const [mode, transactionId] = ledgerLinkValues(snapshot);
        return [
          sql(snapshotField(snapshot, "title")),
          sql(snapshotField(snapshot, "amountMinor")),
          sql(snapshotField(snapshot, "dueDate")),
          sql(snapshotField(snapshot, "reminderDays")),
          sql(snapshotField(snapshot, "status")),
          sql(snapshotField(snapshot, "note")),
          sql(snapshotField(snapshot, "completedAt")),
          mode,
          transactionId,
          sql(snapshotField(snapshot, "createdAt")),
          sql(snapshotField(snapshot, "updatedAt")),
          sql(snapshotField(snapshot, "deletedAt"))
        ];
      }
    );
  }

  protected restoreSettingSnapshot(
    key: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ): void {
    const current = this.database.prepare("SELECT value, updated_at FROM settings WHERE key = ?").get(key) as
      { value: string; updated_at: string } | undefined;
    if (after && (!current || current.updated_at !== after.updatedAt || current.value !== after.value))
      throw new ConflictError("设置后来已经改变，不能覆盖新内容");
    if (!before) this.database.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else
      this.database
        .prepare(
          `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
        )
        .run(key, sql(before.value), sql(before.updatedAt));
    if (key === "timezone" && this.config && before) this.config.timezone = String(before.value);
  }
}
