import { randomUUID } from "node:crypto";
import type { Proposal, ProposalStatus, Transaction } from "../../shared/types";
import {
  proposalInputSchema,
  proposalRevisionInputSchema,
  requestIdSchema,
  transactionInputSchema
} from "../../shared/schemas";
import { AppError, ConflictError, NotFoundError, ProposalRevisionConflictError } from "../errors";
import {
  mapProposal,
  type TransactionInput,
  type TransactionPatch,
  type ProposalInput,
  type ProposalRevisionInput,
  type ProposalCreateOptions,
  type ProposalRow
} from "./base";
import { TransactionLedger } from "./transactions";

/**
 * Confirm-mode proposals from OpenClaw: queued with a requestId and request hash, revised or resolved
 * by the owner, and expired when stale.
 */
export abstract class ProposalLedger extends TransactionLedger {
  protected effectiveProposalTransaction(proposal: Proposal): TransactionInput {
    if (proposal.action === "create") {
      return transactionInputSchema.parse(proposal.payload);
    }
    if (proposal.action === "delete" || !proposal.targetTransactionId) {
      throw new ConflictError("删除提案不能编辑");
    }
    const target = this.getTransaction(proposal.targetTransactionId, false);
    return transactionInputSchema.parse({
      kind: target.kind,
      amountMinor: target.amountMinor,
      categoryId: target.categoryId,
      localDate: target.localDate,
      accountId: target.accountId,
      accountAmountMinor: target.accountAmountMinor,
      note: target.note,
      ...proposal.payload
    });
  }

