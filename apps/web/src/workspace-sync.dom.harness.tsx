import { afterEach, describe, expect, it, vi } from "vitest";
import { offlineWindow } from "./branch-cache";
import { cacheable, current, GRANT, rememberWorkspace, resourceFor, revokeWorkspace, storedGrant,
  queueTask, Queued, SYNCED, syncWork, withQueue, workspaceFetch } from "./workspace-store";
import { pageKey, pages, pending } from "./offline-db";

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
    expect(cacheable(root + "requisition/branches/branch/cart-images?ids=link")).toBe(false);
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

  it("persists the agent action across a session change and requires a matching receipt",async()=>{
    const scope="f".repeat(64),user={id,username:"agent",workspaceScope:scope,permissions:["purchase.confirm","purchase.tasks"]};
    const task={id,version:1,runId:crypto.randomUUID()},path=root+"operations/my-assignments",key=pageKey(scope,path);
    const run=()=>syncWork(scope,new AbortController().signal);
    const network=vi.fn();
    vi.stubGlobal("fetch",network);
    current.scope=scope;current.connected=false;rememberWorkspace(user);
    await pages.put({time:Date.now(),json:JSON.stringify([task])},key);
    try{
      expect(await (await workspaceFetch(path)).json()).toEqual([task]);
      await queueTask(scope,task,"purchased","","Milk");
      await expect(queueTask(scope,task,"purchased","","Milk")).rejects.toThrow();
      const first=(await pending.where("scope").equals(scope).toArray())[0];
      expect(first.body.sequence).toBe(1);
      revokeWorkspace();current.scope="another";rememberWorkspace({...user,id:"other",workspaceScope:"another"});
      await expect(workspaceFetch(path)).rejects.toThrow();
      await run();expect(network).not.toHaveBeenCalled();
      current.scope=scope;current.connected=true;rememberWorkspace(user);
      network.mockResolvedValueOnce(Response.json({csrfToken:"token"})).mockResolvedValueOnce(Response.json({success:true}));
      await expect(run()).rejects.toThrow("Unconfirmed task");
      expect(await pending.get(first.key)).toBeDefined();
      network.mockResolvedValueOnce(Response.json({csrfToken:"token2"})).mockResolvedValueOnce(Response.json({
        operationId:first.key,assignmentId:id,version:2,receivedAt:new Date().toISOString()}));
      await run();
      expect(network.mock.calls[1][1].body).toEqual(network.mock.calls[3][1].body);
      expect(await pending.get(first.key)).toBeUndefined();
      current.connected=false;
      expect(await (await workspaceFetch(path)).json()).toMatchObject([{version:2,event:{status:"purchased"}}]);
    }finally{await pending.where("scope").equals(scope).delete();await pages.bulkDelete([key,"task-device:"+scope]);}
  });

  it("keeps a monthly decision offline and retires the cached order only after acknowledgement", async () => {
    const scope = "a".repeat(64);
    current.scope = scope;
    current.connected = false;
    rememberWorkspace({ id, username: "manager", workspaceScope: scope, permissions: ["request.approve"] });
    const path = manager + "/approve", body = { expectedRowVersion: 3, fulfillmentKind: "monthly" };
    const inbox = pageKey(scope, root + "operations/inbox?history=0&page=1&q=");
    await pages.put({ json: JSON.stringify({ orders: [{ id }] }), time: Date.now() }, inbox);
    const ack = vi.fn();
    window.addEventListener(SYNCED, ack);
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({ csrfToken: "test" }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ csrfToken: "test" }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal("fetch", network);
    const run = () => syncWork(scope, new AbortController().signal);
    try {
      await expect(withQueue(path, "POST", body, "Test", vi.fn())).rejects.toBeInstanceOf(Queued);
      expect(await pending.where("scope").equals(scope).count()).toBe(1);
      await run();
      expect(network).not.toHaveBeenCalled();
      current.connected = true;
      await expect(run()).rejects.toThrow("Retry later");
      expect(ack).not.toHaveBeenCalled();
      expect(await pages.get(inbox)).toBeTruthy();
      await run();
      expect(await pages.get(inbox)).toBeUndefined();
      expect(new Headers(network.mock.calls[3]?.[1].headers).get("Prefer")).toBe("return=minimal");
      expect(ack).toHaveBeenCalledOnce();
      expect(ack.mock.calls[0]?.[0].detail).toEqual({ scope, path, version: 3 });
      await run();
      expect(network).toHaveBeenCalledTimes(4);
    } finally {
      window.removeEventListener(SYNCED, ack);
      await pending.where("scope").equals(scope).delete();
      await pages.delete(inbox);
    }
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
