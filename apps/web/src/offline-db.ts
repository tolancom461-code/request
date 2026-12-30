import { CART_PREFIX, isRetiredWork, isTrialCartKey } from "./cart-storage";
import Dexie from "dexie";
import { taskPath, myTasks } from "./sync-contract";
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

const requestPage = /^\/api\/v1\/(?:requisitions|requisition\/offline|operations|manager\/requests|warehouse\/requests|reports|notifications)(?:[/?]|$)/;
export function pageKey(scope: string, path: string) {
  return (requestPage.test(path) ? CART_PREFIX : "") + scope + ":" + path;
}

// Apply the acknowledgement in the transaction which retires the outbox row.
export async function acknowledgeTask(work:Work,response:unknown) {
  if(work.path!==taskPath)return;
  const ack=response as {operationId:string;assignmentId:string;version:number;receivedAt:string};
  const b=work.body;
  if(!ack || ack.operationId!==b.operationId || ack.assignmentId!==b.assignmentId ||
    ack.version!==Number(b.assignmentVersion)+1 || !Number.isFinite(Date.parse(ack.receivedAt)))throw new Error("Unconfirmed task");
  const key=pageKey(work.scope,myTasks),page=await pages.get(key);
  if(!page)return;
  const rows=JSON.parse(page.json);
  const row=Array.isArray(rows)&&rows.find(t=>t.id===b.assignmentId&&t.version===b.assignmentVersion);
  if(row){
    row.version=ack.version;
    row.event={status:b.status,note:b.note??null,actedAt:b.actedAt,offsetMinutes:b.offsetMinutes,receivedAt:ack.receivedAt};
    await pages.put({...page,json:JSON.stringify(rows)},key);
  }
}

// The tab and the service worker must retire the same stale snapshots.
export async function forgetRequestPages(scope: string, path: string) {
  const match = /^\/api\/v1\/(manager|warehouse)\/requests\/([a-f\d-]{36})/i.exec(path);
  if (!match) return;
  const key = pageKey(scope, match[0]);
  await pages.bulkDelete([key, key + "/purchasing"]);
  if (match[1] === "manager") {
    const prefix = pageKey(scope, "/api/v1/operations/inbox?");
    await pages.where(":id").startsWith(prefix).filter(page => page.json.includes(match[2]!)).delete();
  }
}

export async function removeTrialPages() {
  const keys = await pages.toCollection().primaryKeys();
  await pages.bulkDelete(keys.filter(key => {
    const start = key.indexOf(":/api/v1/");
    return start > 0 && !key.startsWith(CART_PREFIX) && requestPage.test(key.slice(start + 1));
  }));
}

export function removeTrialWork() {
  return pending.filter(isRetiredWork).delete();
}

export async function removeTrialDrafts() {
  // The first release used unversioned actor:branch keys.
  const keys = await drafts.toCollection().primaryKeys();
  await drafts.bulkDelete(keys.filter(key => isTrialCartKey(key) || /^[^:]+:[^:]+$/.test(key)));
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
