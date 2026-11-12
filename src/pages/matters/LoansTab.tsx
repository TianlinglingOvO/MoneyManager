import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowDownLeft,
  Check,
  ChevronDown,
  CircleDollarSign,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  WalletCards
} from "lucide-react";
import type { Borrower, LedgerLinkMode, Loan, LoanRepayment } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { offerUndo, useToast } from "../../toast-context";
import { amountInputValue, money, parseAmountMinor } from "../../utils";
import { dateLabel, FundsAccountField, LedgerLinkFields, listOf } from "./shared";

function LoanForm({
  open,
  onClose,
  borrowers,
  editing,
  today
}: {
  open: boolean;
  onClose: () => void;
  borrowers: Borrower[];
  editing?: Loan;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [borrowerId, setBorrowerId] = useState(editing?.borrowerId ?? "");
  const [borrowerSearch, setBorrowerSearch] = useState("");
  const [borrowerPickerOpen, setBorrowerPickerOpen] = useState(false);
  const borrowerSearchRef = useRef<HTMLInputElement | null>(null);
  const [amount, setAmount] = useState(editing ? amountInputValue(editing.amountMinor) : "");
  const [lentDate, setLentDate] = useState(editing?.localDate ?? today);
  const [purpose, setPurpose] = useState(editing?.purpose ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const [linkMode, setLinkMode] = useState<LedgerLinkMode>("none");
  const [linkKind, setLinkKind] = useState<"expense" | "income">("expense");
  const [linkAmount, setLinkAmount] = useState("");
  const [linkCategory, setLinkCategory] = useState("");
  const [linkDate, setLinkDate] = useState(lentDate);
  const [accountId, setAccountId] = useState(editing?.accountId ?? "");
  const [error, setError] = useState("");
  const categories = useQuery({
    queryKey: ["categories", "all", false],
    queryFn: () => api.categories(undefined, false)
  });
  const transactions = useQuery({
    queryKey: ["transactions", "matter-link"],
    queryFn: () => api.transactions({ page: 1, pageSize: 50, deleted: "active", sort: "date" })
  });
  const funds = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary });
  const fundsRequired = Boolean(funds.data?.enabled && funds.data.startedOn && lentDate >= funds.data.startedOn);
  const selectedAccountId = accountId || funds.data?.defaultExpenseAccountId || "";
  const selectedBorrower = borrowers.find((item) => item.id === borrowerId);
  const normalizedBorrowerSearch = borrowerSearch.trim().replace(/\s+/g, " ");
  const matchingBorrowers = borrowers.filter((item) =>
    item.name.toLocaleLowerCase().includes(normalizedBorrowerSearch.toLocaleLowerCase())
  );
  const exactBorrower = borrowers.find(
    (item) => item.name.toLocaleLowerCase() === normalizedBorrowerSearch.toLocaleLowerCase()
  );
  const restoreBorrower = useMutation({
    mutationFn: (borrower: Borrower) =>
      api.updateBorrower(borrower.id, { isArchived: false, expectedUpdatedAt: borrower.updatedAt }),
    onSuccess: async (borrower) => {
      await queryClient.invalidateQueries({ queryKey: ["matters", "borrowers"] });
      setBorrowerId(borrower.id);
      setBorrowerSearch("");
      setBorrowerPickerOpen(false);
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "恢复借款人失败")
  });
  const save = useMutation({
    mutationFn: async () => {
      setError("");
      const amountMinor = parseAmountMinor(amount);
      if (!borrowerId && !normalizedBorrowerSearch) throw new Error("请选择或新建借款人");
      if (!amountMinor) throw new Error("请输入有效借款金额");
      if (fundsRequired && !selectedAccountId) throw new Error("请选择借出资金账户");
      const ledgerLink = fundsRequired
        ? undefined
        : linkMode === "none"
          ? undefined
          : linkMode === "existing"
            ? { mode: "existing", transactionId: linkAmount }
            : {
                mode: "create",
                ledgerAmountMinor: parseAmountMinor(linkAmount) ?? amountMinor,
                categoryId: linkCategory
              };
      const input = {
        ...(borrowerId ? { borrowerId } : { newBorrowerName: normalizedBorrowerSearch }),
        principalMinor: amountMinor,
        localDate: lentDate,
        purpose: purpose.trim() || null,
        note: note.trim() || null,
        ledgerLink,
        accountId: fundsRequired ? selectedAccountId : null
      };
      if (editing)
        return api.updateLoan(editing.id, {
          principalMinor: amountMinor,
          localDate: lentDate,
          purpose: purpose.trim() || null,
          note: note.trim() || null,
          accountId: fundsRequired ? selectedAccountId : null,
          expectedUpdatedAt: editing.updatedAt
        });
      return api.createLoan(input);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      void queryClient.invalidateQueries({ queryKey: ["loan"] });
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const dirty = useDirtyCheck({
    borrowerId,
    borrowerSearch,
    amount,
    lentDate,
    purpose,
    note,
    linkMode,
    linkKind,
    linkAmount,
    linkCategory,
    linkDate,
    accountId
  });
  return (
    <BottomSheet
      open={open}
      title={editing ? "编辑借款" : "记录一笔借款"}
      closeLabel={editing ? "关闭编辑借款" : "关闭记录借款"}
      onClose={onClose}
      dirty={dirty}
      discardDescription="这笔借款还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="matter-sheet"
      footer={
        <button className="primary-button matter-submit" form="loan-form" disabled={save.isPending} type="submit">
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}
          {editing ? "保存修改" : "保存借款"}
        </button>
      }
    >
      <form
        id="loan-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">记录别人从你这里借走的钱，之后可以在对应借款下分次登记还款。</p>
        {editing ? (
          <label className="matter-field">
            <span>借款人</span>
            <div className="borrower-picker__selected is-locked">
              <strong>{selectedBorrower?.name ?? editing.borrowerName}</strong>
              <small>已有借款不能更换借款人</small>
            </div>
          </label>
        ) : (
          <div className="matter-field borrower-picker">
            <span>借款人</span>
            {selectedBorrower ? (
              <div className="borrower-picker__selected">
                <span>
                  <strong>{selectedBorrower.name}</strong>
                  <small>已选择借款人</small>
                </span>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setBorrowerId("");
                    setBorrowerPickerOpen(true);
                    window.requestAnimationFrame(() => borrowerSearchRef.current?.focus());
                  }}
                >
                  更换
                </button>
              </div>
            ) : (
              <>
                <div className="borrower-picker__control">
                  <Search size={17} aria-hidden="true" />
                  <input
                    ref={borrowerSearchRef}
                    role="combobox"
                    aria-label="搜索或新建借款人"
                    aria-expanded={borrowerPickerOpen}
                    aria-controls="borrower-options"
                    aria-autocomplete="list"
                    value={borrowerSearch}
                    onFocus={() => setBorrowerPickerOpen(true)}
                    onChange={(event) => {
                      setBorrowerSearch(event.target.value);
                      setBorrowerPickerOpen(true);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && borrowerPickerOpen) {
                        event.preventDefault();
                        event.stopPropagation();
                        setBorrowerPickerOpen(false);
                      }
                    }}
                    placeholder="搜索已有借款人，或输入新名称"
                  />
                </div>
                {borrowerPickerOpen && (
                  <div
                    id="borrower-options"
                    className="borrower-picker__options"
                    role="listbox"
                    aria-label="借款人选项"
                  >
                    {matchingBorrowers.map((borrower) => (
                      <div className="borrower-picker__option" key={borrower.id}>
                        {borrower.isArchived ? (
                          <>
                            <span>
                              <strong>{borrower.name}</strong>
                              <small>已停用</small>
                            </span>
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => restoreBorrower.mutate(borrower)}
                              disabled={restoreBorrower.isPending}
                            >
                              恢复后选择
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            role="option"
                            aria-selected="false"
                            onClick={() => {
                              setBorrowerId(borrower.id);
                              setBorrowerSearch("");
                              setBorrowerPickerOpen(false);
                            }}
                          >
                            <span className="matter-person-card__avatar">{borrower.name.slice(0, 1)}</span>
                            <span>
                              <strong>{borrower.name}</strong>
                              <small>待收回 {money(borrower.outstandingMinor)}</small>
                            </span>
                          </button>
                        )}
                      </div>
                    ))}
                    {normalizedBorrowerSearch && !exactBorrower && (
                      <button
                        type="button"
                        className="borrower-picker__create"
                        role="option"
                        aria-selected="false"
                        onClick={() => setBorrowerPickerOpen(false)}
                      >
                        <Plus size={17} />
                        <span>
                          <strong>新建“{normalizedBorrowerSearch}”</strong>
                          <small>保存借款时一并创建</small>
                        </span>
                      </button>
                    )}
                    {matchingBorrowers.length === 0 && !normalizedBorrowerSearch && <p>输入姓名以搜索或新建借款人。</p>}
                  </div>
                )}
              </>
            )}
            {exactBorrower && !borrowerId && (
              <small className={exactBorrower.isArchived ? "form-warning" : "form-hint"}>
                {exactBorrower.isArchived ? "同名借款人已停用，请先恢复。" : "已有同名借款人，选择后会沿用现有记录。"}
              </small>
            )}
          </div>
        )}
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>借出金额（人民币）</span>
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder="300.00"
            />
          </label>
          <label className="matter-field">
            <span>借出日期</span>
            <input
              required
              type="date"
              value={lentDate}
              onChange={(event) => {
                setLentDate(event.target.value);
                setLinkDate(event.target.value);
              }}
            />
          </label>
        </div>
        <label className="matter-field">
          <span>用途</span>
          <input
            maxLength={120}
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
            placeholder="例如：生活费、给女朋友买花"
          />
        </label>
        <label className="matter-field">
          <span>
            备注 <small>选填</small>
          </span>
          <textarea
            maxLength={240}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="可以补充约定或说明"
          />
        </label>
        {fundsRequired && (
          <FundsAccountField
            accounts={funds.data?.accounts ?? []}
            value={selectedAccountId}
            onChange={setAccountId}
            label="借出资金账户"
            currencies={["CNY"]}
          />
        )}
        {!editing && !fundsRequired && (
          <LedgerLinkFields
            mode={linkMode}
            setMode={setLinkMode}
            kind={linkKind}
            setKind={setLinkKind}
            amount={linkAmount}
            setAmount={setLinkAmount}
            categoryId={linkCategory}
            setCategoryId={setLinkCategory}
            date={linkDate}
            setDate={setLinkDate}
            transactions={transactions.data?.items ?? []}
            categories={categories.data ?? []}
          />
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </BottomSheet>
  );
}

