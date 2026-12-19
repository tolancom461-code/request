import { catalog as catalogs, draftKey, drafts, localCatalog } from "./offline-db";
import type { Branch, CatalogItem, RequestDetail } from "./components/cart-sync";
import type { BranchPos } from "./components/pos";

export type Snapshot = {
  cursor?: string;
  branch: Branch; pos: BranchPos; items: CatalogItem[]; popular: string[];
  draft: RequestDetail | null;
};
export type BranchSession = { actor: string; username: string; branchId: string; expires: number };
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

// Read a stored image even before a service worker takes control of the page.
// An opaque cross-origin response can only be rendered through the worker.
export async function localPhotoBlob(key: string) {
  if (!key.startsWith("/_rom_photo/")) return;
  const cache = await caches.open(photoCache);
  const response = await cache.match(key, {ignoreVary:true});
  if (!response?.ok || !response.headers.get("content-type")?.startsWith("image/")) return;
  const blob = await response.blob();
  return blob.size ? blob : undefined;
}

export async function usableBaseline(snapshot?: Snapshot) {
  if (!snapshot?.cursor) return;
  // A full response renews signed URLs for missing local copies.
  if (!await missingPhotos(snapshot.items)) return snapshot;
}

export const photoCache = "rom-branch-photos-v1";
export function photoKey(scope: string, src: string) {
  const url = new URL(src, location.origin);
  return "/_rom_photo/" + encodeURIComponent(scope) + "/" + encodeURIComponent(url.host + url.pathname);
}

// Keep aspect ratio. Cross-origin stores without CORS allow image display but
// not canvas access. Cache those as opaque image responses instead.
async function thumbnail(src: string, signal: AbortSignal) {
  const options: RequestInit = { credentials: "omit", referrerPolicy: "no-referrer", signal };
  const response = await fetch(src, options).catch(() => fetch(src, { ...options, mode: "no-cors" }));
  if (response.type === "opaque") return response;
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw new Error("Invalid image");
  const original = await response.blob();
  if (!original.size) throw new Error("Empty image");
  // ROM has already resized and encoded these. Drop the signed URL and Vary
  // headers while preserving the exact WebP bytes, including transparency.
  const prepared = original.type === "image/webp" && new URL(src,location.origin).pathname.endsWith("-pos.webp");
  if (prepared || typeof createImageBitmap === "undefined") {
    return new Response(original, {headers: {"Content-Type":original.type}});
  }
  const bitmap = await createImageBitmap(original);
  try {
    const ratio = Math.min(1, 400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.85));
    if (!blob?.size) throw new Error("Missing image");
    return new Response(blob, { headers: { "Content-Type": blob.type } });
  } catch {
    // A decoded original is still useful if canvas encoding is unavailable.
    return new Response(original, { headers: { "Content-Type": original.type } });
  } finally { bitmap.close(); }
}

export async function cachePhotos(scope: string, items: Photo[], signal: AbortSignal,
  progress?: (done: number, total: number) => void) {
  const prefix = "/_rom_photo/" + encodeURIComponent(scope) + "/";
  if (!("caches" in window) && !items.some(item => item.imageAvailable)) return 0;
  const photos = items.filter(item => item.localImage?.startsWith(prefix));
  const cache = await caches.open(photoCache);
  const stored = await cache.keys();
  const paths = new Set(stored.map(req => new URL(req.url).pathname));
  const keys = new Set(photos.map(item => item.localImage));
  const queue = photos.filter(item => !paths.has(item.localImage!) && item.imageUrl && item.imageUrl !== item.localImage);
  const total = items.filter(item => item.imageAvailable).length;
  let done = photos.filter(item => paths.has(item.localImage!)).length;
  if (!signal.aborted) progress?.(done, total);
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length && !signal.aborted) {
      const item = queue.shift()!;
      try {
        const key = item.localImage!;
        const photo = await thumbnail(item.imageUrl!, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
        if (signal.aborted) return;
        await cache.put(key, photo);
        if (!signal.aborted) progress?.(++done, total);
      } catch { /* Recount committed entries below, including partial downloads. */ }
    }
  }));
  if (signal.aborted) return;
  const missing = await missingPhotos(items);
  if (missing) return missing;
  // Retire old keys only once every replacement is present.
  for (const req of stored) {
    if (signal.aborted) return;
    const path = new URL(req.url).pathname;
    if (path.startsWith(prefix) && !keys.has(path)) await cache.delete(req, {ignoreVary:true});
  }
  return 0;
}
