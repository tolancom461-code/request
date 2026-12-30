import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { reconcileBackground, scheduleSync, stopBackground, watchBackground } from "./background-client";
import { replay } from "./background-replay";
import { binding, carts, syncTag } from "./background-store";
import { CART_GENERATION, CART_PREFIX, INSPECTION_PREFIX, CART_UPDATED } from "./cart-storage";
import { draftKey, drafts, pageKey, pages, pending } from "./offline-db";

const actor = crypto.randomUUID(), branchId = crypto.randomUUID(), id = crypto.randomUUID();
const scope = "c".repeat(64), branch = { id: branchId };
const owner = { actor, scope, cart: false, expires: Date.now() + 3600000 };
const me = { id: actor, workspaceScope: scope };
const op = { key: crypto.randomUUID(), kind: "add", line: { branchItemId: crypto.randomUUID(),
  itemUnitId: crypto.randomUUID(), requestedQuantity: "1", unit: {code:"EA"}, lineStatus:"active" } };
const draft = { id, branch, status: "draft", rowVersion: 1, items: [{...op.line, id:crypto.randomUUID()}], firstLineSaved:true };
const submitKey = crypto.randomUUID();
const cartKey = CART_PREFIX + actor + ":" + branchId;
const detail = "/api/v1/manager/requests/" + id;
const work = { generation: CART_GENERATION, key: crypto.randomUUID(), scope, resource: id, method: "POST", path: detail + "/approve",
  body: { expectedRowVersion: 2 }, label: "QA", created: 1 };
const register = vi.fn(async (_tag: string) => {});
const http = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();
const closed = async () => false;
let stop: (() => void) | undefined;
const respond = (data: unknown, status = 200) => http.mockResolvedValueOnce(Response.json(data, {status}));
function session(pos = false) {
  respond({user: pos ? {...me, posBranchId: branchId} : me});
  respond({csrfToken: "ephemeral"});
}
async function stage(submit = true) {
  stop = watchBackground({...me, posBranchId: branchId, permissions:["request.submit"]});
  const raw = JSON.stringify({ pending: [op], branch, base: null, ...(submit ? {submitKey} : {}) });
  localStorage.setItem(cartKey, raw);
  window.dispatchEvent(new Event(CART_UPDATED));
  await waitFor(() => expect(register).toHaveBeenCalledWith(syncTag));
  stop?.();
  return raw;
}

beforeEach(async () => {
  vi.stubGlobal("SyncManager", class {});
  Object.defineProperty(navigator, "locks", {configurable:true, value:{request: (_name:string, run:()=>unknown) => run()}});
  Object.defineProperty(navigator, "serviceWorker", {configurable:true, value:{ready: Promise.resolve({sync:{ register }})}});
  vi.stubGlobal("fetch", http);
  await binding.put(owner, "current");
});
afterEach(async () => {
  stop?.();
  await Promise.all([binding.clear(), carts.clear(), pending.clear(), pages.clear(), drafts.clear()]);
  localStorage.clear();
  Reflect.deleteProperty(navigator,"locks");
  Reflect.deleteProperty(navigator,"serviceWorker");
  vi.unstubAllGlobals();
  register.mockClear();
  http.mockReset();
});

