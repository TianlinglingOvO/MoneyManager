import { matterDeleteSchema } from "../../shared/schemas";
import { PlanMatters } from "./plans";

export type {
  BorrowerInput,
  LoanCreateInput,
  PaymentInput,
  PlanInput,
  RepaymentInput,
  SubscriptionInput
} from "./base";

/**
 * The matters service used by REST routes, MCP tools, health checks and the reminder.
 * Its methods live in one file per domain, layered base → loans → subscriptions → plans;
 * a layer may call the ones below it, and every write still runs in one savepoint.
 */
export class MattersRepository extends PlanMatters {
  exportData(): Record<string, unknown> {
    return {
      borrowers: this.allPages((page) => this.listBorrowers({ status: "all", page, pageSize: 100 })),
      loans: this.allPages((page) => this.listLoans({ status: "all", page, pageSize: 100 })),
      subscriptions: this.allPages((page) => this.listSubscriptions({ status: "all", page, pageSize: 100 })),
      plans: this.allPages((page) => this.listPlans({ status: "all", page, pageSize: 100 }))
    };
  }

  parseDeleteInput(raw: unknown): { expectedUpdatedAt?: string } {
    return matterDeleteSchema.parse(raw ?? {});
  }
}
