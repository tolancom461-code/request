import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../i18n";
import { HistoricalRecordsPage, historicalSourceLink } from "./historical";

const root = "/api/v1/admin/history";
const batch = { id: "batch-one", kind: "purchase", fileName: "purchases.xlsx", rowCount: 2, createdAt: "2026-11-30" };
const zeroCounts = { pending: 2, imported: 0, duplicate: 0, conflict: 0, invalid: 0 };
const itemId = "a".repeat(64);
const supplierId = "b".repeat(64);
const branchId = "c".repeat(64);
let counts = { ...zeroCounts };
let commit: () => Promise<Response>;
let calls: Array<{ path: string; init?: RequestInit }>;
let intercept: ((url: URL, init?: RequestInit) => Promise<Response> | undefined) | undefined;
const json = (value: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }));
const record = (kind = "item", page = 1) => ({
  id: kind === "item" ? itemId : kind === "supplier" ? supplierId : branchId, kind,
  name: kind === "item" ? page === 1 ? "Milk" : "Rice" : kind === "supplier" ? "Supplier" : "Main restaurant",
  sourceCode: kind === "item" ? "0001234567890123" : null,
  lineCount: 3, documentCount: 2, firstDate: "2026-01-01", lastDate: "2026-11-30",
});
const document = (kind = "purchase", number = kind === "purchase" ? "P0042" : "T0042") => ({
  id: `doc-${number}`, kind, number, documentDate: "2026-11-01", sourceStatus: kind === "purchase" ? "أمر شراء" : "تم",
  supplier: kind === "purchase" ? { id: "supplier", kind: "supplier", name: "Supplier", sourceCode: null } : null,
  branch: kind === "transfer" ? { id: "branch", kind: "branch", name: "Main restaurant", sourceCode: null } : null,
  warehouse: null, sourceUrl: `https://tolan.dgtera.com/web#id=${number}`, _count: { lines: 1 },
});
const line = (kind = "purchase", number?: string) => ({
  id: `line-${kind}`, position: 1, sourceRow: 12, sourceCode: "0001234567890123", sourceName: "Milk", sourceUnit: "PC",
  quantity: "25", unitCost: "0", totalCost: "0", taxLabel: "غير شاملة", reference: null,
  issues: ["Original source note"], sourceData: { original: "Source data marker" }, document: document(kind, number),
});
const pageOf = (data: unknown[], total = data.length, page = 1) => ({ data, total, page, pageSize: 20 });

