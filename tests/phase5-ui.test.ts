import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceAccess } from "../apps/web/src/workspace-access.ts";

const root = new URL("..", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");

describe("Phase 5 requisition UI contract", () => {
  it("registers the protected requisition route and navigation entry", async () => {
    const app = await read("apps/web/src/application-shell.tsx");
    expect(app).toContain("RequisitionPage");
    expect(resolveWorkspaceAccess("", ["branch.read", "request.submit"]).path).toBe("#/requisitions");
    expect(resolveWorkspaceAccess("#/requisitions", ["request.submit"]).path).toBeUndefined();
    expect(resolveWorkspaceAccess("#/requisitions", ["branch.read"]).path).toBeUndefined();
    expect(resolveWorkspaceAccess("#/requisitions", ["reports.view"]).path).toBe("#dashboard");
  });

  it("uses the real server-backed catalog, draft, line, submit and resubmit endpoints", async () => {
    const ui = await read("apps/web/src/components/requisition.tsx");
    for (const endpoint of [
      "/requisition/branches",
      "/requisition/branches/${branchId}/categories",
      "/requisitions",
      "/items",
      '"resubmit"',
      '"submit"',
      "/requisitions?page",
    ]) expect(ui).toContain(endpoint);
    expect(ui).toContain("X-CSRF-Token");
    expect(ui).toContain('t("chooseQuantityUnit")');
    expect(ui).toContain("Cart");
  });

  it("exposes an explicit cart edit flow with the existing protected PATCH contract", async () => {
    const ui = await read("apps/web/src/components/requisition.tsx");
    expect(ui).toContain("<QuantityDialog editing");
    const sync = await read("apps/web/src/components/cart-commands.ts");
    expect(sync).toContain('"PATCH"');
    expect(ui).toContain("expectedRowVersion: request.rowVersion");
    expect(sync).toContain("x.branchItemId === branchItemId");
    expect(ui).toContain('t("editRecord"');
    expect(ui).toContain("disabled={busy || (!online && !line.units)}");
  });

  it("contains Phase 5 user-facing translations in Arabic, English and Urdu", async () => {
    const i18n = await read("apps/web/src/i18n.ts");
    for (const key of ["requisitions", "draftReady", "chooseQuantityUnit", "submit", "myRequests"]) {
      expect(i18n).toContain(`${key}:`);
    }
    expect((i18n.match(/chooseQuantityUnit:/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("supports touch-first catalog cards, numbered pages, all categories, and automatic single-branch selection", async () => {
    const ui = await read("apps/web/src/components/requisition.tsx");
    for (const contract of [
      'data.length === 1 ? data[0]! : null',
      'categoryId === "all"',
      "usePageData<CatalogPage>",
      "const POS_PAGE_SIZE = 18",
      "pageSize: String(POS_PAGE_SIZE)",
      "size={POS_PAGE_SIZE}",
      "pageSize=${PAGE_SIZE}",
      "page={catalogPage}",
      "setCatalogPage(next)",
      "<CatalogImage item={item}",
      "item.baseUnit",
    ]) expect(ui).toContain(contract);
    const photo = await read("apps/web/src/components/catalog-image.tsx");
    expect(photo).toContain("item.imageUrl");
    expect(photo).toContain("item.localImage");
  });

  it("exposes an all-category catalog endpoint and returns touch-card image and base-unit metadata", async () => {
    const controller = await read("apps/api/src/requisition.controller.ts");
    const service = await read("apps/api/src/requisition.service.ts");
    expect(controller).toContain('@Get("requisition/branches/:branchId/items")');
    expect(service).toContain("signedItemImageUrl");
    expect(service).toContain("baseUnit");
    expect(service).toContain("categoryId: string | undefined");
  });

});
