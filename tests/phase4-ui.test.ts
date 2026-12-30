import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveWorkspaceAccess } from "../apps/web/src/workspace-access.ts";

const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("Phase 4 items administration UI contract", () => {
  it("registers the protected Items navigation and production workspace route", () => {
    const app = read("apps/web/src/application-shell.tsx");
    expect(app).toContain("<ItemsPage");
    expect(resolveWorkspaceAccess("#/admin/items", ["admin.manage"]).activeRoute?.view).toBe("items");
    expect(resolveWorkspaceAccess("#/admin/items", ["reports.view"]).path).toBe("#dashboard");
  });

  it("limits the photo assistant to a single workspace even for a direct admin URL", () => {
    const routes = resolveWorkspaceAccess("#/admin/items", ["item.photos.manage"]);
    expect(routes.allowedRoutes.map(r => r.path)).toEqual(["#/item-photos"]);
    expect(routes.path).toBe("#/item-photos");
    expect(resolveWorkspaceAccess("#/item-photos", ["request.submit","branch.read"]).path).toBe("#/requisitions");
  });

  it("renders item-first setup with supplier selection before restaurant assignment", () => {
    const items = read("apps/web/src/components/item-setup.tsx");
    for (const endpoint of ["/api/v1/admin/item-setup/items", "/api/v1/admin/item-setup/restaurants/", "/supplier", "/units", "/image"]) expect(items).toContain(endpoint);
    expect(items).toContain("<PhotoPicker");
    const picker = read("apps/web/src/components/photo-picker.tsx");
    expect(picker).toContain('accept={imageTypes.join(",")}');
    expect(picker).toContain('capture="environment"');
    expect(read("apps/web/src/sync-contract.ts")).toContain('"image/jpeg", "image/png", "image/webp"');
    expect(items).toContain('itemImagePreview');
    expect(items).toContain("itemsOffline");
    expect(items).toContain("baseUnitMissing");
  });

  it("includes Phase 4 item strings in Arabic, English, and Urdu without adding Phase 5 modules", () => {
    const dictionary = read("apps/web/src/i18n.ts");
    expect((dictionary.match(/itemsDescription:/g) ?? []).length).toBe(3);
    expect((dictionary.match(/itemConfiguration:/g) ?? []).length).toBe(3);
    expect(dictionary).not.toContain("purchase order workflow");
  });
});
