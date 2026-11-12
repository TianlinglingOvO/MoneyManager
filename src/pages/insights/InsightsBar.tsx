import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Undo2 } from "lucide-react";
import type { FinanceReport, TransactionKind } from "@shared/types";
import { grains, type InsightGrain, type InsightState } from "./insight-state";

interface InsightsBarProps {
  report: FinanceReport | undefined;
  grain: InsightGrain;
  kind: TransactionKind;
  anchor: string;
  today: string;
  isRefreshing: boolean;
  onMove: (direction: -1 | 1) => void;
  onChange: (changes: Partial<InsightState>) => void;
}

/** Sticky period, grain and kind controls. The period label is the page's h1. */
export function InsightsBar({ report, grain, kind, anchor, today, isRefreshing, onMove, onChange }: InsightsBarProps) {
  const [condensed, setCondensed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    // Phones condense the pinned bar after scrolling past the summary; CSS ignores the flag on wider screens.
    const container = document.querySelector<HTMLElement>(".main-column");
    const read = () =>
      container && container.scrollHeight > container.clientHeight ? container.scrollTop : window.scrollY;
    const onScroll = () => {
      const next = read() > 180;
      setCondensed(next);
      if (!next) setExpanded(false);
    };
    onScroll();
    container?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container?.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  const currentPeriodLabel = grain === "week" ? "回到本周" : grain === "month" ? "回到本月" : "回到今年";

  return (
    <section
      className={`insights-bar ${condensed ? "is-condensed" : ""} ${expanded ? "is-expanded" : ""}`.trim()}
      aria-label="期间与收支"
    >
      <div className="period-switcher insights-bar__period">
        <button className="icon-button" onClick={() => onMove(-1)} aria-label="上一个期间">
          <ChevronLeft size={20} />
        </button>
        <div className="anchor-date">
          <h1>{report?.range.label ?? "当前期间"}</h1>
          <input
            type="date"
            value={anchor}
            aria-label="选择期间日期"
            onChange={(event) => onChange({ anchor: event.target.value })}
          />
        </div>
        <button className="icon-button" onClick={() => onMove(1)} aria-label="下一个期间">
          <ChevronRight size={20} />
        </button>
        {report && !report.isCurrentPeriod && (
          <button type="button" className="text-button insights-bar__today" onClick={() => onChange({ anchor: today })}>
            <Undo2 size={15} />
            {currentPeriodLabel}
          </button>
        )}
      </div>
      <button
        type="button"
        className="insights-bar__mode"
        aria-expanded={expanded}
        aria-label="切换周月年与收支"
        onClick={() => setExpanded((value) => !value)}
      >
        {grains.find((item) => item.value === grain)?.label} · {kind === "expense" ? "支出" : "收入"}
        <ChevronDown size={15} />
      </button>
      <div className="segment-control grain-control">
        {grains.map((item) => (
          <button
            key={item.value}
            className={grain === item.value ? "is-active" : ""}
            onClick={() => onChange({ grain: item.value })}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="kind-pills kind-pills--large insight-kind-switch">
        <button className={kind === "expense" ? "is-active" : ""} onClick={() => onChange({ kind: "expense" })}>
          支出
        </button>
        <button className={kind === "income" ? "is-active" : ""} onClick={() => onChange({ kind: "income" })}>
          收入
        </button>
      </div>
      {isRefreshing && (
        <span className="insights-refresh-status" role="status">
          正在更新…
        </span>
      )}
    </section>
  );
}
