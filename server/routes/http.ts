import type { Request, Response } from "express";
import { AppError } from "../errors";

/*
 * Route handlers throw instead of calling next(error): Express 5 forwards both
 * synchronous throws and rejected promises to the error middleware in app.ts.
 */

/** Query-string flags arrive as strings; only an explicit "true" or "1" turns one on. */
export function queryFlag(value: unknown): boolean {
  return value === "true" || value === "1";
}

export function routeId(request: Request, name = "id"): string {
  return String(request.params[name]);
}

export function idempotencyKey(request: Request): string | null {
  const key = request.header("Idempotency-Key")?.trim();
  if (!key) return null;
  if (key.length > 128) throw new AppError("幂等键过长");
  return key;
}

export function sendCsv(response: Response, filename: string, csv: string): void {
  response.setHeader("Content-Type", "text/csv; charset=utf-8");
  response.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  response.send(csv);
}