function fixture(url: URL, init?: RequestInit): Promise<Response> {
  const path = url.pathname;
  const page = Number(url.searchParams.get("page") || 1);
  const kind = url.searchParams.get("kind") || "item";
  if (path === "/api/v1/auth/csrf") return json({ csrfToken: "csrf-token" });
  if (path === `${root}/summary`) return json({ documents: 2, lines: 3, batches: 1, entities: { item: 1, supplier: 1, branch: 1, warehouse: 0, unit: 1 } });
  if (path.endsWith("/commit")) return commit();
  if (path === `${root}/imports` && init?.method === "POST") return json({ id: batch.id, rowCount: 2, reused: false });
  if (path === `${root}/imports/${batch.id}`) return json({ batch, counts, ...pageOf([{ id: "row-one", sourceRow: 5, status: counts.pending ? "pending" : "imported", number: "P0042", date: "2026-11-01", itemCode: "001", itemName: "Milk", partyName: "Supplier", unit: "PC", quantity: "2", unitCost: "11", totalCost: "22", issues: [] }]) });
  if (path === `${root}/imports`) return json(pageOf([batch]));
  if (path === `${root}/catalog`) return json(pageOf([record(kind, page)], 21, page));
  if (path === `${root}/catalog/lines`) return json({ ...pageOf([line(kind === "transfer" ? "transfer" : "purchase")]), record: record(url.searchParams.get("recordKind") || "item") });
  if (path === `${root}/catalog/relationships`) return json({
    ...pageOf([{ id: (kind === "supplier" ? "d" : "e").repeat(64), kind, itemCode: "0001234567890123", itemName: "Milk", partyName: kind === "supplier" ? "Supplier" : "Main restaurant", partyNames: ["Supplier"], lineCount: 2, documentCount: 2, firstDate: "2026-01-01", lastDate: "2026-11-30", units: [{ name: "PC", quantity: "2", lineCount: 1 }, { name: "KG", quantity: "1.5", lineCount: 1 }] }], 21, page),
    summary: { links: 21, items: 1, parties: 1, lines: 2, documents: 2 }, record: record(url.searchParams.get("recordKind") || "item"),
  });
  if (path === `${root}/relationships/lines`) return json(pageOf([line("purchase", page === 1 ? "P0042" : "P0043")], 21, page));
  if (path === `${root}/documents`) return json(pageOf([document(kind === "transfer" ? "transfer" : "purchase")]));
  if (path.startsWith(`${root}/documents/`)) {
    const number = path.slice(path.lastIndexOf("/") + 1).replace(/^doc-/, "");
    return json({ ...document(number.startsWith("T") ? "transfer" : "purchase", number), lines: [line("purchase", number)], importRows: [{ sourceRow: 12, sheetName: "Sheet 1", batch: { id: batch.id, fileName: batch.fileName } }] });
  }
  return json(pageOf([]));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  counts = { ...zeroCounts }; calls = []; intercept = undefined;
  commit = () => { counts = { ...counts, pending: 0, imported: 2 }; return json({ processedDocuments: 1, remaining: 0, counts, done: true }); };
  vi.stubGlobal("fetch", vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const path = String(input); calls.push({ path, init });
    const url = new URL(path, "https://rom.example");
    return intercept?.(url, init) ?? fixture(url, init);
  }));
});

function show(online = true) {
  render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online={online} /></I18nextProvider>);
  return userEvent.setup();
}
const writes = () => calls.filter(call => call.init?.method && call.init.method !== "GET");
const urls = () => calls.map(call => new URL(call.path, "https://rom.example"));

