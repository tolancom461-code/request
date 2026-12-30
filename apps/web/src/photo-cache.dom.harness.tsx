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
