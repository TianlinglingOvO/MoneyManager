import type { Express, Request } from "express";
import type {
  BorrowerInput,
  LoanCreateInput,
  MattersRepository,
  PaymentInput,
  PlanInput,
  RepaymentInput,
  SubscriptionInput
} from "../matters";
import type { AppContext } from "../services";
import { routeId, sendCsv } from "./http";

type Body = Record<string, unknown>;

function bodyWithoutRequestId(request: Request): Body {
  const body = request.body && typeof request.body === "object" ? (request.body as Body) : {};
  const { requestId: _requestId, ...rest } = body;
  return rest;
}

/*
 * The normalize* helpers accept the field names used by earlier clients and map
 * them onto the current schema before the service validates the body.
 */

function normalizeLoanBody(request: Request): Body {
  const body = bodyWithoutRequestId(request);
  if (body.principalMinor === undefined && body.amountMinor !== undefined) body.principalMinor = body.amountMinor;
  if (body.localDate === undefined && body.lentDate !== undefined) body.localDate = body.lentDate;
  delete body.amountMinor;
  delete body.lentDate;
  return body;
}

function normalizeSubscriptionBody(request: Request): Body {
  const body = bodyWithoutRequestId(request);
  if (body.recurringAmountMinor === undefined && body.priceMinor !== undefined)
    body.recurringAmountMinor = body.priceMinor;
  if (body.customDays === undefined && body.cycleDays !== undefined) body.customDays = body.cycleDays;
  if (body.nextBillingDate === undefined && body.nextRenewalDate !== undefined)
    body.nextBillingDate = body.nextRenewalDate;
  if (body.website === undefined && body.url !== undefined) body.website = body.url;
  if (body.initialPayment === undefined && body.initialPriceMinor !== undefined && body.initialPriceMinor !== null) {
    body.initialPayment = {
      amountMinor: body.initialPriceMinor,
      currency: body.currency,
      localDate: body.startDate,
      paymentType: "initial"
    };
  }
  delete body.priceMinor;
  delete body.initialPriceMinor;
  delete body.cycleDays;
  delete body.nextRenewalDate;
  delete body.url;
  return body;
}

function normalizePlanBody(request: Request): Body {
  const body = bodyWithoutRequestId(request);
  if (body.dueDate === "") body.dueDate = null;
  if (body.amountMinor === "") body.amountMinor = null;
  return body;
}

function normalizePaymentBody(request: Request): Body {
  const body = bodyWithoutRequestId(request);
  if (body.localDate === undefined && body.paidDate !== undefined) body.localDate = body.paidDate;
  if (body.ledgerLink === undefined && body.actualCnyAmountMinor !== undefined) {
    // The UI may supply the real CNY debit without a category. Keep it as a
    // payment field; a ledger link can be selected separately when available.
    delete body.actualCnyAmountMinor;
  }
  delete body.paidDate;
  delete body.nextRenewalDate;
  return body;
}

/** Matter writes take their idempotency key from the header or, for older clients, `requestId` in the body. */
function writeOptions(request: Request): { idempotencyKey: string | null; actor: "user" } {
  const header = request.header("Idempotency-Key")?.trim();
  if (header) return { idempotencyKey: header, actor: "user" };
  const body = request.body && typeof request.body === "object" ? (request.body as Body) : {};
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() || null : null;
  return { idempotencyKey: requestId, actor: "user" };
}

function expectedUpdatedAt(matters: MattersRepository, request: Request): string | undefined {
  return matters.parseDeleteInput(bodyWithoutRequestId(request)).expectedUpdatedAt;
}

