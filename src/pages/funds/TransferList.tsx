import { ArchiveRestore, Pencil, Trash2 } from "lucide-react";
import type { Account, Transfer } from "@shared/types";
import { formatAccountBalance } from "../../components/AccountPicker";
import { money } from "../../utils";
import { shortDate } from "./format";

interface TransferListProps {
  /** Undefined while the first page is loading, so the empty-state line is not shown too early. */
  transfers: Transfer[] | undefined;
  accountMap: Map<string, Account>;
  today: string;
  showDeleted: boolean;
  onEdit: (transfer: Transfer) => void;
  onRestore: (transfer: Transfer) => void;
  onDelete: (transfer: Transfer) => void;
}

/** Transfers between accounts. A deleted transfer stays listed (when shown) so it can be restored. */
export function TransferList({
  transfers,
  accountMap,
  today,
  showDeleted,
  onEdit,
  onRestore,
  onDelete
}: TransferListProps) {
  return (
    <div className="funds-transfer-list">
      {(transfers ?? []).map((transfer) => {
        const fromAccount = accountMap.get(transfer.fromAccountId);
        const toAccount = accountMap.get(transfer.toAccountId);
        const currency = transfer.currency;
        const isExchange = currency !== transfer.toCurrency;
        return (
          <div className={`funds-transfer-row ${transfer.deletedAt ? "is-deleted" : ""}`} key={transfer.id}>
            <div>
              <strong>
                {fromAccount?.name ?? "账户"} → {toAccount?.name ?? "账户"}
              </strong>
              {isExchange && <small>扣款 {formatAccountBalance(transfer.debitedMinor, currency)}</small>}
              <small>
                {shortDate(transfer.localDate, today)}
                {transfer.feeMinor && currency === "CNY" ? ` · 手续费 ${money(transfer.feeMinor)}` : ""}
                {transfer.note ? ` · ${transfer.note}` : ""}
              </small>
            </div>
            <b>{formatAccountBalance(transfer.creditedMinor, transfer.toCurrency)}</b>
            <button
              className="icon-button"
              type="button"
              aria-label={transfer.deletedAt ? "恢复转账" : "编辑转账"}
              onClick={() => (transfer.deletedAt ? onRestore(transfer) : onEdit(transfer))}
            >
              {transfer.deletedAt ? <ArchiveRestore size={15} /> : <Pencil size={15} />}
            </button>
            {!transfer.deletedAt && (
              <button
                className="icon-button danger-icon"
                type="button"
                aria-label="删除转账"
                onClick={() => onDelete(transfer)}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        );
      })}
      {transfers?.length === 0 && <p className="muted-copy">{showDeleted ? "没有转账记录。" : "还没有转账记录。"}</p>}
    </div>
  );
}
