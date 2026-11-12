import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "./config";
import { AppError } from "./errors";
import { isValidTimezone, ledgerDate } from "./ledger-date";
import type { LedgerRepository } from "./repository";

/** Idempotency bookkeeping stored in `settings`; never shown to the browser. */
const internalSettingPrefixes = [
  "funds.account_balance_request.",
  "funds.adjustment_request.",
  "funds.adjustment_undo_request."
] as const;

function isInternalSettingKey(key: string): boolean {
  return internalSettingPrefixes.some((prefix) => key.startsWith(prefix));
}

export interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

export class SettingsService {
  constructor(
    private readonly database: DatabaseSync,
    private readonly repository: LedgerRepository,
    private readonly config: AppConfig
  ) {}

  /** The ledger clock the browser must follow, plus the user-visible settings rows. */
  overview(): { currency: "CNY"; timezone: string; today: string; rows: SettingRow[] } {
    const rows = (
      this.database.prepare("SELECT key, value, updated_at FROM settings ORDER BY key").all() as unknown as SettingRow[]
    ).filter((row) => !isInternalSettingKey(row.key));
    return { currency: "CNY", timezone: this.config.timezone, today: ledgerDate(this.config.timezone), rows };
  }

  private upsert(key: string, value: string, now: string): void {
    this.database
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, now);
  }

  /** First-run timezone initialization from the browser. The running config follows immediately. */
  setTimezone(timezone: string): { timezone: string; updatedAt: string; restartRequiredForOpenClawDefaults: true } {
    if (!isValidTimezone(timezone)) throw new AppError("无效的时区");
    const now = new Date().toISOString();
    this.upsert("timezone", timezone, now);
    this.upsert("timezone.initialized", "true", now);
    this.config.timezone = timezone;
    this.repository.audit("user", "settings.timezone", "settings", "timezone");
    return { timezone, updatedAt: now, restartRequiredForOpenClawDefaults: true };
  }
}
