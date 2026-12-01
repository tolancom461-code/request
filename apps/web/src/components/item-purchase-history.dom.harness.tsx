import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../i18n";
import { ItemPurchaseHistory } from "./item-setup-purchase-history";

const supplier = { id: "supplier-a", code: "HIST-SUP-internal", name: "Al Othaim", lastCost: null, averageCost: null, lastPurchasedAt: null };
const otherSupplier = { ...supplier, id: "supplier-b", code: "S2", name: "Another supplier" };
const purchase = {
  id: "same-id", supplierId: supplier.id, supplierCode: supplier.code, supplierName: supplier.name,
  quantity: "0.500001", unitCode: "PC", unitCost: "0", purchasedOn: "2026-11-20", invoiceReference: "INV-ORIGINAL",
  source: "historical", documentId: "doc-one", documentNumber: "P04015", sourceUrl: "https://tolan.dgtera.com/web#id=4017",
  sourceRow: 1081, taxLabel: "Tax excluded 15%",
};
const nativePurchase = { ...purchase, supplierCode: "S2", supplierName: "Another supplier", supplierId: otherSupplier.id,
  quantity: "2", unitCode: "BOX", unitCost: "11", documentId: null, documentNumber: null,
  invoiceReference: "OPENING-OLD", source: "opening", sourceRow: null, taxLabel: null };
const priceGroups = [
  { supplierId: supplier.id, supplierCode: supplier.code, supplierName: supplier.name, unitCode: "PC", taxLabel: "Tax excluded 15%",
    lastCost: "0", averageCost: "1.000000000001", lastPurchasedAt: "2026-11-20", purchaseCount: 2, pricedCount: 2 },
  { supplierId: supplier.id, supplierCode: supplier.code, supplierName: supplier.name, unitCode: "BOX", taxLabel: "Tax excluded 15%",
    lastCost: "20", averageCost: "18", lastPurchasedAt: "2026-11-19", purchaseCount: 3, pricedCount: 3 },
  { supplierId: supplier.id, supplierCode: supplier.code, supplierName: supplier.name, unitCode: "PC", taxLabel: "Tax included 15%",
    lastCost: "2", averageCost: "1.5", lastPurchasedAt: "2026-11-18", purchaseCount: 2, pricedCount: 1 },
];
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const body = (overrides: Record<string, unknown> = {}) => ({
  unitCode: "", comparisonScope: "all-time-operational", suppliers: [supplier, otherSupplier], openingSuppliers: [], units: [],
  historicalPrices: priceGroups, purchases: [purchase, nativePurchase], page: 1, pageSize: 20, total: 21, ...overrides,
});
let calls: Array<{ path: string; init?: RequestInit }>;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); calls.push({ path, init });
    if (path.includes("/admin/history/documents/doc-one")) return json({
      id: "doc-one", number: "P04015", kind: "purchase", documentDate: "2026-11-20", sourceStatus: "أمر شراء",
      sourceUrl: "https://tolan.dgtera.com/web#id=4017", supplier: { name: "Al Othaim" }, branch: null, warehouse: null,
      lines: [{ id: "line-one", sourceRow: 1081, sourceCode: "0750515021280", sourceName: "Milk", quantity: "0.500001",
        sourceUnit: "PC", unitCost: "0", totalCost: "0", taxLabel: "Tax excluded 15%", issues: [], sourceData: {} }],
    });
    const query = new URL(path, "https://rom.test").searchParams;
    const page = Number(query.get("page") || 1);
    const filtered = Boolean(query.get("from"));
    return json(body({ page, purchases: filtered ? [] : [
      { ...purchase, documentNumber: page === 2 ? "P04016" : "P04015" }, nativePurchase,
    ], historicalPrices: filtered ? [] : priceGroups, total: filtered ? 0 : 21 }));
  }));
});

function view(itemId = "internal-card-id", online = true) {
  return <I18nextProvider i18n={i18n}><ItemPurchaseHistory itemId={itemId} itemLabel="Milk" online={online} version={0} /></I18nextProvider>;
}

