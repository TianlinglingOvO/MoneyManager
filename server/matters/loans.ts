import { randomUUID } from "node:crypto";
import type { Borrower, Loan, LoanRepayment, LoanSummary, MatterCurrency } from "../../shared/types";
import {
  borrowerInputSchema,
  borrowerPatchSchema,
  loanCreateInputSchema,
  loanInputSchema,
  loanPatchSchema,
  matterQuerySchema,
  repaymentInputSchema,
  repaymentPatchSchema
} from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import { minorToDecimal, toCsv } from "../csv";
import {
  mapLink,
  type BorrowerInput,
  type BorrowerPatch,
  type MatterQuery,
  type LoanInput,
  type LoanCreateInput,
  type LoanPatch,
  type RepaymentInput,
  type RepaymentPatch,
  type IdempotencyOptions,
  type SqlValue,
  type BorrowerRow,
  type LoanRow,
  type RepaymentRow
} from "./base";
import { MattersBase } from "./base";

/** Borrowers, loans and repayments, with their funds reconciliation. */
export abstract class LoanMatters extends MattersBase {
  protected borrowerFromRow(row: BorrowerRow): Borrower {
    const totalLent = Number(row.total_lent_minor ?? 0);
    const totalRepaid = Number(row.total_repaid_minor ?? 0);
    return {
      id: row.id,
      name: row.name,
      note: row.note,
      isArchived: Boolean(row.is_archived),
      totalLentMinor: totalLent,
      totalRepaidMinor: totalRepaid,
      outstandingMinor: Math.max(0, totalLent - totalRepaid),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at
    };
  }

  protected borrowerSelect = `SELECT b.*,
    COALESCE((SELECT SUM(l.principal_minor) FROM loans l WHERE l.borrower_id = b.id AND l.deleted_at IS NULL), 0) AS total_lent_minor,
    COALESCE((SELECT SUM(r.amount_minor) FROM loan_repayments r JOIN loans l ON l.id = r.loan_id WHERE l.borrower_id = b.id AND l.deleted_at IS NULL AND r.deleted_at IS NULL), 0) AS total_repaid_minor
    FROM borrowers b`;

