import type { DatabaseSync } from "node:sqlite";
import type {
  Borrower,
  Category,
  Loan,
  LoanRepayment,
  OpenClawOperation,
  Proposal,
  Plan,
  Subscription,
  SubscriptionPayment,
  Transaction
} from "../../shared/types";
import type { Account, AccountAdjustment, Transfer } from "../../shared/types";
import type { LedgerRepository } from "../repository";
import type { AppConfig } from "../config";
import type { BudgetService } from "../budgets";
import { ConflictError } from "../errors";
import type { FundsService } from "../funds";
import { stableHash } from "../stable-hash";

export type EntityType =
  | "transaction"
  | "category"
  | "proposal"
  | "setting"
  | "borrower"
  | "loan"
  | "loan_repayment"
  | "subscription"
  | "subscription_payment"
  | "budget"
  | "account"
  | "transfer"
  | "account_adjustment"
  | "plan";
export type SqlValue = string | number | bigint | Uint8Array | null;

export function sql(value: unknown): SqlValue {
  if (value === null) return null;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  )
    return value;
  throw new ConflictError("恢复快照包含无效字段");
}

export interface OperationRow {
  id: string;
  request_id: string;
  request_hash: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  status: "running" | "applied" | "undone" | "failed";
  undoable: number;
  summary: string;
  result_json: string | null;
  created_at: string;
  expires_at: string;
  undone_at: string | null;
  failed_at: string | null;
}

export interface OperationItemRow {
  sequence: number;
  entity_type: EntityType;
  entity_id: string;
  before_json: string | null;
  after_json: string | null;
}

export interface SnapshotItem {
  entityType: EntityType;
  entityId: string;
  before: unknown | null;
  after: unknown | null;
}

export type MatterSnapshotValues = (snapshot: Record<string, unknown>) => SqlValue[];

export function snapshotField(snapshot: Record<string, unknown>, key: string): unknown {
  return snapshot[key] === undefined ? null : snapshot[key];
}

export function ledgerLinkValues(snapshot: Record<string, unknown>): [SqlValue, SqlValue] {
  const link = snapshotField(snapshot, "ledgerLink");
  if (!link || typeof link !== "object") return ["none", null];
  const value = link as Record<string, unknown>;
  return [sql(value.mode ?? "none"), sql(value.transactionId ?? null)];
}

export function hashOpenClawRequest(action: string, input: unknown): string {
  return stableHash({ action, input });
}

export function mapOperation(row: OperationRow): OpenClawOperation {
  return {
    id: row.id,
    requestId: row.request_id,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    status: row.status,
    undoable: Boolean(row.undoable),
    summary: row.summary,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    undoneAt: row.undone_at,
    failedAt: row.failed_at
  };
}

export function transactionSnapshot(transaction: Transaction): Record<string, unknown> {
  return {
    id: transaction.id,
    kind: transaction.kind,
    amountMinor: transaction.amountMinor,
    accountAmountMinor: transaction.accountAmountMinor,
    currency: transaction.currency,
    categoryId: transaction.categoryId,
    localDate: transaction.localDate,
    note: transaction.note,
    source: transaction.source,
    accountId: transaction.accountId,
    refundedAt: transaction.refundedAt,
    refundAccountId: transaction.refundAccountId,
    createdAt: transaction.createdAt,
    updatedAt: transaction.updatedAt,
    deletedAt: transaction.deletedAt
  };
}

export function categorySnapshot(category: Category): Record<string, unknown> {
  return {
    id: category.id,
    kind: category.kind,
    name: category.name,
    icon: category.icon,
    color: category.color,
    sortOrder: category.sortOrder,
    isArchived: category.isArchived,
    isFixed: Boolean(category.isFixed),
    createdAt: category.createdAt,
    updatedAt: category.updatedAt
  };
}

export function proposalSnapshot(proposal: Proposal): Record<string, unknown> {
  return {
    id: proposal.id,
    action: proposal.action,
    targetTransactionId: proposal.targetTransactionId,
    payload: proposal.payload,
    reason: proposal.reason,
    source: proposal.source,
    status: proposal.status,
    revision: proposal.revision,
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
    resolvedAt: proposal.resolvedAt
  };
}

/*
 * Matter snapshots intentionally use the public camelCase shape rather than
 * copying database rows.  This keeps the operation log independent from the
 * SQL column layout and, more importantly, means the same snapshot can be
 * used by the web UI and MCP undo path without exposing a raw query result.
 * Derived fields (totals, status and payment history) are ignored when a
 * snapshot is restored; only the persisted fields are written back.
 */
