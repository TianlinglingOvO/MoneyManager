/**
 * The ledger's own calendar. Every "today", period boundary and reminder time is
 * derived from the ledger timezone setting, never from the host or browser clock.
 */

export interface LedgerDateTime {
  /** Calendar date in the ledger timezone, `YYYY-MM-DD`. */
  date: string;
  /** Wall-clock time in the ledger timezone, `HH:mm` (24-hour). */
  time: string;
}

export function ledgerDateTime(timezone: string, now = new Date()): LedgerDateTime {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { date: `${value.year}-${value.month}-${value.day}`, time: `${value.hour}:${value.minute}` };
}

/** Today's calendar date in the given IANA timezone, `YYYY-MM-DD`. */
export function ledgerDate(timezone: string, now = new Date()): string {
  return ledgerDateTime(timezone, now).date;
}

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("zh-CN", { timeZone: timezone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Services hold a timezone source instead of a copied string, so a timezone change
 * (Settings or OpenClaw) takes effect everywhere at once without a restart.
 */
export type TimezoneSource = string | (() => string);

export function resolveTimezone(source: TimezoneSource): string {
  return typeof source === "function" ? source() : source;
}
