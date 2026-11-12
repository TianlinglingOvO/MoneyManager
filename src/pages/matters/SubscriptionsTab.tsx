import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Clock3,
  ExternalLink,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Trash2
} from "lucide-react";
import type { LedgerLinkMode, MatterCurrency, Subscription, SubscriptionPayment } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { offerUndo, useToast } from "../../toast-context";
import { amountInputValue, parseAmountMinor } from "../../utils";
import { amountText, dateLabel, daysUntil, FundsAccountField, LedgerLinkFields, listOf } from "./shared";

function subscriptionDateHint(subscription: Subscription, today: string): string {
  const renewalDate = subscription.nextBillingDate ?? today;
  const days = daysUntil(renewalDate, today);
  if (subscription.status === "cancelled") return "已取消";
  if (subscription.status === "paused") return "已暂停";
  if (days < 0 || subscription.renewalState === "overdue") return `已到期 ${Math.abs(days)} 天`;
  if (days === 0) return "今天续费";
  if (days <= subscription.reminderDays) return `${days} 天后续费`;
  return `${dateLabel(renewalDate)} 续费`;
}

function nextDate(subscription: Subscription, today: string): string {
  const base = subscription.nextBillingDate ?? today;
  const [year, month, day] = base.split("-").map(Number);
  if (subscription.cycle === "custom") {
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + (subscription.customDays ?? 30));
    return date.toISOString().slice(0, 10);
  }
  const monthOffset = subscription.cycle === "year" ? 12 : 1;
  const targetMonth = month - 1 + monthOffset;
  const targetYear = year + Math.floor(targetMonth / 12);
  const targetMonthIndex = ((targetMonth % 12) + 12) % 12;
  const anchorDay = Number(subscription.startDate.slice(8, 10));
  const lastDay = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const targetDay = Math.min(anchorDay, lastDay);
  return `${targetYear.toString().padStart(4, "0")}-${(targetMonthIndex + 1).toString().padStart(2, "0")}-${targetDay.toString().padStart(2, "0")}`;
}