/** Borrowers, loans and repayments, subscriptions and payments, plans, and their CSV exports. */
export function attachMatterRoutes(app: Express, { services }: AppContext): void {
  const { matters } = services;
  const listQuery = (request: Request) => request.query as Record<string, string>;

  app.get("/api/v1/borrowers", (request, response) => {
    response.json({ data: matters.listBorrowers(listQuery(request)) });
  });
  app.post("/api/v1/borrowers", (request, response) => {
    const input = bodyWithoutRequestId(request) as BorrowerInput;
    response.status(201).json({ data: matters.createBorrower(input, writeOptions(request)) });
  });
  app.patch("/api/v1/borrowers/:id", (request, response) => {
    response.json({
      data: matters.updateBorrower(routeId(request), bodyWithoutRequestId(request), writeOptions(request))
    });
  });
  app.delete("/api/v1/borrowers/:id", (request, response) => {
    response.json({
      data: matters.deleteBorrower(routeId(request), writeOptions(request), expectedUpdatedAt(matters, request))
    });
  });
  app.post("/api/v1/borrowers/:id/restore", (request, response) => {
    response.json({ data: matters.restoreBorrower(routeId(request), writeOptions(request)) });
  });

  app.get("/api/v1/loans/summary", (_request, response) => {
    response.json({ data: matters.loanSummary() });
  });
  app.get("/api/v1/loans", (request, response) => {
    response.json({ data: matters.listLoans(listQuery(request)) });
  });
  app.post("/api/v1/loans", (request, response) => {
    const input = normalizeLoanBody(request) as LoanCreateInput;
    response.status(201).json({ data: matters.createLoanForBorrowerSelection(input, writeOptions(request)) });
  });
  app.get("/api/v1/loans/:id", (request, response) => {
    response.json({ data: matters.getLoan(routeId(request)) });
  });
  app.patch("/api/v1/loans/:id", (request, response) => {
    response.json({ data: matters.updateLoan(routeId(request), normalizeLoanBody(request), writeOptions(request)) });
  });
  app.delete("/api/v1/loans/:id", (request, response) => {
    response.json({
      data: matters.deleteLoan(routeId(request), writeOptions(request), expectedUpdatedAt(matters, request))
    });
  });
  app.post("/api/v1/loans/:id/restore", (request, response) => {
    response.json({ data: matters.restoreLoan(routeId(request), writeOptions(request)) });
  });
  app.get("/api/v1/loans/:id/repayments", (request, response) => {
    response.json({ data: matters.listRepayments(routeId(request), request.query.status === "trash") });
  });
  app.post("/api/v1/loans/:id/repayments", (request, response) => {
    const input = bodyWithoutRequestId(request) as RepaymentInput;
    response.status(201).json({ data: matters.createRepayment(routeId(request), input, writeOptions(request)) });
  });
  app.patch("/api/v1/loans/:id/repayments/:repaymentId", (request, response) => {
    response.json({
      data: matters.updateRepayment(
        routeId(request, "repaymentId"),
        bodyWithoutRequestId(request),
        writeOptions(request)
      )
    });
  });
  app.delete("/api/v1/loans/:id/repayments/:repaymentId", (request, response) => {
    response.json({
      data: matters.deleteRepayment(
        routeId(request, "repaymentId"),
        writeOptions(request),
        expectedUpdatedAt(matters, request)
      )
    });
  });
  app.post("/api/v1/loans/:id/repayments/:repaymentId/restore", (request, response) => {
    response.json({ data: matters.restoreRepayment(routeId(request, "repaymentId"), writeOptions(request)) });
  });

  app.get("/api/v1/subscriptions/summary", (_request, response) => {
    response.json({ data: matters.subscriptionSummary() });
  });
  app.get("/api/v1/subscriptions", (request, response) => {
    response.json({ data: matters.listSubscriptions(listQuery(request)) });
  });
  app.post("/api/v1/subscriptions", (request, response) => {
    const input = normalizeSubscriptionBody(request) as SubscriptionInput;
    response.status(201).json({ data: matters.createSubscription(input, writeOptions(request)) });
  });
  app.get("/api/v1/subscriptions/:id", (request, response) => {
    response.json({ data: matters.getSubscription(routeId(request)) });
  });
  app.patch("/api/v1/subscriptions/:id", (request, response) => {
    response.json({
      data: matters.updateSubscription(routeId(request), normalizeSubscriptionBody(request), writeOptions(request))
    });
  });
  app.delete("/api/v1/subscriptions/:id", (request, response) => {
    response.json({
      data: matters.deleteSubscription(routeId(request), writeOptions(request), expectedUpdatedAt(matters, request))
    });
  });
  app.post("/api/v1/subscriptions/:id/restore", (request, response) => {
    response.json({ data: matters.restoreSubscription(routeId(request), writeOptions(request)) });
  });
  app.get("/api/v1/subscriptions/:id/payments", (request, response) => {
    response.json({ data: matters.listPayments(routeId(request), request.query.status === "trash") });
  });
  app.post("/api/v1/subscriptions/:id/payments", (request, response) => {
    const input = normalizePaymentBody(request) as PaymentInput;
    response.status(201).json({ data: matters.createPayment(routeId(request), input, writeOptions(request)) });
  });
  app.patch("/api/v1/subscriptions/:id/payments/:paymentId", (request, response) => {
    response.json({
      data: matters.updatePayment(routeId(request, "paymentId"), normalizePaymentBody(request), writeOptions(request))
    });
  });
  app.delete("/api/v1/subscriptions/:id/payments/:paymentId", (request, response) => {
    response.json({
      data: matters.deletePayment(
        routeId(request, "paymentId"),
        writeOptions(request),
        expectedUpdatedAt(matters, request)
      )
    });
  });
  app.post("/api/v1/subscriptions/:id/payments/:paymentId/restore", (request, response) => {
    response.json({ data: matters.restorePayment(routeId(request, "paymentId"), writeOptions(request)) });
  });

  app.get("/api/v1/plans/summary", (_request, response) => {
    response.json({ data: matters.planSummary() });
  });
  app.get("/api/v1/plans", (request, response) => {
    response.json({ data: matters.listPlans(listQuery(request)) });
  });
  app.post("/api/v1/plans", (request, response) => {
    const input = normalizePlanBody(request) as PlanInput;
    response.status(201).json({ data: matters.createPlan(input, writeOptions(request)) });
  });
  app.get("/api/v1/plans/:id", (request, response) => {
    response.json({ data: matters.getPlan(routeId(request)) });
  });
  app.patch("/api/v1/plans/:id", (request, response) => {
    response.json({ data: matters.updatePlan(routeId(request), normalizePlanBody(request), writeOptions(request)) });
  });
  app.post("/api/v1/plans/:id/complete", (request, response) => {
    response.json({
      data: matters.completePlan(routeId(request), bodyWithoutRequestId(request), writeOptions(request))
    });
  });
  app.delete("/api/v1/plans/:id", (request, response) => {
    response.json({
      data: matters.deletePlan(routeId(request), writeOptions(request), expectedUpdatedAt(matters, request))
    });
  });
  app.post("/api/v1/plans/:id/restore", (request, response) => {
    response.json({ data: matters.restorePlan(routeId(request), writeOptions(request)) });
  });

  app.get("/api/v1/export.loans.csv", (_request, response) => {
    sendCsv(response, "money-manager-loans.csv", matters.exportLoansCsv());
  });
  app.get("/api/v1/export.subscriptions.csv", (_request, response) => {
    sendCsv(response, "money-manager-subscriptions.csv", matters.exportSubscriptionsCsv());
  });
  app.get("/api/v1/export.plans.csv", (_request, response) => {
    sendCsv(response, "money-manager-plans.csv", matters.exportPlansCsv());
  });
}
