import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FundsService } from "../funds";
import type { MattersRepository } from "../matters";
import type { OpenClawControlService } from "../openclaw-control";
import type { LedgerRepository } from "../repository";
import { amountToMinor, directRequestId as requestId, textResult } from "./shared";

type MatterSnapshotEntity =
  "borrower" | "loan" | "loan_repayment" | "subscription" | "subscription_payment" | "transaction" | "plan";
type MatterSnapshot = {
  entityType: MatterSnapshotEntity;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

function appendLinkedTransaction(
  snapshots: MatterSnapshot[],
  repository: LedgerRepository,
  openclaw: OpenClawControlService,
  link: { mode: string; transactionId: string | null } | null | undefined,
  seen: Set<string>
): void {
  if (link?.mode !== "create" || !link.transactionId || seen.has(link.transactionId)) return;
  const transaction = repository.getTransaction(link.transactionId, true);
  seen.add(transaction.id);
  snapshots.push({
    entityType: "transaction",
    entityId: transaction.id,
    before: null,
    after: openclaw.transactionSnapshot(transaction)
  });
}

/** Borrowers, loans, repayments, subscriptions, payments and plans. Writes require direct mode. */
export function registerMatterTools(
  server: McpServer,
  repository: LedgerRepository,
  openclaw: OpenClawControlService,
  matters: MattersRepository,
  funds?: FundsService
): void {
  const expectedUpdatedAt = z.string().datetime();
  const amount = z.number().positive().max(1_000_000_000).describe("金额，元，最多两位小数");
  const accountReference = z.string().trim().min(1).max(100).optional();
  const resolveAccount = (reference: string | undefined): string | undefined => {
    if (!reference) return undefined;
    if (!funds) throw new Error("资金服务未启用");
    return funds.resolveAccountId(reference);
  };
  const matterPage = {
    status: z.enum(["active", "trash", "all"]).optional().default("active"),
    search: z.string().max(80).optional(),
    page: z.number().int().positive().optional().default(1),
    pageSize: z.number().int().min(1).max(100).optional().default(30)
  };

  // Read-only tools are intentionally available in both confirm and direct
  // modes.  They return the same public shapes as the REST endpoints.
  server.registerTool(
    "list_borrowers",
    {
      description: "查询借款人、已借出、已归还和当前未还金额。不会修改数据。",
      inputSchema: matterPage
    },
    async (input) => {
      const result = matters.listBorrowers(input);
      repository.audit("openclaw", "mcp.list_borrowers", "borrower", null, { count: result.items.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "list_loans",
    {
      description: "查询借款及还款流水。可按借款人、状态、关键词和分页查询。",
      inputSchema: {
        ...matterPage,
        borrowerId: z.string().uuid().optional(),
        loanStatus: z.enum(["active", "settled"]).optional()
      }
    },
    async (input) => {
      const result = matters.listLoans(input);
      repository.audit("openclaw", "mcp.list_loans", "loan", null, { count: result.items.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "get_loan",
    {
      description: "读取一笔借款和其全部还款流水。",
      inputSchema: { loanId: z.string().uuid() }
    },
    async ({ loanId }) => {
      const result = matters.getLoan(loanId, true);
      repository.audit("openclaw", "mcp.get_loan", "loan", loanId);
      return textResult(result);
    }
  );

  server.registerTool(
    "get_loan_summary",
    {
      description: "获取总借出、总归还、未还余额和未结清借款数量。",
      inputSchema: {}
    },
    async () => {
      const result = matters.loanSummary();
      repository.audit("openclaw", "mcp.get_loan_summary", "loan", null);
      return textResult(result);
    }
  );

  server.registerTool(
    "list_loan_repayments",
    {
      description: "查询指定借款的还款流水。",
      inputSchema: { loanId: z.string().uuid(), includeDeleted: z.boolean().optional().default(false) }
    },
    async ({ loanId, includeDeleted }) => {
      const result = matters.listRepayments(loanId, includeDeleted);
      repository.audit("openclaw", "mcp.list_loan_repayments", "loan_repayment", loanId, { count: result.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "list_subscriptions",
    {
      description: "查询订阅、下次续费日、到期状态和付款历史。",
      inputSchema: { ...matterPage, subscriptionStatus: z.enum(["active", "paused", "cancelled"]).optional() }
    },
    async (input) => {
      const result = matters.listSubscriptions(input);
      repository.audit("openclaw", "mcp.list_subscriptions", "subscription", null, { count: result.items.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "get_subscription",
    {
      description: "读取一项订阅和其付款历史。",
      inputSchema: { subscriptionId: z.string().uuid() }
    },
    async ({ subscriptionId }) => {
      const result = matters.getSubscription(subscriptionId, true);
      repository.audit("openclaw", "mcp.get_subscription", "subscription", subscriptionId);
      return textResult(result);
    }
  );

  server.registerTool(
    "get_subscription_summary",
    {
      description:
        "获取启用中的订阅、近期需要处理的续费和按币种汇总。attentionCount 含提醒窗口内即将续费的项目，confirmCount 只含续费日已到、需要确认付款的项目；currencies 是常规价格直接相加，monthlyEquivalent 把年付除以 12、自定义周期按 30 天折算成每月花费。",
      inputSchema: {}
    },
    async () => {
      const result = matters.subscriptionSummary();
      repository.audit("openclaw", "mcp.get_subscription_summary", "subscription", null);
      return textResult(result);
    }
  );

  server.registerTool(
    "list_subscription_payments",
    {
      description: "查询指定订阅的付款历史。",
      inputSchema: { subscriptionId: z.string().uuid(), includeDeleted: z.boolean().optional().default(false) }
    },
    async ({ subscriptionId, includeDeleted }) => {
      const result = matters.listPayments(subscriptionId, includeDeleted);
      repository.audit("openclaw", "mcp.list_subscription_payments", "subscription_payment", subscriptionId, {
        count: result.length
      });
      return textResult(result);
    }
  );

  server.registerTool(
    "list_plans",
    {
      description: "查询一次性财务计划。日期和金额都可选；无到期日的计划不会进入提醒。",
      inputSchema: { ...matterPage, planStatus: z.enum(["open", "completed", "cancelled"]).optional() }
    },
    async (input) => {
      const result = matters.listPlans(input);
      repository.audit("openclaw", "mcp.list_plans", "plan", null, { count: result.items.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "get_plan",
    {
      description: "读取一项财务计划。",
      inputSchema: { planId: z.string().uuid() }
    },
    async ({ planId }) => {
      const result = matters.getPlan(planId, true);
      repository.audit("openclaw", "mcp.get_plan", "plan", planId);
      return textResult(result);
    }
  );

  server.registerTool(
    "get_plan_summary",
    {
      description: "获取未完成计划数量、提醒数量和近期到期项。",
      inputSchema: {}
    },
    async () => {
      const result = matters.planSummary();
      repository.audit("openclaw", "mcp.get_plan_summary", "plan", null);
      return textResult(result);
    }
  );

  server.registerTool(
    "direct_create_borrower",
    {
      description: "direct 模式下立即新增借款人；必须提供 requestId。",
      inputSchema: { requestId, name: z.string().min(1).max(80), note: z.string().max(240).nullable().optional() }
    },
    async (input) =>
      textResult(
        openclaw.execute({
          requestId: input.requestId,
          action: "borrower.create",
          entityType: "borrower",
          summary: "OpenClaw 新增借款人",
          request: input,
          run: () => {
            const result = matters.createBorrower({ name: input.name, note: input.note }, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "borrower" as const,
                  entityId: result.id,
                  before: null,
                  after: openclaw.borrowerSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_borrower",
    {
      description: "direct 模式下修改借款人。必须传入最近查询到的 updatedAt。",
      inputSchema: {
        requestId,
        borrowerId: z.string().uuid(),
        expectedUpdatedAt,
        name: z.string().min(1).max(80).optional(),
        note: z.string().max(240).nullable().optional(),
        isArchived: z.boolean().optional()
      }
    },
    async ({ requestId: idempotency, borrowerId, expectedUpdatedAt: expected, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "borrower.update",
          entityType: "borrower",
          summary: "OpenClaw 修改借款人",
          request: { borrowerId, expectedUpdatedAt: expected, ...changes },
          run: () => {
            const before = matters.getBorrower(borrowerId, false);
            if (before.updatedAt !== expected) throw new Error("借款人已经变化，请重新查询后再修改");
            const result = matters.updateBorrower(
              borrowerId,
              { ...changes, expectedUpdatedAt: expected },
              { actor: "openclaw" }
            );
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "borrower" as const,
                  entityId: result.id,
                  before: openclaw.borrowerSnapshot(before),
                  after: openclaw.borrowerSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_delete_borrower",
    {
      description: "direct 模式下将借款人移入 30 天回收站。借款人必须没有未删除的借款。",
      inputSchema: { requestId, borrowerId: z.string().uuid(), expectedUpdatedAt }
    },
    async ({ requestId: idempotency, borrowerId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "borrower.delete",
          entityType: "borrower",
          summary: "OpenClaw 删除借款人",
          request: { borrowerId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getBorrower(borrowerId, false);
            if (before.updatedAt !== expected) throw new Error("借款人已经变化，请重新查询后再删除");
            const result = matters.deleteBorrower(borrowerId, { actor: "openclaw" }, expected);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "borrower" as const,
                  entityId: result.id,
                  before: openclaw.borrowerSnapshot(before),
                  after: openclaw.borrowerSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_restore_borrower",
    {
      description: "direct 模式下从回收站恢复借款人。",
      inputSchema: { requestId, borrowerId: z.string().uuid(), expectedUpdatedAt: expectedUpdatedAt.optional() }
    },
    async ({ requestId: idempotency, borrowerId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "borrower.restore",
          entityType: "borrower",
          summary: "OpenClaw 恢复借款人",
          request: { borrowerId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getBorrower(borrowerId, true);
            if (expected && before.updatedAt !== expected) throw new Error("借款人已经变化，请重新查询后再恢复");
            const result = matters.restoreBorrower(borrowerId, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "borrower" as const,
                  entityId: result.id,
                  before: openclaw.borrowerSnapshot(before),
                  after: openclaw.borrowerSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_create_loan",
    {
      description: "direct 模式下立即新增一笔别人欠你的借款。可选关联或同时创建支出账目。",
      inputSchema: {
        requestId,
        borrowerId: z.string().uuid(),
        amount,
        localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        purpose: z.string().max(120).nullable().optional(),
        note: z.string().max(240).nullable().optional(),
        account: accountReference,
        ledgerLink: z.record(z.string(), z.unknown()).optional()
      }
    },
    async ({ requestId: idempotency, amount: value, account, ...input }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.create",
          entityType: "loan",
          summary: "OpenClaw 新增借款",
          request: { amount: value, ...input },
          run: () => {
            const result = matters.createLoan(
              { ...input, principalMinor: amountToMinor(value), accountId: resolveAccount(account) } as never,
              { actor: "openclaw" }
            );
            const snapshots: MatterSnapshot[] = [
              { entityType: "loan", entityId: result.id, before: null, after: openclaw.loanSnapshot(result) }
            ];
            appendLinkedTransaction(snapshots, repository, openclaw, result.ledgerLink, new Set());
            return { result, entityId: result.id, snapshots };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_loan",
    {
      description: "direct 模式下修改借款金额、日期、用途或备注；金额不能低于已还金额。",
      inputSchema: {
        requestId,
        loanId: z.string().uuid(),
        expectedUpdatedAt,
        amount: amount.optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        purpose: z.string().max(120).nullable().optional(),
        note: z.string().max(240).nullable().optional(),
        account: accountReference
      }
    },
    async ({ requestId: idempotency, loanId, expectedUpdatedAt: expected, amount: value, account, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.update",
          entityType: "loan",
          summary: "OpenClaw 修改借款",
          request: { loanId, expectedUpdatedAt: expected, amount: value, ...changes },
          run: () => {
            const before = matters.getLoan(loanId, false);
            if (before.updatedAt !== expected) throw new Error("借款已经变化，请重新查询后再修改");
            const patch = {
              ...changes,
              expectedUpdatedAt: expected,
              ...(value === undefined ? {} : { principalMinor: amountToMinor(value) }),
              ...(account === undefined ? {} : { accountId: resolveAccount(account) })
            };
            const result = matters.updateLoan(loanId, patch as never, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "loan" as const,
                  entityId: result.id,
                  before: openclaw.loanSnapshot(before),
                  after: openclaw.loanSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_delete_loan",
    {
      description: "direct 模式下将借款移入 30 天回收站。",
      inputSchema: { requestId, loanId: z.string().uuid(), expectedUpdatedAt }
    },
    async ({ requestId: idempotency, loanId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.delete",
          entityType: "loan",
          summary: "OpenClaw 删除借款",
          request: { loanId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getLoan(loanId, false);
            if (before.updatedAt !== expected) throw new Error("借款已经变化，请重新查询后再删除");
            const result = matters.deleteLoan(loanId, { actor: "openclaw" }, expected);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "loan" as const,
                  entityId: result.id,
                  before: openclaw.loanSnapshot(before),
                  after: openclaw.loanSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_restore_loan",
    {
      description: "direct 模式下从回收站恢复借款。",
      inputSchema: { requestId, loanId: z.string().uuid(), expectedUpdatedAt: expectedUpdatedAt.optional() }
    },
    async ({ requestId: idempotency, loanId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.restore",
          entityType: "loan",
          summary: "OpenClaw 恢复借款",
          request: { loanId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getLoan(loanId, true);
            if (expected && before.updatedAt !== expected) throw new Error("借款已经变化，请重新查询后再恢复");
            const result = matters.restoreLoan(loanId, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "loan" as const,
                  entityId: result.id,
                  before: openclaw.loanSnapshot(before),
                  after: openclaw.loanSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  const repaymentInput = {
    requestId,
    loanId: z.string().uuid(),
    amount,
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().max(240).nullable().optional(),
    account: accountReference,
    ledgerLink: z.record(z.string(), z.unknown()).optional()
  };
  server.registerTool(
    "direct_record_loan_repayment",
    {
      description: "direct 模式下记录一笔还款，不能超过该借款剩余金额，可选创建收入账目。",
      inputSchema: repaymentInput
    },
    async ({ requestId: idempotency, loanId, amount: value, account, ...input }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.repayment.create",
          entityType: "loan_repayment",
          summary: "OpenClaw 记录借款还款",
          request: { loanId, amount: value, ...input },
          run: () => {
            const beforeLoan = matters.getLoan(loanId, false);
            const result = matters.createRepayment(
              loanId,
              { ...input, amountMinor: amountToMinor(value), accountId: resolveAccount(account) } as never,
              { actor: "openclaw" }
            );
            const afterLoan = matters.getLoan(loanId, false);
            const snapshots: MatterSnapshot[] = [
              {
                entityType: "loan",
                entityId: loanId,
                before: openclaw.loanSnapshot(beforeLoan),
                after: openclaw.loanSnapshot(afterLoan)
              },
              {
                entityType: "loan_repayment",
                entityId: result.id,
                before: null,
                after: openclaw.repaymentSnapshot(result)
              }
            ];
            appendLinkedTransaction(snapshots, repository, openclaw, result.ledgerLink, new Set());
            return { result, entityId: result.id, snapshots };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_loan_repayment",
    {
      description: "direct 模式下修改还款金额、日期或备注；必须传入当前 updatedAt。",
      inputSchema: {
        requestId,
        repaymentId: z.string().uuid(),
        expectedUpdatedAt,
        amount: amount.optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).nullable().optional(),
        account: accountReference
      }
    },
    async ({ requestId: idempotency, repaymentId, expectedUpdatedAt: expected, amount: value, account, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.repayment.update",
          entityType: "loan_repayment",
          summary: "OpenClaw 修改还款",
          request: { repaymentId, expectedUpdatedAt: expected, amount: value, ...changes },
          run: () => {
            const before = matters.getRepayment(repaymentId, false);
            if (before.updatedAt !== expected) throw new Error("还款记录已经变化，请重新查询后再修改");
            const beforeLoan = matters.getLoan(before.loanId, false);
            const patch = {
              ...changes,
              expectedUpdatedAt: expected,
              ...(value === undefined ? {} : { amountMinor: amountToMinor(value) }),
              ...(account === undefined ? {} : { accountId: resolveAccount(account) })
            };
            const result = matters.updateRepayment(repaymentId, patch as never, { actor: "openclaw" });
            const afterLoan = matters.getLoan(before.loanId, false);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "loan_repayment" as const,
                  entityId: result.id,
                  before: openclaw.repaymentSnapshot(before),
                  after: openclaw.repaymentSnapshot(result)
                },
                {
                  entityType: "loan" as const,
                  entityId: before.loanId,
                  before: openclaw.loanSnapshot(beforeLoan),
                  after: openclaw.loanSnapshot(afterLoan)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_delete_loan_repayment",
    {
      description: "direct 模式下将还款记录移入 30 天回收站。",
      inputSchema: { requestId, repaymentId: z.string().uuid(), expectedUpdatedAt }
    },
    async ({ requestId: idempotency, repaymentId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.repayment.delete",
          entityType: "loan_repayment",
          summary: "OpenClaw 删除借款还款",
          request: { repaymentId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getRepayment(repaymentId, false);
            if (before.updatedAt !== expected) throw new Error("还款记录已经变化，请重新查询后再删除");
            const beforeLoan = matters.getLoan(before.loanId, false);
            const result = matters.deleteRepayment(repaymentId, { actor: "openclaw" }, expected);
            const afterLoan = matters.getLoan(before.loanId, false);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "loan_repayment" as const,
                  entityId: result.id,
                  before: openclaw.repaymentSnapshot(before),
                  after: openclaw.repaymentSnapshot(result)
                },
                {
                  entityType: "loan" as const,
                  entityId: before.loanId,
                  before: openclaw.loanSnapshot(beforeLoan),
                  after: openclaw.loanSnapshot(afterLoan)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_restore_loan_repayment",
    {
      description: "direct 模式下从回收站恢复还款记录。",
      inputSchema: { requestId, repaymentId: z.string().uuid(), expectedUpdatedAt: expectedUpdatedAt.optional() }
    },
    async ({ requestId: idempotency, repaymentId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "loan.repayment.restore",
          entityType: "loan_repayment",
          summary: "OpenClaw 恢复借款还款",
          request: { repaymentId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getRepayment(repaymentId, true);
            if (expected && before.updatedAt !== expected) throw new Error("还款记录已经变化，请重新查询后再恢复");
            const beforeLoan = matters.getLoan(before.loanId, false);
            const result = matters.restoreRepayment(repaymentId, { actor: "openclaw" });
            const afterLoan = matters.getLoan(before.loanId, false);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "loan_repayment" as const,
                  entityId: result.id,
                  before: openclaw.repaymentSnapshot(before),
                  after: openclaw.repaymentSnapshot(result)
                },
                {
                  entityType: "loan" as const,
                  entityId: before.loanId,
                  before: openclaw.loanSnapshot(beforeLoan),
                  after: openclaw.loanSnapshot(afterLoan)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_create_subscription",
    {
      description: "direct 模式下新增订阅，可指定月/年/自定义周期和首笔付款。",
      inputSchema: {
        requestId,
        name: z.string().min(1).max(100),
        plan: z.string().max(100).nullable().optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        amount,
        currency: z.enum(["CNY", "USD"]),
        cycle: z.enum(["month", "year", "custom"]),
        customDays: z.number().int().min(1).max(366).optional().nullable(),
        nextBillingDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
        reminderDays: z.number().int().min(0).max(60).optional(),
        website: z.string().url().max(500).nullable().optional(),
        note: z.string().max(240).nullable().optional(),
        initialPayment: z
          .object({
            amount,
            localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            note: z.string().max(240).nullable().optional(),
            ledgerLink: z.record(z.string(), z.unknown()).optional()
          })
          .optional()
      }
    },
    async ({ requestId: idempotency, amount: value, initialPayment, ...input }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "subscription.create",
          entityType: "subscription",
          summary: "OpenClaw 新增订阅",
          request: { amount: value, initialPayment, ...input },
          run: () => {
            const result = matters.createSubscription(
              {
                ...input,
                recurringAmountMinor: amountToMinor(value),
                initialPayment: initialPayment
                  ? {
                      amountMinor: amountToMinor(initialPayment.amount),
                      currency: input.currency,
                      localDate: initialPayment.localDate,
                      note: initialPayment.note ?? null,
                      paymentType: "initial",
                      ledgerLink: initialPayment.ledgerLink
                    }
                  : undefined
              } as never,
              { actor: "openclaw" }
            );
            const snapshots: MatterSnapshot[] = [
              {
                entityType: "subscription",
                entityId: result.id,
                before: null,
                after: openclaw.subscriptionSnapshot(result)
              }
            ];
            const seen = new Set<string>();
            for (const payment of result.payments) {
              snapshots.push({
                entityType: "subscription_payment",
                entityId: payment.id,
                before: null,
                after: openclaw.paymentSnapshot(payment)
              });
              appendLinkedTransaction(snapshots, repository, openclaw, payment.ledgerLink, seen);
            }
            return { result, entityId: result.id, snapshots };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_subscription",
    {
      description: "direct 模式下修改订阅信息、价格、周期、续费日期、提醒或状态；必须传入当前 updatedAt。",
      inputSchema: {
        requestId,
        subscriptionId: z.string().uuid(),
        expectedUpdatedAt,
        name: z.string().min(1).max(100).optional(),
        plan: z.string().max(100).nullable().optional(),
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        amount: amount.optional(),
        currency: z.enum(["CNY", "USD"]).optional(),
        cycle: z.enum(["month", "year", "custom"]).optional(),
        customDays: z.number().int().min(1).max(366).nullable().optional(),
        nextBillingDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
        reminderDays: z.number().int().min(0).max(60).optional(),
        status: z.enum(["active", "paused", "cancelled"]).optional(),
        website: z.string().url().max(500).nullable().optional(),
        note: z.string().max(240).nullable().optional()
      }
    },
    async ({ requestId: idempotency, subscriptionId, expectedUpdatedAt: expected, amount: value, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "subscription.update",
          entityType: "subscription",
          summary: "OpenClaw 修改订阅",
          request: { subscriptionId, expectedUpdatedAt: expected, amount: value, ...changes },
          run: () => {
            const before = matters.getSubscription(subscriptionId, false);
            if (before.updatedAt !== expected) throw new Error("订阅已经变化，请重新查询后再修改");
            const patch = {
              ...changes,
              expectedUpdatedAt: expected,
              ...(value === undefined ? {} : { recurringAmountMinor: amountToMinor(value) })
            };
            const result = matters.updateSubscription(subscriptionId, patch as never, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "subscription" as const,
                  entityId: result.id,
                  before: openclaw.subscriptionSnapshot(before),
                  after: openclaw.subscriptionSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_delete_subscription",
    {
      description: "direct 模式下将订阅移入 30 天回收站。",
      inputSchema: { requestId, subscriptionId: z.string().uuid(), expectedUpdatedAt }
    },
    async ({ requestId: idempotency, subscriptionId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "subscription.delete",
          entityType: "subscription",
          summary: "OpenClaw 删除订阅",
          request: { subscriptionId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getSubscription(subscriptionId, false);
            if (before.updatedAt !== expected) throw new Error("订阅已经变化，请重新查询后再删除");
            const result = matters.deleteSubscription(subscriptionId, { actor: "openclaw" }, expected);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "subscription" as const,
                  entityId: result.id,
                  before: openclaw.subscriptionSnapshot(before),
                  after: openclaw.subscriptionSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_restore_subscription",
    {
      description: "direct 模式下从回收站恢复订阅。",
      inputSchema: { requestId, subscriptionId: z.string().uuid(), expectedUpdatedAt: expectedUpdatedAt.optional() }
    },
    async ({ requestId: idempotency, subscriptionId, expectedUpdatedAt: expected }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "subscription.restore",
          entityType: "subscription",
          summary: "OpenClaw 恢复订阅",
          request: { subscriptionId, expectedUpdatedAt: expected },
          run: () => {
            const before = matters.getSubscription(subscriptionId, true);
            if (expected && before.updatedAt !== expected) throw new Error("订阅已经变化，请重新查询后再恢复");
            const result = matters.restoreSubscription(subscriptionId, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "subscription" as const,
                  entityId: result.id,
                  before: openclaw.subscriptionSnapshot(before),
                  after: openclaw.subscriptionSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  const paymentInput = {
    requestId,
    subscriptionId: z.string().uuid(),
    amount,
    currency: z.enum(["CNY", "USD"]),
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().max(240).nullable().optional(),
    paymentType: z.enum(["initial", "renewal", "manual"]).optional(),
    ledgerLink: z.record(z.string(), z.unknown()).optional()
  };
  server.registerTool(
    "direct_record_subscription_payment",
    {
      description: "direct 模式下记录订阅续费/付款，更新下次续费日，可选创建人民币支出账目。",
      inputSchema: paymentInput
    },
    async ({ requestId: idempotency, subscriptionId, amount: value, ...input }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "subscription.payment.create",
          entityType: "subscription_payment",
          summary: "OpenClaw 记录订阅付款",
          request: { subscriptionId, amount: value, ...input },
          run: () => {
            const beforeSubscription = matters.getSubscription(subscriptionId, false);
            const result = matters.createPayment(
              subscriptionId,
              { ...input, amountMinor: amountToMinor(value), paymentType: input.paymentType ?? "renewal" } as never,
              { actor: "openclaw" }
            );
            const afterSubscription = matters.getSubscription(subscriptionId, false);
            const snapshots: MatterSnapshot[] = [
              {
                entityType: "subscription",
                entityId: subscriptionId,
                before: openclaw.subscriptionSnapshot(beforeSubscription),
                after: openclaw.subscriptionSnapshot(afterSubscription)
              },
              {
                entityType: "subscription_payment",
                entityId: result.id,
                before: null,
                after: openclaw.paymentSnapshot(result)
              }
            ];
            appendLinkedTransaction(snapshots, repository, openclaw, result.ledgerLink, new Set());
            return { result, entityId: result.id, snapshots };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_subscription_payment",
    {
      description: "direct 模式下修改订阅付款记录；必须传入当前 updatedAt。",
      inputSchema: {
        requestId,
        paymentId: z.string().uuid(),
        expectedUpdatedAt,
        amount: amount.optional(),
        currency: z.enum(["CNY", "USD"]).optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).nullable().optional(),
        paymentType: z.enum(["initial", "renewal", "manual"]).optional()
      }
    },
    async ({ requestId: idempotency, paymentId, expectedUpdatedAt: expected, amount: value, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "subscription.payment.update",
          entityType: "subscription_payment",
          summary: "OpenClaw 修改订阅付款",
          request: { paymentId, expectedUpdatedAt: expected, amount: value, ...changes },
          run: () => {
            const before = matters.getPayment(paymentId, false);
            if (before.updatedAt !== expected) throw new Error("付款记录已经变化，请重新查询后再修改");
            const beforeSubscription = matters.getSubscription(before.subscriptionId, false);
            const patch = {
              ...changes,
              expectedUpdatedAt: expected,
              ...(value === undefined ? {} : { amountMinor: amountToMinor(value) })
            };
            const result = matters.updatePayment(paymentId, patch as never, { actor: "openclaw" });
            const afterSubscription = matters.getSubscription(before.subscriptionId, false);
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "subscription_payment" as const,
                  entityId: result.id,
                  before: openclaw.paymentSnapshot(before),
                  after: openclaw.paymentSnapshot(result)
                },
                {
                  entityType: "subscription" as const,
                  entityId: before.subscriptionId,
                  before: openclaw.subscriptionSnapshot(beforeSubscription),
                  after: openclaw.subscriptionSnapshot(afterSubscription)
                }
              ]
            };
          }
        })
      )
  );

  for (const [name, action, summary, operation] of [
    ["direct_delete_subscription_payment", "subscription.payment.delete", "OpenClaw 删除订阅付款", "delete"],
    ["direct_restore_subscription_payment", "subscription.payment.restore", "OpenClaw 恢复订阅付款", "restore"]
  ] as const) {
    server.registerTool(
      name,
      {
        description:
          operation === "delete" ? "direct 模式下将订阅付款移入 30 天回收站。" : "direct 模式下从回收站恢复订阅付款。",
        inputSchema: { requestId, paymentId: z.string().uuid(), expectedUpdatedAt: expectedUpdatedAt.optional() }
      },
      async ({ requestId: idempotency, paymentId, expectedUpdatedAt: expected }) =>
        textResult(
          openclaw.execute({
            requestId: idempotency,
            action,
            entityType: "subscription_payment",
            summary,
            request: { paymentId, expectedUpdatedAt: expected },
            run: () => {
              const before = matters.getPayment(paymentId, operation === "restore");
              if (expected && before.updatedAt !== expected) throw new Error("订阅付款已经变化，请重新查询");
              const beforeSubscription = matters.getSubscription(before.subscriptionId, false);
              const result =
                operation === "delete"
                  ? matters.deletePayment(paymentId, { actor: "openclaw" }, expected)
                  : matters.restorePayment(paymentId, { actor: "openclaw" });
              const afterSubscription = matters.getSubscription(before.subscriptionId, false);
              return {
                result,
                entityId: result.id,
                snapshots: [
                  {
                    entityType: "subscription_payment" as const,
                    entityId: result.id,
                    before: openclaw.paymentSnapshot(before),
                    after: openclaw.paymentSnapshot(result)
                  },
                  {
                    entityType: "subscription" as const,
                    entityId: before.subscriptionId,
                    before: openclaw.subscriptionSnapshot(beforeSubscription),
                    after: openclaw.subscriptionSnapshot(afterSubscription)
                  }
                ]
              };
            }
          })
        )
    );
  }

  server.registerTool(
    "direct_create_plan",
    {
      description: "direct 模式下新增一次性财务计划。只需标题；日期、金额可选。不要推断日期或金额，也不要绑定账户。",
      inputSchema: {
        requestId,
        title: z.string().min(1).max(100),
        amount: amount.optional().nullable(),
        dueDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
        reminderDays: z.number().int().min(0).max(60).optional(),
        note: z.string().max(240).nullable().optional()
      }
    },
    async ({ requestId: idempotency, amount: value, ...input }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "plan.create",
          entityType: "plan",
          summary: "OpenClaw 新增计划",
          request: { amount: value, ...input },
          run: () => {
            const result = matters.createPlan(
              {
                ...input,
                amountMinor: value == null ? null : amountToMinor(value)
              },
              { actor: "openclaw" }
            );
            return {
              result,
              entityId: result.id,
              snapshots: [
                { entityType: "plan" as const, entityId: result.id, before: null, after: openclaw.planSnapshot(result) }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_plan",
    {
      description: "direct 模式下修改未完成且未入账的计划；必须传入当前 updatedAt。不能用此工具完成入账。",
      inputSchema: {
        requestId,
        planId: z.string().uuid(),
        expectedUpdatedAt,
        title: z.string().min(1).max(100).optional(),
        amount: amount.optional().nullable(),
        dueDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
        reminderDays: z.number().int().min(0).max(60).optional(),
        status: z.enum(["open", "cancelled"]).optional(),
        note: z.string().max(240).nullable().optional()
      }
    },
    async ({ requestId: idempotency, planId, expectedUpdatedAt: expected, amount: value, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "plan.update",
          entityType: "plan",
          summary: "OpenClaw 修改计划",
          request: { planId, expectedUpdatedAt: expected, amount: value, ...changes },
          run: () => {
            const before = matters.getPlan(planId, false);
            if (before.updatedAt !== expected) throw new Error("计划已经变化，请重新查询后再修改");
            const patch = {
              ...changes,
              expectedUpdatedAt: expected,
              ...(value === undefined ? {} : { amountMinor: value == null ? null : amountToMinor(value) })
            };
            const result = matters.updatePlan(planId, patch, { actor: "openclaw" });
            return {
              result,
              entityId: result.id,
              snapshots: [
                {
                  entityType: "plan" as const,
                  entityId: result.id,
                  before: openclaw.planSnapshot(before),
                  after: openclaw.planSnapshot(result)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_complete_plan",
    {
      description:
        "direct 模式下完成一项计划。无金额只改状态；有金额必须创建或关联支出（资金启用后还要支付账户），不要推断分类或账户。",
      inputSchema: {
        requestId,
        planId: z.string().uuid(),
        expectedUpdatedAt,
        amount: amount.optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).nullable().optional(),
        ledgerLink: z.record(z.string(), z.unknown()).optional(),
        account: accountReference
      }
    },
    async ({
      requestId: idempotency,
      planId,
      expectedUpdatedAt: expected,
      amount: value,
      account,
      ledgerLink,
      ...input
    }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "plan.complete",
          entityType: "plan",
          summary: "OpenClaw 完成计划",
          request: { planId, expectedUpdatedAt: expected, amount: value, account, ledgerLink, ...input },
          run: () => {
            const before = matters.getPlan(planId, false);
            if (before.updatedAt !== expected) throw new Error("计划已经变化，请重新查询后再完成");
            const accountId = resolveAccount(account);
            const link = ledgerLink ? { ...ledgerLink, ...(accountId ? { accountId } : {}) } : undefined;
            const result = matters.completePlan(
              planId,
              {
                ...input,
                expectedUpdatedAt: expected,
                amountMinor: value == null ? undefined : amountToMinor(value),
                ledgerLink: link
              } as never,
              { actor: "openclaw" }
            );
            const snapshots: MatterSnapshot[] = [
              {
                entityType: "plan",
                entityId: result.id,
                before: openclaw.planSnapshot(before),
                after: openclaw.planSnapshot(result)
              }
            ];
            appendLinkedTransaction(snapshots, repository, openclaw, result.ledgerLink, new Set());
            return { result, entityId: result.id, snapshots };
          }
        })
      )
  );

  for (const [name, action, summary, operation] of [
    ["direct_delete_plan", "plan.delete", "OpenClaw 删除计划", "delete"],
    ["direct_restore_plan", "plan.restore", "OpenClaw 恢复计划", "restore"]
  ] as const) {
    server.registerTool(
      name,
      {
        description:
          operation === "delete"
            ? "direct 模式下将计划移入 30 天回收站。不会删除已入账的支出。"
            : "direct 模式下从回收站恢复计划。",
        inputSchema: { requestId, planId: z.string().uuid(), expectedUpdatedAt: expectedUpdatedAt.optional() }
      },
      async ({ requestId: idempotency, planId, expectedUpdatedAt: expected }) =>
        textResult(
          openclaw.execute({
            requestId: idempotency,
            action,
            entityType: "plan",
            summary,
            request: { planId, expectedUpdatedAt: expected },
            run: () => {
              const before = matters.getPlan(planId, operation === "restore");
              if (expected && before.updatedAt !== expected) throw new Error("计划已经变化，请重新查询");
              const result =
                operation === "delete"
                  ? matters.deletePlan(planId, { actor: "openclaw" }, expected)
                  : matters.restorePlan(planId, { actor: "openclaw" });
              return {
                result,
                entityId: result.id,
                snapshots: [
                  {
                    entityType: "plan" as const,
                    entityId: result.id,
                    before: openclaw.planSnapshot(before),
                    after: openclaw.planSnapshot(result)
                  }
                ]
              };
            }
          })
        )
    );
  }
}
