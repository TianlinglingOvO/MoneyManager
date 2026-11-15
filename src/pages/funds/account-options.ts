import type { AccountCurrency } from "@shared/types";

export const accountCurrencies: Array<{ value: AccountCurrency; label: string }> = [
  { value: "CNY", label: "CNY 人民币" },
  { value: "USD", label: "USD 美元" },
  { value: "USDT", label: "USDT 泰达币" },
  { value: "TWD", label: "TWD 新台币" },
  { value: "HKD", label: "HKD 港元" },
  { value: "PHP", label: "PHP 菲律宾比索" },
  { value: "JPY", label: "JPY 日元" },
  { value: "SGD", label: "SGD 新加坡元" },
  { value: "GBP", label: "GBP 英镑" }
];

/** Suggested accounts on the activation screen; the user can rename, remove or add to them. */
export const presets: Array<{ name: string; icon: string; currency: AccountCurrency }> = [
  { name: "微信", icon: "微", currency: "CNY" },
  { name: "支付宝", icon: "支", currency: "CNY" },
  { name: "建设银行", icon: "建", currency: "CNY" },
  { name: "招商银行", icon: "招", currency: "CNY" }
];
