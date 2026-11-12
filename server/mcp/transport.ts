import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createMcpAuth } from "../auth";
import type { AppContext } from "../services";
import { createLedgerMcpServer } from "./server";
import { logSafeRequestError, sendMcpJsonRpcError } from "./shared";

/**
 * Mounts the Streamable HTTP MCP endpoint at /mcp, with one transport per
 * `mcp-session-id`. Client mistakes are answered as JSON-RPC errors.
 */
export function attachMcpRoutes(app: Express, { config, services }: AppContext): void {
  const transports = new Map<string, StreamableHTTPServerTransport>();
  // Counts only rejected requests, so a wrong or guessed token is throttled per client IP
  // while a working client is never slowed down.
  const failureLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.nodeEnv === "test" ? 10_000 : 60,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, response) => sendMcpJsonRpcError(response, 429, -32000, "请求失败次数过多，请稍后再试")
  });
  const auth = [failureLimiter, createMcpAuth(config)];

  app.post("/mcp", auth, async (request: Request, response: Response) => {
    try {
      const sessionId = request.header("mcp-session-id");
      let transport = sessionId ? transports.get(sessionId) : undefined;
      if (!transport && !sessionId && isInitializeRequest(request.body)) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableJsonResponse: true,
          onsessioninitialized: (newSessionId) => {
            transports.set(newSessionId, transport!);
          }
        });
        const server = createLedgerMcpServer(services.repository, config, services);
        server.server.onclose = () => {
          if (transport?.sessionId) transports.delete(transport.sessionId);
        };
        await server.connect(transport);
      }
      if (!transport) {
        sendMcpJsonRpcError(response, 400, -32000, "无效或缺少 MCP 会话");
        return;
      }
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      logSafeRequestError(request, error);
      sendMcpJsonRpcError(response, 500, -32603, "MCP 内部错误");
    }
  });

  app.get("/mcp", auth, async (request: Request, response: Response) => {
    try {
      const sessionId = request.header("mcp-session-id");
      const transport = sessionId ? transports.get(sessionId) : undefined;
      if (!transport) {
        sendMcpJsonRpcError(response, 400, -32000, "无效或缺少 MCP 会话");
        return;
      }
      await transport.handleRequest(request, response);
    } catch (error) {
      logSafeRequestError(request, error);
      sendMcpJsonRpcError(response, 500, -32603, "MCP 内部错误");
    }
  });

  app.delete("/mcp", auth, async (request: Request, response: Response) => {
    try {
      const sessionId = request.header("mcp-session-id");
      const transport = sessionId ? transports.get(sessionId) : undefined;
      if (!transport) {
        sendMcpJsonRpcError(response, 400, -32000, "无效或缺少 MCP 会话");
        return;
      }
      await transport.handleRequest(request, response);
      transports.delete(sessionId!);
    } catch (error) {
      logSafeRequestError(request, error);
      sendMcpJsonRpcError(response, 500, -32603, "MCP 内部错误");
    }
  });
}
