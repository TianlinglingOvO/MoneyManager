import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { addMonths, addWeeks, addYears, format } from "date-fns";
import { ReceiptText } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { BudgetSheet } from "../components/BudgetSheet";
import { HealthSheet } from "../components/HealthSheet";
import { RecentRecordedList } from "../components/RecentRecordedList";
import { useEntry } from "../entry-context";
import { useLedgerClock } from "../ledger-clock";
import { useReducedMotion, useResolvedChartMotionToken } from "../motion";
import { CategoryBreakdown } from "./insights/CategoryBreakdown";
import { parseInsightState, type InsightState } from "./insights/insight-state";
import { InsightsBar } from "./insights/InsightsBar";
import { InsightsOverview } from "./insights/InsightsOverview";
import { InsightSummary } from "./insights/InsightSummary";
import { TrendCard } from "./insights/TrendCard";

export { planOverview, subscriptionOverview, subscriptionRenewalHint } from "./insights/overview-text";

const insightMotionSessionKey = "money-manager.insights-motion-seen";

function shouldPlayInitialMotion(): boolean {
  try {
    return sessionStorage.getItem(insightMotionSessionKey) !== "true";
  } catch {
    return true;
  }
}

/**
 * The home page. This file owns the URL state, the queries and the chart-motion token;
 * the bar, summary, overview, trend and category cards live in src/pages/insights/.
 * DOM order stays overview → charts → recent (CSS grid areas rearrange it on wide screens).
 */
