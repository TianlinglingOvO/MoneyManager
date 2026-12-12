import type { Transaction } from "../shared/types";
import { transferFeeMinor } from "../shared/transfer-amounts";
import { minorToDecimal, toCsv } from "./csv";
import type { FundsExport } from "./funds";

/** Spreadsheet export of ledger transactions; used by the full export and by "导出当前视图". */
export function transactionsCsv(transactions: Transaction[]): string {
  return toCsv([
    ["日期", "类型", "金额（元）", "分类", "备注", "来源", "删除时间", "账户币种", "账本金额（CNY）", "账户实际金额"],
    ...transactions.map((item) => [
      item.localDate,
      item.kind === "income" ? "收入" : "支出",
      minorToDecimal(item.amountMinor),
      item.category?.name ?? "",
      item.note ?? "",
      item.source,
      item.deletedAt ?? "",
      item.account?.currency ?? "",
      minorToDecimal(item.amountMinor),
      item.accountAmountMinor == null ? "" : minorToDecimal(item.accountAmountMinor)
    ])
  ]);
}

function accountNames(funds: FundsExport): Map<string, string> {
  return new Map(funds.accounts.map((account) => [String(account.id), String(account.name)]));
}

/** Account movements without balance calibrations, which are not money actually moving. */
export function movementsCsv(funds: FundsExport): string {
  const names = accountNames(funds);
  return toCsv([
    ["日期", "账户", "变化金额（元）", "来源类型", "来源 ID", "创建时间", "币种"],
    ...funds.movements
      .filter((movement) => movement.sourceType !== "adjustment")
      .map((movement) => [
        movement.localDate,
        names.get(String(movement.accountId)) ?? "",
        minorToDecimal(Number(movement.deltaMinor)),
        movement.sourceType,
        movement.sourceId,
        movement.createdAt,
        movement.currency
      ])
  ]);
}

export function transfersCsv(funds: FundsExport): string {
  const names = accountNames(funds);
  return toCsv([
    [
      "日期",
      "转出账户",
      "转入账户",
      "扣款金额（元）",
      "到账金额（元）",
      "手续费（元）",
      "备注",
      "删除时间",
      "币种",
      "到账币种"
    ],
    ...funds.transfers.map((transfer) => [
      transfer.localDate,
      names.get(String(transfer.fromAccountId)) ?? "",
      names.get(String(transfer.toAccountId)) ?? "",
      minorToDecimal(Number(transfer.debitedMinor)),
      minorToDecimal(Number(transfer.creditedMinor)),
      minorToDecimal(
        transferFeeMinor(
          String(transfer.currency),
          String(transfer.toCurrency),
          Number(transfer.debitedMinor),
          Number(transfer.creditedMinor)
        )
      ),
      transfer.note ?? "",
      transfer.deletedAt ?? "",
      transfer.currency,
      transfer.toCurrency
    ])
  ]);
}
