import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../i18n";
import { HistoricalRecordsPage, historicalSourceLink } from "./historical";

const batch = { id: "batch-one", kind: "purchase", fileName: "purchases.xlsx", rowCount: 2, createdAt: "2026-11-30" };
const zeroCounts = { pending: 2, imported: 0, duplicate: 0, conflict: 0, invalid: 0 };
let counts = { ...zeroCounts };
let commit: () => Promise<Response>;
let calls: Array<{ path: string; init?: RequestInit }>;
const json = (value: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  counts = { ...zeroCounts };
  calls = [];
  commit = () => { counts = { ...counts, pending: 0, imported: 2 }; return json({ processedDocuments: 1, remaining: 0, counts, done: true }); };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input); calls.push({ path, init });
    if (path === "/api/v1/auth/csrf") return json({ csrfToken: "csrf-token" });
    if (path.endsWith("/summary")) return json({ documents: 0, lines: 0, batches: 1, entities: {} });
    if (path.endsWith("/commit")) return commit();
    if (path.endsWith("/imports") && init?.method === "POST") return json({ id: batch.id, rowCount: 2, reused: false });
    if (path.includes(`/imports/${batch.id}?`)) return json({ batch, counts, data: [{ id: "row-one", sourceRow: 5, status: counts.pending ? "pending" : "imported", number: "P0042", date: "2026-11-01", itemCode: "001", itemName: "Milk", partyName: "Supplier", unit: "PC", quantity: "2", unitCost: "11", totalCost: "22", issues: [] }], total: 1, page: 1, pageSize: 20 });
    if (path.includes("/imports?")) return json({ data: [batch], total: 1, page: 1, pageSize: 10 });
    return json({ data: [], total: 0, page: 1, pageSize: 20 });
  }));
});

async function showPreview() {
  const user = userEvent.setup();
  render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
  await user.click(screen.getByRole("tab", { name: "Import files" }));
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
    await screen.findByRole("button", { name: "Resume import" });
    expect(screen.getByRole("button", { name: "Resume import" }).hasAttribute("disabled")).toBe(true);
  });

  test("keeps a failed batch available for resuming and avoids automatic retries", async () => {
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

  test("pauses after an in-flight commit without starting another request", async () => {
    let resolveCommit: ((response: Response) => void) | undefined;
    commit = () => new Promise(resolve => { resolveCommit = resolve; });
    const user = await showPreview();
    await user.click(screen.getByRole("button", { name: "Import batch documents" }));
    await screen.findByRole("button", { name: "Pause after current batch" });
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

  test("opens an entity transaction register with quantity and source document number", async () => {
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.includes("/entities?")) return json({ data: [{ id: "item-id", kind: "item", sourceCode: "001", name: "Milk" }], total: 1, page: 1, pageSize: 20 });
      if (path.includes("/lines?")) return json({ data: [{ id: "line-id", sourceCode: "001", sourceName: "Milk", sourceUnit: "PC", quantity: "25", unitCost: "11", totalCost: "275", issues: [], document: { id: "doc-id", kind: "purchase", number: "P0042", documentDate: "2026-11-01", supplier: { name: "Supplier" } } }], total: 1, page: 1, pageSize: 20 });
      return originalFetch(input, init);
    });
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Entity records" }));
    await user.click(await screen.findByRole("button", { name: "View documents" }));
    await screen.findByRole("button", { name: "P0042" });
    expect(screen.getByText("25")).toBeTruthy();
    expect(screen.getByText("275")).toBeTruthy();
    expect(screen.getByText("2026-11-01")).toBeTruthy();
  });

  test("retains latest search results when an older request resolves after cancellation", async () => {
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    let resolveOld: ((response: Response) => void) | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.includes("/entities?") && path.includes("search=A&")) return new Promise(resolve => { resolveOld = resolve; });
      if (path.includes("/entities?") && path.includes("search=AB&")) return json({ data: [{ id: "new-id", kind: "item", name: "Latest result", sourceCode: "AB" }], total: 1 });
      return originalFetch(input, init);
    });
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Entity records" }));
    await user.type(screen.getByRole("textbox"), "AB");
    await screen.findByText("Latest result");
    await act(async () => resolveOld?.(await json({ data: [{ id: "old-id", kind: "item", name: "Older result", sourceCode: "A" }], total: 1 })));
    expect(screen.queryByText("Older result")).toBeNull();
    expect(screen.getByText("Latest result")).toBeTruthy();
  });
});

