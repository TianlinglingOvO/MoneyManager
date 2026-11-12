import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import type { FinanceReport, TransactionKind } from "@shared/types";
import { MoneyValue } from "../../components/MoneyValue";
import { comparisonHeadline, formatSameProgressWindow } from "../../insights-comparison";
import { money, percentLabel } from "../../utils";

interface InsightSummaryProps {
  report: FinanceReport;
  kind: TransactionKind;
  averageLabel: string;
  /** Changes with the period, grain or kind so the amounts count up again. */
  motionKey: string;
}

/** Period total with the other kind and the balance, the average, and the same-progress comparison. */
export function InsightSummary({ report, kind, averageLabel, motionKey }: InsightSummaryProps) {
  const { state } = report.selectedComparison;
  const rising = state === "up" || state === "new";
  // More spending is a warning; more income is good news.
  const comparisonTone = state === "same" ? "neutral" : (kind === "expense") === rising ? "warning" : "positive";
  const ComparisonIcon = rising ? ArrowUpRight : state === "down" ? ArrowDownRight : Minus;

  return (
    <section className="insight-summary" aria-label="期间摘要">
      <article className="insight-summary__primary">
        <span>{kind === "expense" ? "本期支出" : "本期收入"}</span>
        <strong>
          <MoneyValue amountMinor={report.selectedTotalMinor} animateKey={motionKey} />
        </strong>
        <small>
          {kind === "expense" ? `收入 ${money(report.incomeMinor)}` : `支出 ${money(report.expenseMinor)}`} · 结余{" "}
          {report.balanceMinor < 0 ? "−" : ""}
          {money(Math.abs(report.balanceMinor))}
        </small>
      </article>
      <div className="insight-summary__metrics">
        <article>
          <span>{averageLabel}</span>
          <strong>
            <MoneyValue amountMinor={report.selectedAverageMinor} animateKey={motionKey} />
          </strong>
          <small>
            按 {report.averageDivisor} 个{report.averageUnit === "month" ? "月" : "自然日"}计算
          </small>
        </article>
        <article className={`is-${comparisonTone}`}>
          <span>{comparisonHeadline(report.grain, report.isCurrentPeriod, report.previousRange.label)}</span>
          <strong>
            <ComparisonIcon size={19} />
            {percentLabel(report.selectedComparison.percent, report.selectedComparison.state)}
          </strong>
          <small>
            {formatSameProgressWindow(report.previousRange.start, report.previousRange.end, report.grain === "year")} ·{" "}
            <span className="nowrap">
              {report.selectedComparison.delta >= 0 ? "+" : "−"}
              {money(Math.abs(report.selectedComparison.delta))}
            </span>
          </small>
        </article>
        <article>
          <span>记录笔数</span>
          <strong>{report.transactionCount}</strong>
          <small>本期有效账目</small>
        </article>
      </div>
    </section>
  );
}
