import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import { addBillingPeriod } from "@shared/billing";
import type { LedgerLinkMode, MatterCurrency, Subscription } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { amountInputValue, parseAmountMinor } from "../../utils";
import { FundsAccountField, LedgerLinkFields, matterCurrencies } from "./shared";

/** Preview of where a recorded renewal moves the billing date; the server applies the same rule. */
function nextBillingDateAfterPayment(subscription: Subscription, today: string): string {
  return addBillingPeriod(
    subscription.nextBillingDate ?? today,
    subscription.cycle,
    subscription.customDays,
    Number(subscription.startDate.slice(8, 10))
  );
}

export function PaymentForm({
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
  const [nextRenewalDate] = useState(subscription ? nextBillingDateAfterPayment(subscription, today) : today);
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
      const actualLedgerAmount =
        currency !== "CNY" ? parseAmountMinor(actualCny || (linkMode === "create" ? linkAmount : "")) : amountMinor;
      const accountAmountMinor =
        selectedAccount?.currency === "CNY"
          ? undefined
          : selectedAccount?.currency === currency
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
              {matterCurrencies.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {currency !== "CNY" && (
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
              (selectedAccount.currency === currency ? (
                <label className="matter-field">
                  <span>
                    实际扣款 {selectedAccount.currency} <small>与付款金额一致</small>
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
