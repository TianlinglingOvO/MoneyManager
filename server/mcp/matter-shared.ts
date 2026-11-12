import { z } from "zod";
import type { FundsService } from "../funds";
import type { MattersRepository } from "../matters";
import type { OpenClawControlService } from "../openclaw-control";
import type { LedgerRepository } from "../repository";

export interface MatterToolContext {
  repository: LedgerRepository;
  openclaw: OpenClawControlService;
  matters: MattersRepository;
  funds?: FundsService;
}

export type MatterSnapshotEntity =
  "borrower" | "loan" | "loan_repayment" | "subscription" | "subscription_payment" | "transaction" | "plan";
export type MatterSnapshot = {
  entityType: MatterSnapshotEntity;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

export function appendLinkedTransaction(
  snapshots: MatterSnapshot[],
  repository: LedgerRepository,
  openclaw: OpenClawControlService,
  link: { mode: string; transactionId: string | null } | null | undefined,
  seen: Set<string>
): void {
  if (link?.mode !== "create" || !link.transactionId || seen.has(link.transactionId)) return;
  const transaction = repository.getTransaction(link.transactionId, true);
  seen.add(transaction.id);
  snapshots.push({
    entityType: "transaction",
    entityId: transaction.id,
    before: null,
    after: openclaw.transactionSnapshot(transaction)
  });
}

/** Input schemas and the account resolver shared by every matter tool. */
export function matterToolKit(funds: FundsService | undefined) {
  const expectedUpdatedAt = z.string().datetime();
  const amount = z.number().positive().max(1_000_000_000).describe("金额，元，最多两位小数");
  const accountReference = z.string().trim().min(1).max(100).optional();
  const resolveAccount = (reference: string | undefined): string | undefined => {
    if (!reference) return undefined;
    if (!funds) throw new Error("资金服务未启用");
    return funds.resolveAccountId(reference);
  };
  const matterPage = {
    status: z.enum(["active", "trash", "all"]).optional().default("active"),
    search: z.string().max(80).optional(),
    page: z.number().int().positive().optional().default(1),
    pageSize: z.number().int().min(1).max(100).optional().default(30)
  };
  return { expectedUpdatedAt, amount, accountReference, resolveAccount, matterPage };
}
