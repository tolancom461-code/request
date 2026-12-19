import { CART_PREFIX } from "./cart-storage";
import Dexie from "dexie";
import type { Snapshot } from "./branch-cache";
import type { RequestDetail } from "./components/cart-sync";
import type { Work } from "./workspace-store";

export type CachedPage = { time: number; json: string };

// Dexie multiplies versions by ten. Keep the native v1 stores, out-of-line
// keys and unique compound index so installed clients retain their queues.
const branches = new Dexie("rom-branch");
branches.version(0.1).stores({catalog: "", draft: ""});
const workspaces = new Dexie("rom-workspaces");
workspaces.version(0.1).stores({pages: ",time", pending: "key,scope,&[scope+resource]"});

export const catalog = branches.table<Snapshot,string>("catalog");
export const drafts = branches.table<RequestDetail | null,string>("draft");
export const pages = workspaces.table<CachedPage,string>("pages");
export const pending = workspaces.table<Work,string>("pending");

export const draftKey = (scope: string) => CART_PREFIX + scope;

const requestPage = /^\/api\/v1\/(?:requisitions|requisition\/offline|operations|manager\/requests|warehouse\/requests|reports\/requests)(?:[/?]|$)/;
export function pageKey(scope: string, path: string) {
  return (requestPage.test(path) ? CART_PREFIX : "") + scope + ":" + path;
}

export async function removeTrialPages() {
  const keys = await pages.toCollection().primaryKeys();
  await pages.bulkDelete(keys.filter(key => {
    const start = key.indexOf(":/api/v1/");
    return start > 0 && !key.startsWith(CART_PREFIX) && requestPage.test(key.slice(start + 1));
  }));
}

export async function removeTrialDrafts() {
  // Only unversioned actor:branch keys belonged to the trial.
  const keys = await drafts.toCollection().primaryKeys();
  await drafts.bulkDelete(keys.filter(key => /^[^:]+:[^:]+$/.test(key)));
}

export async function localCatalog(scope: string) {
  return branches.transaction("r", catalog, drafts, async () => {
    const [snapshot,draft] = await Promise.all([catalog.get(scope),drafts.get(draftKey(scope))]);
    if (snapshot) return {...snapshot, draft: draft ?? null};
  });
}

let requested = false;
export function requestStorageOnce() {
  if (!requested) {
    requested = true;
    void requestDurableStorage();
  }
}

async function requestDurableStorage() {
  try {
    const storage = navigator.storage;
    if (!storage?.persist) return false;
    return await storage.persisted?.() || await storage.persist();
  } catch { return false; }
}
