import type { DatabaseSync } from "node:sqlite";
import { AppearanceService } from "./appearance";
import { BackupService } from "./backup";
import { BudgetService } from "./budgets";
import type { AppConfig } from "./config";
import { FundsService } from "./funds";
import { HealthService } from "./health";
import { ledgerDate } from "./ledger-date";
import { MattersRepository } from "./matters";
import { OpenClawControlService } from "./openclaw-control";
import { OpenClawReminderService } from "./openclaw-reminder";
import { LedgerRepository } from "./repository";
import { SettingsService } from "./settings";

/** Every domain service, built once per process. REST routes and MCP tools share these instances. */
export interface AppServices {
  repository: LedgerRepository;
  backup: BackupService;
  openclaw: OpenClawControlService;
  appearance: AppearanceService;
  matters: MattersRepository;
  budgets: BudgetService;
  health: HealthService;
  funds: FundsService;
  reminder: OpenClawReminderService;
  settings: SettingsService;
}

/** What a route module needs: the services plus the raw config and database for health probes. */
export interface AppContext {
  config: AppConfig;
  database: DatabaseSync;
  services: AppServices;
}

/**
 * Wires the service graph and runs the startup sweeps (expired trash, stale OpenClaw
 * operations). Services read the timezone through `config`, so they all follow a
 * timezone change at the same moment.
 */
export function createServices(config: AppConfig, database: DatabaseSync): AppServices {
  const timezone = () => config.timezone;
  const repository = new LedgerRepository(database);
  const funds = new FundsService(database, repository, () => ledgerDate(config.timezone));
  repository.attachFundsService(funds);
  repository.purgeExpiredTrash();
  const budgets = new BudgetService(database, repository, timezone);
  const health = new HealthService(database, repository, budgets);
  const backup = new BackupService(database, repository, config);
  const openclaw = new OpenClawControlService(database, repository, config, budgets, funds);
  openclaw.reconcileStaleRunningOperations();
  const appearance = new AppearanceService(database, repository);
  const matters = new MattersRepository(database, repository, timezone, funds);
  const reminder = new OpenClawReminderService(database, config, matters);
  const settings = new SettingsService(database, repository, config);
  return { repository, backup, openclaw, appearance, matters, budgets, health, funds, reminder, settings };
}
