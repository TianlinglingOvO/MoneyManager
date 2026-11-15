import { CalendarDays, ChevronRight, Clock3, HandCoins, ShieldCheck, Target, WalletCards } from "lucide-react";
import { Link } from "react-router-dom";
import type {
  FundsSummary,
  HealthReport,
  LoanSummary,
  MonthlyBudget,
  PlanSummary,
  SubscriptionSummary
} from "@shared/types";
import { formatAccountBalance } from "../../components/AccountPicker";
import { budgetProgress, budgetTone, hasConfiguredBudget } from "../../finance-health";
import { money } from "../../utils";
import { planOverview, subscriptionOverview } from "./overview-text";

interface InsightsOverviewProps {
  /** Budget and health rows only make sense for a month of expenses. */
  showPlanning: boolean;
  budget: MonthlyBudget | undefined;
  health: HealthReport | undefined;
  isHealthPending: boolean;
  funds: FundsSummary | undefined;
  loans: LoanSummary | undefined;
  subscriptions: SubscriptionSummary | undefined;
  plans: PlanSummary | undefined;
  onOpenBudget: () => void;
  onOpenHealth: () => void;
}

/** One list for budget, ledger health, funds, receivables, renewals and plans; each row drills down. */
export function InsightsOverview({
  showPlanning,
  budget,
  health,
  isHealthPending,
  funds,
  loans,
  subscriptions,
  plans,
  onOpenBudget,
  onOpenHealth
}: InsightsOverviewProps) {
  const progress = budgetProgress(budget?.totalMinor ?? null, budget?.spentMinor ?? 0);
  const tone = budgetTone(budget?.totalMinor ?? null, budget?.spentMinor ?? 0);
  const showForecast = Boolean(
    budget?.totalMinor != null && budget.elapsedDays > 0 && budget.elapsedDays < budget.daysInMonth
  );

  const activeIssues = health?.issues.filter((issue) => !issue.acknowledged) ?? [];
  const criticalIssues = activeIssues.filter((issue) => issue.severity === "critical").length;
  const warningIssues = activeIssues.filter((issue) => issue.severity === "warning").length;
  const infoIssues = activeIssues.length - criticalIssues - warningIssues;
  const healthBreakdown = [
    criticalIssues > 0 ? `${criticalIssues} 项需要处理` : null,
    warningIssues > 0 ? `${warningIssues} 项建议核对` : null,
    infoIssues > 0 ? `${infoIssues} 项提示` : null
  ]
    .filter(Boolean)
    .join(" · ");

  // Foreign balances are listed next to the CNY total, never converted into it.
  const otherFunds = funds
    ? (["USD", "USDT", "TWD", "HKD", "PHP", "JPY", "SGD", "GBP"] as const)
        .filter((currency) => funds.currencyTotals[currency] !== 0)
        .map((currency) => formatAccountBalance(funds.currencyTotals[currency], currency))
    : [];
  const fundsDetail =
    otherFunds.length > 0 ? `另有 ${otherFunds.join(" · ")}` : `${funds?.accountCount ?? 0} 个可用账户 · 查看资金`;

  const subscriptionRow = subscriptions ? subscriptionOverview(subscriptions) : null;
  const planRow = plans ? planOverview(plans) : null;

  return (
    <section className="content-card insights-overview" aria-label="预算与财务事项">
      {showPlanning && (
        <button className={`insights-overview__row is-${tone}`} type="button" onClick={onOpenBudget}>
          <span className="insights-overview__icon">
            <Target size={18} />
          </span>
          <span className="insights-overview__body">
            <small>本月预算</small>
            {hasConfiguredBudget(budget) ? (
              <>
                <strong>
                  {budget?.totalMinor == null ? (
                    `${budget?.categories.length ?? 0} 个分类预算`
                  ) : (
                    <>
                      {money(budget.spentMinor)} <em>/ {money(budget.totalMinor)}</em>
                    </>
                  )}
                </strong>
                {budget?.totalMinor != null && (
                  <i aria-hidden="true">
                    <b style={{ width: `${progress ?? 0}%` }} />
                  </i>
                )}
                <span>
                  {budget?.totalMinor == null
                    ? "按分类分别提醒"
                    : budget.remainingMinor != null && budget.remainingMinor < 0
                      ? `已超支 ${money(Math.abs(budget.remainingMinor))}`
                      : `还可使用 ${money(budget.remainingMinor ?? 0)}`}
                  {showForecast && budget ? ` · 预计月底 ${money(budget.forecastMinor)}` : ""}
                </span>
              </>
            ) : (
              <>
                <strong>设置本月预算</strong>
                <span>只提醒，不限制记账</span>
              </>
            )}
          </span>
          <ChevronRight size={16} />
        </button>
      )}
      {showPlanning && (
        <button
          className={`insights-overview__row health-card ${(health?.issueCount ?? 0) > 0 ? "has-issues" : ""}`}
          type="button"
          onClick={onOpenHealth}
        >
          <span className="insights-overview__icon">
            <ShieldCheck size={18} />
          </span>
          <span className="insights-overview__body">
            <small>账本体检</small>
            <strong>
              {isHealthPending
                ? "正在检查…"
                : activeIssues.length > 0
                  ? `${activeIssues.length} 项待核对`
                  : "暂无待核对"}
            </strong>
            <span>
              {activeIssues.length > 0
                ? healthBreakdown
                : `目前没有需要处理的项目 · 数据健康度 ${health?.score ?? 100} 分`}
            </span>
          </span>
          <ChevronRight size={16} />
        </button>
      )}
      {funds && (
        <Link to="/funds" className="insights-overview__row insights-overview__row--funds">
          <span className="insights-overview__icon">
            <WalletCards size={18} />
          </span>
          <span className="insights-overview__body">
            <small>{funds.enabled ? "总资金" : "资金追踪"}</small>
            <strong>{funds.enabled ? money(funds.totalMinor) : "尚未启用"}</strong>
            <span>{funds.enabled ? fundsDetail : "填写现实余额后开始追踪"}</span>
          </span>
          <ChevronRight size={16} />
        </Link>
      )}
      {loans && (
        <Link to="/matters?tab=loans" className="insights-overview__row insights-overview__row--loan">
          <span className="insights-overview__icon">
            <HandCoins size={18} />
          </span>
          <span className="insights-overview__body">
            <small>待收款</small>
            <strong>{money(loans.outstandingMinor)}</strong>
            <span>{loans.borrowerCount} 位借款人 · 查看借款</span>
          </span>
          <ChevronRight size={16} />
        </Link>
      )}
      {subscriptionRow && (
        <Link to="/matters?tab=subscriptions" className="insights-overview__row insights-overview__row--subscription">
          <span className="insights-overview__icon">
            <Clock3 size={18} />
          </span>
          <span className="insights-overview__body">
            <small>订阅续费</small>
            <strong>{subscriptionRow.headline}</strong>
            <span>{subscriptionRow.detail}</span>
          </span>
          <ChevronRight size={16} />
        </Link>
      )}
      {planRow && (
        <Link to="/matters?tab=plans" className="insights-overview__row insights-overview__row--plan">
          <span className="insights-overview__icon">
            <CalendarDays size={18} />
          </span>
          <span className="insights-overview__body">
            <small>待办计划</small>
            <strong>{planRow.headline}</strong>
            <span>{planRow.detail}</span>
          </span>
          <ChevronRight size={16} />
        </Link>
      )}
    </section>
  );
}
