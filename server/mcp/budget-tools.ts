import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { BudgetService } from "../budgets";
import type { OpenClawControlService } from "../openclaw-control";
import type { LedgerRepository } from "../repository";
import { amountToMinor, directRequestId as requestId, textResult } from "./shared";

interface BudgetToolContext {
  repository: LedgerRepository;
  openclaw: OpenClawControlService;
  budgets: BudgetService;
}

/** Monthly budget lookups and direct-mode budget writes. */
export function registerBudgetTools(server: McpServer, { repository, openclaw, budgets }: BudgetToolContext): void {
  server.registerTool(
    "get_budget_summary",
    {
      description:
        "读取指定月份的月总预算、分类预算、已使用、剩余和当前月预测。forecastMinor 把固定支出分类（isFixed）按已发生计入，只把其余支出按已过天数外推；fixedSpentMinor 是本月固定支出。不会修改预算。",
      inputSchema: { month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }
    },
    async ({ month }) => {
      const result = budgets.get(month);
      repository.audit("openclaw", "mcp.get_budget_summary", "budget", month, {
        categoryCount: result.categories.length
      });
      return textResult(result);
    }
  );

  server.registerTool(
    "direct_set_budget",
    {
      description:
        "direct 模式下设置一个月的总预算和分类预算。金额单位为元；已有预算必须传入最新版 updatedAt，新预算传 null。可在 30 天内撤销。",
      inputSchema: {
        requestId,
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        totalAmount: z.number().positive().max(1_000_000_000).nullable(),
        categories: z
          .array(
            z
              .object({
                categoryId: z.string().uuid(),
                amount: z.number().positive().max(1_000_000_000)
              })
              .strict()
          )
          .max(200),
        expectedUpdatedAt: z.string().datetime().nullable()
      }
    },
    async ({ requestId: idempotency, month, totalAmount, categories, expectedUpdatedAt }) => {
      const request = { month, totalAmount, categories, expectedUpdatedAt };
      return textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "budget.set",
          entityType: "budget",
          summary: "OpenClaw 设置月度预算",
          request,
          run: () => {
            const before = budgets.snapshot(month);
            const result = budgets.put(
              month,
              {
                totalMinor: totalAmount === null ? null : amountToMinor(totalAmount),
                categories: categories.map((item) => ({
                  categoryId: item.categoryId,
                  amountMinor: amountToMinor(item.amount)
                })),
                expectedUpdatedAt
              },
              { actor: "openclaw", withinTransaction: true }
            );
            const after = budgets.snapshot(month);
            return {
              result,
              entityId: month,
              snapshots: [{ entityType: "budget" as const, entityId: month, before, after }]
            };
          }
        })
      );
    }
  );

  server.registerTool(
    "direct_delete_budget",
    {
      description: "direct 模式下删除指定月份的全部预算设置。必须传入最新版 updatedAt，可在 30 天内撤销。",
      inputSchema: {
        requestId,
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        expectedUpdatedAt: z.string().datetime()
      }
    },
    async ({ requestId: idempotency, month, expectedUpdatedAt }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "budget.delete",
          entityType: "budget",
          summary: "OpenClaw 删除月度预算",
          request: { month, expectedUpdatedAt },
          run: () => {
            const before = budgets.snapshot(month);
            const result = budgets.delete(month, expectedUpdatedAt, {
              actor: "openclaw",
              withinTransaction: true
            });
            return {
              result,
              entityId: month,
              snapshots: [{ entityType: "budget" as const, entityId: month, before, after: null }]
            };
          }
        })
      )
  );
}
