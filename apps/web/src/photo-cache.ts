import Dexie from "dexie";
import { itemFallback } from "./components/image-fallback";

export const photoCache = "rom-branch-photos-v1";
export function photoKey(scope: string, src: string) {
  const url = new URL(src, location.origin);
  return "/_rom_photo/" + encodeURIComponent(scope) + "/" + encodeURIComponent(url.host + url.pathname);
}

const brandPath = /^\/api\/v1\/display\/brand\/[a-f0-9-]{36}\/[a-f0-9]{64}$/i;
export function workspacePhoto(scope: string, src: string) {
  if (scope && brandPath.test(src)) return photoKey("workspace:" + scope,src);
  if (!scope || !/^https?:\/\//i.test(src)) return;
  try {
    if (/\/items\/[a-f0-9-]{36}\/(?:webp-v[12]|upload-v1)\//i.test(new URL(src).pathname))
      return photoKey("workspace:" + scope, src);
  } catch { /* A malformed URL is not a cache identity. */ }
}

// Immutable keys include the rendition and exclude signatures. A pointer only ever
// follows the same item, scope and size, never an array position or a display name.
const db = new Dexie("rom-photo-index");
db.version(1).stores({latest: ""});
const latest = db.table<string,string>("latest");
export function photoIdentity(key: string) {
  const split = key.lastIndexOf("/") + 1;
  const path = decodeURIComponent(key.slice(split));
  const id = path.match(/(?:^|\/)items\/([a-f0-9-]{36})\//i)?.[1];
  return id ? key.slice(0,split) + id + (path.endsWith("-pos.webp") ? ":pos" : ":full") : key;
}

type Copy = { key: string; blob?: Blob };
export type Result = Copy & { direct?: string; volatile?: boolean };
async function read(key: string): Promise<Copy | undefined> {
  const cache = await caches.open(photoCache);
  const response = await cache.match(key, {ignoreVary:true});
  if (response?.type === "opaque" && navigator.serviceWorker?.controller) return {key};
  if (!response?.ok || !response.headers.get("content-type")?.startsWith("image/")) return;
  const blob = await response.blob();
  if (blob.size) return {key,blob};
}

export async function savedPhoto(key: string) {
  const exact = await read(key);
  if (exact) return exact;
  const id = photoIdentity(key);
  const old = await latest.get(id);
  if (old && old !== key && photoIdentity(old) === id) return read(old);
}

// Upgrade installed catalogs in place. Don't guess between multiple old
// renditions, and never cross the account/branch prefix.
export async function indexExisting(keys: string[]) {
  const groups = new Map<string,string | null>();
  for (const key of keys) {
    const id = photoIdentity(key);
    if (id !== key) groups.set(id,groups.has(id) ? null : key);
  }
  if (!groups.size) return;
  const ids = [...groups.keys()];
  await db.transaction("rw",latest,async()=>{
    const existing = await latest.bulkGet(ids);
    const missing = ids.filter((id,i)=>!existing[i] && groups.get(id));
    if (missing.length) await latest.bulkPut(missing.map(id=>groups.get(id)!),missing);
  });
}

export async function evictPhoto(key: string) {
  const cache = await caches.open(photoCache);
  await cache.delete(key, {ignoreVary:true});
  const id=photoIdentity(key);
  if (id!==key) await db.transaction("rw",latest,async()=>{
    if(await latest.get(id)===key) await latest.delete(id);
  }).catch(()=>undefined);
}

async function remember(key: string) {
  const id = photoIdentity(key);
  if (id === key) return;
  const old = await latest.get(id);
  if (old === key) return;
  await latest.put(key,id);
  // Branch snapshots retire old renditions as a group.
  if (key.startsWith("/_rom_photo/workspace%3A") && old && photoIdentity(old) === id)
    await evictPhoto(old);
}

class Damaged extends Error {}
async function verify(src: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const image = new Image();
  if (!image.decode) return;
  image.src = src;
  const cancel = () => image.removeAttribute("src");
  signal.addEventListener("abort",cancel,{once:true});
  try { await image.decode(); }
  catch { signal.throwIfAborted(); throw new Damaged(); }
  finally { signal.removeEventListener("abort",cancel); }
}

// A branch may briefly receive an unconverted upload. Keep the small device
// thumbnail optimization without recompressing prepared WebP or chef originals.
async function thumbnail(key:string, blob:Blob) {
  if (!key.startsWith("/_rom_photo/") || key.startsWith("/_rom_photo/workspace%3A")
    || blob.type==="image/webp" || typeof createImageBitmap==="undefined") return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const ratio = Math.min(1,400/Math.max(bitmap.width,bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1,Math.round(bitmap.width*ratio));
    canvas.height = Math.max(1,Math.round(bitmap.height*ratio));
    canvas.getContext("2d")!.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const small = await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/webp",0.85));
    return small?.size ? small : blob;
  } finally { bitmap.close(); }
}

async function download(key: string, src: string, signal: AbortSignal): Promise<Result> {
  signal.throwIfAborted();
  if (!navigator.onLine) throw Error("Offline");
  const options: RequestInit = brandPath.test(src)
    ? {credentials:"same-origin",cache:"no-store",headers:{"X-ROM-Scope":decodeURIComponent(key.split("/")[2]!).slice("workspace:".length)},signal}
    : {credentials:"omit",referrerPolicy:"no-referrer",signal};
  let response: Response;
  try { response = await fetch(src,options); }
  catch (error) {
    // A rejected CORS request isn't proof of a missing rendition.
    if (signal.aborted || !navigator.onLine || !(error instanceof TypeError) ||
        new URL(src, location.origin).origin === location.origin) throw error;
    if (!navigator.serviceWorker?.controller || !("caches" in window)) return {key,direct:src};
    response = await fetch(src,{...options,mode:"no-cors"});
  }
  let blob: Blob | undefined;
  if (response.type === "opaque") {
    // Opaque status/body cannot be inspected. Validate using a temporary worker
    // URL before committing, and never infer a 404 from a failed opaque load.
    const cache = await caches.open(photoCache);
    const stage = "/_rom_photo/staging/" + crypto.randomUUID();
    try {
      await cache.put(stage,response.clone());
    } catch {
      signal.throwIfAborted();
      return {key,direct:src,volatile:true};
    }
    try {
      await verify(stage,signal);
    } catch { throw Error("Unverified opaque image"); }
    finally { await cache.delete(stage,{ignoreVary:true}).catch(()=>false); }
  } else {
    try {
      if (response.status === 404 || response.status === 410) throw new Damaged();
      if (!response.ok) throw Error("Unavailable");
      blob = await response.blob();
      if (!blob.size) throw new Damaged();
      if (!blob.type.startsWith("image/")) throw Error("Unexpected response");
      blob = await thumbnail(key,blob).catch(()=>blob!);
      if (typeof Image !== "undefined" && Image.prototype.decode) {
        const url = URL.createObjectURL(blob);
        try { await verify(url,signal); } finally { URL.revokeObjectURL(url); }
      }
    } catch (error) {
      const fallback = error instanceof Damaged && itemFallback(src);
      if (fallback && navigator.onLine && !signal.aborted) return {key,direct:fallback};
      throw error;
    }
    response = new Response(blob,{headers:{"Content-Type":blob.type,"X-ROM-Size":String(blob.size)}});
  }
  signal.throwIfAborted();
  try {
    const cache = await caches.open(photoCache);
    signal.throwIfAborted();
    await cache.put(key,response);
    if (signal.aborted) { await cache.delete(key,{ignoreVary:true}); signal.throwIfAborted(); }
    await remember(key).catch(()=>undefined);
  } catch {
    signal.throwIfAborted();
    return blob ? {key,blob,volatile:true} : {key,direct:src,volatile:true};
  }
  return {key,blob};
}

type Job = {
  controller: AbortController; consumers: Set<AbortSignal>;
  run: () => void; cancel: () => void; promise: Promise<Result>;
};
const foreground = new Set<string>();
const waiting = new Map<string,Job>();
const jobs = new Map<string,Job>();
let running = 0;
let priority: string[] = [];

type Candidate = {localImage?: string} | undefined;
export function prioritizePhotos(...groups: Candidate[][]) {
  const order = [...new Set(groups.flat().map(item=>item?.localImage).filter((k): k is string=>!!k))];
  priority = order;
  return () => { if (priority === order) priority = []; };
}

function drain() {
  while (running < 4 && waiting.size) {
    const key = foreground.values().next().value ?? priority.find(k=>waiting.has(k)) ?? waiting.keys().next().value!;
    foreground.delete(key);
    const job = waiting.get(key)!;
    waiting.delete(key);
    running++;
    job.run();
  }
}

// Visible components and the offline preloader share both the request and its
// concurrency budget. A navigation only cancels work with no remaining consumer.
export function requestPhoto(key:string, src:string, signal:AbortSignal, visible=false): Promise<Result> {
  if (signal.aborted) return Promise.reject(signal.reason);
  let job = jobs.get(key);
  if (!job) {
    const controller = new AbortController();
    let start!: () => void;
    let cancel!: () => void;
    let started = false;
    const promise = new Promise<void>((resolve,reject)=>{
      start = () => { started=true; resolve(); };
      cancel = () => reject(controller.signal.reason);
    }).then(async()=>{
      controller.signal.throwIfAborted();
      const hit = await read(key).catch(()=>undefined);
      return hit ?? download(key,src,AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));
    }).finally(()=>{
      if (jobs.get(key)?.controller === controller) jobs.delete(key);
      if (started) running--;
      drain();
    });
    job = {controller,consumers:new Set(),run:start,cancel,promise};
    jobs.set(key,job);
    waiting.set(key,job);
    queueMicrotask(drain);
  }
  if (visible && waiting.has(key)) foreground.add(key);
  job.consumers.add(signal);
  const leave = () => {
    job.consumers.delete(signal);
    if (job.consumers.size || jobs.get(key) !== job) return;
    jobs.delete(key);
    job.controller.abort();
    foreground.delete(key);
    if (waiting.delete(key)) job.cancel();
  };
  signal.addEventListener("abort",leave,{once:true});
  return job.promise.finally(()=>signal.removeEventListener("abort",leave));
}

export function retryAfter(attempt:number, signal:AbortSignal, resume:()=>void) {
  if (signal.aborted) return;
  let timer: number | undefined;
  const clear = () => {
    window.clearTimeout(timer);
    window.removeEventListener("online",run);
    signal.removeEventListener("abort",clear);
  };
  const run = () => {
    if (signal.aborted || !navigator.onLine) return;
    clear();
    resume();
  };
  signal.addEventListener("abort",clear,{once:true});
  window.addEventListener("online",run);
  if (attempt < 3 && navigator.onLine) timer = window.setTimeout(run,2000 * 2 ** attempt);
}
