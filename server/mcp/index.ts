/*
 * MCP entry point. Tools are grouped by domain:
 *   ledger-tools  read-only lookups and confirm-mode proposals
 *   direct-tools  direct-mode ledger, category and system writes
 *   funds-tools   accounts, transfers, calibrations, refunds
 *   budget-tools  monthly budgets
 *   matter-tools  borrowers, loans, subscriptions, plans
 * All of them call the same services as the REST routes; no business rule lives here.
 */
export { createLedgerMcpServer } from "./server";
export { attachMcpRoutes } from "./transport";
export { amountToMinor, isBodyJsonParseError, logSafeRequestError, toolAnnotations } from "./shared";
