import { evictPhoto, indexExisting, photoIdentity, photoCache, requestPhoto, retryAfter } from "./photo-cache";
export { photoCache, photoKey } from "./photo-cache";
import { catalog as catalogs, draftKey, drafts, localCatalog } from "./offline-db";
import type { Branch, CatalogItem, RequestDetail } from "./components/cart-sync";
import type { BranchPos } from "./components/pos";

export type Snapshot = {
  cursor?: string;
  branch: Branch; pos: BranchPos; items: CatalogItem[]; popular: string[];
  draft: RequestDetail | null;
};
export type BranchSession = { actor: string; username: string; branchId: string; expires: number; workspaceScope?: string };
export const ACCESS_KEY = "rom.branch.access.v1";
const hours = Number(import.meta.env.VITE_BRANCH_OFFLINE_HOURS);
export const offlineWindow = (hours > 0 && hours <= 24 ? hours : 24) * 3600000;
export const scopeKey = (actor: string, branch: string) => actor + ":" + branch;

export function branchAccess(): BranchSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(ACCESS_KEY) || "null") as BranchSession | null;
    if (value?.actor && value.username && value.branchId && Number.isFinite(value.expires)
      && value.expires > Date.now() && value.expires <= Date.now() + offlineWindow) return value;
  } catch { /* Storage may be disabled. */ }
  return null;
}

export function forgetAccess() {
  try { localStorage.removeItem(ACCESS_KEY); } catch { /* No local access. */ }
}

export async function readSnapshot(access: BranchSession) {
  const scope = scopeKey(access.actor, access.branchId);
  const data = await localCatalog(scope);
  if (data?.branch.id !== access.branchId || (data.draft && data.draft.branch.id !== access.branchId)) return;
  return data;
}

export function saveDraft(actor: string, branchId: string, draft: RequestDetail | null) {
  return drafts.put(draft, draftKey(scopeKey(actor, branchId)));
}

// Signed object URLs and session secrets never go into the catalog.
export function saveSnapshot(actor: string, catalog: Snapshot) {
  const items = catalog.items.map(item => ({ ...item, imageUrl: item.localImage ?? null }));
  return catalogs.put({ ...catalog, items, draft: null }, scopeKey(actor, catalog.branch.id));
}

export type CatalogDelta = {from:string; removed:string[]; total:number};
export function mergeCatalog(base: Snapshot | undefined, update: Snapshot, delta: CatalogDelta) {
  if (!base?.cursor || base.cursor !== delta.from || base.branch.id !== update.branch.id || !update.cursor) {
    throw new Error("Missing catalog baseline");
  }
  const items = new Map(base.items.map(item => [item.branchItemId, item]));
  for (const id of delta.removed) items.delete(id);
  for (const item of update.items) items.set(item.branchItemId, item);
  if (items.size !== delta.total) throw new Error("Incomplete catalog");
  return {...update,items:[...items.values()]};
}

type Photo = Pick<CatalogItem, "imageAvailable" | "imageUrl" | "localImage">;
export async function missingPhotos(items: Photo[]) {
  const images = items.filter(item => item.imageAvailable);
  if (!images.length) return 0;
  const cache = await caches.open(photoCache);
  const paths = new Set((await cache.keys()).map(req => new URL(req.url).pathname));
  return images.filter(item => !item.localImage || !paths.has(item.localImage)).length;
}

export async function usableBaseline(snapshot?: Snapshot) {
  if (!snapshot?.cursor) return;
  // A full response renews signed URLs for missing local copies.
  // A slow cache index must not hold up a live catalog request.
  const missing = await Promise.race([missingPhotos(snapshot.items),
    new Promise<number>(resolve=>window.setTimeout(()=>resolve(1),100))]);
  if (!missing) return snapshot;
}

export async function cachePhotos(scope: string, items: Photo[], signal: AbortSignal,
  progress?: (done: number, total: number) => void, storageFull?:()=>void, prune=true) {
  const prefix = "/_rom_photo/" + encodeURIComponent(scope) + "/";
  if (!("caches" in window) && !items.some(item => item.imageAvailable)) return 0;
  const photos = items.filter(item => item.localImage?.startsWith(prefix));
  const cache = await caches.open(photoCache);
  const stored = await cache.keys();
  const paths = new Set(stored.map(req => new URL(req.url).pathname));
  const keys = new Set(photos.map(item => item.localImage));
  const queue = photos.filter(item => !paths.has(item.localImage!) && item.imageUrl && !item.imageUrl.startsWith("/_rom_photo/"));
  const total = items.filter(item => item.imageAvailable).length;
  let done = photos.filter(item => paths.has(item.localImage!)).length;
  if (!signal.aborted) progress?.(done, total);
  if (queue.length && !signal.aborted)
    void indexExisting([...paths].filter(path=>path.startsWith(prefix))).catch(()=>undefined);
  const background = new AbortController();
  const round = AbortSignal.any([signal,background.signal]);
  await Promise.all(queue.map(async item=>{
    try {
      const photo = await requestPhoto(item.localImage!,item.imageUrl!,round);
      if (photo.volatile) {
        storageFull?.();
        background.abort();
      } else if (!round.aborted && !photo.direct) progress?.(++done,total);
    } catch { /* Recount committed entries below. */ }
  }));
  if (signal.aborted) return;
  const missing = await missingPhotos(items);
  if (!prune) return missing;
  // A missing replacement protects only its own last good copy, never revoked items.
  const awaiting = new Set(photos.filter(p=>!paths.has(p.localImage!) && missing).map(p=>photoIdentity(p.localImage!)));
  for (const req of stored) {
    if (signal.aborted) return;
    const path = new URL(req.url).pathname;
    if (path.startsWith(prefix) && !keys.has(path) && !awaiting.has(photoIdentity(path))) await evictPhoto(path);
  }
  return missing;
}

// Schedule subsequent rounds independently of catalog refreshes and user actions.
export function warmPhotos(scope:string, items:Photo[], signal:AbortSignal,
  progress:(done:number,total:number)=>void, finish?:(missing:number)=>void, prune=true) {
  let attempt = 0;
  const round = async () => {
    let unavailable = false;
    const missing = await cachePhotos(scope,items,signal,progress,()=>{unavailable=true;},prune)
      .catch(()=>{unavailable=true;return items.filter(i=>i.imageAvailable).length;});
    if (signal.aborted || missing === undefined) return;
    finish?.(missing);
    if (missing && !unavailable) retryAfter(attempt++,signal,round);
  };
  void round();
}
