import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import type { Plan } from "@shared/types";
import { api } from "../../api";
import { BottomSheet } from "../../components/BottomSheet";
import { useDirtyCheck } from "../../form-state";
import { amountInputValue, parseAmountMinor } from "../../utils";
import { dateLabel } from "./shared";

export function PlanForm({
  open,
  onClose,
  editing,
  today
}: {
  open: boolean;
  onClose: () => void;
  editing?: Plan;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(editing?.title ?? "");
  const [amount, setAmount] = useState(editing?.amountMinor ? amountInputValue(editing.amountMinor) : "");
  const [dueDate, setDueDate] = useState(editing?.dueDate ?? "");
  const [reminderDays, setReminderDays] = useState(String(editing?.reminderDays ?? 3));
  const [note, setNote] = useState(editing?.note ?? "");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () => {
      const parsedReminderDays = Number(reminderDays);
      if (!Number.isInteger(parsedReminderDays) || parsedReminderDays < 0 || parsedReminderDays > 60)
        throw new Error("提醒天数需要在 0 到 60 之间");
      const amountMinor = amount.trim() ? parseAmountMinor(amount) : null;
      if (amount.trim() && !amountMinor) throw new Error("请输入有效金额");
      const payload = {
        title: title.trim(),
        amountMinor,
        dueDate: dueDate || null,
        reminderDays: parsedReminderDays,
        note: note.trim() || null
      };
      return editing
        ? api.updatePlan(editing.id, { ...payload, expectedUpdatedAt: editing.updatedAt })
        : api.createPlan(payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["matters"] });
      onClose();
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "保存失败")
  });
  const dirty = useDirtyCheck({ title, amount, dueDate, reminderDays, note });
  return (
    <BottomSheet
      open={open}
      title={editing ? "编辑计划" : "添加计划"}
      closeLabel={editing ? "关闭编辑计划" : "关闭添加计划"}
      onClose={onClose}
      dirty={dirty}
      discardDescription="计划修改还没有保存，关闭后会丢失。"
      busy={save.isPending}
      className="matter-sheet"
      footer={
        <button className="primary-button matter-submit" form="plan-form" disabled={save.isPending} type="submit">
          {save.isPending ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}
          {editing ? "保存修改" : "保存计划"}
        </button>
      }
    >
      <form
        id="plan-form"
        className="matter-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="matter-form-intro">先记下以后要做的事。付款时再选账户并记账，现在不用绑定账户。</p>
        <label className="matter-field">
          <span>标题</span>
          <input
            required
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="预购尾款、想买的东西…"
            maxLength={100}
          />
        </label>
        <div className="matter-form-grid">
          <label className="matter-field">
            <span>
              待付金额 <small>选填</small>
            </span>
            <input
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder="0.00"
            />
          </label>
          <label className="matter-field">
            <span>
              到期日 <small>选填</small>
            </span>
            <input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          </label>
        </div>
        <label className="matter-field">
          <span>提前提醒天数</span>
          <input
            inputMode="numeric"
            value={reminderDays}
            onChange={(event) => setReminderDays(event.target.value.replace(/[^\d]/g, ""))}
          />
          <small>设置日期后才会提醒。今天是 {dateLabel(today)}。</small>
        </label>
        <label className="matter-field">
          <span>
            备注 <small>选填</small>
          </span>
          <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={240} />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </BottomSheet>
  );
}
