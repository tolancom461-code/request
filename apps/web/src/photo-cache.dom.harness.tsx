import {inventory,manifestRows,storedBytes,syncLibrary} from "./photo-library";
import {PhotoStorage} from "./photo-storage";
import i18n from "./i18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { cachePhotos, photoKey } from "./branch-cache";
import { prioritizePhotos, requestPhoto, retryAfter, savedPhoto, workspacePhoto } from "./photo-cache";
import { CatalogImage } from "./components/catalog-image";

const photos = new Map<string,Response>();
const photo = () => new Response("image",{headers:{"content-type":"image/webp"}});
const item = (scope:string,id:string,version:string) => {
  const imageUrl = "https://store.test/items/"+id+"/webp-v2/"+version+".jpeg-pos.webp?X-Amz-Signature=private";
  return {imageUrl,localImage:photoKey(scope,imageUrl),imageAvailable:true};
};
let counter = 0;
beforeEach(()=>{
  photos.clear();
  counter = 0;
  vi.stubGlobal("caches",{open:async()=>({
    match:async(key:string)=>photos.get(key)?.clone(),
    keys:async()=>[...photos.keys()].map(key=>({url:location.origin+key})),
    put:async(key:string,response:Response)=>photos.set(key,response),
    delete:async(req:Request|string)=>photos.delete(typeof req==="string" ? req : new URL(req.url).pathname)
  })});
  class TestURL extends URL {
    static createObjectURL(){return "blob:cached-"+(++counter)}
    static revokeObjectURL(){}
  }
  vi.stubGlobal("URL",TestURL);
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals()});

it("keeps the verified item across a slow update, shares one transfer, then reopens offline without the signature",async()=>{
  const id = crypto.randomUUID(), scope = "actor:branch";
  const old = item(scope,id,"a"), next = item(scope,id,"b");
  const signal = new AbortController().signal;
  let finish!:(response:Response)=>void;
  const fetcher = vi.fn().mockResolvedValueOnce(photo()).mockReturnValueOnce(new Promise(resolve=>{finish=resolve}));
  vi.stubGlobal("fetch",fetcher);
  await cachePhotos(scope,[old],signal);
  const view = render(<><CatalogImage item={next}/><CatalogImage item={next}/></>);
  const images = () => [...view.container.querySelectorAll("img")].map(img=>img.src);
  await waitFor(()=>expect(images().sort()).toEqual(["blob:cached-1","blob:cached-2"]));
  const warming = cachePhotos(scope,[next],signal);
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2));
  expect(photos.has(old.localImage)).toBe(true);
  expect(await savedPhoto(item("other:branch",id,"b").localImage)).toBeUndefined();
  finish(photo());
  await warming;
  await waitFor(()=>expect(images().sort()).toEqual(["blob:cached-3","blob:cached-4"]));
  expect([...photos.keys()]).toEqual([next.localImage]);
  expect(next.localImage).not.toContain("Signature");
  view.unmount();
  const offline = render(<CatalogImage item={{localImage:next.localImage,imageUrl:next.localImage}}/>);
  await waitFor(()=>expect(offline.container.querySelector("img")?.src).toBe("blob:cached-5"));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("schedules the current page, cart and next page first and reorders unsent jobs during navigation",async()=>{
  const items = Array.from({length:9},(_,i)=>item("pos",crypto.randomUUID(),String(i)));
  const complete: Array<()=>void> = [];
  const fetcher = vi.fn((_url:string)=>new Promise<Response>(resolve=>complete.push(()=>resolve(photo()))));
  vi.stubGlobal("fetch",fetcher);
  const clear = prioritizePhotos([items[8],items[7]],[items[6]],[items[5]]);
  const warm = cachePhotos("pos",items,new AbortController().signal);
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(4));
  expect(fetcher.mock.calls.map(([url])=>url)).toEqual(items.slice(5).reverse().map(i=>i.imageUrl));
  clear();
  const reset = prioritizePhotos([items[4]]);
  complete[0]!();
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(5));
  expect(fetcher.mock.calls[4]![0]).toBe(items[4]!.imageUrl);
  reset();
  complete.slice(1).forEach(f=>f());
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(9));
  complete.slice(5).forEach(f=>f());
  expect(await warm).toBe(0);
});

