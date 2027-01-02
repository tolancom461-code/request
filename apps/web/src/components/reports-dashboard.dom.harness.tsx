import { I18nextProvider } from "react-i18next";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../i18n";
import { PAGE_PERMISSION_DENIED_EVENT } from "../session-events";
import { current } from "../workspace-store";
import { ReportsDashboardPage } from "./reports-dashboard";

const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const report = (code: string) => ({ data: [{ branch: { id: code, code, nameAr: code }, requestCount: 1, completedCount: 0, pendingCount: 1, returnedCount: 0, rejectedCount: 0, completionRate: 0, totalActiveBaseQuantity: "1", averageEndToEndCompletionMinutes: null }] });
const renderPage = (path = "#/reports/branches") => render(<I18nextProvider i18n={i18n}><ReportsDashboardPage online path={path} canExport /></I18nextProvider>);
beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("/reports/filters")
    ? response({ branches: [], statuses: [] }) : response(report("B1"))));
});

describe("Report loading behavior", () => {
  test("labels a normal report refresh separately from retrying a failed load", async () => {
    renderPage();
    await screen.findByText("B1 · B1");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const button = screen.getByRole("button", { name: "Refresh" });
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 500 }));
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });
  test("shows separate units and sends the selected movement to the quantity report", async () => {
    vi.mocked(fetch).mockImplementation(async input => String(input).includes("/reports/filters")
      ? response({ branches: [], statuses: [] })
      : response({ total: 2, data: ["kg", "box"].map(unit => ({ unit, movement: "issued",
        branchLabel: "A", itemName: "Tea", quantity: "0.125", documents: 1, documentNumber: "S-1" })) }));
    renderPage("#/reports/quantities");
    expect(await screen.findByText("kg")).toBeTruthy();
    expect(screen.getByText("box")).toBeTruthy();
    expect(screen.getAllByText("0.125")).toHaveLength(2);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Movement" }));
    await user.click(await screen.findByRole("option", { name: "Issued list" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("movement=issued"))).toBe(true));
    await user.click(screen.getByRole("checkbox", { name: "Show by document" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("byDocument=1"))).toBe(true));
  });
  test("keeps the report open and rechecks permissions if export is refused", async () => {
    const denied = vi.fn();
    window.addEventListener(PAGE_PERMISSION_DENIED_EVENT, denied);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      renderPage();
      await screen.findByText("B1 · B1");
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "PERMISSION_REQUIRED" }, { status: 403 }));
      fireEvent.click(screen.getByRole("button", { name: i18n.t("report.exportCsv") }));
      expect(await screen.findByText(i18n.t("report.exportDenied"))).toBeTruthy();
      expect(denied).toHaveBeenCalledOnce();
      expect(click).not.toHaveBeenCalled();
      expect(screen.getByText("B1 · B1")).toBeTruthy();
    } finally {
      window.removeEventListener(PAGE_PERMISSION_DENIED_EVENT, denied);
    }
  });

  test("downloads a CSV with the original filters and active account scope", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const old = { ...current };
    const OriginalURL = URL;
    vi.stubGlobal("URL", class extends OriginalURL {
      static createObjectURL() { return "blob:reports"; }
      static revokeObjectURL() {}
    });
    try {
      renderPage();
      await screen.findByText("B1 · B1");
      current.scope = "report-scope";
      current.connected = true;
      vi.mocked(fetch).mockResolvedValueOnce(new Response("branch,count", { headers: {
        "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="branches.csv"',
      } }));
      fireEvent.click(screen.getByRole("button", { name: i18n.t("report.exportCsv") }));
      await waitFor(() => expect(click).toHaveBeenCalledOnce());
      const [path, init] = vi.mocked(fetch).mock.calls.at(-1)!;
      expect(String(path)).toContain("/reports/export?from=");
      expect(String(path)).toContain("report=branches");
      expect(new Headers(init?.headers).get("X-ROM-Scope")).toBe("report-scope");
      expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe("branches.csv");
    } finally {
      Object.assign(current, old);
      vi.stubGlobal("URL", OriginalURL);
    }
  });

  test("distinguishes requested and purchased base quantities by supplier", async () => {
    vi.stubGlobal("fetch", vi.fn(async path => String(path).includes("/reports/filters")
      ? response({ branches: [], statuses: [] })
      : response({ suppliers: [
        { supplierId: "A", name: "Mabkhout", requestedBaseQuantity: "3", purchasedBaseQuantity: "1" },
        { supplierId: "B", name: "Imtiaz", requestedBaseQuantity: "0", purchasedBaseQuantity: "2" },
      ] })));
    renderPage("#/reports/warehouse");
    const row = await screen.findByRole("row", { name: /Mabkhout 3 1/ });
    expect(row.closest("table")?.textContent).toContain("Purchased");
    expect(screen.getByRole("row", { name: /Imtiaz 0 2/ })).toBeTruthy();
  });
  test("waits for Apply instead of reloading after every filter keystroke", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("B1 · B1");
    const initial = vi.mocked(fetch).mock.calls.length;
    await user.type(screen.getByRole("textbox", { name: i18n.t("report.search") }), "potatoes");
    expect(fetch).toHaveBeenCalledTimes(initial);
    await user.click(screen.getByRole("button", { name: i18n.t("apply") }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(initial + 1));
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.at(-1)).toContain("search=potatoes");
    expect(urls.filter(url => url.includes("/reports/filters"))).toHaveLength(1);
  });

  test("changes report tabs without reloading filter options", async () => {
    const view = renderPage();
    await screen.findByText("B1 · B1");
    view.rerender(<I18nextProvider i18n={i18n}><ReportsDashboardPage online path="#/reports/items" canExport /></I18nextProvider>);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/reports/items?"))).toBe(true));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/reports/filters"))).toHaveLength(1);
  });

  test("ignores obsolete responses when a newer filter request finishes first", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("B1 · B1");
    const normal = vi.mocked(fetch).getMockImplementation()!;
    let finishOld: ((value: Response) => void) | undefined;
    let oldSignal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (String(input).includes("search=old")) {
        oldSignal = init?.signal ?? undefined;
        return new Promise<Response>(resolve => { finishOld = resolve; });
      }
      if (String(input).includes("search=new")) return Promise.resolve(response(report("NEW")));
      return normal(input, init);
    });
    const search = screen.getByRole("textbox", { name: i18n.t("report.search") });
    await user.type(search, "old");
    await user.click(screen.getByRole("button", { name: i18n.t("apply") }));
    await waitFor(() => expect(finishOld).toBeTruthy());
    fireEvent.change(search, { target: { value: "new" } });
    await user.click(screen.getByRole("button", { name: i18n.t("apply") }));
    await screen.findByText("NEW · NEW");
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => { finishOld!(response(report("OLD"))); });
    expect(screen.queryByText("OLD · OLD")).toBeNull();
    expect(screen.getByText("NEW · NEW")).toBeTruthy();
  });
});
