import { Suspense } from "react";
import { ChartLine } from "lucide-react";
import type { FinanceReport, TransactionKind } from "@shared/types";
import { SegmentedControl } from "../../components/SegmentedControl";
import { money } from "../../utils";
import { FinanceCharts, type TrendMode } from "./insight-state";

interface TrendCardProps {
  report: FinanceReport;
  kind: TransactionKind;
  trendMode: TrendMode;
  averageLabel: string;
  /** Advances once per deliberate change, after real (non-placeholder) data has arrived. */
  animationToken: number;
  motionEnabled: boolean;
  onTrendModeChange: (mode: TrendMode) => void;
}

/** Daily amounts, or the running total against the previous period's same-progress total. */
export function TrendCard({
  report,
  kind,
  trendMode,
  averageLabel,
  animationToken,
  motionEnabled,
  onTrendModeChange
}: TrendCardProps) {
  const kindLabel = kind === "expense" ? "支出" : "收入";
  return (
    <section className="content-card chart-card insights-trend-card">
      <div className="section-title section-title--row">
        <div>
          <h2>
            {kindLabel}
            {trendMode === "cumulative" ? "累计" : "趋势"}
          </h2>
        </div>
        <SegmentedControl
          value={trendMode}
          label="趋势展示方式"
          className="trend-mode-switch"
          options={[
            { value: "daily", label: "每日" },
            { value: "cumulative", label: "累计" }
          ]}
          onChange={onTrendModeChange}
        />
      </div>
      <p className="chart-legend chart-legend--row">
        {trendMode === "cumulative" ? (
          <>
            <i className={`is-${kind}`} />
            本期累计
            <i className="is-previous" />
            上期同期累计
          </>
        ) : (
          <>
            <i className={`is-${kind}`} />
            {averageLabel} {money(report.selectedAverageMinor)}
          </>
        )}
      </p>
      {report.selectedTotalMinor === 0 ? (
        <div className="empty-chart">
          <ChartLine size={36} />
          <strong>这个期间还没有{kindLabel}</strong>
        </div>
      ) : (
        <Suspense
          fallback={
            <div className="trend-chart chart-loading" role="status">
              图表加载中…
            </div>
          }
        >
          <FinanceCharts
            trend={report.trend}
            previousTrend={report.previousTrend}
            trendMode={trendMode}
            categories={report.categories}
            kind={kind}
            averageMinor={report.selectedAverageMinor}
            averageLabel={averageLabel}
            animationToken={animationToken}
            motionEnabled={motionEnabled}
            variant="trend"
          />
        </Suspense>
      )}
    </section>
  );
}
