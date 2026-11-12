import { useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Archive,
  ArchiveRestore,
  ChevronDown,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCcw,
  Trash2,
  Undo2,
  X
} from "lucide-react";
import { format } from "date-fns";
import { useNavigate } from "react-router-dom";
import type { Account, AccountAdjustment, AccountMovement, Transfer } from "@shared/types";
import { api } from "../api";
import { formatAccountBalance } from "../components/AccountPicker";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { DangerConfirmDialog } from "../components/DangerConfirmDialog";
import { MoneyValue } from "../components/MoneyValue";
import { useEntry } from "../entry-context";
import { useLedgerClock } from "../ledger-clock";
import { useReducedMotion } from "../motion";
import { money } from "../utils";
import { ActivationPanel } from "./funds/ActivationPanel";
import { AccountForm, AdjustmentForm, TransferForm } from "./funds/FundsForms";

type FundsSheet =
  | { type: "account"; account?: Account }
  | { type: "transfer"; transfer?: Transfer }
  | { type: "adjust"; account?: Account }
  | null;

const movementSourceLabels: Record<AccountMovement["sourceType"], string> = {
  transaction: "账目",
  loan: "借出",
  loan_repayment: "还款",
  transfer: "转账",
  adjustment: "余额校准"
};

const movementRevisionLabels: Partial<Record<NonNullable<AccountMovement["revision"]>, string>> = {
  change: "修改差额",
  reversal: "冲销",
  restore: "恢复"
};

