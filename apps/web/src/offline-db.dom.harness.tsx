import { CART_GENERATION } from "./cart-storage";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";

import { pageKey, pages, pending, removeTrialPages } from "./offline-db";
import { usePageData } from "./data-pages";
import { useBranchWorkspace } from "./components/branch-workspace";
import { CATALOG_CHANGED } from "./session-events";
import { branchAccess, forgetAccess } from "./branch-cache";
import { useWorkspaceSync } from "./workspace-sync";
import { readSnapshot, saveDraft, mergeCatalog, type Snapshot } from "./branch-cache";
import { cachedPage, current, listWork, prunePages, Queued, rememberWorkspace, restoreWork,
  revokeWorkspace, syncWork, withQueue, type Work } from "./workspace-store";

const scope = "a".repeat(64);
const id = "10000000-0000-4000-8000-000000000001";
const row: Work = { generation:CART_GENERATION, key: crypto.randomUUID(), resource:id, scope, label:"QA", created:1, method:"POST",
  path:"/api/v1/manager/requests/"+id+"/approve",body:{expectedRowVersion:2} };
async function legacy(name: string, init: (db:IDBDatabase)=>void) {
  return new Promise<void>((resolve,reject) => {
    const request = indexedDB.open(name,1);
    request.onupgradeneeded = () => init(request.result);
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  });
}