function RepaymentForm({
  open,
  onClose,
  loan,
  today
}: {
  open: boolean;
  onClose: () => void;
  loan?: Loan;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState("");
  const [repaidDate, setRepaidDate] = useState(today);
  const [note, setNote] = useState("");
  const [linkMode, setLinkMode] = useState<LedgerLinkMode>("none");
  const [linkAmount, setLinkAmount] = useState("");
  const [linkCategory, setLinkCategory] = useState("");
  const [accountId, setAccountId] = useState("");
  const [error, setError] = useState("");
  const categories = useQuery({
    queryKey: ["categories", "income", false],
    queryFn: () => api.categories("income", false)
  });
  const funds = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary });
  const fundsRequired = Boolean(funds.data?.enabled && funds.data.startedOn && repaidDate >= funds.data.startedOn);
  const selectedAccountId = accountId || funds.data?.defaultIncomeAccountId || "";
  const save = useMutation({
    mutationFn: async () => {
      if (!loan) throw new Error("没有选择借款");
      const amountMinor = parseAmountMinor(amount);
      if (!amountMinor || amountMinor > loan.outstandingMinor) throw new Error("还款金额不能超过未还余额");
      if (fundsRequired && !selectedAccountId) throw new Error("请选择还款到账账户");
      const ledgerLink = fundsRequired
        ? undefined
        : linkMode === "none"
          ? undefined
          : linkMode === "existing"
            ? { mode: "existing", transactionId: linkAmount }
            : { mode: "create", ledgerAmountMinor: amountMinor, categoryId: linkCategory };
      return api.createLoanRepayment(loan.id, {
        amountMinor,
        localDate: repaidDate,
        note: note.trim() || null,
        ledgerLink,
        accountId: fundsRequired ? selectedAccountId : null
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      void queryClient.invalidateQueries({ queryKey: ["loan", loan?.id] });
      setAmount("");
      setNote("");
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const transactions = useQuery({
    queryKey: ["transactions", "matter-link-income"],
    queryFn: () => api.transactions({ page: 1, pageSize: 50, deleted: "active", sort: "date", kind: "income" })
  });
  const dirty = useDirtyCheck({ amount, repaidDate, note, linkMode, linkAmount, linkCategory, accountId });
  return (
    <BottomSheet
      open={open}
      title="记录还款"
      closeLabel="关闭记录还款"
      onClose={onClose}
      dirty={dirty}
      discardDescription="这次还款还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="matter-sheet"
      footer={
        <button className="primary-button matter-submit" form="repayment-form" disabled={save.isPending} type="submit">
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}保存还款
        </button>
      }
    >
      <form
        id="repayment-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">
          {loan?.borrowerName ?? "这笔借款"} · 未还 {money(loan?.outstandingMinor ?? 0)}
        </p>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>还款金额（人民币）</span>
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder="0.00"
            />
          </label>
          <label className="matter-field">
            <span>还款日期</span>
            <input required type="date" value={repaidDate} onChange={(event) => setRepaidDate(event.target.value)} />
          </label>
        </div>
        <label className="matter-field">
          <span>
            备注 <small>选填</small>
          </span>
          <input
            maxLength={240}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例如：微信转账"
          />
        </label>
        {fundsRequired && (
          <FundsAccountField
            accounts={funds.data?.accounts ?? []}
            value={selectedAccountId}
            onChange={setAccountId}
            label="还款到账账户"
            currencies={["CNY"]}
          />
        )}
        {!fundsRequired && (
          <LedgerLinkFields
            mode={linkMode}
            setMode={setLinkMode}
            kind="income"
            setKind={() => undefined}
            amount={linkAmount}
            setAmount={setLinkAmount}
            categoryId={linkCategory}
            setCategoryId={setLinkCategory}
            date={repaidDate}
            setDate={setRepaidDate}
            transactions={transactions.data?.items ?? []}
            categories={categories.data ?? []}
          />
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </BottomSheet>
  );
}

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
