function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * The next billing date of an anchored subscription cycle. Month and year cycles
 * return to `anchorDay` (the day of the start date) whenever the target month has
 * it, so a plan started on the 31st bills on 28 Feb and then on 31 Mar again.
 * The server advances renewals with this; the browser previews the same date.
 */
export function addBillingPeriod(
  date: string,
  cycle: "month" | "year" | "custom",
  customDays: number | null,
  anchorDay: number
): string {
  const [year, month, day] = date.split("-").map(Number);
  if (cycle === "custom") {
    const next = new Date(Date.UTC(year, month - 1, day));
    next.setUTCDate(next.getUTCDate() + (customDays ?? 1));
    return next.toISOString().slice(0, 10);
  }
  const monthOffset = cycle === "year" ? 12 : 1;
  const targetMonth = month - 1 + monthOffset;
  const targetYear = year + Math.floor(targetMonth / 12);
  const targetMonthIndex = ((targetMonth % 12) + 12) % 12;
  const targetDay = Math.min(anchorDay, daysInMonth(targetYear, targetMonthIndex));
  return `${targetYear.toString().padStart(4, "0")}-${(targetMonthIndex + 1).toString().padStart(2, "0")}-${targetDay.toString().padStart(2, "0")}`;
}
