import { format } from "date-fns";
import type { PlanSummary, SubscriptionSummary } from "@shared/types";

/**
 * Only renewals whose date has arrived need confirming; ones inside the reminder window are "即将续费".
 * Servers before 2.9.0 send no confirmCount, so attention keeps its old meaning there.
 */
export function subscriptionRenewalHint(
  summary: Pick<SubscriptionSummary, "attentionCount" | "activeCount" | "confirmCount">
): string {
  const confirmCount = summary.confirmCount ?? summary.attentionCount;
  if (confirmCount > 0) return `${confirmCount} 项待确认续费`;
  if (summary.attentionCount > 0) return `${summary.attentionCount} 项即将续费`;
  if (summary.activeCount > 0) return `暂无待确认，共 ${summary.activeCount} 项订阅`;
  return "暂无订阅";
}

function shortDateLabel(value: string): string {
  return format(new Date(`${value}T12:00:00`), "M月d日");
}

/** The overview row leads with the most urgent count, otherwise names the next renewal. */
export function subscriptionOverview(summary: SubscriptionSummary): { headline: string; detail: string } {
  const confirmCount = summary.confirmCount ?? summary.attentionCount;
  const next = summary.upcoming[0];
  const nextLabel = next
    ? `${next.name} · ${next.nextBillingDate ? shortDateLabel(next.nextBillingDate) : "未设日期"}`
    : "";
  if (confirmCount > 0)
    return {
      headline: `${confirmCount} 项待确认`,
      detail: `续费日已到，请确认付款${nextLabel ? ` · ${nextLabel}` : ""}`
    };
  if (summary.attentionCount > 0)
    return { headline: `${summary.attentionCount} 项即将续费`, detail: nextLabel || "进入提醒窗口" };
  if (summary.activeCount > 0)
    return {
      headline: next?.nextBillingDate
        ? `下次 ${shortDateLabel(next.nextBillingDate)}`
        : `${summary.activeCount} 项订阅`,
      detail: next ? `${next.name} · 共 ${summary.activeCount} 项订阅` : `共 ${summary.activeCount} 项订阅`
    };
  return { headline: "暂无订阅", detail: "添加后会在续费前提醒" };
}

export function planOverview(summary: PlanSummary): { headline: string; detail: string } {
  const next = summary.upcoming[0];
  if (summary.attentionCount > 0)
    return {
      headline: `${summary.attentionCount} 项需留意`,
      detail: `共 ${summary.openCount} 项未完成${next ? ` · ${next.title}` : ""}`
    };
  if (summary.openCount > 0)
    return { headline: `${summary.openCount} 项未完成`, detail: next ? `下一项：${next.title}` : "暂时都不急" };
  return { headline: "暂无计划", detail: "预购尾款、某天要付的钱都可以记在这里" };
}
