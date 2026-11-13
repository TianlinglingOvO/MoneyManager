import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { existsSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ZodError } from "zod";
import { APP_VERSION } from "../shared/app-metadata";
import { createUserAuth } from "./auth";
import type { AppConfig } from "./config";
import { AppError } from "./errors";
import { attachMcpRoutes, isBodyJsonParseError, logSafeRequestError } from "./mcp";
import { attachBudgetRoutes } from "./routes/budgets";
import { attachFundsRoutes } from "./routes/funds";
import { attachLedgerRoutes } from "./routes/ledger";
import { attachMatterRoutes } from "./routes/matters";
import { attachSystemRoutes } from "./routes/system";
import { createServices, type AppContext, type AppServices } from "./services";

export type { AppServices } from "./services";

const noStore = "no-store, no-cache, must-revalidate";

/** Rejects cross-site writes to the API. MCP has its own token auth and is not covered here. */
function sameOriginWrites(request: Request, _response: Response, next: NextFunction): void {
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  if (!unsafe || !request.path.startsWith("/api/v1")) {
    next();
    return;
  }
  if (request.header("Sec-Fetch-Site")?.toLowerCase() === "cross-site") {
    next(new AppError("已拒绝跨站写入请求", 403, "CROSS_SITE_WRITE_BLOCKED"));
    return;
  }
  const origin = request.header("Origin");
  if (origin) {
    try {
      if (new URL(origin).host !== request.get("host")) {
        next(new AppError("请求来源与 SMB 不一致", 403, "ORIGIN_MISMATCH"));
        return;
      }
    } catch {
      next(new AppError("请求来源无效", 403, "ORIGIN_MISMATCH"));
      return;
    }
  }
  next();
}

/**
 * Sends the built app shell. The file is resolved against `root` so that only the
 * request-relative part is checked for dotfiles: an absolute path would be rejected
 * whenever the install folder sits under a dot-directory such as `~/.local/share`.
 */
function sendAppShell(response: Response, distPath: string): void {
  response.sendFile("index.html", { root: distPath, headers: { "Cache-Control": noStore } });
}

/**
 * Session-expiry recovery. These pages sit outside the service-worker navigation
 * fallback: they drop only the replaceable app shell (never cookies, localStorage
 * or IndexedDB) and then load the current build from the network.
 */
function attachAuthRefreshRoutes(app: express.Express, config: AppConfig, distPath: string): void {
  const indexPath = path.join(distPath, "index.html");
  app.get("/auth/refresh-boot.js", (_request, response) => {
    response.type("application/javascript").set("Cache-Control", noStore).send(`(async () => {
  try {
    if ("serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
    if ("caches" in window) {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
    }
  } finally {
    window.location.replace("/auth/complete?update=" + Date.now());
  }
})();`);
  });

  app.get("/auth/refresh", (_request, response) => {
    if (config.nodeEnv === "test" || !existsSync(indexPath)) {
      response.redirect(302, "/");
      return;
    }
    response
      .type("html")
      .set("Cache-Control", noStore)
      .send(
        `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>正在更新 SMB</title></head><body><main><h1>正在更新 SMB</h1><p>个人背景和登录状态会保留，请稍候。</p></main><script src="/auth/refresh-boot.js"></script></body></html>`
      );
  });

  app.get("/auth/complete", (_request, response) => {
    if (config.nodeEnv === "test" || !existsSync(indexPath)) {
      response.redirect(302, "/");
      return;
    }
    sendAppShell(response, distPath);
  });
}

/** Serves the built PWA with an SPA fallback. Hashed assets are immutable; entry files are never cached. */
function attachStaticApp(app: express.Express, distPath: string): void {
  if (!existsSync(path.join(distPath, "index.html"))) return;
  app.use(
    express.static(distPath, {
      index: false,
      maxAge: "1y",
      immutable: true,
      setHeaders: (response, filePath) => {
        const filename = path.basename(filePath);
        if (["index.html", "sw.js", "manifest.webmanifest", "theme-boot.js"].includes(filename)) {
          response.setHeader("Cache-Control", noStore);
        }
      }
    })
  );
  app.get(/.*/, (request, response, next) => {
    const reserved = ["/api/", "/auth/", "/cdn-cgi/"].some((prefix) => request.path.startsWith(prefix));
    if (reserved || request.path === "/mcp" || request.path === "/health") {
      next();
      return;
    }
    sendAppShell(response, distPath);
  });
}

function handleError(error: unknown, request: Request, response: Response, _next: NextFunction): void {
  if (request.path === "/mcp" && isBodyJsonParseError(error)) {
    logSafeRequestError(request, error);
    response.status(400).json({ jsonrpc: "2.0", error: { code: -32700, message: "MCP 请求不是有效 JSON" }, id: null });
    return;
  }
  if (error instanceof ZodError) {
    response.status(400).json({
      error: { code: "VALIDATION_ERROR", message: error.issues[0]?.message ?? "输入内容有误", issues: error.issues }
    });
    return;
  }
  if (error instanceof AppError) {
    response.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }
  const message = error instanceof Error ? error.message : "未知错误";
  if (/UNIQUE constraint failed/i.test(message)) {
    response.status(409).json({ error: { code: "CONFLICT", message: "这条记录与已有内容重复" } });
    return;
  }
  logSafeRequestError(request, error);
  if (request.path === "/mcp") {
    if (!response.headersSent) {
      response.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "MCP 内部错误" }, id: null });
    }
    return;
  }
  response.status(500).json({ error: { code: "INTERNAL_ERROR", message: "服务暂时无法完成请求" } });
}

/**
 * Composition root: security middleware, then /health and /auth, then /mcp (token
 * auth), then /api/v1 (rate limit + user auth), then the static PWA. Business rules
 * live in the services; routes and MCP tools only validate input and call them.
 * `distPath` is the built PWA folder; tests pass their own.
 */
export function createApp(
  config: AppConfig,
  database: DatabaseSync,
  distPath = path.resolve(process.cwd(), "dist")
): { app: express.Express; services: AppServices } {
  const app = express();
  const services = createServices(config, database);
  const context: AppContext = { config, database, services };

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          // Personal backgrounds are decoded locally and displayed from an
          // object URL. blob: permits that local image without allowing uploads.
          imgSrc: ["'self'", "data:", "blob:"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"]
        }
      },
      crossOriginEmbedderPolicy: false
    })
  );
  app.use(express.json({ limit: "512kb" }));
  app.use(sameOriginWrites);

  app.get("/health", (_request, response) => {
    try {
      const row = database.prepare("SELECT 1 AS ok").get() as { ok: number };
      response.json({ status: row.ok === 1 ? "ok" : "error", version: APP_VERSION });
    } catch {
      response.status(503).json({ status: "error", version: APP_VERSION });
    }
  });

  attachAuthRefreshRoutes(app, config, distPath);
  attachMcpRoutes(app, context);

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.nodeEnv === "test" ? 10_000 : 600,
    standardHeaders: "draft-8",
    legacyHeaders: false
  });
  app.use("/api/v1", apiLimiter, createUserAuth(config));
  attachMatterRoutes(app, context);
  attachLedgerRoutes(app, context);
  attachFundsRoutes(app, context);
  attachBudgetRoutes(app, context);
  attachSystemRoutes(app, context);

  attachStaticApp(app, distPath);

  app.use((request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: `未找到 ${request.method} ${request.path}` } });
  });
  app.use(handleError);

  return { app, services };
}