async function showPreview() {
  const user = show();
  await user.click(screen.getByRole("button", { name: "Import files" }));
  await user.upload(screen.getByLabelText("Excel file"), new File(["test"], "purchases.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  await user.click(screen.getByRole("button", { name: "Upload and preview" }));
  await screen.findByRole("button", { name: "Import batch documents" });
  return user;
}

describe("historical import workspace", () => {
  test("uploads for preview and waits for explicit import before committing documents", async () => {
    const user = await showPreview();
    expect(calls.filter(call => call.path.endsWith("/commit"))).toHaveLength(0);
    expect(calls.find(call => call.path.includes(`/imports/${batch.id}?`))?.path).not.toContain("status=");
    const upload = calls.find(call => call.path.endsWith("/imports") && call.init?.method === "POST");
    expect(upload?.init?.body).toBeInstanceOf(FormData);
    expect((upload?.init?.body as FormData).get("kind")).toBe("purchase");
    expect(upload?.init?.headers).toEqual({ "X-CSRF-Token": "csrf-token" });
    await user.click(screen.getByRole("button", { name: "Import batch documents" }));
    await screen.findByText("Batch processing finished. Review line statuses below.");
    expect(calls.filter(call => call.path.endsWith("/commit"))).toHaveLength(1);
    expect((await screen.findByRole("button", { name: "Resume import" })).hasAttribute("disabled")).toBe(true);
  });

  test("keeps a failed batch available for resuming without automatic retries", async () => {
    commit = () => json({ message: "Connection interrupted" }, 503);
    const user = await showPreview();
    await user.click(screen.getByRole("button", { name: "Import batch documents" }));
    await screen.findByText("Connection interrupted");
    await waitFor(() => expect(screen.getByRole("button", { name: "Import batch documents" }).hasAttribute("disabled")).toBe(false));
    expect(calls.filter(call => call.path.endsWith("/commit"))).toHaveLength(1);
    commit = () => { counts = { ...counts, pending: 0, imported: 2 }; return json({ processedDocuments: 1, remaining: 0, counts, done: true }); };
    await user.click(screen.getByRole("button", { name: "Import batch documents" }));
    await screen.findByText("Batch processing finished. Review line statuses below.");
    expect(calls.filter(call => call.path.endsWith("/commit"))).toHaveLength(2);
  });

  test("pauses after an in-flight commit and prevents closing until it finishes", async () => {
    let resolveCommit: ((response: Response) => void) | undefined;
    commit = () => new Promise(resolve => { resolveCommit = resolve; });
    const user = await showPreview();
    await user.click(screen.getByRole("button", { name: "Import batch documents" }));
    await screen.findByRole("button", { name: "Pause after current batch" });
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Pause after current batch" }));
    counts = { ...counts, pending: 1, imported: 1 };
    await act(async () => resolveCommit?.(await json({ processedDocuments: 1, remaining: 1, counts, done: false })));
    await waitFor(() => expect(screen.getByRole("button", { name: "Resume import" }).hasAttribute("disabled")).toBe(false), { timeout: 3000 });
    expect(calls.filter(call => call.path.endsWith("/commit"))).toHaveLength(1);
  });

  test("limits source links to HTTPS Digetra documents", () => {
    expect(historicalSourceLink("https://tolan.dgtera.com/web#id=42")).toContain("#id=42");
    expect(historicalSourceLink("javascript:alert(1)")).toBeNull();
    expect(historicalSourceLink("https://tolan.dgtera.com.evil.example/web")).toBeNull();
    expect(historicalSourceLink("https://user:password@tolan.dgtera.com/web")).toBeNull();
  });
});

describe("historical read-only navigation", () => {
  test("starts with items and offers five clear work tabs plus a separate import action", async () => {
    show();
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Items", "Suppliers", "Branches", "Purchase invoices", "Transfer documents"]);
    expect(screen.getByRole("tab", { name: "Items" }).getAttribute("aria-selected")).toBe("true");
    await screen.findByText("Milk");
    expect(screen.getByRole("button", { name: "Import files" })).toBeTruthy();
    expect(urls().some(url => url.pathname === `${root}/catalog` && url.searchParams.get("kind") === "item")).toBe(true);
    expect(urls().some(url => /\/(imports|documents)$/.test(url.pathname))).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  test("applies search explicitly and preserves search and page when returning from a record or another tab", async () => {
    const user = show();
    await screen.findByText("Milk");
    const search = screen.getByRole("textbox", { name: "Search item name or code" });
    await user.type(search, "Milk");
    expect(urls().some(url => url.searchParams.get("search") === "Milk")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(urls().some(url => url.searchParams.get("search") === "Milk")).toBe(true));
    await user.click(screen.getByRole("button", { name: "Go to page 2" }));
    await screen.findByText("Rice");
    await user.click(screen.getByRole("button", { name: "View record" }));
    await screen.findByRole("button", { name: "P0042" });
    expect(screen.getByRole("tab", { name: "Items" }).getAttribute("aria-selected")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Back to list" }));
    await screen.findByText("Rice");
    expect((screen.getByRole("textbox", { name: "Search item name or code" }) as HTMLInputElement).value).toBe("Milk");
    await user.click(screen.getByRole("tab", { name: "Suppliers" }));
    await screen.findByText("Supplier");
    await user.click(screen.getByRole("tab", { name: "Items" }));
    await screen.findByText("Rice");
    expect((screen.getByRole("textbox", { name: "Search item name or code" }) as HTMLInputElement).value).toBe("Milk");
    expect(urls().some(url => url.pathname === `${root}/catalog` && url.searchParams.get("search") === "Milk" && url.searchParams.get("page") === "2")).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  test("keeps invoice search and page within the purchase view without leaking them into supplier links", async () => {
    intercept = url => url.pathname === `${root}/catalog/lines` && url.searchParams.get("kind") === "purchase"
      ? json({ ...pageOf([line()], 41, Number(url.searchParams.get("page") || 1)), record: record() })
      : undefined;
    const user = show();
    await user.click(await screen.findByRole("button", { name: "View record" }));
    await screen.findByRole("button", { name: "P0042" });
    await user.type(screen.getByRole("textbox", { name: "Search document number or party" }), "P0042");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(urls().filter(url => url.pathname === `${root}/catalog/lines`).at(-1)?.searchParams.get("search")).toBe("P0042"));
    await user.click(screen.getByRole("button", { name: "Go to page 2" }));
    await waitFor(() => expect(urls().filter(url => url.pathname === `${root}/catalog/lines`).at(-1)?.searchParams.get("page")).toBe("2"));
    await user.click(screen.getByRole("tab", { name: "Suppliers purchased from" }));
    await screen.findByText("2 PC");
    const supplierRequest = urls().filter(url => url.pathname === `${root}/catalog/relationships`).at(-1)!;
    expect(supplierRequest.searchParams.get("search")).toBeNull();
    expect(supplierRequest.searchParams.get("page")).toBe("1");
    expect((screen.getByRole("textbox", { name: "Search supplier name or code" }) as HTMLInputElement).value).toBe("");
    await user.click(screen.getByRole("tab", { name: "Item purchases" }));
    await screen.findByRole("button", { name: "P0042" });
    expect((screen.getByRole("textbox", { name: "Search document number or party" }) as HTMLInputElement).value).toBe("P0042");
    const restoredRequest = urls().filter(url => url.pathname === `${root}/catalog/lines`).at(-1)!;
    expect(restoredRequest.searchParams.get("search")).toBe("P0042");
    expect(restoredRequest.searchParams.get("page")).toBe("2");
    expect(writes()).toHaveLength(0);
  });

  test("shows item purchases and transfers without losing leading zeros or zero costs", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "View record" }));
    await screen.findByRole("button", { name: "P0042" });
    expect(screen.getByText("25")).toBeTruthy();
    expect(screen.getAllByText("0").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("0001234567890123").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("tab", { name: "Item transfers" }));
    await screen.findByRole("button", { name: "T0042" });
    expect(urls().some(url => url.pathname === `${root}/catalog/lines` && url.searchParams.get("recordId") === itemId && url.searchParams.get("kind") === "transfer")).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  test("keeps supplier and branch registers in their own tabs with their appropriate movements", async () => {
    const user = show();
    await user.click(screen.getByRole("tab", { name: "Suppliers" }));
    await user.click(await screen.findByRole("button", { name: "View record" }));
    await screen.findByRole("button", { name: "P0042" });
    expect(urls().some(url => url.pathname === `${root}/catalog/lines` && url.searchParams.get("recordKind") === "supplier" && url.searchParams.get("kind") === "purchase")).toBe(true);
    await user.click(screen.getByRole("tab", { name: "Branches" }));
    await user.click(await screen.findByRole("button", { name: "View record" }));
    await screen.findByRole("button", { name: "T0042" });
    expect(urls().some(url => url.pathname === `${root}/catalog/lines` && url.searchParams.get("recordKind") === "branch" && url.searchParams.get("kind") === "transfer")).toBe(true);
    expect(screen.queryByText(/approval of branch items for POS remains on hold/i)).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  test("separates invoices from transfer documents and opens source details only when requested", async () => {
    const user = show();
    await user.click(screen.getByRole("tab", { name: "Purchase invoices" }));
    await user.click(await screen.findByRole("button", { name: "P0042" }));
    const dialog = await screen.findByRole("dialog", { name: "Document details P0042" });
    expect(within(dialog).getByRole("link", { name: "Open document in Digetra" }).getAttribute("href")).toBe("https://tolan.dgtera.com/web#id=P0042");
    const disclosure = within(dialog).getByText("Source details", { exact: true });
    expect(disclosure.closest("details")?.hasAttribute("open")).toBe(false);
    await user.click(disclosure);
    expect(disclosure.closest("details")?.hasAttribute("open")).toBe(true);
    await within(dialog).findByText(/purchases.xlsx/);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: "Transfer documents" }));
    await screen.findByRole("button", { name: "T0042" });
    const requests = urls().filter(url => url.pathname === `${root}/documents`);
    expect(requests.map(url => url.searchParams.get("kind"))).toEqual(["purchase", "transfer"]);
    expect(writes()).toHaveLength(0);
  });

  test("shows supplier and branch evidence within the item and keeps quantities separate by unit", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "View record" }));
    await user.click(screen.getByRole("tab", { name: "Suppliers purchased from" }));
    await screen.findByText("2 PC");
    expect(screen.getByText("1.5 KG")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "View movements" }));
    const evidence = screen.getByRole("dialog");
    await within(evidence).findByRole("button", { name: "P0042" });
    await user.click(within(evidence).getByRole("button", { name: "Go to page 2" }));
    await user.click(await within(evidence).findByRole("button", { name: "P0043" }));
    const detail = await screen.findByRole("dialog", { name: "Document details P0043" });
    await user.click(within(detail).getByRole("button", { name: "Close" }));
    await user.click(within(evidence).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: "Branches that received the item" }));
    await screen.findByText("Main restaurant");
    expect(urls().some(url => url.pathname === `${root}/catalog/relationships` && url.searchParams.get("kind") === "branch" && url.searchParams.get("recordId") === itemId)).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  test("prevents invalid ranges from requesting data and clears filters explicitly", async () => {
    const user = show();
    await screen.findByText("Milk");
    const panel = within(screen.getByRole("tabpanel", { name: "Items" }));
    fireEvent.change(panel.getByLabelText("From date"), { target: { value: "2026-02-01" } });
    fireEvent.change(panel.getByLabelText("To date"), { target: { value: "2026-01-01" } });
    await screen.findByText("Check the dates. The start date must be on or before the end date.");
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(true);
    expect(urls().some(url => url.searchParams.get("from") === "2026-02-01")).toBe(false);
    fireEvent.change(panel.getByLabelText("To date"), { target: { value: "2026-11-30" } });
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(urls().some(url => url.searchParams.get("from") === "2026-02-01" && url.searchParams.get("to") === "2026-11-30")).toBe(true));
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect((panel.getByLabelText("From date") as HTMLInputElement).value).toBe("");
    expect((panel.getByLabelText("To date") as HTMLInputElement).value).toBe("");
    expect(writes()).toHaveLength(0);
  });

  test("ignores an older cancelled search after a newer search completes", async () => {
    let resolveOld: ((response: Response) => void) | undefined;
    intercept = url => {
      if (url.pathname !== `${root}/catalog`) return undefined;
      if (url.searchParams.get("search") === "A") return new Promise(resolve => { resolveOld = resolve; });
      if (url.searchParams.get("search") === "AB") return json(pageOf([{ ...record(), name: "Latest result" }]));
      return undefined;
    };
    const user = show();
    const search = screen.getByRole("textbox", { name: "Search item name or code" });
    await user.type(search, "A");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(resolveOld).toBeDefined());
    await user.type(search, "B");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Latest result");
    await act(async () => resolveOld?.(await json(pageOf([{ ...record(), name: "Older result" }]))));
    expect(screen.queryByText("Older result")).toBeNull();
    expect(screen.getByText("Latest result")).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  test("makes no requests or mutations during offline navigation", async () => {
    const user = show(false);
    for (const name of ["Suppliers", "Branches", "Purchase invoices", "Transfer documents"]) await user.click(screen.getByRole("tab", { name }));
    expect(screen.getByRole("button", { name: "Import files" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
