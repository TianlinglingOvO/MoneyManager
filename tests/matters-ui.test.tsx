// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, Borrower, Category, Loan, Plan, Subscription } from "../shared/types";
import { api } from "../src/api";
import { todayForTimezone } from "../src/ledger-clock";
import { MattersPage } from "../src/pages/MattersPage";
import { ToastContext, type Notify } from "../src/toast-context";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(api, "subscriptionSummary").mockResolvedValue({
    activeCount: 0,
    attentionCount: 0,
    dueCount: 0,
    upcomingCount: 0,
    upcoming: [],
    currencies: []
  });
  vi.spyOn(api, "planSummary").mockResolvedValue({
    openCount: 0,
    attentionCount: 0,
    dueCount: 0,
    overdueCount: 0,
    openAmountMinor: 0,
    upcoming: []
  });
  vi.spyOn(api, "plans").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
});

function renderPage(path = "/matters?tab=loans", notify: Notify = () => undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastContext.Provider value={notify}>
        <MemoryRouter initialEntries={[path]}>
          <MattersPage />
        </MemoryRouter>
      </ToastContext.Provider>
    </QueryClientProvider>
  );
}

const borrower: Borrower = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "小林",
  note: null,
  isArchived: false,
  totalLentMinor: 36_500,
  totalRepaidMinor: 0,
  outstandingMinor: 36_500,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  deletedAt: null
};

const loan: Loan = {
  id: "22222222-2222-4222-8222-222222222222",
  borrowerId: borrower.id,
  borrowerName: borrower.name,
  principalMinor: 36_500,
  amountMinor: 36_500,
  repaidMinor: 0,
  outstandingMinor: 36_500,
  localDate: "2026-08-18",
  lentDate: "2026-08-18",
  purpose: "生活费和买花",
  note: null,
  accountId: null,
  status: "active",
  ledgerLink: { mode: "none", transactionId: null, amountMinor: null, accountAmountMinor: null, currency: "CNY" },
  repayments: [],
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
  deletedAt: null
};

const subscription: Subscription = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "OpenAI",
  plan: "Pro",
  startDate: "2026-08-01",
  recurringAmountMinor: 1_000,
  currency: "USD",
  cycle: "month",
  customDays: null,
  nextBillingDate: "2026-08-22",
  nextRenewalDate: "2026-08-22",
  reminderDays: 3,
  status: "active",
  url: "https://example.com",
  website: "https://example.com",
  note: "首月优惠",
  lastPaymentDate: "2026-08-01",
  renewalState: "upcoming",
  payments: [],
  lastPayment: null,
  priceMinor: 1_000,
  initialPriceMinor: null,
  cycleDays: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  deletedAt: null
};

const cnyAccount: Account = {
  id: "44444444-4444-4444-8444-444444444444",
  name: "微信",
  icon: "微",
  currency: "CNY",
  aliases: [],
  openingBalanceMinor: 20_000,
  balanceMinor: 20_000,
  openedOn: "2026-08-01",
  isArchived: false,
  isUnused: false,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z"
};

const usdAccount: Account = {
  ...cnyAccount,
  id: "55555555-5555-4555-8555-555555555555",
  name: "美元卡",
  icon: "卡",
  currency: "USD",
  balanceMinor: 5_000
};
const usdtAccount: Account = {
  ...cnyAccount,
  id: "66666666-6666-4666-8666-666666666666",
  name: "Bybit",
  icon: "B",
  currency: "USDT",
  balanceMinor: 8_000
};

const expenseCategory: Category = {
  id: "77777777-7777-4777-8777-777777777777",
  kind: "expense",
  name: "订阅服务",
  icon: "订",
  color: "#D66A4C",
  sortOrder: 0,
  isArchived: false,
  transactionCount: 0,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z"
};