describe("purchase history on the operational item card", () => {
  test("shows original invoices without requiring a base unit and keeps source prices separate by unit and tax", async () => {
    const user = userEvent.setup();
    render(view());
    const history = await screen.findByRole("table", { name: "Item purchase history" });
    expect(within(history).getAllByText("2026-11-20")).toHaveLength(2);
    expect(within(history).getByText("0.500001")).toBeTruthy();
    expect(within(history).getByText("0")).toBeTruthy();
    expect(within(history).getByText("Imported purchase invoice")).toBeTruthy();
    expect(within(history).getByText("Reference: INV-ORIGINAL")).toBeTruthy();
    expect(within(history).getByText("Source row 1081")).toBeTruthy();
    expect(within(history).getByText("OPENING-OLD")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Purchase cost comparison" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enter opening purchases" })).toBeNull();
    expect(screen.queryByText(supplier.code)).toBeNull();
    const summary = screen.getByText("Imported invoice price summary");
    expect(summary.closest("details")!.hasAttribute("open")).toBe(false);
    await user.click(summary);
    expect(summary.closest("details")!.hasAttribute("open")).toBe(true);
    const prices = screen.getByRole("table", { name: "Imported invoice price summary" });
    expect(within(prices).getAllByRole("row")).toHaveLength(4);
    expect(within(prices).getByText("1.000000000001")).toBeTruthy();
    expect(within(prices).getAllByText("PC")).toHaveLength(2);
    expect(within(prices).getByText("BOX")).toBeTruthy();
    expect(within(prices).getByText("1 with a recorded price")).toBeTruthy();
    expect(calls.every(call => !call.init?.method || call.init.method === "GET")).toBe(true);
  });

  test("applies date filters explicitly, resets paging and retains the chosen supplier when the period is empty", async () => {
    const user = userEvent.setup();
    render(view());
    await screen.findByRole("button", { name: "P04015" });
    await user.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("button", { name: "P04016" });
    await user.click(screen.getByRole("combobox", { name: "Filter history by supplier" }));
    await user.click(await screen.findByRole("option", { name: "Al Othaim" }));
    await waitFor(() => expect(calls.at(-1)?.path).toContain("page=1&supplierId=supplier-a"));
    await screen.findByRole("button", { name: "P04015" });
    const before = calls.length;
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-11-30" } });
    expect(calls).toHaveLength(before);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("No purchases recorded.");
    expect(calls.at(-1)?.path).toBe("/api/v1/admin/item-setup/items/internal-card-id/purchase-history?page=1&supplierId=supplier-a&from=2026-11-01&to=2026-11-30");
    expect(screen.getByRole("combobox", { name: "Filter history by supplier" }).textContent).toBe("Al Othaim");
    expect(calls.filter(call => call.path.includes("from=")).every(call => call.path.includes("supplierId=supplier-a"))).toBe(true);
  });

  test("prevents an invalid date range from starting a request", async () => {
    render(view());
    await screen.findByRole("button", { name: "P04015" });
    const before = calls.length;
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-11-01" } });
    expect(screen.getByRole("alert").textContent).toContain("Choose valid dates");
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(true);
    expect(calls).toHaveLength(before);
  });

  test("opens the imported document inside the card and returns to its history", async () => {
    const user = userEvent.setup();
    render(view());
    await user.click(await screen.findByRole("button", { name: "P04015" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("heading", { name: /Document details.*P04015/ });
    expect(within(dialog).getByText("0750515021280")).toBeTruthy();
    expect(within(dialog).getByText("0.500001")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("table", { name: "Item purchase history" })).toBeTruthy();
    expect(calls.some(call => call.path === "/api/v1/admin/history/documents/doc-one")).toBe(true);
  });

  test("uses only trusted source links when a historical document has no internal detail ID", async () => {
    vi.mocked(fetch).mockImplementation(async () => json(body({ historicalPrices: [], total: 2, purchases: [
      { ...purchase, id: "safe", documentId: null, documentNumber: "SAFE-DOC" },
      { ...purchase, id: "unsafe", documentId: null, documentNumber: "BAD-DOC", sourceUrl: "javascript:alert(1)" },
    ] })));
    render(view());
    const link = await screen.findByRole("link", { name: "SAFE-DOC" });
    expect(link.getAttribute("href")).toBe("https://tolan.dgtera.com/web#id=4017");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.queryByRole("link", { name: "BAD-DOC" })).toBeNull();
    expect(screen.getByText("BAD-DOC")).toBeTruthy();
  });

  test("ignores an old item request that resolves after switching cards", async () => {
    let finishOld!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((input) => String(input).includes("/old-item/")
      ? new Promise(resolve => { finishOld = resolve; })
      : json(body({ purchases: [{ ...purchase, documentNumber: "LATEST-DOC" }] })));
    const rendered = render(view("old-item"));
    await waitFor(() => expect(finishOld).toBeTypeOf("function"));
    rendered.rerender(view("new-item"));
    await screen.findByRole("button", { name: "LATEST-DOC" });
    await act(async () => finishOld(await json(body({ purchases: [{ ...purchase, documentNumber: "STALE-DOC" }] }))));
    expect(screen.queryByRole("button", { name: "STALE-DOC" })).toBeNull();
    expect(screen.getByRole("button", { name: "LATEST-DOC" })).toBeTruthy();
  });

  test("keeps the cached history readable offline while disabling filters and making no new request", async () => {
    const rendered = render(view());
    await screen.findByRole("button", { name: "P04015" });
    const before = calls.length;
    rendered.rerender(view("internal-card-id", false));
    expect(screen.getByRole("button", { name: "P04015" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByLabelText("From date").hasAttribute("disabled")).toBe(true);
    expect(calls).toHaveLength(before);
  });
});
