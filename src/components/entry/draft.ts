import type { Proposal, Transaction, TransactionKind } from "@shared/types";
import { amountInputValue } from "../../utils";

/** What the sheet starts from: an existing transaction, or a proposal's payload. */
export interface TransactionDraft {
  kind: TransactionKind;
  amountMinor: number;
  categoryId: string;
  localDate: string;
  accountId: string | null;
  accountAmountMinor: number | null;
  note: string | null;
}

/** The form fields as typed. Kept only in memory: amounts and notes are never drafted to browser storage. */
export interface DraftValues {
  kind: TransactionKind;
  amount: string;
  categoryId: string;
  accountId: string;
  accountAmount: string;
  date: string;
  note: string;
}

/** One fixed field order for both sides of the dirty comparison. */
export function draftKey(values: DraftValues): string {
  return JSON.stringify([
    values.kind,
    values.amount,
    values.categoryId,
    values.accountId,
    values.accountAmount,
    values.date,
    values.note
  ]);
}

function asDraft(value: Record<string, unknown>): TransactionDraft {
  return {
    kind: value.kind as TransactionKind,
    amountMinor: Number(value.amountMinor),
    categoryId: String(value.categoryId),
    localDate: String(value.localDate),
    note: typeof value.note === "string" ? value.note : null,
    accountId: typeof value.accountId === "string" ? value.accountId : null,
    accountAmountMinor: typeof value.accountAmountMinor === "number" ? value.accountAmountMinor : null
  };
}

/**
 * Resolves the starting draft. `"pending"` means an update proposal is still waiting for
 * its target transaction; `undefined` means a brand-new entry.
 */
export function resolveDraft(
  proposal: Proposal | undefined,
  proposalTarget: Transaction | undefined,
  transaction: Transaction | undefined
): TransactionDraft | undefined | "pending" {
  if (proposal?.action === "create") return asDraft(proposal.payload);
  if (proposal?.action === "update") {
    if (!proposalTarget) return "pending";
    return asDraft({
      kind: proposalTarget.kind,
      amountMinor: proposalTarget.amountMinor,
      categoryId: proposalTarget.categoryId,
      localDate: proposalTarget.localDate,
      note: proposalTarget.note,
      accountId: proposalTarget.accountId,
      accountAmountMinor: proposalTarget.accountAmountMinor,
      ...proposal.payload
    });
  }
  if (transaction) {
    return {
      kind: transaction.kind,
      amountMinor: transaction.amountMinor,
      categoryId: transaction.categoryId,
      localDate: transaction.localDate,
      note: transaction.note,
      accountId: transaction.accountId,
      accountAmountMinor: transaction.accountAmountMinor
    };
  }
  return undefined;
}

/** Field values for a draft; a new entry starts empty on the ledger's today. */
export function draftValues(draft: TransactionDraft | undefined, today: string): DraftValues {
  return {
    kind: draft?.kind ?? "expense",
    amount: draft ? amountInputValue(draft.amountMinor) : "",
    categoryId: draft?.categoryId ?? "",
    date: draft?.localDate ?? today,
    accountId: draft?.accountId ?? "",
    accountAmount: draft?.accountAmountMinor ? amountInputValue(draft.accountAmountMinor) : "",
    note: draft?.note ?? ""
  };
}
