import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Clock3,
  ExternalLink,
  Pencil,
  Plus,
  RotateCcw,
  Trash2
} from "lucide-react";
import type { Subscription, SubscriptionPayment } from "@shared/types";
import { api } from "../../api";
import { offerUndo, useToast } from "../../toast-context";
import { amountText, dateLabel, daysUntil, listOf } from "./shared";
import { SubscriptionForm } from "./SubscriptionForm";
import { PaymentForm } from "./PaymentForm";

function subscriptionDateHint(subscription: Subscription, today: string): string {
  const renewalDate = subscription.nextBillingDate ?? today;
  const days = daysUntil(renewalDate, today);
  if (subscription.status === "cancelled") return "已取消";
  if (subscription.status === "paused") return "已暂停";
  if (days < 0 || subscription.renewalState === "overdue") return `已到期 ${Math.abs(days)} 天`;
  if (days === 0) return "今天续费";
  if (days <= subscription.reminderDays) return `${days} 天后续费`;
  return `${dateLabel(renewalDate)} 续费`;
}

function subscriptionNeedsConfirmation(subscription: Subscription, today: string): boolean {
  return (
    subscription.status === "active" && Boolean(subscription.nextBillingDate && subscription.nextBillingDate <= today)
  );
}

function subscriptionIsDueSoon(subscription: Subscription, today: string): boolean {
  if (subscription.status !== "active") return false;
  return (
    subscription.renewalState === "due" ||
    subscription.renewalState === "overdue" ||
    (subscription.nextBillingDate ? daysUntil(subscription.nextBillingDate, today) <= subscription.reminderDays : false)
  );
}

/** Yearly plans count 1/12 per month and custom cycles scale to a 30-day month. */
function monthlyCostMinor(subscription: Subscription): number {
  if (subscription.cycle === "year") return subscription.recurringAmountMinor / 12;
  if (subscription.cycle === "custom")
    return (subscription.recurringAmountMinor * 30) / Math.max(1, subscription.customDays ?? 30);
  return subscription.recurringAmountMinor;
}