export function FundsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { openEntry } = useEntry();
  const reducedMotion = useReducedMotion();
  const { today } = useLedgerClock();
  const [sheet, setSheet] = useState<FundsSheet>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [showDeletedTransfers, setShowDeletedTransfers] = useState(false);
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  const [movementError, setMovementError] = useState("");
  const [accountActionError, setAccountActionError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);
  const [showAdjustments, setShowAdjustments] = useState(false);
  const [adjustmentActionError, setAdjustmentActionError] = useState("");
  const [transferToDelete, setTransferToDelete] = useState<Transfer | null>(null);
  const summaryQuery = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary });
  // Archived accounts are always loaded so transfer and movement rows can still name them; the toggle only filters the grid.
  const accountsQuery = useQuery({
    queryKey: ["accounts", "with-archived"],
    queryFn: () => api.accounts(true),
    enabled: summaryQuery.data?.enabled === true
  });
  const movementsQuery = useInfiniteQuery({
    queryKey: ["funds", "movements", accountFilter ?? "all"],
    queryFn: ({ pageParam }) =>
      api.accountMovements({ accountId: accountFilter ?? undefined, page: pageParam, pageSize: 30, sort: "recent" }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.pageSize < lastPage.total ? lastPage.page + 1 : undefined,
    enabled: summaryQuery.data?.enabled === true
  });
  const transfersQuery = useQuery({
    queryKey: ["funds", "transfers", showDeletedTransfers],
    queryFn: () => api.transfers(showDeletedTransfers),
    enabled: summaryQuery.data?.enabled === true
  });
  const adjustmentsQuery = useInfiniteQuery({
    queryKey: ["funds", "adjustments"],
    queryFn: ({ pageParam }) => api.accountAdjustments({ page: pageParam, pageSize: 30 }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.pageSize < lastPage.total ? lastPage.page + 1 : undefined,
    enabled: summaryQuery.data?.enabled === true && showAdjustments
  });
  const adjustmentItems = adjustmentsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const movementItems = (movementsQuery.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (movement) => movement.sourceType !== "adjustment"
  );
  const allAccounts = useMemo(
    () => accountsQuery.data ?? summaryQuery.data?.accounts ?? [],
    [accountsQuery.data, summaryQuery.data]
  );
  const archivedCount = allAccounts.filter((item) => item.isArchived).length;
  const accounts = showArchived ? allAccounts : allAccounts.filter((item) => !item.isArchived);
  const activeAccounts = allAccounts.filter((item) => !item.isArchived);
  const accountMap = useMemo(() => new Map(allAccounts.map((item) => [item.id, item])), [allAccounts]);
  const filteredAccount = accountFilter ? accountMap.get(accountFilter) : undefined;
  const shortDate = (value: string) =>
    format(new Date(`${value}T12:00:00`), value.slice(0, 4) === today.slice(0, 4) ? "M月d日" : "yyyy年M月d日");
  const selectAccount = (accountId: string) => {
    setMovementError("");
    setAccountFilter((current) => (current === accountId ? null : accountId));
    window.requestAnimationFrame(() =>
      document
        .getElementById("funds-movements")
        ?.scrollIntoView?.({ behavior: reducedMotion ? "auto" : "smooth", block: "start" })
    );
  };
  const openMovementSource = async (movement: AccountMovement) => {
    setMovementError("");
    if (movement.sourceType === "transaction") {
      if (movement.sourceDeleted) {
        navigate("/bills?view=trash");
        return;
      }
      try {
        openEntry(
          await queryClient.fetchQuery({
            queryKey: ["transaction", movement.sourceId],
            queryFn: () => api.transaction(movement.sourceId)
          })
        );
      } catch {
        setMovementError("这笔账暂时无法打开，请稍后重试。");
      }
      return;
    }
    if (movement.sourceType === "transfer") {
      const transfer = transfersQuery.data?.find((item) => item.id === movement.sourceId);
      if (transfer && !transfer.deletedAt) setSheet({ type: "transfer", transfer });
      else setShowDeletedTransfers(true);
      return;
    }
    if (movement.sourceType === "loan" || movement.sourceType === "loan_repayment") navigate("/matters?tab=loans");
  };
  const otherCurrencyBalances = (["USD", "USDT"] as const)
    .filter((currency) => (summaryQuery.data?.currencyTotals[currency] ?? 0) !== 0)
    .map((currency) => formatAccountBalance(summaryQuery.data!.currencyTotals[currency], currency));
  const archive = useMutation({
    mutationFn: (account: Account) =>
      account.isArchived
        ? api.restoreAccount(account.id, account.updatedAt)
        : api.archiveAccount(account.id, account.updatedAt),
    onSuccess: async () => {
      setAccountActionError("");
      await queryClient.invalidateQueries({ queryKey: ["funds"] });
      await queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (reason) => setAccountActionError(reason instanceof Error ? reason.message : "账户操作失败")
  });
  const removeAccount = useMutation({
    mutationFn: (account: Account) => api.deleteAccount(account.id, account.updatedAt),
    onSuccess: async () => {
      setDeleteTarget(null);
      setAccountActionError("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
    },
    onError: (reason) => setAccountActionError(reason instanceof Error ? reason.message : "账户删除失败")
  });
  const undoAdjustment = useMutation({
    mutationFn: (adjustment: AccountAdjustment) =>
      api.undoAccountAdjustment(adjustment.id, {
        expectedUpdatedAt: adjustment.updatedAt,
        requestId: crypto.randomUUID()
      }),
    onSuccess: async () => {
      setAdjustmentActionError("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds", "adjustments"] }),
        queryClient.invalidateQueries({ queryKey: ["funds", "movements"] }),
        queryClient.invalidateQueries({ queryKey: ["funds", "summary"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
    },
    onError: (reason) => setAdjustmentActionError(reason instanceof Error ? reason.message : "校准撤销失败")
  });

  const removeTransfer = useMutation({
    mutationFn: (transfer: Transfer) =>
      transfer.deletedAt
        ? api.restoreTransfer(transfer.id, transfer.updatedAt)
        : api.deleteTransfer(transfer.id, transfer.updatedAt),
    onSuccess: () => {
      setTransferToDelete(null);
      void queryClient.invalidateQueries({ queryKey: ["funds"] });
      void queryClient.invalidateQueries({ queryKey: ["transactions"] });
    }
  });

  if (summaryQuery.isLoading)
    return (
      <div className="page">
        <div className="skeleton page-skeleton" />
      </div>
    );
  if (!summaryQuery.data?.enabled)
    return (
      <div className="page funds-page">
        <header className="page-heading">
          <p className="eyebrow">资金</p>
          <h1>可用资金</h1>
          <p>记录各账户现在真正可用的余额；人民币总额与外币余额分开显示。</p>
        </header>
        <ActivationPanel />
      </div>
    );

  return (
    <div className="page funds-page">
      <header className="page-heading page-heading--row">
        <div>
          <p className="eyebrow">资金</p>
          <h1>可用资金</h1>
          <p>余额按账户币种记录，并随记账、转账、借款和还款自动更新。</p>
        </div>
        <div className="funds-heading-actions">
          <button className="secondary-button" type="button" onClick={() => setSheet({ type: "adjust" })}>
            <RefreshCcw size={17} />
            校准
          </button>
          <button className="primary-button" type="button" onClick={() => setSheet({ type: "transfer" })}>
            <ArrowLeftRight size={17} />
            转账
          </button>
        </div>
      </header>

      <section className="funds-summary">
        <article className="funds-summary__total">
          <span>人民币可用资金</span>
          <MoneyValue amountMinor={summaryQuery.data.totalMinor} />
          {otherCurrencyBalances.length > 0 && <small>其他币种：{otherCurrencyBalances.join(" · ")}</small>}
        </article>
        <article>
          <span>可用账户</span>
          <strong>{summaryQuery.data.accountCount} 个</strong>
          <small>
            {summaryQuery.data.startedOn
              ? `${format(new Date(`${summaryQuery.data.startedOn}T12:00:00`), "yyyy年M月d日")}开始追踪`
              : "资金追踪已启用"}
          </small>
        </article>
        <button type="button" onClick={() => setSheet({ type: "account" })}>
          <Plus size={18} />
          <span>新增账户</span>
        </button>
      </section>

      <section className="ledger-section">
        <div className="section-title section-title--row">
          <div>
            <h2>账户</h2>
            <p>点账户可只看它的资金流水。负数余额允许保留，但会在账本体检中提示。</p>
          </div>
          {archivedCount > 0 && (
            <button
              className="text-button"
              type="button"
              aria-pressed={showArchived}
              onClick={() => setShowArchived((value) => !value)}
            >
              {showArchived ? "隐藏停用账户" : `查看停用账户（${archivedCount}）`}
            </button>
          )}
        </div>
        {accountActionError && (
          <p className="form-error" role="alert">
            {accountActionError}
          </p>
        )}
        <div className="funds-account-grid">
          {accounts.map((account) => (
            <article
              className={`funds-account-card ${account.isArchived ? "is-archived" : ""} ${accountFilter === account.id ? "is-selected" : ""}`.trim()}
              key={account.id}
            >
              <button
                type="button"
                className="funds-account-card__select"
                aria-pressed={accountFilter === account.id}
                title={accountFilter === account.id ? "显示全部账户的流水" : "只看这个账户的资金流水"}
                onClick={() => selectAccount(account.id)}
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
                  onClick={() => setSheet({ type: "account", account })}
                >
                  <Pencil size={15} />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={(account.isArchived ? "恢复 " : "停用 ") + account.name}
                  onClick={() => archive.mutate(account)}
                >
                  {account.isArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={"校准 " + account.name}
                  title={account.isArchived ? "请先恢复账户，再校准余额" : "校准账户余额"}
                  disabled={account.isArchived}
                  onClick={() => setSheet({ type: "adjust", account })}
                >
                  <RefreshCcw size={15} />
                </button>
                <button
                  className="icon-button danger-icon"
                  type="button"
                  title={
                    !account.isUnused
                      ? "已有资金记录的账户不能永久删除"
                      : summaryQuery.data.defaultExpenseAccountId === account.id ||
                          summaryQuery.data.defaultIncomeAccountId === account.id
                        ? "默认收支账户不能永久删除"
                        : "永久删除未使用账户"
                  }
                  aria-label={"永久删除 " + account.name}
                  disabled={
                    !account.isUnused ||
                    summaryQuery.data.defaultExpenseAccountId === account.id ||
                    summaryQuery.data.defaultIncomeAccountId === account.id
                  }
                  onClick={() => {
                    setAccountActionError("");
                    setDeleteTarget(account);
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <div className="funds-columns">
        <section className="ledger-section" id="funds-movements">
          <div className="section-title section-title--row">
            <div>
              <h2>{filteredAccount ? `${filteredAccount.name}的资金流水` : "最近资金流水"}</h2>
              <p>记账、转账、借款和还款，不含余额校准。点一行可打开对应的账目或转账。</p>
            </div>
            {filteredAccount && (
              <button type="button" className="text-button funds-filter-chip" onClick={() => setAccountFilter(null)}>
                <X size={14} />
                全部账户
              </button>
            )}
          </div>
          {movementError && (
            <p className="form-error" role="alert">
              {movementError}
            </p>
          )}
          <div
            className="funds-movement-list"
            onScroll={(event) => {
              const node = event.currentTarget;
              if (node.scrollTop + node.clientHeight < node.scrollHeight - 48) return;
              if (movementsQuery.hasNextPage && !movementsQuery.isFetchingNextPage) void movementsQuery.fetchNextPage();
            }}
          >
            {movementItems.map((movement) => {
              const accountName = movement.accountName ?? accountMap.get(movement.accountId)?.name ?? "账户";
              const sourceLabel = movementSourceLabels[movement.sourceType];
              const revisionLabel = movement.revision ? movementRevisionLabels[movement.revision] : undefined;
              const amountLabel = `${movement.deltaMinor >= 0 ? "+" : "−"}${formatAccountBalance(Math.abs(movement.deltaMinor), movement.currency)}`;
              return (
                <button
                  type="button"
                  className="funds-movement-row"
                  key={movement.id}
                  aria-label={`${movement.description ?? sourceLabel}，${accountName}，${shortDate(movement.localDate)}，${amountLabel}${revisionLabel ? `，${revisionLabel}` : ""}。查看来源`}
                  onClick={() => void openMovementSource(movement)}
                >
                  <span className={movement.deltaMinor >= 0 ? "is-in" : "is-out"}>
                    {movement.deltaMinor >= 0 ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
                  </span>
                  <span className="funds-movement-row__body">
                    <strong>{movement.description ?? sourceLabel}</strong>
                    <small>
                      {filteredAccount ? "" : `${accountName} · `}
                      {shortDate(movement.localDate)} · {sourceLabel}
                      {revisionLabel && <em className="funds-movement-tag">{revisionLabel}</em>}
                      {movement.sourceDeleted && <em className="funds-movement-tag is-muted">已删除</em>}
                    </small>
                  </span>
                  <b className={movement.deltaMinor >= 0 ? "income-text" : "expense-text"}>{amountLabel}</b>
                </button>
              );
            })}
            {movementItems.length === 0 && (
              <p className="muted-copy">{filteredAccount ? "这个账户还没有资金流水。" : "还没有资金流水。"}</p>
            )}
            {movementsQuery.hasNextPage && (
              <button
                className="secondary-button funds-movements-load-more"
                type="button"
                disabled={movementsQuery.isFetchingNextPage}
                onClick={() => movementsQuery.fetchNextPage()}
              >
                {movementsQuery.isFetchingNextPage ? (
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
        </section>
        <section className="ledger-section">
          <div className="section-title section-title--row">
            <div>
              <h2>转账记录</h2>
              <p>人民币账户的扣到账差额可记录手续费；外币按原币等额转账。</p>
            </div>
            <button
              type="button"
              className="text-button"
              aria-pressed={showDeletedTransfers}
              onClick={() => setShowDeletedTransfers((value) => !value)}
            >
              {showDeletedTransfers ? "隐藏已删除" : "显示已删除"}
            </button>
          </div>
          <div className="funds-transfer-list">
            {(transfersQuery.data ?? []).map((transfer) => {
              const fromAccount = accountMap.get(transfer.fromAccountId);
              const toAccount = accountMap.get(transfer.toAccountId);
              const currency = transfer.currency;
              return (
                <div className={`funds-transfer-row ${transfer.deletedAt ? "is-deleted" : ""}`} key={transfer.id}>
                  <div>
                    <strong>
                      {fromAccount?.name ?? "账户"} → {toAccount?.name ?? "账户"}
                    </strong>
                    <small>
                      {shortDate(transfer.localDate)}
                      {transfer.feeMinor && currency === "CNY" ? ` · 手续费 ${money(transfer.feeMinor)}` : ""}
                      {transfer.note ? ` · ${transfer.note}` : ""}
                    </small>
                  </div>
                  <b>{formatAccountBalance(transfer.creditedMinor, currency)}</b>
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={transfer.deletedAt ? "恢复转账" : "编辑转账"}
                    onClick={() =>
                      transfer.deletedAt ? removeTransfer.mutate(transfer) : setSheet({ type: "transfer", transfer })
                    }
                  >
                    {transfer.deletedAt ? <ArchiveRestore size={15} /> : <Pencil size={15} />}
                  </button>
                  {!transfer.deletedAt && (
                    <button
                      className="icon-button danger-icon"
                      type="button"
                      aria-label="删除转账"
                      onClick={() => {
                        removeTransfer.reset();
                        setTransferToDelete(transfer);
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              );
            })}
            {transfersQuery.data?.length === 0 && (
              <p className="muted-copy">{showDeletedTransfers ? "没有转账记录。" : "还没有转账记录。"}</p>
            )}
          </div>
        </section>
      </div>

      <section className="ledger-section funds-adjustments-section">
        <button
          className="funds-adjustments-toggle"
          type="button"
          aria-expanded={showAdjustments}
          aria-controls="funds-adjustments-panel"
          onClick={() => setShowAdjustments((value) => !value)}
        >
          <div>
            <strong className="funds-adjustments-toggle__title">余额校准记录</strong>
            <p>独立保存余额修正，不计入普通资金流水和收支统计。</p>
          </div>
          <ChevronDown className={showAdjustments ? "is-open" : ""} size={20} />
        </button>
        {showAdjustments && (
          <div id="funds-adjustments-panel" className="funds-adjustments-panel">
            {adjustmentActionError && (
              <p className="form-error" role="alert">
                {adjustmentActionError}
              </p>
            )}
            {adjustmentsQuery.isLoading ? (
              <div className="skeleton funds-adjustments-skeleton" />
            ) : adjustmentsQuery.isError ? (
              <p className="form-error" role="alert">
                校准记录加载失败，请稍后重试。
              </p>
            ) : (
              <div className="funds-adjustment-list">
                {adjustmentItems.map((adjustment) => {
                  const adjustmentAccount = accountMap.get(adjustment.accountId);
                  const currency = adjustment.currency ?? adjustmentAccount?.currency ?? "CNY";
                  return (
                    <article className="funds-adjustment-row" key={adjustment.id}>
                      <div>
                        <strong>{adjustment.accountName ?? adjustmentAccount?.name ?? "账户"}</strong>
                        <small>
                          {adjustment.localDate}
                          {adjustment.note ? " · " + adjustment.note : ""}
                        </small>
                      </div>
                      <div className="funds-adjustment-row__balances">
                        <span>
                          {formatAccountBalance(adjustment.balanceBeforeMinor, currency)} →{" "}
                          {formatAccountBalance(adjustment.targetBalanceMinor, currency)}
                        </span>
                        <b className={adjustment.deltaMinor >= 0 ? "income-text" : "expense-text"}>
                          {adjustment.deltaMinor >= 0 ? "+" : "−"}
                          {formatAccountBalance(Math.abs(adjustment.deltaMinor), currency)}
                        </b>
                      </div>
                      <button
                        className="secondary-button funds-adjustment-undo"
                        type="button"
                        aria-label={
                          "撤销 " +
                          (adjustment.accountName ?? adjustmentAccount?.name ?? "账户") +
                          " " +
                          adjustment.localDate +
                          " 的余额校准"
                        }
                        disabled={!adjustment.canUndo || undoAdjustment.isPending}
                        title={adjustment.canUndo ? "撤销这条最新校准" : "每个账户只能撤销最新一条校准"}
                        onClick={() => undoAdjustment.mutate(adjustment)}
                      >
                        <Undo2 size={15} />
                        撤销
                      </button>
                    </article>
                  );
                })}
                {adjustmentItems.length === 0 && <p className="muted-copy">还没有余额校准记录。</p>}
                {adjustmentsQuery.hasNextPage && (
                  <button
                    className="secondary-button funds-adjustments-load-more"
                    type="button"
                    disabled={adjustmentsQuery.isFetchingNextPage}
                    onClick={() => adjustmentsQuery.fetchNextPage()}
                  >
                    {adjustmentsQuery.isFetchingNextPage ? (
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
            )}
          </div>
        )}
      </section>

      {sheet?.type === "account" && (
        <AccountForm
          account={sheet.account}
          today={today}
          isDefault={Boolean(
            sheet.account &&
            (summaryQuery.data.defaultExpenseAccountId === sheet.account.id ||
              summaryQuery.data.defaultIncomeAccountId === sheet.account.id)
          )}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.type === "transfer" && (
        <TransferForm
          accounts={activeAccounts}
          transfer={sheet.transfer}
          today={today}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.type === "adjust" && (
        <AdjustmentForm
          accounts={activeAccounts}
          account={sheet.account}
          today={today}
          onClose={() => setSheet(null)}
        />
      )}

      {deleteTarget && (
        <DangerConfirmDialog
          title="永久删除资金账户"
          description={"“" + deleteTarget.name + "”没有任何资金记录。删除后无法恢复，账户的初始余额会被直接丢弃。"}
          details={
            <>
              <span>将丢弃的账户余额</span>
              <strong>{formatAccountBalance(deleteTarget.openingBalanceMinor, deleteTarget.currency)}</strong>
            </>
          }
          confirmLabel="永久删除"
          isPending={removeAccount.isPending}
          error={accountActionError || null}
          onConfirm={() => removeAccount.mutate(deleteTarget)}
          onClose={() => {
            if (!removeAccount.isPending) {
              setDeleteTarget(null);
              setAccountActionError("");
            }
          }}
        />
      )}
      <ConfirmSheet
        open={Boolean(transferToDelete)}
        title="删除转账"
        closeLabel="关闭删除转账确认"
        description="删除转账会同时冲销本金和手续费的资金影响。之后可在“转账记录 → 显示已删除”中找到并恢复这笔转账。"
        confirmLabel="删除转账"
        danger
        isPending={removeTransfer.isPending}
        error={
          removeTransfer.isError
            ? removeTransfer.error instanceof Error
              ? removeTransfer.error.message
              : "删除转账失败"
            : null
        }
        onConfirm={() => transferToDelete && removeTransfer.mutate(transferToDelete)}
        onClose={() => {
          if (!removeTransfer.isPending) setTransferToDelete(null);
        }}
      />
    </div>
  );
}

export default FundsPage;
