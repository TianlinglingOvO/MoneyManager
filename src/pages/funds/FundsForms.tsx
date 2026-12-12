import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle, RefreshCcw } from "lucide-react";
import type { Account, AccountCurrency, Transfer } from "@shared/types";
import { transferAmountError, transferFeeMinor } from "@shared/transfer-amounts";
import { api } from "../../api";
import { AccountPicker } from "../../components/AccountPicker";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { amountInputValue, money, parseAmountMinor, parseSignedAmountMinor } from "../../utils";
import { accountCurrencies } from "./account-options";

export function AccountForm({
  account,
  today,
  isDefault,
  onClose
}: {
  account?: Account;
  today: string;
  isDefault: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(account?.name ?? "");
  const [icon, setIcon] = useState(account?.icon ?? "账");
  const [currency, setCurrency] = useState<AccountCurrency>(account?.currency ?? "CNY");
  const initialBalanceMinor = account ? (account.isUnused ? account.openingBalanceMinor : account.balanceMinor) : 0;
  const [balance, setBalance] = useState(account ? amountInputValue(initialBalanceMinor) : "");
  const [balanceDate, setBalanceDate] = useState(today);
  const [balanceNote, setBalanceNote] = useState("");
  const [aliases, setAliases] = useState(account?.aliases.join("、") ?? "");
  const [error, setError] = useState("");
  const parsedBalanceMinor = parseSignedAmountMinor(balance);
  const balanceChanged = account
    ? !account.isArchived && parsedBalanceMinor !== null && parsedBalanceMinor !== initialBalanceMinor
    : false;
  const canEditCurrency = !account || (!account.isArchived && account.isUnused && !isDefault);
  const currencyReason = account?.isArchived
    ? "请先恢复账户，再修改币种或余额。"
    : isDefault
      ? "默认收支账户不能更换币种。"
      : "已有资金流水或业务引用的账户不能更换币种。";
  const dirty = useDirtyCheck({ name, icon, currency, balance, balanceDate, balanceNote, aliases });
  const save = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error("账户名称不能为空");
      if (parsedBalanceMinor === null)
        throw new Error(
          account && !account.isUnused ? "请输入当前余额，可以是 0 或负数" : "请输入初始余额，可以是 0 或负数"
        );
      const normalizedAliases = aliases
        .split(/[、,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (!account)
        return api.createAccount({
          name,
          icon,
          currency,
          openingBalanceMinor: parsedBalanceMinor,
          aliases: normalizedAliases
        });
      return api.updateAccount(account.id, {
        name,
        icon,
        ...(canEditCurrency ? { currency } : {}),
        aliases: normalizedAliases,
        expectedUpdatedAt: account.updatedAt,
        ...(balanceChanged
          ? {
              balanceChange: {
                targetBalanceMinor: parsedBalanceMinor,
                localDate: account.isUnused ? today : balanceDate,
                note: account.isUnused ? null : balanceNote.trim() || null,
                requestId: crypto.randomUUID()
              }
            }
          : {})
      });
    },
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  return (
    <BottomSheet
      open
      title={account ? "编辑资金账户" : "新增资金账户"}
      closeLabel="关闭账户编辑"
      onClose={onClose}
      dirty={dirty}
      discardDescription="当前账户修改尚未保存，关闭后会丢失。"
      busy={save.isPending}
      className="funds-sheet"
      footer={
        <button className="primary-button" type="submit" form="account-form" disabled={save.isPending}>
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}保存账户
        </button>
      }
    >
      <form
        id="account-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>图标</span>
            <input value={icon} maxLength={8} onChange={(event) => setIcon(event.target.value)} />
          </label>
          <label className="matter-field">
            <span>账户名称</span>
            <input autoFocus required value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        </div>
        <label className="matter-field">
          <span>
            币种{" "}
            <small id="account-currency-help">
              {canEditCurrency ? "只更改资金单位，不会换算数值" : currencyReason}
            </small>
          </span>
          <select
            value={currency}
            disabled={!canEditCurrency}
            aria-describedby="account-currency-help"
            onChange={(event) => setCurrency(event.target.value as AccountCurrency)}
          >
            {accountCurrencies.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="matter-field">
          <span>
            {account?.isUnused || !account ? "初始余额" : "当前余额"}{" "}
            <small>
              {account?.isUnused ? "未使用账户会直接修改初始余额" : account ? "修改后将自动生成余额校准" : "可填写负数"}
            </small>
          </span>
          <input
            inputMode="decimal"
            value={balance}
            disabled={account?.isArchived}
            aria-describedby={account?.isArchived ? "account-currency-help" : undefined}
            onChange={(event) => setBalance(event.target.value.replace(/[^\d.-]/g, ""))}
            placeholder="0.00"
          />
        </label>
        {account && !account.isUnused && balanceChanged && (
          <div className="funds-balance-change-fields">
            <p className="matter-form-intro">保存后会追加一条余额校准记录，不会计入收入、支出或最近资金流水。</p>
            <div className="matter-form-grid">
              <label className="matter-field">
                <span>校准日期</span>
                <input type="date" value={balanceDate} onChange={(event) => setBalanceDate(event.target.value)} />
              </label>
              <label className="matter-field">
                <span>
                  说明 <small>选填</small>
                </span>
                <input
                  value={balanceNote}
                  onChange={(event) => setBalanceNote(event.target.value)}
                  placeholder="例如：对照银行余额"
                />
              </label>
            </div>
          </div>
        )}
        <label className="matter-field">
          <span>
            别名 <small>用顿号分隔，供 OpenClaw 精确识别</small>
          </span>
          <input
            value={aliases}
            onChange={(event) => setAliases(event.target.value)}
            placeholder="例如：微信钱包、零钱"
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

export function TransferForm({
  accounts,
  transfer,
  today,
  onClose
}: {
  accounts: Account[];
  transfer?: Transfer;
  today: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [fromId, setFromId] = useState(transfer?.fromAccountId ?? accounts[0]?.id ?? "");
  const [toId, setToId] = useState(transfer?.toAccountId ?? accounts[1]?.id ?? accounts[0]?.id ?? "");
  const [debited, setDebited] = useState(transfer ? amountInputValue(transfer.debitedMinor) : "");
  const [credited, setCredited] = useState(transfer ? amountInputValue(transfer.creditedMinor) : "");
  const [date, setDate] = useState(transfer?.localDate ?? today);
  const [categoryId, setCategoryId] = useState("");
  const [note, setNote] = useState(transfer?.note ?? "");
  const [error, setError] = useState("");
  const expenseCategories = useQuery({
    queryKey: ["categories", "expense", false],
    queryFn: () => api.categories("expense", false)
  });
  const fromAccount = accounts.find((account) => account.id === fromId);
  const toAccount = accounts.find((account) => account.id === toId);
  const fromCurrency = fromAccount?.currency;
  const toCurrency = toAccount?.currency;
  const isExchange = fromCurrency && toCurrency && fromCurrency !== toCurrency;
  const debitedMinor = parseAmountMinor(debited);
  const creditedMinor = parseAmountMinor(credited);
  const feeMinor =
    fromCurrency && toCurrency && debitedMinor && creditedMinor
      ? transferFeeMinor(fromCurrency, toCurrency, debitedMinor, creditedMinor)
      : 0;
  const save = useMutation({
    mutationFn: () => {
      if (!debitedMinor || !creditedMinor) throw new Error("请输入有效的扣款和到账金额");
      if (fromId === toId) throw new Error("转出和转入账户不能相同");
      if (!fromCurrency || !toCurrency) throw new Error("请选择转出和转入账户");
      const amountError = transferAmountError(fromCurrency, toCurrency, debitedMinor, creditedMinor);
      if (amountError) throw new Error(amountError);
      if (feeMinor > 0 && !categoryId && !transfer?.feeTransactionId) throw new Error("请选择手续费支出分类");
      const input = {
        fromAccountId: fromId,
        toAccountId: toId,
        debitedMinor,
        creditedMinor,
        feeCategoryId: feeMinor > 0 ? categoryId || undefined : undefined,
        localDate: date,
        note: note.trim() || null,
        requestId: crypto.randomUUID()
      };
      return transfer
        ? api.updateTransfer(transfer.id, { ...input, expectedUpdatedAt: transfer.updatedAt })
        : api.createTransfer(input);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["transactions"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const dirty = useDirtyCheck({ fromId, toId, debited, credited, date, categoryId, note });
  return (
    <BottomSheet
      open
      title={transfer ? "编辑转账" : "记录转账"}
      closeLabel="关闭转账"
      onClose={onClose}
      dirty={dirty}
      discardDescription="这笔转账还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="funds-sheet"
      footer={
        <button className="primary-button" type="submit" form="transfer-form" disabled={save.isPending}>
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}
          {transfer ? "保存转账" : "确认转账"}
        </button>
      }
    >
      <form
        id="transfer-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="matter-form-grid">
          <AccountPicker
            accounts={accounts}
            value={fromId}
            onChange={(id) => {
              if (accounts.find((account) => account.id === id)?.currency !== fromCurrency) setDebited("");
              if (id === toId) {
                setToId("");
                setCredited("");
              }
              setFromId(id);
            }}
            label="转出账户"
            required
          />
          <AccountPicker
            accounts={accounts.filter((account) => account.id !== fromId)}
            value={toId}
            onChange={(id) => {
              if (accounts.find((account) => account.id === id)?.currency !== toCurrency) setCredited("");
              setToId(id);
            }}
            label="转入账户"
            required
          />
        </div>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>实际扣款{fromCurrency ? `（${fromCurrency}）` : ""}</span>
            <input
              autoFocus
              inputMode="decimal"
              value={debited}
              onChange={(event) => setDebited(event.target.value.replace(/[^\d.]/g, ""))}
            />
          </label>
          <label className="matter-field">
            <span>实际到账{toCurrency ? `（${toCurrency}）` : ""}</span>
            <input
              inputMode="decimal"
              value={credited}
              onChange={(event) => setCredited(event.target.value.replace(/[^\d.]/g, ""))}
            />
          </label>
        </div>
        {isExchange ? (
          <p className="matter-form-intro">按实际扣款和到账填写，两边各自更新余额。</p>
        ) : fromCurrency && fromCurrency === toCurrency && fromCurrency !== "CNY" ? (
          <p className="matter-form-intro">同币种外币转账按原币等额记录。</p>
        ) : null}
        {feeMinor > 0 && (
          <label className="matter-field">
            <span>
              手续费分类 <small>{money(feeMinor)}</small>
            </span>
            <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">请选择</option>
              {expenseCategories.data?.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.icon} {category.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>发生日期</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <label className="matter-field">
            <span>
              备注 <small>选填</small>
            </span>
            <input value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </BottomSheet>
  );
}

export function AdjustmentForm({
  accounts,
  account,
  today,
  onClose
}: {
  accounts: Account[];
  account?: Account;
  today: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState(account?.id ?? accounts[0]?.id ?? "");
  const [balance, setBalance] = useState(account ? amountInputValue(account.balanceMinor) : "");
  const selectedAccount = accounts.find((item) => item.id === accountId);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () => {
      const targetBalanceMinor = parseSignedAmountMinor(balance);
      if (targetBalanceMinor === null) throw new Error("请输入实际余额，可以是 0 或负数");
      return api.adjustAccount({
        accountId,
        targetBalanceMinor,
        localDate: date,
        note: note.trim() || null,
        requestId: crypto.randomUUID()
      });
    },
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "校准失败")
  });
  const dirty = useDirtyCheck({ accountId, balance, date, note });
  return (
    <BottomSheet
      open
      title="校准账户余额"
      closeLabel="关闭余额校准"
      onClose={onClose}
      dirty={dirty}
      discardDescription="这次余额校准还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="funds-sheet"
      footer={
        <button className="primary-button" type="submit" form="adjustment-form" disabled={save.isPending}>
          <RefreshCcw size={17} />
          保存校准
        </button>
      }
    >
      <form
        id="adjustment-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">只追加一笔差额流水，不会把差额算成收入或支出。</p>
        <AccountPicker
          accounts={accounts}
          value={accountId}
          onChange={(value) => {
            setAccountId(value);
            const next = accounts.find((item) => item.id === value);
            setBalance(next ? amountInputValue(next.balanceMinor) : "");
          }}
          label="账户"
          required
        />
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>现实余额（{selectedAccount?.currency ?? "CNY"}）</span>
            <input
              inputMode="decimal"
              value={balance}
              onChange={(event) => setBalance(event.target.value.replace(/[^\d.-]/g, ""))}
            />
          </label>
          <label className="matter-field">
            <span>校准日期</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
        </div>
        <label className="matter-field">
          <span>
            说明 <small>选填</small>
          </span>
          <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：对照银行余额" />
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