function SubscriptionCard({
  subscription,
  today,
  trash,
  onEdit,
  onPay
}: {
  subscription: Subscription;
  today: string;
  trash?: boolean;
  onEdit: (subscription: Subscription) => void;
  onPay: (subscription: Subscription) => void;
}) {
  const queryClient = useQueryClient();
  const [showPayments, setShowPayments] = useState(false);
  const [showPaymentTrash, setShowPaymentTrash] = useState(false);
  const paymentsQuery = useQuery({
    queryKey: ["matters", "subscription-payments", subscription.id, showPaymentTrash],
    queryFn: () => api.subscriptionPayments(subscription.id, showPaymentTrash ? "trash" : "active"),
    enabled: showPayments
  });
  const notify = useToast();
  const refreshMatters = () => {
    void queryClient.invalidateQueries({ queryKey: ["matters"] });
  };
  const update = useMutation({
    mutationFn: (status: "active" | "paused" | "cancelled") =>
      api.updateSubscription(subscription.id, { status, expectedUpdatedAt: subscription.updatedAt }),
    onSuccess: (updated, status) => {
      refreshMatters();
      if (status !== "cancelled") return;
      // Cancelling is reversible, so it acts at once and offers undo instead of asking first.
      const previous = subscription.status;
      offerUndo(
        notify,
        `已取消“${subscription.name}”`,
        () => api.updateSubscription(updated.id, { status: previous, expectedUpdatedAt: updated.updatedAt }),
        refreshMatters
      );
    },
    onError: (reason) => notify(reason instanceof Error ? reason.message : "订阅状态更新失败", { tone: "error" })
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSubscription(subscription.id, subscription.updatedAt),
    onSuccess: () => {
      refreshMatters();
      offerUndo(notify, "订阅已移入回收站", () => api.restoreSubscription(subscription.id), refreshMatters);
    }
  });
  const restore = useMutation({
    mutationFn: () => api.restoreSubscription(subscription.id),
    onSuccess: refreshMatters
  });
  const removePayment = useMutation({
    mutationFn: (payment: SubscriptionPayment) =>
      api.deleteSubscriptionPayment(subscription.id, payment.id, payment.updatedAt),
    onSuccess: (_deleted, payment) => {
      refreshMatters();
      void queryClient.invalidateQueries({ queryKey: ["matters", "subscription-payments", subscription.id] });
      offerUndo(
        notify,
        "付款已移入回收站",
        () => api.restoreSubscriptionPayment(subscription.id, payment.id),
        refreshMatters
      );
    }
  });
  const restorePayment = useMutation({
    mutationFn: (payment: SubscriptionPayment) => api.restoreSubscriptionPayment(subscription.id, payment.id),
    onSuccess: () => {
      refreshMatters();
      void queryClient.invalidateQueries({ queryKey: ["matters", "subscription-payments", subscription.id] });
    }
  });
  const hint = subscriptionDateHint(subscription, today);
  const cancelled = subscription.status === "cancelled";
  const needsConfirmation = subscriptionNeedsConfirmation(subscription, today);
  const dueSoon = subscriptionIsDueSoon(subscription, today);
  const statusLabel = cancelled
    ? "已取消"
    : subscription.status === "paused"
      ? "已暂停"
      : needsConfirmation
        ? "待确认"
        : hint;
  const statusTone = needsConfirmation || dueSoon ? "due" : subscription.status;
  return (
    <article className={`subscription-card ${dueSoon ? "is-due" : ""} ${cancelled ? "is-cancelled" : ""}`.trim()}>
      <div className="subscription-card__top">
        <span className="subscription-card__logo">{subscription.name.slice(0, 1)}</span>
        <div className="subscription-card__identity">
          <strong>{subscription.name}</strong>
          <small>
            {subscription.plan || "订阅服务"} ·{" "}
            {subscription.cycle === "month"
              ? "每月"
              : subscription.cycle === "year"
                ? "每年"
                : `每 ${subscription.customDays} 天`}
          </small>
        </div>
        <span className={`matter-status matter-status--${statusTone}`}>{statusLabel}</span>
      </div>
      <div className="subscription-card__summary">
        <div>
          <span>常规价格</span>
          <strong>{amountText(subscription.recurringAmountMinor, subscription.currency)}</strong>
        </div>
        <div>
          <span>下次续费</span>
          <strong>
            {cancelled ? "不再续费" : subscription.nextBillingDate ? dateLabel(subscription.nextBillingDate) : "未设置"}
          </strong>
          <small>{cancelled ? "" : hint}</small>
        </div>
        <div>
          <span>上次付款</span>
          <strong>{subscription.lastPaymentDate ? dateLabel(subscription.lastPaymentDate) : "尚未记录"}</strong>
          <small>
            {subscription.payments[0]
              ? amountText(subscription.payments[0].amountMinor, subscription.payments[0].currency)
              : ""}
          </small>
        </div>
      </div>
      {subscription.note && <p className="subscription-card__note">{subscription.note}</p>}
      <div className="matter-card-actions">
        {trash ? (
          <button type="button" className="secondary-button" onClick={() => restore.mutate()}>
            <ArchiveRestore size={16} />
            恢复订阅
          </button>
        ) : (
          <>
            {cancelled ? (
              <button
                type="button"
                className="primary-button"
                disabled={update.isPending}
                onClick={() => update.mutate("active")}
              >
                <RotateCcw size={16} />
                重新启用
              </button>
            ) : (
              <button type="button" className="primary-button" onClick={() => onPay(subscription)}>
                <Check size={16} />
                记录续费
              </button>
            )}
            <button
              type="button"
              className="secondary-button"
              aria-expanded={showPayments}
              onClick={() => setShowPayments((value) => !value)}
            >
              {showPayments ? "收起付款记录" : "付款记录"}
              <ChevronDown size={15} />
            </button>
            {subscription.website && (
              <a
                className="icon-button"
                href={subscription.website}
                target="_blank"
                rel="noreferrer"
                aria-label="打开订阅网址"
              >
                <ExternalLink size={16} />
              </a>
            )}
            <button className="icon-button" type="button" aria-label="编辑订阅" onClick={() => onEdit(subscription)}>
              <Pencil size={16} />
            </button>
            <button
              className="icon-button danger-icon"
              type="button"
              aria-label="删除订阅"
              onClick={() => remove.mutate()}
            >
              <Trash2 size={16} />
            </button>
            {!cancelled && (
              <button
                className="secondary-button"
                type="button"
                disabled={update.isPending}
                onClick={() => update.mutate(subscription.status === "paused" ? "active" : "paused")}
              >
                {subscription.status === "paused" ? "恢复" : "暂停"}
              </button>
            )}
            {!cancelled && (
              <button
                className="text-button"
                type="button"
                disabled={update.isPending}
                onClick={() => update.mutate("cancelled")}
              >
                取消订阅
              </button>
            )}
          </>
        )}
      </div>
      {showPayments && (
        <div className="subscription-payments">
          <div className="subscription-payments__toolbar">
            <button type="button" className="text-button" onClick={() => setShowPaymentTrash((value) => !value)}>
              {showPaymentTrash ? "返回付款记录" : "付款回收站"}
            </button>
          </div>
          {paymentsQuery.isLoading ? (
            <span>正在读取付款记录…</span>
          ) : (paymentsQuery.data ?? []).length === 0 ? (
            <span>{showPaymentTrash ? "没有已删除的付款" : "还没有付款记录"}</span>
          ) : (
            (paymentsQuery.data ?? []).map((payment: SubscriptionPayment) => (
              <div key={payment.id}>
                <span>{dateLabel(payment.localDate)}</span>
                <strong>{amountText(payment.amountMinor, payment.currency)}</strong>
                <small>
                  {payment.paymentType === "initial"
                    ? "首笔付款"
                    : payment.paymentType === "renewal"
                      ? "续费"
                      : "手动记录"}
                </small>
                {showPaymentTrash ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="恢复付款"
                    onClick={() => restorePayment.mutate(payment)}
                  >
                    <ArchiveRestore size={15} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon-button danger-icon"
                    aria-label="删除付款"
                    onClick={() => removePayment.mutate(payment)}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </article>
  );
}

export function SubscriptionsTab({ today }: { today: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<{ open: boolean; editing?: Subscription }>({ open: false });
  const [paymentSubscription, setPaymentSubscription] = useState<Subscription>();
  const [showTrash, setShowTrash] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const subscriptionsQuery = useQuery({
    queryKey: ["matters", "subscriptions", showTrash],
    queryFn: () => api.allSubscriptions(showTrash ? "trash" : "active")
  });
  const subscriptions = listOf(subscriptionsQuery.data);
  const current = subscriptions.filter((item) => item.status !== "cancelled");
  const cancelled = subscriptions.filter((item) => item.status === "cancelled");
  const running = current.filter((item) => item.status === "active");
  const due = current.filter((item) => subscriptionIsDueSoon(item, today));
  const confirmCount = due.filter((item) => subscriptionNeedsConfirmation(item, today)).length;
  const upcoming = current
    .filter((item) => !due.includes(item))
    .sort((a, b) => (a.nextBillingDate ?? "9999-12-31").localeCompare(b.nextBillingDate ?? "9999-12-31"));
  const monthlyByCurrency = (["CNY", "USD", "TWD", "HKD", "PHP", "JPY", "SGD", "GBP"] as const)
    .map((currency) => ({
      currency,
      amountMinor: Math.round(
        running.filter((item) => item.currency === currency).reduce((sum, item) => sum + monthlyCostMinor(item), 0)
      )
    }))
    .filter((item) => item.amountMinor > 0);
  const card = (item: Subscription) => (
    <SubscriptionCard
      key={item.id}
      subscription={item}
      today={today}
      onEdit={(value) => setForm({ open: true, editing: value })}
      onPay={setPaymentSubscription}
    />
  );
  return (
    <>
      {!showTrash && (
        <div className="matter-summary-grid">
          <article className="matter-summary-grid__main">
            <span>启用中的订阅</span>
            <strong>{running.length} 项</strong>
          </article>
          <article>
            <span>{confirmCount > 0 ? "待确认续费" : "近期续费"}</span>
            <strong className={due.length ? "expense-text" : ""}>
              {confirmCount > 0 ? confirmCount : due.length} 项
            </strong>
          </article>
          <article>
            <span>折合每月</span>
            <strong>
              {monthlyByCurrency.length
                ? monthlyByCurrency.map((item) => amountText(item.amountMinor, item.currency)).join(" + ")
                : "—"}
            </strong>
          </article>
        </div>
      )}
      <div className="matter-section-heading">
        <div>
          <h2>{showTrash ? "订阅回收站" : "订阅列表"}</h2>
          <p>{showTrash ? "删除满 30 天后会自动清理。" : "到期后不会自动视为已续费，确认付款后再更新下一次日期。"}</p>
        </div>
        <div className="matter-heading-actions">
          <button className="secondary-button" onClick={() => setShowTrash((value) => !value)}>
            {showTrash ? <RotateCcw size={17} /> : <Archive size={17} />}
            {showTrash ? "返回订阅" : "回收站"}
          </button>
          {!showTrash && (
            <button className="primary-button" onClick={() => setForm({ open: true })}>
              <Plus size={17} />
              添加订阅
            </button>
          )}
        </div>
      </div>
      {subscriptionsQuery.isLoading ? (
        <div className="skeleton matter-skeleton" />
      ) : subscriptions.length === 0 ? (
        <div className="content-card matter-empty">
          <Clock3 size={34} />
          <strong>{showTrash ? "回收站为空" : "还没有订阅"}</strong>
          <p>
            {showTrash ? "删除的订阅会在这里保留 30 天。" : "把每月或每年的固定服务放在这里，续费日期就不会被忘记。"}
          </p>
          {!showTrash && (
            <button className="secondary-button" onClick={() => setForm({ open: true })}>
              <Plus size={16} />
              添加第一项
            </button>
          )}
        </div>
      ) : showTrash ? (
        <div className="subscription-list">
          {subscriptions.map((item) => (
            <SubscriptionCard
              key={item.id}
              subscription={item}
              today={today}
              trash
              onEdit={() => undefined}
              onPay={() => undefined}
            />
          ))}
        </div>
      ) : (
        <div className="subscription-groups">
          {due.length > 0 && (
            <section>
              <div className="matter-section-heading matter-section-heading--small">
                <div>
                  <h3>需要留意</h3>
                  <p>
                    {confirmCount > 0 ? "续费日已到，确认付款后会推进下一次日期。" : "进入提醒窗口、即将续费的项目。"}
                  </p>
                </div>
                <span className="matter-count-badge">{due.length}</span>
              </div>
              <div className="subscription-list">{due.map(card)}</div>
            </section>
          )}
          {upcoming.length > 0 && (
            <section>
              <div className="matter-section-heading matter-section-heading--small">
                <div>
                  <h3>其他订阅</h3>
                  <p>{upcoming.length} 项启用中或已暂停。</p>
                </div>
              </div>
              <div className="subscription-list">{upcoming.map(card)}</div>
            </section>
          )}
          {cancelled.length > 0 && (
            <section className="subscription-cancelled">
              <button
                type="button"
                className="subscription-cancelled__toggle"
                aria-expanded={showCancelled}
                aria-controls="subscription-cancelled-list"
                onClick={() => setShowCancelled((value) => !value)}
              >
                <span>
                  <strong>已取消</strong>
                  <small>{cancelled.length} 项，不再提醒续费，可以重新启用</small>
                </span>
                <ChevronDown className={showCancelled ? "is-rotated" : ""} size={18} />
              </button>
              {showCancelled && (
                <div id="subscription-cancelled-list" className="subscription-list">
                  {cancelled.map(card)}
                </div>
              )}
            </section>
          )}
        </div>
      )}
      {form.open && (
        <SubscriptionForm
          key={form.editing?.id ?? "new-subscription"}
          open
          onClose={() => {
            setForm({ open: false });
            void queryClient.invalidateQueries({ queryKey: ["matters"] });
          }}
          editing={form.editing}
          today={today}
        />
      )}
      {paymentSubscription && (
        <PaymentForm
          key={paymentSubscription.id}
          open
          onClose={() => {
            setPaymentSubscription(undefined);
            void queryClient.invalidateQueries({ queryKey: ["matters"] });
          }}
          subscription={paymentSubscription}
          today={today}
        />
      )}
    </>
  );
}
