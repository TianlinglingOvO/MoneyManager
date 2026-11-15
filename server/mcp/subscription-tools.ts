import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { matterCurrencySchema } from "../../shared/schemas";
import { appendLinkedTransaction, matterToolKit, type MatterSnapshot, type MatterToolContext } from "./matter-shared";
import { amountToMinor, directRequestId as requestId, textResult } from "./shared";

/** Direct-mode writes for subscriptions and their payments. */
export function registerSubscriptionTools(server: McpServer, context: MatterToolContext): void {
  const { repository, openclaw, matters } = context;
  const { expectedUpdatedAt, amount } = matterToolKit(context.funds);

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
        currency: matterCurrencySchema,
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
        currency: matterCurrencySchema.optional(),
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
    currency: matterCurrencySchema,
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
        currency: matterCurrencySchema.optional(),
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
}
