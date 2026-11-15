import { randomUUID } from "node:crypto";
import type { Account, FundsSummary } from "../../shared/types";
import { accountCreateSchema, fundsActivationSchema } from "../../shared/schemas";
import { ConflictError, NotFoundError } from "../errors";
import {
  normalizeAccountName,
  hashRequest,
  nextIsoAfter,
  isoNow,
  type ActivationInput,
  type AccountCreateInput,
  type AccountRow
} from "./base";
import { FundsBase } from "./base";

/**
 * Accounts and their aliases. A balance is the opening balance plus the account's movements; there is
 * no stored balance to edit.
 */
export abstract class AccountFunds extends FundsBase {
  protected aliases(accountId: string): string[] {
    return (
      this.database
        .prepare("SELECT alias FROM account_aliases WHERE account_id = ? ORDER BY alias")
        .all(accountId) as unknown as Array<{ alias: string }>
    ).map((row) => row.alias);
  }

  protected isAccountUnused(accountId: string): boolean {
    const related = this.database
      .prepare(
        `SELECT
      (SELECT COUNT(*) FROM account_movements WHERE account_id = ?) +
      (SELECT COUNT(*) FROM transactions WHERE account_id = ? OR refund_account_id = ?) +
      (SELECT COUNT(*) FROM loans WHERE account_id = ?) +
      (SELECT COUNT(*) FROM loan_repayments WHERE account_id = ?) +
      (SELECT COUNT(*) FROM transfers WHERE from_account_id = ? OR to_account_id = ?) +
      (SELECT COUNT(*) FROM account_adjustments WHERE account_id = ?) +
      (SELECT COUNT(*) FROM proposals WHERE status = 'pending' AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.accountId') END = ?) AS count`
      )
      .get(accountId, accountId, accountId, accountId, accountId, accountId, accountId, accountId, accountId) as {
      count: number;
    };
    return Number(related.count) === 0;
  }

  assertAccountUnused(accountId: string): void {
    if (!this.isAccountUnused(accountId)) throw new ConflictError("账户后来已经产生资金记录或业务引用，不能撤销创建");
  }

  protected accountFromRow(row: AccountRow): Account {
    return {
      id: row.id,
      name: row.name,
      icon: row.icon,
      currency: row.currency,
      aliases: this.aliases(row.id),
      openingBalanceMinor: Number(row.opening_balance_minor),
      balanceMinor: Number(row.balance_minor ?? row.opening_balance_minor),
      openedOn: row.opened_on,
      isArchived: Boolean(row.is_archived),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      isUnused: this.isAccountUnused(row.id)
    };
  }

  listAccounts(includeArchived = false): Account[] {
    const where = includeArchived ? "" : "WHERE a.is_archived = 0";
    const rows = this.database
      .prepare(
        `SELECT a.*,
      a.opening_balance_minor + COALESCE((SELECT SUM(m.delta_minor) FROM account_movements m WHERE m.account_id = a.id), 0) AS balance_minor
      FROM accounts a ${where} ORDER BY a.is_archived, a.created_at, a.name`
      )
      .all() as unknown as AccountRow[];
    return rows.map((row) => this.accountFromRow(row));
  }

  getAccount(id: string, includeArchived = true): Account {
    const archived = includeArchived ? "" : " AND a.is_archived = 0";
    const row = this.database
      .prepare(
        `SELECT a.*,
      a.opening_balance_minor + COALESCE((SELECT SUM(m.delta_minor) FROM account_movements m WHERE m.account_id = a.id), 0) AS balance_minor
      FROM accounts a WHERE a.id = ?${archived}`
      )
      .get(id) as AccountRow | undefined;
    if (!row) throw new NotFoundError("资金账户不存在");
    return this.accountFromRow(row);
  }

  protected assertAccountIdentityAvailable(name: string, aliases: string[], excludeId?: string): void {
    const candidates = new Set([name, ...aliases].map(normalizeAccountName));
    if (candidates.size !== 1 + aliases.length) throw new ConflictError("账户名称或别名不能重复");
    const rows = this.database
      .prepare(
        `SELECT a.id, a.normalized_name AS normalized
      FROM accounts a WHERE a.is_archived = 0
      UNION ALL
      SELECT a.id, x.normalized_alias AS normalized
      FROM account_aliases x JOIN accounts a ON a.id = x.account_id WHERE a.is_archived = 0`
      )
      .all() as unknown as Array<{ id: string; normalized: string }>;
    if (rows.some((row) => row.id !== excludeId && candidates.has(row.normalized))) {
      throw new ConflictError("账户名称或别名与现有账户冲突");
    }
  }