export function InsightsPage() {
  const { today } = useLedgerClock();
  const { openEntry } = useEntry();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const state = useMemo(() => parseInsightState(searchParams, today), [searchParams, today]);
  const { grain, kind, anchor, trendMode } = state;
  const reducedMotion = useReducedMotion();
  const [chartMotionRequest, requestChartMotion] = useReducer(
    (value: number) => value + 1,
    shouldPlayInitialMotion() ? 1 : 0
  );
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);

  useEffect(() => {
    // Write the defaults into the URL so the address always describes the view.
    const next = new URLSearchParams(searchParams);
    let changed = false;
    if (searchParams.get("grain") !== grain) {
      next.set("grain", grain);
      changed = true;
    }
    if (searchParams.get("anchor") !== anchor) {
      next.set("anchor", anchor);
      changed = true;
    }
    if (searchParams.get("kind") !== kind) {
      next.set("kind", kind);
      changed = true;
    }
    if (changed) setSearchParams(next, { replace: true });
  }, [anchor, grain, kind, searchParams, setSearchParams]);

  const updateState = (changes: Partial<InsightState>) => {
    const nextGrain = changes.grain ?? grain;
    const nextAnchor = changes.anchor ?? anchor;
    const nextKind = changes.kind ?? kind;
    const nextTrend = changes.trendMode ?? trendMode;
    if (nextGrain === grain && nextAnchor === anchor && nextKind === kind && nextTrend === trendMode) return;
    const next = new URLSearchParams(searchParams);
    next.set("grain", nextGrain);
    next.set("anchor", nextAnchor);
    next.set("kind", nextKind);
    if (nextTrend === "cumulative") next.set("trend", "cumulative");
    else next.delete("trend");
    setSearchParams(next, { replace: true });
    requestChartMotion();
  };

  const reportQuery = useQuery({
    queryKey: ["report", grain, anchor, kind],
    queryFn: () => api.report(grain, anchor, kind),
    placeholderData: keepPreviousData
  });
  const recentQuery = useQuery({
    queryKey: ["transactions", "insights-recent"],
    queryFn: () => api.transactions({ sort: "recorded", deleted: "active", page: 1, pageSize: 6 })
  });
  const loanSummaryQuery = useQuery({
    queryKey: ["matters", "loans", "summary"],
    queryFn: api.loanSummary,
    staleTime: 60_000
  });
  const subscriptionSummaryQuery = useQuery({
    queryKey: ["matters", "subscriptions", "summary"],
    queryFn: api.subscriptionSummary,
    staleTime: 60_000
  });
  const planSummaryQuery = useQuery({
    queryKey: ["matters", "plans", "summary"],
    queryFn: api.planSummary,
    staleTime: 60_000
  });
  const fundsSummaryQuery = useQuery({ queryKey: ["funds", "summary"], queryFn: api.fundsSummary, staleTime: 30_000 });
  const report = reportQuery.data;
  const budgetMonth = report?.range.start.slice(0, 7) ?? anchor.slice(0, 7);
  // Budget and health belong to a natural month of expenses.
  const showPlanning = grain === "month" && kind === "expense";
  const budgetQuery = useQuery({
    queryKey: ["budget", budgetMonth],
    queryFn: () => api.budget(budgetMonth),
    enabled: showPlanning
  });
  const healthQuery = useQuery({
    queryKey: ["health", budgetMonth],
    queryFn: () => api.healthReport(budgetMonth),
    enabled: showPlanning
  });
  const expenseCategoriesQuery = useQuery({
    queryKey: ["categories", "expense", true],
    queryFn: () => api.categories("expense", true),
    enabled: budgetOpen
  });
  const averageLabel = report?.averageUnit === "month" ? "月均" : "日均";
  const motionKey = `${grain}:${anchor}:${kind}`;
  const chartMotionToken = useResolvedChartMotionToken(
    chartMotionRequest,
    reportQuery.isPlaceholderData,
    Boolean(report)
  );

  useEffect(() => {
    if (chartMotionToken <= 0) return;
    try {
      sessionStorage.setItem(insightMotionSessionKey, "true");
    } catch {
      /* device storage may be unavailable */
    }
  }, [chartMotionToken]);

  const move = (direction: -1 | 1) => {
    const date = new Date(`${anchor}T12:00:00`);
    const next =
      grain === "week"
        ? addWeeks(date, direction)
        : grain === "month"
          ? addMonths(date, direction)
          : addYears(date, direction);
    updateState({ anchor: format(next, "yyyy-MM-dd") });
  };
  const ledgerPath = useCallback(
    (categoryId?: string) => {
      const params = new URLSearchParams({
        view: "ledger",
        period: grain === "year" ? "year" : "month",
        anchor,
        kind,
        returnTo: `/?grain=${grain}&anchor=${anchor}&kind=${kind}${trendMode === "cumulative" ? "&trend=cumulative" : ""}`
      });
      if (categoryId) params.set("categoryId", categoryId);
      return `/bills?${params.toString()}`;
    },
    [grain, anchor, kind, trendMode]
  );
  // Stable across unrelated re-renders so the memoized donut does not re-render mid-animation.
  const selectCategory = useCallback((categoryId: string) => navigate(ledgerPath(categoryId)), [navigate, ledgerPath]);

  const showOverview =
    showPlanning ||
    Boolean(fundsSummaryQuery.data || loanSummaryQuery.data || subscriptionSummaryQuery.data || planSummaryQuery.data);

  return (
    <div className={`page insights-page ${reportQuery.isFetching && report ? "is-refreshing" : ""}`}>
      <InsightsBar
        report={report}
        grain={grain}
        kind={kind}
        anchor={anchor}
        today={today}
        isRefreshing={reportQuery.isFetching && Boolean(report)}
        onMove={move}
        onChange={updateState}
      />

      {reportQuery.isPending && !report ? (
        <div className="skeleton chart-skeleton" />
      ) : !report ? (
        <div className="error-card">洞察暂时无法加载。</div>
      ) : (
        <>
          <InsightSummary report={report} kind={kind} averageLabel={averageLabel} motionKey={motionKey} />

          <div className="insights-layout">
            {showOverview && (
              <InsightsOverview
                showPlanning={showPlanning}
                budget={budgetQuery.data}
                health={healthQuery.data}
                isHealthPending={healthQuery.isPending}
                funds={fundsSummaryQuery.data}
                loans={loanSummaryQuery.data}
                subscriptions={subscriptionSummaryQuery.data}
                plans={planSummaryQuery.data}
                onOpenBudget={() => setBudgetOpen(true)}
                onOpenHealth={() => setHealthOpen(true)}
              />
            )}

            <div className="insights-main">
              <TrendCard
                report={report}
                kind={kind}
                trendMode={trendMode}
                averageLabel={averageLabel}
                animationToken={chartMotionToken}
                motionEnabled={!reducedMotion}
                onTrendModeChange={(value) => updateState({ trendMode: value })}
              />
              <CategoryBreakdown
                report={report}
                kind={kind}
                averageLabel={averageLabel}
                chartMotionToken={chartMotionToken}
                motionEnabled={!reducedMotion}
                ledgerPath={ledgerPath}
                onSelectCategory={selectCategory}
              />
            </div>

            <section className="ledger-section insights-recent-card">
              <div className="section-title section-title--row">
                <div>
                  <h2>最近录入</h2>
                </div>
                <ReceiptText size={22} />
              </div>
              <RecentRecordedList items={recentQuery.data?.items ?? []} onEdit={openEntry} />
            </section>
          </div>
          <BudgetSheet
            open={budgetOpen}
            month={budgetMonth}
            budget={budgetQuery.data}
            categories={expenseCategoriesQuery.data ?? []}
            onClose={() => setBudgetOpen(false)}
          />
          <HealthSheet
            open={healthOpen}
            month={budgetMonth}
            report={healthQuery.data}
            isLoading={healthQuery.isPending}
            isError={healthQuery.isError}
            onClose={() => setHealthOpen(false)}
            onOpenBudget={() => setBudgetOpen(true)}
          />
        </>
      )}
    </div>
  );
}
