import { useQuery } from "@tanstack/react-query";
import { WalletCards } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useLedgerClock } from "../ledger-clock";
import { LoansTab } from "./matters/LoansTab";
import { PlansTab } from "./matters/PlansTab";
import { SubscriptionsTab } from "./matters/SubscriptionsTab";

type MatterTab = "loans" | "subscriptions" | "plans";

function parseMatterTab(value: string | null): MatterTab {
  return value === "subscriptions" || value === "plans" ? value : "loans";
}

export function MattersPage() {
  const { today } = useLedgerClock();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseMatterTab(searchParams.get("tab"));
  const setTab = (value: MatterTab) => {
    if (value === "plans") {
      const next = new URLSearchParams(searchParams);
      next.set("tab", "plans");
      setSearchParams(next, { replace: true });
      return;
    }
    setSearchParams({ tab: value }, { replace: true });
  };
  const subscriptionSummaryQuery = useQuery({
    queryKey: ["matters", "subscriptions", "badge"],
    queryFn: api.subscriptionSummary,
    staleTime: 60_000
  });
  const planSummaryQuery = useQuery({
    queryKey: ["matters", "plans", "badge"],
    queryFn: api.planSummary,
    staleTime: 60_000
  });
  const attentionCount = subscriptionSummaryQuery.data?.attentionCount ?? 0;
  const planAttentionCount = planSummaryQuery.data?.attentionCount ?? 0;
  return (
    <div className="page matters-page">
      <header className="page-heading page-heading--row">
        <div>
          <p className="eyebrow">财务事项</p>
          <h1>借款、订阅与计划</h1>
          <p>把不适合放进日常账单的财务承诺，放在一个容易回看的地方。</p>
        </div>
        <div className="matters-heading-icon">
          <WalletCards size={25} />
        </div>
      </header>
      <div className="view-tabs matters-tabs" role="tablist" aria-label="财务事项分类">
        <button
          role="tab"
          aria-selected={tab === "loans"}
          className={tab === "loans" ? "is-active" : ""}
          onClick={() => setTab("loans")}
        >
          借款
        </button>
        <button
          role="tab"
          aria-selected={tab === "subscriptions"}
          aria-label={attentionCount > 0 ? `订阅，${attentionCount}项需要留意` : "订阅"}
          className={tab === "subscriptions" ? "is-active" : ""}
          onClick={() => setTab("subscriptions")}
        >
          <span>订阅</span>
          {attentionCount > 0 && <em className="matter-tab-badge">{attentionCount}</em>}
        </button>
        <button
          role="tab"
          aria-selected={tab === "plans"}
          aria-label={planAttentionCount > 0 ? `计划，${planAttentionCount}项需要留意` : "计划"}
          className={tab === "plans" ? "is-active" : ""}
          onClick={() => setTab("plans")}
        >
          <span>计划</span>
          {planAttentionCount > 0 && <em className="matter-tab-badge">{planAttentionCount}</em>}
        </button>
      </div>
      {tab === "loans" ? (
        <LoansTab today={today} />
      ) : tab === "subscriptions" ? (
        <SubscriptionsTab today={today} />
      ) : (
        <PlansTab today={today} />
      )}
    </div>
  );
}

export default MattersPage;
