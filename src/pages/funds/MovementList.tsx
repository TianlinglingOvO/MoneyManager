import { ArrowDownLeft, ArrowUpRight, LoaderCircle } from "lucide-react";
import type { Account, AccountMovement } from "@shared/types";
import { formatAccountBalance } from "../../components/AccountPicker";
import { shortDate } from "./format";

const movementSourceLabels: Record<AccountMovement["sourceType"], string> = {
  transaction: "账目",
  loan: "借出",
  loan_repayment: "还款",
  transfer: "转账",
  adjustment: "余额校准"
};

/** Later appends for the same source and account; the first movement carries no tag. */
const movementRevisionLabels: Partial<Record<NonNullable<AccountMovement["revision"]>, string>> = {
  change: "修改差额",
  reversal: "冲销",
  restore: "恢复"
};

interface MovementListProps {
  movements: AccountMovement[];
  accountMap: Map<string, Account>;
  /** Set when the list is filtered to one account, which then hides the per-row account name. */
  filteredAccount: Account | undefined;
  today: string;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  onOpenSource: (movement: AccountMovement) => void;
}

/** Append-only account movements, newest first. Rows open the transaction or transfer they came from. */
export function MovementList({
  movements,
  accountMap,
  filteredAccount,
  today,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onOpenSource
}: MovementListProps) {
  return (
    <div
      className="funds-movement-list"
      onScroll={(event) => {
        const node = event.currentTarget;
        if (node.scrollTop + node.clientHeight < node.scrollHeight - 48) return;
        if (hasNextPage && !isFetchingNextPage) onLoadMore();
      }}
    >
      {movements.map((movement) => {
        const accountName = movement.accountName ?? accountMap.get(movement.accountId)?.name ?? "账户";
        const sourceLabel = movementSourceLabels[movement.sourceType];
        const revisionLabel = movement.revision ? movementRevisionLabels[movement.revision] : undefined;
        const amountLabel = `${movement.deltaMinor >= 0 ? "+" : "−"}${formatAccountBalance(Math.abs(movement.deltaMinor), movement.currency)}`;
        const dateLabel = shortDate(movement.localDate, today);
        return (
          <button
            type="button"
            className="funds-movement-row"
            key={movement.id}
            aria-label={`${movement.description ?? sourceLabel}，${accountName}，${dateLabel}，${amountLabel}${revisionLabel ? `，${revisionLabel}` : ""}。查看来源`}
            onClick={() => onOpenSource(movement)}
          >
            <span className={movement.deltaMinor >= 0 ? "is-in" : "is-out"}>
              {movement.deltaMinor >= 0 ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
            </span>
            <span className="funds-movement-row__body">
              <strong>{movement.description ?? sourceLabel}</strong>
              <small>
                {filteredAccount ? "" : `${accountName} · `}
                {dateLabel} · {sourceLabel}
                {revisionLabel && <em className="funds-movement-tag">{revisionLabel}</em>}
                {movement.sourceDeleted && <em className="funds-movement-tag is-muted">已删除</em>}
              </small>
            </span>
            <b className={movement.deltaMinor >= 0 ? "income-text" : "expense-text"}>{amountLabel}</b>
          </button>
        );
      })}
      {movements.length === 0 && (
        <p className="muted-copy">{filteredAccount ? "这个账户还没有资金流水。" : "还没有资金流水。"}</p>
      )}
      {hasNextPage && (
        <button
          className="secondary-button funds-movements-load-more"
          type="button"
          disabled={isFetchingNextPage}
          onClick={onLoadMore}
        >
          {isFetchingNextPage ? (
            <>
              <LoaderCircle className="spin" size={16} />
              加载中
            </>
          ) : (
            "加载更多"
          )}
        </button>
      )}
    </div>
  );
}
