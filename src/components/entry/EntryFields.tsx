import type { CSSProperties } from "react";
import { CalendarDays, Check } from "lucide-react";
import { Link } from "react-router-dom";
import type { Account, AccountCurrency, Category, TransactionKind } from "@shared/types";
import { AccountPicker, formatAccountBalance } from "../AccountPicker";
import { money } from "../../utils";

/** Amount fields accept digits and one decimal point; anything else is dropped as it is typed. */
export function sanitizeAmountInput(value: string): string {
  return value.replace(/[^\d.]/g, "");
}

interface CategoryChoiceProps {
  categories: Category[] | undefined;
  kind: TransactionKind;
  value: string;
  onChange: (categoryId: string) => void;
  /** Called when the user leaves for the categories page. The sheet closes and then navigates there itself. */
  onManageCategories: () => void;
}

export function CategoryChoice({ categories, kind, value, onChange, onManageCategories }: CategoryChoiceProps) {
  return (
    <div className="field-block">
      <div className="field-label">
        <span>分类</span>
        <small>{categories?.length ?? 0} 个可用</small>
      </div>
      <div className="category-picker">
        {categories?.map((category) => (
          <button
            type="button"
            key={category.id}
            className={value === category.id ? "is-active" : ""}
            style={{ "--category-color": category.color } as CSSProperties}
            aria-pressed={value === category.id}
            onClick={() => onChange(category.id)}
          >
            <span className="category-picker__icon">{category.icon}</span>
            <span className="category-picker__label">{category.name}</span>
            {value === category.id && (
              <Check className="category-picker__check" size={14} strokeWidth={3} aria-hidden="true" />
            )}
          </button>
        ))}
        {categories?.length === 0 && (
          <div className="category-picker__empty">
            <strong>还没有{kind === "expense" ? "支出" : "收入"}分类</strong>
            <span>先创建一个符合你习惯的分类。</span>
            <Link
              to="/categories"
              onClick={(event) => {
                event.preventDefault();
                onManageCategories();
              }}
            >
              去添加分类
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

interface AccountFieldsProps {
  accounts: Account[];
  kind: TransactionKind;
  accountId: string;
  onAccountChange: (accountId: string) => void;
  /** The real foreign debit or credit; required for foreign-currency accounts and never derived from a rate. */
  accountAmount: string;
  onAccountAmountChange: (value: string) => void;
  selectedAccount: Account | undefined;
  selectedCurrency: AccountCurrency;
  ledgerAmountMinor: number | null;
  accountAmountMinor: number | null;
}

/** Shown once funds tracking applies to the entry's date. */
export function AccountFields({
  accounts,
  kind,
  accountId,
  onAccountChange,
  accountAmount,
  onAccountAmountChange,
  selectedAccount,
  selectedCurrency,
  ledgerAmountMinor,
  accountAmountMinor
}: AccountFieldsProps) {
  const usesForeignAccount = Boolean(selectedAccount && selectedCurrency !== "CNY");
  const actualLabel = `${kind === "expense" ? "实际扣款" : "实际到账"} ${selectedCurrency}`;
  return (
    <>
      <AccountPicker
        className="entry-account-field"
        accounts={accounts}
        value={accountId}
        onChange={onAccountChange}
        label="资金账户"
        required
      />
      {usesForeignAccount && (
        <label className="entry-account-amount">
          <span>{actualLabel}</span>
          <input
            required
            aria-label={actualLabel}
            inputMode="decimal"
            value={accountAmount}
            onChange={(event) => onAccountAmountChange(sanitizeAmountInput(event.target.value))}
            placeholder="0.00"
          />
        </label>
      )}
      {usesForeignAccount && ledgerAmountMinor !== null && accountAmountMinor !== null && selectedAccount && (
        <div className="entry-account-preview" aria-label="记账与账户资金预览">
          <span>
            <small>账本记录</small>
            <strong>{money(ledgerAmountMinor)}</strong>
          </span>
          <span>
            <small>{selectedAccount.name}</small>
            <strong>
              {kind === "expense" ? "−" : "+"}
              {formatAccountBalance(accountAmountMinor, selectedCurrency)}
            </strong>
          </span>
        </div>
      )}
    </>
  );
}

interface DateNoteFieldsProps {
  date: string;
  onDateChange: (date: string) => void;
  /** 今天 / 昨天 / 前天 on the ledger clock. */
  dateShortcuts: Array<{ label: string; value: string }>;
  note: string;
  onNoteChange: (note: string) => void;
}

export function DateNoteFields({ date, onDateChange, dateShortcuts, note, onNoteChange }: DateNoteFieldsProps) {
  return (
    <div className="entry-fields">
      <div className="entry-date-control">
        <span className="entry-field-label">
          <CalendarDays size={17} />
          发生日期
        </span>
        <div className="entry-date-row">
          <div className="date-shortcuts" aria-label="常用日期">
            {dateShortcuts.map((item) => (
              <button
                type="button"
                className={date === item.value ? "is-active" : ""}
                key={item.value}
                onClick={() => onDateChange(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <input
            required
            aria-label="自定义发生日期"
            type="date"
            value={date}
            onChange={(event) => onDateChange(event.target.value)}
          />
        </div>
      </div>
      <label>
        <span>
          备注 <small>选填</small>
        </span>
        <input
          maxLength={240}
          value={note}
          onChange={(event) => onNoteChange(event.target.value)}
          placeholder="例如：和朋友吃晚饭"
        />
      </label>
    </div>
  );
}
