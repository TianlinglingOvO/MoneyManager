import type { Express } from "express";
import { z } from "zod";
import {
  categoryDispositionSchema,
  categoryInputSchema,
  categoryOrderSchema,
  categoryPatchSchema,
  dailyTotalsQuerySchema,
  permanentDeleteTransactionSchema,
  proposalResolutionInputSchema,
  proposalRevisionInputSchema,
  reportQuerySchema,
  transactionDeleteSchema,
  transactionInputSchema,
  transactionPatchSchema,
  transactionQuerySchema,
  transactionRefundSchema,
  transactionUpdateRequestSchema
} from "../../shared/schemas";
import { AppError } from "../errors";
import { transactionsCsv } from "../exports";
import { ledgerDate } from "../ledger-date";
import type { AppContext } from "../services";
import { idempotencyKey, queryFlag, routeId, sendCsv } from "./http";

/** Categories, transactions, finance reports and OpenClaw proposals awaiting confirmation. */
export function attachLedgerRoutes(app: Express, { config, services }: AppContext): void {
  const { repository, funds } = services;

  app.get("/api/v1/categories", (request, response) => {
    const kind = request.query.kind ? z.enum(["expense", "income"]).parse(request.query.kind) : undefined;
    const includeArchived = queryFlag(request.query.includeArchived);
    response.json({ data: repository.listCategories(kind, includeArchived) });
  });

  app.post("/api/v1/categories", (request, response) => {
    response.status(201).json({ data: repository.createCategory(categoryInputSchema.parse(request.body)) });
  });

  app.put("/api/v1/categories/order", (request, response) => {
    response.json({ data: repository.reorderCategories(categoryOrderSchema.parse(request.body)) });
  });

  app.patch("/api/v1/categories/:id", (request, response) => {
    response.json({ data: repository.updateCategory(routeId(request), categoryPatchSchema.parse(request.body)) });
  });

  app.post("/api/v1/categories/:id/disposition", (request, response) => {
    response.json({ data: repository.manageCategory(routeId(request), categoryDispositionSchema.parse(request.body)) });
  });

  app.get("/api/v1/categories/:id/deletion-impact", (request, response) => {
    response.json({ data: repository.categoryDeletionImpact(routeId(request)) });
  });

  app.get("/api/v1/transactions.csv", (request, response) => {
    const query = transactionQuerySchema
      .omit({ page: true, pageSize: true, sort: true, deleted: true })
      .parse(request.query);
    if (query.start && query.end && query.start > query.end) throw new AppError("开始日期不能晚于结束日期");
    const transactions = repository.listAllTransactions({ ...query, deleted: "active", sort: "date" });
    const label = query.start && query.end ? `${query.start}_${query.end}` : ledgerDate(config.timezone);
    sendCsv(response, `money-manager-view-${label}.csv`, transactionsCsv(transactions));
  });

  app.get("/api/v1/transactions", (request, response) => {
    response.json({ data: repository.listTransactions(transactionQuerySchema.parse(request.query)) });
  });

  app.post("/api/v1/transactions", (request, response) => {
    const transaction = repository.createTransaction(transactionInputSchema.parse(request.body), {
      idempotencyKey: idempotencyKey(request),
      source: "user",
      actor: "user"
    });
    response.status(201).json({ data: transaction });
  });

  app.get("/api/v1/transactions/:id", (request, response) => {
    response.json({ data: repository.getTransaction(routeId(request)) });
  });

  app.patch("/api/v1/transactions/:id", (request, response) => {
    const { expectedUpdatedAt, ...patch } = transactionUpdateRequestSchema.parse(request.body);
    response.json({
      data: repository.updateTransaction(
        routeId(request),
        transactionPatchSchema.parse(patch),
        "user",
        expectedUpdatedAt
      )
    });
  });

  app.delete("/api/v1/transactions/:id", (request, response) => {
    const input = transactionDeleteSchema.parse(request.body);
    response.json({ data: repository.softDeleteTransaction(routeId(request), "user", input.expectedUpdatedAt) });
  });

  app.post("/api/v1/transactions/:id/restore", (request, response) => {
    response.json({ data: repository.restoreTransaction(routeId(request)) });
  });

  app.delete("/api/v1/transactions/:id/permanent", (request, response) => {
    const input = permanentDeleteTransactionSchema.parse(request.body);
    response.json({
      data: repository.permanentlyDeleteTransaction(routeId(request), input.expectedUpdatedAt, input.confirmation)
    });
  });

  app.post("/api/v1/transactions/:id/refund", (request, response) => {
    response.json({ data: funds.refundTransaction(routeId(request), transactionRefundSchema.parse(request.body)) });
  });

  app.post("/api/v1/transactions/:id/refund/undo", (request, response) => {
    response.json({ data: funds.undoTransactionRefund(routeId(request), transactionRefundSchema.parse(request.body)) });
  });

  app.get("/api/v1/reports/finance", (request, response) => {
    const query = reportQuerySchema.parse(request.query);
    response.json({
      data: repository.getFinanceReport(query.grain, query.anchor, query.kind, ledgerDate(config.timezone))
    });
  });

  app.get("/api/v1/reports/daily-totals", (request, response) => {
    response.json({ data: repository.getDailyTotals(dailyTotalsQuerySchema.parse(request.query)) });
  });

  app.get("/api/v1/proposals", (request, response) => {
    const status = z.enum(["pending", "approved", "rejected", "expired"]).parse(request.query.status ?? "pending");
    response.json({ data: repository.listProposals(status) });
  });

  app.patch("/api/v1/proposals/:id", (request, response) => {
    const input = proposalRevisionInputSchema.parse(request.body);
    response.json({ data: repository.reviseProposal(routeId(request), input, "user") });
  });

  app.post("/api/v1/proposals/:id/resolve", (request, response) => {
    const input = proposalResolutionInputSchema.parse(request.body);
    response.json({ data: repository.resolveProposal(routeId(request), input.decision, input.expectedRevision) });
  });
}
