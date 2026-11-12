import type { Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { BackupService } from "../backup";
import type { BudgetService } from "../budgets";
import type { FundsService } from "../funds";
import type { HealthService } from "../health";
import type { MattersRepository } from "../matters";
import type { OpenClawControlService } from "../openclaw-control";
import type { OpenClawReminderService } from "../openclaw-reminder";

/** Services the MCP tools may call. Optional ones simply leave their tool group unregistered. */
export interface McpServices {
  backup: BackupService;
  openclaw: OpenClawControlService;
  matters?: MattersRepository;
  budgets?: BudgetService;
  health?: HealthService;
  funds?: FundsService;
  reminder?: OpenClawReminderService;
}

/** Idempotency key every direct-mode write must carry. */
export const directRequestId = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }]
  };
}

/**
 * MCP safety hints derived from the tool naming contract, so clients such as
 * OpenClaw can auto-allow read-only lookups and flag destructive writes.
 */
export function toolAnnotations(name: string): ToolAnnotations {
  if (/^(get|list)_/.test(name)) return { readOnlyHint: true, openWorldHint: false };
  if (name.startsWith("propose_") || name === "revise_pending_proposal")
    return { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  if (/delete|permanently/.test(name) || name === "direct_manage_category" || name === "undo_openclaw_operation") {
    return { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
  }
  return { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
}

/** Wraps `registerTool` so every tool registered afterwards carries its annotations. */
export function annotateTools(server: McpServer): void {
  const register = server.registerTool.bind(server) as (
    name: string,
    config: { annotations?: ToolAnnotations },
    callback: unknown
  ) => unknown;
  server.registerTool = ((name: string, config: { annotations?: ToolAnnotations }, callback: unknown) =>
    register(
      name,
      { ...config, annotations: { ...toolAnnotations(name), ...config.annotations } },
      callback
    )) as unknown as McpServer["registerTool"];
}

export function isBodyJsonParseError(error: unknown): boolean {
  if (!(error instanceof SyntaxError)) return false;
  const parseError = error as SyntaxError & { type?: string; status?: number };
  return parseError.type === "entity.parse.failed" || parseError.status === 400;
}

/** Logs only method, path and error name: never bodies, notes or amounts. */
export function logSafeRequestError(request: { method: string; path: string }, error: unknown): void {
  const name = error instanceof Error ? error.name : "UnknownError";
  console.error(`${request.method} ${request.path} ${name}`);
}

export function sendMcpJsonRpcError(response: Response, status: number, code: number, message: string): void {
  if (response.headersSent) return;
  response.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

/** Tools take amounts in yuan; the ledger stores integer minor units. */
export function amountToMinor(amount: number): number {
  const minor = Math.round(amount * 100);
  if (Math.abs(amount * 100 - minor) > 0.000001) throw new Error("金额最多保留两位小数");
  return minor;
}

/** Accepts an account ID, name or alias; ambiguous references fail inside `resolveAccountId`. */
export function resolveTransactionAccount(
  funds: FundsService | undefined,
  value?: string | null
): string | null | undefined {
  if (value === undefined || value === null || value.trim() === "") return value ?? undefined;
  if (!funds) throw new Error("资金服务尚未启用");
  return z.string().uuid().safeParse(value).success ? value : funds.resolveAccountId(value);
}

export function normalizeAccountAmount(
  funds: FundsService | undefined,
  accountId: string | null | undefined,
  accountAmount: number | undefined,
  accountWasExplicit: boolean
): number | null | undefined {
  if (!accountId) {
    if (accountAmount !== undefined) throw new Error("填写 accountAmount 时必须同时明确资金账户");
    return undefined;
  }
  if (!funds) throw new Error("资金服务尚未启用");
  const account = funds.getAccount(accountId, false);
  if (account.currency === "CNY") return accountWasExplicit ? null : undefined;
  if (accountAmount === undefined) {
    if (accountWasExplicit)
      throw new Error(
        `外币账户 ${account.name} 必须提供 accountAmount；若只有外币金额，必须向用户询问人民币等值，不得查询或猜测汇率`
      );
    return undefined;
  }
  return amountToMinor(accountAmount);
}
