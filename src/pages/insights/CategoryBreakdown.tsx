import { Suspense, useMemo, useReducer, useState } from "react";
import { Link } from "react-router-dom";
import type { FinanceReport, TransactionKind } from "@shared/types";
import { buildCategoryComposition, categoryCompositionPercent } from "../../category-composition";
import { SegmentedControl } from "../../components/SegmentedControl";
import { categoryDetailAriaLabel, previousAmountLabel } from "../../insights-comparison";
import { money, percentLabel } from "../../utils";
import { FinanceCharts } from "./insight-state";

type BreakdownView = "detail" | "composition";

interface CategoryBreakdownProps {
  report: FinanceReport;
  kind: TransactionKind;
  averageLabel: string;
  /** The page's chart token; switching to the donut adds this card's own replay on top. */
  chartMotionToken: number;
  motionEnabled: boolean;
  /** Bills URL for a category, carrying the return address back to this period. */
  ledgerPath: (categoryId?: string) => string;
  onSelectCategory: (categoryId: string) => void;
}

/**
 * The two category panels are mutually exclusive: the ranked detail list with the
 * previous-period amount, or the donut that shows every positive category.
 */
export function CategoryBreakdown({
  report,
  kind,
  averageLabel,
  chartMotionToken,
  motionEnabled,
  ledgerPath,
  onSelectCategory
}: CategoryBreakdownProps) {
  const [view, setView] = useState<BreakdownView>("detail");
  const [showAll, setShowAll] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [replayRequest, requestReplay] = useReducer((value: number) => value + 1, 0);
  const visibleCategories = showAll ? report.categories : report.categories.slice(0, 5);
  const compositionCategories = useMemo(() => buildCategoryComposition(report.categories), [report.categories]);

  const changeView = (value: BreakdownView) => {
    if (value === view) return;
    setView(value);
    setActiveCategoryId(null);
    if (value === "composition") requestReplay();
  };

  return (
    <section className="ledger-section category-breakdown-card">
      <div className="section-title section-title--row">
        <h2>{view === "detail" ? "分类明细" : "分类构成"}</h2>
        <SegmentedControl
          value={view}
          label="分类展示方式"
          className="breakdown-switch"
          options={[
            { value: "detail", label: "明细" },
            { value: "composition", label: "构成" }
          ]}
          onChange={changeView}
        />
      </div>
      <div className="breakdown-panel" key={view} aria-label={view === "detail" ? "分类明细" : "分类构成"}>
        {view === "detail" ? (
          <>
            <div className="ranking-list">
              {report.categories.length === 0 && <p className="muted-copy">暂无分类数据</p>}
              {visibleCategories.map((category, index) => (
                <Link
                  className="ranking-row"
                  key={category.categoryId}
                  to={ledgerPath(category.categoryId)}
                  aria-label={categoryDetailAriaLabel(
                    category.name,
                    category.amountMinor,
                    category.previousAmountMinor,
                    category.changePercent,
                    category.changeState
                  )}
                >
                  <span className="ranking-row__number">{String(index + 1).padStart(2, "0")}</span>
                  <span className="ranking-row__icon" style={{ background: `${category.color}18` }}>
                    {category.icon}
                  </span>
                  <div className="ranking-row__body">
                    <strong>{category.name}</strong>
                    <small>{previousAmountLabel(category.previousAmountMinor, category.changeState)}</small>
                  </div>
                  <div className="ranking-row__value">
                    <strong>{money(category.amountMinor)}</strong>
                    <small className={`is-${category.changeState}`}>
                      {percentLabel(category.changePercent, category.changeState)}
                    </small>
                  </div>
                </Link>
              ))}
            </div>
            {report.categories.length > 5 && (
              <button className="text-button ranking-expand" onClick={() => setShowAll((value) => !value)}>
                {showAll ? "收起分类" : `展开全部（${report.categories.length}）`}
              </button>
            )}
          </>
        ) : compositionCategories.length === 0 ? (
          <div className="empty-chart">
            <strong>暂无构成数据</strong>
          </div>
        ) : (
          <div className="category-composition">
            <Suspense
              fallback={
                <div className="pie-chart chart-loading" role="status">
                  图表加载中…
                </div>
              }
            >
              <FinanceCharts
                trend={report.trend}
                categories={report.categories}
                kind={kind}
                averageMinor={report.selectedAverageMinor}
                averageLabel={averageLabel}
                animationToken={chartMotionToken + replayRequest}
                motionEnabled={motionEnabled}
                activeCategoryId={activeCategoryId}
                onCategoryHighlight={setActiveCategoryId}
                variant="pie"
                onCategorySelect={onSelectCategory}
              />
            </Suspense>
            <div className="pie-legend">
              {compositionCategories.map((item) => (
                <Link
                  className={`pie-legend__item ${activeCategoryId === item.categoryId ? "is-active" : ""} ${activeCategoryId && activeCategoryId !== item.categoryId ? "is-dimmed" : ""}`.trim()}
                  key={item.categoryId}
                  to={ledgerPath(item.categoryId)}
                  aria-label={`查看${item.name}分类账单`}
                  onMouseEnter={() => setActiveCategoryId(item.categoryId)}
                  onMouseLeave={() => setActiveCategoryId(null)}
                  onFocus={() => setActiveCategoryId(item.categoryId)}
                  onBlur={() => setActiveCategoryId(null)}
                  onPointerDown={() => setActiveCategoryId(item.categoryId)}
                  onPointerCancel={() => setActiveCategoryId(null)}
                >
                  <span>
                    <i style={{ background: item.color }} />
                    {item.name}
                  </span>
                  <strong>{money(item.amountMinor)}</strong>
                  <b>{categoryCompositionPercent(item.percent)}</b>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
