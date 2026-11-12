import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import type { LedgerLinkMode, Plan } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { SegmentedControl } from "../../components/SegmentedControl";
import { useDirtyCheck } from "../../form-state";
import { amountInputValue, money, parseAmountMinor } from "../../utils";
import { dateLabel, FundsAccountField } from "./shared";

export function PlanCompleteForm({
  open,
  onClose,
  plan,
  today
}: {
  open: boolean;
  onClose: () => void;
  plan: Plan;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(plan.amountMinor ? amountInputValue(plan.amountMinor) : "");
  const [paidDate, setPaidDate] = useState(today);
  const [note, setNote] = useState(plan.note ?? "");
  const [error, setError] = useState("");
  const categories = useQuery({
    queryKey: ["categories", "expense", false],
    queryFn: () => api.categories("expense", false)
  });
  const [linkMode, setLinkMode] = useState<LedgerLinkMode>("create");
  const [linkTransactionId, setLinkTransactionId] = useState("");
  const [linkCategory, setLinkCategory] = useState("");
  const [accountId, setAccountId] = useState("");
  const [accountAmount, setAccountAmount] = useState("");
  const funds = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary });
  const fundsRequired = Boolean(funds.data?.enabled && funds.data.startedOn && paidDate >= funds.data.startedOn);
  const selectedAccountId = accountId || funds.data?.defaultExpenseAccountId || "";
  const selectedAccount = funds.data?.accounts.find((item) => item.id === selectedAccountId);
  const transactions = useQuery({
    queryKey: ["transactions", "matter-link-plan"],
    queryFn: () => api.transactions({ page: 1, pageSize: 50, deleted: "active", sort: "date", kind: "expense" }),
    enabled: !fundsRequired && linkMode === "existing"
  });
  const save = useMutation({
    mutationFn: () => {
      const amountMinor = parseAmountMinor(amount);
      if (!amountMinor) throw new Error("请输入有效付款金额");
      const accountAmountMinor =
        selectedAccount && selectedAccount.currency !== "CNY" ? parseAmountMinor(accountAmount) : undefined;
      if ((fundsRequired || linkMode === "create") && !linkCategory) throw new Error("请选择支出分类");
      if (fundsRequired && !selectedAccount) throw new Error("请选择支付账户");
      if (fundsRequired && selectedAccount?.currency !== "CNY" && !accountAmountMinor)
        throw new Error(`请填写实际扣款 ${selectedAccount?.currency ?? "外币"}`);
      if (!fundsRequired && linkMode === "existing" && !linkTransactionId) throw new Error("请选择要关联的账目");
      const ledgerLink = fundsRequired
        ? { mode: "create" as const, categoryId: linkCategory, accountId: selectedAccountId, accountAmountMinor }
        : linkMode === "existing"
          ? { mode: "existing" as const, transactionId: linkTransactionId }
          : { mode: "create" as const, categoryId: linkCategory };
      return api.completePlan(plan.id, {
        expectedUpdatedAt: plan.updatedAt,
        amountMinor,
        localDate: paidDate,
        note: note.trim() || null,
        ledgerLink
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      void queryClient.invalidateQueries({ queryKey: ["transactions"] });
      void queryClient.invalidateQueries({ queryKey: ["funds"] });
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const dirty = useDirtyCheck({
    amount,
    paidDate,
    note,
    linkMode,
    linkTransactionId,
    linkCategory,
    accountId,
    accountAmount
  });
  return (
    <BottomSheet
      open={open}
      title="完成并记账"
      closeLabel="关闭完成计划"
      onClose={onClose}
      dirty={dirty}
      discardDescription="完成计划的信息还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="matter-sheet"
      footer={
        <button
          className="primary-button matter-submit"
          form="plan-complete-form"
          disabled={save.isPending}
          type="submit"
        >
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}确认已付款并记账
        </button>
      }
    >
      <form
        id="plan-complete-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">{plan.title} · 会按实际付款金额记一笔支出，之后计划与账单不再同步。</p>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>实际付款金额</span>
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
            />
          </label>
          <label className="matter-field">
            <span>付款日期</span>
            <input required type="date" value={paidDate} onChange={(event) => setPaidDate(event.target.value)} />
          </label>
        </div>
        <label className="matter-field">
          <span>
            备注 <small>选填</small>
          </span>
          <input value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        {fundsRequired ? (
          <>
            <label className="matter-field">
              <span>支出分类</span>
              <select required value={linkCategory} onChange={(event) => setLinkCategory(event.target.value)}>
                <option value="">选择分类</option>
                {(categories.data ?? []).map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.icon} {category.name}
                  </option>
                ))}
              </select>
            </label>
            <FundsAccountField
              accounts={funds.data?.accounts ?? []}
              value={selectedAccountId}
              onChange={(value) => {
                setAccountId(value);
                setAccountAmount("");
              }}
              label="支付账户"
            />
            {selectedAccount && selectedAccount.currency !== "CNY" && (
              <label className="matter-field">
                <span>
                  实际扣款 {selectedAccount.currency} <small>必填</small>
                </span>
                <input
                  required
                  inputMode="decimal"
                  value={accountAmount}
                  onChange={(event) => setAccountAmount(event.target.value.replace(/[^\d.]/g, ""))}
                  placeholder="0.00"
                />
              </label>
            )}
          </>
        ) : (
          <>
            <SegmentedControl
              value={linkMode === "existing" ? "existing" : "create"}
              label="入账方式"
              options={[
                { value: "create", label: "创建支出" },
                { value: "existing", label: "已有账目" }
              ]}
              onChange={(value) => setLinkMode(value)}
            />
            {linkMode === "create" && (
              <label className="matter-field">
                <span>支出分类</span>
                <select required value={linkCategory} onChange={(event) => setLinkCategory(event.target.value)}>
                  <option value="">选择分类</option>
                  {(categories.data ?? []).map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.icon} {category.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {linkMode === "existing" && (
              <label className="matter-field">
                <span>选择账目</span>
                <select value={linkTransactionId} onChange={(event) => setLinkTransactionId(event.target.value)}>
                  <option value="">请选择一笔支出</option>
                  {(transactions.data?.items ?? []).map((item) => (
                    <option key={item.id} value={item.id}>
                      {dateLabel(item.localDate)} · {item.category?.name ?? "未分类"} · −{money(item.amountMinor)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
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
