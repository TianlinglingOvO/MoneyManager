import { randomUUID } from "node:crypto";
import type { MatterCurrency, Subscription, SubscriptionPayment, SubscriptionSummary } from "../../shared/types";
import {
  matterQuerySchema,
  subscriptionInputSchema,
  subscriptionPatchSchema,
  subscriptionPaymentInputSchema,
  subscriptionPaymentPatchSchema
} from "../../shared/schemas";
import { addBillingPeriod } from "../../shared/billing";
import { ConflictError, NotFoundError } from "../errors";
import { minorToDecimal, toCsv } from "../csv";
import {
  mapLink,
  type MatterQuery,
  type SubscriptionInput,
  type SubscriptionPatch,
  type PaymentInput,
  type PaymentPatch,
  type Actor,
  type IdempotencyOptions,
  type SqlValue,
  type SubscriptionRow,
  type PaymentRow
} from "./base";
import { LoanMatters } from "./loans";

/** Subscriptions and their payments. Only a recorded payment advances the billing date. */
export abstract class SubscriptionMatters extends LoanMatters {
  protected paymentFromRow(row: PaymentRow): SubscriptionPayment {
    const linked = row.ledger_link_mode === "create" ? this.linkedTransactionDetails(row.ledger_transaction_id) : null;
    const actualCnyAmountMinor = linked?.amountMinor ?? null;
    return {
      id: row.id,
      subscriptionId: row.subscription_id,
      amountMinor: Number(row.amount_minor),
      currency: row.currency,
      localDate: row.local_date,
      paidDate: row.local_date,
      note: row.note,
      paymentType: row.payment_type,
      ledgerLink: mapLink(
        row.ledger_link_mode,
        row.ledger_transaction_id,
        actualCnyAmountMinor,
        "CNY",
        linked?.accountAmountMinor ?? null
      ),
      actualCnyAmountMinor,
      nextBillingDateBefore: row.next_billing_date_before,
      nextBillingDateAfter: row.next_billing_date_after,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      refundedAt: row.refunded_at
    };
  }

  protected linkedTransactionDetails(
    transactionId: string | null
  ): { amountMinor: number; accountAmountMinor: number | null } | null {
    if (!transactionId) return null;
    const row = this.database
      .prepare("SELECT amount_minor, account_amount_minor FROM transactions WHERE id = ?")
      .get(transactionId) as
      | {
          amount_minor: number;
          account_amount_minor: number | null;
        }
      | undefined;
    return row
      ? {
          amountMinor: Number(row.amount_minor),
          accountAmountMinor: row.account_amount_minor == null ? null : Number(row.account_amount_minor)
        }
      : null;
  }

