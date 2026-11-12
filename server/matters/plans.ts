import { randomUUID } from "node:crypto";
import type { Plan, PlanAttentionState, PlanSummary } from "../../shared/types";
import { planCompleteSchema, planInputSchema, planPatchSchema, planQuerySchema } from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import { minorToDecimal, toCsv } from "../csv";
import {
  mapLink,
  type PlanInput,
  type PlanPatch,
  type PlanCompleteInput,
  type PlanQuery,
  type IdempotencyOptions,
  type SqlValue,
  type PlanRow
} from "./base";
import { SubscriptionMatters } from "./subscriptions";

/** One-shot plans; completing one with an amount creates or links an expense in the same savepoint. */
export abstract class PlanMatters extends SubscriptionMatters {
  protected planAttentionState(row: PlanRow, today = this.today()): PlanAttentionState {
    if (row.status !== "open" || row.deleted_at || !row.due_date) return "none";
    if (row.due_date < today) return "overdue";
    const due = new Date(`${today}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() + Number(row.reminder_days));
    return row.due_date <= due.toISOString().slice(0, 10) ? "due" : "scheduled";
  }

  protected planFromRow(row: PlanRow, today?: string): Plan {
    const linked =
      row.ledger_link_mode === "create" || row.ledger_link_mode === "existing"
        ? this.linkedTransactionDetails(row.ledger_transaction_id)
        : null;
    const amountMinor = row.amount_minor == null ? null : Number(row.amount_minor);
    return {
      id: row.id,
      title: row.title,
      amountMinor,
      dueDate: row.due_date,
      reminderDays: Number(row.reminder_days),
      status: row.status,
      note: row.note,
      completedAt: row.completed_at,
      attentionState: this.planAttentionState(row, today),
      ledgerLink: mapLink(
        row.ledger_link_mode,
        row.ledger_transaction_id,
        linked?.amountMinor ?? amountMinor,
        "CNY",
        linked?.accountAmountMinor ?? null
      ),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at
    };
  }

  listPlans(
    rawQuery: Partial<PlanQuery> = {},
    today = this.today()
  ): { items: Plan[]; total: number; page: number; pageSize: number } {
    const query = planQuerySchema.parse(rawQuery);
    this.purgeExpiredTrash();
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (query.status === "active") clauses.push("deleted_at IS NULL");
    if (query.status === "trash") clauses.push("deleted_at IS NOT NULL");
    if (query.planStatus) {
      clauses.push("status = ?");
      values.push(query.planStatus);
    }
    if (query.search) {
      clauses.push("(title LIKE ? ESCAPE '\\' OR COALESCE(note, '') LIKE ? ESCAPE '\\')");
      const term = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      values.push(term, term);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const count = this.database.prepare(`SELECT COUNT(*) AS count FROM plans ${where}`).get(...values) as {
      count: number;
    };
    const rows = this.database
      .prepare(
        `SELECT * FROM plans ${where}
      ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'cancelled' THEN 1 ELSE 2 END,
        CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date ASC, created_at DESC
      LIMIT ? OFFSET ?`
      )
      .all(...values, query.pageSize, (query.page - 1) * query.pageSize) as unknown as PlanRow[];
    return {
      items: rows.map((row) => this.planFromRow(row, today)),
      total: Number(count.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  getPlan(id: string, includeDeleted = true, today = this.today()): Plan {
    const deleted = includeDeleted ? "" : " AND deleted_at IS NULL";
    const row = this.database.prepare(`SELECT * FROM plans WHERE id = ?${deleted}`).get(id) as unknown as
      PlanRow | undefined;
    if (!row) throw new NotFoundError("计划不存在");
    return this.planFromRow(row, today);
  }

  getPlanByTransactionId(transactionId: string): Plan | null {
    const row = this.database
      .prepare(`SELECT * FROM plans WHERE ledger_transaction_id = ? AND deleted_at IS NULL`)
      .get(transactionId) as unknown as PlanRow | undefined;
    return row ? this.planFromRow(row) : null;
  }

  createPlan(rawInput: PlanInput, options: IdempotencyOptions = {}): Plan {
    const input = planInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "plan.create", { input }, () => {
      const now = new Date().toISOString();
      const id = randomUUID();
      this.database
        .prepare(
          `INSERT INTO plans(id, title, amount_minor, due_date, reminder_days, status, note, completed_at, ledger_link_mode, ledger_transaction_id, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?, NULL, 'none', NULL, ?, ?, NULL)`
        )
        .run(
          id,
          input.title,
          input.amountMinor ?? null,
          input.dueDate ?? null,
          input.reminderDays,
          input.note?.trim() || null,
          now,
          now
        );
      this.audit(options.actor ?? "user", "plan.create", "plan", id, [
        "title",
        "amountMinor",
        "dueDate",
        "reminderDays",
        "note"
      ]);
      return this.getPlan(id);
    });
  }

  updatePlan(id: string, rawPatch: PlanPatch, options: IdempotencyOptions = {}): Plan {
    const input = planPatchSchema.parse(rawPatch);
    const current = this.getPlan(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    if (current.status !== "open" || current.ledgerLink.mode !== "none") {
      throw new ConflictError("已完成或已入账的计划不能修改，请新建一项或软删除");
    }
    return this.executeIdempotent(options, "plan.update", { id, input }, () => {
      const nextStatus = input.status ?? current.status;
      if (nextStatus === "cancelled" && current.ledgerLink.mode !== "none") {
        throw new ConflictError("已入账的计划不能取消");
      }
      const now = new Date().toISOString();
      this.database
        .prepare(
          `UPDATE plans SET title = ?, amount_minor = ?, due_date = ?, reminder_days = ?, status = ?, note = ?, completed_at = ?, updated_at = ?
        WHERE id = ? AND deleted_at IS NULL`
        )
        .run(
          input.title ?? current.title,
          input.amountMinor === undefined ? current.amountMinor : input.amountMinor,
          input.dueDate === undefined ? current.dueDate : input.dueDate,
          input.reminderDays ?? current.reminderDays,
          nextStatus,
          input.note === undefined ? current.note : input.note?.trim() || null,
          nextStatus === "open" ? null : current.completedAt,
          now,
          id
        );
      this.audit(
        options.actor ?? "user",
        "plan.update",
        "plan",
        id,
        Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      );
      return this.getPlan(id);
    });
  }

  completePlan(id: string, rawInput: PlanCompleteInput, options: IdempotencyOptions = {}): Plan {
    const input = planCompleteSchema.parse(rawInput);
    const current = this.getPlan(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    if (current.status !== "open") throw new ConflictError("只有未完成的计划可以勾选完成");
    if (current.ledgerLink.mode !== "none") throw new ConflictError("这项计划已经入账");
    const amountMinor = input.amountMinor ?? current.amountMinor;
    const paidDate = input.localDate ?? this.today();
    const note = input.note === undefined ? current.note : input.note?.trim() || null;
    return this.executeIdempotent(options, "plan.complete", { id, input }, () => {
      let link: { mode: "none" | "existing" | "create"; transactionId: string | null; amountMinor: number | null } = {
        mode: "none",
        transactionId: null,
        amountMinor: null
      };
      if (amountMinor) {
        const trackingStarted = this.funds?.startedOn();
        if (!input.ledgerLink || input.ledgerLink.mode === "none") {
          throw new ConflictError(
            trackingStarted && paidDate >= trackingStarted
              ? "资金追踪启用后，有金额的计划完成必须选择支出分类和支付账户"
              : "有金额的计划完成必须关联或创建账目"
          );
        }
        if (
          trackingStarted &&
          paidDate >= trackingStarted &&
          input.ledgerLink.mode === "create" &&
          !input.ledgerLink.accountId
        ) {
          throw new ConflictError("资金追踪启用后，有金额的计划完成必须选择支付账户");
        }
        link = this.getLedgerLinkTransaction(
          input.ledgerLink,
          "expense",
          amountMinor,
          "CNY",
          paidDate,
          note ?? current.title
        );
        if (
          trackingStarted &&
          paidDate >= trackingStarted &&
          link.transactionId &&
          !this.ledger.getTransaction(link.transactionId, false).accountId
        ) {
          throw new ConflictError("计划入账的支出缺少资金账户");
        }
      } else if (input.ledgerLink && input.ledgerLink.mode !== "none") {
        throw new ConflictError("没有金额的计划不能关联账本");
      }
      const now = new Date().toISOString();
      this.database
        .prepare(
          `UPDATE plans SET amount_minor = ?, status = 'completed', note = ?, completed_at = ?, ledger_link_mode = ?, ledger_transaction_id = ?, updated_at = ?
        WHERE id = ? AND deleted_at IS NULL`
        )
        .run(amountMinor, note, paidDate, link.mode, link.transactionId, now, id);
      this.audit(options.actor ?? "user", "plan.complete", "plan", id, ["status", "amountMinor", "ledgerLink"]);
      return this.getPlan(id);
    });
  }

  deletePlan(id: string, options: IdempotencyOptions = {}, expectedUpdatedAt?: string): Plan {
    const current = this.getPlan(id, false);
    this.assertExpected(current.updatedAt, expectedUpdatedAt);
    return this.executeIdempotent(options, "plan.delete", { id, expectedUpdatedAt }, () => {
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE plans SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
        .run(now, now, id);
      this.audit(options.actor ?? "user", "plan.delete", "plan", id);
      return this.getPlan(id);
    });
  }

  restorePlan(id: string, options: IdempotencyOptions = {}): Plan {
    return this.executeIdempotent(options, "plan.restore", { id }, () => {
      const current = this.getPlan(id, true);
      if (!current.deletedAt) return current;
      const now = new Date().toISOString();
      this.database.prepare("UPDATE plans SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.audit(options.actor ?? "user", "plan.restore", "plan", id);
      return this.getPlan(id);
    });
  }

  planSummary(today = this.today()): PlanSummary {
    const list = this.allPages((page) => this.listPlans({ page, pageSize: 100, status: "active" }, today));
    const openItems = list.filter((item) => item.status === "open");
    const dueItems = openItems.filter((item) => item.attentionState === "due");
    const overdueItems = openItems.filter((item) => item.attentionState === "overdue");
    const attention = [...overdueItems, ...dueItems];
    return {
      openCount: openItems.length,
      attentionCount: attention.length,
      dueCount: dueItems.length,
      overdueCount: overdueItems.length,
      openAmountMinor: openItems.reduce((sum, item) => sum + (item.amountMinor ?? 0), 0),
      upcoming: attention.slice(0, 10)
    };
  }

  exportPlansCsv(): string {
    const rows = [
      ["标题", "待付金额（元）", "到期日", "提醒天数", "状态", "完成日期", "关联账目", "备注"],
      ...this.allPages((page) => this.listPlans({ status: "all", page, pageSize: 100 })).map((plan) => [
        plan.title,
        plan.amountMinor == null ? "" : minorToDecimal(plan.amountMinor),
        plan.dueDate,
        plan.reminderDays,
        plan.status,
        plan.completedAt,
        plan.ledgerLink.transactionId,
        plan.note
      ])
    ];
    return toCsv(rows);
  }
}
