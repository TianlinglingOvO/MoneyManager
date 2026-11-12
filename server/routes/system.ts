import type { Express } from "express";
import { z } from "zod";
import { APP_VERSION } from "../../shared/app-metadata";
import { appearancePatchSchema, openClawSettingsPatchSchema } from "../../shared/schemas";
import { transactionsCsv } from "../exports";
import { ledgerDate } from "../ledger-date";
import { applyReloadRequest, inspectReload } from "../reload";
import type { AppContext } from "../services";
import { routeId, sendCsv } from "./http";

/** Settings, appearance, full exports, service status, backups and the OpenClaw operation centre. */
export function attachSystemRoutes(app: Express, { config, database, services }: AppContext): void {
  const { repository, matters, budgets, funds, settings, appearance, backup, openclaw, reminder } = services;

  app.get("/api/v1/export.json", (_request, response) => {
    const data = {
      ...repository.exportData(),
      ...matters.exportData(),
      budgets: budgets.exportData(),
      ...funds.exportData()
    };
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="money-manager-${ledgerDate(config.timezone)}.json"`
    );
    response.send(JSON.stringify(data, null, 2));
  });

  app.get("/api/v1/export.csv", (_request, response) => {
    const transactions = repository.listAllTransactions({ deleted: "all" });
    sendCsv(response, `money-manager-${ledgerDate(config.timezone)}.csv`, transactionsCsv(transactions));
  });

  app.get("/api/v1/settings", (_request, response) => {
    response.json({ data: settings.overview() });
  });

  app.patch("/api/v1/settings/timezone", (request, response) => {
    const timezone = z.string().min(1).max(64).parse(request.body?.timezone);
    response.json({ data: settings.setTimezone(timezone) });
  });

  app.get("/api/v1/appearance", (_request, response) => {
    response.json({ data: appearance.get() });
  });

  app.patch("/api/v1/appearance", (request, response) => {
    response.json({ data: appearance.update(appearancePatchSchema.parse(request.body)) });
  });

  app.get("/api/v1/status", (_request, response) => {
    let databaseStatus: "ok" | "error" = "ok";
    try {
      database.prepare("SELECT 1").get();
    } catch {
      databaseStatus = "error";
    }
    response.json({
      data: {
        service: "ok",
        database: databaseStatus,
        backup: backup.status(),
        version: APP_VERSION,
        reload: inspectReload(),
        openclawReminder: reminder.status()
      }
    });
  });

  app.post("/api/v1/system/reload", (_request, response) => {
    response.json({ data: applyReloadRequest() });
  });

  app.post("/api/v1/backups", async (_request, response) => {
    response.status(201).json({ data: await backup.createBackup() });
  });

  app.get("/api/v1/openclaw/settings", (_request, response) => {
    response.json({ data: openclaw.settings() });
  });

  app.patch("/api/v1/openclaw/settings", (request, response) => {
    const input = openClawSettingsPatchSchema.parse(request.body);
    response.json({ data: openclaw.setMode(input.mode) });
  });

  app.get("/api/v1/openclaw/operations", (request, response) => {
    const limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(50)
      .parse(request.query.limit ?? 50);
    response.json({ data: openclaw.listOperations(limit) });
  });

  app.get("/api/v1/openclaw/operations/:id", (request, response) => {
    response.json({ data: openclaw.getOperationDetail(routeId(request)) });
  });

  app.post("/api/v1/openclaw/operations/:id/undo", (request, response) => {
    response.json({ data: openclaw.undo(routeId(request), "user") });
  });
}
