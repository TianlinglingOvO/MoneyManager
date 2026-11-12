import { randomUUID } from "node:crypto";
import type {
  Borrower,
  Category,
  Loan,
  LoanRepayment,
  OpenClawControlSettings,
  OpenClawDirectResult,
  OpenClawMode,
  OpenClawOperation,
  OpenClawOperationDetail,
  Proposal,
  Plan,
  Subscription,
  SubscriptionPayment,
  Transaction
} from "../../shared/types";
import type { Account, AccountAdjustment, Transfer } from "../../shared/types";
import { requestIdSchema } from "../../shared/schemas";
import type { BudgetSnapshot } from "../budgets";
import { AppError, ConflictError, NotFoundError } from "../errors";
import {
  hashOpenClawRequest,
  mapOperation,
  transactionSnapshot,
  categorySnapshot,
  proposalSnapshot,
  borrowerSnapshot,
  loanSnapshot,
  repaymentSnapshot,
  subscriptionSnapshot,
  planSnapshot,
  paymentSnapshot,
  accountSnapshot,
  transferSnapshot,
  adjustmentSnapshot,
  type OperationRow,
  type OperationItemRow,
  type SnapshotItem
} from "./snapshots";
import { OpenClawRestorer } from "./restore";

export { hashOpenClawRequest } from "./snapshots";

/**
 * OpenClaw's confirm/direct mode switch and the direct-mode operation log: every write runs through
 * execute(), which makes it idempotent by requestId and records before/after snapshots so it can be
 * undone for 30 days.
 */
export class OpenClawControlService extends OpenClawRestorer {
  settings(): OpenClawControlSettings {
    const row = this.database.prepare("SELECT value, updated_at FROM settings WHERE key = 'openclaw.mode'").get() as
      { value: OpenClawMode; updated_at: string } | undefined;
    return {
      mode: row?.value === "direct" ? "direct" : "confirm",
      directCapabilities: [
        "transactions",
        "transactionBatch",
        "categories",
        "budgets",
        "matters",
        "funds",
        "ai",
        "backup",
        "timezone",
        "undo"
      ],
      credentialsExposed: false,
      updatedAt: row?.updated_at ?? new Date(0).toISOString()
    };
  }

