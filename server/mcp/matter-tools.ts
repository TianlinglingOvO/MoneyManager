import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerLoanTools } from "./loan-tools";
import { registerMatterReadTools } from "./matter-read-tools";
import type { MatterToolContext } from "./matter-shared";
import { registerPlanTools } from "./plan-tools";
import { registerSubscriptionTools } from "./subscription-tools";

/**
 * Borrowers, loans, repayments, subscriptions, payments and plans. Lookups come first, then the
 * direct-mode writes per domain; the order is the order clients see in tools/list.
 */
export function registerMatterTools(server: McpServer, context: MatterToolContext): void {
  registerMatterReadTools(server, context);
  registerLoanTools(server, context);
  registerSubscriptionTools(server, context);
  registerPlanTools(server, context);
}
