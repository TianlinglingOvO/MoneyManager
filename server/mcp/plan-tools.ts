import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { appendLinkedTransaction, matterToolKit, type MatterSnapshot, type MatterToolContext } from "./matter-shared";
import { amountToMinor, directRequestId as requestId, textResult } from "./shared";

/** Direct-mode writes for one-shot plans. */
export function registerPlanTools(server: McpServer, context: MatterToolContext): void {
  const { repository, openclaw, matters } = context;
  const { expectedUpdatedAt, amount, accountReference, resolveAccount } = matterToolKit(context.funds);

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