function mockRelationships() {
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    const url = new URL(path, "https://rom.example");
    if (url.pathname === "/api/v1/admin/history/relationships") {
      calls.push({ path, init });
      const kind = url.searchParams.get("kind") ?? "supplier";
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({
        data: [{ id: (kind === "supplier" ? "a" : "b").repeat(64), kind, itemCode: page === 1 ? "001" : "002", itemName: page === 1 ? "Milk" : "Rice", partyName: kind === "supplier" ? "Supplier" : "Main restaurant", partyNames: ["Supplier"], lineCount: 2, documentCount: 2, firstDate: "2026-01-01", lastDate: "2026-11-30", units: [{ name: "PC", quantity: "2", lineCount: 1 }, { name: "KG", quantity: "1.5", lineCount: 1 }] }],
        total: 21, page, pageSize: 20, summary: { links: 21, items: 2, parties: 1, lines: 2, documents: 2 },
      });
    }
    if (url.pathname === "/api/v1/admin/history/relationships/lines") {
      calls.push({ path, init });
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({ data: [{ id: `line-${page}`, sourceRow: page === 1 ? 12 : 13, sourceCode: "001", sourceName: "Milk", sourceUnit: page === 1 ? "PC" : "KG", quantity: page === 1 ? "2" : "1.25", unitCost: page === 1 ? "0" : "11", totalCost: page === 1 ? "0" : "13.75", document: { id: `doc-${page}`, kind: "purchase", number: page === 1 ? "P0042" : "P0043", documentDate: "2026-11-01", sourceUrl: "https://tolan.dgtera.com/web#id=42", sourceStatus: "أمر شراء" } }], total: 21, page, pageSize: 20 });
    }
    if (url.pathname === "/api/v1/admin/history/documents/doc-2") {
      calls.push({ path, init });
      return json({ id: "doc-2", kind: "purchase", number: "P0043", sourceUrl: "https://tolan.dgtera.com/web#id=43", documentDate: "2026-11-01", supplier: { name: "Supplier" }, branch: null, warehouse: null, lines: [] });
    }
    return originalFetch(input, init);
  });
}

