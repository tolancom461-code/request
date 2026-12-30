import { I18nextProvider } from "react-i18next";
import { act, renderHook, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../i18n";
import { CartSignOutDialog } from "../cart-sign-out";
import { cartKey, useCartSync } from "./cart-sync";
import { PosCategories, PosSettingsDialog } from "./pos";
import { localPage } from "./branch-workspace";
import { ACCESS_KEY, branchAccess, offlineWindow, cachePhotos, photoKey, scopeKey, saveSnapshot, missingPhotos, usableBaseline } from "../branch-cache";
import { RequisitionPage } from "./requisition";

const branch = { id: "branch-dom", code: "BR-DOM", nameAr: "فرع الاختبار", nameEn: "DOM Branch", nameUr: "آزمائشی برانچ" };
const pos = {
  revision: 3, logoDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  popularCount: 1,
  categories: [
    { id: "category-dom", code: "CAT-10", nameAr: "مكونات التحضير", nameEn: "Ingredients", nameUr: "پکانے کے اجزا", itemCount: 1 },
    { id: "category-other", code: "CAT-04", nameAr: "المشروبات", nameEn: "Drinks", nameUr: "مشروبات", itemCount: 3 },
  ],
};
const initialRequest = {
  id: "request-dom", requestNumber: "DOM-REQ-001", branch, status: "draft" as const, rowVersion: 7, submittedAt: null,
  items: [{ id: "line-dom", branchItemId: "branch-item-dom", itemId: "item-dom", item: { nameAr: "أرز", nameEn: "Rice", nameUr: "چاول" }, sku: "SKU-DOM", itemUnitId: "unit-piece", unit: { code: "PCS", nameAr: "قطعة", nameEn: "Piece" }, requestedQuantity: "1", lineStatus: "active" as const, addedAfterFirstSubmission: false }],
};
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, status }); }

