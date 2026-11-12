import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import type { LedgerLinkMode, Loan } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { money, parseAmountMinor } from "../../utils";
import { FundsAccountField, LedgerLinkFields } from "./shared";

export function RepaymentForm({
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