  listBorrowers(rawQuery: Partial<MatterQuery> = {}): {
    items: Borrower[];
    total: number;
    page: number;
    pageSize: number;
  } {
    const query = matterQuerySchema.parse(rawQuery);
    this.purgeExpiredTrash();
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (query.status === "active") clauses.push("b.deleted_at IS NULL");
    if (query.status === "trash") clauses.push("b.deleted_at IS NOT NULL");
    if (query.search) {
      clauses.push("(b.name LIKE ? ESCAPE '\\' OR COALESCE(b.note, '') LIKE ? ESCAPE '\\')");
      const term = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      values.push(term, term);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const count = this.database.prepare(`SELECT COUNT(*) AS count FROM borrowers b ${where}`).get(...values) as {
      count: number;
    };
    const rows = this.database
      .prepare(`${this.borrowerSelect} ${where} ORDER BY b.is_archived, b.name LIMIT ? OFFSET ?`)
      .all(...values, query.pageSize, (query.page - 1) * query.pageSize) as unknown as BorrowerRow[];
    return {
      items: rows.map((row) => this.borrowerFromRow(row)),
      total: Number(count.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  getBorrower(id: string, includeDeleted = true): Borrower {
    const where = includeDeleted ? "" : " AND b.deleted_at IS NULL";
    const row = this.database.prepare(`${this.borrowerSelect} WHERE b.id = ?${where}`).get(id) as unknown as
      BorrowerRow | undefined;
    if (!row) throw new NotFoundError("借款人不存在");
    return this.borrowerFromRow(row);
  }

  createBorrower(rawInput: BorrowerInput, options: IdempotencyOptions = {}): Borrower {
    const input = borrowerInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "borrower.create", input, () => {
      const duplicate = this.database
        .prepare("SELECT id FROM borrowers WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL")
        .get(input.name);
      if (duplicate) throw new ConflictError("已经有同名借款人");
      const now = new Date().toISOString();
      const id = randomUUID();
      this.database
        .prepare(
          "INSERT INTO borrowers(id, name, note, is_archived, created_at, updated_at, deleted_at) VALUES (?, ?, ?, 0, ?, ?, NULL)"
        )
        .run(id, input.name, input.note?.trim() || null, now, now);
      this.audit(options.actor ?? "user", "borrower.create", "borrower", id);
      return this.getBorrower(id);
    });
  }

  updateBorrower(id: string, rawPatch: BorrowerPatch, options: IdempotencyOptions = {}): Borrower {
    const input = borrowerPatchSchema.parse(rawPatch);
    const current = this.getBorrower(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    return this.executeIdempotent(options, "borrower.update", { id, input }, () => {
      if (input.name && input.name.toLocaleLowerCase() !== current.name.toLocaleLowerCase()) {
        const duplicate = this.database
          .prepare("SELECT id FROM borrowers WHERE name = ? COLLATE NOCASE AND id != ? AND deleted_at IS NULL")
          .get(input.name, id);
        if (duplicate) throw new ConflictError("已经有同名借款人");
      }
      const now = new Date().toISOString();
      this.database
        .prepare(
          "UPDATE borrowers SET name = ?, note = ?, is_archived = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
        )
        .run(
          input.name ?? current.name,
          input.note === undefined ? current.note : input.note?.trim() || null,
          input.isArchived === undefined ? (current.isArchived ? 1 : 0) : input.isArchived ? 1 : 0,
          now,
          id
        );
      this.audit(
        options.actor ?? "user",
        "borrower.update",
        "borrower",
        id,
        Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      );
      return this.getBorrower(id);
    });
  }

  deleteBorrower(id: string, options: IdempotencyOptions = {}, expectedUpdatedAt?: string): Borrower {
    const current = this.getBorrower(id, false);
    this.assertExpected(current.updatedAt, expectedUpdatedAt);
    return this.executeIdempotent(options, "borrower.delete", { id, expectedUpdatedAt }, () => {
      const activeLoans = this.database
        .prepare("SELECT COUNT(*) AS count FROM loans WHERE borrower_id = ? AND deleted_at IS NULL")
        .get(id) as { count: number };
      if (Number(activeLoans.count) > 0) throw new ConflictError("这个借款人还有未删除的借款，不能删除");
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE borrowers SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
        .run(now, now, id);
      this.audit(options.actor ?? "user", "borrower.delete", "borrower", id);
      return this.getBorrower(id);
    });
  }

  restoreBorrower(id: string, options: IdempotencyOptions = {}): Borrower {
    return this.executeIdempotent(options, "borrower.restore", { id }, () => {
      const current = this.getBorrower(id, true);
      if (!current.deletedAt) return current;
      const now = new Date().toISOString();
      this.database.prepare("UPDATE borrowers SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.audit(options.actor ?? "user", "borrower.restore", "borrower", id);
      return this.getBorrower(id);
    });
  }

  protected repaymentFromRow(row: RepaymentRow, currency: MatterCurrency = "CNY"): LoanRepayment {
    return {
      id: row.id,
      loanId: row.loan_id,
      amountMinor: Number(row.amount_minor),
      localDate: row.local_date,
      note: row.note,
      ledgerLink: mapLink(row.ledger_link_mode, row.ledger_transaction_id, null, currency),
      accountId: row.account_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at
    };
  }

  protected loanFromRow(row: LoanRow, includeDeleted = false): Loan {
    const clauses = includeDeleted ? "" : " AND deleted_at IS NULL";
    const repaymentRows = this.database
      .prepare(`SELECT * FROM loan_repayments WHERE loan_id = ?${clauses} ORDER BY local_date DESC, created_at DESC`)
      .all(row.id) as unknown as RepaymentRow[];
    const repaid = Number(row.repaid_minor ?? repaymentRows.reduce((sum, item) => sum + Number(item.amount_minor), 0));
    return {
      id: row.id,
      borrowerId: row.borrower_id,
      borrowerName: row.borrower_name,
      principalMinor: Number(row.principal_minor),
      amountMinor: Number(row.principal_minor),
      repaidMinor: repaid,
      outstandingMinor: Math.max(0, Number(row.principal_minor) - repaid),
      localDate: row.local_date,
      lentDate: row.local_date,
      purpose: row.purpose,
      note: row.note,
      status: repaid >= Number(row.principal_minor) ? "settled" : "active",
      ledgerLink: mapLink(row.ledger_link_mode, row.ledger_transaction_id, Number(row.principal_minor), "CNY"),
      accountId: row.account_id,
      repayments: repaymentRows.map((item) => this.repaymentFromRow(item)),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at
    };
  }

  protected loanSelect = `SELECT l.*, b.name AS borrower_name,
    COALESCE((SELECT SUM(r.amount_minor) FROM loan_repayments r WHERE r.loan_id = l.id AND r.deleted_at IS NULL), 0) AS repaid_minor
    FROM loans l JOIN borrowers b ON b.id = l.borrower_id`;

  listLoans(rawQuery: Partial<MatterQuery> & { borrowerId?: string; loanStatus?: "active" | "settled" } = {}): {
    items: Loan[];
    total: number;
    page: number;
    pageSize: number;
  } {
    const query = matterQuerySchema.parse(rawQuery);
    this.purgeExpiredTrash();
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (query.status === "active") clauses.push("l.deleted_at IS NULL");
    if (query.status === "trash") clauses.push("l.deleted_at IS NOT NULL");
    if (rawQuery.borrowerId) {
      clauses.push("l.borrower_id = ?");
      values.push(rawQuery.borrowerId);
    }
    if (rawQuery.loanStatus === "active")
      clauses.push(
        "l.principal_minor > COALESCE((SELECT SUM(rs.amount_minor) FROM loan_repayments rs WHERE rs.loan_id = l.id AND rs.deleted_at IS NULL), 0)"
      );
    if (rawQuery.loanStatus === "settled")
      clauses.push(
        "l.principal_minor <= COALESCE((SELECT SUM(rs.amount_minor) FROM loan_repayments rs WHERE rs.loan_id = l.id AND rs.deleted_at IS NULL), 0)"
      );
    if (query.search) {
      clauses.push(
        "(b.name LIKE ? ESCAPE '\\' OR COALESCE(l.purpose, '') LIKE ? ESCAPE '\\' OR COALESCE(l.note, '') LIKE ? ESCAPE '\\')"
      );
      const term = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      values.push(term, term, term);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const count = this.database
      .prepare(`SELECT COUNT(*) AS count FROM loans l JOIN borrowers b ON b.id = l.borrower_id ${where}`)
      .get(...values) as { count: number };
    const rows = this.database
      .prepare(`${this.loanSelect} ${where} ORDER BY l.local_date DESC, l.created_at DESC LIMIT ? OFFSET ?`)
      .all(...values, query.pageSize, (query.page - 1) * query.pageSize) as unknown as LoanRow[];
    return {
      items: rows.map((row) => this.loanFromRow(row, query.status !== "active")),
      total: Number(count.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  getLoan(id: string, includeDeleted = true): Loan {
    const deleted = includeDeleted ? "" : " AND l.deleted_at IS NULL";
    const row = this.database.prepare(`${this.loanSelect} WHERE l.id = ?${deleted}`).get(id) as unknown as
      LoanRow | undefined;
    if (!row) throw new NotFoundError("借款不存在");
    return this.loanFromRow(row, includeDeleted);
  }

  protected reconcileLoanFunds(id: string, requestId?: string | null): void {
    if (!this.funds) return;
    const row = this.database
      .prepare("SELECT id, principal_minor, local_date, account_id, deleted_at FROM loans WHERE id = ?")
      .get(id) as
      | {
          id: string;
          principal_minor: number;
          local_date: string;
          account_id: string | null;
          deleted_at: string | null;
        }
      | undefined;
    if (!row) {
      this.funds.reconcileSource("loan", id, new Map(), this.today(), requestId);
      return;
    }
    const startedOn = this.funds.startedOn();
    const active = !row.deleted_at && Boolean(startedOn) && row.local_date >= startedOn!;
    this.funds.reconcileSource(
      "loan",
      id,
      this.funds.desiredLoanImpact(row.account_id, Number(row.principal_minor), active),
      row.local_date,
      requestId
    );
    const repaymentRows = this.database
      .prepare("SELECT id FROM loan_repayments WHERE loan_id = ?")
      .all(id) as unknown as Array<{ id: string }>;
    repaymentRows.forEach((repayment) => this.reconcileRepaymentFunds(repayment.id, requestId));
  }

  protected reconcileRepaymentFunds(id: string, requestId?: string | null): void {
    if (!this.funds) return;
    const row = this.database
      .prepare(
        `SELECT r.id, r.amount_minor, r.local_date, r.account_id, r.deleted_at, l.deleted_at AS loan_deleted_at
      FROM loan_repayments r JOIN loans l ON l.id = r.loan_id WHERE r.id = ?`
      )
      .get(id) as
      | {
          id: string;
          amount_minor: number;
          local_date: string;
          account_id: string | null;
          deleted_at: string | null;
          loan_deleted_at: string | null;
        }
      | undefined;
    if (!row) {
      this.funds.reconcileSource("loan_repayment", id, new Map(), this.today(), requestId);
      return;
    }
    const startedOn = this.funds.startedOn();
    const active = !row.deleted_at && !row.loan_deleted_at && Boolean(startedOn) && row.local_date >= startedOn!;
    this.funds.reconcileSource(
      "loan_repayment",
      id,
      this.funds.desiredRepaymentImpact(row.account_id, Number(row.amount_minor), active),
      row.local_date,
      requestId
    );
  }

  /**
   * The part every new loan shares: pick the funds account or the ledger link (never both),
   * insert the loan, reconcile account movements and audit. Runs inside the caller's transaction.
   */
  protected insertLoan(borrowerId: string, input: Omit<LoanInput, "borrowerId">, options: IdempotencyOptions): Loan {
    const accountId = this.resolveMatterAccount("expense", input.localDate, input.accountId);
    if (accountId && input.ledgerLink?.mode && input.ledgerLink.mode !== "none") {
      throw new ConflictError("启用资金追踪后的借款不能再创建普通支出账目");
    }
    const link = accountId
      ? { mode: "none" as const, transactionId: null, amountMinor: null }
      : this.getLedgerLinkTransaction(input.ledgerLink, "expense", input.principalMinor, "CNY", input.localDate);
    const now = new Date().toISOString();
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO loans(
      id, borrower_id, principal_minor, local_date, purpose, note, ledger_link_mode,
      ledger_transaction_id, account_id, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        id,
        borrowerId,
        input.principalMinor,
        input.localDate,
        input.purpose?.trim() || null,
        input.note?.trim() || null,
        link.mode,
        link.transactionId,
        accountId,
        now,
        now
      );
    this.reconcileLoanFunds(id, options.idempotencyKey);
    this.audit(options.actor ?? "user", "loan.create", "loan", id, [
      "borrowerId",
      "principalMinor",
      "localDate",
      "purpose",
      "note",
      "ledgerLink",
      "accountId"
    ]);
    return this.getLoan(id);
  }

  createLoan(rawInput: LoanInput, options: IdempotencyOptions = {}): Loan {
    const input = loanInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "loan.create", input, () => {
      const borrower = this.getBorrower(input.borrowerId, false);
      if (borrower.isArchived) throw new ConflictError("停用的借款人不能新增借款");
      return this.insertLoan(input.borrowerId, input, options);
    });
  }

  createLoanForBorrowerSelection(rawInput: LoanCreateInput, options: IdempotencyOptions = {}): Loan {
    const input = loanCreateInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "loan.create", input, () => {
      let borrower: Borrower;
      if (input.borrowerId) {
        borrower = this.getBorrower(input.borrowerId, false);
      } else {
        const normalizedName = input.newBorrowerName!.trim().replace(/\s+/g, " ");
        const existing = this.database
          .prepare("SELECT id FROM borrowers WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL")
          .get(normalizedName) as { id: string } | undefined;
        if (existing) {
          borrower = this.getBorrower(existing.id, false);
        } else {
          const now = new Date().toISOString();
          const id = randomUUID();
          this.database
            .prepare(
              "INSERT INTO borrowers(id, name, note, is_archived, created_at, updated_at, deleted_at) VALUES (?, ?, NULL, 0, ?, ?, NULL)"
            )
            .run(id, normalizedName, now, now);
          this.audit(options.actor ?? "user", "borrower.create", "borrower", id, ["name"]);
          borrower = this.getBorrower(id, false);
        }
      }
      if (borrower.isArchived) throw new ConflictError("同名借款人已停用，请先恢复后再选择");
      return this.insertLoan(borrower.id, input, options);
    });
  }

  updateLoan(id: string, rawPatch: LoanPatch, options: IdempotencyOptions = {}): Loan {
    const input = loanPatchSchema.parse(rawPatch);
    const current = this.getLoan(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    return this.executeIdempotent(options, "loan.update", { id, input }, () => {
      const principal = input.principalMinor ?? current.principalMinor;
      if (principal < current.repaidMinor) throw new ConflictError("借款本金不能低于已经归还的金额");
      const localDate = input.localDate ?? current.localDate;
      const accountId = this.resolveMatterAccount(
        "expense",
        localDate,
        input.accountId === undefined ? current.accountId : input.accountId
      );
      if (accountId && current.ledgerLink.mode !== "none")
        throw new ConflictError("关联普通账目的旧借款不能直接改为资金账户");
      const now = new Date().toISOString();
      this.database
        .prepare(
          "UPDATE loans SET principal_minor = ?, local_date = ?, purpose = ?, note = ?, account_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
        )
        .run(
          principal,
          localDate,
          input.purpose === undefined ? current.purpose : input.purpose?.trim() || null,
          input.note === undefined ? current.note : input.note?.trim() || null,
          accountId,
          now,
          id
        );
      this.reconcileLoanFunds(id, options.idempotencyKey);
      this.audit(
        options.actor ?? "user",
        "loan.update",
        "loan",
        id,
        Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      );
      return this.getLoan(id);
    });
  }

  deleteLoan(id: string, options: IdempotencyOptions = {}, expectedUpdatedAt?: string): Loan {
    const current = this.getLoan(id, false);
    this.assertExpected(current.updatedAt, expectedUpdatedAt);
    return this.executeIdempotent(options, "loan.delete", { id, expectedUpdatedAt }, () => {
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE loans SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
        .run(now, now, id);
      this.reconcileLoanFunds(id, options.idempotencyKey);
      this.audit(options.actor ?? "user", "loan.delete", "loan", id);
      return this.getLoan(id);
    });
  }

  restoreLoan(id: string, options: IdempotencyOptions = {}): Loan {
    return this.executeIdempotent(options, "loan.restore", { id }, () => {
      const current = this.getLoan(id, true);
      if (!current.deletedAt) return current;
      const borrower = this.getBorrower(current.borrowerId, false);
      if (borrower.isArchived) throw new ConflictError("请先恢复这位借款人");
      if (current.accountId) this.funds?.restoreHistoricalAccount(current.accountId);
      const now = new Date().toISOString();
      this.database.prepare("UPDATE loans SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.reconcileLoanFunds(id, options.idempotencyKey);
      this.audit(options.actor ?? "user", "loan.restore", "loan", id);
      return this.getLoan(id);
    });
  }

  listRepayments(loanId: string, includeDeleted = false): LoanRepayment[] {
    const loan = this.getLoan(loanId, includeDeleted);
    return loan.repayments;
  }

  createRepayment(loanId: string, rawInput: RepaymentInput, options: IdempotencyOptions = {}): LoanRepayment {
    const input = repaymentInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "loan.repayment.create", { loanId, input }, () => {
      const loan = this.getLoan(loanId, false);
      if (input.amountMinor > loan.outstandingMinor) throw new ConflictError("还款金额不能超过剩余未还金额");
      const accountId = this.resolveMatterAccount("income", input.localDate, input.accountId);
      if (accountId && input.ledgerLink?.mode && input.ledgerLink.mode !== "none") {
        throw new ConflictError("启用资金追踪后的还款不能再创建普通收入账目");
      }
      const link = accountId
        ? { mode: "none" as const, transactionId: null, amountMinor: null }
        : this.getLedgerLinkTransaction(input.ledgerLink, "income", input.amountMinor, "CNY", input.localDate);
      const now = new Date().toISOString();
      const id = randomUUID();
      this.database
        .prepare(
          `INSERT INTO loan_repayments(
        id, loan_id, amount_minor, local_date, note, ledger_link_mode, ledger_transaction_id,
        account_id, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          id,
          loanId,
          input.amountMinor,
          input.localDate,
          input.note?.trim() || null,
          link.mode,
          link.transactionId,
          accountId,
          now,
          now
        );
      this.database.prepare("UPDATE loans SET updated_at = ? WHERE id = ?").run(now, loanId);
      this.reconcileRepaymentFunds(id, options.idempotencyKey);
      this.audit(options.actor ?? "user", "loan.repayment.create", "loan_repayment", id, [
        "amountMinor",
        "localDate",
        "note",
        "ledgerLink",
        "accountId"
      ]);
      return this.getRepayment(id);
    });
  }

  getRepayment(id: string, includeDeleted = true): LoanRepayment {
    const deleted = includeDeleted ? "" : " AND deleted_at IS NULL";
    const row = this.database
      .prepare(`SELECT r.*, 'CNY' AS currency FROM loan_repayments r WHERE r.id = ?${deleted}`)
      .get(id) as unknown as (RepaymentRow & { currency: MatterCurrency }) | undefined;
    if (!row) throw new NotFoundError("还款记录不存在");
    return this.repaymentFromRow(row, row.currency);
  }

  updateRepayment(id: string, rawPatch: RepaymentPatch, options: IdempotencyOptions = {}): LoanRepayment {
    const input = repaymentPatchSchema.parse(rawPatch);
    const current = this.getRepayment(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    return this.executeIdempotent(options, "loan.repayment.update", { id, input }, () => {
      const loan = this.getLoan(current.loanId, false);
      const amount = input.amountMinor ?? current.amountMinor;
      if (amount > loan.outstandingMinor + current.amountMinor) throw new ConflictError("还款金额不能超过剩余未还金额");
      const localDate = input.localDate ?? current.localDate;
      const accountId = this.resolveMatterAccount(
        "income",
        localDate,
        input.accountId === undefined ? current.accountId : input.accountId
      );
      if (accountId && current.ledgerLink.mode !== "none")
        throw new ConflictError("关联普通账目的旧还款不能直接改为资金账户");
      const now = new Date().toISOString();
      this.database
        .prepare(
          "UPDATE loan_repayments SET amount_minor = ?, local_date = ?, note = ?, account_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
        )
        .run(
          amount,
          localDate,
          input.note === undefined ? current.note : input.note?.trim() || null,
          accountId,
          now,
          id
        );
      this.database.prepare("UPDATE loans SET updated_at = ? WHERE id = ?").run(now, loan.id);
      this.reconcileRepaymentFunds(id, options.idempotencyKey);
      this.audit(
        options.actor ?? "user",
        "loan.repayment.update",
        "loan_repayment",
        id,
        Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      );
      return this.getRepayment(id);
    });
  }

  deleteRepayment(id: string, options: IdempotencyOptions = {}, expectedUpdatedAt?: string): LoanRepayment {
    const current = this.getRepayment(id, false);
    this.assertExpected(current.updatedAt, expectedUpdatedAt);
    return this.executeIdempotent(options, "loan.repayment.delete", { id, expectedUpdatedAt }, () => {
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE loan_repayments SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
        .run(now, now, id);
      this.database.prepare("UPDATE loans SET updated_at = ? WHERE id = ?").run(now, current.loanId);
      this.reconcileRepaymentFunds(id, options.idempotencyKey);
      this.audit(options.actor ?? "user", "loan.repayment.delete", "loan_repayment", id);
      return this.getRepayment(id);
    });
  }

  restoreRepayment(id: string, options: IdempotencyOptions = {}): LoanRepayment {
    return this.executeIdempotent(options, "loan.repayment.restore", { id }, () => {
      const current = this.getRepayment(id, true);
      if (!current.deletedAt) return current;
      const loan = this.getLoan(current.loanId, false);
      if (current.amountMinor > loan.outstandingMinor) throw new ConflictError("恢复还款后会超过借款余额");
      if (current.accountId) this.funds?.restoreHistoricalAccount(current.accountId);
      const now = new Date().toISOString();
      this.database.prepare("UPDATE loan_repayments SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.database.prepare("UPDATE loans SET updated_at = ? WHERE id = ?").run(now, loan.id);
      this.reconcileRepaymentFunds(id, options.idempotencyKey);
      this.audit(options.actor ?? "user", "loan.repayment.restore", "loan_repayment", id);
      return this.getRepayment(id);
    });
  }

  loanSummary(): LoanSummary {
    const row = this.database
      .prepare(
        `SELECT COALESCE(SUM(l.principal_minor), 0) AS total_lent,
      COALESCE((SELECT SUM(r.amount_minor) FROM loan_repayments r JOIN loans lr ON lr.id = r.loan_id WHERE lr.deleted_at IS NULL AND r.deleted_at IS NULL), 0) AS total_repaid,
      COUNT(DISTINCT CASE WHEN l.principal_minor > COALESCE((SELECT SUM(r2.amount_minor) FROM loan_repayments r2 WHERE r2.loan_id = l.id AND r2.deleted_at IS NULL), 0) THEN l.id END) AS open_loans,
      COUNT(DISTINCT l.borrower_id) AS borrower_count
      FROM loans l WHERE l.deleted_at IS NULL`
      )
      .get() as { total_lent: number; total_repaid: number; open_loans: number; borrower_count: number };
    return {
      totalLentMinor: Number(row.total_lent),
      totalRepaidMinor: Number(row.total_repaid),
      outstandingMinor: Math.max(0, Number(row.total_lent) - Number(row.total_repaid)),
      borrowerCount: Number(row.borrower_count),
      openLoanCount: Number(row.open_loans)
    };
  }

  exportLoansCsv(): string {
    const rows = [
      ["借款人", "借出日期", "借出金额（元）", "已还金额（元）", "未还金额（元）", "状态", "用途", "备注"],
      ...this.allPages((page) => this.listLoans({ status: "all", page, pageSize: 100 })).map((loan) => [
        loan.borrowerName,
        loan.localDate,
        minorToDecimal(loan.principalMinor),
        minorToDecimal(loan.repaidMinor),
        minorToDecimal(loan.outstandingMinor),
        loan.status,
        loan.purpose,
        loan.note
      ])
    ];
    return toCsv(rows);
  }
}
