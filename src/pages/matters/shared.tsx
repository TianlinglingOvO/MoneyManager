import { format } from "date-fns";
import type { Account, AccountCurrency, Category, LedgerLinkMode, MatterCurrency, Transaction } from "@shared/types";
import { AccountPicker } from "../../components/AccountPicker";
import { SegmentedControl } from "../../components/SegmentedControl";
import { money } from "../../utils";

/* Helpers and form fields shared by the loans, subscriptions and plans tabs. */

export function listOf<T>(value: T[] | { items?: T[] } | undefined): T[] {
  return Array.isArray(value) ? value : (value?.items ?? []);
}

export const matterCurrencies: ReadonlyArray<{ value: MatterCurrency; label: string }> = [
  { value: "CNY", label: "CNY 人民币" },
  { value: "USD", label: "USD 美元" },
  { value: "TWD", label: "TWD 新台币" },
  { value: "HKD", label: "HKD 港元" },
  { value: "PHP", label: "PHP 菲律宾比索" },
  { value: "JPY", label: "JPY 日元" },
  { value: "SGD", label: "SGD 新加坡元" },
  { value: "GBP", label: "GBP 英镑" }
];

const matterCurrencySymbols: Record<MatterCurrency, string> = {
  CNY: "¥",
  USD: "$",
  TWD: "NT$",
  HKD: "HK$",
  PHP: "₱",
  JPY: "JP¥",
  SGD: "S$",
  GBP: "£"
};

export function amountText(amountMinor: number, currency: MatterCurrency): string {
  const sign = amountMinor < 0 ? "−" : "";
  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Math.abs(amountMinor) / 100);
  return `${sign}${matterCurrencySymbols[currency]}${formatted}`;
}

export function dateLabel(value: string): string {
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : format(date, "yyyy年M月d日");
}

export function daysUntil(value: string, today: string): number {
  const start = new Date(`${today}T12:00:00`).getTime();
  const end = new Date(`${value}T12:00:00`).getTime();
  return Math.round((end - start) / 86_400_000);
}

interface LedgerLinkFieldsProps {
  mode: LedgerLinkMode;
  setMode: (mode: LedgerLinkMode) => void;
  kind: "expense" | "income";
  setKind: (kind: "expense" | "income") => void;
  amount: string;
  setAmount: (value: string) => void;
  categoryId: string;
  setCategoryId: (value: string) => void;
  date: string;
  setDate: (value: string) => void;
  transactions: Transaction[];
  categories: Category[];
  currency?: MatterCurrency;
}

export function LedgerLinkFields({
  mode,
  setMode,
  kind,
  setKind,
  amount,
  setAmount,
  categoryId,
  setCategoryId,
  date,
  setDate,
  transactions,
  categories,
  currency = "CNY"
}: LedgerLinkFieldsProps) {
  return (
    <div className="matter-ledger-link">
      <div className="matter-form-label">
        <span>关联普通账目</span>
        <small>默认不计入账单</small>
      </div>
      <SegmentedControl
        value={mode}
        label="账目关联方式"
        options={[
          { value: "none", label: "不关联" },
          { value: "existing", label: "已有账目" },
          { value: "create", label: "同时创建" }
        ]}
        onChange={setMode}
      />
      {mode === "existing" && (
        <label className="matter-field">
          <span>选择账目</span>
          <select value={amount} onChange={(event) => setAmount(event.target.value)}>
            <option value="">请选择一笔{kind === "expense" ? "支出" : "收入"}</option>
            {transactions
              .filter((item) => item.kind === kind)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {dateLabel(item.localDate)} · {item.category?.name ?? "未分类"} ·{" "}
                  {item.kind === "expense" ? "−" : "+"}
                  {money(item.amountMinor)}
                </option>
              ))}
          </select>
        </label>
      )}
      {mode === "create" && (
        <div className="matter-link-create-fields">
          {currency !== "CNY" && (
            <label className="matter-field">
              <span>
                实际扣款人民币 <small>必填</small>
              </span>
              <input
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
                placeholder="0.00"
              />
            </label>
          )}
          {currency === "CNY" && (
            <label className="matter-field">
              <span>账目金额</span>
              <input
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
                placeholder="0.00"
              />
            </label>
          )}
          <div className="matter-link-kind">
            <button type="button" className={kind === "expense" ? "is-active" : ""} onClick={() => setKind("expense")}>
              支出
            </button>
            <button type="button" className={kind === "income" ? "is-active" : ""} onClick={() => setKind("income")}>
              收入
            </button>
          </div>
          <label className="matter-field">
            <span>分类</span>
            <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">选择分类</option>
              {categories
                .filter((item) => item.kind === kind && !item.isArchived)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.icon} {item.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="matter-field">
            <span>发生日期</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
        </div>
      )}
    </div>
  );
}
export function FundsAccountField({
  accounts,
  value,
  onChange,
  label,
  currencies
}: {
  accounts: Account[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  currencies?: AccountCurrency[];
}) {
  const availableAccounts = accounts.filter(
    (account) => !account.isArchived && (!currencies || currencies.includes(account.currency))
  );
  return <AccountPicker accounts={availableAccounts} value={value} onChange={onChange} label={label} required />;
}
