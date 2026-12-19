import { afterEach, describe, expect, it, vi } from "vitest";
import { offlineWindow } from "./branch-cache";
import { cacheable, current, GRANT, rememberWorkspace, resourceFor, revokeWorkspace, storedGrant,
  withQueue, workspaceFetch } from "./workspace-store";

describe("Shared offline workspace", () => {
  const id = "10000000-0000-4000-8000-000000000002";
  const root = "/api/v1/";
  const warehouse = root + "warehouse/requests/" + id;
  const manager = root + "manager/requests/" + id;
  afterEach(() => { revokeWorkspace(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("expires local access, retains only the allowed identity fields and honors revocation", () => {
    vi.useFakeTimers();
    const user = { id, username: "worker", permissions: ["reports.view"], workspaceScope: "a".repeat(64), password: "secret" };
    rememberWorkspace(user);
    expect(storedGrant()?.user.id).toBe(id);
    expect(localStorage.getItem(GRANT)).not.toContain("secret");
    vi.advanceTimersByTime(offlineWindow);
    expect(storedGrant()).toBeNull();
    rememberWorkspace(user);
    revokeWorkspace();
    expect(storedGrant()).toBeNull();
  });

  it("excludes authentication, file exports and foreign URLs", () => {
    expect(cacheable(root + "reports/requests?page=1")).toBe(true);
    expect(cacheable(root + "auth/me")).toBe(false);
    expect(cacheable(root + "reports/requests/export")).toBe(false);
    expect(cacheable("https://example.org" + manager)).toBe(false);
  });

  it("requires a version or a receipt operation identifier and groups transitions by request", () => {
    expect(resourceFor(manager + "/approve", "POST", {})).toBeUndefined();
    expect(resourceFor(manager + "/approve", "POST", {expectedRowVersion:3})).toBe(id);
    expect(resourceFor(warehouse + "/mark-ready", "POST", {expectedRowVersion:3})).toBeUndefined();
    expect(resourceFor(warehouse + "/purchasing/plan", "POST", { expectedRevision: 0 })).toBe(id);
    expect(resourceFor(warehouse + "/purchasing/receipts", "POST", {})).toBeUndefined();
    expect(resourceFor(warehouse + "/purchasing/receipts", "POST", { operationId: id })).toBe(id);
    expect(resourceFor(root + "admin/categories/" + id, "PATCH", {})).toBeUndefined();
    expect(resourceFor(root + "admin/suppliers", "POST", { supplierCode: "TST" })).toBe(root + "admin/suppliers:tst");
  });

  it("never queues account edits or sends them offline", async () => {
    current.scope = "a".repeat(64);
    const send = vi.fn();
    await expect(withQueue(root + "admin/users/" + id, "PATCH", { offlineBefore: {} }, "user", send)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("binds network reads to the login and rejects late responses after an account switch", async () => {
    current.scope = "a".repeat(64);
    current.connected = true;
    const request = vi.fn(async (_: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("X-ROM-Scope")).toBe("a".repeat(64));
      current.scope = "b".repeat(64);
      return new Response("{}");
    });
    vi.stubGlobal("fetch", request);
    await expect(workspaceFetch(manager)).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledOnce();
  });
});