  protected insertAccount(input: AccountCreateInput, openedOn: string, now = isoNow()): Account {
    this.assertAccountIdentityAvailable(input.name, input.aliases);
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO accounts(
      id, name, normalized_name, icon, currency, opening_balance_minor, opened_on, is_archived, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        input.name,
        normalizeAccountName(input.name),
        input.icon,
        input.currency,
        input.openingBalanceMinor,
        openedOn,
        now,
        now
      );
    const insertAlias = this.database.prepare(
      "INSERT INTO account_aliases(id, account_id, alias, normalized_alias, created_at) VALUES (?, ?, ?, ?, ?)"
    );
    input.aliases.forEach((alias) => insertAlias.run(randomUUID(), id, alias, normalizeAccountName(alias), now));
    return this.getAccount(id);
  }

  activate(rawInput: ActivationInput, requestId?: string | null): FundsSummary {
    const input = fundsActivationSchema.parse(rawInput);
    const existing = this.setting("funds.started_on");
    if (existing) {
      const previousId = this.setting("funds.activation_request_id");
      const previousHash = this.setting("funds.activation_request_hash");
      if (requestId && previousId === requestId && previousHash === hashRequest(input)) return this.summary();
      throw new ConflictError("资金追踪已经启用");
    }
    return this.savepoint(() => {
      const startedOn = this.today();
      const now = isoNow();
      this.database
        .prepare(
          `INSERT OR IGNORE INTO funds_baseline_transactions(transaction_id, captured_at)
        SELECT id, ? FROM transactions`
        )
        .run(now);
      const accounts = input.accounts.map((account) => this.insertAccount(account, startedOn, now));
      const byName = (name: string) => {
        const normalized = normalizeAccountName(name);
        const found = accounts.find(
          (account) =>
            normalizeAccountName(account.name) === normalized ||
            account.aliases.some((alias) => normalizeAccountName(alias) === normalized)
        );
        if (!found) throw new ConflictError("默认账户必须来自本次启用的账户");
        return found;
      };
      const expense = byName(input.defaultExpenseAccountName);
      const income = byName(input.defaultIncomeAccountName);
      if (expense.currency !== "CNY" || income.currency !== "CNY")
        throw new ConflictError("默认收支账户必须是人民币账户");
      if (input.defaultFeeCategoryId) {
        const category = this.ledger.getCategory(input.defaultFeeCategoryId);
        if (category.kind !== "expense" || category.isArchived)
          throw new ConflictError("手续费分类必须是可用的支出分类");
      }
      this.setSetting("funds.started_on", startedOn, now);
      this.setSetting("funds.default_expense_account_id", expense.id, now);
      this.setSetting("funds.default_income_account_id", income.id, now);
      if (input.defaultFeeCategoryId) this.setSetting("funds.default_fee_category_id", input.defaultFeeCategoryId, now);
      if (requestId) {
        this.setSetting("funds.activation_request_id", requestId, now);
        this.setSetting("funds.activation_request_hash", hashRequest(input), now);
      }
      this.ledger.audit("user", "funds.activate", "funds", "primary", { accountCount: accounts.length });
      return this.summary();
    });
  }

  summary(): FundsSummary {
    const accounts = this.listAccounts();
    const currencyTotals: FundsSummary["currencyTotals"] = {
      CNY: 0,
      USD: 0,
      USDT: 0,
      TWD: 0,
      HKD: 0,
      PHP: 0,
      JPY: 0,
      SGD: 0,
      GBP: 0
    };
    accounts.forEach((account) => {
      currencyTotals[account.currency] += account.balanceMinor;
    });
    return {
      enabled: this.isEnabled(),
      startedOn: this.startedOn(),
      totalMinor: currencyTotals.CNY,
      accountCount: accounts.length,
      defaultExpenseAccountId: this.setting("funds.default_expense_account_id"),
      defaultIncomeAccountId: this.setting("funds.default_income_account_id"),
      defaultFeeCategoryId: this.setting("funds.default_fee_category_id"),
      currencyTotals,
      accounts
    };
  }

  createAccount(rawInput: AccountCreateInput): Account {
    if (!this.isEnabled()) throw new ConflictError("请先完成资金追踪启用向导");
    const input = accountCreateSchema.parse(rawInput);
    return this.savepoint(() => {
      const account = this.insertAccount(input, input.openedOn ?? this.today());
      this.ledger.audit("user", "account.create", "account", account.id);
      return account;
    });
  }

