import { lazy } from "react";
import type { ReportGrain, TransactionKind } from "@shared/types";
import { isLocalDate } from "../../utils";

/** Recharts stays in this one lazily loaded chunk; the trend card and the donut share it. */
export const FinanceCharts = lazy(() => import("../../components/FinanceCharts"));

export type InsightGrain = Exclude<ReportGrain, "day">;
export type TrendMode = "daily" | "cumulative";

export interface InsightState {
  grain: InsightGrain;
  kind: TransactionKind;
  trendMode: TrendMode;
  anchor: string;
}

export const grains: Array<{ value: InsightGrain; label: string }> = [
  { value: "week", label: "周" },
  { value: "month", label: "月" },
  { value: "year", label: "年" }
];

/** The page state lives in the URL so a period can be shared and drill-downs can return to it. */
export function parseInsightState(searchParams: URLSearchParams, fallbackAnchor: string): InsightState {
  const rawGrain = searchParams.get("grain");
  const grain: InsightGrain = rawGrain === "week" || rawGrain === "year" ? rawGrain : "month";
  const rawKind = searchParams.get("kind");
  const kind: TransactionKind = rawKind === "income" ? "income" : "expense";
  const trendMode: TrendMode = searchParams.get("trend") === "cumulative" ? "cumulative" : "daily";
  return {
    grain,
    kind,
    trendMode,
    anchor: isLocalDate(searchParams.get("anchor")) ? searchParams.get("anchor")! : fallbackAnchor
  };
}
