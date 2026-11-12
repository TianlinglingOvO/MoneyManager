import type { Express } from "express";
import {
  accountAdjustmentQuerySchema,
  accountAdjustmentUndoSchema,
  accountCreateSchema,
  accountMovementQuerySchema,
  accountPatchSchema,
  accountVersionSchema,
  adjustmentInputSchema,
  fundsActivationSchema,
  fundsAssignTransactionsSchema,
  fundsMutationSchema,
  transferInputSchema,
  transferPatchSchema
} from "../../shared/schemas";
import { movementsCsv, transfersCsv } from "../exports";
import { ledgerDate } from "../ledger-date";
import type { AppContext } from "../services";
import { idempotencyKey, queryFlag, routeId, sendCsv } from "./http";

/** Funds activation, accounts, movements, transfers and balance calibrations. */
export function attachFundsRoutes(app: Express, { config, services }: AppContext): void {
  const { funds } = services;

  app.post("/api/v1/funds/activate", (request, response) => {
    const result = funds.activate(fundsActivationSchema.parse(request.body), idempotencyKey(request));
    response.status(201).json({ data: result });
  });

  app.get("/api/v1/funds/summary", (_request, response) => {
    response.json({ data: funds.summary() });
  });

  app.post("/api/v1/funds/transactions/assign-account", (request, response) => {
    response.json({ data: funds.assignTransactionsAccount(fundsAssignTransactionsSchema.parse(request.body)) });
  });

  app.get("/api/v1/accounts", (request, response) => {
    response.json({ data: funds.listAccounts(queryFlag(request.query.includeArchived)) });
  });

  app.post("/api/v1/accounts", (request, response) => {
    response.status(201).json({ data: funds.createAccount(accountCreateSchema.parse(request.body)) });
  });

  app.patch("/api/v1/accounts/:id", (request, response) => {
    response.json({ data: funds.updateAccount(routeId(request), accountPatchSchema.parse(request.body)) });
  });

  app.post("/api/v1/accounts/:id/archive", (request, response) => {
    response.json({ data: funds.archiveAccount(routeId(request), accountVersionSchema.parse(request.body)) });
  });

  app.post("/api/v1/accounts/:id/restore", (request, response) => {
    response.json({ data: funds.restoreAccount(routeId(request), accountVersionSchema.parse(request.body)) });
  });

  app.delete("/api/v1/accounts/:id", (request, response) => {
    funds.deleteUnusedAccount(routeId(request), accountVersionSchema.parse(request.body));
    response.status(204).end();
  });

  app.get("/api/v1/funds/movements", (request, response) => {
    response.json({ data: funds.listMovements(accountMovementQuerySchema.parse(request.query)) });
  });

  app.get("/api/v1/funds/movements.csv", (_request, response) => {
    sendCsv(response, `money-manager-funds-${ledgerDate(config.timezone)}.csv`, movementsCsv(funds.exportData().funds));
  });

  app.get("/api/v1/transfers.csv", (_request, response) => {
    sendCsv(
      response,
      `money-manager-transfers-${ledgerDate(config.timezone)}.csv`,
      transfersCsv(funds.exportData().funds)
    );
  });

  app.get("/api/v1/transfers", (request, response) => {
    response.json({ data: funds.listTransfers(queryFlag(request.query.includeDeleted)) });
  });

  app.post("/api/v1/transfers", (request, response) => {
    response.status(201).json({ data: funds.createTransfer(transferInputSchema.parse(request.body)) });
  });

  app.patch("/api/v1/transfers/:id", (request, response) => {
    response.json({ data: funds.updateTransfer(routeId(request), transferPatchSchema.parse(request.body)) });
  });

  app.delete("/api/v1/transfers/:id", (request, response) => {
    response.json({ data: funds.deleteTransfer(routeId(request), fundsMutationSchema.parse(request.body)) });
  });

  app.post("/api/v1/transfers/:id/restore", (request, response) => {
    response.json({ data: funds.restoreTransfer(routeId(request), fundsMutationSchema.parse(request.body)) });
  });

  app.get("/api/v1/funds/adjustments", (request, response) => {
    response.json({ data: funds.listAdjustments(accountAdjustmentQuerySchema.parse(request.query)) });
  });

  app.post("/api/v1/funds/adjustments", (request, response) => {
    response.status(201).json({ data: funds.adjustAccount(adjustmentInputSchema.parse(request.body)) });
  });

  app.post("/api/v1/funds/adjustments/:id/undo", (request, response) => {
    response.json({
      data: funds.undoLatestAdjustment(routeId(request), accountAdjustmentUndoSchema.parse(request.body))
    });
  });
}
