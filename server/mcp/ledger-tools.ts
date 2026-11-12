import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { requestIdSchema } from "../../shared/schemas";
import type { AppConfig } from "../config";
import { ledgerDate } from "../ledger-date";
import { hashOpenClawRequest } from "../openclaw-control";
import type { LedgerRepository } from "../repository";
import {
  amountToMinor,
  normalizeAccountAmount,
  resolveTransactionAccount,
  textResult,
  type McpServices
} from "./shared";

/**
 * Read-only ledger lookups plus the confirm-mode `propose_*` tools, which only
 * queue a proposal for the owner to approve in the browser.
 */
export function registerLedgerTools(
  server: McpServer,
  repository: LedgerRepository,
  config: AppConfig,
  services?: McpServices
): void {
  server.registerTool(
    "list_categories",
    {
      description: "列出可用于记账的收入或支出分类。isFixed=true 表示房租、保险这类每月固定的支出分类。",
      inputSchema: {
        kind: z.enum(["expense", "income"]).optional().describe("expense=支出，income=收入"),
        includeArchived: z.boolean().optional().default(false)
      }
    },
    async ({ kind, includeArchived }) => {
      const result = repository.listCategories(kind, includeArchived);
      repository.audit("openclaw", "mcp.list_categories", "category", null, { count: result.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "get_category_deletion_impact",
    {
      description:
        "永久删除分类前查看会被删除的正常账目、回收站账目及受影响关联，并取得最新版影响版本。只查询，不删除。",
      inputSchema: { categoryId: z.string().uuid() }
    },
    async ({ categoryId }) => {
      const result = repository.categoryDeletionImpact(categoryId);
      repository.audit("openclaw", "mcp.category_deletion_impact", "category", categoryId, {
        transactionCount: result.activeTransactionCount + result.trashedTransactionCount,
        linkedMatterCount: result.linkedMatterCount,
        pendingProposalCount: result.pendingProposalCount
      });
      return textResult(result);
    }
  );

  server.registerTool(
    "list_transactions",
    {
      description:
        "按日期、分类或关键词查询账目。search 同时匹配备注和分类名称；输入纯金额（如 35 或 35.5）时也精确匹配这个金额。默认查询正常账目，也可查看 30 天回收站；默认最多返回最近 50 条。",
      inputSchema: {
        kind: z.enum(["expense", "income"]).optional(),
        categoryId: z.string().uuid().optional(),
        start: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        end: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        search: z.string().max(80).optional(),
        deleted: z.enum(["active", "trash", "all"]).optional().default("active"),
        page: z.number().int().positive().optional().default(1),
        pageSize: z.number().int().min(1).max(100).optional().default(50)
      }
    },
    async (input) => {
      const result = repository.listTransactions(input);
      repository.audit("openclaw", "mcp.list_transactions", "transaction", null, { count: result.items.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "get_finance_summary",
    {
      description:
        "获取某日、周、月或年的确定性收支汇总、趋势、分类排行和上一周期同进度对比。进行中的月份对比上月同一段日期（例如 9 月 1 日对 8 月 1 日），不是上月整月；分类排行的涨跌相对该同进度金额。",
      inputSchema: {
        grain: z.enum(["day", "week", "month", "year"]),
        anchor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        kind: z.enum(["expense", "income"]).default("expense")
      }
    },
    async ({ grain, anchor, kind }) => {
      const result = repository.getFinanceReport(grain, anchor, kind, ledgerDate(config.timezone));
      repository.audit("openclaw", "mcp.get_finance_summary", "report", null, { grain, kind });
      return textResult(result);
    }
  );

  if (services?.health) {
    server.registerTool(
      "get_ledger_health",
      {
        description: "读取指定月份的确定性账本体检结果。只返回结构化问题和统计，不包含账目备注，不修改账本。",
        inputSchema: {
          month: z
            .string()
            .regex(/^\\d{4}-(0[1-9]|1[0-2])$/)
            .optional()
        }
      },
      async ({ month }) => {
        const result = services.health!.report(month ?? services.health!.currentMonth());
        repository.audit("openclaw", "mcp.get_ledger_health", "health_report", result.month, {
          issueCount: result.issueCount
        });
        return textResult({
          month: result.month,
          score: result.score,
          issueCount: result.issueCount,
          acknowledgedCount: result.acknowledgedCount,
          dataHash: result.dataHash,
          generatedAt: result.generatedAt,
          issues: result.issues.map((issue) => ({
            fingerprint: issue.fingerprint,
            type: issue.type,
            severity: issue.severity,
            title: issue.title,
            detail: issue.detail,
            relatedTransactionIds: issue.relatedTransactionIds,
            href: issue.href,
            acknowledged: issue.acknowledged
          }))
        });
      }
    );
  }

  server.registerTool(
    "propose_add_transaction",
    {
      description:
        "仅当用户明确要求‘先让我确认’时提出一笔新账。amount 始终是人民币账本金额；选择 USD/USDT 账户时必须另传 accountAmount。只有外币金额时必须先询问人民币等值，不得查询或猜测汇率。",
      inputSchema: {
        requestId: requestIdSchema,
        kind: z.enum(["expense", "income"]),
        amount: z.number().positive().max(1_000_000_000).describe("人民币元，最多两位小数"),
        account: z.string().trim().min(1).max(80).optional().describe("资金账户 ID、名称或别名"),
        accountAmount: z
          .number()
          .positive()
          .max(1_000_000_000)
          .optional()
          .describe("所选外币账户的实际扣款或到账金额，最多两位小数"),
        categoryId: z.string().uuid(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).optional(),
        reason: z.string().max(240).optional()
      }
    },
    async ({ requestId, ...input }) => {
      const localDate = input.localDate ?? ledgerDate(config.timezone);
      const accountId = resolveTransactionAccount(services?.funds, input.account);
      const accountAmountMinor = normalizeAccountAmount(
        services?.funds,
        accountId,
        input.accountAmount,
        input.account !== undefined
      );
      const proposal = repository.createProposal(
        {
          action: "create",
          payload: {
            kind: input.kind,
            amountMinor: amountToMinor(input.amount),
            categoryId: input.categoryId,
            localDate,
            note: input.note ?? null,
            accountId,
            accountAmountMinor
          },
          reason: input.reason ?? null
        },
        "openclaw",
        {
          requestId,
          requestHash: hashOpenClawRequest("proposal.create", input)
        }
      );
      return textResult({ message: "已提交待确认，尚未写入正式账本。", proposal });
    }
  );

  server.registerTool(
    "propose_update_transaction",
    {
      description:
        "仅当用户明确要求‘先让我确认’时提出修改请求。amount 始终是人民币账本金额；显式选择 USD/USDT 账户时必须另传 accountAmount，不得猜测汇率。",
      inputSchema: {
        requestId: requestIdSchema,
        transactionId: z.string().uuid(),
        kind: z.enum(["expense", "income"]).optional(),
        amount: z.number().positive().max(1_000_000_000).optional(),
        account: z.string().trim().min(1).max(80).optional(),
        accountAmount: z.number().positive().max(1_000_000_000).optional(),
        categoryId: z.string().uuid().optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).nullable().optional(),
        reason: z.string().max(240).optional()
      }
    },
    async ({ requestId, transactionId, amount, account, accountAmount, reason, ...changes }) => {
      const request = { transactionId, amount, account, accountAmount, reason, ...changes };
      const payload: Record<string, unknown> = { ...changes };
      if (amount !== undefined) payload.amountMinor = amountToMinor(amount);
      if (account !== undefined) payload.accountId = resolveTransactionAccount(services?.funds, account);
      if (account !== undefined || accountAmount !== undefined) {
        const current = repository.getTransaction(transactionId, false);
        const accountId = account === undefined ? current.accountId : (payload.accountId as string | null | undefined);
        payload.accountAmountMinor = normalizeAccountAmount(
          services?.funds,
          accountId,
          accountAmount,
          account !== undefined
        );
      }
      const proposal = repository.createProposal(
        {
          action: "update",
          targetTransactionId: transactionId,
          payload,
          reason: reason ?? null
        },
        "openclaw",
        {
          requestId,
          requestHash: hashOpenClawRequest("proposal.update", request)
        }
      );
      return textResult({ message: "修改请求已提交待确认，原账目尚未改变。", proposal });
    }
  );

  server.registerTool(
    "propose_delete_transaction",
    {
      description:
        "仅当用户明确要求‘先让我确认’时提出删除请求；direct 模式请优先使用 direct_delete_transaction。批准后账目会进入可恢复的回收站。",
      inputSchema: {
        requestId: requestIdSchema,
        transactionId: z.string().uuid(),
        reason: z.string().max(240).optional()
      }
    },
    async ({ requestId, transactionId, reason }) => {
      const proposal = repository.createProposal(
        {
          action: "delete",
          targetTransactionId: transactionId,
          payload: {},
          reason: reason ?? null
        },
        "openclaw",
        {
          requestId,
          requestHash: hashOpenClawRequest("proposal.delete", { transactionId, reason })
        }
      );
      return textResult({ message: "删除请求已提交待确认，账目尚未删除。", proposal });
    }
  );

  server.registerTool(
    "revise_pending_proposal",
    {
      description:
        "修订 OpenClaw 自己创建且仍在等待确认的新增或修改提案。只更新待确认内容，不会写入正式账本，也不能批准提案。",
      inputSchema: {
        proposalId: z.string().uuid(),
        expectedRevision: z.number().int().positive().describe("先通过 list_pending_proposals 读取到的当前版本号"),
        kind: z.enum(["expense", "income"]).optional(),
        amount: z.number().positive().max(1_000_000_000).optional().describe("人民币元，最多两位小数"),
        account: z.string().trim().min(1).max(80).optional(),
        accountAmount: z.number().positive().max(1_000_000_000).optional(),
        categoryId: z.string().uuid().optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).nullable().optional()
      }
    },
    async ({ proposalId, expectedRevision, amount, account, accountAmount, ...fields }) => {
      const changes: Record<string, unknown> = {};
      if (fields.kind !== undefined) changes.kind = fields.kind;
      if (amount !== undefined) changes.amountMinor = amountToMinor(amount);
      if (account !== undefined) changes.accountId = resolveTransactionAccount(services?.funds, account);
      if (account !== undefined || accountAmount !== undefined) {
        const currentProposal = repository.getProposal(proposalId);
        let accountId =
          account === undefined
            ? (currentProposal.payload.accountId as string | null | undefined)
            : (changes.accountId as string | null | undefined);
        if (account === undefined && accountId === undefined && currentProposal.targetTransactionId) {
          accountId = repository.getTransaction(currentProposal.targetTransactionId, false).accountId;
        }
        changes.accountAmountMinor = normalizeAccountAmount(
          services?.funds,
          accountId,
          accountAmount,
          account !== undefined
        );
      }
      if (fields.categoryId !== undefined) changes.categoryId = fields.categoryId;
      if (fields.localDate !== undefined) changes.localDate = fields.localDate;
      if (fields.note !== undefined) changes.note = fields.note;
      const proposal = repository.reviseProposal(proposalId, { expectedRevision, ...changes }, "openclaw");
      return textResult({ message: "待确认内容已修订，尚未写入正式账本，仍需用户在网页中批准。", proposal });
    }
  );

  server.registerTool(
    "list_pending_proposals",
    {
      description: "查看 OpenClaw 已提交但仍等待用户确认的操作。",
      inputSchema: {}
    },
    async () => {
      const result = repository.listProposals("pending");
      repository.audit("openclaw", "mcp.list_pending_proposals", "proposal", null, { count: result.length });
      return textResult(result);
    }
  );
}
