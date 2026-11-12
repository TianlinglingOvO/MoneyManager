import type { Express } from "express";
import {
  budgetDeleteSchema,
  budgetMonthSchema,
  healthAcknowledgeSchema,
  healthReportQuerySchema,
  monthlyBudgetInputSchema
} from "../../shared/schemas";
import type { AppContext } from "../services";
import { idempotencyKey, routeId } from "./http";

/** Monthly budgets and the read-only ledger health report. */
export function attachBudgetRoutes(app: Express, { services }: AppContext): void {
  const { budgets, health } = services;

  app.get("/api/v1/budgets/:month", (request, response) => {
    response.json({ data: budgets.get(budgetMonthSchema.parse(request.params.month)) });
  });

  app.put("/api/v1/budgets/:month", (request, response) => {
    const month = budgetMonthSchema.parse(request.params.month);
    response.json({
      data: budgets.put(month, monthlyBudgetInputSchema.parse(request.body), {
        actor: "user",
        idempotencyKey: idempotencyKey(request)
      })
    });
  });

  app.delete("/api/v1/budgets/:month", (request, response) => {
    const month = budgetMonthSchema.parse(request.params.month);
    const input = budgetDeleteSchema.parse(request.body);
    response.json({
      data: budgets.delete(month, input.expectedUpdatedAt, { actor: "user", idempotencyKey: idempotencyKey(request) })
    });
  });

  app.get("/api/v1/reports/health", (request, response) => {
    const input = healthReportQuerySchema.parse(request.query);
    response.json({ data: health.report(input.month) });
  });

  app.post("/api/v1/reports/health/:fingerprint/acknowledge", (request, response) => {
    const input = healthAcknowledgeSchema.parse(request.body);
    response.json({ data: health.acknowledge(input.month, routeId(request, "fingerprint")) });
  });
}
