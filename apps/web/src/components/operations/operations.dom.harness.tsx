import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "../../i18n";
import { SYNCED, workspaceFetch } from "../../workspace-store";
import { WORKFLOW_CHANGED } from "../../session-events";
import { InboxPage } from "./inbox";
import { InspectionPage } from "./inspection";
import { WarehousePage } from "./warehouse";
import type { Batch, Item, Props, Order, Prices } from "./core";
vi.mock("../../workspace-store", async orig => ({
  ...(await orig<typeof import("../../workspace-store")>()),
  workspaceFetch: vi.fn(),
  withQueue: (_path: string, _method: string, _body: unknown, _label: string, send: () => Promise<unknown>) =>
    send(),
}));
const p: Props = {
  user: "worker",
  scope: "demo",
  permissions: ["request.review", "request.approve", "purchase.issue"],
  refresh: 0,
  live: true,
  pending: [],
};
const unit = { id: "u", nameAr: "حبة", base: true, code: "pc", factor: "1" };
const item: Item = { id: "milk", sku: "123", nameAr: "حليب", image: null, units: [unit] };
const order: Order = {
  id: "req",
  version: 2,
  number: "Req-2026-0011",
  branch: { id: "a", nameAr: "الملقا", code: "M" },
  kind: "daily",
  status: "sent_to_warehouse",
  created: "2026-12-19",
  approved: "2026-12-19",
  lines: [{ id: "line", itemId: "milk", quantity: "12", factor: "1", unitId: "u", unit }],
};
const batch: Batch = {
  kind: "daily",
  id: "run",
  revision: 1,
  issuedAt: null,
  sheets: [],
  orders: [order],
  state: { allocation: {}, purchase: {}, edits: {} },
  groups: [
    {
      itemId: "milk",
      demand: "12",
      buy: "10",
      suggested: "10",
      available: "2",
      parts: [{ lineId: "line", requestId: "req", buy: "10", demand: "12" }],
    },
  ],
};
const prices: Prices = {
  milk: ["10", "12"].map((last, i) => ({
    id: "s" + i,
    name: "Supplier " + i,
    last,
    average: last,
    quantity: "5",
    date: "2026-11-30",
    reference: null,
  })),
};
const posts: unknown[] = [];
beforeEach(async () => {
  await i18n.changeLanguage("ar");
  localStorage.clear();
  posts.length = 0;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.mocked(workspaceFetch).mockImplementation(async (path, init) => {
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ runId: "run" });
    }
    if (path.includes("/csrf")) return Response.json({ csrfToken: "test" });
    if (path.includes("/prices")) return Response.json(prices);
    if (path.includes("/inbox"))
      return Response.json({
        orders: [order],
        items: { milk: item },
        pending: 1,
        total: 1,
        logos: {},
        accepted: 0,
        rejected: 0,
      });
    return Response.json({
      items: { milk: item },
      batches: [path.includes("inspection") ? { ...batch, id: null, revision: 0 } : batch],
    });
  });
});
it("refreshes on submission without moving an in-progress decision to the newly arrived order", async () => {
  render(<InboxPage {...p} />);
  fireEvent.click(await screen.findByText("شهرية"));
  const next = { ...order, id: "req-new", version: 7, number: "Req-2026-0012" };
  vi.mocked(workspaceFetch).mockResolvedValueOnce(Response.json({
    orders: [next, order], items: { milk: item }, pending: 2, total: 2, logos: {}, accepted: 0, rejected: 0,
  }));
  fireEvent(window, new Event(WORKFLOW_CHANGED));
  expect(await screen.findByText(next.number)).toBeTruthy();
  expect(screen.getByText("إلى مدير المستودع")).toBeTruthy();
  fireEvent.click(screen.getByText("اعتماد الطلب"));
  await waitFor(() => expect(posts[0]).toEqual({ expectedRowVersion: 2, fulfillmentKind: "monthly" }));
});

