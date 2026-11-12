import { LoaderCircle } from "lucide-react";
import type { Account, Transaction } from "@shared/types";
import { AccountPicker } from "../AccountPicker";
import { money } from "../../utils";

/** In-sheet prompt shown before unsaved edits are thrown away. */
export function DiscardConfirm({ onKeepEditing, onDiscard }: { onKeepEditing: () => void; onDiscard: () => void }) {
  return (
    <div className="discard-confirm" role="alertdialog" aria-modal="true" aria-labelledby="discard-title">
      <h3 id="discard-title">放弃这次修改？</h3>
      <p>金额和备注不会保存在浏览器中，关闭后本次输入会丢失。</p>
      <div className="confirm-action-group">
        <button className="secondary-button" type="button" onClick={onKeepEditing}>
          继续编辑
        </button>
        <button className="primary-button" type="button" onClick={onDiscard}>
          放弃并关闭
        </button>
      </div>
    </div>
  );
}

interface RefundConfirmProps {
  action: "refund" | "undo";
  transaction: Transaction;
  /** True for untracked (pre-activation or baseline) entries, which have no account to refund into. */
  needsAccount: boolean;
  /** CNY accounts only: a refund of an untracked entry must name the account it actually reached. */
  accounts: Account[];
  accountId: string;
  onAccountChange: (accountId: string) => void;
  error: unknown;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Full refund or undo-refund. Both move funds, so they always ask first. */
export function RefundConfirm({
  action,
  transaction,
  needsAccount,
  accounts,
  accountId,
  onAccountChange,
  error,
  isPending,
  onCancel,
  onConfirm
}: RefundConfirmProps) {
  return (
    <div
      className="discard-confirm refund-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="refund-title"
      aria-describedby="refund-description"
    >
      <h3 id="refund-title">{action === "undo" ? "撤销退款？" : "确认全额退款？"}</h3>
      <p id="refund-description">
        {action === "undo"
          ? `这笔 ${money(transaction.amountMinor)} 会重新计入收支和预算，并从退款账户扣回。`
          : needsAccount
            ? "这笔账发生在资金追踪启用前，没有资金账户。请选择退款实际到账的人民币账户；原账会保留并标记为已退款，不再计入收支和预算。"
            : `原账会保留并标记为已退款，不再计入收支和预算；${money(transaction.amountMinor)} 会退回${transaction.account ? `「${transaction.account.name}」` : "原账户"}。`}
      </p>
      {action === "refund" && needsAccount && (
        <AccountPicker
          className="refund-confirm__account"
          accounts={accounts}
          value={accountId}
          onChange={onAccountChange}
          label="退款到账账户"
          emptyLabel="选择人民币账户"
          required
        />
      )}
      {error != null && (
        <p className="form-error" role="alert">
          {error instanceof Error ? error.message : "操作失败，请稍后重试"}
        </p>
      )}
      <div className="confirm-action-group">
        <button className="secondary-button" type="button" disabled={isPending} onClick={onCancel}>
          取消
        </button>
        <button
          className="primary-button"
          type="button"
          disabled={isPending || (action === "refund" && needsAccount && !accountId)}
          onClick={onConfirm}
        >
          {isPending && <LoaderCircle className="spin" size={17} />}
          {action === "undo" ? "撤销退款" : "确认全额退款"}
        </button>
      </div>
    </div>
  );
}
