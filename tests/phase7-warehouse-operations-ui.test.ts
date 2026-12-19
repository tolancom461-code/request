import { describe, expect, it } from "vitest";
import { resolveWorkspaceAccess } from "../apps/web/src/workspace-access.ts";

describe("Warehouse operations center routing", () => {
  const base = "#/warehouse/requests";
  const path = base + "/10000000-0000-4000-8000-000000000001";
  const permissions = ["warehouse.process", "purchase.prepare"];
  it("accepts warehouse notifications and routes expired bookmarks to the permitted home", () => {
    expect(resolveWorkspaceAccess(path, permissions).path).toBe(path);
    expect(resolveWorkspaceAccess("#/warehouse/legacy", permissions).path).toBe(base);
  });
  it("requires the same two rights as the operations API, without a legacy fallback", () => {
    for (const right of permissions) expect(resolveWorkspaceAccess(path, [right]).path).toBeUndefined();
    expect(resolveWorkspaceAccess(path, ["branch.read", "request.submit"]).path).toBe("#/requisitions");
  });
});
