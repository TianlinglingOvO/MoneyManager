import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle, Plus, Search } from "lucide-react";
import type { Borrower, LedgerLinkMode, Loan } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { amountInputValue, money, parseAmountMinor } from "../../utils";
import { FundsAccountField, LedgerLinkFields } from "./shared";

export function LoanForm({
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
