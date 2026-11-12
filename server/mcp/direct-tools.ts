import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  categoryDispositionSchema,
  categoryInputSchema,
  categoryPatchSchema,
  transactionPatchSchema
} from "../../shared/schemas";
import type { AppConfig } from "../config";
import { isValidTimezone, ledgerDate } from "../ledger-date";
import type { LedgerRepository } from "../repository";
import { registerBudgetTools } from "./budget-tools";
import { registerFundsTools } from "./funds-tools";
import {
  amountToMinor,
  directRequestId as requestId,
  resolveTransactionAccount,
  textResult,
  type McpServices
} from "./shared";

/**
 * Direct-mode tools: OpenClaw writes immediately, and every write goes through
 * `openclaw.execute` so it is idempotent by requestId and reversible for 30 days.
 */
export function registerDirectTools(
  server: McpServer,
  repository: LedgerRepository,
  config: AppConfig,
  services: McpServices
): void {
  const { backup, openclaw, matters, budgets, funds } = services;

  server.registerTool(
    "get_openclaw_control_status",
    {
      description: "查看 SMB 当前是需要网页确认还是允许 OpenClaw 直接操作。只返回能力和状态，永不返回密钥。",
      inputSchema: {}
    },
    async () =>
      textResult({
        ...openclaw.settings(),
        backupRemoteConfigured: Boolean(config.backupAgeRecipient && config.rcloneRemote)
      })
  );

  if (funds) registerFundsTools(server, { repository, config, openclaw, funds, matters });

  server.registerTool(
    "direct_add_transaction",
    {
      description:
        "在 direct 模式下立即新增账目。amount 始终是人民币账本金额；选择 USD/USDT 账户时必须另传 accountAmount。只有外币金额时必须询问人民币等值，不得查询或猜测汇率。",
      inputSchema: {
        requestId,
        kind: z.enum(["expense", "income"]),
        amount: z.number().positive().max(1_000_000_000),
        accountAmount: z.number().positive().max(1_000_000_000).optional().describe("所选外币账户实际扣款或到账金额"),
        categoryId: z.string().uuid(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).optional(),
        account: z.string().trim().min(1).max(80).optional()
      }
    },
    async (input) => {
      const request = { ...input, localDate: input.localDate ?? ledgerDate(config.timezone) };
      const output = openclaw.execute({
        requestId: input.requestId,
        action: "transaction.create",
        entityType: "transaction",
        summary: "OpenClaw 新增账目",
        request,
        run: () => {
          const transaction = repository.createTransaction(
            {
              kind: input.kind,
              amountMinor: amountToMinor(input.amount),
              categoryId: input.categoryId,
              localDate: request.localDate,
              note: input.note ?? null,
              accountId: resolveTransactionAccount(funds, input.account),
              accountAmountMinor: input.accountAmount === undefined ? undefined : amountToMinor(input.accountAmount)
            },
            { source: "openclaw", actor: "openclaw", idempotencyKey: `openclaw:${input.requestId}` }
          );
          return {
            result: transaction,
            entityId: transaction.id,
            snapshots: [
              {
                entityType: "transaction" as const,
                entityId: transaction.id,
                before: null,
                after: openclaw.transactionSnapshot(transaction)
              }
            ]
          };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_add_transactions_batch",
    {
      description:
        "direct 模式下一次原子新增 1–20 笔账目。每笔 amount 都是明确的人民币账本金额；USD/USDT 账户还必须明确 accountAmount。缺少人民币等值时必须询问用户，不得查询或猜测汇率。",
      inputSchema: {
        requestId,
        transactions: z
          .array(
            z
              .object({
                kind: z.enum(["expense", "income"]),
                amount: z.number().positive().max(1_000_000_000),
                accountAmount: z.number().positive().max(1_000_000_000).optional(),
                categoryId: z.string().uuid(),
                localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
                note: z.string().max(240).nullable().optional(),
                account: z.string().trim().min(1).max(80).optional()
              })
              .strict()
          )
          .min(1)
          .max(20)
      }
    },
    async ({ requestId: idempotency, transactions }) => {
      const output = openclaw.execute({
        requestId: idempotency,
        action: "transaction.batch.create",
        entityType: "transaction",
        summary: "OpenClaw 批量新增账目",
        request: { transactions },
        run: () => {
          const created = transactions.map((item, index) =>
            repository.createTransaction(
              {
                kind: item.kind,
                amountMinor: amountToMinor(item.amount),
                categoryId: item.categoryId,
                localDate: item.localDate,
                note: item.note ?? null,
                accountId: resolveTransactionAccount(funds, item.account),
                accountAmountMinor: item.accountAmount === undefined ? undefined : amountToMinor(item.accountAmount)
              },
              {
                source: "openclaw",
                actor: "openclaw",
                idempotencyKey: "openclaw:" + idempotency + ":" + index
              }
            )
          );
          return {
            result: { transactions: created, count: created.length },
            entityId: created[0]?.id ?? null,
            snapshots: created.map((transaction) => ({
              entityType: "transaction" as const,
              entityId: transaction.id,
              before: null,
              after: openclaw.transactionSnapshot(transaction)
            }))
          };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_update_transaction",
    {
      description: "立即修改账目。必须先查询并传入目标账目的 updatedAt；版本不一致时拒绝覆盖。",
      inputSchema: {
        requestId,
        transactionId: z.string().uuid(),
        expectedUpdatedAt: z.string().min(1),
        kind: z.enum(["expense", "income"]).optional(),
        amount: z.number().positive().max(1_000_000_000).optional(),
        accountAmount: z.number().positive().max(1_000_000_000).optional(),
        categoryId: z.string().uuid().optional(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().max(240).nullable().optional(),
        account: z.string().trim().min(1).max(80).optional()
      }
    },
    async ({ requestId: idempotency, transactionId, expectedUpdatedAt, amount, accountAmount, ...fields }) => {
      const changes: Record<string, unknown> = { ...fields };
      if (fields.account !== undefined) {
        changes.accountId = resolveTransactionAccount(funds, fields.account);
        delete changes.account;
      }
      if (amount !== undefined) changes.amountMinor = amountToMinor(amount);
      if (accountAmount !== undefined) changes.accountAmountMinor = amountToMinor(accountAmount);
      const output = openclaw.execute({
        requestId: idempotency,
        action: "transaction.update",
        entityType: "transaction",
        summary: "OpenClaw 修改账目",
        request: { transactionId, expectedUpdatedAt, ...changes },
        run: () => {
          const before = repository.getTransaction(transactionId, false);
          if (before.updatedAt !== expectedUpdatedAt) throw new Error("账目已经变化，请重新查询后再修改");
          const transaction = repository.updateTransaction(
            transactionId,
            transactionPatchSchema.parse(changes),
            "openclaw"
          );
          return {
            result: transaction,
            entityId: transaction.id,
            snapshots: [
              {
                entityType: "transaction" as const,
                entityId: transaction.id,
                before: openclaw.transactionSnapshot(before),
                after: openclaw.transactionSnapshot(transaction)
              }
            ]
          };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_delete_transaction",
    {
      description: "立即软删除账目并移入 30 天回收站。必须传入最近查询到的 updatedAt。",
      inputSchema: { requestId, transactionId: z.string().uuid(), expectedUpdatedAt: z.string().min(1) }
    },
    async ({ requestId: idempotency, transactionId, expectedUpdatedAt }) => {
      const output = openclaw.execute({
        requestId: idempotency,
        action: "transaction.delete",
        entityType: "transaction",
        summary: "OpenClaw 删除账目",
        request: { transactionId, expectedUpdatedAt },
        run: () => {
          const before = repository.getTransaction(transactionId, false);
          if (before.updatedAt !== expectedUpdatedAt) throw new Error("账目已经变化，请重新查询后再删除");
          const transaction = repository.softDeleteTransaction(transactionId, "openclaw");
          return {
            result: transaction,
            entityId: transaction.id,
            snapshots: [
              {
                entityType: "transaction" as const,
                entityId: transaction.id,
                before: openclaw.transactionSnapshot(before),
                after: openclaw.transactionSnapshot(transaction)
              }
            ]
          };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_permanently_delete_transaction",
    {
      description:
        "不可撤销地永久删除回收站中的一笔账目。仅在用户明确要求永久删除时使用；普通删除必须继续使用 direct_delete_transaction。",
      inputSchema: {
        requestId,
        transactionId: z.string().uuid(),
        expectedUpdatedAt: z.string().min(1),
        confirmation: z.literal("PERMANENT_DELETE")
      }
    },
    async ({ requestId: idempotency, transactionId, expectedUpdatedAt, confirmation }) => {
      const output = openclaw.execute({
        requestId: idempotency,
        action: "transaction.purge",
        entityType: "transaction",
        summary: "OpenClaw 永久删除账目",
        undoable: false,
        request: { transactionId, expectedUpdatedAt, confirmation },
        run: () => {
          const result = repository.permanentlyDeleteTransaction(
            transactionId,
            expectedUpdatedAt,
            confirmation,
            "openclaw",
            true
          );
          return { result, entityId: transactionId };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_restore_transaction",
    {
      description: "立即从回收站恢复账目。必须传入已删除账目的 updatedAt。",
      inputSchema: { requestId, transactionId: z.string().uuid(), expectedUpdatedAt: z.string().min(1) }
    },
    async ({ requestId: idempotency, transactionId, expectedUpdatedAt }) => {
      const output = openclaw.execute({
        requestId: idempotency,
        action: "transaction.restore",
        entityType: "transaction",
        summary: "OpenClaw 恢复账目",
        request: { transactionId, expectedUpdatedAt },
        run: () => {
          const before = repository.getTransaction(transactionId, true);
          if (!before.deletedAt || before.updatedAt !== expectedUpdatedAt)
            throw new Error("回收站账目已经变化，请重新查询");
          const transaction = repository.restoreTransaction(transactionId, "openclaw");
          return {
            result: transaction,
            entityId: transaction.id,
            snapshots: [
              {
                entityType: "transaction" as const,
                entityId: transaction.id,
                before: openclaw.transactionSnapshot(before),
                after: openclaw.transactionSnapshot(transaction)
              }
            ]
          };
        }
      });
      return textResult(output);
    }
  );

  if (budgets) registerBudgetTools(server, { repository, openclaw, budgets });

  server.registerTool(
    "direct_create_category",
    {
      description:
        "立即新增收支分类。isFixed 只用于支出分类，表示房租、保险这类每月固定的支出：预算预测按已发生计入、不按天外推，体检只在金额明显高于往常时提醒。",
      inputSchema: {
        requestId,
        kind: z.enum(["expense", "income"]),
        name: z.string().min(1).max(16),
        icon: z.string().min(1).max(8),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        isFixed: z.boolean().optional()
      }
    },
    async (input) =>
      textResult(
        openclaw.execute({
          requestId: input.requestId,
          action: "category.create",
          entityType: "category",
          summary: "OpenClaw 新增分类",
          request: input,
          run: () => {
            const category = repository.createCategory(categoryInputSchema.parse(input), "openclaw");
            return {
              result: category,
              entityId: category.id,
              snapshots: [
                {
                  entityType: "category" as const,
                  entityId: category.id,
                  before: null,
                  after: openclaw.categorySnapshot(category)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_category",
    {
      description:
        "立即修改分类名称、图标、颜色、排序、停用状态或固定支出标记（isFixed，只用于支出分类）。必须传入最近查询到的 updatedAt。",
      inputSchema: {
        requestId,
        categoryId: z.string().uuid(),
        expectedUpdatedAt: z.string().min(1),
        name: z.string().min(1).max(16).optional(),
        icon: z.string().min(1).max(8).optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
        sortOrder: z.number().int().min(0).max(999).optional(),
        isArchived: z.boolean().optional(),
        isFixed: z.boolean().optional()
      }
    },
    async ({ requestId: idempotency, categoryId, expectedUpdatedAt, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "category.update",
          entityType: "category",
          summary: "OpenClaw 修改分类",
          request: { categoryId, expectedUpdatedAt, ...changes },
          run: () => {
            const before = repository.getCategory(categoryId);
            if (before.updatedAt !== expectedUpdatedAt) throw new Error("分类已经变化，请重新查询后再修改");
            const category = repository.updateCategory(categoryId, categoryPatchSchema.parse(changes), "openclaw");
            return {
              result: category,
              entityId: category.id,
              snapshots: [
                {
                  entityType: "category" as const,
                  entityId: category.id,
                  before: openclaw.categorySnapshot(before),
                  after: openclaw.categorySnapshot(category)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_manage_category",
    {
      description: "立即停用、恢复、迁移或安全删除分类。迁移会整体记录并可撤销。",
      inputSchema: {
        requestId,
        categoryId: z.string().uuid(),
        expectedUpdatedAt: z.string().min(1),
        action: z.enum(["archive", "restore", "delete", "migrate"]),
        targetCategoryId: z.string().uuid().optional()
      }
    },
    async ({ requestId: idempotency, categoryId, expectedUpdatedAt, action, targetCategoryId }) => {
      const disposition = categoryDispositionSchema.parse(
        action === "migrate" ? { action, targetCategoryId } : { action }
      );
      const output = openclaw.execute({
        requestId: idempotency,
        action: `category.${action}`,
        entityType: "category",
        summary: `OpenClaw ${action} 分类`,
        request: { categoryId, expectedUpdatedAt, action, targetCategoryId },
        run: () => {
          const beforeCategory = repository.getCategory(categoryId);
          if (beforeCategory.updatedAt !== expectedUpdatedAt) throw new Error("分类已经变化，请重新查询");
          const { transactions, proposals } = repository.categoryDependencies(categoryId);
          const budgetSnapshots = budgets?.snapshotsForCategory(categoryId) ?? [];
          const result = repository.manageCategory(categoryId, disposition, "openclaw", true);
          const snapshots = [
            ...transactions.map((before) => ({
              entityType: "transaction" as const,
              entityId: before.id,
              before: openclaw.transactionSnapshot(before),
              after: openclaw.transactionSnapshot(repository.getTransaction(before.id, true))
            })),
            ...proposals.map((before) => ({
              entityType: "proposal" as const,
              entityId: before.id,
              before: openclaw.proposalSnapshot(before),
              after: openclaw.proposalSnapshot(repository.getProposal(before.id))
            })),
            ...budgetSnapshots.map((before) => ({
              entityType: "budget" as const,
              entityId: before.month,
              before,
              after: budgets?.snapshot(before.month) ?? null
            })),
            {
              entityType: "category" as const,
              entityId: categoryId,
              before: openclaw.categorySnapshot(beforeCategory),
              after:
                action === "archive" || action === "restore"
                  ? openclaw.categorySnapshot(repository.getCategory(categoryId))
                  : null
            }
          ];
          return { result, entityId: categoryId, snapshots };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_permanently_delete_category",
    {
      description:
        "不可撤销地永久删除分类及其全部正常/回收站账目。必须先调用 get_category_deletion_impact，并由用户明确说出要永久删除的分类。",
      inputSchema: {
        requestId,
        categoryId: z.string().uuid(),
        expectedRevision: z.string().regex(/^[0-9a-f]{64}$/),
        confirmName: z.string().trim().min(1).max(16),
        confirmation: z.literal("PERMANENT_DELETE")
      }
    },
    async ({ requestId: idempotency, categoryId, expectedRevision, confirmName, confirmation }) => {
      const output = openclaw.execute({
        requestId: idempotency,
        action: "category.purge",
        entityType: "category",
        summary: "OpenClaw 永久删除分类及账目",
        undoable: false,
        request: { categoryId, expectedRevision, confirmName, confirmation },
        run: () => {
          const result = repository.permanentlyDeleteCategory(
            categoryId,
            expectedRevision,
            confirmName,
            "openclaw",
            true
          );
          return { result, entityId: categoryId };
        }
      });
      return textResult(output);
    }
  );

  server.registerTool(
    "direct_create_backup",
    {
      description: "立即创建一致性备份。MCP 两次备份至少间隔 10 分钟，不返回凭据。",
      inputSchema: { requestId }
    },
    async ({ requestId: idempotency }) =>
      textResult(
        await openclaw.executeExternal({
          requestId: idempotency,
          action: "backup.create",
          entityType: "database",
          summary: "OpenClaw 创建备份",
          request: {},
          cooldownMs: 10 * 60 * 1000,
          run: async () => {
            const result = await backup.createBackup();
            return {
              createdAt: result.createdAt,
              remoteUploaded: result.remoteUploaded,
              remoteMessage: result.remoteMessage
            };
          }
        })
      )
  );

  server.registerTool(
    "get_app_status",
    {
      description: "查看服务、数据库、备份和每日提醒状态，不返回真实密钥、提醒地址或本机路径。",
      inputSchema: {}
    },
    async () =>
      textResult({
        service: "ok",
        database: "ok",
        backup: { lastSuccessAt: backup.status().lastSuccessAt, remoteConfigured: backup.status().remoteConfigured },
        timezone: config.timezone,
        openclaw: openclaw.settings(),
        dailyReminder: services.reminder?.status() ?? null
      })
  );

  server.registerTool(
    "get_app_settings",
    {
      description: "读取可公开给 OpenClaw 的应用设置。只返回人民币、时区和接管模式，不返回任何密钥或令牌。",
      inputSchema: {}
    },
    async () =>
      textResult({
        currency: "CNY",
        timezone: config.timezone,
        openclaw: openclaw.settings(),
        credentialsExposed: false
      })
  );

  server.registerTool(
    "direct_update_timezone",
    {
      description: "立即修改账本时区。必须先通过 get_app_status 读取当前时区。",
      inputSchema: { requestId, timezone: z.string().min(1).max(64), expectedTimezone: z.string().min(1).max(64) }
    },
    async ({ requestId: idempotency, timezone, expectedTimezone }) => {
      if (!isValidTimezone(timezone)) throw new Error("无效的 IANA 时区");
      return textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "settings.timezone",
          entityType: "setting",
          summary: "OpenClaw 修改时区",
          request: { timezone, expectedTimezone },
          run: () => {
            const before = openclaw.settingSnapshot("timezone");
            if (before?.value !== expectedTimezone) throw new Error("时区已经变化，请重新查询");
            const after = openclaw.updateSetting("timezone", timezone);
            return {
              result: { timezone },
              entityId: "timezone",
              snapshots: [{ entityType: "setting" as const, entityId: "timezone", before, after }]
            };
          }
        })
      );
    }
  );

  server.registerTool(
    "list_openclaw_operations",
    {
      description: "列出最近的 OpenClaw 直接操作及 30 天撤销状态。",
      inputSchema: { limit: z.number().int().min(1).max(100).optional().default(30) }
    },
    async ({ limit }) => textResult(openclaw.listOperations(limit))
  );

  server.registerTool(
    "undo_openclaw_operation",
    {
      description: "撤销 OpenClaw 自己最近 30 天内的可撤销操作；不会覆盖后来发生的新修改。",
      inputSchema: { operationId: z.string().uuid() }
    },
    async ({ operationId }) => textResult(openclaw.undo(operationId, "openclaw"))
  );
}
