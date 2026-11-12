import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppConfig } from "../config";
import type { FundsService } from "../funds";
import { ledgerDate } from "../ledger-date";
import type { MattersRepository } from "../matters";
import type { OpenClawControlService } from "../openclaw-control";
import type { LedgerRepository } from "../repository";
import { amountToMinor, directRequestId as requestId, textResult } from "./shared";

interface FundsToolContext {
  config: AppConfig;
  repository: LedgerRepository;
  openclaw: OpenClawControlService;
  funds: FundsService;
  matters?: MattersRepository;
}

/** Accounts, transfers, calibrations and refunds. Writes require direct mode. */
export function registerFundsTools(
  server: McpServer,
  { repository, config, openclaw, funds, matters }: FundsToolContext
): void {
  const accountReference = z.string().trim().min(1).max(80);
  const resolveAccount = (value: string): string =>
    z.string().uuid().safeParse(value).success ? value : funds.resolveAccountId(value);

  server.registerTool(
    "list_accounts",
    {
      description: "列出 SMB 各币种资金账户、余额和版本。账户名称或别名存在歧义时，后续写入必须使用账户 ID。",
      inputSchema: { includeArchived: z.boolean().optional().default(false) }
    },
    async ({ includeArchived }) => {
      const result = funds.listAccounts(includeArchived);
      repository.audit("openclaw", "mcp.list_accounts", "account", null, { count: result.length });
      return textResult(result);
    }
  );

  server.registerTool(
    "get_funds_summary",
    {
      description: "读取资金追踪状态、人民币总资金、默认账户和账户余额，不会修改资金。",
      inputSchema: {}
    },
    async () => {
      const result = funds.summary();
      repository.audit("openclaw", "mcp.get_funds_summary", "funds", "primary", { accountCount: result.accountCount });
      return textResult(result);
    }
  );

  server.registerTool(
    "direct_create_account",
    {
      description: "direct 模式下新建 CNY、USD 或 USDT 资金账户。名称与别名必须明确且不能与有效账户冲突。",
      inputSchema: {
        requestId,
        name: z.string().trim().min(1).max(40),
        icon: z.string().trim().min(1).max(8),
        currency: z.enum(["CNY", "USD", "USDT"]).optional().default("CNY"),
        openingBalance: z.number().min(-1_000_000_000).max(1_000_000_000).default(0),
        aliases: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([])
      }
    },
    async ({ requestId: idempotency, name, icon, currency, openingBalance, aliases }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "account.create",
          entityType: "account",
          summary: "OpenClaw 新建资金账户",
          request: { name, icon, currency, openingBalance, aliases },
          run: () => {
            const account = funds.createAccount({
              name,
              icon,
              currency,
              openingBalanceMinor: amountToMinor(openingBalance),
              aliases
            });
            return {
              result: account,
              entityId: account.id,
              snapshots: [
                {
                  entityType: "account" as const,
                  entityId: account.id,
                  before: null,
                  after: openclaw.accountSnapshot(account)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_update_account",
    {
      description: "direct 模式下修改资金账户名称、图标或别名。必须传入最近查询到的 updatedAt。",
      inputSchema: {
        requestId,
        account: accountReference,
        expectedUpdatedAt: z.string().datetime(),
        name: z.string().trim().min(1).max(40).optional(),
        icon: z.string().trim().min(1).max(8).optional(),
        currency: z.enum(["CNY", "USD", "USDT"]).optional(),
        aliases: z.array(z.string().trim().min(1).max(40)).max(20).optional()
      }
    },
    async ({ requestId: idempotency, account: reference, expectedUpdatedAt, ...changes }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "account.update",
          entityType: "account",
          summary: "OpenClaw 修改资金账户",
          request: { account: reference, expectedUpdatedAt, ...changes },
          run: () => {
            const accountId = resolveAccount(reference);
            const before = funds.getAccount(accountId);
            const after = funds.updateAccount(accountId, { ...changes, expectedUpdatedAt });
            return {
              result: after,
              entityId: accountId,
              snapshots: [
                {
                  entityType: "account" as const,
                  entityId: accountId,
                  before: openclaw.accountSnapshot(before),
                  after: openclaw.accountSnapshot(after)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_archive_account",
    {
      description: "direct 模式下停用余额为零、非默认且没有未处理关联的账户。必须传入最新版 updatedAt。",
      inputSchema: { requestId, account: accountReference, expectedUpdatedAt: z.string().datetime() }
    },
    async ({ requestId: idempotency, account: reference, expectedUpdatedAt }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "account.archive",
          entityType: "account",
          summary: "OpenClaw 停用资金账户",
          request: { account: reference, expectedUpdatedAt },
          run: () => {
            const accountId = resolveAccount(reference);
            const before = funds.getAccount(accountId);
            const after = funds.archiveAccount(accountId, { expectedUpdatedAt });
            return {
              result: after,
              entityId: accountId,
              snapshots: [
                {
                  entityType: "account" as const,
                  entityId: accountId,
                  before: openclaw.accountSnapshot(before),
                  after: openclaw.accountSnapshot(after)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_restore_account",
    {
      description: "direct 模式下恢复停用账户。停用账户必须使用 ID 精确指定，并传入最新版 updatedAt。",
      inputSchema: { requestId, accountId: z.string().uuid(), expectedUpdatedAt: z.string().datetime() }
    },
    async ({ requestId: idempotency, accountId, expectedUpdatedAt }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "account.restore",
          entityType: "account",
          summary: "OpenClaw 恢复资金账户",
          request: { accountId, expectedUpdatedAt },
          run: () => {
            const before = funds.getAccount(accountId);
            const after = funds.restoreAccount(accountId, { expectedUpdatedAt });
            return {
              result: after,
              entityId: accountId,
              snapshots: [
                {
                  entityType: "account" as const,
                  entityId: accountId,
                  before: openclaw.accountSnapshot(before),
                  after: openclaw.accountSnapshot(after)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_transfer_funds",
    {
      description:
        "direct 模式下在两个人民币账户间转账。实际扣款不得小于到账金额，差额记作手续费支出；没有默认手续费分类时必须先询问用户。",
      inputSchema: {
        requestId,
        fromAccount: accountReference,
        toAccount: accountReference,
        debitedAmount: z.number().positive().max(1_000_000_000),
        creditedAmount: z.number().positive().max(1_000_000_000),
        feeCategoryId: z.string().uuid().optional().nullable(),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().trim().max(240).optional().nullable()
      }
    },
    async ({
      requestId: idempotency,
      fromAccount,
      toAccount,
      debitedAmount,
      creditedAmount,
      feeCategoryId,
      localDate,
      note
    }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "transfer.create",
          entityType: "transfer",
          summary: "OpenClaw 账户转账",
          request: { fromAccount, toAccount, debitedAmount, creditedAmount, feeCategoryId, localDate, note },
          run: () => {
            const transfer = funds.createTransfer({
              fromAccountId: resolveAccount(fromAccount),
              toAccountId: resolveAccount(toAccount),
              debitedMinor: amountToMinor(debitedAmount),
              creditedMinor: amountToMinor(creditedAmount),
              feeCategoryId,
              localDate: localDate ?? ledgerDate(config.timezone),
              note,
              requestId: idempotency
            });
            return {
              result: { transfer, accounts: funds.listAccounts() },
              entityId: transfer.id,
              snapshots: [
                {
                  entityType: "transfer" as const,
                  entityId: transfer.id,
                  before: null,
                  after: openclaw.transferSnapshot(transfer)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_adjust_account_balance",
    {
      description: "direct 模式下按用户明确提供的现实余额校准账户。校准只产生资金调整，不计入收入、支出或预算。",
      inputSchema: {
        requestId,
        account: accountReference,
        targetBalance: z.number().min(-1_000_000_000).max(1_000_000_000),
        localDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().trim().max(240).optional().nullable()
      }
    },
    async ({ requestId: idempotency, account: reference, targetBalance, localDate, note }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "account.adjust",
          entityType: "account_adjustment",
          summary: "OpenClaw 校准账户余额",
          request: { account: reference, targetBalance, localDate, note },
          run: () => {
            const adjustment = funds.adjustAccount({
              accountId: resolveAccount(reference),
              targetBalanceMinor: amountToMinor(targetBalance),
              localDate: localDate ?? ledgerDate(config.timezone),
              note,
              requestId: idempotency
            });
            return {
              result: { adjustment, account: funds.getAccount(adjustment.accountId) },
              entityId: adjustment.id,
              snapshots: [
                {
                  entityType: "account_adjustment" as const,
                  entityId: adjustment.id,
                  before: null,
                  after: openclaw.adjustmentSnapshot(adjustment)
                }
              ]
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_refund_transaction",
    {
      description: "direct 模式下对一笔账执行全额退款。旧账没有原账户时必须明确提供实际收退款账户；不能重复退款。",
      inputSchema: {
        requestId,
        transactionId: z.string().uuid(),
        expectedUpdatedAt: z.string().datetime(),
        account: accountReference.optional()
      }
    },
    async ({ requestId: idempotency, transactionId, expectedUpdatedAt, account: reference }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "transaction.refund",
          entityType: "transaction",
          summary: "OpenClaw 全额退款账目",
          request: { transactionId, expectedUpdatedAt, account: reference },
          run: () => {
            const before = repository.getTransaction(transactionId, false);
            const beforePayment = matters?.getPaymentByTransactionId(transactionId) ?? null;
            const beforeSubscription = beforePayment
              ? (matters?.getSubscription(beforePayment.subscriptionId) ?? null)
              : null;
            const after = funds.refundTransaction(transactionId, {
              expectedUpdatedAt,
              requestId: idempotency,
              accountId: reference ? resolveAccount(reference) : null
            });
            const afterPayment = matters?.getPaymentByTransactionId(transactionId) ?? null;
            const afterSubscription = afterPayment
              ? (matters?.getSubscription(afterPayment.subscriptionId) ?? null)
              : null;
            const snapshots: Array<{
              entityType: "transaction" | "subscription_payment" | "subscription";
              entityId: string;
              before: Record<string, unknown> | null;
              after: Record<string, unknown> | null;
            }> = [
              {
                entityType: "transaction",
                entityId: transactionId,
                before: openclaw.transactionSnapshot(before),
                after: openclaw.transactionSnapshot(after)
              }
            ];
            if (beforePayment && afterPayment)
              snapshots.push({
                entityType: "subscription_payment",
                entityId: beforePayment.id,
                before: openclaw.paymentSnapshot(beforePayment),
                after: openclaw.paymentSnapshot(afterPayment)
              });
            if (beforeSubscription && afterSubscription)
              snapshots.push({
                entityType: "subscription",
                entityId: beforeSubscription.id,
                before: openclaw.subscriptionSnapshot(beforeSubscription),
                after: openclaw.subscriptionSnapshot(afterSubscription)
              });
            return {
              result: { transaction: after, funds: funds.summary() },
              entityId: transactionId,
              snapshots
            };
          }
        })
      )
  );

  server.registerTool(
    "direct_undo_transaction_refund",
    {
      description: "direct 模式下撤销一笔全额退款。必须传入退款后账目的最新版 updatedAt。",
      inputSchema: { requestId, transactionId: z.string().uuid(), expectedUpdatedAt: z.string().datetime() }
    },
    async ({ requestId: idempotency, transactionId, expectedUpdatedAt }) =>
      textResult(
        openclaw.execute({
          requestId: idempotency,
          action: "transaction.refund.undo",
          entityType: "transaction",
          summary: "OpenClaw 撤销账目退款",
          request: { transactionId, expectedUpdatedAt },
          run: () => {
            const before = repository.getTransaction(transactionId, false);
            const beforePayment = matters?.getPaymentByTransactionId(transactionId) ?? null;
            const beforeSubscription = beforePayment
              ? (matters?.getSubscription(beforePayment.subscriptionId) ?? null)
              : null;
            const after = funds.undoTransactionRefund(transactionId, {
              expectedUpdatedAt,
              requestId: idempotency,
              accountId: null
            });
            const afterPayment = matters?.getPaymentByTransactionId(transactionId) ?? null;
            const afterSubscription = afterPayment
              ? (matters?.getSubscription(afterPayment.subscriptionId) ?? null)
              : null;
            const snapshots: Array<{
              entityType: "transaction" | "subscription_payment" | "subscription";
              entityId: string;
              before: Record<string, unknown> | null;
              after: Record<string, unknown> | null;
            }> = [
              {
                entityType: "transaction",
                entityId: transactionId,
                before: openclaw.transactionSnapshot(before),
                after: openclaw.transactionSnapshot(after)
              }
            ];
            if (beforePayment && afterPayment)
              snapshots.push({
                entityType: "subscription_payment",
                entityId: beforePayment.id,
                before: openclaw.paymentSnapshot(beforePayment),
                after: openclaw.paymentSnapshot(afterPayment)
              });
            if (beforeSubscription && afterSubscription)
              snapshots.push({
                entityType: "subscription",
                entityId: beforeSubscription.id,
                before: openclaw.subscriptionSnapshot(beforeSubscription),
                after: openclaw.subscriptionSnapshot(afterSubscription)
              });
            return {
              result: { transaction: after, funds: funds.summary() },
              entityId: transactionId,
              snapshots
            };
          }
        })
      )
  );
}