describe("Existing storage and local-first sync", () => {
  beforeAll(async () => {
    await legacy("rom-branch", db => {
      db.createObjectStore("catalog").put({branch:{id:"A"}, items:[{sku:"milk"}]},"user:A");
      db.createObjectStore("draft").put({id:"draft",branch:{id:"A"}},"user:A");
    });
    await legacy("rom-workspaces", db => {
      const cache = db.createObjectStore("pages");
      cache.createIndex("time","time");
      cache.put({time:Date.now(),json:"[1]"},scope+":/api/v1/admin/items");
      const outbox = db.createObjectStore("pending",{keyPath:"key"});
      outbox.createIndex("scope","scope");
      outbox.createIndex("resource",["scope","resource"],{unique:true});
      outbox.add(row);
    });
  });

  it("shows local data while waiting for a new response, then replaces the preview", async () => {
    const path = "/api/v1/admin/suppliers?page=1";
    current.scope=scope;
    current.connected=true;
    rememberWorkspace({id:"user",username:"A",permissions:[],workspaceScope:scope});
    await pages.put({time:Date.now(),json:'{"result":"cached"}'},scope+":"+path);
    let resolve!: (value:Response)=>void;
    vi.stubGlobal("fetch", vi.fn(()=>new Promise<Response>(done=> {resolve=done;})));
    const {result,unmount}=renderHook(()=>usePageData<{result:string}>("master",path));
    try {
      await waitFor(()=>expect(result.current.data?.result).toBe("cached"));
      expect(result.current.loading).toBe(false);
      expect(result.current.fetching).toBe(true);
      resolve(Response.json({result:"fresh"}));
      await waitFor(()=>expect(result.current.data?.result).toBe("fresh"));
    } finally {unmount(); revokeWorkspace(); vi.unstubAllGlobals();}
  });

  it("refreshes the branch on a catalog event and persists only the merged version",async () => {
    const common = {actor:"pos",username:"worker"};
    const first = {branch:{id:"B"},items:[{branchItemId:"1"},{branchItemId:"2"}],cursor:"one"};
    const second = {branch:{id:"B"},items:[{branchItemId:"3"}],cursor:"two"};
    const requests:string[] = [];
    const fetcher = vi.fn(async (_:string, init:RequestInit) => {
      requests.push(new Headers(init.headers).get("X-ROM-Catalog") ?? "");
      return Response.json(requests.length === 1 ? {...common,catalog:first}
        : {...common,catalog:second,delta:{from:"one",removed:["1"],total:2}});
    });
    vi.stubGlobal("fetch",fetcher);
    const {result,unmount} = renderHook(()=>useBranchWorkspace("pos",true,"B"));
    try {
      await waitFor(()=>expect(branchAccess()?.actor).toBe("pos"));
      act(()=>{ window.dispatchEvent(new Event(CATALOG_CHANGED)); });
      await waitFor(()=>expect(result.current.workspace?.catalog?.cursor).toBe("two"));
      expect(requests).toEqual(["","one"]);
      await waitFor(async ()=>expect((await readSnapshot(branchAccess()!))?.items.map(item=>item.branchItemId)).toEqual(["2","3"]));
    } finally {unmount(); forgetAccess(); vi.unstubAllGlobals();}
  });

  it("merges only matching revisions and removes deactivated products", () => {
    const base = {cursor:"v1",branch:{id:"A"},items:[{branchItemId:"1"},{branchItemId:"2"},{branchItemId:"3"}]} as Snapshot;
    const next = {cursor:"v2",branch:{id:"A"},items:[{branchItemId:"2",sku:"new"},{branchItemId:"4"}]} as Snapshot;
    const patch = {from:"v1",removed:["1"],total:3};
    expect(mergeCatalog(base,next,patch).items).toEqual([next.items[0],base.items[2],next.items[1]]);
    expect(() => mergeCatalog(base,next,{...patch,from:"v0"})).toThrow();
    expect(() => mergeCatalog(base,next,{...patch,total:10})).toThrow();
  });

  it("retires trial drafts while preserving catalogs, unrelated pages and pending records",async () => {
    const grant = {actor:"user",branchId:"A",username:"user",expires:Date.now()+1000};
    expect(await readSnapshot(grant)).toMatchObject({items:[{sku:"milk"}],draft:null});
    const fresh = {id:"new", branch:{id:"A",code:"A",nameAr:"أ",nameEn:"A"},items:[],
      requestNumber:"Req-2026-0031",status:"draft" as const,rowVersion:1,submittedAt:null};
    await saveDraft("user","A",fresh);
    expect((await readSnapshot(grant))?.draft).toEqual(fresh);
    await saveDraft("user","A",null);
    expect((await readSnapshot(grant))?.draft).toBeNull();
    expect(await readSnapshot({...grant,actor:"other"})).toBeUndefined();
    rememberWorkspace({id:"user",username:"A",permissions:[],workspaceScope:scope});
    current.scope=scope;
    expect((await cachedPage(scope,"/api/v1/admin/items"))?.json).toBe("[1]");
    expect(await cachedPage("other","/api/v1/admin/items")).toBeUndefined();
    await pages.put({time:1,json:"old"},"old");
    await prunePages();
    expect(await pages.get("old")).toBeUndefined();
    expect(await listWork(scope)).toEqual([row]);
    expect(await listWork("other")).toEqual([]);
    revokeWorkspace();
  });

  it("removes unversioned order previews but preserves new ones",async () => {
    const path = "/api/v1/requisitions?page=1";
    const old = scope + ":" + path;
    const next = pageKey(scope,path);
    await pages.put({time:Date.now(),json:"old"},old);
    await pages.put({time:Date.now(),json:"new"},next);
    const previous = ["rom.cart.v2:"+old, scope+":/api/v1/reports/items", scope+":/api/v1/notifications"];
    for (const key of previous) await pages.put({time:Date.now(),json:"trial"},key);
    await removeTrialPages();
    for (const key of previous) expect(await pages.get(key)).toBeUndefined();
    expect(await pages.get(old)).toBeUndefined();
    expect((await pages.get(next))?.json).toBe("new");
  });

  it("rolls back the entire restore if a record already exists",async () => {
    const another = {...row,key:crypto.randomUUID(),resource:id.replace(/1$/,"2"),path:row.path.replace("1/approve","2/approve")};
    await expect(restoreWork(scope,[another,{...row,key:crypto.randomUUID()}])).rejects.toThrow();
    expect(await listWork(scope)).toEqual([row]);
  });

  it("commits locally before sending even online, reacts to changes and stops replay on conflict",async () => {
    await pending.clear();
    current.scope=scope;
    current.connected=true;
    rememberWorkspace({id:"user",username:"A",permissions:[],workspaceScope:scope});
    const send = vi.fn();
    const { result, unmount } = renderHook(() => useLiveQuery(() => listWork(scope),[]));
    try {
      await waitFor(() => expect(result.current).toEqual([]));
      await expect(withQueue(row.path,row.method,row.body,row.label,send)).rejects.toBeInstanceOf(Queued);
      await waitFor(() => expect(result.current).toHaveLength(1));
      expect(send).not.toHaveBeenCalled();
      await expect(withQueue(row.path,row.method,row.body,row.label,send)).rejects.toThrow();
      const fetcher=vi.fn(async (path:string) => path.endsWith("/csrf")
        ? Response.json({csrfToken:"csrf"}) : Response.json({}, {status:409}));
      vi.stubGlobal("fetch",fetcher);
      await syncWork(scope,new AbortController().signal);
      await waitFor(()=>expect(result.current?.[0].problem).toBe(409));
      await syncWork(scope,new AbortController().signal);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      vi.unstubAllGlobals();
      revokeWorkspace();
    }
  });

  it("reconnects with a fresh identity and syncs the next request after a conflict",async () => {
    await pending.clear();
    const user = {id:"user",username:"A",workspaceScope:scope,permissions:["request.approve"]};
    const second = row.path.replace("1/approve","2/approve");
    const sent:string[] = [];
    vi.stubGlobal("fetch",vi.fn(async (path:string, options:RequestInit) => {
      if (path.endsWith("/me")) return Response.json({user});
      if (path.endsWith("/csrf")) return Response.json({csrfToken:"new"});
      const headers = new Headers(options.headers);
      expect(headers.get("X-ROM-Scope")).toBe(scope);
      expect(headers.get("X-CSRF-Token")).toBe("new");
      sent.push(path);
      return Response.json({ok:true}, {status:path === second ? 200 : 409});
    }));
    const {result,rerender,unmount} = renderHook((online:boolean)=>useWorkspaceSync(user,false,online), {initialProps:false});
    try {
      await act(async () => {
        for (const path of [row.path,second]) {
          await expect(withQueue(path,"POST",row.body,"QA",vi.fn())).rejects.toBeInstanceOf(Queued);
        }
      });
      await waitFor(()=>expect(result.current.rows).toHaveLength(2));
      expect(sent).toEqual([]);
      rerender(true);
      await waitFor(()=>expect(result.current.rows).toHaveLength(1));
      expect(result.current.rows[0].problem).toBe(409);
      expect(sent).toEqual([row.path,second]);
    } finally {
      unmount();
      revokeWorkspace();
      vi.unstubAllGlobals();
    }
  });
});