function SubscriptionForm({
  open,
  onClose,
  editing,
  today
}: {
  open: boolean;
  onClose: () => void;
  editing?: Subscription;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(editing?.name ?? "");
  const [plan, setPlan] = useState(editing?.plan ?? "");
  const [price, setPrice] = useState(editing ? amountInputValue(editing.recurringAmountMinor) : "");
  const [initialPrice, setInitialPrice] = useState("");
  const [initialActualCny, setInitialActualCny] = useState("");
  const [initialAccountAmount, setInitialAccountAmount] = useState("");
  const [initialCategory, setInitialCategory] = useState("");
  const [initialAccountId, setInitialAccountId] = useState("");
  const [currency, setCurrency] = useState<MatterCurrency>(editing?.currency ?? "USD");
  const [cycle, setCycle] = useState<"month" | "year" | "custom">(editing?.cycle ?? "month");
  const [cycleDays, setCycleDays] = useState(editing?.customDays?.toString() ?? "30");
  const [startDate, setStartDate] = useState(editing?.startDate ?? today);
  const [nextRenewalDate, setNextRenewalDate] = useState(editing?.nextBillingDate ?? today);
  const [reminderDays, setReminderDays] = useState(editing?.reminderDays?.toString() ?? "3");
  const [url, setUrl] = useState(editing?.website ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const [error, setError] = useState("");
  const funds = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary });
  const expenseCategories = useQuery({
    queryKey: ["categories", "expense", false],
    queryFn: () => api.categories("expense", false)
  });
  const initialPaymentMinor = parseAmountMinor(initialPrice);
  const initialFundsRequired = Boolean(
    initialPaymentMinor && funds.data?.enabled && funds.data.startedOn && startDate >= funds.data.startedOn
  );
  const selectedInitialAccountId = initialAccountId || funds.data?.defaultExpenseAccountId || "";
  const selectedInitialAccount = funds.data?.accounts.find((account) => account.id === selectedInitialAccountId);
  const save = useMutation({
    mutationFn: () => {
      const priceMinor = parseAmountMinor(price);
      if (!name.trim()) throw new Error("请填写订阅名称");
      if (!priceMinor) throw new Error("请填写有效的常规续费价格");
      const parsedReminderDays = reminderDays.trim() === "" ? 3 : Number(reminderDays);
      const base = {
        name: name.trim(),
        plan: plan.trim() || null,
        recurringAmountMinor: priceMinor,
        currency,
        cycle,
        customDays: cycle === "custom" ? Number(cycleDays) : null,
        startDate,
        nextBillingDate: nextRenewalDate,
        reminderDays: parsedReminderDays,
        website: url.trim() || null,
        note: note.trim() || null
      };
      if (editing) return api.updateSubscription(editing.id, { ...base, expectedUpdatedAt: editing.updatedAt });
      const firstPayment = parseAmountMinor(initialPrice);
      if (initialFundsRequired && !initialCategory) throw new Error("请选择首期订阅支出分类");
      if (initialFundsRequired && !selectedInitialAccount) throw new Error("请选择首期扣款账户");
      const initialLedgerAmount = currency === "USD" ? parseAmountMinor(initialActualCny) : firstPayment;
      if (initialFundsRequired && !initialLedgerAmount) throw new Error("请填写首期实际人民币扣款金额");
      const initialAccountAmountMinor =
        selectedInitialAccount?.currency === "CNY"
          ? undefined
          : selectedInitialAccount?.currency === "USD" && currency === "USD"
            ? firstPayment
            : parseAmountMinor(initialAccountAmount);
      if (initialFundsRequired && selectedInitialAccount?.currency !== "CNY" && !initialAccountAmountMinor)
        throw new Error(`请填写首期实际扣款 ${selectedInitialAccount?.currency ?? "外币"}`);
      const ledgerLink = initialFundsRequired
        ? {
            mode: "create",
            categoryId: initialCategory,
            ledgerAmountMinor: initialLedgerAmount!,
            accountId: selectedInitialAccountId,
            accountAmountMinor: initialAccountAmountMinor
          }
        : undefined;
      return api.createSubscription({
        ...base,
        initialPayment: firstPayment
          ? { amountMinor: firstPayment, currency, localDate: startDate, paymentType: "initial", ledgerLink }
          : undefined
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const dirty = useDirtyCheck({
    name,
    plan,
    price,
    initialPrice,
    initialActualCny,
    initialAccountAmount,
    initialCategory,
    initialAccountId,
    currency,
    cycle,
    cycleDays,
    startDate,
    nextRenewalDate,
    reminderDays,
    url,
    note
  });
  return (
    <BottomSheet
      open={open}
      title={editing ? "编辑订阅" : "添加订阅"}
      closeLabel={editing ? "关闭编辑订阅" : "关闭添加订阅"}
      onClose={onClose}
      dirty={dirty}
      discardDescription="订阅修改还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="matter-sheet"
      footer={
        <button
          className="primary-button matter-submit"
          form="subscription-form"
          disabled={save.isPending}
          type="submit"
        >
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}
          {editing ? "保存修改" : "保存订阅"}
        </button>
      }
    >
      <form
        id="subscription-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">记下价格、续费日期和首月优惠，之后只需确认每次是否真的续费。</p>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>订阅名称</span>
            <input
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="OpenAI、opencode…"
            />
          </label>
          <label className="matter-field">
            <span>
              套餐 <small>选填</small>
            </span>
            <input value={plan} onChange={(event) => setPlan(event.target.value)} placeholder="Pro" />
          </label>
        </div>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>常规续费价格</span>
            <input
              required
              inputMode="decimal"
              value={price}
              onChange={(event) => setPrice(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder="10.00"
            />
          </label>
          <label className="matter-field">
            <span>币种</span>
            <select
              value={currency}
              onChange={(event) => {
                setCurrency(event.target.value as MatterCurrency);
                setInitialActualCny("");
                setInitialAccountAmount("");
              }}
            >
              <option value="USD">USD 美元</option>
              <option value="CNY">CNY 人民币</option>
            </select>
          </label>
        </div>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>
              首期价格 <small>选填</small>
            </span>
            <input
              inputMode="decimal"
              value={initialPrice}
              onChange={(event) => setInitialPrice(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder={currency === "USD" ? "5.00" : ""}
            />
          </label>
          <label className="matter-field">
            <span>提醒提前天数</span>
            <input
              type="number"
              min="0"
              max="60"
              value={reminderDays}
              onChange={(event) => setReminderDays(event.target.value)}
            />
          </label>
        </div>
        {initialFundsRequired && (
          <>
            <div className="matter-form-grid">
              {currency === "USD" && (
                <label className="matter-field">
                  <span>首期实际扣款人民币</span>
                  <input
                    required
                    inputMode="decimal"
                    value={initialActualCny}
                    onChange={(event) => setInitialActualCny(event.target.value.replace(/[^\d.]/g, ""))}
                    placeholder="例如 36.00"
                  />
                </label>
              )}
              <label className="matter-field">
                <span>首期支出分类</span>
                <select required value={initialCategory} onChange={(event) => setInitialCategory(event.target.value)}>
                  <option value="">选择分类</option>
                  {(expenseCategories.data ?? []).map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.icon} {category.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <FundsAccountField
              accounts={funds.data?.accounts ?? []}
              value={selectedInitialAccountId}
              onChange={(value) => {
                setInitialAccountId(value);
                setInitialAccountAmount("");
              }}
              label="首期扣款账户"
            />
            {selectedInitialAccount &&
              selectedInitialAccount.currency !== "CNY" &&
              (selectedInitialAccount.currency === "USD" && currency === "USD" ? (
                <label className="matter-field">
                  <span>
                    首期实际扣款 USD <small>与首期价格一致</small>
                  </span>
                  <input readOnly value={initialPrice} />
                </label>
              ) : (
                <label className="matter-field">
                  <span>
                    首期实际扣款 {selectedInitialAccount.currency} <small>必填</small>
                  </span>
                  <input
                    required
                    inputMode="decimal"
                    value={initialAccountAmount}
                    onChange={(event) => setInitialAccountAmount(event.target.value.replace(/[^\d.]/g, ""))}
                    placeholder="0.00"
                  />
                </label>
              ))}
          </>
        )}
        <div className="matter-field">
          <span>续费周期</span>
          <div className="matter-cycle-buttons">
            <button type="button" className={cycle === "month" ? "is-active" : ""} onClick={() => setCycle("month")}>
              每月
            </button>
            <button type="button" className={cycle === "year" ? "is-active" : ""} onClick={() => setCycle("year")}>
              每年
            </button>
            <button type="button" className={cycle === "custom" ? "is-active" : ""} onClick={() => setCycle("custom")}>
              自定义
            </button>
          </div>
        </div>
        {cycle === "custom" && (
          <label className="matter-field">
            <span>每隔多少天</span>
            <input type="number" min="1" value={cycleDays} onChange={(event) => setCycleDays(event.target.value)} />
          </label>
        )}
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>开始日期</span>
            <input required type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
          </label>
          <label className="matter-field">
            <span>下次续费日期</span>
            <input
              required
              type="date"
              value={nextRenewalDate}
              onChange={(event) => setNextRenewalDate(event.target.value)}
            />
          </label>
        </div>
        <label className="matter-field">
          <span>
            网址 <small>选填</small>
          </span>
          <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://…" />
        </label>
        <label className="matter-field">
          <span>
            备注 <small>选填</small>
          </span>
          <textarea
            maxLength={240}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="首月优惠、付款方式等"
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </BottomSheet>
  );
}

function PaymentForm({
  open,
  onClose,
  subscription,
  today
}: {
  open: boolean;
  onClose: () => void;
  subscription?: Subscription;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(subscription?.priceMinor ? amountInputValue(subscription.priceMinor) : "");
  const [currency, setCurrency] = useState<MatterCurrency>(subscription?.currency ?? "USD");
  const [paidDate, setPaidDate] = useState(today);
  const [nextRenewalDate] = useState(subscription ? nextDate(subscription, today) : today);
  const [actualCny, setActualCny] = useState("");
  const [accountAmount, setAccountAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const categories = useQuery({
    queryKey: ["categories", "expense", false],
    queryFn: () => api.categories("expense", false)
  });
  const [linkMode, setLinkMode] = useState<LedgerLinkMode>("none");
  const [linkAmount, setLinkAmount] = useState("");
  const [linkCategory, setLinkCategory] = useState("");
  const [accountId, setAccountId] = useState("");
  const funds = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary });
  const fundsRequired = Boolean(funds.data?.enabled && funds.data.startedOn && paidDate >= funds.data.startedOn);
  const selectedAccountId = accountId || funds.data?.defaultExpenseAccountId || "";
  const selectedAccount = funds.data?.accounts.find((account) => account.id === selectedAccountId);
  const save = useMutation({
    mutationFn: () => {
      if (!subscription) throw new Error("没有选择订阅");
      const amountMinor = parseAmountMinor(amount);
      if (!amountMinor) throw new Error("请输入有效付款金额");
      const actualLedgerAmount = currency === "USD" ? parseAmountMinor(actualCny) : amountMinor;
      const accountAmountMinor =
        selectedAccount?.currency === "CNY"
          ? undefined
          : selectedAccount?.currency === "USD" && currency === "USD"
            ? amountMinor
            : parseAmountMinor(accountAmount);
      if ((fundsRequired || linkMode === "create") && !linkCategory) throw new Error("请选择订阅支出的分类");
      if ((fundsRequired || linkMode === "create") && !actualLedgerAmount) throw new Error("请填写实际扣款人民币金额");
      if (fundsRequired && !selectedAccount) throw new Error("请选择订阅扣款账户");
      if (fundsRequired && selectedAccount?.currency !== "CNY" && !accountAmountMinor)
        throw new Error(`请填写实际扣款 ${selectedAccount?.currency ?? "外币"}`);
      const ledgerLink = fundsRequired
        ? {
            mode: "create",
            categoryId: linkCategory,
            ledgerAmountMinor: actualLedgerAmount!,
            accountId: selectedAccountId,
            accountAmountMinor
          }
        : linkMode === "none"
          ? undefined
          : linkMode === "existing"
            ? { mode: "existing", transactionId: linkAmount }
            : { mode: "create", categoryId: linkCategory, ledgerAmountMinor: actualLedgerAmount! };
      return api.createSubscriptionPayment(subscription.id, {
        amountMinor,
        currency,
        localDate: paidDate,
        paymentType: "renewal",
        note: note.trim() || null,
        ledgerLink
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      setNote("");
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const transactions = useQuery({
    queryKey: ["transactions", "matter-link-subscription"],
    queryFn: () => api.transactions({ page: 1, pageSize: 50, deleted: "active", sort: "date", kind: "expense" })
  });
  const dirty = useDirtyCheck({
    amount,
    currency,
    paidDate,
    actualCny,
    accountAmount,
    note,
    linkMode,
    linkAmount,
    linkCategory,
    accountId
  });
  return (
    <BottomSheet
      open={open}
      title="记录一次续费"
      closeLabel="关闭记录续费"
      onClose={onClose}
      dirty={dirty}
      discardDescription="这次续费还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="matter-sheet"
      footer={
        <button
          className="primary-button matter-submit"
          form="subscription-payment-form"
          disabled={save.isPending}
          type="submit"
        >
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}确认已付款
        </button>
      }
    >
      <form
        id="subscription-payment-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">{subscription?.name} · 确认付款后才会更新下一次续费日期。</p>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>本次付款金额</span>
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
            />
          </label>
          <label className="matter-field">
            <span>币种</span>
            <select
              value={currency}
              onChange={(event) => {
                setCurrency(event.target.value as MatterCurrency);
                setActualCny("");
                setAccountAmount("");
              }}
            >
              <option value="USD">USD 美元</option>
              <option value="CNY">CNY 人民币</option>
            </select>
          </label>
        </div>
        {currency === "USD" && (
          <label className="matter-field">
            <span>
              实际扣款人民币 <small>用于账单</small>
            </span>
            <input
              inputMode="decimal"
              value={actualCny}
              onChange={(event) => setActualCny(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder="例如 72.00"
            />
          </label>
        )}
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>付款日期</span>
            <input required type="date" value={paidDate} onChange={(event) => setPaidDate(event.target.value)} />
          </label>
          <label className="matter-field">
            <span>预计下次续费</span>
            <input type="date" value={nextRenewalDate} readOnly />
          </label>
        </div>
        <label className="matter-field">
          <span>
            备注 <small>选填</small>
          </span>
          <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="首月优惠已结束" />
        </label>
        {fundsRequired ? (
          <>
            <label className="matter-field">
              <span>订阅支出分类</span>
              <select required value={linkCategory} onChange={(event) => setLinkCategory(event.target.value)}>
                <option value="">选择分类</option>
                {(categories.data ?? []).map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.icon} {category.name}
                  </option>
                ))}
              </select>
            </label>
            <FundsAccountField
              accounts={funds.data?.accounts ?? []}
              value={selectedAccountId}
              onChange={(value) => {
                setAccountId(value);
                setAccountAmount("");
              }}
              label="订阅扣款账户"
            />
            {selectedAccount &&
              selectedAccount.currency !== "CNY" &&
              (selectedAccount.currency === "USD" && currency === "USD" ? (
                <label className="matter-field">
                  <span>
                    实际扣款 USD <small>与付款金额一致</small>
                  </span>
                  <input readOnly value={amount} />
                </label>
              ) : (
                <label className="matter-field">
                  <span>
                    实际扣款 {selectedAccount.currency} <small>必填</small>
                  </span>
                  <input
                    required
                    inputMode="decimal"
                    value={accountAmount}
                    onChange={(event) => setAccountAmount(event.target.value.replace(/[^\d.]/g, ""))}
                    placeholder="0.00"
                  />
                </label>
              ))}
          </>
        ) : (
          <LedgerLinkFields
            mode={linkMode}
            setMode={setLinkMode}
            kind="expense"
            setKind={() => undefined}
            amount={linkAmount || actualCny}
            setAmount={setLinkAmount}
            categoryId={linkCategory}
            setCategoryId={setLinkCategory}
            date={paidDate}
            setDate={setPaidDate}
            transactions={transactions.data?.items ?? []}
            categories={categories.data ?? []}
            currency={currency}
          />
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </BottomSheet>
  );
}

/** Only a renewal whose date has arrived needs confirming; inside the reminder window it is merely coming up. */
function subscriptionNeedsConfirmation(subscription: Subscription, today: string): boolean {
  return (
    subscription.status === "active" && Boolean(subscription.nextBillingDate && subscription.nextBillingDate <= today)
  );
}

function subscriptionIsDueSoon(subscription: Subscription, today: string): boolean {
  if (subscription.status !== "active") return false;
  return (
    subscription.renewalState === "due" ||
    subscription.renewalState === "overdue" ||
    (subscription.nextBillingDate ? daysUntil(subscription.nextBillingDate, today) <= subscription.reminderDays : false)
  );
}

/** Yearly plans count 1/12 per month and custom cycles scale to a 30-day month. */
function monthlyCostMinor(subscription: Subscription): number {
  if (subscription.cycle === "year") return subscription.recurringAmountMinor / 12;
  if (subscription.cycle === "custom")
    return (subscription.recurringAmountMinor * 30) / Math.max(1, subscription.customDays ?? 30);
  return subscription.recurringAmountMinor;
}

function SubscriptionCard({
  subscription,
  today,
  trash,
  onEdit,
  onPay
}: {
  subscription: Subscription;
  today: string;
  trash?: boolean;
  onEdit: (subscription: Subscription) => void;
  onPay: (subscription: Subscription) => void;
}) {
  const queryClient = useQueryClient();
  const [showPayments, setShowPayments] = useState(false);
  const [showPaymentTrash, setShowPaymentTrash] = useState(false);
  const paymentsQuery = useQuery({
    queryKey: ["matters", "subscription-payments", subscription.id, showPaymentTrash],
    queryFn: () => api.subscriptionPayments(subscription.id, showPaymentTrash ? "trash" : "active"),
    enabled: showPayments
  });
  const notify = useToast();
  const refreshMatters = () => {
    void queryClient.invalidateQueries({ queryKey: ["matters"] });
  };
  const update = useMutation({
    mutationFn: (status: "active" | "paused" | "cancelled") =>
      api.updateSubscription(subscription.id, { status, expectedUpdatedAt: subscription.updatedAt }),
    onSuccess: (updated, status) => {
      refreshMatters();
      if (status !== "cancelled") return;
      // Cancelling is reversible, so it acts at once and offers undo instead of asking first.
      const previous = subscription.status;
      offerUndo(
        notify,
        `已取消“${subscription.name}”`,
        () => api.updateSubscription(updated.id, { status: previous, expectedUpdatedAt: updated.updatedAt }),
        refreshMatters
      );
    },
    onError: (reason) => notify(reason instanceof Error ? reason.message : "订阅状态更新失败", { tone: "error" })
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSubscription(subscription.id, subscription.updatedAt),
    onSuccess: () => {
      refreshMatters();
      offerUndo(notify, "订阅已移入回收站", () => api.restoreSubscription(subscription.id), refreshMatters);
    }
  });
  const restore = useMutation({
    mutationFn: () => api.restoreSubscription(subscription.id),
    onSuccess: refreshMatters
  });
  const removePayment = useMutation({
    mutationFn: (payment: SubscriptionPayment) =>
      api.deleteSubscriptionPayment(subscription.id, payment.id, payment.updatedAt),
    onSuccess: (_deleted, payment) => {
      refreshMatters();
      void queryClient.invalidateQueries({ queryKey: ["matters", "subscription-payments", subscription.id] });
      offerUndo(
        notify,
        "付款已移入回收站",
        () => api.restoreSubscriptionPayment(subscription.id, payment.id),
        refreshMatters
      );
    }
  });
  const restorePayment = useMutation({
    mutationFn: (payment: SubscriptionPayment) => api.restoreSubscriptionPayment(subscription.id, payment.id),
    onSuccess: () => {
      refreshMatters();
      void queryClient.invalidateQueries({ queryKey: ["matters", "subscription-payments", subscription.id] });
    }
  });
  const hint = subscriptionDateHint(subscription, today);
  const cancelled = subscription.status === "cancelled";
  const needsConfirmation = subscriptionNeedsConfirmation(subscription, today);
  const dueSoon = subscriptionIsDueSoon(subscription, today);
  const statusLabel = cancelled
    ? "已取消"
    : subscription.status === "paused"
      ? "已暂停"
      : needsConfirmation
        ? "待确认"
        : hint;
  const statusTone = needsConfirmation || dueSoon ? "due" : subscription.status;
  return (
    <article className={`subscription-card ${dueSoon ? "is-due" : ""} ${cancelled ? "is-cancelled" : ""}`.trim()}>
      <div className="subscription-card__top">
        <span className="subscription-card__logo">{subscription.name.slice(0, 1)}</span>
        <div className="subscription-card__identity">
          <strong>{subscription.name}</strong>
          <small>
            {subscription.plan || "订阅服务"} ·{" "}
            {subscription.cycle === "month"
              ? "每月"
              : subscription.cycle === "year"
                ? "每年"
                : `每 ${subscription.customDays} 天`}
          </small>
        </div>
        <span className={`matter-status matter-status--${statusTone}`}>{statusLabel}</span>
      </div>
      <div className="subscription-card__summary">
        <div>
          <span>常规价格</span>
          <strong>{amountText(subscription.recurringAmountMinor, subscription.currency)}</strong>
        </div>
        <div>
          <span>下次续费</span>
          <strong>
            {cancelled ? "不再续费" : subscription.nextBillingDate ? dateLabel(subscription.nextBillingDate) : "未设置"}
          </strong>
          <small>{cancelled ? "" : hint}</small>
        </div>
        <div>
          <span>上次付款</span>
          <strong>{subscription.lastPaymentDate ? dateLabel(subscription.lastPaymentDate) : "尚未记录"}</strong>
          <small>
            {subscription.payments[0]
              ? amountText(subscription.payments[0].amountMinor, subscription.payments[0].currency)
              : ""}
          </small>
        </div>
      </div>
      {subscription.note && <p className="subscription-card__note">{subscription.note}</p>}
      <div className="matter-card-actions">
        {trash ? (
          <button type="button" className="secondary-button" onClick={() => restore.mutate()}>
            <ArchiveRestore size={16} />
            恢复订阅
          </button>
        ) : (
          <>
            {cancelled ? (
              <button
                type="button"
                className="primary-button"
                disabled={update.isPending}
                onClick={() => update.mutate("active")}
              >
                <RotateCcw size={16} />
                重新启用
              </button>
            ) : (
              <button type="button" className="primary-button" onClick={() => onPay(subscription)}>
                <Check size={16} />
                记录续费
              </button>
            )}
            <button
              type="button"
              className="secondary-button"
              aria-expanded={showPayments}
              onClick={() => setShowPayments((value) => !value)}
            >
              {showPayments ? "收起付款记录" : "付款记录"}
              <ChevronDown size={15} />
            </button>
            {subscription.website && (
              <a
                className="icon-button"
                href={subscription.website}
                target="_blank"
                rel="noreferrer"
                aria-label="打开订阅网址"
              >
                <ExternalLink size={16} />
              </a>
            )}
            <button className="icon-button" type="button" aria-label="编辑订阅" onClick={() => onEdit(subscription)}>
              <Pencil size={16} />
            </button>
            <button
              className="icon-button danger-icon"
              type="button"
              aria-label="删除订阅"
              onClick={() => remove.mutate()}
            >
              <Trash2 size={16} />
            </button>
            {!cancelled && (
              <button
                className="secondary-button"
                type="button"
                disabled={update.isPending}
                onClick={() => update.mutate(subscription.status === "paused" ? "active" : "paused")}
              >
                {subscription.status === "paused" ? "恢复" : "暂停"}
              </button>
            )}
            {!cancelled && (
              <button
                className="text-button"
                type="button"
                disabled={update.isPending}
                onClick={() => update.mutate("cancelled")}
              >
                取消订阅
              </button>
            )}
          </>
        )}
      </div>
      {showPayments && (
        <div className="subscription-payments">
          <div className="subscription-payments__toolbar">
            <button type="button" className="text-button" onClick={() => setShowPaymentTrash((value) => !value)}>
              {showPaymentTrash ? "返回付款记录" : "付款回收站"}
            </button>
          </div>
          {paymentsQuery.isLoading ? (
            <span>正在读取付款记录…</span>
          ) : (paymentsQuery.data ?? []).length === 0 ? (
            <span>{showPaymentTrash ? "没有已删除的付款" : "还没有付款记录"}</span>
          ) : (
            (paymentsQuery.data ?? []).map((payment: SubscriptionPayment) => (
              <div key={payment.id}>
                <span>{dateLabel(payment.localDate)}</span>
                <strong>{amountText(payment.amountMinor, payment.currency)}</strong>
                <small>
                  {payment.paymentType === "initial"
                    ? "首笔付款"
                    : payment.paymentType === "renewal"
                      ? "续费"
                      : "手动记录"}
                </small>
                {showPaymentTrash ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="恢复付款"
                    onClick={() => restorePayment.mutate(payment)}
                  >
                    <ArchiveRestore size={15} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon-button danger-icon"
                    aria-label="删除付款"
                    onClick={() => removePayment.mutate(payment)}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </article>
  );
}

export function SubscriptionsTab({ today }: { today: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<{ open: boolean; editing?: Subscription }>({ open: false });
  const [paymentSubscription, setPaymentSubscription] = useState<Subscription>();
  const [showTrash, setShowTrash] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const subscriptionsQuery = useQuery({
    queryKey: ["matters", "subscriptions", showTrash],
    queryFn: () => api.allSubscriptions(showTrash ? "trash" : "active")
  });
  const subscriptions = listOf(subscriptionsQuery.data);
  const current = subscriptions.filter((item) => item.status !== "cancelled");
  const cancelled = subscriptions.filter((item) => item.status === "cancelled");
  const running = current.filter((item) => item.status === "active");
  const due = current.filter((item) => subscriptionIsDueSoon(item, today));
  const confirmCount = due.filter((item) => subscriptionNeedsConfirmation(item, today)).length;
  const upcoming = current
    .filter((item) => !due.includes(item))
    .sort((a, b) => (a.nextBillingDate ?? "9999-12-31").localeCompare(b.nextBillingDate ?? "9999-12-31"));
  const monthlyByCurrency = (["CNY", "USD"] as const)
    .map((currency) => ({
      currency,
      amountMinor: Math.round(
        running.filter((item) => item.currency === currency).reduce((sum, item) => sum + monthlyCostMinor(item), 0)
      )
    }))
    .filter((item) => item.amountMinor > 0);
  const card = (item: Subscription) => (
    <SubscriptionCard
      key={item.id}
      subscription={item}
      today={today}
      onEdit={(value) => setForm({ open: true, editing: value })}
      onPay={setPaymentSubscription}
    />
  );
  return (
    <>
      {!showTrash && (
        <div className="matter-summary-grid">
          <article className="matter-summary-grid__main">
            <span>启用中的订阅</span>
            <strong>{running.length} 项</strong>
          </article>
          <article>
            <span>{confirmCount > 0 ? "待确认续费" : "近期续费"}</span>
            <strong className={due.length ? "expense-text" : ""}>
              {confirmCount > 0 ? confirmCount : due.length} 项
            </strong>
          </article>
          <article>
            <span>折合每月</span>
            <strong>
              {monthlyByCurrency.length
                ? monthlyByCurrency.map((item) => amountText(item.amountMinor, item.currency)).join(" + ")
                : "—"}
            </strong>
          </article>
        </div>
      )}
      <div className="matter-section-heading">
        <div>
          <h2>{showTrash ? "订阅回收站" : "订阅列表"}</h2>
          <p>{showTrash ? "删除满 30 天后会自动清理。" : "到期后不会自动视为已续费，确认付款后再更新下一次日期。"}</p>
        </div>
        <div className="matter-heading-actions">
          <button className="secondary-button" onClick={() => setShowTrash((value) => !value)}>
            {showTrash ? <RotateCcw size={17} /> : <Archive size={17} />}
            {showTrash ? "返回订阅" : "回收站"}
          </button>
          {!showTrash && (
            <button className="primary-button" onClick={() => setForm({ open: true })}>
              <Plus size={17} />
              添加订阅
            </button>
          )}
        </div>
      </div>
      {subscriptionsQuery.isLoading ? (
        <div className="skeleton matter-skeleton" />
      ) : subscriptions.length === 0 ? (
        <div className="content-card matter-empty">
          <Clock3 size={34} />
          <strong>{showTrash ? "回收站为空" : "还没有订阅"}</strong>
          <p>
            {showTrash ? "删除的订阅会在这里保留 30 天。" : "把每月或每年的固定服务放在这里，续费日期就不会被忘记。"}
          </p>
          {!showTrash && (
            <button className="secondary-button" onClick={() => setForm({ open: true })}>
              <Plus size={16} />
              添加第一项
            </button>
          )}
        </div>
      ) : showTrash ? (
        <div className="subscription-list">
          {subscriptions.map((item) => (
            <SubscriptionCard
              key={item.id}
              subscription={item}
              today={today}
              trash
              onEdit={() => undefined}
              onPay={() => undefined}
            />
          ))}
        </div>
      ) : (
        <div className="subscription-groups">
          {due.length > 0 && (
            <section>
              <div className="matter-section-heading matter-section-heading--small">
                <div>
                  <h3>需要留意</h3>
                  <p>
                    {confirmCount > 0 ? "续费日已到，确认付款后会推进下一次日期。" : "进入提醒窗口、即将续费的项目。"}
                  </p>
                </div>
                <span className="matter-count-badge">{due.length}</span>
              </div>
              <div className="subscription-list">{due.map(card)}</div>
            </section>
          )}
          {upcoming.length > 0 && (
            <section>
              <div className="matter-section-heading matter-section-heading--small">
                <div>
                  <h3>其他订阅</h3>
                  <p>{upcoming.length} 项启用中或已暂停。</p>
                </div>
              </div>
              <div className="subscription-list">{upcoming.map(card)}</div>
            </section>
          )}
          {cancelled.length > 0 && (
            <section className="subscription-cancelled">
              <button
                type="button"
                className="subscription-cancelled__toggle"
                aria-expanded={showCancelled}
                aria-controls="subscription-cancelled-list"
                onClick={() => setShowCancelled((value) => !value)}
              >
                <span>
                  <strong>已取消</strong>
                  <small>{cancelled.length} 项，不再提醒续费，可以重新启用</small>
                </span>
                <ChevronDown className={showCancelled ? "is-rotated" : ""} size={18} />
              </button>
              {showCancelled && (
                <div id="subscription-cancelled-list" className="subscription-list">
                  {cancelled.map(card)}
                </div>
              )}
            </section>
          )}
        </div>
      )}
      {form.open && (
        <SubscriptionForm
          key={form.editing?.id ?? "new-subscription"}
          open
          onClose={() => {
            setForm({ open: false });
            void queryClient.invalidateQueries({ queryKey: ["matters"] });
          }}
          editing={form.editing}
          today={today}
        />
      )}
      {paymentSubscription && (
        <PaymentForm
          key={paymentSubscription.id}
          open
          onClose={() => {
            setPaymentSubscription(undefined);
            void queryClient.invalidateQueries({ queryKey: ["matters"] });
          }}
          subscription={paymentSubscription}
          today={today}
        />
      )}
    </>
  );
}