  createProposal(
    rawInput: ProposalInput,
    source: "openclaw" | "system" = "openclaw",
    options: ProposalCreateOptions = {}
  ): Proposal {
    const requestId = options.requestId ? requestIdSchema.parse(options.requestId) : null;
    const requestHash = options.requestHash?.trim() || null;
    if (Boolean(requestId) !== Boolean(requestHash)) throw new AppError("提案幂等信息不完整");
    if (requestId) {
      const existing = this.database
        .prepare("SELECT * FROM proposals WHERE request_id = ?")
        .get(requestId) as unknown as ProposalRow | undefined;
      if (existing) {
        if (existing.request_hash !== requestHash) throw new ConflictError("相同 requestId 已用于不同提案");
        return mapProposal(existing);
      }
    }
    const input = proposalInputSchema.parse(rawInput);
    if (input.action === "create") {
      this.assertCategoryForTransaction(input.payload.categoryId, input.payload.kind);
    } else {
      const target = this.getTransaction(input.targetTransactionId, false);
      if (input.action === "update") {
        const effective = transactionInputSchema.parse({
          kind: target.kind,
          amountMinor: target.amountMinor,
          categoryId: target.categoryId,
          localDate: target.localDate,
          note: target.note,
          ...input.payload
        });
        this.assertCategoryForTransaction(effective.categoryId, effective.kind);
      }
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database
      .prepare(
        `INSERT INTO proposals(
      id, action, target_transaction_id, payload, reason, source, status, revision,
      request_id, request_hash, created_at, updated_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?, NULL)`
      )
      .run(
        id,
        input.action,
        input.action === "create" ? null : input.targetTransactionId,
        JSON.stringify(input.payload),
        input.reason ?? null,
        source,
        requestId,
        requestHash,
        now,
        now
      );
    this.audit(source === "openclaw" ? "openclaw" : "system", "proposal.create", "proposal", id, {
      action: input.action,
      requestId
    });
    return this.getProposal(id);
  }

  getProposal(id: string): Proposal {
    const row = this.database.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as unknown as
      ProposalRow | undefined;
    if (!row) throw new NotFoundError("待确认操作不存在");
    return mapProposal(row);
  }

  reviseProposal(id: string, rawInput: ProposalRevisionInput, actor: "user" | "openclaw" = "user"): Proposal {
    const { expectedRevision, ...changes } = proposalRevisionInputSchema.parse(rawInput);
    this.expireProposals();
    const proposal = this.getProposal(id);
    if (proposal.status !== "pending") throw new ConflictError("这个操作已经处理过了");
    if (proposal.action === "delete") throw new ConflictError("删除提案不能编辑");
    if (actor === "openclaw" && proposal.source !== "openclaw") {
      throw new AppError("OpenClaw 只能修订自己创建的待确认操作", 403, "FORBIDDEN");
    }
    if (proposal.revision !== expectedRevision) throw new ProposalRevisionConflictError();

    const current = this.effectiveProposalTransaction(proposal);
    const next = transactionInputSchema.parse({ ...current, ...changes });
    this.assertCategoryForTransaction(next.categoryId, next.kind);
    const fields = ["kind", "amountMinor", "categoryId", "localDate", "note"] as const;
    const changedFields = fields.filter((field) => current[field] !== next[field]);
    if (changedFields.length === 0) return proposal;

    const now = new Date().toISOString();
    const result = this.database
      .prepare(
        `UPDATE proposals
      SET payload = ?, revision = revision + 1, updated_at = ?
      WHERE id = ? AND status = 'pending' AND revision = ?`
      )
      .run(JSON.stringify(next), now, id, expectedRevision);
    if (Number(result.changes) !== 1) throw new ProposalRevisionConflictError();
    this.audit(actor, "proposal.revise", "proposal", id, {
      action: proposal.action,
      previousRevision: expectedRevision,
      revision: expectedRevision + 1,
      changedFields
    });
    return this.getProposal(id);
  }

  expireProposals(): number {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const result = this.database
      .prepare(
        `UPDATE proposals SET status = 'expired', resolved_at = ?
      WHERE status = 'pending' AND created_at < ?`
      )
      .run(new Date().toISOString(), cutoff);
    return Number(result.changes);
  }

  listProposals(status: ProposalStatus = "pending"): Proposal[] {
    this.expireProposals();
    const rows = this.database
      .prepare("SELECT * FROM proposals WHERE status = ? ORDER BY created_at DESC LIMIT 100")
      .all(status) as unknown as ProposalRow[];
    return rows.map(mapProposal);
  }

  resolveProposal(
    id: string,
    decision: "approve" | "reject",
    expectedRevision: number
  ): { proposal: Proposal; transaction?: Transaction } {
    this.expireProposals();
    const proposal = this.getProposal(id);
    if (proposal.revision !== expectedRevision) throw new ProposalRevisionConflictError();
    if (proposal.status !== "pending") throw new ConflictError("这个操作已经处理过了");
    const now = new Date().toISOString();
    if (decision === "reject") {
      const result = this.database
        .prepare(
          `UPDATE proposals SET status = 'rejected', resolved_at = ?
        WHERE id = ? AND status = 'pending' AND revision = ?`
        )
        .run(now, id, expectedRevision);
      if (Number(result.changes) !== 1) throw new ProposalRevisionConflictError();
      this.audit("user", "proposal.reject", "proposal", id, { action: proposal.action, revision: expectedRevision });
      return { proposal: this.getProposal(id) };
    }

    this.database.exec("BEGIN IMMEDIATE");
    try {
      let transaction: Transaction;
      if (proposal.action === "create") {
        transaction = this.createTransaction(proposal.payload as unknown as TransactionInput, {
          source: "openclaw",
          actor: "openclaw",
          idempotencyKey: `proposal:${proposal.id}`
        });
      } else if (proposal.action === "update") {
        transaction = this.updateTransaction(
          proposal.targetTransactionId!,
          proposal.payload as unknown as TransactionPatch,
          "openclaw"
        );
      } else {
        transaction = this.softDeleteTransaction(proposal.targetTransactionId!, "openclaw");
      }
      const result = this.database
        .prepare(
          `UPDATE proposals SET status = 'approved', resolved_at = ?
        WHERE id = ? AND status = 'pending' AND revision = ?`
        )
        .run(now, id, expectedRevision);
      if (Number(result.changes) !== 1) throw new ProposalRevisionConflictError();
      this.audit("user", "proposal.approve", "proposal", id, { action: proposal.action, revision: expectedRevision });
      this.database.exec("COMMIT");
      return { proposal: this.getProposal(id), transaction };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
