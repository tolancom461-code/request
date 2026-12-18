import { I18nextProvider } from "react-i18next";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../i18n";
import { current, rememberWorkspace, revokeWorkspace, listWork, syncWork, discardWork } from "../workspace-store";
import { SyncNotice, useWorkspaceSync } from "../workspace-sync";
import { ItemSetupWorkspace } from "./item-setup";
import { SESSION_EXPIRED_EVENT } from "../session-events";

const category = {
  id: "category",
  code: "FOOD",
  nameAr: "غذاء",
  nameEn: "Food",
  status: "active",
};
const unit = {
  id: "kg",
  code: "KG",
  nameAr: "كيلو",
  nameEn: "Kilogram",
  status: "active",
};
const supplier = {
  id: "supplier",
  supplierCode: "S1",
  supplierName: "Food supplier",
  status: "active",
};
const alternate = {
  id: "alternate",
  supplierCode: "S2",
  supplierName: "Alternate supplier",
  status: "active",
};
const former = { ...alternate, id: "former", supplierCode: "S3", supplierName: "Former supplier" };
const options = {
  categories: [category],
  units: [unit],
  suppliers: [supplier, alternate],
  branches: [
    {
      id: "foodzo",
      code: "F1",
      nameAr: "فودوزو",
      nameEn: "Foodzo",
      status: "active",
    },
    {
      id: "other",
      code: "F2",
      nameAr: "مطعم آخر",
      nameEn: "Other restaurant",
      status: "active",
    },
  ],
};
function item(id: string, name: string, linked = true) {
  return {
    id,
    sku: id.toUpperCase(),
    nameAr: name,
    nameEn: name,
    nameUr: name,
    categoryId: category.id,
    category,
    status: "active",
    barcode: null,
    imageObjectKey: null,
    defaultSupplierId: linked ? supplier.id : null,
    defaultSupplier: linked ? supplier : null,
    supplierLinks: linked ? [{ supplierId: supplier.id, supplier }] : [],
    itemUnits: [
      {
        id: `${id}-unit`,
        unitId: unit.id,
        isBaseUnit: true,
        status: "active",
        conversionFactorToBase: "1",
        unit,
      },
    ],
    branchItems: [] as Array<{ branchId: string; status: string }>,
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
let records: ReturnType<typeof item>[];
let mutations: Array<{ path: string; init: RequestInit }>;
let openingPurchases: Array<Record<string, string>>;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  records = [
    item("rice", "Rice"),
    item("oil", "Oil"),
    item("salt", "Salt", false),
  ];
  mutations = [];
  openingPurchases = [];
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:item-preview"),
      revokeObjectURL: vi.fn(),
    })
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/auth/csrf")) return json({ csrfToken: "test-csrf" });
      if (path.includes("/purchase-history?")) {
        const query = new URL(path, "https://example.test").searchParams;
        const page = Number(query.get("page"));
        const showPurchase = path.includes("/rice/") &&
          (!query.get("supplierId") || query.get("supplierId") === former.id);
        return json({
          unitCode: "KG",
          openingSuppliers: [supplier, alternate, former].map(entry => ({ id: entry.id, code: entry.supplierCode, name: entry.supplierName })),
          units: [{ id: "rice-unit", code: "KG", conversionFactor: "1" }, { id: "rice-box", code: "BOX", conversionFactor: "10" }],
          suppliers: path.includes("/rice/") ? [
            {
              id: supplier.id,
              code: supplier.supplierCode,
              name: supplier.supplierName,
              lastCost: openingPurchases[0]?.unitCost ?? null,
              averageCost: null,
              lastPurchasedAt: null,
            },
            {
              id: former.id,
              code: former.supplierCode,
              name: former.supplierName,
              lastCost: "11.00",
              averageCost: "10.25",
              lastPurchasedAt: "2026-11-24T00:00:00.000Z",
            },
          ] : [],
          purchases: showPurchase ? [...openingPurchases.map(entry => ({
            ...entry, id: entry.operationId, unitCode: entry.itemUnitId === "rice-unit" ? "KG" : "BOX", source: "opening",
            supplierCode: supplier.supplierCode, supplierName: supplier.supplierName,
          })), {
            id: `purchase-${page}`,
            supplierId: former.id,
            supplierCode: former.supplierCode,
            supplierName: former.supplierName,
            quantity: "2",
            unitCode: "BOX",
            unitCost: "110.00",
            purchasedOn: "2026-11-24",
            invoiceReference: `INVOICE-${page}`,
            source: "warehouse",
          }] : [],
          page,
          pageSize: 20,
          total: showPurchase ? 21 : 0,
        });
      }
      if (init?.method === "POST" || init?.method === "PATCH") {
        mutations.push({ path, init });
        if (path.endsWith("/purchase-history/opening")) {
          const { purchases } = JSON.parse(String(init.body));
          openingPurchases = purchases;
          return json({ saved: purchases.length }, 201);
        } else if (path.endsWith("/suppliers")) {
          const id = path.split("/").at(-2);
          const { supplierIds, defaultSupplierId } = JSON.parse(String(init.body)) as {
            supplierIds: string[];
            defaultSupplierId: string;
          };
          records = records.map(entry =>
            entry.id === id
              ? {
                  ...entry,
                  defaultSupplierId,
                  defaultSupplier: options.suppliers.find(current => current.id === defaultSupplierId)!,
                  supplierLinks: options.suppliers
                    .filter(current => supplierIds.includes(current.id))
                    .map(current => ({ supplierId: current.id, supplier: current })),
                }
              : entry
          );
        } else if (path.includes("/restaurants/")) {
          const restaurantId = path.split("/").at(-2)!;
          const { itemIds } = JSON.parse(String(init.body));
          records = records.map(entry => ({
            ...entry,
            branchItems: [
              ...entry.branchItems.filter(
                link => link.branchId !== restaurantId
              ),
              ...(itemIds.includes(entry.id)
                ? [{ branchId: restaurantId, status: "active" }]
                : []),
            ],
          }));
        } else {
          records.push(item("new-item", "New item", false));
          return json({ id: "new-item" }, 201);
        }
        return json({ success: true });
      }
      if (path.includes("/admin/suppliers?")) return json({ items: options.suppliers, total: options.suppliers.length });
      for (const kind of ["branches","categories","units"] as const) {
        if (path.includes("/admin/"+kind+"?")) return json({ items: options[kind], total: options[kind].length });
      }
      if (path.endsWith("/selection")) return json(records.filter(item => item.branchItems.some(row =>
        row.branchId === path.split("/").at(-2) && row.status === "active")).map(item => item.id));
      if (path.includes("/items?")) {
        const query = new URL(path, "https://example.test").searchParams;
        const filtered = records.filter(item => (!query.get("itemId") || query.get("itemId") === item.id)
          && (!query.get("categoryId") || query.get("categoryId") === item.categoryId)
          && (!query.get("search") || JSON.stringify(item).toLowerCase().includes(query.get("search")!.toLowerCase())));
        const offset = (Number(query.get("page") || 1) - 1) * 15;
        return json({ data: filtered.slice(offset, offset + 15), total: filtered.length });
      }
      return json({ url: null });
    })
  );
});

