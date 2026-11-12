import { format } from "date-fns";

/** Day label for funds rows; the year is shown only when it differs from the ledger's current year. */
export function shortDate(value: string, today: string): string {
  return format(new Date(`${value}T12:00:00`), value.slice(0, 4) === today.slice(0, 4) ? "M月d日" : "yyyy年M月d日");
}
