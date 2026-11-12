import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle, Plus, Trash2, WalletCards } from "lucide-react";
import { api } from "../../api";
import { parseSignedAmountMinor } from "../../utils";
import { accountCurrencies, presets } from "./account-options";

/** First-run screen: choose the accounts and opening balances that funds tracking starts from. */
export function ActivationPanel() {
  const queryClient = useQueryClient();
  const [accounts, setAccounts] = useState(() => presets.map((item) => ({ ...item, balance: "" })));
  const [expenseName, setExpenseName] = useState("微信");
  const [incomeName, setIncomeName] = useState("微信");
  const [error, setError] = useState("");
  const activate = useMutation({
    mutationFn: () => {
      const invalid = accounts.find((item) => item.balance.trim() && parseSignedAmountMinor(item.balance) === null);
      if (invalid) throw new Error(`“${invalid.name || "账户"}”的余额格式不正确，最多保留两位小数`);
      const input = accounts.map((item) => ({
        name: item.name.trim(),
        icon: item.icon.trim() || "账",
        currency: item.currency,
        // An empty balance means zero; negative balances (an overdrawn card) are kept as entered.
        openingBalanceMinor: item.balance.trim() ? (parseSignedAmountMinor(item.balance) ?? 0) : 0,
        aliases: []
      }));
      if (input.some((item) => !item.name)) throw new Error("账户名称不能为空");
      if (!input.some((item) => item.currency === "CNY")) throw new Error("至少需要一个人民币账户作为默认收支账户");
      if (
        !input.some((item) => item.currency === "CNY" && item.name === expenseName) ||
        !input.some((item) => item.currency === "CNY" && item.name === incomeName)
      ) {
        throw new Error("请选择有效的默认账户");
      }
      return api.activateFunds({
        accounts: input,
        defaultExpenseAccountName: expenseName,
        defaultIncomeAccountName: incomeName,
        defaultFeeCategoryId: null
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["funds"] });
      await queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "启用失败")
  });

  const update = (index: number, key: "name" | "icon" | "currency" | "balance", value: string) => {
    setAccounts((items) => items.map((item, itemIndex) => (itemIndex === index ? { ...item, [key]: value } : item)));
  };
  const remove = (index: number) => {
    setAccounts((items) => {
      if (items.length === 1) return items;
      const removed = items[index]!;
      const next = items.filter((_, itemIndex) => itemIndex !== index);
      if (expenseName === removed.name) setExpenseName(next[0]!.name);
      if (incomeName === removed.name) setIncomeName(next[0]!.name);
      return next;
    });
  };

  return (
    <section className="funds-activation content-card">
      <div className="funds-activation__intro">
        <span className="funds-hero-icon">
          <WalletCards size={24} />
        </span>
        <div>
          <h2>开始资金追踪</h2>
          <p>填写每个账户现在真实可用的原币余额。启用前的旧账不会被追溯，也不会改变这些余额。</p>
        </div>
      </div>
      <div className="funds-activation__accounts">
        {accounts.map((account, index) => (
          <div className="funds-activation-row" key={index}>
            <input
              className="account-icon-input"
              aria-label={`第 ${index + 1} 个账户图标`}
              value={account.icon}
              maxLength={8}
              onChange={(event) => update(index, "icon", event.target.value)}
            />
            <input
              aria-label={`第 ${index + 1} 个账户名称`}
              value={account.name}
              onChange={(event) => update(index, "name", event.target.value)}
            />
            <label className="funds-currency-field">
              <span>币种</span>
              <select
                aria-label={`第 ${index + 1} 个账户币种`}
                value={account.currency}
                onChange={(event) => update(index, "currency", event.target.value)}
              >
                {accountCurrencies.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>当前余额</span>
              <input
                inputMode="decimal"
                value={account.balance}
                placeholder="0.00"
                onChange={(event) => update(index, "balance", event.target.value.replace(/[^\d.-]/g, ""))}
              />
            </label>
            <button
              className="icon-button danger-icon"
              type="button"
              aria-label={`删除 ${account.name || "账户"}`}
              onClick={() => remove(index)}
              disabled={accounts.length === 1}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="secondary-button"
        type="button"
        onClick={() => setAccounts((items) => [...items, { name: "", icon: "账", currency: "CNY", balance: "" }])}
      >
        <Plus size={16} />
        增加账户
      </button>
      <div className="funds-defaults">
        <label>
          <span>默认支出账户</span>
          <select value={expenseName} onChange={(event) => setExpenseName(event.target.value)}>
            {accounts
              .filter((item) => item.currency === "CNY" && item.name.trim())
              .map((item, index) => (
                <option key={index} value={item.name}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          <span>默认收入账户</span>
          <select value={incomeName} onChange={(event) => setIncomeName(event.target.value)}>
            {accounts
              .filter((item) => item.currency === "CNY" && item.name.trim())
              .map((item, index) => (
                <option key={index} value={item.name}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button
        className="primary-button funds-activate-button"
        type="button"
        disabled={activate.isPending}
        onClick={() => activate.mutate()}
      >
        {activate.isPending ? <LoaderCircle className="spin" size={18} /> : <Check size={18} />}确认启用
      </button>
    </section>
  );
}
