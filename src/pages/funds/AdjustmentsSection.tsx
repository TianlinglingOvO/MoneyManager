import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, LoaderCircle, Undo2 } from "lucide-react";
import type { Account, AccountAdjustment } from "@shared/types";
import { api } from "../../api";
import { formatAccountBalance } from "../../components/AccountPicker";

/**
 * Collapsed history of balance calibrations. They are kept apart from ordinary movements,
 * load only once the section is opened, and only the latest one per account can be undone.
 */
export function AdjustmentsSection({ accountMap }: { accountMap: Map<string, Account> }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [actionError, setActionError] = useState("");
  const adjustmentsQuery = useInfiniteQuery({
    queryKey: ["funds", "adjustments"],
    queryFn: ({ pageParam }) => api.accountAdjustments({ page: pageParam, pageSize: 30 }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.pageSize < lastPage.total ? lastPage.page + 1 : undefined,
    enabled: open
  });
  const adjustments = adjustmentsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const undoAdjustment = useMutation({
    mutationFn: (adjustment: AccountAdjustment) =>
      api.undoAccountAdjustment(adjustment.id, {
        expectedUpdatedAt: adjustment.updatedAt,
        requestId: crypto.randomUUID()
      }),
    onSuccess: async () => {
      setActionError("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["funds", "adjustments"] }),
        queryClient.invalidateQueries({ queryKey: ["funds", "movements"] }),
        queryClient.invalidateQueries({ queryKey: ["funds", "summary"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["insights"] })
      ]);
    },
    onError: (reason) => setActionError(reason instanceof Error ? reason.message : "校准撤销失败")
  });

  return (
    <section className="ledger-section funds-adjustments-section">
      <button
        className="funds-adjustments-toggle"
        type="button"
        aria-expanded={open}
        aria-controls="funds-adjustments-panel"
        onClick={() => setOpen((value) => !value)}
      >
        <div>
          <strong className="funds-adjustments-toggle__title">余额校准记录</strong>
          <p>独立保存余额修正，不计入普通资金流水和收支统计。</p>
        </div>
        <ChevronDown className={open ? "is-open" : ""} size={20} />
      </button>
      {open && (
        <div id="funds-adjustments-panel" className="funds-adjustments-panel">
          {actionError && (
            <p className="form-error" role="alert">
              {actionError}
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
              {adjustments.map((adjustment) => {
                const account = accountMap.get(adjustment.accountId);
                const accountName = adjustment.accountName ?? account?.name ?? "账户";
                const currency = adjustment.currency ?? account?.currency ?? "CNY";
                return (
                  <article className="funds-adjustment-row" key={adjustment.id}>
                    <div>
                      <strong>{accountName}</strong>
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
                      aria-label={"撤销 " + accountName + " " + adjustment.localDate + " 的余额校准"}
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
              {adjustments.length === 0 && <p className="muted-copy">还没有余额校准记录。</p>}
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
  );
}
