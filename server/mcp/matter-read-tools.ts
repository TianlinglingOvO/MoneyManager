import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { matterToolKit, type MatterToolContext } from "./matter-shared";
import { textResult } from "./shared";

/** Read-only matter lookups, available in both confirm and direct mode. */
export function registerMatterReadTools(server: McpServer, context: MatterToolContext): void {
  const { repository, matters } = context;
  const { matterPage } = matterToolKit(context.funds);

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
}
