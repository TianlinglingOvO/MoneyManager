import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import type { MatterCurrency, Subscription } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { amountInputValue, parseAmountMinor } from "../../utils";
import { FundsAccountField, matterCurrencies } from "./shared";

export function SubscriptionForm({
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
      const initialLedgerAmount = currency !== "CNY" ? parseAmountMinor(initialActualCny) : firstPayment;
      if (initialFundsRequired && !initialLedgerAmount) throw new Error("请填写首期实际人民币扣款金额");
      const initialAccountAmountMinor =
        selectedInitialAccount?.currency === "CNY"
          ? undefined
          : selectedInitialAccount?.currency === currency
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
              {matterCurrencies.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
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
              placeholder={currency !== "CNY" ? "5.00" : ""}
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
              {currency !== "CNY" && (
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
              (selectedInitialAccount.currency === currency ? (
                <label className="matter-field">
                  <span>
                    首期实际扣款 {selectedInitialAccount.currency} <small>与首期价格一致</small>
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