export function borrowerSnapshot(borrower: Borrower): Record<string, unknown> {
  return {
    id: borrower.id,
    name: borrower.name,
    note: borrower.note,
    isArchived: borrower.isArchived,
    createdAt: borrower.createdAt,
    updatedAt: borrower.updatedAt,
    deletedAt: borrower.deletedAt
  };
}

export function loanSnapshot(loan: Loan): Record<string, unknown> {
  return {
    id: loan.id,
    borrowerId: loan.borrowerId,
    principalMinor: loan.principalMinor,
    localDate: loan.localDate,
    purpose: loan.purpose,
    note: loan.note,
    ledgerLink: loan.ledgerLink,
    accountId: loan.accountId,
    createdAt: loan.createdAt,
    updatedAt: loan.updatedAt,
    deletedAt: loan.deletedAt
  };
}

export function repaymentSnapshot(repayment: LoanRepayment): Record<string, unknown> {
  return {
    id: repayment.id,
    loanId: repayment.loanId,
    amountMinor: repayment.amountMinor,
    localDate: repayment.localDate,
    note: repayment.note,
    ledgerLink: repayment.ledgerLink,
    accountId: repayment.accountId,
    createdAt: repayment.createdAt,
    updatedAt: repayment.updatedAt,
    deletedAt: repayment.deletedAt
  };
}

export function subscriptionSnapshot(subscription: Subscription): Record<string, unknown> {
  return {
    id: subscription.id,
    name: subscription.name,
    plan: subscription.plan,
    startDate: subscription.startDate,
    recurringAmountMinor: subscription.recurringAmountMinor,
    currency: subscription.currency,
    cycle: subscription.cycle,
    customDays: subscription.customDays,
    nextBillingDate: subscription.nextBillingDate,
    reminderDays: subscription.reminderDays,
    status: subscription.status,
    website: subscription.website,
    note: subscription.note,
    createdAt: subscription.createdAt,
    updatedAt: subscription.updatedAt,
    deletedAt: subscription.deletedAt
  };
}

export function planSnapshot(plan: Plan): Record<string, unknown> {
  return {
    id: plan.id,
    title: plan.title,
    amountMinor: plan.amountMinor,
    dueDate: plan.dueDate,
    reminderDays: plan.reminderDays,
    status: plan.status,
    note: plan.note,
    completedAt: plan.completedAt,
    ledgerLink: plan.ledgerLink,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    deletedAt: plan.deletedAt
  };
}

export function paymentSnapshot(payment: SubscriptionPayment): Record<string, unknown> {
  return {
    id: payment.id,
    subscriptionId: payment.subscriptionId,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    localDate: payment.localDate,
    note: payment.note,
    paymentType: payment.paymentType,
    ledgerLink: payment.ledgerLink,
    refundedAt: payment.refundedAt,
    nextBillingDateBefore: payment.nextBillingDateBefore,
    nextBillingDateAfter: payment.nextBillingDateAfter,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
    deletedAt: payment.deletedAt
  };
}
export function accountSnapshot(account: Account): Record<string, unknown> {
  return {
    id: account.id,
    name: account.name,
    icon: account.icon,
    aliases: account.aliases,
    currency: account.currency,
    openingBalanceMinor: account.openingBalanceMinor,
    openedOn: account.openedOn,
    isArchived: account.isArchived,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt
  };
}

export function transferSnapshot(transfer: Transfer): Record<string, unknown> {
  return {
    id: transfer.id,
    fromAccountId: transfer.fromAccountId,
    toAccountId: transfer.toAccountId,
    debitedMinor: transfer.debitedMinor,
    creditedMinor: transfer.creditedMinor,
    feeTransactionId: transfer.feeTransactionId,
    localDate: transfer.localDate,
    note: transfer.note,
    createdAt: transfer.createdAt,
    updatedAt: transfer.updatedAt,
    deletedAt: transfer.deletedAt
  };
}

export function adjustmentSnapshot(adjustment: AccountAdjustment): Record<string, unknown> {
  return {
    id: adjustment.id,
    accountId: adjustment.accountId,
    targetBalanceMinor: adjustment.targetBalanceMinor,
    deltaMinor: adjustment.deltaMinor,
    localDate: adjustment.localDate,
    note: adjustment.note,
    createdAt: adjustment.createdAt,
    updatedAt: adjustment.updatedAt
  };
}

/**
 * The stored shape of every entity an OpenClaw operation can touch, plus the handles the layers above
 * share. A snapshot holds exactly the columns needed to put a row back.
 */
export abstract class OpenClawStore {
  constructor(
    protected readonly database: DatabaseSync,
    protected readonly repository: LedgerRepository,
    protected readonly config?: AppConfig,
    protected readonly budgets?: BudgetService,
    protected readonly funds?: FundsService
  ) {}
}