describe("historical item relationships", () => {
  test("filters supplier and branch links, debounces search, and preserves quantities by unit", async () => {
    mockRelationships();
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Item relationships" }));
    const table = await screen.findByRole("table", { name: "Item relationships" });
    await within(table).findByText("001");
    expect(within(table).getByText("2 PC")).toBeTruthy();
    expect(within(table).getByText("1.5 KG")).toBeTruthy();
    expect(calls.some(call => call.path.includes("/relationships/lines"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Go to page 2" }));
    await within(table).findByText("Rice");
    await user.type(screen.getByRole("textbox", { name: "Search party, item name or code" }), "Milk");
    expect(calls.some(call => call.path.includes("search=Milk"))).toBe(false);
    await waitFor(() => expect(calls.some(call => call.path.includes("page=1") && call.path.includes("search=Milk"))).toBe(true));
    await within(table).findByText("Milk");
    await user.click(screen.getByRole("combobox", { name: "Relationship type" }));
    await user.click(screen.getByRole("option", { name: "Branches" }));
    await within(table).findByText("Main restaurant");
    expect(calls.some(call => call.path.includes("kind=branch") && call.path.includes("search=Milk"))).toBe(true);
    expect(calls.some(call => call.init?.method === "POST")).toBe(false);
  });

  test("pages through relationship evidence and opens its original document detail", async () => {
    mockRelationships();
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Item relationships" }));
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-11-30" } });
    await user.click(await screen.findByRole("button", { name: "View relationship documents" }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByRole("button", { name: "P0042" });
    expect(within(dialog).getAllByText("0")).toHaveLength(2);
    expect(calls.find(call => call.path.includes("/relationships/lines?"))?.path).toContain(`relationshipId=${"a".repeat(64)}`);
    expect(calls.find(call => call.path.includes("/relationships/lines?"))?.path).toContain("from=2026-01-01&to=2026-11-30");
    await user.click(within(dialog).getByRole("button", { name: "Go to page 2" }));
    await user.click(await within(dialog).findByRole("button", { name: "P0043" }));
    await screen.findByRole("heading", { name: "Document details P0043" });
    expect(screen.getByRole("link", { name: "Open document in Digetra" }).getAttribute("href")).toBe("https://tolan.dgtera.com/web#id=43");
    expect(calls.some(call => call.path.includes("/relationships/lines?") && call.path.includes("page=2"))).toBe(true);
    expect(calls.some(call => call.init?.method === "POST")).toBe(false);
  });

  test("keeps a long barcode with leading zeros and ignores an older cancelled search", async () => {
    mockRelationships();
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    const barcode = "0001234567890123";
    let resolveOld: ((response: Response) => void) | undefined;
    const result = (code: string, name: string) => ({ data: [{ id: "c".repeat(64), kind: "supplier", itemCode: code, itemName: name, partyName: "Supplier", partyNames: ["Supplier"], lineCount: 1, documentCount: 1, firstDate: "2026-11-01", lastDate: "2026-11-01", units: [] }], total: 1, page: 1, pageSize: 20, summary: { links: 1, items: 1, parties: 1, lines: 1, documents: 1 } });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input);
      const url = new URL(path, "https://rom.example");
      if (url.pathname === "/api/v1/admin/history/relationships" && url.searchParams.get("search") === "00") {
        calls.push({ path, init });
        return new Promise(resolve => { resolveOld = resolve; });
      }
      if (url.pathname === "/api/v1/admin/history/relationships" && url.searchParams.get("search") === barcode) {
        calls.push({ path, init });
        return json(result(barcode, "Latest match"));
      }
      return originalFetch(input, init);
    });
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Item relationships" }));
    const search = screen.getByRole("textbox", { name: "Search party, item name or code" });
    await user.type(search, "00");
    await waitFor(() => expect(resolveOld).toBeDefined());
    await user.type(search, barcode.slice(2));
    await screen.findByText("Latest match");
    expect(screen.getByText(barcode)).toBeTruthy();
    await act(async () => resolveOld?.(await json(result("00", "Older match"))));
    expect(screen.queryByText("Older match")).toBeNull();
    expect(screen.getByText("Latest match")).toBeTruthy();
  });

  test("stops relationship requests for an invalid date range", async () => {
    mockRelationships();
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Item relationships" }));
    await screen.findByText("2 PC");
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-02-01" } });
    await screen.findByText("Check the dates. The start date must be on or before the end date.");
    expect(calls.some(call => call.path.includes("from=2026-02-01") && call.path.includes("to=2026-01-01"))).toBe(false);
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-11-30" } });
    await waitFor(() => expect(calls.some(call => call.path.includes("from=2026-02-01") && call.path.includes("to=2026-11-30"))).toBe(true));
  });

  test("makes no history requests while offline", async () => {
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><HistoricalRecordsPage online={false} /></I18nextProvider>);
    await user.click(screen.getByRole("tab", { name: "Item relationships" }));
    expect(screen.getByRole("combobox", { name: "Relationship type" }).hasAttribute("aria-disabled")).toBe(true);
    expect(calls).toHaveLength(0);
  });
});