it("keeps the previous photo on a transient error, denial or corrupt replacement",async()=>{
  const id = crypto.randomUUID(), old = item("pos",id,"1"), next = item("pos",id,"2");
  const fetcher = vi.fn().mockResolvedValueOnce(photo());
  vi.stubGlobal("fetch",fetcher);
  const signal = new AbortController().signal;
  await cachePhotos("pos",[old],signal);
  for (const status of [403,503]) {
    fetcher.mockResolvedValueOnce(new Response(null,{status}));
    await expect(requestPhoto(next.localImage,next.imageUrl,signal)).rejects.toThrow();
    expect((await savedPhoto(next.localImage))?.key).toBe(old.localImage);
  }
  vi.stubGlobal("Image",class {async decode(){throw Error("corrupt")}});
  fetcher.mockResolvedValueOnce(photo());
  const result = await requestPhoto(next.localImage,next.imageUrl,signal);
  expect(result.direct).toBe("/api/v1/display/item/"+id+"/2.jpeg-pos.webp");
  expect([...photos.keys()]).toEqual([old.localImage]);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it("backs off, wakes up on reconnect and stops on scope change",()=>{
  vi.useFakeTimers();
  const resume = vi.fn(), controller = new AbortController();
  retryAfter(1,controller.signal,resume);
  vi.advanceTimersByTime(3999);
  expect(resume).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(resume).toHaveBeenCalledTimes(1);
  retryAfter(2,controller.signal,resume);
  window.dispatchEvent(new Event("online"));
  expect(resume).toHaveBeenCalledTimes(2);
  retryAfter(0,controller.signal,resume);
  controller.abort();
  vi.runAllTimers();
  expect(resume).toHaveBeenCalledTimes(2);
});

it("stores only scoped product paths for workspace pages, excluding signatures and invoice files",()=>{
  const url = item("a",crypto.randomUUID(),"old").imageUrl;
  expect(workspacePhoto("a",url)).toBe(workspacePhoto("a",url.replace("private","renewed")));
  expect(workspacePhoto("a",url)).not.toBe(workspacePhoto("b",url));
  expect(workspacePhoto("a",url)).not.toContain("private");
  expect(workspacePhoto("a",url.replace("/items/","/invoices/"))).toBeUndefined();
});

it("displays the received photo when storage is full and stops speculative downloads",async()=>{
  vi.stubGlobal("caches",{open:async()=>({
    keys:async()=>[],match:async()=>undefined,
    put:async()=>{throw new DOMException("Full","QuotaExceededError")}
  })});
  const fetcher = vi.fn(async()=>photo());
  vi.stubGlobal("fetch",fetcher);
  const items = Array.from({length:24},()=>item("pos",crypto.randomUUID(),"1"));
  const view = render(<CatalogImage item={items[0]!}/>);
  await waitFor(()=>expect(view.container.querySelector("img")?.src).toBe("blob:cached-1"));
  const full = vi.fn();
  expect(await cachePhotos("pos",items,new AbortController().signal,undefined,full)).toBe(items.length);
  expect(full).toHaveBeenCalled();
  expect(fetcher.mock.calls.length).toBeLessThan(items.length);
});

it("does not treat an opaque delivery failure as permission to download an original",async()=>{
  const next = item("pos",crypto.randomUUID(),"1");
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError("CORS")).mockResolvedValueOnce({
    type:"opaque",clone:()=>photo()
  });
  vi.stubGlobal("fetch",fetcher);
  vi.stubGlobal("navigator",{onLine:true,serviceWorker:{controller:{}}});
  vi.stubGlobal("Image",class {async decode(){throw Error("inaccessible")}});
  await expect(requestPhoto(next.localImage,next.imageUrl,new AbortController().signal)).rejects.toThrow("Unverified opaque");
  expect(fetcher.mock.calls.map(([url])=>url)).toEqual([next.imageUrl,next.imageUrl]);
  expect(photos.size).toBe(0);
});
it("syncs changes only, restores a lost copy, and leaves no signed URLs or removed products",async()=>{
  const scope=crypto.randomUUID(), actor=crypto.randomUUID(), a=crypto.randomUUID(), b=crypto.randomUUID();
  const signal=new AbortController().signal;
  const first=item(scope,a,"1"), second=item(scope,b,"1"), next=item(scope,a,"2");
  let listing:object={scope,version:"one",urls:[first.imageUrl,first.imageUrl,second.imageUrl]};
  const fetcher=vi.fn(async (url:string,_init?:RequestInit)=>url==="/api/v1/display/photos"?Response.json(listing):photo());
  vi.stubGlobal("fetch",fetcher);
  const run=()=>syncLibrary(actor,scope,signal,()=>{});
  expect(await run()).toEqual({full:false,missing:0});
  expect(photos.size).toBe(2);
  const cached=await inventory.get(scope);
  expect(JSON.stringify(cached)).not.toContain("Signature");
  expect(await storedBytes(cached!.keys,signal)).toEqual({bytes:10,unknown:false});
  listing={scope,version:"one",unchanged:true};
  await run();
  expect(fetcher.mock.calls.at(-1)?.[1]?.headers).toMatchObject({"X-ROM-Photos":"one"});
  expect(fetcher.mock.calls).toHaveLength(4);
  photos.delete(cached!.keys[0]!);
  listing={scope,version:"one",urls:[first.imageUrl,second.imageUrl]};
  await run();
  expect(fetcher.mock.calls.at(-2)?.[1]?.headers).not.toHaveProperty("X-ROM-Photos");
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe(first.imageUrl);
  listing={scope,version:"two",urls:[next.imageUrl]};
  await run();
  expect(fetcher.mock.calls.filter(([url])=>url.startsWith("https:")).map(([url])=>url))
    .toEqual([first.imageUrl,second.imageUrl,first.imageUrl,next.imageUrl]);
  expect([...photos.keys()]).toEqual([workspacePhoto(scope,next.imageUrl)]);
});
it("retires previous grants for the actor, preserves another account and rejects wrong scopes and documents",async()=>{
  const actor=crypto.randomUUID(),scope=crypto.randomUUID(),other=crypto.randomUUID();
  const url=item(scope,crypto.randomUUID(),"a").imageUrl;
  const run=(user:string,s:string)=>{
    vi.stubGlobal("fetch",vi.fn(async (u:string)=>u.startsWith("/api/")?Response.json({scope:s,version:"v",urls:[url]}):photo()));
    return syncLibrary(user,s,new AbortController().signal,()=>{});
  };
  await run(actor,scope);
  await run(other,other);
  expect(photos.size).toBe(2);
  await run(actor,"narrowed");
  expect(photos.has(workspacePhoto(scope,url)!)).toBe(false);
  expect(await inventory.get(scope)).toBeUndefined();
  expect(photos.has(workspacePhoto(other,url)!)).toBe(true);
  expect(()=>manifestRows(scope,{scope:other,version:"v",urls:[url]})).toThrow();
  expect(()=>manifestRows(scope,{scope,version:"v",urls:[url.replace("/items/","/invoices/")]})).toThrow();
});
it("shows saved and remaining counts offline without a network request",async()=>{
  await i18n.changeLanguage("ar");
  const scope=crypto.randomUUID(),actor=crypto.randomUUID();
  const keys=["a","b"].map(v=>workspacePhoto(scope,item(scope,crypto.randomUUID(),v).imageUrl)!);
  await inventory.put({scope,actor,version:"one",keys});
  photos.set(keys[0]!,photo());
  const fetcher=vi.fn();
  vi.stubGlobal("fetch",fetcher);
  const view=render(<PhotoStorage scope={scope} actor={actor} online={false} open close={()=>{}}/>);
  await waitFor(()=>expect(view.getByText("الصور المصرح بها").parentElement?.textContent).toContain("2"));
  expect(view.getByText("المتبقية").parentElement?.textContent).toContain("1");
  expect(view.getByText("مزامنة الصور الآن").closest("button")?.disabled).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});
it("does not reuse a cached logo for a different grant or send credentials to image storage",async()=>{
  const scope="workspace:manager";
  const src="/api/v1/display/brand/"+crypto.randomUUID()+"/"+"a".repeat(64);
  const fetcher=vi.fn(async()=>photo());
  vi.stubGlobal("fetch",fetcher);
  const signal=new AbortController().signal;
  await requestPhoto(photoKey(scope,src),src,signal);
  expect(fetcher).toHaveBeenCalledWith(src,expect.objectContaining({credentials:"same-origin",headers:{"X-ROM-Scope":"manager"}}));
  expect(await savedPhoto(photoKey("workspace:other",src))).toBeUndefined();
  const url=item(scope,crypto.randomUUID(),"1").imageUrl;
  await requestPhoto(photoKey(scope,url),url,signal);
  expect(fetcher).toHaveBeenLastCalledWith(url,expect.objectContaining({credentials:"omit"}));
});
it("removes revoked photos even when an unrelated replacement fails and never downloads the invoice",async()=>{
  const actor=crypto.randomUUID(),scope=crypto.randomUUID();
  const remote=item(scope,crypto.randomUUID(),"a"), id=crypto.randomUUID();
  const old=item(scope,id,"1"), next=item(scope,id,"2");
  const signal=new AbortController().signal;
  let listing={scope,version:"v1",urls:[remote.imageUrl,old.imageUrl]};
  vi.stubGlobal("fetch",vi.fn(async (url:string)=>url.startsWith("/api/")?Response.json(listing):
    url===next.imageUrl?new Response(null,{status:503}):photo()));
  await syncLibrary(actor,scope,signal,()=>{});
  listing={scope,version:"v2",urls:[next.imageUrl]};
  expect((await syncLibrary(actor,scope,signal,()=>{})).missing).toBe(1);
  expect(photos.has(workspacePhoto(scope,remote.imageUrl)!)).toBe(false);
  expect((await savedPhoto(workspacePhoto(scope,next.imageUrl)!))?.key).toBe(workspacePhoto(scope,old.imageUrl));
});
it("permits an immediate manual sync from the account dialog while preserving the branch catalog path",async()=>{
  const actor=crypto.randomUUID(),branch=crypto.randomUUID(),scope=actor+":"+branch;
  const reload=vi.fn();
  window.addEventListener("catalog-changed",reload);
  const fetcher=vi.fn();
  vi.stubGlobal("fetch",fetcher);
  const view=render(<PhotoStorage scope={scope} actor={actor} branch={branch} online open close={()=>{}}/>);
  view.getByText("مزامنة الصور الآن").click();
  expect(reload).toHaveBeenCalledTimes(1);
  window.removeEventListener("catalog-changed",reload);
  expect(fetcher).not.toHaveBeenCalled();
});