  archiveAccount(id: string, input: { expectedUpdatedAt: string }): Account {
    const account = this.getAccount(id, false);
    if (account.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("账户已经更新，请刷新后重试");
    const summary = this.summary();
    if ([summary.defaultExpenseAccountId, summary.defaultIncomeAccountId].includes(id))
      throw new ConflictError("默认账户不能停用，请先更换默认账户");
    if (account.balanceMinor !== 0) throw new ConflictError("账户余额归零后才能停用");
    const related = this.database
      .prepare(
        `SELECT
      (SELECT COUNT(*) FROM transactions WHERE (account_id = ? OR refund_account_id = ?) AND deleted_at IS NULL) +
      (SELECT COUNT(*) FROM loans WHERE account_id = ? AND deleted_at IS NULL) +
      (SELECT COUNT(*) FROM loan_repayments WHERE account_id = ? AND deleted_at IS NULL) +
      (SELECT COUNT(*) FROM transfers WHERE (from_account_id = ? OR to_account_id = ?) AND deleted_at IS NULL) +
      (SELECT COUNT(*) FROM account_adjustments WHERE account_id = ?) AS count`
      )
      .get(id, id, id, id, id, id, id) as { count: number };
    if (Number(related.count) > 0) throw new ConflictError("账户仍有关联记录，不能停用");
    const now = nextIsoAfter(account.updatedAt);
    this.database.prepare("UPDATE accounts SET is_archived = 1, updated_at = ? WHERE id = ?").run(now, id);
    this.ledger.audit("user", "account.archive", "account", id);
    return this.getAccount(id);
  }

  restoreAccount(id: string, input?: { expectedUpdatedAt?: string }): Account {
    const account = this.getAccount(id);
    if (input?.expectedUpdatedAt && account.updatedAt !== input.expectedUpdatedAt)
      throw new ConflictError("账户已经更新，请刷新后重试");
    if (!account.isArchived) return account;
    this.assertAccountIdentityAvailable(account.name, account.aliases, id);
    const now = nextIsoAfter(account.updatedAt);
    this.database.prepare("UPDATE accounts SET is_archived = 0, updated_at = ? WHERE id = ?").run(now, id);
    this.ledger.audit("user", "account.restore", "account", id);
    return this.getAccount(id);
  }

  restoreHistoricalAccount(id: string): Account {
    const account = this.getAccount(id);
    if (!account.isArchived) return account;
    return this.restoreAccount(id, { expectedUpdatedAt: account.updatedAt });
  }

  deleteUnusedAccount(id: string, input: { expectedUpdatedAt: string }): void {
    this.savepoint(() => {
      const account = this.getAccount(id);
      if (account.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("账户已经更新，请刷新后重试");
      if (
        [this.setting("funds.default_expense_account_id"), this.setting("funds.default_income_account_id")].includes(id)
      )
        throw new ConflictError("默认账户不能删除");
      if (!this.isAccountUnused(id)) throw new ConflictError("只有未产生任何资金记录或业务引用的账户才能删除");
      this.database
        .prepare(
          `UPDATE openclaw_operations SET undoable = 0
        WHERE entity_type = 'account' AND entity_id = ? AND status = 'applied'`
        )
        .run(id);
      this.database.prepare("DELETE FROM accounts WHERE id = ?").run(id);
      this.ledger.audit("user", "account.delete", "account", id);
    });
  }

  resolveAccountId(value: string): string {
    const normalized = normalizeAccountName(value);
    const rows = this.database
      .prepare(
        `SELECT a.id FROM accounts a WHERE a.is_archived = 0 AND a.normalized_name = ?
      UNION
      SELECT a.id FROM account_aliases x JOIN accounts a ON a.id = x.account_id
      WHERE a.is_archived = 0 AND x.normalized_alias = ?`
      )
      .all(normalized, normalized) as unknown as Array<{ id: string }>;
    if (rows.length === 0) throw new NotFoundError("没有找到这个资金账户");
    if (rows.length > 1) throw new ConflictError("账户名称或别名存在歧义，请提供账户 ID");
    return rows[0]!.id;
  }

  protected activeAccount(id: string): Account {
    const account = this.getAccount(id, false);
    if (account.isArchived) throw new ConflictError("停用的账户不能用于新的资金变化");
    return account;
  }
}
