import { useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Plus, RefreshCcw, X } from "lucide-react";
import { format } from "date-fns";
import { useNavigate } from "react-router-dom";
import type { Account, AccountMovement, Transfer } from "@shared/types";
import { api } from "../api";
import { formatAccountBalance } from "../components/AccountPicker";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { DangerConfirmDialog } from "../components/DangerConfirmDialog";
import { MoneyValue } from "../components/MoneyValue";
import { useEntry } from "../entry-context";
import { useLedgerClock } from "../ledger-clock";
import { useReducedMotion } from "../motion";
import { AccountGrid } from "./funds/AccountGrid";
import { ActivationPanel } from "./funds/ActivationPanel";
import { AdjustmentsSection } from "./funds/AdjustmentsSection";
import { AccountForm, AdjustmentForm, TransferForm } from "./funds/FundsForms";
import { MovementList } from "./funds/MovementList";
import { TransferList } from "./funds/TransferList";

type FundsSheet =
  | { type: "account"; account?: Account }
  | { type: "transfer"; transfer?: Transfer }
  | { type: "adjust"; account?: Account }
  | null;

/**
 * Funds overview. This file owns the queries, the open sheet and the cross-section
 * actions; each section's markup lives in src/pages/funds/.
 */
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
  // Calibrations have their own section; they are not money actually moving.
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
  const otherCurrencyBalances = (["USD", "USDT", "TWD", "HKD", "PHP", "JPY", "SGD", "GBP"] as const)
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
  const removeTransfer = useMutation({
    mutationFn: (transfer: Transfer) =>
      transfer.deletedAt
        ? api.restoreTransfer(transfer.id, transfer.updatedAt)
        : api.deleteTransfer(transfer.id, transfer.updatedAt),
    onSuccess: async () => {
      setTransferToDelete(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["transactions"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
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

  const summary = summaryQuery.data;
  const defaultAccountIds = [summary.defaultExpenseAccountId, summary.defaultIncomeAccountId];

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
          <MoneyValue amountMinor={summary.totalMinor} />
          {otherCurrencyBalances.length > 0 && <small>其他币种：{otherCurrencyBalances.join(" · ")}</small>}
        </article>
        <article>
          <span>可用账户</span>
          <strong>{summary.accountCount} 个</strong>
          <small>
            {summary.startedOn
              ? `${format(new Date(`${summary.startedOn}T12:00:00`), "yyyy年M月d日")}开始追踪`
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
        <AccountGrid
          accounts={accounts}
          selectedId={accountFilter}
          defaultAccountIds={defaultAccountIds}
          onSelect={selectAccount}
          onEdit={(account) => setSheet({ type: "account", account })}
          onToggleArchive={(account) => archive.mutate(account)}
          onAdjust={(account) => setSheet({ type: "adjust", account })}
          onDelete={(account) => {
            setAccountActionError("");
            setDeleteTarget(account);
          }}
        />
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
          <MovementList
            movements={movementItems}
            accountMap={accountMap}
            filteredAccount={filteredAccount}
            today={today}
            hasNextPage={movementsQuery.hasNextPage}
            isFetchingNextPage={movementsQuery.isFetchingNextPage}
            onLoadMore={() => void movementsQuery.fetchNextPage()}
            onOpenSource={(movement) => void openMovementSource(movement)}
          />
        </section>
        <section className="ledger-section">
          <div className="section-title section-title--row">
            <div>
              <h2>转账记录</h2>
              <p>不同币种按实际扣款和到账记录。人民币账户之间的差额可记录手续费。</p>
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
          <TransferList
            transfers={transfersQuery.data}
            accountMap={accountMap}
            today={today}
            showDeleted={showDeletedTransfers}
            onEdit={(transfer) => setSheet({ type: "transfer", transfer })}
            onRestore={(transfer) => removeTransfer.mutate(transfer)}
            onDelete={(transfer) => {
              removeTransfer.reset();
              setTransferToDelete(transfer);
            }}
          />
          {removeTransfer.isError && !transferToDelete && (
            <p className="form-error" role="alert">
              {removeTransfer.error instanceof Error ? removeTransfer.error.message : "恢复转账失败"}
            </p>
          )}
        </section>
      </div>

      <AdjustmentsSection accountMap={accountMap} />

      {sheet?.type === "account" && (
        <AccountForm
          account={sheet.account}
          today={today}
          isDefault={Boolean(sheet.account && defaultAccountIds.includes(sheet.account.id))}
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
