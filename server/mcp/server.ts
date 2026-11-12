import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { APP_VERSION } from "../../shared/app-metadata";
import type { AppConfig } from "../config";
import type { LedgerRepository } from "../repository";
import { registerDirectTools } from "./direct-tools";
import { registerLedgerTools } from "./ledger-tools";
import { registerMatterTools } from "./matter-tools";
import { annotateTools, type McpServices } from "./shared";

/**
 * Builds one MCP server per session. Tool descriptions are the contract the
 * client's model reads, so keep them accurate when a tool's behaviour changes.
 */
export function createLedgerMcpServer(
  repository: LedgerRepository,
  config: AppConfig,
  services?: McpServices
): McpServer {
  const server = new McpServer({ name: "sutady-money-manager", version: APP_VERSION });
  annotateTools(server);
  registerLedgerTools(server, repository, config, services);
  if (services) {
    registerDirectTools(server, repository, config, services);
    if (services.matters) {
      registerMatterTools(server, {
        repository,
        openclaw: services.openclaw,
        matters: services.matters,
        funds: services.funds
      });
    }
  }
  return server;
}