function enabledFunds() {
  return {
    enabled: true,
    startedOn: "2026-08-01",
    totalMinor: cnyAccount.balanceMinor,
    currencyTotals: {
      CNY: cnyAccount.balanceMinor,
      USD: usdAccount.balanceMinor,
      USDT: usdtAccount.balanceMinor,
      TWD: 0,
      HKD: 0,
      PHP: 0,
      JPY: 0,
      SGD: 0,
      GBP: 0
    },
    accountCount: 3,
    defaultExpenseAccountId: cnyAccount.id,
    defaultIncomeAccountId: cnyAccount.id,
    defaultFeeCategoryId: null,
    accounts: [cnyAccount, usdAccount, usdtAccount]
  };
}

describe("财务事项页面", () => {
  it("按借款人展示余额，展开后显示用途并提供还款入口", async () => {
    vi.spyOn(api, "borrowers").mockResolvedValue({ items: [borrower], total: 1, page: 1, pageSize: 30 });
    vi.spyOn(api, "loans").mockResolvedValue({ items: [loan], total: 1, page: 1, pageSize: 30 });
    vi.spyOn(api, "loanSummary").mockResolvedValue({
      totalLentMinor: 36_500,
      totalRepaidMinor: 0,
      outstandingMinor: 36_500,
      borrowerCount: 1,
      openLoanCount: 1
    });

    renderPage();
    expect(await screen.findByText("小林")).toBeInTheDocument();
    expect(screen.getAllByText("¥365.00").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /小林/ }));
    expect(await screen.findByText("生活费和买花")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "还款" })).toBeInTheDocument();
  });

  it("订阅页展示近期续费和记录续费入口", async () => {
    vi.spyOn(api, "subscriptions").mockResolvedValue({ items: [subscription], total: 1, page: 1, pageSize: 30 });
    vi.mocked(api.subscriptionSummary).mockResolvedValue({
      activeCount: 1,
      attentionCount: 1,
      dueCount: 1,
      upcomingCount: 1,
      upcoming: [subscription],
      currencies: [{ currency: "USD", amountMinor: 1_000 }]
    });
    renderPage("/matters?tab=subscriptions");
    expect(await screen.findByText("OpenAI")).toBeInTheDocument();
    expect(screen.getAllByText("$10.00").length).toBeGreaterThan(0);
    expect(screen.getByText("折合每月").nextElementSibling).toHaveTextContent("$10.00");
    expect(screen.getByRole("button", { name: /记录续费/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "订阅，1项需要留意" })).toHaveTextContent("1");
  });

  it("续费可选择外币账户并传递实际扣款金额", async () => {
    vi.spyOn(api, "subscriptions").mockResolvedValue({ items: [subscription], total: 1, page: 1, pageSize: 30 });
    vi.mocked(api.subscriptionSummary).mockResolvedValue({
      activeCount: 1,
      attentionCount: 1,
      dueCount: 1,
      upcomingCount: 1,
      upcoming: [subscription],
      currencies: [{ currency: "USD", amountMinor: 1_000 }]
    });
    vi.spyOn(api, "fundsSummary").mockResolvedValue(enabledFunds());
    vi.spyOn(api, "categories").mockResolvedValue([expenseCategory]);
    vi.spyOn(api, "transactions").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    const createPayment = vi.spyOn(api, "createSubscriptionPayment").mockResolvedValue({} as never);

    renderPage("/matters?tab=subscriptions");
    fireEvent.click(await screen.findByRole("button", { name: /记录续费/ }));
    const picker = await screen.findByRole("combobox", { name: "订阅扣款账户" });

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /美元卡/ }));
    expect(screen.getByLabelText(/实际扣款 USD/)).toHaveValue("10.00");
    expect(screen.getByLabelText(/实际扣款 USD/)).toHaveAttribute("readonly");

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /Bybit/ }));
    fireEvent.change(screen.getByLabelText(/实际扣款 USDT/), { target: { value: "9.80" } });
    fireEvent.change(screen.getByLabelText(/实际扣款人民币/), { target: { value: "72.00" } });
    fireEvent.change(screen.getByLabelText("订阅支出分类"), { target: { value: expenseCategory.id } });
    fireEvent.click(screen.getByRole("button", { name: "确认已付款" }));

    await waitFor(() =>
      expect(createPayment).toHaveBeenCalledWith(
        subscription.id,
        expect.objectContaining({
          amountMinor: 1_000,
          currency: "USD",
          ledgerLink: expect.objectContaining({
            accountId: usdtAccount.id,
            accountAmountMinor: 980,
            ledgerAmountMinor: 7_200
          })
        })
      )
    );
  });

  it("计划页展示提醒并在有金额时进入完成记账", async () => {
    const plan: Plan = {
      id: "55555555-5555-4555-8555-555555555555",
      title: "预购尾款",
      amountMinor: 12_800,
      dueDate: "2026-08-20",
      reminderDays: 3,
      status: "open",
      note: null,
      completedAt: null,
      attentionState: "overdue",
      ledgerLink: { mode: "none", transactionId: null, amountMinor: null, accountAmountMinor: null, currency: "CNY" },
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      deletedAt: null
    };
    vi.spyOn(api, "plans").mockResolvedValue({ items: [plan], total: 1, page: 1, pageSize: 100 });
    vi.mocked(api.planSummary).mockResolvedValue({
      openCount: 1,
      attentionCount: 1,
      dueCount: 0,
      overdueCount: 1,
      openAmountMinor: 12_800,
      upcoming: [plan]
    });
    vi.spyOn(api, "fundsSummary").mockResolvedValue({
      enabled: false,
      startedOn: null,
      totalMinor: 0,
      currencyTotals: {
        CNY: 0,
        USD: 0,
        USDT: 0,
        TWD: 0,
        HKD: 0,
        PHP: 0,
        JPY: 0,
        SGD: 0,
        GBP: 0
      },
      accountCount: 0,
      defaultExpenseAccountId: null,
      defaultIncomeAccountId: null,
      defaultFeeCategoryId: null,
      accounts: []
    });
    vi.spyOn(api, "categories").mockResolvedValue([expenseCategory]);
    renderPage("/matters?tab=plans");
    expect(await screen.findByText("预购尾款")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "计划，1项需要留意" })).toHaveTextContent("1");
    fireEvent.click(screen.getByRole("button", { name: /完成并记账/ }));
    expect(await screen.findByRole("button", { name: "确认已付款并记账" })).toBeInTheDocument();
  });

  it("计划未完成页隔离已结束项，删除改用应用内确认", async () => {
    const openPlan: Plan = {
      id: "55555555-5555-4555-8555-555555555555",
      title: "预购尾款",
      amountMinor: 12_800,
      dueDate: "2026-08-20",
      reminderDays: 3,
      status: "open",
      note: null,
      completedAt: null,
      attentionState: "overdue",
      ledgerLink: { mode: "none", transactionId: null, amountMinor: null, accountAmountMinor: null, currency: "CNY" },
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      deletedAt: null
    };
    const undatedPlan: Plan = {
      ...openPlan,
      id: "66666666-6666-4666-8666-666666666666",
      title: "想买显示器",
      amountMinor: null,
      dueDate: null,
      attentionState: "none"
    };
    const donePlan: Plan = {
      ...openPlan,
      id: "77777777-7777-4777-8777-777777777777",
      title: "已付尾款",
      status: "completed",
      completedAt: "2026-08-21",
      attentionState: "none"
    };
    vi.spyOn(api, "plans").mockResolvedValue({
      items: [openPlan, undatedPlan, donePlan],
      total: 3,
      page: 1,
      pageSize: 100
    });
    vi.mocked(api.planSummary).mockResolvedValue({
      openCount: 2,
      attentionCount: 1,
      dueCount: 0,
      overdueCount: 1,
      openAmountMinor: 12_800,
      upcoming: [openPlan]
    });
    const remove = vi.spyOn(api, "deletePlan").mockResolvedValue(openPlan);
    const confirm = vi.spyOn(window, "confirm");
    renderPage("/matters?tab=plans");
    expect(await screen.findByText("预购尾款")).toBeInTheDocument();
    expect(screen.getByText("想买显示器")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "有日期" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "无日期" })).not.toBeInTheDocument();
    expect(screen.queryByText("已付尾款")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "未完成" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "已结束" }));
    expect(await screen.findByText("已付尾款")).toBeInTheDocument();
    expect(screen.queryByText("预购尾款")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "未完成" }));
    fireEvent.click(screen.getAllByRole("button", { name: "删除计划" })[0]!);
    expect(confirm).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "移入回收站" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移入回收站" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(openPlan.id, openPlan.updatedAt));
  });

  it("无金额完成计划使用应用内确认而不是浏览器弹窗", async () => {
    const plan: Plan = {
      id: "88888888-8888-4888-8888-888888888888",
      title: "周末整理账单",
      amountMinor: null,
      dueDate: null,
      reminderDays: 3,
      status: "open",
      note: null,
      completedAt: null,
      attentionState: "none",
      ledgerLink: { mode: "none", transactionId: null, amountMinor: null, accountAmountMinor: null, currency: "CNY" },
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      deletedAt: null
    };
    vi.spyOn(api, "plans").mockResolvedValue({ items: [plan], total: 1, page: 1, pageSize: 100 });
    const complete = vi.spyOn(api, "completePlan").mockResolvedValue(plan);
    const confirm = vi.spyOn(window, "confirm");
    renderPage("/matters?tab=plans");
    fireEvent.click(await screen.findByRole("button", { name: "完成" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "完成计划" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认完成" }));
    await waitFor(() => expect(complete).toHaveBeenCalledWith(plan.id, { expectedUpdatedAt: plan.updatedAt }));
  });

  it("事项回收站使用独立查询，不把已删除内容混入正常列表", async () => {
    const subscriptions = vi
      .spyOn(api, "subscriptions")
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 30 });
    renderPage("/matters?tab=subscriptions");
    fireEvent.click(await screen.findByRole("button", { name: "回收站" }));
    await waitFor(() => expect(subscriptions).toHaveBeenLastCalledWith(expect.objectContaining({ status: "trash" })));
    expect(screen.getByText("订阅回收站")).toBeInTheDocument();
  });

  it("记录借款使用可搜索的单一借款人选择器并支持键盘关闭列表", async () => {
    vi.spyOn(api, "borrowers").mockResolvedValue({ items: [borrower], total: 1, page: 1, pageSize: 30 });
    vi.spyOn(api, "loans").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 30 });
    vi.spyOn(api, "categories").mockResolvedValue([]);
    vi.spyOn(api, "transactions").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "记录借款" }));
    const combobox = screen.getByRole("combobox", { name: "搜索或新建借款人" });
    fireEvent.focus(combobox);
    expect(combobox).toHaveAttribute("aria-expanded", "true");
    const options = screen.getByRole("listbox");
    expect(options.parentElement).toHaveClass("borrower-picker");
    expect(options.previousElementSibling).toHaveClass("borrower-picker__control");
    expect(screen.queryByText("或")).not.toBeInTheDocument();
    fireEvent.change(combobox, { target: { value: "小林" } });
    fireEvent.click(screen.getByRole("option", { name: /小林/ }));
    expect(screen.getByText("已选择借款人")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更换" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "搜索或新建借款人" }), { key: "Escape" });
    expect(screen.getByRole("combobox", { name: "搜索或新建借款人" })).toHaveAttribute("aria-expanded", "false");
  });

  it("取消订阅立即生效并可撤销，已取消的订阅收在单独分组里可以重新启用", async () => {
    const cancelled: Subscription = {
      ...subscription,
      id: "88888888-8888-4888-8888-888888888888",
      name: "旧网盘",
      status: "cancelled",
      renewalState: "cancelled"
    };
    vi.spyOn(api, "subscriptions").mockResolvedValue({
      items: [subscription, cancelled],
      total: 2,
      page: 1,
      pageSize: 100
    });
    const update = vi.spyOn(api, "updateSubscription").mockImplementation(async (id, input) => ({
      ...subscription,
      id,
      status: (input as { status: Subscription["status"] }).status,
      updatedAt: "2026-08-02T00:00:00.000Z"
    }));
    const notify = vi.fn<Notify>();
    renderPage("/matters?tab=subscriptions", notify);

    expect(await screen.findByText("OpenAI")).toBeInTheDocument();
    expect(screen.queryByText("旧网盘")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已取消/ }));
    const cancelledCard = (await screen.findByText("旧网盘")).closest("article")!;
    fireEvent.click(within(cancelledCard).getByRole("button", { name: /重新启用/ }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(cancelled.id, expect.objectContaining({ status: "active" }))
    );

    const activeCard = screen.getByText("OpenAI").closest("article")!;
    fireEvent.click(within(activeCard).getByRole("button", { name: "取消订阅" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(subscription.id, expect.objectContaining({ status: "cancelled" }))
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "已取消“OpenAI”",
        expect.objectContaining({ action: expect.objectContaining({ label: "撤销" }) })
      )
    );
    const undo = notify.mock.calls.find(([text]) => text === "已取消“OpenAI”")?.[1]?.action;
    undo?.run();
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith(
        subscription.id,
        expect.objectContaining({ status: "active", expectedUpdatedAt: "2026-08-02T00:00:00.000Z" })
      )
    );
  });

  it("续费日还没到时显示即将续费，不显示待确认", async () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
    const today = todayForTimezone(tz);
    const soonDate = new Date(`${today}T12:00:00Z`);
    soonDate.setUTCDate(soonDate.getUTCDate() + 2);
    const soon = soonDate.toISOString().slice(0, 10);
    const upcoming: Subscription = {
      ...subscription,
      nextBillingDate: soon,
      nextRenewalDate: soon,
      renewalState: "due"
    };
    vi.spyOn(api, "subscriptions").mockResolvedValue({ items: [upcoming], total: 1, page: 1, pageSize: 100 });
    renderPage("/matters?tab=subscriptions");
    const card = (await screen.findByText("OpenAI")).closest("article")!;
    expect(within(card).queryByText("待确认")).not.toBeInTheDocument();
    expect(within(card).getAllByText("2 天后续费").length).toBeGreaterThan(0);
  });

  it("借款表单填了一半时关闭会先确认", async () => {
    vi.spyOn(api, "borrowers").mockResolvedValue({ items: [borrower], total: 1, page: 1, pageSize: 100 });
    vi.spyOn(api, "loans").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    vi.spyOn(api, "categories").mockResolvedValue([]);
    vi.spyOn(api, "transactions").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    vi.spyOn(api, "fundsSummary").mockResolvedValue({ ...enabledFunds(), enabled: false, startedOn: null });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /记录借款/ }));
    const dialog = await screen.findByRole("dialog", { name: "记录一笔借款" });
    fireEvent.change(within(dialog).getByPlaceholderText("300.00"), { target: { value: "88" } });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByRole("alertdialog", { name: "放弃这次修改？" })).toHaveTextContent("这笔借款还没有保存");
  });

  it("新增外币订阅清晰区分币种格式，未启用资金时同时创建账目仍要求填写实际扣款人民币", async () => {
    const jpySub: Subscription = {
      ...subscription,
      id: "99999999-9999-4999-8999-999999999999",
      name: "Nintendo",
      plan: "Switch Online",
      recurringAmountMinor: 150_000,
      priceMinor: 150_000,
      currency: "JPY",
      renewalState: "due"
    };
    const twdSub: Subscription = {
      ...subscription,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "YouTube",
      plan: "Premium",
      recurringAmountMinor: 30_000,
      priceMinor: 30_000,
      currency: "TWD",
      renewalState: "active"
    };
    vi.spyOn(api, "subscriptions").mockResolvedValue({ items: [jpySub, twdSub], total: 2, page: 1, pageSize: 30 });
    vi.mocked(api.subscriptionSummary).mockResolvedValue({
      activeCount: 2,
      attentionCount: 1,
      dueCount: 1,
      upcomingCount: 0,
      upcoming: [jpySub],
      currencies: [
        { currency: "JPY", amountMinor: 150_000 },
        { currency: "TWD", amountMinor: 30_000 }
      ]
    });
    vi.spyOn(api, "fundsSummary").mockResolvedValue({ ...enabledFunds(), enabled: false, startedOn: null });
    vi.spyOn(api, "categories").mockResolvedValue([expenseCategory]);
    vi.spyOn(api, "transactions").mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });

    renderPage("/matters?tab=subscriptions");
    expect(await screen.findByText("Nintendo")).toBeInTheDocument();
    expect(screen.getAllByText("JP¥1,500.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("NT$300.00").length).toBeGreaterThan(0);

    const jpyCard = screen.getByText("Nintendo").closest("article")!;
    fireEvent.click(within(jpyCard).getByRole("button", { name: /记录续费/ }));
    await screen.findByRole("dialog", { name: "记录一次续费" });
    fireEvent.click(screen.getByRole("button", { name: "同时创建" }));
    expect(screen.getByLabelText(/实际扣款人民币\s*必填/)).toBeInTheDocument();
    expect(screen.queryByLabelText("账目金额")).not.toBeInTheDocument();
  });

  it("直接访问 /matters 时根据待办事项优先级降级到订阅或计划", async () => {
    vi.mocked(api.subscriptionSummary).mockResolvedValue({
      activeCount: 1,
      attentionCount: 2,
      dueCount: 1,
      upcomingCount: 1,
      upcoming: [],
      currencies: []
    });
    vi.mocked(api.planSummary).mockResolvedValue({
      openCount: 0,
      attentionCount: 1,
      dueCount: 0,
      overdueCount: 0,
      openAmountMinor: 0,
      upcoming: []
    });
    const subRender = renderPage("/matters");
    expect(await subRender.findByRole("tab", { name: /订阅，2项需要留意/ })).toHaveAttribute("aria-selected", "true");
    subRender.unmount();

    vi.mocked(api.subscriptionSummary).mockResolvedValue({
      activeCount: 1,
      attentionCount: 0,
      dueCount: 0,
      upcomingCount: 0,
      upcoming: [],
      currencies: []
    });
    const planRender = renderPage("/matters");
    await waitFor(() => expect(planRender.getByRole("tab", { name: /计划/ })).toHaveAttribute("aria-selected", "true"));
    planRender.unmount();

    vi.mocked(api.planSummary).mockResolvedValue({
      openCount: 0,
      attentionCount: 0,
      dueCount: 0,
      overdueCount: 0,
      openAmountMinor: 0,
      upcoming: []
    });
    const loanRender = renderPage("/matters");
    expect(await loanRender.findByRole("tab", { name: "借款" })).toHaveAttribute("aria-selected", "true");
    loanRender.unmount();

    vi.mocked(api.subscriptionSummary).mockResolvedValue({
      activeCount: 1,
      attentionCount: 3,
      dueCount: 1,
      upcomingCount: 2,
      upcoming: [],
      currencies: []
    });
    const explicitRender = renderPage("/matters?tab=loans");
    expect(await explicitRender.findByRole("tab", { name: "借款" })).toHaveAttribute("aria-selected", "true");
    explicitRender.unmount();
  });
});
