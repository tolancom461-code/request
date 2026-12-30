import Dexie from "dexie";
import {cachePhotos, missingPhotos} from "./branch-cache";
import {evictPhoto,photoCache,workspacePhoto} from "./photo-cache";
import {endSession} from "./session-events";
import {requestStorageOnce} from "./offline-db";

export type Inventory = {actor:string; scope:string; version:string; keys:string[]};
const db=new Dexie("rom-photo-library");
db.version(1).stores({inventory:"scope,actor"});
export const inventory=db.table<Inventory,string>("inventory");
const sources=new Map<string,string>();
let activeScope="";
export function librarySource(scope:string,id:string) {
  return scope===activeScope ? sources.get(id) : undefined;
}
export function activateLibrary(scope:string,keys:string[],remote?:Map<string,string>) {
  activeScope=scope;
  sources.clear();
  for(const key of keys) {
    const id=itemId(key);
    if (id) sources.set(id,remote?.get(key) ?? key);
  }
  window.dispatchEvent(new Event(PHOTO_UPDATE));
}
export const PHOTO_UPDATE="rom:photo-update";
export const posProgress="rom:pos-photo-progress";
export const posProgressEvent=(scope:string,done:number,total:number,busy:boolean,failed=false)=>
  window.dispatchEvent(new CustomEvent(posProgress,{detail:{scope,done,total,busy,failed}}));

type Manifest={scope:string;version:string;urls?:string[];unchanged?:boolean};
export function manifestRows(scope:string,data:Manifest) {
  if (data.scope!==scope || !data.version || !Array.isArray(data.urls)) throw Error("Invalid photo inventory");
  const unique=new Map<string,string>();
  for (const url of data.urls) {
    const key=workspacePhoto(scope,url);
    if (!key || !url.split("?")[0]!.endsWith(".webp") && !url.startsWith("/api/v1/display/brand/"))
      throw Error("Invalid photo entry");
    unique.set(key,url);
  }
  return [...unique].map(([localImage,imageUrl])=>({localImage,imageUrl,imageAvailable:true}));
}

export async function savedCount(keys:string[]) {
  return keys.length - await missingPhotos(keys.map(localImage=>({localImage,imageUrl:null,imageAvailable:true})));
}

// Keep the inventory free of signed URLs. A lost Cache Storage entry always
// forces fresh signatures, even when IndexedDB still knows the same version.
export async function syncLibrary(actor:string,scope:string,signal:AbortSignal,
  progress:(done:number,total:number)=>void) {
  requestStorageOnce();
  const before=await inventory.get(scope);
  const headers:Record<string,string>={"X-ROM-Scope":scope};
  if (before?.actor===actor && before.version && await savedCount(before.keys)===before.keys.length)
    headers["X-ROM-Photos"]=before.version;
  signal.throwIfAborted();
  const res=await fetch("/api/v1/display/photos",{headers,cache:"no-store",credentials:"same-origin",
    signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
  signal.throwIfAborted();
  if (!res.ok) {
    if (res.status===401 || (res.status===403 && (await res.json().catch(()=>null))?.code==="WORKSPACE_CHANGED"))
      if (!signal.aborted) endSession();
    throw Error("Photo inventory unavailable");
  }
  const data=await res.json() as Manifest;
  signal.throwIfAborted();
  if (data.scope!==scope) throw Error("Wrong workspace");
  if (data.unchanged && before && data.version===headers["X-ROM-Photos"]) {
    activateLibrary(scope,before.keys);
    progress(before.keys.length,before.keys.length);
    return {missing:0,full:false};
  }
  const rows=manifestRows(scope,data);
  const keys=rows.map(r=>r.localImage);
  // Commit the version only after cleanup, so interruption cannot skip revocation.
  await inventory.put({actor,scope,keys,version:""});
  signal.throwIfAborted();
  const cached=await caches.open(photoCache);
  const known=await inventory.toArray();
  const retired=new Set(known.filter(m=>m.actor===actor && m.scope!==scope).map(m=>m.scope));
  const kept=new Set(known.filter(m=>!retired.has(m.scope)).map(m=>m.scope));
  const ids=new Set(keys.map(itemId).filter(Boolean));
  const allowed=new Set(keys);
  const ownPrefix="/_rom_photo/"+encodeURIComponent("workspace:"+scope)+"/";
  // Retire revoked items before scheduling slow transfers. Retain a previous
  // thumbnail only until its permitted replacement has been verified.
  const prior:string[]=[];
  // Pre-upgrade assistant caches had a branch per key and no owner index.
  for (const request of await cached.keys()) {
    signal.throwIfAborted();
    const path=new URL(request.url).pathname;
    if(!path.startsWith("/_rom_photo/")) continue;
    const prefix=decodeURIComponent(path.split("/")[2]!);
    if (path.startsWith(ownPrefix)) {
      if (allowed.has(path)) continue;
      const id=itemId(path);
      if (!id || !ids.has(id)) await evictPhoto(path);
      else if (path.endsWith("-pos.webp")) prior.push(path);
    } else if (prefix.startsWith("photos:") || prefix.startsWith(actor+":") ||
      (prefix.startsWith("workspace:") && !kept.has(prefix.slice(10))))
      await evictPhoto(path);
  }
  if (retired.size) await inventory.bulkDelete([...retired]);
  signal.throwIfAborted();
  activateLibrary(scope,keys,new Map(rows.map(r=>[r.localImage,r.imageUrl])));
  let full=false;
  const missing=await cachePhotos("workspace:"+scope,rows,signal,progress,()=>{full=true;},false);
  signal.throwIfAborted();
  if (!missing) {
    for (const path of prior) {
      signal.throwIfAborted();
      await evictPhoto(path);
    }
    signal.throwIfAborted();
    await inventory.put({actor,scope,keys,version:data.version});
  }
  activateLibrary(scope,keys);
  return {missing:missing??keys.length,full};
}

export function itemId(path:string) {
  return decodeURIComponent(path).match(/\/items\/([a-f0-9-]{36})\//i)?.[1];
}

export async function storedBytes(keys:string[],signal:AbortSignal) {
  const cache=await caches.open(photoCache);
  let bytes=0,unknown=false;
  for(let i=0;i<keys.length;i+=8) {
    signal.throwIfAborted();
    await Promise.all(keys.slice(i,i+8).map(async key=>{
      const response=await cache.match(key,{ignoreVary:true});
      if (!response) return;
      if (response.type==="opaque") { unknown=true; return; }
      bytes+=Number(response.headers.get("X-ROM-Size")) || (await response.blob()).size;
    }));
  }
  return {bytes,unknown};
}
