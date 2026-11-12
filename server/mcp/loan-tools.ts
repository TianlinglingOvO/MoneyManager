import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { appendLinkedTransaction, matterToolKit, type MatterSnapshot, type MatterToolContext } from "./matter-shared";
import { amountToMinor, directRequestId as requestId, textResult } from "./shared";

/** Direct-mode writes for borrowers, loans and repayments. */
export function registerLoanTools(server: McpServer, context: MatterToolContext): void {
  const { repository, openclaw, matters } = context;
  const { expectedUpdatedAt, amount, accountReference, resolveAccount } = matterToolKit(context.funds);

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
}
