import { createHash } from "node:crypto";
import type {
  CategoryDeletionImpact,
  CategoryDispositionResult,
  Proposal,
  PermanentDeletionResult,
  Transaction
} from "../../shared/types";
import { categoryDispositionSchema } from "../../shared/schemas";
import { ConflictError } from "../errors";
import {
  transactionSelect,
  mapTransaction,
  mapProposal,
  type CategoryDisposition,
  type TransactionRow,
  type ProposalRow,
  type LinkedMatterRow
} from "./base";
import { ProposalLedger } from "./proposals";

/**
 * The irreversible paths: archiving or merging a category, purging one with its transactions,
 * permanent deletion from the trash and the 30-day trash sweep. Each one detaches matter links,
 * rejects affected proposals and invalidates undo snapshots in the same savepoint.
 */
export abstract class DisposalLedger extends ProposalLedger {
  categoryDependencies(categoryId: string): { transactions: Transaction[]; proposals: Proposal[] } {
    const transactionRows = this.database
      .prepare(`${transactionSelect} WHERE t.category_id = ? ORDER BY t.created_at`)
      .all(categoryId) as unknown as TransactionRow[];
    const proposalRows = this.database
      .prepare("SELECT * FROM proposals WHERE status = 'pending' ORDER BY created_at")
      .all() as unknown as ProposalRow[];
    return {
      transactions: transactionRows.map(mapTransaction),
      proposals: proposalRows.map(mapProposal).filter((proposal) => proposal.payload.categoryId === categoryId)
    };
  }

