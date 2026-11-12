import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowDownLeft,
  ChevronDown,
  CircleDollarSign,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  WalletCards
} from "lucide-react";
import type { Borrower, Loan, LoanRepayment } from "@shared/types";
import { api } from "../../api";
import { offerUndo, useToast } from "../../toast-context";
import { money } from "../../utils";
import { dateLabel, listOf } from "./shared";
import { LoanForm } from "./LoanForm";
import { RepaymentForm } from "./RepaymentForm";

function LoanRepaymentHistory({ loan }: { loan: Loan }) {
  const queryClient = useQueryClient();
  const notify = useToast();
  const [showTrash, setShowTrash] = useState(false);
  const active = loan.repayments;
  const trashQuery = useQuery({
    queryKey: ["matters", "loan-repayments", loan.id, "trash"],
    queryFn: () => api.loanRepayments(loan.id, "trash"),
    enabled: showTrash
  });
  const remove = useMutation({
    mutationFn: (repayment: LoanRepayment) => api.deleteLoanRepayment(loan.id, repayment.id, repayment.updatedAt),
    onSuccess: (_deleted, repayment) => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      offerUndo(
        notify,
        "还款已移入回收站",
        () => api.restoreLoanRepayment(loan.id, repayment.id),
        () => {
          void queryClient.invalidateQueries({ queryKey: ["matters"] });
        }
      );
    }
  });
  const restore = useMutation({
    mutationFn: (repayment: LoanRepayment) => api.restoreLoanRepayment(loan.id, repayment.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      void queryClient.invalidateQueries({ queryKey: ["matters", "loan-repayments", loan.id, "trash"] });
    }
  });
  const repayments = showTrash ? (trashQuery.data ?? []) : active;
  return (
    <details className="matter-history">
      <summary>还款记录（{active.length}）</summary>
      <div className="matter-history__toolbar">
        <button
          type="button"
          className="text-button"
          onClick={(event) => {
            event.preventDefault();
            setShowTrash((value) => !value);
          }}
        >
          {showTrash ? "返回记录" : "还款回收站"}
        </button>
      </div>
      <div className="matter-history__list">
        {repayments.length === 0 ? (
          <small>{showTrash ? "没有已删除的还款" : "还没有还款记录"}</small>
        ) : (
          repayments.map((repayment) => (
            <div key={repayment.id}>
              <span>
                <strong>{money(repayment.amountMinor)}</strong>
                <small>
                  {dateLabel(repayment.localDate)}
                  {repayment.note ? ` · ${repayment.note}` : ""}
                </small>
              </span>
              {showTrash ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="恢复还款"
                  onClick={() => restore.mutate(repayment)}
                >
                  <ArchiveRestore size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className="icon-button danger-icon"
                  aria-label="删除还款"
                  onClick={() => remove.mutate(repayment)}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </details>
  );
}

function LoanCard({
  borrower,
  loans,
  trash,
  onEdit,
  onRepay,
  onRefresh
}: {
  borrower: Borrower;
  loans: Loan[];
  trash?: boolean;
  onEdit: (loan: Loan) => void;
  onRepay: (loan: Loan) => void;
  onRefresh: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const queryClient = useQueryClient();
  const notify = useToast();
  const archive = useMutation({
    mutationFn: (loan: Loan) => api.deleteLoan(loan.id, loan.updatedAt),
    onSuccess: (_deleted, loan) => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      onRefresh();
      offerUndo(
        notify,
        "借款已移入回收站",
        () => api.restoreLoan(loan.id),
        () => {
          void queryClient.invalidateQueries({ queryKey: ["matters"] });
        }
      );
    }
  });
  const restore = useMutation({
    mutationFn: (id: string) => api.restoreLoan(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      onRefresh();
    }
  });
  const toggleBorrower = useMutation({
    mutationFn: () =>
      api.updateBorrower(borrower.id, { isArchived: !borrower.isArchived, expectedUpdatedAt: borrower.updatedAt }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      onRefresh();
    }
  });
  return (
    <article className="matter-person-card">
      <button
        type="button"
        className="matter-person-card__header"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
      >
        <span className="matter-person-card__avatar">{borrower.name.slice(0, 1)}</span>
        <span className="matter-person-card__identity">
          <strong>
            {borrower.name}
            {borrower.isArchived ? " · 已停用" : ""}
          </strong>
          <small>
            {loans.length} 笔借款 · 已还 {money(borrower.totalRepaidMinor)}
          </small>
        </span>
        <span className="matter-person-card__balance">
          <small>还欠</small>
          <b>{money(borrower.outstandingMinor)}</b>
        </span>
        <ChevronDown className={expanded ? "is-rotated" : ""} size={19} />
      </button>
      {expanded && (
        <div className="matter-loan-list">
          {loans.map((loan) => (
            <div className="matter-loan-row" key={loan.id}>
              <span className="matter-loan-row__icon">
                <WalletCards size={18} />
              </span>
              <span className="matter-loan-row__body">
                <strong>{loan.purpose || "未注明用途"}</strong>
                <small>
                  {dateLabel(loan.localDate)} · 已还 {money(loan.repaidMinor)}
                </small>
                {loan.note && <small>{loan.note}</small>}
                {!trash && <LoanRepaymentHistory loan={loan} />}
              </span>
              <span className={`matter-status matter-status--${loan.status}`}>
                {loan.status === "settled" ? "已结清" : `未还 ${money(loan.outstandingMinor)}`}
              </span>
              <span className="matter-row-actions">
                {trash ? (
                  <button type="button" className="secondary-button" onClick={() => restore.mutate(loan.id)}>
                    <ArchiveRestore size={16} />
                    恢复
                  </button>
                ) : (
                  <>
                    <button type="button" className="icon-button" aria-label="编辑借款" onClick={() => onEdit(loan)}>
                      <Pencil size={16} />
                    </button>
                    {loan.status !== "settled" && (
                      <button
                        type="button"
                        className="secondary-button matter-repay-button"
                        onClick={() => onRepay(loan)}
                      >
                        <ArrowDownLeft size={15} />
                        还款
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button danger-icon"
                      aria-label="移入回收站"
                      onClick={() => archive.mutate(loan)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </>
                )}
              </span>
            </div>
          ))}
          {loans.length === 0 && <p className="muted-copy">暂无借款。</p>}
          {!trash && (
            <button
              type="button"
              className="text-button matter-borrower-toggle"
              onClick={() => toggleBorrower.mutate()}
            >
              {borrower.isArchived ? "恢复借款人" : "停用借款人"}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export function LoansTab({ today }: { today: string }) {
  const queryClient = useQueryClient();
  const [loanForm, setLoanForm] = useState<{ open: boolean; editing?: Loan }>({ open: false });
  const [repayLoan, setRepayLoan] = useState<Loan>();
  const [showTrash, setShowTrash] = useState(false);
  const borrowersQuery = useQuery({ queryKey: ["matters", "borrowers"], queryFn: api.allBorrowers });
  const loansQuery = useQuery({
    queryKey: ["matters", "loans", showTrash],
    queryFn: () => api.allLoans(showTrash ? "trash" : "active")
  });
  const borrowers = listOf(borrowersQuery.data);
  const loans = listOf(loansQuery.data);
  const borrowerCards = borrowers
    .map((borrower) => ({ borrower, loans: loans.filter((loan) => loan.borrowerId === borrower.id) }))
    .filter((item) => !showTrash || item.loans.length > 0);
  const totalLent = borrowers.reduce((sum, item) => sum + item.totalLentMinor, 0);
  const totalRepaid = borrowers.reduce((sum, item) => sum + item.totalRepaidMinor, 0);
  return (
    <>
      {!showTrash && (
        <div className="matter-summary-grid">
          <article>
            <span>借出总额</span>
            <strong>{money(totalLent)}</strong>
          </article>
          <article>
            <span>已收回</span>
            <strong className="income-text">{money(totalRepaid)}</strong>
          </article>
          <article className="matter-summary-grid__main">
            <span>待收回</span>
            <strong className="expense-text">{money(Math.max(0, totalLent - totalRepaid))}</strong>
          </article>
        </div>
      )}
      <div className="matter-section-heading">
        <div>
          <h2>{showTrash ? "借款回收站" : "按借款人"}</h2>
          <p>{showTrash ? "删除满 30 天后会自动清理。" : "每笔借款都能独立记录用途和还款流水。"}</p>
        </div>
        <div className="matter-heading-actions">
          <button className="secondary-button" onClick={() => setShowTrash((value) => !value)}>
            {showTrash ? <RotateCcw size={17} /> : <Archive size={17} />}
            {showTrash ? "返回借款" : "回收站"}
          </button>
          {!showTrash && (
            <button className="primary-button" onClick={() => setLoanForm({ open: true })}>
              <Plus size={17} />
              记录借款
            </button>
          )}
        </div>
      </div>
      {borrowersQuery.isLoading || loansQuery.isLoading ? (
        <div className="skeleton matter-skeleton" />
      ) : borrowerCards.length === 0 ? (
        <div className="content-card matter-empty">
          <CircleDollarSign size={34} />
          <strong>{showTrash ? "回收站为空" : "还没有借款记录"}</strong>
          <p>{showTrash ? "删除的借款会在这里保留 30 天。" : "把别人借走的钱记在这里，之后就不会忘记。"}</p>
          {!showTrash && (
            <button className="secondary-button" onClick={() => setLoanForm({ open: true })}>
              <Plus size={16} />
              记录第一笔
            </button>
          )}
        </div>
      ) : (
        <div className="matter-person-list">
          {borrowerCards.map((item) => (
            <LoanCard
              key={item.borrower.id}
              borrower={item.borrower}
              loans={item.loans}
              trash={showTrash}
              onEdit={(loan) => setLoanForm({ open: true, editing: loan })}
              onRepay={setRepayLoan}
              onRefresh={() => void queryClient.invalidateQueries({ queryKey: ["matters"] })}
            />
          ))}
        </div>
      )}
      {loanForm.open && (
        <LoanForm
          key={loanForm.editing?.id ?? "new-loan"}
          open
          onClose={() => setLoanForm({ open: false })}
          borrowers={borrowers}
          editing={loanForm.editing}
          today={today}
        />
      )}
      {repayLoan && (
        <RepaymentForm key={repayLoan.id} open onClose={() => setRepayLoan(undefined)} loan={repayLoan} today={today} />
      )}
    </>
  );
}
