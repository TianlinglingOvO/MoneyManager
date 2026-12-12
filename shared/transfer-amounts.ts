import type { AccountCurrency } from "./types";

export function transferFeeMinor(
  fromCurrency: string,
  toCurrency: string,
  debitedMinor: number,
  creditedMinor: number
) {
  return fromCurrency === "CNY" && toCurrency === "CNY" ? Math.max(0, debitedMinor - creditedMinor) : 0;
}

export function transferAmountError(
  fromCurrency: AccountCurrency,
  toCurrency: AccountCurrency,
  debitedMinor: number,
  creditedMinor: number
): string | null {
  if (fromCurrency !== toCurrency) return null;
  if (fromCurrency === "CNY") return debitedMinor < creditedMinor ? "到账金额不能大于实际扣款金额" : null;
  return debitedMinor === creditedMinor ? null : "同币种外币转账的扣款与到账金额必须相同";
}
