import { Archive, ArchiveRestore, Pencil, RefreshCcw, Trash2 } from "lucide-react";
import type { Account } from "@shared/types";
import { MoneyValue } from "../../components/MoneyValue";

interface AccountGridProps {
  accounts: Account[];
  /** The account whose movements are being filtered, if any. */
  selectedId: string | null;
  /** Default income and expense accounts; they can never be permanently deleted. */
  defaultAccountIds: Array<string | null>;
  onSelect: (accountId: string) => void;
  onEdit: (account: Account) => void;
  onToggleArchive: (account: Account) => void;
  onAdjust: (account: Account) => void;
  onDelete: (account: Account) => void;
}

/** One card per account: tap to filter the movement list, with edit, archive, calibrate and delete actions. */
export function AccountGrid({
  accounts,
  selectedId,
  defaultAccountIds,
  onSelect,
  onEdit,
  onToggleArchive,
  onAdjust,
  onDelete
}: AccountGridProps) {
  return (
    <div className="funds-account-grid">
      {accounts.map((account) => {
        const isSelected = selectedId === account.id;
        const isDefault = defaultAccountIds.includes(account.id);
        return (
          <article
            className={`funds-account-card ${account.isArchived ? "is-archived" : ""} ${isSelected ? "is-selected" : ""}`.trim()}
            key={account.id}
          >
            <button
              type="button"
              className="funds-account-card__select"
              aria-pressed={isSelected}
              title={isSelected ? "显示全部账户的流水" : "只看这个账户的资金流水"}
              onClick={() => onSelect(account.id)}
            >
              <span className="funds-account-card__icon" aria-hidden="true">
                {account.icon}
              </span>
              <span className="funds-account-card__identity">
                <strong>{account.name}</strong>
                <small>
                  {account.currency} 账户
                  {account.isArchived
                    ? " · 已停用"
                    : account.aliases.length
                      ? ` · 别名：${account.aliases.join("、")}`
                      : ""}
                </small>
              </span>
            </button>
            <MoneyValue amountMinor={account.balanceMinor} currency={account.currency} />
            <div className="funds-account-card__actions">
              <button
                className="icon-button"
                type="button"
                aria-label={"编辑 " + account.name}
                onClick={() => onEdit(account)}
              >
                <Pencil size={15} />
              </button>
              <button
                className="icon-button"
                type="button"
                aria-label={(account.isArchived ? "恢复 " : "停用 ") + account.name}
                onClick={() => onToggleArchive(account)}
              >
                {account.isArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
              </button>
              <button
                className="icon-button"
                type="button"
                aria-label={"校准 " + account.name}
                title={account.isArchived ? "请先恢复账户，再校准余额" : "校准账户余额"}
                disabled={account.isArchived}
                onClick={() => onAdjust(account)}
              >
                <RefreshCcw size={15} />
              </button>
              <button
                className="icon-button danger-icon"
                type="button"
                title={
                  !account.isUnused
                    ? "已有资金记录的账户不能永久删除"
                    : isDefault
                      ? "默认收支账户不能永久删除"
                      : "永久删除未使用账户"
                }
                aria-label={"永久删除 " + account.name}
                disabled={!account.isUnused || isDefault}
                onClick={() => onDelete(account)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
}