async function choose(label: string, option: string) {
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("combobox", { name: new RegExp(`^${label}`) })
  );
  await user.click(await screen.findByRole("option", { name: option }));
}
function renderSetup(online = true) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ItemSetupWorkspace online={online} />
    </I18nextProvider>
  );
}

describe("Restaurant setup interactive workflow", () => {
  test("device and camera share the size limit and show progress until server confirmation", async () => {
    const scope = "a".repeat(64);
    const id = crypto.randomUUID();
    const original = vi.mocked(fetch).getMockImplementation()!;
    let save!: (res: Response) => void;
    let finish!: (res: Response) => void;
    const details = new Promise<Response>(resolve => { save = resolve; });
    const photo = new Promise<Response>(resolve => { finish = resolve; });
    const received: RequestInit[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/item-setup/items/rice") && init?.method === "PATCH") return details;
      if (String(input).endsWith("/items/" + id + "/image") && init?.method === "POST") {
        received.push(init);
        return photo;
      }
      return original(input, init);
    });
    function Workspace() {
      const state = useWorkspaceSync({id:"admin", username:"admin", workspaceScope:scope, permissions:["admin.manage"]}, false, true);
      return <><SyncNotice state={state} /><ItemSetupWorkspace online={state.live} /></>;
    }
    const view = render(<I18nextProvider i18n={i18n}><Workspace /></I18nextProvider>);
    try {
      const user = userEvent.setup();
      const row = (await screen.findByText("Rice")).closest("tr")!;
      await user.click(within(row).getByRole("button", {name:"Manage"}));
      const dialog = within(await screen.findByRole("dialog"));
      const device = dialog.getByLabelText("Item image");
      const camera = dialog.getByLabelText("Take a photo");
      expect(device.hasAttribute("capture")).toBe(false);
      expect(camera.getAttribute("capture")).toBe("environment");
      expect(camera.getAttribute("accept")).toBe("image/*");
      const size = 10 * 1024 * 1024;
      await user.upload(device, new File([new Uint8Array(size + 1)], "large.jpg", {type:"image/jpeg"}));
      expect(dialog.getByRole("alert").textContent).toContain("10 MiB");
      await user.upload(device, new File([new Uint8Array(size)], "exact.jpg", {type:"image/jpeg"}));
      expect(dialog.getByText("exact.jpg")).toBeTruthy();
      await user.upload(camera, new File(["camera"], "shot.jpg", {type:"image/jpeg"}));
      expect(dialog.getByText("shot.jpg")).toBeTruthy();
      await user.click(dialog.getByRole("button", {name:"Save item"}));
      await dialog.findByRole("progressbar", {name:/Preparing photo/});
      save(json({id, imageObjectKey:null}));
      await waitFor(() => expect(received.length).toBe(1));
      expect(((received[0]!.body as FormData).get("image") as File).size).toBe(6);
      await screen.findByRole("progressbar", {name:/Uploading and saving photo/});
      finish(json({imageObjectKey:"items/"+id+"/webp-v1/abc.webp"}));
      await waitFor(() => expect(screen.queryByRole("progressbar", {name:/Uploading and saving photo/})).toBeNull());
      expect(await listWork(scope)).toEqual([]);
    } finally {
      view.unmount();
      revokeWorkspace();
      for (const work of await listWork(scope)) await discardWork(work.key);
    }
  });

  test("saves item details before queuing the photo and sending its multipart file on reconnect", async () => {
    const scope = "b".repeat(64);
    const id = crypto.randomUUID();
    const previous = "items/" + id + "/old.jpg";
    const original = vi.mocked(fetch).getMockImplementation()!;
    const uploads: RequestInit[] = [];
    const details: FormData[] = [];
    vi.mocked(fetch).mockImplementation(async (input,init) => {
      if (String(input).endsWith("/item-setup/items/rice") && init?.method === "PATCH") {
        details.push(init.body as FormData);
        return json({id,imageObjectKey:previous});
      }
      if (String(input).endsWith("/items/"+id+"/image") && init?.method === "POST") {
        uploads.push(init);
        return json({imageObjectKey:"items/"+id+"/webp-v1/abc.webp"});
      }
      return original(input,init);
    });
    current.scope = scope;
    current.connected = true;
    rememberWorkspace({id:"admin",username:"admin",workspaceScope:scope,permissions:["admin.manage"]});
    try {
      const user = userEvent.setup();
      renderSetup();
      const row = (await screen.findByText("Rice")).closest("tr")!;
      await user.click(within(row).getByRole("button",{name:"Manage"}));
      const dialog = within(await screen.findByRole("dialog"));
      await user.upload(dialog.getByLabelText("Item image"),new File(["test-image"],"rice.png",{type:"image/png"}));
      await user.click(dialog.getByRole("button",{name:"Save item"}));
      await waitFor(async () => expect(await listWork(scope)).toHaveLength(1));
      expect(details[0]?.has("image")).toBe(false);
      current.connected = false;
      await syncWork(scope,new AbortController().signal);
      expect(uploads).toHaveLength(0);
      current.connected = true;
      await syncWork(scope,new AbortController().signal);
      expect(uploads).toHaveLength(1);
      const headers = uploads[0]!.headers as Headers;
      expect(headers.get("X-ROM-Image-Base")).toBe(encodeURIComponent(previous));
      expect(headers.get("X-ROM-Image-Operation")).toBeTruthy();
      expect(headers.has("content-type")).toBe(false);
      expect(((uploads[0]!.body as FormData).get("image") as File).size).toBe(10);
      expect(await listWork(scope)).toEqual([]);
    } finally {
      revokeWorkspace();
      for (const work of await listWork(scope)) await discardWork(work.key);
    }
  });

  test("saves names, category, unit and selected image in one request before supplier assignment", async () => {
    const user = userEvent.setup();
    renderSetup();
    await user.click(
      await screen.findByRole("button", { name: "Create item" })
    );
    const dialog = screen.getByRole("dialog");
    for (const [label, value] of [
      ["Item SKU", "NEW"],
      ["Arabic name", "صنف جديد"],
      ["English name", "New item"],
      ["Urdu name", "نیا آئٹم"],
    ])
      await user.type(within(dialog).getByLabelText(new RegExp(label)), value);
    await choose("Category", "غذاء");
    await choose("Unit", "كيلو");
    const file = new File(["test-image"], "rice.png", { type: "image/png" });
    await user.upload(within(dialog).getByLabelText("Item image"), file);
    await user.click(within(dialog).getByRole("button", { name: "Save item" }));
    await screen.findByText(
      "Item and unit saved. You can now link its suppliers."
    );
    expect(mutations).toHaveLength(1);
    const form = mutations[0].init.body as FormData;
    expect(JSON.parse(String(form.get("data")))).toMatchObject({
      sku: "NEW",
      nameAr: "صنف جديد",
      nameEn: "New item",
      nameUr: "نیا آئٹم",
      categoryId: "category",
      baseUnitId: "kg",
      status: "active",
    });
    expect((form.get("image") as File).name).toBe("rice.png");
    expect(mutations[0].init.headers).toMatchObject({
      "X-CSRF-Token": "test-csrf",
    });
  });

  test("chooses the supplier first, then assigns multiple items to a restaurant with one save and reuses an item in another restaurant", async () => {
    const user = userEvent.setup();
    renderSetup();
    await screen.findByText("Rice");
    await user.click(screen.getByRole("tab", { name: "Item suppliers" }));
    await choose("Item", "SALT · Salt");
    await choose("Linked suppliers", "S1 · Food supplier");
    await user.click(screen.getByRole("option", { name: "S2 · Alternate supplier" }));
    await choose("Default supplier", "S2 · Alternate supplier");
    await user.click(
      screen.getByRole("button", { name: "Save item suppliers" })
    );
    await screen.findByText("Item suppliers saved.");
    expect(mutations[0].path).toBe(
      "/api/v1/admin/item-setup/items/salt/suppliers"
    );
    expect(JSON.parse(String(mutations[0].init.body))).toEqual({
      supplierIds: ["supplier", "alternate"],
      defaultSupplierId: "alternate",
      expectedSupplierIds: [],
      expectedDefaultSupplierId: null,
    });
    await user.click(
      screen.getByRole("button", { name: "Next: restaurant items" })
    );
    await choose("Restaurant", "F1 · Foodzo");
    await user.click(await screen.findByRole("checkbox", { name: "Rice" }));
    await user.type(
      screen.getByRole("textbox", { name: "Search SKU, name, or barcode" }),
      "Oil"
    );
    await user.click(screen.getByRole("checkbox", { name: "Oil" }));
    await user.click(
      screen.getByRole("button", { name: "Save restaurant items" })
    );
    await screen.findByText("Restaurant items saved.");
    expect(JSON.parse(String(mutations[1].init.body))).toEqual({
      itemIds: ["rice", "oil"],
      expectedItemIds: [],
    });
    await choose("Restaurant", "F2 · Other restaurant");
    await user.click(await screen.findByRole("checkbox", { name: "Rice" }));
    await user.click(
      screen.getByRole("button", { name: "Save restaurant items" })
    );
    await waitFor(() => expect(mutations).toHaveLength(3));
    expect(mutations[2].path).toBe(
      "/api/v1/admin/item-setup/restaurants/other/items"
    );
    expect(
      records.find(entry => entry.id === "rice")?.branchItems
    ).toHaveLength(2);
  });

  test("shows costs per base unit and can filter and page purchases from a former supplier", async () => {
    const user = userEvent.setup();
    renderSetup();
    await screen.findByText("Rice");
    await user.click(screen.getByRole("tab", { name: "Item suppliers" }));
    await choose("Item", "RICE · Rice");
    const comparison = await screen.findByRole("table", { name: "Purchase cost comparison" });
    expect(within(comparison).getByText("11.00")).toBeTruthy();
    expect(within(comparison).getByText("10.25")).toBeTruthy();
    expect(screen.getByText("Cost per base unit (KG)")).toBeTruthy();
    const history = screen.getByRole("table", { name: "Item purchase history" });
    expect(within(history).getByText("110.00")).toBeTruthy();
    expect(within(history).getByText("BOX")).toBeTruthy();
    await choose("Filter history by supplier", "S3 · Former supplier");
    await screen.findByText("INVOICE-1");
    await user.click(screen.getByRole("button", { name: /^Next$/ }));
    await screen.findByText("INVOICE-2");
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/admin/item-setup/items/rice/purchase-history?page=2&supplierId=former",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  test("pastes a batch of historical purchases, then refreshes the comparison and marks each opening record", async () => {
    const user = userEvent.setup();
    renderSetup();
    await screen.findByText("Rice");
    await user.click(screen.getByRole("tab", { name: "Item suppliers" }));
    await choose("Item", "RICE · Rice");
    await user.click(await screen.findByRole("button", { name: "Enter opening purchases" }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByText("Paste from Excel", { selector: "summary" }));
    const paste = dialog.getByRole("textbox", { name: "Paste from Excel" });
    fireEvent.change(paste, { target: { value: "UNKNOWN\tKG\t2025-11-01\t2\t25" } });
    await user.click(dialog.getByRole("button", { name: "Add rows for review" }));
    expect(dialog.getByRole("alert").textContent).toMatch(/pasted row 1/);
    expect(mutations).toHaveLength(0);
    fireEvent.change(paste, { target: { value: "S1\tKG\t2025-11-01\t٢٫٥\t١١\tOPENING-1\nS3\tBOX\t2025-11-17\t2\t110\tOPENING-2" } });
    await user.click(dialog.getByRole("button", { name: "Add rows for review" }));
    expect(dialog.getByText("Purchase 2")).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Save opening purchases" }));
    await screen.findByText("Opening purchases saved.");
    expect(mutations).toHaveLength(1);
    expect(mutations[0].path).toBe("/api/v1/admin/item-setup/items/rice/purchase-history/opening");
    expect(mutations[0].init.headers).toMatchObject({ "X-CSRF-Token": "test-csrf" });
    expect(JSON.parse(String(mutations[0].init.body))).toEqual({ purchases: [
      { operationId: expect.any(String), supplierId: "supplier", itemUnitId: "rice-unit", purchasedOn: "2025-11-01", quantity: "2.5", unitCost: "11", invoiceReference: "OPENING-1" },
      { operationId: expect.any(String), supplierId: "former", itemUnitId: "rice-box", purchasedOn: "2025-11-17", quantity: "2", unitCost: "110", invoiceReference: "OPENING-2" },
    ] });
    const history = await screen.findByRole("table", { name: "Item purchase history" });
    expect(within(history).getAllByText("Opening history")).toHaveLength(2);
    expect(within(history).getByText("Warehouse purchase")).toBeTruthy();
  });

  test("reuses the same opening purchase reference when the save response is uncertain", async () => {
    const user = userEvent.setup();
    renderSetup();
    await screen.findByText("Rice");
    await user.click(screen.getByRole("tab", { name: "Item suppliers" }));
    await choose("Item", "RICE · Rice");
    await user.click(await screen.findByRole("button", { name: "Enter opening purchases" }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("combobox", { name: "Supplier" }));
    await user.click(await screen.findByRole("option", { name: "S1 · Food supplier" }));
    await user.type(dialog.getByRole("textbox", { name: "Quantity" }), "1");
    await user.type(dialog.getByRole("textbox", { name: "Unit cost (SAR)" }), "11");
    fireEvent.change(dialog.getByLabelText(/^Purchase date/), { target: { value: "2025-11-01" } });
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    let firstPayload: RequestInit["body"];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/purchase-history/opening") && !firstPayload) {
        firstPayload = init?.body;
        return json({ message: "Uncertain save" }, 503);
      }
      return normalFetch(input, init);
    });
    const form = dialog.getByRole("button", { name: "Save opening purchases" }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await dialog.findByText(/The save could not be confirmed/);
    expect(mutations).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    await screen.findByText("Opening purchases saved.");
    expect(mutations[0].init.body).toBe(firstPayload);
  });

  test("opens imported purchase history directly from an inactive item without requiring unit setup", async () => {
    records[0].status = "inactive";
    records[0].itemUnits = [];
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/rice/purchase-history?")) return json({
        unitCode: "", openingSuppliers: [], units: [], historicalPrices: [],
        suppliers: [{ id: supplier.id, code: supplier.supplierCode, name: supplier.supplierName,
          lastCost: null, averageCost: null, lastPurchasedAt: null }],
        purchases: [{ id: "historical-line", source: "historical", supplierId: supplier.id,
          supplierCode: supplier.supplierCode, supplierName: supplier.supplierName,
          quantity: "6", unitCode: "LTR", unitCost: "16.5217", purchasedOn: "2026-11-25",
          invoiceReference: null, documentNumber: "P04290", documentId: "historical-doc",
          sourceUrl: null, sourceRow: 8344, taxLabel: "ضريبة مشتريات غير شاملة" }],
        page: 1, pageSize: 20, total: 1,
      });
      return originalFetch(input, init);
    });
    const user = userEvent.setup();
    renderSetup();
    const row = await screen.findByRole("row", { name: /RICE.*Rice/ });
    await user.click(within(row).getByRole("button", { name: "Item purchase history" }));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByRole("heading", { name: "Item purchase history · Rice" });
    await dialog.findByText("16.5217");
    expect(dialog.getByText("LTR")).toBeTruthy();
    expect(dialog.getByText("2026-11-25")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Enter opening purchases" })).toBeNull();
    expect(mutations).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("disables mutations when the connection is lost", async () => {
    const user = userEvent.setup();
    const view = renderSetup();
    await screen.findByText("Rice");
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ItemSetupWorkspace online={false} />
      </I18nextProvider>
    );
    expect(
      (screen.getByRole("button", { name: "Create item" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    await user.click(screen.getByRole("tab", { name: "Restaurant items" }));
    expect(
      (
        screen.getByRole("combobox", { name: "Restaurant" }) as HTMLElement
      ).hasAttribute("disabled")
    ).toBe(true);
    expect(mutations).toHaveLength(0);
  });

  test("requests sign-in without posting the supplier when authentication expires before saving", async () => {
    const user = userEvent.setup();
    renderSetup();
    await screen.findByText("Rice");
    await user.click(screen.getByRole("tab", { name: "Item suppliers" }));
    await choose("Item", "SALT · Salt");
    await choose("Linked suppliers", "S1 · Food supplier");
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input).endsWith("/auth/csrf")
        ? Promise.resolve(json({ message: "Authentication is required." }, 401))
        : normalFetch(input, init)
    );
    const dispatch = vi.spyOn(window, "dispatchEvent");
    await user.click(screen.getByRole("button", { name: "Save item suppliers" }));
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: SESSION_EXPIRED_EVENT })));
    expect(mutations).toHaveLength(0);
  });
});

