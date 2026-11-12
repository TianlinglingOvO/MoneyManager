import { randomUUID } from "node:crypto";
import type { Account, AccountAdjustment, AccountAdjustmentList } from "../../shared/types";
import { accountAdjustmentQuerySchema, adjustmentInputSchema } from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import { hashRequest, isoNow, type AdjustmentQuery, type AdjustmentInput, type AdjustmentRow } from "./base";
import { TransferFunds } from "./transfers";

/**
 * Balance calibrations. They are kept apart from ordinary movements and only the latest one per
 * account can be undone.
 */
export abstract class AdjustmentFunds extends TransferFunds {
  protected adjustmentRow(id: string): AdjustmentRow | undefined {
    return this.database
      .prepare(
        `SELECT x.*, a.name AS account_name, a.currency,
      CASE WHEN x.rowid = (
        SELECT latest.rowid FROM account_adjustments latest
        WHERE latest.account_id = x.account_id
        ORDER BY latest.created_at DESC, latest.rowid DESC LIMIT 1
      ) THEN 1 ELSE 0 END AS can_undo
      FROM account_adjustments x JOIN accounts a ON a.id = x.account_id WHERE x.id = ?`
      )
      .get(id) as AdjustmentRow | undefined;
  }

  protected adjustmentFromRow(row: AdjustmentRow): AccountAdjustment {
    return {
      id: row.id,
      accountId: row.account_id,
      accountName: row.account_name,
      currency: row.currency,
      targetBalanceMinor: Number(row.target_balance_minor),
      deltaMinor: Number(row.delta_minor),
      balanceBeforeMinor: Number(row.target_balance_minor) - Number(row.delta_minor),
      localDate: row.local_date,
      note: row.note,
      canUndo: Boolean(row.can_undo),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  listAdjustments(rawQuery: Partial<AdjustmentQuery> = {}): AccountAdjustmentList {
    const query = accountAdjustmentQuerySchema.parse(rawQuery);
    const where = query.accountId ? "WHERE x.account_id = ?" : "";
    const values = query.accountId ? [query.accountId] : [];
    const total = this.database
      .prepare(`SELECT COUNT(*) AS count FROM account_adjustments x ${where}`)
      .get(...values) as { count: number };
    const rows = this.database
      .prepare(
        `SELECT x.*, a.name AS account_name, a.currency,
      CASE WHEN x.rowid = (
        SELECT latest.rowid FROM account_adjustments latest
        WHERE latest.account_id = x.account_id
        ORDER BY latest.created_at DESC, latest.rowid DESC LIMIT 1
      ) THEN 1 ELSE 0 END AS can_undo
      FROM account_adjustments x JOIN accounts a ON a.id = x.account_id
      ${where} ORDER BY x.created_at DESC, x.rowid DESC LIMIT ? OFFSET ?`
      )
      .all(...values, query.pageSize, (query.page - 1) * query.pageSize) as unknown as AdjustmentRow[];
    return {
      items: rows.map((row) => this.adjustmentFromRow(row)),
      total: Number(total.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  protected createAdjustment(input: AdjustmentInput, actor: "user" | "openclaw"): AccountAdjustment {
    const normalizedNote = input.note?.trim() || null;
    const requestKey = `funds.adjustment_request.${input.requestId}`;
    const requestHash = hashRequest({
      accountId: input.accountId,
      targetBalanceMinor: input.targetBalanceMinor,
      localDate: input.localDate,
      note: normalizedNote,
      requestId: input.requestId
    });
    const recorded = this.persistentRequest<AccountAdjustment>(requestKey);
    if (recorded) {
      if (recorded.hash !== requestHash) throw new ConflictError("requestId 已用于另一笔余额校准");
      if (recorded.status === "undone") return { ...recorded.result, canUndo: false };
      const live = this.adjustmentRow(recorded.result.id);
      if (!live) throw new ConflictError("余额校准幂等记录与账本状态不一致");
      return this.adjustmentFromRow(live);
    }

    const existing = this.database
      .prepare("SELECT id FROM account_adjustments WHERE request_id = ?")
      .get(input.requestId) as { id: string } | undefined;
    if (existing) {
      const row = this.adjustmentRow(existing.id)!;
      if (
        row.account_id !== input.accountId ||
        Number(row.target_balance_minor) !== input.targetBalanceMinor ||
        row.local_date !== input.localDate ||
        row.note !== normalizedNote
      ) {
        throw new ConflictError("requestId 已用于另一笔余额校准");
      }
      const result = this.adjustmentFromRow(row);
      this.setPersistentRequest(requestKey, { hash: requestHash, result, status: "applied" });
      return result;
    }

    const account = this.activeAccount(input.accountId);
    const delta = input.targetBalanceMinor - account.balanceMinor;
    if (delta === 0) throw new ConflictError("实际余额与当前余额相同，无需校准");
    const now = isoNow();
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO account_adjustments(
      id, account_id, target_balance_minor, delta_minor, local_date, note, request_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.accountId,
        input.targetBalanceMinor,
        delta,
        input.localDate,
        normalizedNote,
        input.requestId,
        now,
        now
      );
    this.reconcileSource("adjustment", id, new Map([[input.accountId, delta]]), input.localDate, input.requestId);
    this.ledger.audit(actor, "account.adjust", "account_adjustment", id);
    const result = this.adjustmentFromRow(this.adjustmentRow(id)!);
    this.setPersistentRequest(requestKey, { hash: requestHash, result, status: "applied" }, now);
    return result;
  }

  adjustAccount(rawInput: AdjustmentInput): AccountAdjustment {
    const input = adjustmentInputSchema.parse(rawInput);
    return this.savepoint(() => this.createAdjustment(input, "user"));
  }

  protected undoAdjustmentInternal(id: string, actor: "user" | "openclaw", requestId?: string): Account {
    const current = this.adjustmentRow(id);
    if (!current) throw new NotFoundError("余额校准不存在");
    if (!current.can_undo) throw new ConflictError("只能撤销该账户最新的一条余额校准");

    const adjustmentSnapshot = this.adjustmentFromRow(current);
    const createRequestKey = current.request_id ? `funds.adjustment_request.${current.request_id}` : null;
    const createRequestHash = current.request_id
      ? hashRequest({
          accountId: current.account_id,
          targetBalanceMinor: Number(current.target_balance_minor),
          localDate: current.local_date,
          note: current.note,
          requestId: current.request_id
        })
      : null;
    if (createRequestKey && createRequestHash) {
      const recorded = this.persistentRequest<AccountAdjustment>(createRequestKey);
      if (recorded && recorded.hash !== createRequestHash) {
        throw new ConflictError("余额校准幂等记录与账本状态不一致");
      }
    }

    this.reconcileSource("adjustment", id, new Map(), current.local_date, requestId);
    this.database.prepare("DELETE FROM account_adjustments WHERE id = ?").run(id);
    if (actor === "user") {
      this.database
        .prepare(
          `UPDATE openclaw_operations SET undoable = 0
        WHERE entity_type = 'account_adjustment' AND entity_id = ? AND status = 'applied'`
        )
        .run(id);
    }
    if (createRequestKey && createRequestHash) {
      this.setPersistentRequest(createRequestKey, {
        hash: createRequestHash,
        result: { ...adjustmentSnapshot, canUndo: false },
        status: "undone"
      });
    }
    this.ledger.audit(actor, "account.adjust.undo", "account_adjustment", id, {
      accountId: current.account_id,
      requestId: requestId ?? null
    });
    return this.getAccount(current.account_id);
  }

  undoLatestAdjustment(id: string, input: { expectedUpdatedAt: string; requestId: string }): Account {
    const requestKey = `funds.adjustment_undo_request.${input.requestId}`;
    const requestHash = hashRequest({ adjustmentId: id, expectedUpdatedAt: input.expectedUpdatedAt });
    const replay = this.persistentRequest<Account>(requestKey);
    if (replay) {
      if (replay.hash !== requestHash) throw new ConflictError("requestId 已用于撤销另一笔余额校准");
      return replay.result;
    }
    return this.savepoint(() => {
      const current = this.adjustmentRow(id);
      if (!current) throw new NotFoundError("余额校准不存在");
      if (current.updated_at !== input.expectedUpdatedAt) throw new ConflictError("余额校准已经更新，请刷新后重试");
      const account = this.undoAdjustmentInternal(id, "user", input.requestId);
      this.setPersistentRequest(requestKey, { hash: requestHash, result: account, status: "applied" });
      return account;
    });
  }

  undoAdjustment(id: string): void {
    this.savepoint(() => {
      this.undoAdjustmentInternal(id, "openclaw");
    });
  }
}