  protected subscriptionState(row: SubscriptionRow, today = this.today()): Subscription["renewalState"] {
    if (row.status === "paused") return "paused";
    if (row.status === "cancelled") return "cancelled";
    if (!row.next_billing_date) return "active";
    if (row.next_billing_date < today) return "overdue";
    const due = new Date(`${today}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() + Number(row.reminder_days));
    return row.next_billing_date <= due.toISOString().slice(0, 10) ? "due" : "upcoming";
  }

  protected subscriptionFromRow(row: SubscriptionRow, includeDeleted = false, today?: string): Subscription {
    const deleted = includeDeleted ? "" : " AND deleted_at IS NULL";
    const payments = this.database
      .prepare(
        `SELECT * FROM subscription_payments WHERE subscription_id = ?${deleted} ORDER BY local_date DESC, created_at DESC`
      )
      .all(row.id) as unknown as PaymentRow[];
    const mappedPayments = payments.map((payment) => this.paymentFromRow(payment));
    const activePayments = mappedPayments.filter((payment) => !payment.deletedAt && !payment.refundedAt);
    const last = activePayments[0]?.localDate ?? null;
    const renewalState = this.subscriptionState(row, today);
    return {
      id: row.id,
      name: row.name,
      plan: row.plan,
      startDate: row.start_date,
      recurringAmountMinor: Number(row.recurring_amount_minor),
      currency: row.currency,
      cycle: row.cycle,
      customDays: row.custom_days == null ? null : Number(row.custom_days),
      nextBillingDate: row.next_billing_date ?? row.start_date,
      nextRenewalDate: row.next_billing_date ?? row.start_date,
      reminderDays: Number(row.reminder_days),
      status: row.status,
      website: row.website,
      url: row.website,
      note: row.note,
      lastPaymentDate: last,
      lastPayment: activePayments[0] ?? null,
      priceMinor: Number(row.recurring_amount_minor),
      initialPriceMinor: mappedPayments.find((payment) => payment.paymentType === "initial")?.amountMinor ?? null,
      cycleDays: row.custom_days == null ? null : Number(row.custom_days),
      renewalState,
      payments: mappedPayments,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at
    };
  }

  listSubscriptions(
    rawQuery: Partial<MatterQuery> & { subscriptionStatus?: "active" | "paused" | "cancelled" } = {},
    today = this.today()
  ): { items: Subscription[]; total: number; page: number; pageSize: number } {
    const query = matterQuerySchema.parse(rawQuery);
    this.purgeExpiredTrash();
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (query.status === "active") clauses.push("s.deleted_at IS NULL");
    if (query.status === "trash") clauses.push("s.deleted_at IS NOT NULL");
    if (rawQuery.subscriptionStatus) {
      clauses.push("s.status = ?");
      values.push(rawQuery.subscriptionStatus);
    }
    if (query.search) {
      clauses.push(
        "(s.name LIKE ? ESCAPE '\\' OR COALESCE(s.plan, '') LIKE ? ESCAPE '\\' OR COALESCE(s.note, '') LIKE ? ESCAPE '\\')"
      );
      const term = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      values.push(term, term, term);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const count = this.database.prepare(`SELECT COUNT(*) AS count FROM subscriptions s ${where}`).get(...values) as {
      count: number;
    };
    const rows = this.database
      .prepare(
        `SELECT s.* FROM subscriptions s ${where}
      ORDER BY CASE WHEN s.status = 'active' AND s.next_billing_date <= ? THEN 0 ELSE 1 END, s.next_billing_date, s.name LIMIT ? OFFSET ?`
      )
      .all(...values, today, query.pageSize, (query.page - 1) * query.pageSize) as unknown as SubscriptionRow[];
    return {
      items: rows.map((row) => this.subscriptionFromRow(row, query.status !== "active", today)),
      total: Number(count.count),
      page: query.page,
      pageSize: query.pageSize
    };
  }

  getSubscription(id: string, includeDeleted = true, today = this.today()): Subscription {
    const deleted = includeDeleted ? "" : " AND s.deleted_at IS NULL";
    const row = this.database.prepare(`SELECT s.* FROM subscriptions s WHERE s.id = ?${deleted}`).get(id) as unknown as
      SubscriptionRow | undefined;
    if (!row) throw new NotFoundError("订阅不存在");
    return this.subscriptionFromRow(row, includeDeleted, today);
  }

  createSubscription(rawInput: SubscriptionInput, options: IdempotencyOptions = {}): Subscription {
    const input = subscriptionInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "subscription.create", input, () => {
      const now = new Date().toISOString();
      const id = randomUUID();
      const nextDate =
        input.nextBillingDate ??
        addBillingPeriod(input.startDate, input.cycle, input.customDays ?? null, Number(input.startDate.slice(8, 10)));
      const initial = input.initialPayment;
      if (initial && initial.currency !== input.currency) throw new ConflictError("首笔付款币种必须与订阅一致");
      this.database
        .prepare(
          `INSERT INTO subscriptions(id, name, plan, start_date, recurring_amount_minor, currency, cycle, custom_days, next_billing_date, reminder_days, status, website, note, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, NULL)`
        )
        .run(
          id,
          input.name,
          input.plan?.trim() || null,
          input.startDate,
          input.recurringAmountMinor,
          input.currency,
          input.cycle,
          input.customDays ?? null,
          nextDate,
          input.reminderDays,
          input.website || null,
          input.note?.trim() || null,
          now,
          now
        );
      if (initial) {
        this.createPaymentInternal(id, initial, options.actor ?? "user");
        if (input.nextBillingDate)
          this.database
            .prepare("UPDATE subscriptions SET next_billing_date = ?, updated_at = ? WHERE id = ?")
            .run(input.nextBillingDate, now, id);
      }
      this.audit(options.actor ?? "user", "subscription.create", "subscription", id, [
        "name",
        "plan",
        "startDate",
        "recurringAmountMinor",
        "currency",
        "cycle",
        "nextBillingDate"
      ]);
      return this.getSubscription(id);
    });
  }

  updateSubscription(id: string, rawPatch: SubscriptionPatch, options: IdempotencyOptions = {}): Subscription {
    const input = subscriptionPatchSchema.parse(rawPatch);
    const current = this.getSubscription(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    return this.executeIdempotent(options, "subscription.update", { id, input }, () => {
      const cycle = input.cycle ?? current.cycle;
      const customDays = input.customDays === undefined ? current.customDays : input.customDays;
      if (cycle === "custom" && !customDays) throw new ConflictError("自定义周期需要填写天数");
      if (cycle !== "custom" && customDays) throw new ConflictError("月度或年度周期不需要自定义天数");
      if (input.currency && input.currency !== current.currency && current.payments.length > 0) {
        throw new ConflictError("已有付款记录的订阅不能更换币种");
      }
      const now = new Date().toISOString();
      this.database
        .prepare(
          `UPDATE subscriptions SET name = ?, plan = ?, start_date = ?, recurring_amount_minor = ?, currency = ?, cycle = ?, custom_days = ?, next_billing_date = ?, reminder_days = ?, status = ?, website = ?, note = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`
        )
        .run(
          input.name ?? current.name,
          input.plan === undefined ? current.plan : input.plan?.trim() || null,
          input.startDate ?? current.startDate,
          input.recurringAmountMinor ?? current.recurringAmountMinor,
          input.currency ?? current.currency,
          cycle,
          customDays ?? null,
          input.nextBillingDate === undefined ? current.nextBillingDate : input.nextBillingDate,
          input.reminderDays ?? current.reminderDays,
          input.status ?? current.status,
          input.website === undefined ? current.website : input.website || null,
          input.note === undefined ? current.note : input.note?.trim() || null,
          now,
          id
        );
      this.audit(
        options.actor ?? "user",
        "subscription.update",
        "subscription",
        id,
        Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      );
      return this.getSubscription(id);
    });
  }

  deleteSubscription(id: string, options: IdempotencyOptions = {}, expectedUpdatedAt?: string): Subscription {
    const current = this.getSubscription(id, false);
    this.assertExpected(current.updatedAt, expectedUpdatedAt);
    return this.executeIdempotent(options, "subscription.delete", { id, expectedUpdatedAt }, () => {
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE subscriptions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
        .run(now, now, id);
      this.audit(options.actor ?? "user", "subscription.delete", "subscription", id);
      return this.getSubscription(id);
    });
  }

  restoreSubscription(id: string, options: IdempotencyOptions = {}): Subscription {
    return this.executeIdempotent(options, "subscription.restore", { id }, () => {
      const current = this.getSubscription(id, true);
      if (!current.deletedAt) return current;
      const now = new Date().toISOString();
      this.database.prepare("UPDATE subscriptions SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
      this.audit(options.actor ?? "user", "subscription.restore", "subscription", id);
      return this.getSubscription(id);
    });
  }

  protected createPaymentInternal(
    subscriptionId: string,
    input: PaymentInput | (PaymentInput & { currency: MatterCurrency }),
    actor: Actor
  ): SubscriptionPayment {
    const subscription = this.getSubscription(subscriptionId, false);
    if (input.currency !== subscription.currency) throw new ConflictError("付款币种必须与订阅一致");
    const trackingStarted = this.funds?.startedOn();
    if (
      trackingStarted &&
      input.localDate >= trackingStarted &&
      (!input.ledgerLink || input.ledgerLink.mode === "none")
    ) {
      throw new ConflictError("资金追踪启用后的订阅付款必须选择支出分类和支付账户");
    }
    const link = this.getLedgerLinkTransaction(
      input.ledgerLink,
      "expense",
      input.amountMinor,
      input.currency,
      input.localDate
    );
    if (
      trackingStarted &&
      input.localDate >= trackingStarted &&
      link.transactionId &&
      !this.ledger.getTransaction(link.transactionId, false).accountId
    ) {
      throw new ConflictError("订阅付款关联的支出账目缺少资金账户");
    }
    const now = new Date().toISOString();
    const id = randomUUID();
    const beforeDate = subscription.nextBillingDate;
    const anchorDate = beforeDate ?? subscription.startDate ?? this.today();
    const afterDate =
      input.paymentType === "renewal"
        ? addBillingPeriod(
            anchorDate,
            subscription.cycle,
            subscription.customDays,
            Number(subscription.startDate.slice(8, 10))
          )
        : beforeDate;
    this.database
      .prepare(
        `INSERT INTO subscription_payments(id, subscription_id, amount_minor, currency, local_date, note, payment_type, ledger_link_mode, ledger_transaction_id, next_billing_date_before, next_billing_date_after, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        id,
        subscriptionId,
        input.amountMinor,
        input.currency,
        input.localDate,
        input.note?.trim() || null,
        input.paymentType,
        link.mode,
        link.transactionId,
        beforeDate,
        afterDate,
        now,
        now
      );
    if (afterDate !== beforeDate)
      this.database
        .prepare("UPDATE subscriptions SET next_billing_date = ?, updated_at = ? WHERE id = ?")
        .run(afterDate, now, subscriptionId);
    this.audit(actor, "subscription.payment.create", "subscription_payment", id, [
      "amountMinor",
      "currency",
      "localDate",
      "paymentType",
      "ledgerLink"
    ]);
    return this.getPayment(id);
  }

  createPayment(subscriptionId: string, rawInput: PaymentInput, options: IdempotencyOptions = {}): SubscriptionPayment {
    const input = subscriptionPaymentInputSchema.parse(rawInput);
    return this.executeIdempotent(options, "subscription.payment.create", { subscriptionId, input }, () =>
      this.createPaymentInternal(subscriptionId, input, options.actor ?? "user")
    );
  }

  listPayments(subscriptionId: string, includeDeleted = false): SubscriptionPayment[] {
    return this.getSubscription(subscriptionId, includeDeleted).payments;
  }

  getPayment(id: string, includeDeleted = true): SubscriptionPayment {
    const deleted = includeDeleted ? "" : " AND deleted_at IS NULL";
    const row = this.database
      .prepare(`SELECT * FROM subscription_payments WHERE id = ?${deleted}`)
      .get(id) as unknown as PaymentRow | undefined;
    if (!row) throw new NotFoundError("订阅付款记录不存在");
    return this.paymentFromRow(row);
  }

  getPaymentByTransactionId(transactionId: string): SubscriptionPayment | null {
    const row = this.database
      .prepare(
        `SELECT * FROM subscription_payments
      WHERE ledger_transaction_id = ? AND deleted_at IS NULL`
      )
      .get(transactionId) as unknown as PaymentRow | undefined;
    return row ? this.paymentFromRow(row) : null;
  }

  updatePayment(id: string, rawPatch: PaymentPatch, options: IdempotencyOptions = {}): SubscriptionPayment {
    const input = subscriptionPaymentPatchSchema.parse(rawPatch);
    const current = this.getPayment(id, false);
    this.assertExpected(current.updatedAt, input.expectedUpdatedAt);
    return this.executeIdempotent(options, "subscription.payment.update", { id, input }, () => {
      const subscription = this.getSubscription(current.subscriptionId, false);
      const currency = input.currency ?? current.currency;
      if (currency !== subscription.currency) throw new ConflictError("付款币种必须与订阅一致");
      if (current.ledgerLink.mode === "create" && current.ledgerLink.transactionId) {
        const linked = this.ledger.getTransaction(current.ledgerLink.transactionId, false);
        const changes: Record<string, unknown> = {};
        if (input.localDate !== undefined) changes.localDate = input.localDate;
        if (currency === "CNY" && input.amountMinor !== undefined) changes.amountMinor = input.amountMinor;
        if (Object.keys(changes).length > 0) {
          this.ledger.updateTransaction(linked.id, changes, options.actor === "openclaw" ? "openclaw" : "user");
        }
      }
      const now = new Date().toISOString();
      this.database
        .prepare(
          "UPDATE subscription_payments SET amount_minor = ?, currency = ?, local_date = ?, note = ?, payment_type = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
        )
        .run(
          input.amountMinor ?? current.amountMinor,
          currency,
          input.localDate ?? current.localDate,
          input.note === undefined ? current.note : input.note?.trim() || null,
          input.paymentType ?? current.paymentType,
          now,
          id
        );
      this.database.prepare("UPDATE subscriptions SET updated_at = ? WHERE id = ?").run(now, subscription.id);
      this.audit(
        options.actor ?? "user",
        "subscription.payment.update",
        "subscription_payment",
        id,
        Object.keys(input).filter((key) => key !== "expectedUpdatedAt")
      );
      return this.getPayment(id);
    });
  }

  deletePayment(id: string, options: IdempotencyOptions = {}, expectedUpdatedAt?: string): SubscriptionPayment {
    const current = this.getPayment(id, false);
    this.assertExpected(current.updatedAt, expectedUpdatedAt);
    return this.executeIdempotent(options, "subscription.payment.delete", { id, expectedUpdatedAt }, () => {
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE subscription_payments SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
        .run(now, now, id);
      const subscription = this.getSubscription(current.subscriptionId, false);
      if (current.ledgerLink.mode === "create" && current.ledgerLink.transactionId) {
        const transaction = this.ledger.getTransaction(current.ledgerLink.transactionId, false);
        this.ledger.softDeleteTransaction(transaction.id, options.actor === "openclaw" ? "openclaw" : "user");
      }
      const shouldRewind = Boolean(
        current.nextBillingDateBefore &&
        current.nextBillingDateAfter &&
        subscription.nextBillingDate === current.nextBillingDateAfter &&
        current.nextBillingDateBefore !== current.nextBillingDateAfter
      );
      this.database
        .prepare("UPDATE subscriptions SET next_billing_date = ?, updated_at = ? WHERE id = ?")
        .run(
          shouldRewind ? (current.nextBillingDateBefore ?? subscription.nextBillingDate) : subscription.nextBillingDate,
          now,
          current.subscriptionId
        );
      this.audit(options.actor ?? "user", "subscription.payment.delete", "subscription_payment", id);
      return this.getPayment(id);
    });
  }

  restorePayment(id: string, options: IdempotencyOptions = {}): SubscriptionPayment {
    return this.executeIdempotent(options, "subscription.payment.restore", { id }, () => {
      const current = this.getPayment(id, true);
      if (!current.deletedAt) return current;
      const subscription = this.getSubscription(current.subscriptionId, false);
      const now = new Date().toISOString();
      this.database
        .prepare("UPDATE subscription_payments SET deleted_at = NULL, updated_at = ? WHERE id = ?")
        .run(now, id);
      const shouldAdvance = Boolean(
        current.nextBillingDateBefore &&
        current.nextBillingDateAfter &&
        subscription.nextBillingDate === current.nextBillingDateBefore &&
        current.nextBillingDateBefore !== current.nextBillingDateAfter
      );
      if (current.ledgerLink.mode === "create" && current.ledgerLink.transactionId) {
        const transaction = this.ledger.getTransaction(current.ledgerLink.transactionId, true);
        if (transaction.deletedAt)
          this.ledger.restoreTransaction(transaction.id, options.actor === "openclaw" ? "openclaw" : "user");
      }
      this.database
        .prepare("UPDATE subscriptions SET next_billing_date = ?, updated_at = ? WHERE id = ?")
        .run(
          shouldAdvance ? (current.nextBillingDateAfter ?? subscription.nextBillingDate) : subscription.nextBillingDate,
          now,
          subscription.id
        );
      this.audit(options.actor ?? "user", "subscription.payment.restore", "subscription_payment", id);
      return this.getPayment(id);
    });
  }

  subscriptionSummary(today = this.today()): SubscriptionSummary {
    const list = this.allPages((page) => this.listSubscriptions({ page, pageSize: 100, status: "active" }, today));
    const dueItems = list.filter((item) => item.renewalState === "due" || item.renewalState === "overdue");
    const upcoming = list.filter((item) => item.renewalState === "upcoming").slice(0, 10);
    const running = list.filter((item) => item.status !== "paused" && item.status !== "cancelled");
    const supportedMatterCurrencies: ReadonlyArray<MatterCurrency> = [
      "CNY",
      "USD",
      "TWD",
      "HKD",
      "PHP",
      "JPY",
      "SGD",
      "GBP"
    ];
    const currencies = supportedMatterCurrencies
      .map((currency) => ({
        currency,
        amountMinor: running
          .filter((item) => item.currency === currency)
          .reduce((sum, item) => sum + item.recurringAmountMinor, 0)
      }))
      .filter((item) => item.amountMinor > 0);
    // Yearly plans count 1/12 per month and custom cycles scale to a 30-day month, so the total reads as a monthly cost.
    const monthlyCost = (item: Subscription) =>
      item.cycle === "year"
        ? item.recurringAmountMinor / 12
        : item.cycle === "custom"
          ? (item.recurringAmountMinor * 30) / Math.max(1, item.customDays ?? 30)
          : item.recurringAmountMinor;
    const monthlyEquivalent = supportedMatterCurrencies
      .map((currency) => ({
        currency,
        amountMinor: Math.round(
          running.filter((item) => item.currency === currency).reduce((sum, item) => sum + monthlyCost(item), 0)
        )
      }))
      .filter((item) => item.amountMinor > 0);
    const confirmCount = dueItems.filter(
      (item) => item.nextBillingDate !== null && item.nextBillingDate <= today
    ).length;
    return {
      activeCount: running.length,
      attentionCount: dueItems.length,
      dueCount: dueItems.length,
      confirmCount,
      upcomingCount: upcoming.length,
      upcoming: [...dueItems.slice(0, 10), ...upcoming].slice(0, 10),
      currencies,
      monthlyEquivalent
    };
  }

  exportSubscriptionsCsv(): string {
    const rows: unknown[][] = [
      ["订阅名称", "套餐", "币种", "常规金额", "周期", "下次续费", "状态", "付款日期", "付款金额", "付款类型"]
    ];
    for (const subscription of this.allPages((page) =>
      this.listSubscriptions({ status: "all", page, pageSize: 100 })
    )) {
      if (subscription.payments.length === 0)
        rows.push([
          subscription.name,
          subscription.plan,
          subscription.currency,
          minorToDecimal(subscription.recurringAmountMinor),
          subscription.cycle,
          subscription.nextBillingDate,
          subscription.status,
          "",
          "",
          ""
        ]);
      else
        for (const payment of subscription.payments)
          rows.push([
            subscription.name,
            subscription.plan,
            payment.currency,
            minorToDecimal(subscription.recurringAmountMinor),
            subscription.cycle,
            subscription.nextBillingDate,
            subscription.status,
            payment.localDate,
            minorToDecimal(payment.amountMinor),
            payment.paymentType
          ]);
    }
    return toCsv(rows);
  }
}
