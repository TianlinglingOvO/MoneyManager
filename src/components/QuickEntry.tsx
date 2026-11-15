import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, subDays } from "date-fns";
import { Check, CheckCircle2, LoaderCircle, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { Proposal, Transaction, TransactionKind } from "@shared/types";
import { api, ApiError } from "../api";
import { useLedgerClock } from "../ledger-clock";
import { motionDurations, useReducedMotion } from "../motion";
import { offerUndo, useToast } from "../toast-context";
import { parseAmountMinor } from "../utils";
import { draftKey, draftValues, resolveDraft, type DraftValues } from "./entry/draft";
import { DiscardConfirm, RefundConfirm } from "./entry/EntryConfirms";
import { AccountFields, CategoryChoice, DateNoteFields, sanitizeAmountInput } from "./entry/EntryFields";
import { useDragToDismiss, useFocusTrap } from "./entry/sheet-hooks";

interface QuickEntryProps {
  open: boolean;
  transaction?: Transaction;
  proposal?: Proposal;
  onClose: () => void;
  onConflict?: (message: string) => void;
  onSaved?: (message: string) => void;
}

/**
 * The 记一笔 sheet: a new entry, an edit of an existing transaction (with soft delete and
 * full refund), or a revision of a pending OpenClaw proposal. This file owns the form state,
 * the save/delete/refund mutations and the close lifecycle (dirty prompt, Android back,
 * exit animation); the field groups and confirm panels live in ./entry/.
 */
export function QuickEntry({ open, transaction, proposal, onClose, onConflict, onSaved }: QuickEntryProps) {
  const { today } = useLedgerClock();
  const queryClient = useQueryClient();
  const notify = useToast();
  const navigate = useNavigate();
  const [kind, setKind] = useState<TransactionKind>("expense");
  const [amount, setAmount] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [accountAmount, setAccountAmount] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [refundPanel, setRefundPanel] = useState<"refund" | "undo" | null>(null);
  const [refundAccountId, setRefundAccountId] = useState("");
  const reducedMotion = useReducedMotion();
  const accountTouched = useRef(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const historyEntryActive = useRef(false);
  const closingRef = useRef(false);
  /** Where to go once the sheet closes (the categories page, from the empty category picker). */
  const leaveToRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  // useNavigate returns a new function whenever the location changes; a ref keeps beginClose
  // (and the open/close effect that depends on it) stable across the navigation it triggers.
  const navigateRef = useRef(navigate);
  const saveCloseTimer = useRef<number | null>(null);
  const exitCloseTimer = useRef<number | null>(null);
  const initialDraft = useRef<DraftValues | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const sheetRef = useRef<HTMLElement | null>(null);
  const targetId = proposal?.action === "update" ? proposal.targetTransactionId : null;
  const proposalTarget = useQuery({
    queryKey: ["transaction", targetId],
    queryFn: () => api.transaction(targetId!),
    enabled: open && Boolean(targetId),
    retry: false
  });
  const categories = useQuery({ queryKey: ["categories", kind], queryFn: () => api.categories(kind) });
  const funds = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary, enabled: open });
  const baseline = Boolean(transaction?.fundsBaseline ?? proposalTarget.data?.fundsBaseline);
  const fundsRequired = Boolean(
    funds.data?.enabled && funds.data.startedOn && date >= funds.data.startedOn && !baseline
  );
  const availableAccounts = useMemo(() => funds.data?.accounts ?? [], [funds.data]);
  const selectedAccount = availableAccounts.find((account) => account.id === accountId);
  const selectedCurrency = selectedAccount?.currency ?? "CNY";
  const usesForeignAccount = Boolean(selectedAccount && selectedCurrency !== "CNY");
  // Refunds live in the edit sheet (they are rare) and need funds tracking for the compensating movement.
  const canRefund = Boolean(transaction && !proposal && !transaction.deletedAt && funds.data?.enabled);
  const refunded = Boolean(transaction?.refundedAt && !proposal);
  // Untracked (pre-activation or baseline) entries have no account, so the refund must name the CNY account it reached.
  const refundNeedsAccount = Boolean(transaction && !transaction.accountId);
  const refundAccounts = availableAccounts.filter((account) => account.currency === "CNY");

  const isDirty =
    !saved &&
    initialDraft.current !== null &&
    draftKey({ kind, amount, categoryId, accountId, accountAmount, date, note }) !== draftKey(initialDraft.current);
  dirtyRef.current = isDirty;

  useEffect(() => {
    onCloseRef.current = onClose;
    navigateRef.current = navigate;
  }, [navigate, onClose]);

  const finishClose = useCallback(() => {
    closingRef.current = false;
    setClosing(false);
    onCloseRef.current();
  }, []);

  // The drag hook is created before beginClose (which resets it), so the handle reaches requestClose through a ref.
  const requestCloseRef = useRef<() => void>(() => undefined);
  const drag = useDragToDismiss(() => requestCloseRef.current());
  const resetDrag = drag.reset;

  const beginClose = useCallback(
    (historyAlreadyPopped = false) => {
      if (closingRef.current) return;
      closingRef.current = true;
      const leaveTo = leaveToRef.current;
      leaveToRef.current = null;
      if (leaveTo) {
        // Replace the sheet's own history entry. Stepping back first would run after the
        // navigation and undo it, leaving a phone user on the page they started from.
        const replace = historyEntryActive.current && !historyAlreadyPopped;
        historyEntryActive.current = false;
        void navigateRef.current(leaveTo, { replace });
      } else if (historyEntryActive.current && !historyAlreadyPopped) {
        historyEntryActive.current = false;
        window.history.back();
      }
      setDiscardOpen(false);
      resetDrag();
      setClosing(true);
      if (exitCloseTimer.current !== null) window.clearTimeout(exitCloseTimer.current);
      exitCloseTimer.current = window.setTimeout(finishClose, reducedMotion ? 0 : motionDurations.dialogExit);
    },
    [finishClose, reducedMotion, resetDrag]
  );

  const requestClose = useCallback(() => {
    if (savingRef.current) return;
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    beginClose();
  }, [beginClose, isDirty]);

  useEffect(() => {
    requestCloseRef.current = requestClose;
  }, [requestClose]);

  const leaveForCategories = useCallback(() => {
    if (savingRef.current) return;
    leaveToRef.current = "/categories";
    requestClose();
  }, [requestClose]);

  const keepEditing = useCallback(() => {
    leaveToRef.current = null;
    setDiscardOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    closingRef.current = false;
    leaveToRef.current = null;
    setClosing(false);
    document.body.classList.add("modal-open");
    initialDraft.current = null;
    setSaved(false);
    setDiscardOpen(false);
    resetDrag();
    const mobile = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 900px)").matches;
    // Android back closes the sheet (or raises the discard prompt) instead of leaving the page.
    const onPopState = () => {
      if (!historyEntryActive.current) return;
      historyEntryActive.current = false;
      if (dirtyRef.current) {
        window.history.pushState({ ...window.history.state, moneyManagerEntry: true }, "");
        historyEntryActive.current = true;
        setDiscardOpen(true);
      } else {
        beginClose(true);
      }
    };
    if (mobile) {
      window.history.pushState({ ...window.history.state, moneyManagerEntry: true }, "");
      historyEntryActive.current = true;
      window.addEventListener("popstate", onPopState);
    }
    return () => {
      document.body.classList.remove("modal-open");
      window.removeEventListener("popstate", onPopState);
      if (saveCloseTimer.current !== null) window.clearTimeout(saveCloseTimer.current);
      if (exitCloseTimer.current !== null) window.clearTimeout(exitCloseTimer.current);
      if (historyEntryActive.current) {
        historyEntryActive.current = false;
        window.history.back();
      }
    };
  }, [beginClose, open, resetDrag]);

  useEffect(() => {
    if (!open) return;
    const draft = resolveDraft(proposal, proposalTarget.data, transaction);
    if (draft === "pending") return;
    const values = draftValues(draft, today);
    setKind(values.kind);
    setAmount(values.amount);
    setCategoryId(values.categoryId);
    setDate(values.date);
    setNote(values.note);
    setAccountId(values.accountId);
    setAccountAmount(values.accountAmount);
    // An existing account choice is deliberate; a new entry follows the default account of its kind until the user picks one.
    accountTouched.current = Boolean(draft?.accountId);
    setRefundPanel(null);
    setRefundAccountId("");
    setError("");
    setSaved(false);
    initialDraft.current = values;
  }, [open, proposal, proposalTarget.data, today, transaction]);

  useEffect(() => {
    if (!open || !categories.isSuccess) return;
    const available = categories.data ?? [];
    if (!available.some((item) => item.id === categoryId)) {
      const nextCategoryId = available[0]?.id ?? "";
      setCategoryId(nextCategoryId);
      // A default chosen for the user is part of the starting point, not an edit.
      if (initialDraft.current && !initialDraft.current.categoryId)
        initialDraft.current = { ...initialDraft.current, categoryId: nextCategoryId };
    }
  }, [categories.data, categories.isSuccess, categoryId, open]);

  useEffect(() => {
    if (!open || !fundsRequired || !funds.data) return;
    if (availableAccounts.some((item) => item.id === accountId)) return;
    const defaultId = kind === "expense" ? funds.data.defaultExpenseAccountId : funds.data.defaultIncomeAccountId;
    const nextAccountId = defaultId ?? availableAccounts[0]?.id ?? "";
    setAccountId(nextAccountId);
    setAccountAmount("");
    if (initialDraft.current && !initialDraft.current.accountId)
      initialDraft.current = { ...initialDraft.current, accountId: nextAccountId, accountAmount: "" };
  }, [accountId, availableAccounts, funds.data, fundsRequired, kind, open]);

  const parsedMinor = useMemo(() => parseAmountMinor(amount), [amount]);
  const parsedAccountMinor = useMemo(() => parseAmountMinor(accountAmount), [accountAmount]);
  const dateShortcuts = useMemo(() => {
    const todayDate = new Date(`${today}T12:00:00`);
    return [
      { label: "今天", value: format(todayDate, "yyyy-MM-dd") },
      { label: "昨天", value: format(subDays(todayDate, 1), "yyyy-MM-dd") },
      { label: "前天", value: format(subDays(todayDate, 2), "yyyy-MM-dd") }
    ];
  }, [today]);

  const changeKind = (nextKind: TransactionKind) => {
    if (nextKind === kind) return;
    setKind(nextKind);
    if (transaction || proposal || accountTouched.current || !funds.data?.enabled) return;
    const defaultId = nextKind === "expense" ? funds.data.defaultExpenseAccountId : funds.data.defaultIncomeAccountId;
    if (defaultId && availableAccounts.some((account) => account.id === defaultId)) {
      setAccountId(defaultId);
      setAccountAmount("");
    }
  };

  const save = useMutation({
    // keepOpen saves a new entry and leaves the sheet ready for the next one.
    mutationFn: async (_options: { keepOpen?: boolean } = {}) => {
      savingRef.current = true;
      if (parsedMinor === null) throw new ApiError("请输入大于 0 且最多两位小数的金额", "VALIDATION_ERROR", 400);
      if (!categoryId) throw new ApiError("请选择分类", "VALIDATION_ERROR", 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError("请选择有效日期", "VALIDATION_ERROR", 400);
      if (fundsRequired && !accountId) throw new ApiError("请选择资金账户", "VALIDATION_ERROR", 400);
      if (fundsRequired && usesForeignAccount && parsedAccountMinor === null)
        throw new ApiError(
          `请输入实际${kind === "expense" ? "扣款" : "到账"} ${selectedCurrency}`,
          "VALIDATION_ERROR",
          400
        );
      const input = {
        kind,
        amountMinor: parsedMinor,
        categoryId,
        accountId: fundsRequired ? accountId : null,
        accountAmountMinor: fundsRequired && usesForeignAccount ? parsedAccountMinor : null,
        localDate: date,
        note: note.trim() || null
      };
      if (proposal) return api.reviseProposal(proposal.id, proposal.revision, input);
      if (transaction) return api.updateTransaction(transaction.id, input, transaction.updatedAt);
      return api.createTransaction(input, crypto.randomUUID());
    },
    onSuccess: (_result, options) => {
      savingRef.current = false;
      void queryClient.invalidateQueries();
      if (options?.keepOpen && !proposal && !transaction) {
        // Keep kind, category, date and account for a run of receipts; clear what differs per entry.
        setAmount("");
        setNote("");
        setAccountAmount("");
        setError("");
        initialDraft.current = { kind, amount: "", categoryId, accountId, accountAmount: "", date, note: "" };
        onSaved?.("已记入账本，可以继续记下一笔");
        window.requestAnimationFrame(() => amountInputRef.current?.focus());
        return;
      }
      setSaved(true);
      initialDraft.current = null;
      onSaved?.(proposal ? "修订已保存，仍等待确认" : transaction ? "账目已更新" : "已记入账本");
      saveCloseTimer.current = window.setTimeout(beginClose, 520);
    },
    onError: (reason) => {
      savingRef.current = false;
      if (reason instanceof ApiError && reason.code === "PROPOSAL_REVISION_CONFLICT") {
        void queryClient.invalidateQueries({ queryKey: ["proposals"] }).then(() => {
          onConflict?.(reason.message);
          beginClose();
        });
        return;
      }
      setError(reason instanceof Error ? reason.message : "保存失败");
    }
  });

  useFocusTrap(sheetRef, open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && refundPanel) {
        setRefundPanel(null);
        return;
      }
      if (event.key === "Escape" && !save.isPending) requestClose();
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !save.isPending && !saved && !refunded) {
        event.preventDefault();
        save.mutate({});
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, refundPanel, refunded, requestClose, save, saved]);

  const refund = useMutation({
    mutationFn: (action: "refund" | "undo") =>
      action === "undo"
        ? api.undoTransactionRefund(transaction!.id, transaction!.updatedAt)
        : api.refundTransaction(
            transaction!.id,
            transaction!.updatedAt,
            refundNeedsAccount ? refundAccountId : undefined
          ),
    onSuccess: (_result, action) => {
      void queryClient.invalidateQueries();
      setRefundPanel(null);
      initialDraft.current = null;
      beginClose();
      notify(action === "undo" ? "已撤销退款，重新计入收支" : "已全额退款，原账保留但不再计入统计");
    }
  });

  const remove = useMutation({
    mutationFn: () => api.deleteTransaction(transaction!.id, transaction!.updatedAt),
    onSuccess: (deleted) => {
      void queryClient.invalidateQueries();
      beginClose();
      offerUndo(
        notify,
        "已移入回收站",
        () => api.restoreTransaction(deleted.id),
        () => {
          void queryClient.invalidateQueries();
        }
      );
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "删除失败")
  });

  if (!open) return null;
  const isProposal = Boolean(proposal);
  const targetLoading = proposal?.action === "update" && proposalTarget.isLoading;
  const targetUnavailable =
    proposal?.action === "update" && (proposalTarget.isError || Boolean(proposalTarget.data?.deletedAt));
  const title = isProposal ? "修订待确认内容" : transaction ? "编辑账目" : "记一笔";
  const subtitle = isProposal ? "保存后仍需单独批准" : transaction ? "修改正式账本" : "哪一天发生的？";

  return (
    <div
      className={`modal-backdrop ${closing ? "is-closing" : ""}`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) requestClose();
      }}
    >
      <section
        ref={sheetRef}
        className="entry-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="entry-title"
        style={{ "--sheet-drag": `${drag.offset}px` } as CSSProperties}
      >
        <button className="entry-sheet__handle" type="button" aria-label="向下拖动关闭" {...drag.handleProps}>
          <span />
        </button>
        <header className="entry-sheet__header">
          <div>
            <small>{subtitle}</small>
            <h2 id="entry-title">{title}</h2>
          </div>
          <button className="icon-button" onClick={requestClose} aria-label="关闭记账">
            <X size={21} />
          </button>
        </header>

        {targetLoading ? (
          <div className="entry-sheet__state">
            <LoaderCircle className="spin" size={25} />
            <strong>正在读取目标账目</strong>
          </div>
        ) : targetUnavailable ? (
          <div className="entry-sheet__state is-error">
            <strong>目标账目已删除或不可读取</strong>
            <p>这项待确认操作已经不能修订，请返回后拒绝它。</p>
          </div>
        ) : (
          <>
            {isProposal && <p className="entry-sheet__hint">这里只修改待确认内容，不会立即写入正式账本。</p>}
            {refunded && (
              <p className="entry-sheet__hint entry-sheet__hint--refunded" role="note">
                这笔账已全额退款，原账保留但不计入收支和预算。要修改它，请先撤销退款。
              </p>
            )}
            <fieldset className="entry-sheet__fieldset" disabled={refunded}>
              <div className="kind-switch" role="group" aria-label="收支类型">
                <button
                  type="button"
                  className={kind === "expense" ? "is-active" : ""}
                  aria-pressed={kind === "expense"}
                  onClick={() => changeKind("expense")}
                >
                  支出
                </button>
                <button
                  type="button"
                  className={kind === "income" ? "is-active" : ""}
                  aria-pressed={kind === "income"}
                  onClick={() => changeKind("income")}
                >
                  收入
                </button>
              </div>

              <label className="amount-field">
                <span>¥</span>
                <input
                  ref={amountInputRef}
                  autoFocus
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(sanitizeAmountInput(event.target.value))}
                  placeholder="0.00"
                  aria-label="金额"
                />
              </label>

              <CategoryChoice
                categories={categories.data}
                kind={kind}
                value={categoryId}
                onChange={setCategoryId}
                onManageCategories={leaveForCategories}
              />

              {fundsRequired && (
                <AccountFields
                  accounts={availableAccounts}
                  kind={kind}
                  accountId={accountId}
                  onAccountChange={(nextAccountId) => {
                    if (nextAccountId !== accountId) setAccountAmount("");
                    accountTouched.current = true;
                    setAccountId(nextAccountId);
                  }}
                  accountAmount={accountAmount}
                  onAccountAmountChange={setAccountAmount}
                  selectedAccount={selectedAccount}
                  selectedCurrency={selectedCurrency}
                  ledgerAmountMinor={parsedMinor}
                  accountAmountMinor={parsedAccountMinor}
                />
              )}

              <DateNoteFields
                date={date}
                onDateChange={setDate}
                dateShortcuts={dateShortcuts}
                note={note}
                onNoteChange={setNote}
              />
            </fieldset>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            {saved && (
              <p className="entry-success" role="status">
                <CheckCircle2 size={18} />
                已保存
              </p>
            )}
            <div className="entry-sheet__actions">
              {transaction && !proposal && (
                <button
                  type="button"
                  className="danger-ghost"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate()}
                  title="30 天内可以在回收站恢复"
                >
                  <Trash2 size={17} />
                  移入回收站
                </button>
              )}
              {canRefund && (
                <button
                  type="button"
                  className="secondary-button entry-refund-button"
                  disabled={refund.isPending || (isDirty && !refunded)}
                  title={
                    isDirty && !refunded
                      ? "请先保存或放弃当前修改"
                      : refunded
                        ? "重新计入收支并扣回资金"
                        : "原账保留，不再计入收支和预算"
                  }
                  onClick={() => {
                    refund.reset();
                    setRefundAccountId(
                      refundAccounts.some((account) => account.id === funds.data?.defaultIncomeAccountId)
                        ? (funds.data?.defaultIncomeAccountId ?? "")
                        : (refundAccounts[0]?.id ?? "")
                    );
                    setRefundPanel(refunded ? "undo" : "refund");
                  }}
                >
                  <RotateCcw size={16} />
                  {refunded ? "撤销退款" : "全额退款"}
                </button>
              )}
              {!transaction && !proposal && (
                <button
                  type="button"
                  className="secondary-button entry-again-button"
                  disabled={save.isPending || saved}
                  onClick={() => save.mutate({ keepOpen: true })}
                  title="保存后继续记下一笔，保留分类、日期和账户"
                >
                  <Plus size={17} />
                  保存并再记一笔
                </button>
              )}
              {!refunded && (
                <button
                  type="button"
                  className="primary-button save-button"
                  disabled={save.isPending || saved}
                  onClick={() => save.mutate({})}
                  title="Ctrl + Enter 保存"
                >
                  {save.isPending && <LoaderCircle className="spin" size={18} />}
                  {saved ? (
                    <>
                      <Check size={18} />
                      已保存
                    </>
                  ) : proposal ? (
                    "保存修订（仍待确认）"
                  ) : transaction ? (
                    "保存修改"
                  ) : (
                    `保存${kind === "expense" ? "支出" : "收入"}`
                  )}
                </button>
              )}
            </div>
          </>
        )}
      </section>
      {discardOpen && <DiscardConfirm onKeepEditing={keepEditing} onDiscard={() => beginClose()} />}
      {refundPanel && transaction && (
        <RefundConfirm
          action={refundPanel}
          transaction={transaction}
          needsAccount={refundNeedsAccount}
          accounts={refundAccounts}
          accountId={refundAccountId}
          onAccountChange={setRefundAccountId}
          error={refund.isError ? refund.error : null}
          isPending={refund.isPending}
          onCancel={() => setRefundPanel(null)}
          onConfirm={() => refund.mutate(refundPanel)}
        />
      )}
    </div>
  );
}
