import { DisposalLedger } from "./disposal";

/**
 * The ledger service used by REST routes, MCP tools and the other services. Methods live in one file
 * per concern, layered base → categories → transactions → proposals → disposal, each calling only the
 * ones below it.
 */
export class LedgerRepository extends DisposalLedger {
  exportData(): Record<string, unknown> {
    const transactions = this.listAllTransactions({ deleted: "all" });
    const settings = this.database.prepare("SELECT key, value, updated_at FROM settings ORDER BY key").all();
    return {
      format: "sutady-money-manager",
      version: 1,
      exportedAt: new Date().toISOString(),
      currency: "CNY",
      categories: this.listCategories(undefined, true),
      transactions,
      settings
    };
  }
}