  setMode(mode: OpenClawMode): OpenClawControlSettings {
    const now = new Date().toISOString();
    this.database
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES ('openclaw.mode', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(mode, now);
    this.repository.audit("user", "openclaw.mode.update", "settings", "openclaw.mode", { mode });
    return this.settings();
  }

  assertDirectMode(): void {
    if (this.settings().mode !== "direct") {
      throw new AppError(
        "OpenClaw 直接操作模式尚未开启，请在网页中开启或改用提案工具",
        403,
        "OPENCLAW_DIRECT_DISABLED"
      );
    }
  }

  listOperations(limit = 50): OpenClawOperation[] {
    this.reconcileStaleRunningOperations();
    this.purgeExpiredOperations();
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.database
      .prepare("SELECT * FROM openclaw_operations WHERE expires_at > ? ORDER BY created_at DESC LIMIT ?")
      .all(new Date().toISOString(), safeLimit) as unknown as OperationRow[];
    return rows.map(mapOperation);
  }

  reconcileStaleRunningOperations(maxAgeMs = 15 * 60 * 1000, now = new Date()): number {
    const failedAt = now.toISOString();
    const cutoff = new Date(now.getTime() - maxAgeMs).toISOString();
    const result = this.database
      .prepare(
        `UPDATE openclaw_operations
      SET status = 'failed', failed_at = ?, result_json = ?
      WHERE status = 'running' AND created_at <= ?`
      )
      .run(failedAt, JSON.stringify({ failureReason: "服务重启前未完成" }), cutoff);
    const count = Number(result.changes);
    if (count > 0) {
      this.repository.audit("system", "openclaw.interrupted", "openclaw_operation", null, { count });
    }
    return count;
  }

  purgeExpiredOperations(): number {
    const result = this.database
      .prepare(
        `DELETE FROM openclaw_operations
      WHERE status != 'running' AND expires_at <= ?`
      )
      .run(new Date().toISOString());
    return Number(result.changes);
  }

  getOperation(id: string): OpenClawOperation {
    const row = this.database.prepare("SELECT * FROM openclaw_operations WHERE id = ?").get(id) as unknown as
      OperationRow | undefined;
    if (!row) throw new NotFoundError("OpenClaw 操作记录不存在");
    return mapOperation(row);
  }

  getOperationDetail(id: string): OpenClawOperationDetail {
    this.reconcileStaleRunningOperations();
    this.purgeExpiredOperations();
    const row = this.database.prepare("SELECT * FROM openclaw_operations WHERE id = ?").get(id) as unknown as
      OperationRow | undefined;
    if (!row) throw new NotFoundError("OpenClaw 操作记录不存在");
    const items = this.database
      .prepare(
        `SELECT sequence, entity_type, entity_id, before_json, after_json
      FROM openclaw_operation_items WHERE operation_id = ? ORDER BY sequence`
      )
      .all(id) as unknown as OperationItemRow[];
    return {
      ...mapOperation(row),
      result: row.result_json ? (JSON.parse(row.result_json) as unknown) : null,
      items: items.map((item) => ({
        sequence: Number(item.sequence),
        entityType: item.entity_type,
        entityId: item.entity_id,
        before: item.before_json ? (JSON.parse(item.before_json) as Record<string, unknown>) : null,
        after: item.after_json ? (JSON.parse(item.after_json) as Record<string, unknown>) : null
      }))
    };
  }

  execute<T>(input: {
    requestId: string;
    action: string;
    entityType: string;
    summary: string;
    undoable?: boolean;
    request: unknown;
    run: () => { result: T; entityId?: string | null; snapshots?: SnapshotItem[] };
  }): OpenClawDirectResult<T> {
    this.assertDirectMode();
    this.purgeExpiredOperations();
    const normalizedRequestId = requestIdSchema.parse(input.requestId);
    const hash = hashOpenClawRequest(input.action, input.request);
    const existing = this.database
      .prepare("SELECT * FROM openclaw_operations WHERE request_id = ?")
      .get(normalizedRequestId) as unknown as OperationRow | undefined;
    if (existing) {
      if (existing.request_hash !== hash) throw new ConflictError("相同 requestId 已用于不同操作");
      if (existing.status === "running") throw new ConflictError("相同 requestId 的操作仍在处理中");
      if (existing.status === "failed")
        throw new ConflictError("相同 requestId 的操作此前失败，请使用新的 requestId 重试");
      if (!existing.result_json) throw new ConflictError("相同 requestId 的操作结果不完整");
      return { operation: mapOperation(existing), result: JSON.parse(existing.result_json) as T, duplicate: true };
    }

    const id = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database
        .prepare(
          `INSERT INTO openclaw_operations(
        id, request_id, request_hash, action, entity_type, entity_id, status, undoable,
        summary, result_json, created_at, expires_at, undone_at
      ) VALUES (?, ?, ?, ?, ?, NULL, 'running', ?, ?, NULL, ?, ?, NULL)`
        )
        .run(
          id,
          normalizedRequestId,
          hash,
          input.action,
          input.entityType,
          input.undoable === false ? 0 : 1,
          input.summary,
          now.toISOString(),
          expiresAt
        );
      const output = input.run();
      (output.snapshots ?? []).forEach((item, index) => {
        this.database
          .prepare(
            `INSERT INTO openclaw_operation_items(
          id, operation_id, sequence, entity_type, entity_id, before_json, after_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            randomUUID(),
            id,
            index,
            item.entityType,
            item.entityId,
            item.before === null ? null : JSON.stringify(item.before),
            item.after === null ? null : JSON.stringify(item.after)
          );
      });
      this.database
        .prepare(`UPDATE openclaw_operations SET entity_id = ?, status = 'applied', result_json = ? WHERE id = ?`)
        .run(output.entityId ?? null, JSON.stringify(output.result), id);
      this.repository.audit("openclaw", "openclaw.direct", input.entityType, output.entityId ?? null, {
        action: input.action,
        operationId: id
      });
      this.database.exec("COMMIT");
      return { operation: this.getOperation(id), result: output.result, duplicate: false };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  async executeExternal<T>(input: {
    requestId: string;
    action: string;
    entityType: string;
    summary: string;
    request: unknown;
    cooldownMs?: number;
    maxPerWindow?: { count: number; windowMs: number };
    run: () => Promise<T>;
  }): Promise<OpenClawDirectResult<T>> {
    this.assertDirectMode();
    this.purgeExpiredOperations();
    const normalizedRequestId = requestIdSchema.parse(input.requestId);
    const hash = hashOpenClawRequest(input.action, input.request);
    const existing = this.database
      .prepare("SELECT * FROM openclaw_operations WHERE request_id = ?")
      .get(normalizedRequestId) as unknown as OperationRow | undefined;
    if (existing) {
      if (existing.request_hash !== hash) throw new ConflictError("相同 requestId 已用于不同操作");
      if (existing.status === "running") throw new ConflictError("相同 requestId 的操作仍在处理中");
      if (existing.status === "failed")
        throw new ConflictError("相同 requestId 的操作此前失败，请使用新的 requestId 重试");
      if (!existing.result_json) throw new ConflictError("相同 requestId 的操作结果不完整");
      return { operation: mapOperation(existing), result: JSON.parse(existing.result_json) as T, duplicate: true };
    }
    if (input.cooldownMs) {
      const cutoff = new Date(Date.now() - input.cooldownMs).toISOString();
      const recent = this.database
        .prepare(
          `SELECT 1 FROM openclaw_operations
        WHERE action = ? AND status = 'applied' AND created_at > ? LIMIT 1`
        )
        .get(input.action, cutoff);
      if (recent) throw new AppError("这项操作刚刚执行过，请稍后再试", 429, "OPENCLAW_COOLDOWN");
    }
    if (input.maxPerWindow) {
      const cutoff = new Date(Date.now() - input.maxPerWindow.windowMs).toISOString();
      const row = this.database
        .prepare(
          `SELECT COUNT(*) AS count FROM openclaw_operations
        WHERE action = ? AND status IN ('running', 'applied') AND created_at > ?`
        )
        .get(input.action, cutoff) as { count: number };
      if (Number(row.count) >= input.maxPerWindow.count)
        throw new AppError("这项操作请求过于频繁，请稍后再试", 429, "RATE_LIMITED");
    }
    const id = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.database
      .prepare(
        `INSERT INTO openclaw_operations(
      id, request_id, request_hash, action, entity_type, entity_id, status, undoable,
      summary, result_json, created_at, expires_at, undone_at
    ) VALUES (?, ?, ?, ?, ?, NULL, 'running', 0, ?, NULL, ?, ?, NULL)`
      )
      .run(id, normalizedRequestId, hash, input.action, input.entityType, input.summary, now.toISOString(), expiresAt);
    try {
      const result = await input.run();
      this.database
        .prepare("UPDATE openclaw_operations SET status = 'applied', result_json = ? WHERE id = ?")
        .run(JSON.stringify(result), id);
      this.repository.audit("openclaw", "openclaw.direct", input.entityType, null, {
        action: input.action,
        operationId: id
      });
      return { operation: this.getOperation(id), result, duplicate: false };
    } catch (error) {
      const failedAt = new Date().toISOString();
      this.database
        .prepare(
          `UPDATE openclaw_operations
        SET status = 'failed', failed_at = ?, result_json = ? WHERE id = ? AND status = 'running'`
        )
        .run(failedAt, JSON.stringify({ failureReason: "外部操作执行失败" }), id);
      this.repository.audit("openclaw", "openclaw.failed", input.entityType, null, {
        action: input.action,
        operationId: id
      });
      throw error;
    }
  }

  transactionSnapshot(transaction: Transaction): Record<string, unknown> {
    return transactionSnapshot(transaction);
  }

  categorySnapshot(category: Category): Record<string, unknown> {
    return categorySnapshot(category);
  }

  proposalSnapshot(proposal: Proposal): Record<string, unknown> {
    return proposalSnapshot(proposal);
  }

  borrowerSnapshot(borrower: Borrower): Record<string, unknown> {
    return borrowerSnapshot(borrower);
  }

  loanSnapshot(loan: Loan): Record<string, unknown> {
    return loanSnapshot(loan);
  }

  repaymentSnapshot(repayment: LoanRepayment): Record<string, unknown> {
    return repaymentSnapshot(repayment);
  }

  subscriptionSnapshot(subscription: Subscription): Record<string, unknown> {
    return subscriptionSnapshot(subscription);
  }

  paymentSnapshot(payment: SubscriptionPayment): Record<string, unknown> {
    return paymentSnapshot(payment);
  }

  planSnapshot(plan: Plan): Record<string, unknown> {
    return planSnapshot(plan);
  }

  budgetSnapshot(month: string): BudgetSnapshot | null {
    if (!this.budgets) throw new ConflictError("预算服务尚未启用");
    return this.budgets.snapshot(month);
  }

  accountSnapshot(account: Account): Record<string, unknown> {
    return accountSnapshot(account);
  }

  transferSnapshot(transfer: Transfer): Record<string, unknown> {
    return transferSnapshot(transfer);
  }

  adjustmentSnapshot(adjustment: AccountAdjustment): Record<string, unknown> {
    return adjustmentSnapshot(adjustment);
  }

  settingSnapshot(key: string): Record<string, unknown> | null {
    const row = this.database.prepare("SELECT value, updated_at FROM settings WHERE key = ?").get(key) as
      { value: string; updated_at: string } | undefined;
    return row ? { value: row.value, updatedAt: row.updated_at } : null;
  }

  updateSetting(key: string, value: string): Record<string, unknown> {
    const now = new Date().toISOString();
    this.database
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
      )
      .run(key, value, now);
    if (key === "timezone" && this.config) this.config.timezone = value;
    return { value, updatedAt: now };
  }

  undo(operationId: string, actor: "user" | "openclaw"): OpenClawOperation {
    const operationRow = this.database
      .prepare("SELECT * FROM openclaw_operations WHERE id = ?")
      .get(operationId) as unknown as OperationRow | undefined;
    if (!operationRow) throw new NotFoundError("OpenClaw 操作记录不存在");
    if (operationRow.status === "undone") return mapOperation(operationRow);
    if (operationRow.status === "failed") throw new ConflictError("这项操作已经失败，不能撤销");
    if (operationRow.status !== "applied") throw new ConflictError("这项操作尚未完成，不能撤销");
    if (!operationRow.undoable) throw new ConflictError("AI 分析和备份等操作不支持撤销");
    if (operationRow.expires_at <= new Date().toISOString()) throw new ConflictError("这项操作已经超过 30 天撤销期限");
    const items = this.database
      .prepare("SELECT * FROM openclaw_operation_items WHERE operation_id = ? ORDER BY sequence DESC")
      .all(operationId) as unknown as OperationItemRow[];
    if (items.length === 0) throw new ConflictError("这项操作没有可恢复内容");

    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const item of items) this.restoreItem(item);
      this.funds?.reconcileAllSources(operationId);
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE openclaw_operations SET status = 'undone', undone_at = ? WHERE id = ? AND status = 'applied'")
        .run(now, operationId);
      this.repository.audit(actor, "openclaw.undo", operationRow.entity_type, operationRow.entity_id, {
        operationId,
        action: operationRow.action
      });
      this.database.exec("COMMIT");
      return this.getOperation(operationId);
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