describe("one-shot background sync", () => {
  it("applies the same task receipt after closing the agent page",async()=>{
    const key=crypto.randomUUID(),taskKey=pageKey(scope,"/api/v1/operations/my-assignments");
    const body={operationId:key,assignmentId:id,assignmentVersion:1,runId:crypto.randomUUID(),deviceId:crypto.randomUUID(),
      sequence:1,actedAt:new Date().toISOString(),offsetMinutes:180,status:"purchased"};
    await pages.put({time:Date.now(),json:JSON.stringify([{id,version:1}])},taskKey);
    await pending.add({generation:CART_GENERATION,key,scope,method:"POST",path:"/api/v1/operations/task-events",resource:"task:"+id,label:"QA",created:1,body});
    session();respond({operationId:key,assignmentId:id,version:2,receivedAt:new Date().toISOString()});
    await replay(closed);
    expect(await pending.get(key)).toBeUndefined();
    expect(JSON.parse((await pages.get(taskKey))!.json)).toMatchObject([{version:2,event:{status:"purchased"}}]);
  });
  it("removes only trial carts and drafts for all users, even without browser locks", async () => {
    Reflect.deleteProperty(navigator, "locks");
    const old = "rom.cart.v1:" + actor + ":" + branchId;
    localStorage.setItem(old, "old submission");
    localStorage.setItem("rom.cart.v2:other:branch", "v2 submission");
    localStorage.setItem("rom.inspect.v1:worker:old", "trial");
    localStorage.setItem(INSPECTION_PREFIX+"worker:current", "fresh");
    await drafts.put(null, "rom.cart.v2:other:branch");
    localStorage.setItem("rom.cart.v1:other:branch", "old edits");
    localStorage.setItem(cartKey, "current");
    localStorage.setItem("language", "ar");
    await drafts.put(null, actor + ":" + branchId);
    await drafts.put(null, draftKey(actor + ":" + branchId));
    await pending.put(work);
    await reconcileBackground();
    await reconcileBackground();
    expect(localStorage.length).toBe(3);
    expect(localStorage.getItem(INSPECTION_PREFIX+"worker:current")).toBe("fresh");
    expect(localStorage.getItem(cartKey)).toBe("current");
    expect(localStorage.getItem("language")).toBe("ar");
    expect(await drafts.toCollection().primaryKeys()).toEqual([draftKey(actor + ":" + branchId)]);
    expect(await pending.count()).toBe(1);
  });
  it("clears retired request work across users and leaves new approvals and queued photos intact", async () => {
    const photo = {...work, generation:undefined, key:crypto.randomUUID(), resource:"photo", path:"/api/v1/admin/items/"+id+"/image"};
    await pending.bulkAdd([work, photo]);
    for (const path of [work.path, "/api/v1/warehouse/requests/"+id+"/purchasing/plan",
      "/api/v1/operations/inspection", "/api/v1/operations/task-events"]) {
      await pending.add({...work, scope:"old", key:crypto.randomUUID(), generation:undefined, resource:path, path});
    }
    await reconcileBackground();
    expect(await pending.count()).toBe(2);
    expect(await pending.get(work.key)).toEqual(work);
    expect(await pending.get(photo.key)).toEqual(photo);
  });
  it("drops old approvals before background sync even if no window has opened", async () => {
    await binding.put(owner,"current");
    await pending.add({...work,generation:"2"});
    await replay(closed);
    expect(await pending.count()).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });
  it("retires an old background submission before any network request", async () => {
    await stage();
    const row = (await carts.get(cartKey))!;
    await carts.delete(cartKey);
    await carts.put({...row,id:"rom.cart.v1:" + actor + ":" + branchId});
    await carts.put({...row,id:"rom.cart.v2:" + actor + ":" + branchId});
    await replay(closed);
    expect(await carts.count()).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });
  it("keeps foreground-only operation when the browser does not implement SyncManager", async () => {
    Reflect.deleteProperty(window, "SyncManager");
    scheduleSync();
    await Promise.resolve();
    expect(register).not.toHaveBeenCalled();
  });
  it("does not send alongside an open application", async () => {
    await pending.put(work);
    await expect(replay(async () => true)).rejects.toThrow("Retry");
    expect(http).not.toHaveBeenCalled();
    expect(await pending.count()).toBe(1);
  });
  it.each([{...me,id:crypto.randomUUID()}, {...me,workspaceScope:"changed"},null])("stops for changed access or account %j", async user => {
    await pending.put(work);
    respond({user});
    await replay(closed);
    expect(http).toHaveBeenCalledTimes(1);
    expect(await binding.get("current")).toBeUndefined();
    expect(await pending.count()).toBe(1);
  });
  it("does not run after logout or expiry", async () => {
    await pending.put(work);
    stopBackground(actor);
    await replay(closed);
    await binding.put({...owner,expires:0}, "current");
    await replay(closed);
    expect(http).not.toHaveBeenCalled();
  });
  it("blocks unsupported paths, preserves conflicts and continues the queue with scoped writes", async () => {
    const other = crypto.randomUUID();
    await pending.bulkAdd([{...work,key:"bad",resource:"bad",path:"/api/v1/auth/logout",created:0},
      work, {...work,key:other,created:2,resource:other,path:work.path.replace(id,other)}]);
    const key = pageKey(scope, detail.replace(id,other));
    await pages.put({json:"{}",time:Date.now()},key);
    const inbox = "/api/v1/operations/inbox?history=0&page=1&q=";
    const cached = { json: JSON.stringify({ orders: [{ id: other }] }), time: Date.now() };
    await pages.put(cached, pageKey(scope, inbox));
    await pages.put(cached, pageKey("another", inbox));
    await pages.put({ ...cached, json: JSON.stringify({ orders: [{ id }] }) }, pageKey(scope, inbox + id));
    session();
    respond({},409);
    respond({success:true});
    await replay(closed);
    expect(http).toHaveBeenCalledTimes(4);
    const [,init] = http.mock.calls[2]!;
    expect((init.headers as Headers).get("X-ROM-Scope")).toBe(scope);
    expect((init.headers as Headers).get("X-CSRF-Token")).toBe("ephemeral");
    expect(await pending.get(other)).toBeUndefined();
    expect(await pages.get(key)).toBeUndefined();
    expect(await pages.get(pageKey(scope, inbox))).toBeUndefined();
    expect(await pages.get(pageKey("another", inbox))).toBeTruthy();
    expect(await pages.get(pageKey(scope, inbox + id))).toBeTruthy();
    expect((await pending.get("bad"))?.problem).toBe(400);
    expect((await pending.get(work.key))?.problem).toBe(409);
  });
  it("retries image uploads as multipart with one operation ID", async () => {
    const operationId = crypto.randomUUID();
    const path = "/api/v1/admin/items/" + id + "/image";
    await pending.put({...work,path,resource:path,body:{operationId,mime:"image/png",previous:null,base64:"aW1hZ2U="}});
    session();
    respond({},503);
    await expect(replay(closed)).rejects.toThrow("Retry");
    expect(await pending.count()).toBe(1);
    session();
    respond({imageObjectKey:"items/abc.webp"});
    await replay(closed);
    const writes = http.mock.calls.filter(([,init])=>init.method);
    expect(writes).toHaveLength(2);
    for (const [,init] of writes) {
      expect((init.headers as Headers).get("X-ROM-Image-Operation")).toBe(operationId);
      expect(((init.body as FormData).get("image") as File).type).toBe("image/png");
    }
    expect(await pending.count()).toBe(0);
  });
  it("keeps the same purchasing operation ID after a lost response and sends a unique admin code", async () => {
    const receipt = {...work, path: "/api/v1/warehouse/requests/" + id + "/purchasing/receipts",
      body: {operationId: crypto.randomUUID(), quantity: "2"}};
    const path = "/api/v1/admin/categories";
    await pending.bulkAdd([receipt, {...work, path, key: crypto.randomUUID(), resource: path + ":qa",
      body: {code:"QA"}, created:2}]);
    session();
    http.mockRejectedValueOnce(new TypeError("Network unavailable"));
    await expect(replay(closed)).rejects.toThrow("Network unavailable");
    expect(await pending.count()).toBe(2);
    session();
    respond({success:true});
    respond({success:true});
    await replay(closed);
    const writes = http.mock.calls.filter(([,init]) => init.method);
    expect(writes.map(([url]) => url)).toEqual([receipt.path, receipt.path, path]);
    expect(writes[1]?.[1].body).toBe(JSON.stringify(receipt.body));
    expect(await pending.count()).toBe(0);
  });
  it("rechecks the binding after obtaining a token and skips work on logout", async () => {
    await pending.put(work);
    respond({user:me});
    http.mockImplementationOnce(async () => {
      await binding.delete("current");
      return Response.json({csrfToken:"old"});
    });
    await replay(closed);
    expect(http).toHaveBeenCalledTimes(2);
    expect(await pending.get(work.key)).toEqual(work);
  });
  it("preserves a cart when authentication expires during submission", async () => {
    await stage();
    session(true);
    respond(draft);
    respond({},401);
    await replay(closed);
    await reconcileBackground();
    expect(await binding.get("current")).toBeUndefined();
    const saved = JSON.parse(localStorage.getItem(cartKey)!);
    expect(saved.pending).toEqual([]);
    expect(saved.base.id).toBe(id);
    expect(saved.submitKey).toBe(submitKey);
  });
  it("keeps the queue when scope changes between verification and writing", async () => {
    await pending.put(work);
    session();
    respond({code:"WORKSPACE_CHANGED"},403);
    await replay(closed);
    expect(await binding.get("current")).toBeUndefined();
    expect(await pending.get(work.key)).toEqual(work);
  });
  it("retries only unconfirmed steps, using the original operation key, then reconciles on startup", async () => {
    const raw = await stage();
    session(true);
    respond(draft);
    respond({},503);
    await expect(replay(closed)).rejects.toThrow("Retry");
    expect((await carts.get(cartKey))?.remaining.pending).toHaveLength(0);
    expect(localStorage.getItem(cartKey)).toBe(raw);
    session(true);
    respond({...draft,rowVersion:2,status:"pending_approval"});
    await replay(closed);
    await replay(closed);
    const writes = http.mock.calls.filter(([,init]) => init.method);
    expect(writes.every(([,init]) => (init.headers as Headers).get("X-Cart-Generation") === "3")).toBe(true);
    expect(writes.map(([,init]) => (init.headers as Headers).get("X-Cart-Operation"))).toEqual([op.key,submitKey,submitKey]);
    expect(writes[2]?.[0]).toBe("/api/v1/requisitions/" + id + "/submit");
    expect((writes[2]?.[1].headers as Headers).get("X-Cart-Actor")).toBe(actor);
    await reconcileBackground();
    expect(localStorage.getItem(cartKey)).toBeNull();
    expect(await carts.count()).toBe(0);
  });
  it("saves only a draft unless the user submitted", async () => {
    await stage(false);
    session(true);
    respond(draft);
    await replay(closed);
    await reconcileBackground();
    expect(http).toHaveBeenCalledTimes(3);
    expect(await drafts.get(draftKey(actor + ":" + branchId))).toEqual(draft);
    expect(localStorage.getItem(cartKey)).toBeNull();
  });
  it("never overwrites newer local edits", async () => {
    await stage(false);
    session(true);
    respond(draft);
    await replay(closed);
    localStorage.setItem(cartKey,"newer");
    await reconcileBackground();
    expect(localStorage.getItem(cartKey)).toBe("newer");
  });
  it("does not merge an unseen cart from another device or submit its lines", async () => {
    const raw = await stage();
    session(true);
    respond({...draft,firstLineSaved:false});
    await replay(closed);
    await replay(closed);
    await reconcileBackground();
    expect(http).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem(cartKey)).toBe(raw);
  });
});