test("reuses an earlier item page and searches all pages with Arabic digits", async () => {
  const user = userEvent.setup();
  records = Array.from({ length: 31 }, (_, i) => item("code" + i, "Product " + i));
  renderSetup();
  await screen.findByText("Product 0");
  expect(screen.queryByText("Product 15")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Go to page 2" }));
  await screen.findByText("Product 15");
  const calls = () => vi.mocked(fetch).mock.calls.map(entry => String(entry[0])).filter(url => url.includes("/items?"));
  expect(calls()).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Go to page 1" }));
  await screen.findByText("Product 0");
  expect(calls()).toHaveLength(2);
  await user.type(screen.getByRole("textbox", { name: "Search SKU, name, or barcode" }), "٣٠");
  await screen.findByText("Product 30");
  expect(calls().at(-1)).toContain("page=1&pageSize=15&search=30");
  expect(calls()).toHaveLength(3);
});

test("keeps existing links outside the visible page when saving a restaurant", async () => {
  const user = userEvent.setup();
  records = Array.from({ length: 31 }, (_, i) => item("code" + i, "Product " + i));
  records[30]!.branchItems.push({ branchId: "foodzo", status: "active" });
  renderSetup();
  await screen.findByText("Product 0");
  await user.click(screen.getByRole("tab", { name: "Restaurant items" }));
  await choose("Restaurant", "F1 · Foodzo");
  await user.click(await screen.findByRole("checkbox", { name: "Product 0" }));
  await user.click(screen.getByRole("button", { name: "Go to page 2" }));
  await user.click(await screen.findByRole("checkbox", { name: "Product 15" }));
  await user.click(screen.getByRole("button", { name: "Save restaurant items" }));
  await screen.findByText("Restaurant items saved.");
  expect(JSON.parse(String(mutations[0]!.init.body))).toEqual({
    itemIds: ["code30", "code0", "code15"], expectedItemIds: ["code30"],
  });
});
