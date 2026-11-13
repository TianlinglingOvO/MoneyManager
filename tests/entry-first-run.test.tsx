// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { QuickEntry } from "../src/components/QuickEntry";
import { ToastContext } from "../src/toast-context";

/** Lets a queued history.back() (asynchronous in browsers and jsdom) run before asserting. */
const settleHistory = () => new Promise((resolve) => window.setTimeout(resolve, 60));

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Routes>
        <Route path="/" element={<h1>洞察</h1>} />
        <Route path="/categories" element={<h1>分类</h1>} />
      </Routes>
      <QuickEntry open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <ToastContext.Provider value={() => undefined}>
          <Harness />
        </ToastContext.Provider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

function stubViewport(mobile: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  );
}

describe("记一笔 on a brand-new ledger", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    vi.spyOn(api, "categories").mockResolvedValue([]);
    vi.spyOn(api, "fundsSummary").mockRejectedValue(new Error("not needed"));
    vi.spyOn(api, "settings").mockRejectedValue(new Error("not needed"));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("phone: 去添加分类 closes the sheet and lands on the categories page", async () => {
    stubViewport(true);
    renderApp();
    const back = vi.spyOn(window.history, "back");

    fireEvent.click(await screen.findByRole("link", { name: "去添加分类" }));
    await settleHistory();

    // Closing must not step back in history here: in a real browser that step runs after the
    // navigation and undoes it, so the user stays on the page they started from.
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/categories");
    expect(screen.getByRole("heading", { name: "分类" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // The sheet's own history entry was replaced, so one step back returns to where the user started.
    back.mockRestore();
    window.history.back();
    await settleHistory();
    expect(window.location.pathname).toBe("/");
  });

  it("phone: with an amount typed, leaving asks first and 继续编辑 stays on the page", async () => {
    stubViewport(true);
    renderApp();

    const link = await screen.findByRole("link", { name: "去添加分类" });
    fireEvent.change(screen.getByLabelText(/金额/), { target: { value: "12" } });
    fireEvent.click(link);
    expect(screen.getByRole("alertdialog", { name: "放弃这次修改？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await settleHistory();
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "去添加分类" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃并关闭" }));
    await settleHistory();
    expect(window.location.pathname).toBe("/categories");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("desktop: 去添加分类 navigates and keeps the previous page in history", async () => {
    stubViewport(false);
    renderApp();

    fireEvent.click(await screen.findByRole("link", { name: "去添加分类" }));
    await settleHistory();

    expect(window.location.pathname).toBe("/categories");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    window.history.back();
    await settleHistory();
    expect(window.location.pathname).toBe("/");
  });
});