describe("P-FR-001 rendered Cart Edit harness", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/requisition/branches") return json([branch]);
      if (path.endsWith("/categories?view=pos") || path.endsWith("/admin/branches/branch-dom/pos")) return json(pos);
      if (path.includes("/api/v1/requisition/branches/branch-dom/") && path.includes("/items?")) return json({ data: [{ branchItemId: "branch-item-dom", sku: "SKU-DOM", nameAr: "أرز", nameEn: "Rice", nameUr: "چاول", categoryId: "category-dom", imageAvailable: false, imageUrl: null, baseUnit: { code: "PCS", nameAr: "قطعة", nameEn: "Piece" } }], total: 1, page: 1, pageSize: 10 });
      if (path.includes("/api/v1/auth/csrf")) return json({ csrfToken: "csrf-dom-cart" });
      if (path.endsWith("/api/v1/requisitions") && init?.method === "POST") return json({ ...initialRequest, firstLineSaved: true });
      if (path.includes("/api/v1/requisition/branch-items/branch-item-dom/units")) return json([{ id: "unit-piece", code: "PCS", nameAr: "قطعة", nameEn: "Piece", isBaseUnit: true }, { id: "unit-box", code: "BOX", nameAr: "صندوق", nameEn: "Box", isBaseUnit: false }]);
      if (path.includes("/api/v1/requisitions/request-dom/items/line-dom") && init?.method === "PATCH") return json({ ...initialRequest, rowVersion: 8, items: [{ ...initialRequest.items[0], itemUnitId: "unit-box", unit: { code: "BOX", nameAr: "صندوق", nameEn: "Box" }, requestedQuantity: "2" }] });
      return json({ data: [], total: 0, page: 1, pageSize: 30 });
    }));
  });

  test.each([false, true])("offline submission closes only on local save, then syncs once (storage failure %s)", async storageFailure => {
    const actor = "offline-confirm";
    const key = cartKey(actor, branch.id);
    const user = userEvent.setup();
    const page = (online: boolean) => <I18nextProvider i18n={i18n}>
      <RequisitionPage branchMode actor={actor} online={online} expectedBranch={branch.id} />
    </I18nextProvider>;
    vi.mocked(fetch).mockResolvedValueOnce(json({actor, username:"test",
      catalog:{branch, items:[], pos, popular:[], draft:initialRequest}}));
    const {rerender} = render(page(true));
    try {
      const cart = await screen.findByRole("button", {name: /^Cart/});
      await waitFor(() => expect(cart).toHaveProperty("disabled", false));
      rerender(page(false));
      vi.mocked(fetch).mockClear();
      await user.click(cart);
      await user.click(await screen.findByRole("button", {name:i18n.t("submit")}));
      const dialog = await screen.findByRole("dialog", {name:i18n.t("confirmSubmit")});
      if (storageFailure) {
        const set = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(function(this: Storage, k, v) {
          if (k === key) throw new DOMException("Full", "QuotaExceededError");
          return set.call(this, k, v);
        });
      }
      await user.click(within(dialog).getByRole("button", {name:i18n.t("submit")}));
      if (storageFailure) {
        const review = within(await screen.findByRole("dialog", {name:/DOM-REQ-001/}));
        expect(await review.findByText(i18n.t("cartStorage"))).toBeTruthy();
        expect(review.queryByText(i18n.t("submitSavedLocally"))).toBeNull();
        expect(review.queryByRole("progressbar")).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByText(i18n.t("submitWaiting"))).toBeTruthy();
      expect(screen.getByText(i18n.t("submitSavedLocally"))).toBeTruthy();
      const saved = localStorage.getItem(key);
      expect(JSON.parse(saved!).submitKey).toBeTruthy();
      await user.click(cart);
      const review = within(await screen.findByRole("dialog"));
      expect(review.getByText("Rice")).toBeTruthy();
      expect(review.queryByRole("progressbar")).toBeNull();
      expect(review.queryByRole("button", {name:i18n.t("submit")})).toBeNull();
      expect(localStorage.getItem(key)).toBe(saved);
      expect(fetch).not.toHaveBeenCalled();
      const original = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (String(input).endsWith("/requisition/offline")) return json({actor, username:"test",
          catalog:{branch, items:[], pos, popular:[], draft:initialRequest}});
        if (String(input).endsWith("/request-dom/submit")) return json({...initialRequest, status:"pending_approval", rowVersion:8});
        return original(input, init);
      });
      rerender(page(true));
      await screen.findByText("Pending approval");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(localStorage.getItem(key)).toBeNull();
      expect(vi.mocked(fetch).mock.calls.filter(([path]) => String(path).endsWith("/request-dom/submit"))).toHaveLength(1);
    } finally {
      localStorage.removeItem(key);
      localStorage.removeItem(ACCESS_KEY);
    }
  });

  test("reopens cached WebP photos without a controller or network, and reports missing images", async () => {
    const actor = "photo-worker", scope = scopeKey(actor, branch.id);
    const remote = "https://images.example.test/items/abc/webp-v1/abc-pos.webp?signature=temporary";
    const item = { branchItemId:"photo", sku:"OFFLINE", nameAr:"أرز",nameEn:"Rice",nameUr:"چاول",barcode:null,
      units:[{ ...initialRequest.items[0]!.unit, id:"unit-piece", isBaseUnit:true }],
      categoryId:"category-dom",imageAvailable:true,imageUrl:remote,localImage:photoKey(scope,remote),baseUnit:null };
    const other = {...item,branchItemId:"missing",sku:"SECOND",imageUrl:remote.replace("abc-pos","def-pos"),
      localImage:photoKey(scope,remote.replace("abc-pos","def-pos"))};
    const catalog = {branch,items:[item,other],pos,popular:[],draft:null,cursor:"saved"};
    const copies = new Map<string,Response>();
    vi.stubGlobal("caches",{open:async()=>({
      keys:async()=>[...copies.keys()].map(path=>({url:location.origin+path})),
      match:async(path:string)=>copies.get(path)?.clone(),
      put:async(path:string,photo:Response)=>copies.set(path,photo)
    })});
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap",bitmap);
    const create = vi.fn(()=>"blob:local-webp");
    Object.defineProperty(URL,"createObjectURL",{configurable:true,writable:true,value:create});
    Object.defineProperty(URL,"revokeObjectURL",{configurable:true,writable:true,value:vi.fn()});
    try {
      const photo = () => new Response("image-data",{headers:{"Content-Type":"image/webp"}});
      vi.mocked(fetch).mockResolvedValueOnce(photo()).mockResolvedValueOnce(new Response(null,{status:503}));
      await saveSnapshot(actor,catalog);
      expect(await cachePhotos(scope,catalog.items,new AbortController().signal)).toBe(1);
      expect(await usableBaseline(catalog)).toBeUndefined();
      expect(bitmap).not.toHaveBeenCalled();
      localStorage.setItem(ACCESS_KEY,JSON.stringify({actor,branchId:branch.id,username:"worker",expires:Date.now()+60000}));
      vi.mocked(fetch).mockClear().mockRejectedValue(new Error("offline"));
      const view = render(<I18nextProvider i18n={i18n}>
        <RequisitionPage online={false} branchMode actor={actor} expectedBranch={branch.id}/>
      </I18nextProvider>);
      await screen.findByText(i18n.t("cachePhotos"));
      await waitFor(()=>expect(view.container.querySelector(".pos-photo img")?.getAttribute("src")).toBe("blob:local-webp"));
      const user = userEvent.setup();
      await user.click(view.container.querySelector<HTMLImageElement>(".pos-photo img")!);
      const dialog = within(await screen.findByRole("dialog"));
      await waitFor(() => expect(dialog.getByRole("img", {name:"Rice"}).getAttribute("src")).toBe("blob:local-webp"));
      await user.click(dialog.getByRole("button", {name:"Increase quantity"}));
      expect(dialog.getByRole("button", {name:"Quantity"}).textContent).toBe("2");
      await user.click(dialog.getByRole("button", {name:"Add to cart"}));
      await user.click(await screen.findByRole("button", {name:/^Cart/}));
      const review = within(await screen.findByRole("dialog"));
      await waitFor(() => expect(review.getByRole("img", {name:"Rice"}).getAttribute("src")).toBe("blob:local-webp"));
      expect(review.getByText("OFFLINE")).toBeTruthy();
      expect(localStorage.getItem(cartKey(actor, branch.id))).not.toContain("blob:");
      expect(fetch).not.toHaveBeenCalled();
      view.unmount();
      vi.mocked(fetch).mockResolvedValueOnce(photo());
      expect(await cachePhotos(scope,catalog.items,new AbortController().signal)).toBe(0);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await missingPhotos(catalog.items)).toBe(0);
      expect(await usableBaseline(catalog)).toBe(catalog);
    } finally {
      localStorage.removeItem(cartKey(actor, branch.id));
      localStorage.removeItem(ACCESS_KEY);
      vi.unstubAllGlobals();
    }
  });

  test("uses one catalog for category paging and partial multilingual searches even offline", async () => {
    const units = [{ id: "unit-piece", code: "PCS", nameAr: "قطعة", nameEn: "Piece", isBaseUnit: true }];
    const items = Array.from({length: 20}, (_, i) => ({
      branchItemId: "id" + i, sku: "SKU-" + i, nameAr: "أرز", nameEn: "Rice " + i, nameUr: "چاول",
      barcode: "725" + i, units, categoryId: i === 19 ? "category-dom" : "category-other",
      imageUrl: null, imageAvailable: false, baseUnit: units[0]!,
    }));
    const catalog = { branch, items, pos, popular: ["id2"], draft: null };
    expect(localPage(catalog, "all", "", "ar", 1, 18).data[0]?.sku).toBe("SKU-19");
    expect(localPage(catalog, "all", "", "ur", 2, 18).data).toHaveLength(2);
    expect(localPage(catalog, "popular", "", "en", 1, 18).data[0]?.sku).toBe("SKU-2");
    expect(localPage(catalog, "all", "چاو", "ar", 1, 18).total).toBe(20);
    expect(localPage(catalog, "all", "٧٢٥١٩", "ar", 1, 18).total).toBe(1);
    vi.mocked(fetch).mockResolvedValueOnce(json({ actor: "scope", username: "test", catalog }));
    const page = (online: boolean) => <I18nextProvider i18n={i18n}><RequisitionPage branchMode actor="scope" workspaceScope={"a".repeat(64)} online={online}/></I18nextProvider>;
    const {rerender} = render(page(true));
    const user = userEvent.setup();
    await screen.findByText("Rice 19");
    await waitFor(()=>expect(branchAccess()?.workspaceScope).toBe("a".repeat(64)));
    rerender(page(false));
    await user.click(within(document.querySelector<HTMLElement>(".pos-filters")!).getByRole("button", { name: /Ingredients.*1/ }));
    expect(screen.queryByText("Rice 2")).toBeNull();
    await user.type(screen.getByRole("textbox", {name: "Search SKU or name"}), "٧٢٥١٨");
    expect(screen.getByText("Rice 18")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("blocks a different branch on refresh before mounting the cart", async () => {
    const ended = vi.fn();
    window.addEventListener("restaurant:session-expired", ended);
    try {
      vi.mocked(fetch).mockResolvedValueOnce(json({actor:"worker", username:"test",
        catalog:{branch, items:[], pos, popular:[], draft:initialRequest}}));
      render(<I18nextProvider i18n={i18n}><RequisitionPage online branchMode actor="worker" expectedBranch="another-branch" /></I18nextProvider>);
      await waitFor(() => expect(ended).toHaveBeenCalledOnce());
      expect(screen.queryByText("DOM Branch")).toBeNull();
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("restaurant:session-expired", ended); }
  });

  test("expires offline access and rejects an invalid future grant", () => {
    const grant = (expires: number) => localStorage.setItem(ACCESS_KEY, JSON.stringify({
      actor: "worker", branchId: branch.id, username: "test", expires,
    }));
    grant(Date.now() + 60000);
    expect(branchAccess()?.actor).toBe("worker");
    grant(Date.now() - 1);
    expect(branchAccess()).toBeNull();
    grant(Date.now() + offlineWindow * 2);
    expect(branchAccess()).toBeNull();
    localStorage.removeItem(ACCESS_KEY);
  });

  test("queues submit after edits, survives reopen and reuses the submission key after a lost reply", async () => {
    const line = initialRequest.items[0]!;
    const send = vi.fn(async (path: string, _method: string, _body: unknown, _key: string) => {
      if (path.endsWith("/cart-submit")) throw Object.assign(new Error("Previous server"), {status:404});
      if (path.endsWith("/submit")) {
        if (send.mock.calls.length === 3) throw new TypeError("lost reply");
        return { ...initialRequest, rowVersion: 9, status: "pending_approval" as const };
      }
      return { ...initialRequest, rowVersion: 8 };
    });
    const mount = (online: boolean) => renderHook(() => useCartSync("queue", online, send, true));
    const first = mount(false);
    act(() => {
      const cart = first.result.current;
      cart.restore(branch, initialRequest);
      cart.enqueue(branch, "edit", { ...line, requestedQuantity: "5" });
      expect(cart.queueSubmit()).toBe(true);
      expect(cart.queueSubmit()).toBe(false);
      expect(cart.enqueue(branch, "remove", line)).toBe(false);
    });
    expect(send).not.toHaveBeenCalled();
    first.unmount();
    const second = mount(true);
    act(() => second.result.current.restore(branch));
    await waitFor(() => expect(second.result.current.transient).toBe(true));
    expect(send.mock.calls[0]?.[0]).toMatch(/cart-submit$/);
    expect(send.mock.calls[2]?.[2]).toEqual({expectedRowVersion: 8});
    second.unmount();
    const third = mount(true);
    act(() => third.result.current.restore(branch));
    await waitFor(() => expect(third.result.current.submitted?.status).toBe("pending_approval"));
    expect(send.mock.calls[0]?.[3]).toBe(send.mock.calls[2]?.[3]);
    expect(send.mock.calls[2]?.[3]).toBe(send.mock.calls[3]?.[3]);
    expect(third.result.current.pending).toBe(0);
    expect(localStorage.getItem(cartKey("queue", branch.id))).toBeNull();
  });

  test("retains an unconfirmed combined handoff and accepts a replay after manager review", async () => {
    const send = vi.fn(async (_path: string, _method: string, _body: unknown, key: string) => ({
      ...initialRequest, rowVersion: 10, status: "returned" as const,
      submissionKey: send.mock.calls.length === 1 ? "unrelated" : key,
    }));
    const {result, rerender} = renderHook((online: boolean) => useCartSync("late", online, send, true), { initialProps: false });
    act(() => {
      result.current.restore(branch, initialRequest);
      result.current.enqueue(branch, "edit", { ...initialRequest.items[0]!, requestedQuantity:"4" });
      result.current.queueSubmit();
    });
    rerender(true);
    await waitFor(() => expect(result.current.transient).toBe(true));
    expect(localStorage.getItem(cartKey("late", branch.id))).toBeTruthy();
    act(() => result.current.retryNow());
    await waitFor(() => expect(result.current.submitted?.status).toBe("returned"));
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(localStorage.getItem(cartKey("late", branch.id))).toBeNull();
  });

  test("does not auto-submit an unseen server draft from another device", async () => {
    const send = vi.fn(async () => ({...initialRequest, firstLineSaved: false}));
    const { result } = renderHook(() => useCartSync("other-device", true, send, true));
    act(() => {
      result.current.restore(branch);
      result.current.enqueue(branch, "add", initialRequest.items[0]!);
      result.current.queueSubmit();
    });
    await waitFor(() => expect(result.current.failure?.status).toBe(409));
    expect(send).toHaveBeenCalledTimes(1);
    const read = vi.fn(async () => initialRequest);
    await act(async () => result.current.discard(read));
    expect(read).toHaveBeenCalledWith(initialRequest.id);
    expect(result.current.request?.id).toBe(initialRequest.id);
    expect(result.current.submitting).toBe(false);
  });

  test("moves both logos and branch name into the drawer without duplicating them", async () => {
    const host = document.createElement("aside");
    const { container, unmount } = render(<I18nextProvider i18n={i18n}><RequisitionPage online sidebarTarget={host} /></I18nextProvider>);
    await waitFor(() => expect(host.querySelector(".pos-branch img")?.getAttribute("src")).toBe(pos.logoDataUrl));
    expect(host.textContent).toContain("DOM Branch");
    expect(host.querySelectorAll(".pos-banner img")).toHaveLength(2);
    expect(container.querySelector(".pos-banner")).toBeNull();
    expect(host.querySelector(".pos-filters")).toBeNull();
    expect(container.querySelector(".pos-layout > .pos-filters + .pos-content")).toBeTruthy();
    unmount();
    expect(host.childElementCount).toBe(0);
  });

  test("displays the branch and scoped counts, and searches across categories after browsing", async () => {
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    expect(await screen.findByText("DOM Branch")).toBeTruthy();
    expect(await screen.findByRole("button", { name: /All categories.*4/i })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Most requested.*1/ }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes("popular=1"))).toBe(true));
    await user.click(screen.getByRole("button", { name: /Ingredients.*1/ }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes("/categories/category-dom/items?"))).toBe(true));
    await user.type(screen.getByRole("textbox", { name: "Search SKU or name" }), "٣");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes("branch-dom/items?") && String(path).includes("search=3"))).toBe(true));
  });

  test.each(["ar", "en", "ur"] as const)("keeps the branch order and active category through collapse and search in %s", async locale => {
    await i18n.changeLanguage(locale);
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    const nav = within(await screen.findByRole("navigation", { name: i18n.t("categories") }));
    const toggle = nav.getByRole("button", { name: i18n.t("posCollapse") });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const grid = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    const names = pos.categories.map(c => locale === "ar" ? c.nameAr : locale === "ur" ? c.nameUr : c.nameEn);
    const buttons = within(grid).getAllByRole("button");
    expect(buttons.map(button => button.querySelector("bdi")?.textContent)).toEqual([
      i18n.t("allCategories"), i18n.t("posPopular"), ...names,
    ]);
    await user.click(buttons[3]!);
    expect(buttons[3]!.getAttribute("aria-pressed")).toBe("true");
    expect(grid.hidden).toBe(false);
    await user.click(toggle);
    expect(grid.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(grid.closest("nav")?.dataset.slim).toBe("true");
    expect(within(grid).getAllByRole("button")).toHaveLength(4);
    expect(buttons[3]!.getAttribute("aria-label")).toBe(names[1] + " 3");
    await user.click(buttons[2]!);
    expect(buttons[2]!.getAttribute("aria-pressed")).toBe("true");
    await user.click(nav.getByRole("button", { name: i18n.t("posExpand") }));
    expect(grid.hidden).toBe(false);
    expect(buttons[2]!.getAttribute("aria-pressed")).toBe("true");
    await user.type(screen.getByRole("textbox", { name: i18n.t("searchCatalog") }), "3");
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[3]!.getAttribute("aria-pressed")).toBe("false");
  });

  test.each([["ar", branch.nameAr], ["en", branch.nameEn], ["ur", branch.nameUr]])("shows the assigned branch in %s", async (locale, label) => {
    await i18n.changeLanguage(locale);
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    expect(await screen.findByText(label)).toBeTruthy();
  });

  test("sends the unchanged original logo bytes even if the file is named JPEG instead of PNG", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    const decode = vi.fn().mockResolvedValue(undefined);
    const previous = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");
    Object.defineProperty(HTMLImageElement.prototype,"decode",{configurable:true, value:decode});
    try {
      render(<PosSettingsDialog branchId={branch.id} name="DOM Branch" online save={save} close={vi.fn()} />);
      const input = await screen.findByLabelText(i18n.t("posUpload"));
      const bytes = Uint8Array.from(atob(pos.logoDataUrl.split(",")[1]!), x=>x.charCodeAt(0));
      await user.upload(input,new File([bytes],"logo.jpg",{type:"image/jpeg"}));
      await waitFor(()=>expect(decode).toHaveBeenCalled());
      await user.click(screen.getByText(i18n.t("save")));
      expect(save).toHaveBeenCalledWith({revision:3,categoryOrder:["category-dom","category-other"],
        logoDataUrl:null,logoUpload:pos.logoDataUrl.split(",")[1]});
    } finally {
      if (previous) Object.defineProperty(HTMLImageElement.prototype,"decode",previous);
      else Reflect.deleteProperty(HTMLImageElement.prototype,"decode");
    }
  });
  test("renders Urdu category labels and saves reordered categories with explicit logo removal", async () => {
    await i18n.changeLanguage("ur");
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    render(<I18nextProvider i18n={i18n}><PosSettingsDialog branchId={branch.id} name="DOM Branch" online save={save} close={vi.fn()} /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /اوپر کریں مشروبات/ }));
    await user.click(screen.getByText(i18n.t("posRemove")));
    await user.click(screen.getByText(i18n.t("save")));
    expect(save).toHaveBeenCalledWith({ revision: 3, categoryOrder: ["category-other", "category-dom"], logoDataUrl: null });
  });

  test("does not allocate a draft number on cancel and adds the first line exactly once on save", async () => {
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes()).toHaveLength(0);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    await user.click(await screen.findByRole("button", { name: "Add to cart" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.[0]).toBe("/api/v1/requisitions");
  });

  test("steps once per press, keeps the device keyboard closed and saves fractional quantities", async () => {
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    const dialog = within(await screen.findByRole("dialog"));
    const button = (name: string) => dialog.getByRole("button", { name });
    const quantity = button("Quantity");
    const plus = button("Increase quantity");
    const minus = button("Decrease quantity");
    expect(quantity.textContent).toBe("1");
    expect(minus).toHaveProperty("disabled", true);
    await user.pointer({ keys: "[MouseLeft>]", target: plus });
    await new Promise(resolve => setTimeout(resolve, 750));
    expect(quantity.textContent).toBe("1");
    await user.pointer("[/MouseLeft]");
    expect(quantity.textContent).toBe("2");
    await user.click(plus);
    await user.click(plus);
    expect(quantity.textContent).toBe("4");
    await user.click(minus);
    expect(quantity.textContent).toBe("3");
    await user.click(quantity);
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(dialog.queryByRole("spinbutton")).toBeNull();
    for (const digit of ["2", ".", "4", "Delete last digit", "5"]) await user.click(button(digit));
    expect(quantity.textContent).toBe("2.5");
    await user.click(plus);
    expect(quantity.textContent).toBe("3.5");
    await user.click(minus);
    await user.click(button("Add to cart"));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/requisitions", expect.objectContaining({
      method: "POST", body: JSON.stringify({ branchId: branch.id, firstLine: { branchItemId: "branch-item-dom", itemUnitId: "unit-piece", requestedQuantity: "2.5" } }),
    })));
  });

  test.each(["ar", "ur"])("handles localized digits, valid limits and exact steps in %s", async locale => {
    await i18n.changeLanguage(locale);
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /SKU-DOM/ }));
    const dialog = within(await screen.findByRole("dialog"));
    const button = (key: string) => dialog.getByRole("button", {name: i18n.t(key)});
    const quantity = button("quantity");
    await user.keyboard("٠");
    expect(button("addToCart")).toHaveProperty("disabled", true);
    await user.keyboard("٫۵");
    expect(quantity.textContent).toBe("0.5");
    expect(button("qtyMinus")).toHaveProperty("disabled", true);
    await user.click(button("qtyPlus"));
    expect(quantity.textContent).toBe("1.5");
    await user.keyboard("999999999999.000001");
    expect(button("qtyPlus")).toHaveProperty("disabled", true);
    await user.click(button("qtyMinus"));
    expect(quantity.textContent).toBe("999999999998.000001");
  });

  test("edits a draft cart line through the real CSRF-protected PATCH contract", async () => {
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    await user.click(await screen.findByRole("button", { name: "Add to cart" }));
    await user.click(await screen.findByRole("button", { name: /^Cart/ }));
    await user.click(await screen.findByRole("button", { name: /Edit Rice/ }));
    const quantity = await screen.findByRole("button", { name: "Quantity" });
    await user.click(quantity);
    await user.keyboard("0.0000001");
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    expect(quantity.getAttribute("aria-invalid")).toBe("true");
    await user.click(quantity);
    await user.keyboard("2");
    await user.click(screen.getByRole("combobox", { name: "Unit" }));
    await user.click(await screen.findByRole("option", { name: /BOX.*Box/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const patch = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([path, init]) => String(path).includes("/api/v1/requisitions/request-dom/items/line-dom") && init?.method === "PATCH");
      expect(patch).toBeTruthy();
      expect((patch?.[1] as RequestInit).headers).toMatchObject({ "X-CSRF-Token": "csrf-dom-cart" });
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({ branchItemId: "branch-item-dom", itemUnitId: "unit-box", requestedQuantity: "2", expectedRowVersion: 7 });
    });
    expect(await screen.findByText("Box")).toBeTruthy();
  });

  test("chooses the base unit even when an alternative is returned first", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      return String(input).endsWith("/units") ? json((await response.json()).reverse()) : response;
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    expect((await screen.findByRole("combobox", { name: "Unit" })).textContent).toContain("PCS");
  });

  test.each(["returned", "rejected"] as const)("shows the current %s reason in the employee cart", async status => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const previous = { ...initialRequest, status, activeLineCount: 1 };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/requisitions?")) return json({ data: [previous], total: 1 });
      if (String(input).endsWith("/requisitions/request-dom")) return json({ ...previous, decisionReason: "Verify quantity" });
      return original(input, init);
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: "My requests" }));
    await user.click(await screen.findByRole("button", { name: "Open" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Verify quantity")).toBeTruthy();
    expect(dialog.getByText(status === "returned" ? "Reason for return" : "Reason for rejection")).toBeTruthy();
  });

  test("restores remote cart images by link in one batch and tolerates a missing photo", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const items = ["oil","milk","missing"].map(id => ({...initialRequest.items[0]!, id, branchItemId:id,
      item:{...initialRequest.items[0]!.item,nameEn:id}}));
    const draft = {...initialRequest, activeLineCount:items.length, items};
    vi.mocked(fetch).mockImplementation(async (input,init) => {
      if (String(input).includes("/requisitions?")) return json({data:[draft],total:1});
      if (String(input).endsWith("/requisitions/request-dom")) return json(draft);
      if (String(input).includes("/cart-images?")) return json([
        {branchItemId:"milk",imageUrl:"/milk.webp"}, {branchItemId:"oil",imageUrl:"/oil.webp"},
      ]);
      return original(input,init);
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", {name:"My requests"}));
    await user.click(await screen.findByRole("button", {name:"Open"}));
    const review = within(await screen.findByRole("dialog"));
    expect((await review.findByRole("img",{name:"oil"})).getAttribute("src")).toBe("/oil.webp");
    expect(review.getByRole("img",{name:"milk"}).getAttribute("src")).toBe("/milk.webp");
    expect(review.getByRole("button",{name:"Edit missing"})).toHaveProperty("disabled",false);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/cart-images?"))).toHaveLength(1);
  });

  test("keeps the submission confirmation visible but clears the editable cart", async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith("/request-dom/submit")
      ? json({ ...initialRequest, status: "pending_approval", rowVersion: 8 }) : original(input, init));
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", {name: /Rice.*SKU-DOM/}));
    await user.click(await screen.findByRole("button", {name: "Add to cart"}));
    await user.click(await screen.findByRole("button", {name: /^Cart/}));
    await user.click(await screen.findByRole("button", {name: "Submit for approval"}));
    const confirmation = await screen.findByRole("dialog", {name: i18n.t("confirmSubmit")});
    await user.click(within(confirmation).getByRole("button", {name: i18n.t("submit")}));
    await screen.findByText("Pending approval");
    await user.click(await screen.findByRole("button", {name: "Close"}));
    expect(await screen.findByRole("button", {name: /^Cart/})).toHaveProperty("disabled", true);
  });

  test.each([true, false])("completed history never takes over the cart (has draft %s)", async hasDraft => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const prior = { ...initialRequest, id: "prior", requestNumber: "DONE-1", status: "completed", activeLineCount: 1 };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/requisitions?")) return json({ data: [prior], total: 1 });
      if (String(input).endsWith("/requisitions/prior")) return json(prior);
      return original(input, init);
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    if (hasDraft) {
      await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
      await user.click(await screen.findByRole("button", { name: "Add to cart" }));
    }
    await user.click(await screen.findByRole("button", { name: "My requests" }));
    await user.click(await screen.findByRole("button", { name: "Open" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("DONE-1");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Catalog" }));
    const cart = await screen.findByRole("button", { name: /^Cart/ });
    expect(cart).toHaveProperty("disabled", !hasDraft);
    if (hasDraft) {
      await user.click(cart);
      expect((await screen.findByRole("dialog")).textContent).toContain(initialRequest.requestNumber);
    }
  });

  test("mobile categories open above the catalog and close on selection", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<PosCategories mobile categories={pos.categories} value="all" popularCount={0} onSelect={onSelect} />);
    const toggle = screen.getByRole("button", { name: /All categories/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: /Drinks 3/ }));
    expect(onSelect).toHaveBeenCalledWith("category-other");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  test("paginates 18 cards across categories without extra grid cells and keeps history at 15", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const pages: number[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (!String(input).includes("/items?")) return original(input, init);
      const params = new URL(String(input), "http://localhost").searchParams;
      expect(params.get("pageSize")).toBe("18");
      const page = Number(params.get("page"));
      pages.push(page);
      const data = Array.from({length: page === 1 ? 18 : 1}, (_, i) => ({
        sku: "SKU-" + page + "-" + i, branchItemId: page + "-" + i, nameEn: "Rice",
        categoryId: page === 1 && i < 10 ? "category-dom" : "category-other",
      }));
      return json({ page, pageSize: 18, total: 19, data });
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await screen.findByText("SKU-1-17");
    expect(document.querySelectorAll(".pos-grid > .pos-card")).toHaveLength(18);
    expect(document.querySelector(".pos-grid")?.children).toHaveLength(18);
    expect(screen.getByText("1–18")).toBeTruthy();
    const headings = () => screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent);
    expect(headings()).toEqual(["Ingredients", "Drinks"]);
    expect(pages).toEqual([1]);
    await user.click(screen.getByRole("button", { name: /page 2/i }));
    await screen.findByText("SKU-2-0");
    expect(screen.getByText("19–19")).toBeTruthy();
    expect(headings()).toEqual(["Drinks"]);
    expect(screen.queryByText("SKU-1-0")).toBeNull();
    await user.click(screen.getByRole("button", { name: /page 1/i }));
    await screen.findByText("SKU-1-0");
    expect(headings()).toEqual(["Ingredients", "Drinks"]);
    expect(pages).toEqual([1, 2]);
    await user.click(screen.getByRole("button", { name: i18n.t("myRequests") }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([path]) =>
      String(path).includes("/requisitions?page=1&pageSize=15"))).toBe(true));
    expect(document.querySelector(".pos-filters")).toBeNull();
  });

  test("resumes a draft after viewing a submitted request instead of adding to history", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const submitted = { ...initialRequest, id: "prior", status: "pending_approval", activeLineCount: 1 };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/requisitions?")) return json({ data: [submitted], total: 1 });
      if (String(input).endsWith("/requisitions/prior")) return json(submitted);
      return original(input, init);
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: "My requests" }));
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Catalog" }));
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    await screen.findByRole("button", { name: "Quantity" });
    await user.click(screen.getByRole("button", { name: "Add to cart" }));
    expect(fetch).toHaveBeenCalledWith("/api/v1/requisitions", expect.objectContaining({
      method: "POST", body: JSON.stringify({ branchId: branch.id, firstLine: { branchItemId: "branch-item-dom", itemUnitId: "unit-piece", requestedQuantity: "1" } }),
    }));
  });

  test("sends removal with CSRF and row version but without an empty JSON payload", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => init?.method === "DELETE"
      ? json({ ...initialRequest, items: [] }) : original(input, init));
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    await user.click(await screen.findByRole("button", { name: "Add to cart" }));
    await user.click(await screen.findByRole("button", { name: /^Cart/ }));
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    const removal = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(removal?.[0]).toContain("/line-dom?expectedRowVersion=7");
    const headers = new Headers(removal?.[1]?.headers);
    expect(headers.get("x-csrf-token")).toBe("csrf-dom-cart");
    expect(headers.has("content-type")).toBe(false);
  });

  test("opens from embedded units and accepts edit and removal while the first response is delayed", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: (r: Response) => void;
    const held = new Promise<Response>(r => { release = r; });
    const writes: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith("/units")) throw new Error("unexpected units lookup");
      if (path.includes("/items?")) {
        const catalog = await (await original(input, init)).json();
        catalog.data[0].units = [{ ...initialRequest.items[0]!.unit, id: "unit-piece", isBaseUnit: true }];
        catalog.data[0].imageUrl = "/test-rice.webp";
        catalog.data[0].imageAvailable = true;
        return json(catalog);
      }
      if (init?.method) {
        writes.push(init.method);
        if (init.method === "POST") return held;
        return json({ id: initialRequest.id, changedLineId: "line-dom", rowVersion: init.method === "PATCH" ? 8 : 9 });
      }
      return original(input, init);
    });
    render(<I18nextProvider i18n={i18n}><RequisitionPage online actor="worker-1" /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    expect(screen.getByRole("button", { name: "Quantity" })).toBe(document.activeElement);
    expect(screen.queryByRole("combobox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add to cart" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Cart/ }));
    expect(screen.getByRole("button", { name: "Submit for approval" })).toHaveProperty("disabled", true);
    expect(within(screen.getByRole("dialog")).getByRole("img", {name:"Rice"}).getAttribute("src")).toBe("/test-rice.webp");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/cart-images?"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Edit Rice" }));
    await user.click(screen.getByRole("button", { name: "Quantity" }));
    await user.click(screen.getByRole("button", { name: "7" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("7")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(within(screen.getByRole("dialog")).queryByText("Rice")).toBeNull();
    expect(writes).toEqual(["POST"]);
    release(json({ ...initialRequest, firstLineSaved: true }));
    await screen.findByText("Saved");
    expect(writes).toEqual(["POST", "PATCH", "DELETE"]);
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.filter(([path]) => String(path).endsWith("/csrf"))).toHaveLength(1);
    expect(calls.some(([path]) => String(path).endsWith("/units"))).toBe(false);
    expect(calls.some(([path]) => String(path).endsWith("/line-dom?expectedRowVersion=8"))).toBe(true);
    expect(localStorage.getItem(cartKey("worker-1", branch.id))).toBeNull();
  });

  test("restores pending operations for their actor only and reuses the operation key after a lost reply", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const keys: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === "POST") {
        expect(new Headers(init.headers).get("x-cart-generation")).toBe("3");
        keys.push(new Headers(init.headers).get("x-cart-operation")!);
        if (keys.length === 1) throw new TypeError("lost response");
      }
      return original(input, init);
    });
    const page = (actor: string) => render(<I18nextProvider i18n={i18n}><RequisitionPage online actor={actor} /></I18nextProvider>);
    const first = page("worker-A");
    await user.click(await screen.findByRole("button", {name: /Rice.*SKU-DOM/}));
    await user.click(await screen.findByRole("button", {name: "Add to cart"}));
    await screen.findByText("Save failed");
    first.unmount();
    const other = page("worker-B");
    await screen.findByText("DOM Branch");
    expect(screen.getByRole("button", { name: "Cart" })).toHaveProperty("disabled", true);
    other.unmount();
    page("worker-A");
    await screen.findByText("Saved");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(localStorage.getItem(cartKey("worker-A", branch.id))).toBeNull();
  });

  test.each([true, false])("sync before sign-out retries the original operation only (submission %s)", async submit => {
    const user = userEvent.setup();
    const actor = "exit-worker-" + submit;
    const key = cartKey(actor, branch.id);
    const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error("lost connection"), { status: 503 }))
      .mockResolvedValueOnce(submit
        ? { ...initialRequest, rowVersion: 8, status: "pending_approval" }
        : { id: initialRequest.id, rowVersion: 8, changedLineId: "line-dom" });
    const { result } = renderHook(() => useCartSync(actor, true, send, true));
    act(() => {
      result.current.restore(branch, initialRequest);
      if (submit) result.current.queueSubmit();
      else result.current.enqueue(branch, "edit", { ...initialRequest.items[0]!, requestedQuantity: "4" });
    });
    await waitFor(() => expect(result.current.failure?.status).toBe(503));
    const logout = vi.fn(), close = vi.fn();
    render(<I18nextProvider i18n={i18n}>
      <CartSignOutDialog actor={actor} online canOpenCart onClose={close} onSignOut={logout} />
    </I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: submit ? "Sync requests now" : "Sync cart now" }));
    await waitFor(() => expect(result.current.pending).toBe(0));
    if (submit) expect(result.current.submitted?.status).toBe("pending_approval");
    else {
      expect(result.current.submitted).toBeNull();
      expect(result.current.request?.status).toBe("draft");
      expect(result.current.request?.items[0]?.requestedQuantity).toBe("4");
      expect(send.mock.calls[1]?.[1]).toBe("PATCH");
    }
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(close).toHaveBeenCalledOnce();
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBeNull();
  });

  test("batches 50 edits and combines the remaining edit with submission without losing in-flight changes", async () => {
    const line = initialRequest.items[0]!;
    let finish!: () => void;
    const send = vi.fn(async (path: string, _method: string, body: unknown, submissionKey: string) => {
      const { expectedRowVersion, commands } = body as { expectedRowVersion: number; commands: { key: string }[] };
      if (path.endsWith("/cart-batch")) {
        await new Promise<void>(resolve => { finish = resolve; });
        return { id: initialRequest.id, rowVersion: expectedRowVersion + commands.length,
          changes: commands.map(x => ({ key: x.key, changedLineId: line.id })) };
      }
      if (path.endsWith("/cart-submit")) return { ...initialRequest, submissionKey, status: "pending_approval" as const, rowVersion: expectedRowVersion + commands.length + 1 };
      return { id: initialRequest.id, rowVersion: expectedRowVersion + 1, changedLineId: line.id };
    });
    const { result, rerender } = renderHook((online: boolean) => useCartSync("batch-test", online, send, true), { initialProps: false });
    act(() => {
      result.current.restore(branch, initialRequest);
      for (let i = 1; i <= 50; i++) result.current.enqueue(branch, "edit", { ...line, requestedQuantity: String(i) });
    });
    rerender(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatch(/cart-batch$/);
    act(() => {
      result.current.enqueue(branch, "edit", { ...line, requestedQuantity: "51" });
      result.current.queueSubmit();
    });
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await waitFor(() => expect(result.current.submitted?.status).toBe("pending_approval"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toMatch(/cart-submit$/);
    expect(send.mock.calls[1]?.[2]).toMatchObject({ expectedRowVersion: 57, commands:[{requestedQuantity: "51"}] });
    expect(result.current.pending).toBe(0);
  });

  test("queues 50 successive offline changes, serializes versions on reconnect and stops at a conflict", async () => {
    const line = initialRequest.items[0]!;
    const versions: number[] = [];
    const send = vi.fn(async (_path: string, _method: string, body: unknown) => {
      const version = (body as { expectedRowVersion: number }).expectedRowVersion;
      versions.push(version);
      if (versions.length === 50) throw Object.assign(new Error("changed"), { status: 409 });
      return { id: initialRequest.id, changedLineId: line.id, rowVersion: version + 1 };
    });
    const { result, rerender } = renderHook((online: boolean) => useCartSync("stress", online, send), { initialProps: false });
    act(() => {
      result.current.restore(branch, initialRequest);
      for (let i = 1; i <= 50; i++) result.current.enqueue(branch, "edit", { ...line, requestedQuantity: String(i) });
    });
    expect(result.current.request?.items[0]?.requestedQuantity).toBe("50");
    expect(send).not.toHaveBeenCalled();
    rerender(true);
    await waitFor(() => expect(result.current.failure?.status).toBe(409));
    expect(versions).toEqual(Array.from({ length: 50 }, (_, i) => i + 7));
    expect(result.current.pending).toBe(1);
    await act(async () => result.current.discard(async () => initialRequest));
    expect(result.current.pending).toBe(0);
    expect(result.current.request?.items[0]?.requestedQuantity).toBe("1");
  });

  test("shows a rejected save after closing the dialog and permits correction", async () => {
    const user = userEvent.setup();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      init?.method === "POST" && String(input).endsWith("/requisitions")
        ? json({ message: "Quantity outside range" }, 400) : original(input, init));
    render(<I18nextProvider i18n={i18n}><RequisitionPage online /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: /Rice.*SKU-DOM/ }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: /Add to cart/i }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) =>
      init?.method === "POST" && String(url).endsWith("/requisitions"))).toBe(true));
    expect((await screen.findByRole("alert")).textContent).toContain("Quantity outside range");
    await user.click(screen.getByRole("button", { name: "Edit Rice" }));
    const field = await screen.findByRole("button", { name: "Quantity" });
    expect(field.textContent).toBe("1");
    await user.click(screen.getByRole("button", { name: "Increase quantity" }));
    vi.mocked(fetch).mockImplementation(original);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
  });

  test("disables cart mutation actions when the client is offline", async () => {
    render(<I18nextProvider i18n={i18n}><RequisitionPage online={false} /></I18nextProvider>);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cart" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("textbox", { name: "Search SKU or name" })).toHaveProperty("disabled", true);
    expect(fetch).not.toHaveBeenCalled();
  });
});