  protected linkedMatters(transactionId?: string, categoryId?: string): LinkedMatterRow[] {
    const clause = transactionId
      ? "ledger_transaction_id = ?"
      : "ledger_transaction_id IN (SELECT id FROM transactions WHERE category_id = ?)";
    const value = transactionId ?? categoryId;
    if (!value) return [];
    const rows = this.database
      .prepare(
        `
      SELECT 'loans' AS table_name, 'loan' AS entity_type, id, updated_at FROM loans WHERE ${clause}
      UNION ALL
      SELECT 'loan_repayments' AS table_name, 'loan_repayment' AS entity_type, id, updated_at FROM loan_repayments WHERE ${clause}
      UNION ALL
      SELECT 'subscription_payments' AS table_name, 'subscription_payment' AS entity_type, id, updated_at FROM subscription_payments WHERE ${clause}
      UNION ALL
      SELECT 'plans' AS table_name, 'plan' AS entity_type, id, updated_at FROM plans WHERE ${clause}
    `
      )
      .all(value, value, value, value) as unknown as Array<{
      table_name: LinkedMatterRow["tableName"];
      entity_type: LinkedMatterRow["entityType"];
      id: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      tableName: row.table_name,
      entityType: row.entity_type,
      id: row.id,
      updatedAt: row.updated_at
    }));
  }

  protected pendingProposalsForDeletion(transactionIds: Set<string>, categoryId?: string): Proposal[] {
    const rows = this.database
      .prepare("SELECT * FROM proposals WHERE status = 'pending' ORDER BY created_at")
      .all() as unknown as ProposalRow[];
    return rows.map(mapProposal).filter((proposal) => {
      if (proposal.targetTransactionId && transactionIds.has(proposal.targetTransactionId)) return true;
      return Boolean(categoryId && proposal.payload.categoryId === categoryId);
    });
  }

  categoryDeletionImpact(id: string): CategoryDeletionImpact {
    const category = this.getCategory(id);
    const transactions = this.categoryDependencies(id).transactions;
    const transactionIds = new Set(transactions.map((item) => item.id));
    const links = this.linkedMatters(undefined, id);
    const proposals = this.pendingProposalsForDeletion(transactionIds, id);
    const budgetRows = this.database
      .prepare(
        "SELECT month, amount_minor, updated_at FROM category_monthly_budgets WHERE category_id = ? ORDER BY month"
      )
      .all(id) as unknown as Array<{ month: string; amount_minor: number; updated_at: string }>;
    const revision = createHash("sha256")
      .update(
        JSON.stringify({
          category: [category.id, category.name, category.updatedAt],
          transactions: transactions
            .map((item) => [item.id, item.updatedAt, item.deletedAt])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          links: links
            .map((item) => [item.entityType, item.id, item.updatedAt])
            .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
          proposals: proposals
            .map((item) => [item.id, item.revision, item.updatedAt])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          budgets: budgetRows.map((item) => [item.month, item.amount_minor, item.updated_at])
        })
      )
      .digest("hex");
    return {
      categoryId: category.id,
      categoryName: category.name,
      activeTransactionCount: transactions.filter((item) => !item.deletedAt).length,
      trashedTransactionCount: transactions.filter((item) => Boolean(item.deletedAt)).length,
      linkedMatterCount: links.length,
      pendingProposalCount: proposals.length,
      revision
    };
  }

  protected invalidateOpenClawOperations(refs: Array<{ entityType: string; id: string }>): number {
    const operationIds = new Set<string>();
    const find = this.database.prepare(
      "SELECT operation_id FROM openclaw_operation_items WHERE entity_type = ? AND entity_id = ?"
    );
    refs.forEach((ref) => {
      const rows = find.all(ref.entityType, ref.id) as unknown as Array<{ operation_id: string }>;
      rows.forEach((row) => operationIds.add(row.operation_id));
    });
    const removeItems = this.database.prepare("DELETE FROM openclaw_operation_items WHERE operation_id = ?");
    const invalidate = this.database.prepare(`UPDATE openclaw_operations
      SET undoable = 0, result_json = ? WHERE id = ?`);
    operationIds.forEach((operationId) => {
      removeItems.run(operationId);
      invalidate.run(JSON.stringify({ invalidatedByPermanentDeletion: true }), operationId);
    });
    return operationIds.size;
  }

  protected permanentlyDeleteBatch(
    transactions: Transaction[],
    actor: "user" | "openclaw" | "system",
    categoryId?: string
  ): PermanentDeletionResult {
    const transactionIds = new Set(transactions.map((item) => item.id));
    const links = categoryId
      ? this.linkedMatters(undefined, categoryId)
      : transactions.flatMap((item) => this.linkedMatters(item.id));
    const proposals = this.pendingProposalsForDeletion(transactionIds, categoryId);
    const now = new Date().toISOString();
    const matterRefs: Array<{ entityType: string; id: string }> = [];
    const detachStatements = {
      loans: this.database.prepare(
        "UPDATE loans SET ledger_link_mode = 'none', ledger_transaction_id = NULL, updated_at = ? WHERE id = ?"
      ),
      loan_repayments: this.database.prepare(
        "UPDATE loan_repayments SET ledger_link_mode = 'none', ledger_transaction_id = NULL, updated_at = ? WHERE id = ?"
      ),
      subscription_payments: this.database.prepare(
        "UPDATE subscription_payments SET ledger_link_mode = 'none', ledger_transaction_id = NULL, updated_at = ? WHERE id = ?"
      ),
      plans: this.database.prepare(
        "UPDATE plans SET ledger_link_mode = 'none', ledger_transaction_id = NULL, updated_at = ? WHERE id = ?"
      )
    };
    links.forEach((link) => {
      detachStatements[link.tableName].run(now, link.id);
      matterRefs.push({ entityType: link.entityType, id: link.id });
    });
    const reject = this.database.prepare(`UPDATE proposals SET status = 'rejected', resolved_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`);
    proposals.forEach((proposal) => {
      reject.run(now, now, proposal.id);
      this.audit(actor, "proposal.reject", "proposal", proposal.id, {
        action: proposal.action,
        trigger: "permanent_deletion"
      });
    });
    const refs = [
      ...transactions.map((item) => ({ entityType: "transaction", id: item.id })),
      ...matterRefs,
      ...proposals.map((item) => ({ entityType: "proposal", id: item.id })),
      ...(categoryId ? [{ entityType: "category", id: categoryId }] : [])
    ];
    const invalidatedOperationCount = this.invalidateOpenClawOperations(refs);
    transactions.forEach((item) => this.funds?.preparePermanentTransactionDeletion(item.id));
    const remove = this.database.prepare("DELETE FROM transactions WHERE id = ?");
    transactions.forEach((item) => remove.run(item.id));
    return {
      entityType: categoryId ? "category" : "transaction",
      entityId: categoryId ?? transactions[0]?.id ?? "",
      permanentlyDeletedTransactionCount: transactions.length,
      detachedLedgerLinkCount: links.length,
      rejectedProposalCount: proposals.length,
      invalidatedOperationCount
    };
  }

  manageCategory(
    id: string,
    rawInput: CategoryDisposition,
    actor: "user" | "openclaw" = "user",
    withinTransaction = false
  ): CategoryDispositionResult {
    const input = categoryDispositionSchema.parse(rawInput);
    const category = this.getCategory(id);

    if (input.action === "purge") {
      return this.permanentlyDeleteCategory(id, input.expectedRevision, input.confirmName, actor, withinTransaction);
    }

    if (input.action === "archive" || input.action === "restore") {
      const updated = this.updateCategory(id, { isArchived: input.action === "archive" }, actor);
      this.audit(actor, `category.${input.action}`, "category", id, { transactionCount: category.transactionCount });
      return { action: input.action, category: updated, migratedTransactionCount: 0 };
    }

    const pendingProposals = this.database
      .prepare("SELECT id, action, payload, revision FROM proposals WHERE status = 'pending'")
      .all() as unknown as Array<{ id: string; action: Proposal["action"]; payload: string; revision: number }>;
    const proposalsUsingCategory = pendingProposals.filter((proposal) => {
      try {
        return (JSON.parse(proposal.payload) as { categoryId?: string }).categoryId === id;
      } catch {
        return false;
      }
    });

    if (input.action === "delete") {
      if (category.transactionCount > 0) throw new ConflictError("这个分类仍有账目，请先迁移或选择停用");
      if (proposalsUsingCategory.length > 0) throw new ConflictError("这个分类仍被待确认操作使用，请先处理待确认操作");
      const budgetMonths = this.database
        .prepare("SELECT month FROM category_monthly_budgets WHERE category_id = ?")
        .all(id) as unknown as Array<{ month: string }>;
      this.database.prepare("DELETE FROM categories WHERE id = ?").run(id);
      budgetMonths.forEach(({ month }) => {
        this.database
          .prepare(
            `DELETE FROM monthly_budgets WHERE month = ? AND total_minor IS NULL
          AND NOT EXISTS (SELECT 1 FROM category_monthly_budgets WHERE month = ?)`
          )
          .run(month, month);
      });
      this.audit(actor, "category.delete", "category", id, { kind: category.kind });
      return { action: "delete", migratedTransactionCount: 0 };
    }

    if (input.targetCategoryId === id) throw new ConflictError("不能迁移到原分类");
    const target = this.getCategory(input.targetCategoryId);
    if (target.kind !== category.kind) throw new ConflictError("只能迁移到相同收支类型的分类");
    if (target.isArchived) throw new ConflictError("不能迁移到已停用的分类");

    if (!withinTransaction) this.database.exec("BEGIN IMMEDIATE");
    try {
      const now = new Date().toISOString();
      const migrated = this.database
        .prepare("UPDATE transactions SET category_id = ?, updated_at = ? WHERE category_id = ?")
        .run(target.id, now, category.id);
      for (const proposal of proposalsUsingCategory) {
        const payload = JSON.parse(proposal.payload) as Record<string, unknown>;
        payload.categoryId = target.id;
        const previousRevision = Number(proposal.revision);
        this.database
          .prepare(
            `UPDATE proposals SET payload = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND status = 'pending' AND revision = ?`
          )
          .run(JSON.stringify(payload), now, proposal.id, previousRevision);
        this.audit(actor, "proposal.revise", "proposal", proposal.id, {
          action: proposal.action,
          previousRevision,
          revision: previousRevision + 1,
          changedFields: ["categoryId"],
          trigger: "category_migration"
        });
      }
      const budgetMonths = this.database
        .prepare("SELECT month FROM category_monthly_budgets WHERE category_id = ? ORDER BY month")
        .all(category.id) as unknown as Array<{ month: string }>;
      this.database
        .prepare(
          "INSERT INTO category_monthly_budgets(month, category_id, amount_minor, created_at, updated_at) SELECT month, ?, amount_minor, created_at, ? FROM category_monthly_budgets WHERE category_id = ? ON CONFLICT(month, category_id) DO UPDATE SET amount_minor = category_monthly_budgets.amount_minor + excluded.amount_minor, updated_at = excluded.updated_at"
        )
        .run(target.id, now, category.id);
      this.database.prepare("DELETE FROM category_monthly_budgets WHERE category_id = ?").run(category.id);
      const touchBudget = this.database.prepare("UPDATE monthly_budgets SET updated_at = ? WHERE month = ?");
      budgetMonths.forEach((item) => touchBudget.run(now, item.month));
      this.database.prepare("DELETE FROM categories WHERE id = ?").run(category.id);
      this.audit(actor, "category.migrate", "category", category.id, {
        targetCategoryId: target.id,
        transactionCount: Number(migrated.changes),
        proposalCount: proposalsUsingCategory.length
      });
      if (!withinTransaction) this.database.exec("COMMIT");
      return {
        action: "migrate",
        category: this.getCategory(target.id),
        migratedTransactionCount: Number(migrated.changes)
      };
    } catch (error) {
      if (!withinTransaction) this.database.exec("ROLLBACK");
      throw error;
    }
  }

  permanentlyDeleteCategory(
    id: string,
    expectedRevision: string,
    confirmName: string,
    actor: "user" | "openclaw" = "user",
    withinTransaction = false
  ): CategoryDispositionResult {
    const category = this.getCategory(id);
    if (confirmName !== category.name) throw new ConflictError("请输入完整的分类名称以确认永久删除");
    const impact = this.categoryDeletionImpact(id);
    if (impact.revision !== expectedRevision) throw new ConflictError("分类或关联内容已经变化，请重新查看影响后再删除");
    if (!withinTransaction) this.database.exec("BEGIN IMMEDIATE");
    try {
      const budgetMonths = this.database
        .prepare("SELECT month FROM category_monthly_budgets WHERE category_id = ?")
        .all(id) as unknown as Array<{ month: string }>;
      const currentImpact = this.categoryDeletionImpact(id);
      if (currentImpact.revision !== expectedRevision)
        throw new ConflictError("分类或关联内容已经变化，请重新查看影响后再删除");
      const transactions = this.categoryDependencies(id).transactions;
      const result = this.permanentlyDeleteBatch(transactions, actor, id);
      this.database.prepare("DELETE FROM categories WHERE id = ?").run(id);
      const now = new Date().toISOString();
      budgetMonths.forEach(({ month }) => {
        const removed = this.database
          .prepare(
            `DELETE FROM monthly_budgets WHERE month = ? AND total_minor IS NULL
          AND NOT EXISTS (SELECT 1 FROM category_monthly_budgets WHERE month = ?)`
          )
          .run(month, month);
        if (Number(removed.changes) === 0) {
          this.database.prepare("UPDATE monthly_budgets SET updated_at = ? WHERE month = ?").run(now, month);
        }
      });
      this.audit(actor, "category.purge", "category", id, {
        transactionCount: result.permanentlyDeletedTransactionCount,
        detachedLedgerLinkCount: result.detachedLedgerLinkCount,
        rejectedProposalCount: result.rejectedProposalCount,
        invalidatedOperationCount: result.invalidatedOperationCount
      });
      if (!withinTransaction) this.database.exec("COMMIT");
      return {
        action: "purge",
        migratedTransactionCount: 0,
        permanentlyDeletedTransactionCount: result.permanentlyDeletedTransactionCount,
        detachedLedgerLinkCount: result.detachedLedgerLinkCount,
        rejectedProposalCount: result.rejectedProposalCount,
        invalidatedOperationCount: result.invalidatedOperationCount
      };
    } catch (error) {
      if (!withinTransaction) this.database.exec("ROLLBACK");
      throw error;
    }
  }

  permanentlyDeleteTransaction(
    id: string,
    expectedUpdatedAt: string,
    confirmation: "PERMANENT_DELETE",
    actor: "user" | "openclaw" = "user",
    withinTransaction = false
  ): PermanentDeletionResult {
    if (confirmation !== "PERMANENT_DELETE") throw new ConflictError("需要明确确认才能永久删除账目");
    const current = this.getTransaction(id, true);
    if (!current.deletedAt) throw new ConflictError("只能永久删除已进入回收站的账目");
    if (current.updatedAt !== expectedUpdatedAt) throw new ConflictError("这笔账已经变化，请重新查看后再删除");
    if (!withinTransaction) this.database.exec("BEGIN IMMEDIATE");
    try {
      const latest = this.getTransaction(id, true);
      if (!latest.deletedAt || latest.updatedAt !== expectedUpdatedAt)
        throw new ConflictError("这笔账已经变化，请重新查看后再删除");
      const result = this.permanentlyDeleteBatch([latest], actor);
      this.audit(actor, "transaction.purge", "transaction", id, {
        detachedLedgerLinkCount: result.detachedLedgerLinkCount,
        rejectedProposalCount: result.rejectedProposalCount,
        invalidatedOperationCount: result.invalidatedOperationCount
      });
      if (!withinTransaction) this.database.exec("COMMIT");
      return result;
    } catch (error) {
      if (!withinTransaction) this.database.exec("ROLLBACK");
      throw error;
    }
  }

  purgeExpiredTrash(now = new Date()): number {
    const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.database
      .prepare(`${transactionSelect} WHERE t.deleted_at IS NOT NULL AND t.deleted_at < ? ORDER BY t.deleted_at`)
      .all(cutoff) as unknown as TransactionRow[];
    const transactions = rows.map(mapTransaction);
    if (transactions.length === 0) return 0;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = this.permanentlyDeleteBatch(transactions, "system");
      this.audit("system", "trash.purge", "transaction", null, {
        count: result.permanentlyDeletedTransactionCount,
        detachedLedgerLinkCount: result.detachedLedgerLinkCount,
        rejectedProposalCount: result.rejectedProposalCount,
        invalidatedOperationCount: result.invalidatedOperationCount
      });
      this.database.exec("COMMIT");
      return result.permanentlyDeletedTransactionCount;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