it("routes a monthly approval to the manager", async () => {
  render(<InboxPage {...p} />);
  fireEvent.click(await screen.findByText("شهرية"));
  expect(screen.getByText("إلى مدير المستودع")).toBeTruthy();
  fireEvent.click(screen.getByText("اعتماد الطلب"));
  await waitFor(() => expect(posts[0]).toEqual({ expectedRowVersion: 2, fulfillmentKind: "monthly" }));
  await waitFor(() => expect(screen.queryByText("اعتماد الطلب")).toBeNull());
});
it("removes only the confirmed inbox version and accepts a later resubmission", async () => {
  const view = render(<InboxPage {...p} pending={[order.id]} />);
  expect(await screen.findByText(order.number, { selector: "small" })).toBeTruthy();
  const sync = (scope: string) => fireEvent(window, new CustomEvent(SYNCED, {
    detail: { scope, path: "/api/v1/manager/requests/req/approve", version: 2 },
  }));
  sync("another");
  expect(screen.getByText(order.number, { selector: "small" })).toBeTruthy();
  sync(p.scope);
  view.rerender(<InboxPage {...p} />);
  expect(screen.queryByText("اعتماد الطلب")).toBeNull();
  vi.mocked(workspaceFetch).mockResolvedValueOnce(Response.json({
    orders: [{ ...order, version: 4 }], items: { milk: item }, pending: 1, total: 1, logos: {}, accepted: 0, rejected: 0,
  }));
  fireEvent(window, new Event(WORKFLOW_CHANGED));
  expect(await screen.findByText("اعتماد الطلب")).toBeTruthy();
});
it("waits for the issued board instead of rendering an empty archive from open requests", async () => {
  render(<WarehousePage {...p} />);
  const archive = await screen.findByText("سجل القوائم الصادرة");
  let resolve!: (response: Response) => void;
  vi.mocked(workspaceFetch).mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  fireEvent.click(archive);
  expect(screen.getByText("جارٍ التحميل…")).toBeTruthy();
  expect(screen.queryByText(order.number)).toBeNull();
  resolve(new Response(null, { status: 503 }));
  expect(await screen.findByText("تعذّر التحميل · إعادة المحاولة")).toBeTruthy();
});
it("highlights blanks, saves a draft and accepts explicit zero", async () => {
  const root = render(<InspectionPage {...p} />);
  fireEvent.click(await screen.findByText("حفظ واعتماد الفحص"));
  const input = screen.getByRole("spinbutton");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(posts).toHaveLength(0);
  fireEvent.change(input, { target: { value: "0" } });
  root.unmount();
  render(<InspectionPage {...p} />);
  expect(((await screen.findByRole("spinbutton")) as HTMLInputElement).value).toBe("0");
  fireEvent.click(screen.getByText("حفظ واعتماد الفحص"));
  await waitFor(() => expect(posts[0]).toMatchObject({ counts: [{ quantity: "0", unitId: "u" }] }));
});
it("checks hidden pages and moves to the first missing item", async () => {
  const items = Object.fromEntries(
    Array.from({ length: 16 }, (_, i) => ["milk" + i, { ...item, id: "milk" + i, nameAr: "حليب " + i }])
  );
  const groups = Object.keys(items).map(itemId => ({ ...batch.groups[0], itemId }));
  vi.mocked(workspaceFetch).mockResolvedValueOnce(
    Response.json({ items, batches: [{ ...batch, id: null, revision: 0, groups }] })
  );
  render(<InspectionPage {...p} />);
  const inputs = await screen.findAllByRole("spinbutton");
  expect(inputs.length).toBe(15);
  for (const input of inputs) fireEvent.change(input, { target: { value: "0" } });
  fireEvent.click(screen.getByText("حفظ واعتماد الفحص"));
  const last = screen.getByLabelText("حليب 15");
  expect(last.getAttribute("aria-invalid")).toBe("true");
  expect(posts.length).toBe(0);
  fireEvent.change(last, { target: { value: "12" } });
  fireEvent.click(screen.getByText("حفظ واعتماد الفحص"));
  await waitFor(() => expect((posts[0] as { counts: unknown[] }).counts).toHaveLength(16));
});
it("keeps both registers and never loads the former queue for an unavailable request", async () => {
  const view = render(<WarehousePage {...p} />);
  expect(await screen.findByText("سجل القوائم الصادرة")).toBeTruthy();
  expect(screen.getByText("سجل التعديلات")).toBeTruthy();
  expect(screen.queryByText("طلبات النظام السابق")).toBeNull();
  view.unmount();
  render(<WarehousePage {...p} detail="deleted" />);
  expect(await screen.findByText("الطلب غير متاح")).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe("#/warehouse/requests");
  expect(vi.mocked(workspaceFetch).mock.calls.some(([url]) => String(url).includes("/api/v1/warehouse/"))).toBe(false);
});
it("prints a branch list without issuing or changing an order", async () => {
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  render(<WarehousePage {...p} />);
  fireEvent.click(await screen.findByText("حسب الفروع"));
  fireEvent.click(screen.getByText("احتياجات المطعم"));
  fireEvent.click(screen.getByText("طباعة"));
  expect(print).toHaveBeenCalledOnce();
  expect(document.getElementById("rom-operations-print")?.textContent).toContain(order.number);
  expect(posts).toHaveLength(0);
});
it("opens an order and splits the selected supplier quantity by touch controls", async () => {
  render(<WarehousePage {...p} />);
  fireEvent.click(await screen.findByText(order.number));
  const btn = await screen.findByText("مقارنة الأسعار");
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(btn);
  fireEvent.click(screen.getAllByRole("radio")[1]);
  expect(screen.getByText("Supplier 1 × 10")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("نقل من Supplier 1"));
  fireEvent.click(screen.getByText("نقل إلى هنا"));
  fireEvent.click(screen.getByText("50%"));
  fireEvent.click(screen.getByText("نقل الكمية"));
  fireEvent.click(screen.getByText("اعتماد التوزيع"));
  await waitFor(() =>
    expect(posts[0]).toMatchObject({
      requestId: "req",
      action: "assign",
      shares: [
        { supplierId: "s0", quantity: "5" },
        { supplierId: "s1", quantity: "5" },
      ],
    })
  );
});
