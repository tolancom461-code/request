import { CART_GENERATION, isRetiredWork } from "./cart-storage";
import { scheduleSync } from "./background-client";
import { workspaceRequest } from "./operation-metrics";
import { taskPath, myTasks, isImageUpload, imageTimeoutMs, photoConfirmed, resourceFor, wireBody } from "./sync-contract";
export { resourceFor } from "./sync-contract";
import { acknowledgeTask, forgetRequestPages, pageKey, pages, pending, requestStorageOnce } from "./offline-db";
import { offlineWindow } from "./branch-cache";
import { workspacePhoto } from "./photo-cache";
import { endSession } from "./session-events";
import i18n from "./i18n";

export type WorkspaceUser = {
  id: string; username: string; workspaceScope?: string; permissions?: string[]; roles?: string[];
};
type Grant = { user: WorkspaceUser; expires: number };
export type Work = {
  key: string; scope: string; resource: string; path: string; method: string; body: Record<string, unknown>;
  label: string; created: number; problem?: number; generation?: string;
};
export const GRANT = "rom.workspace.v1";
export const CHANGED = "rom:workspace-update";
export const SYNCED = "rom:workspace-synced";
export type SyncedWork = Pick<Work, "path" | "scope"> & { version?: number };
export const changed = () => window.dispatchEvent(new Event(CHANGED));
export const current = { scope: "", connected: false, storageError: false, stale: false, sending: "" };

export function storedGrant(): Grant | null {
  try {
    const grant = JSON.parse(localStorage.getItem(GRANT) ?? "null") as Grant | null;
    if (grant?.user?.workspaceScope && grant.user.id && Array.isArray(grant.user.permissions)
      && grant.expires > Date.now() && grant.expires <= Date.now() + offlineWindow) return grant;
  } catch { /* Storage unavailable. */ }
  return null;
}

// Restore into a single transaction. A duplicate key or resource aborts the entire batch.
export async function restoreWork(scope: string, rows: Work[]) {
  if (!rows.length) return;
  if (rows.some(row => row.scope !== scope || isRetiredWork(row) || !row.resource ||
    row.resource !== resourceFor(row.path, row.method, row.body))) throw new Error("Invalid backup");
  await pending.db.transaction("rw",pending,() => pending.bulkAdd(rows));
  scheduleSync();
  changed();
}

// Limit background traffic to the first three visible records.
export function prefetchRequests(area: "manager", entries?: { id: string }[]) {
  const scope = current.scope;
  if (!scope || !current.connected || !entries?.length) return;
  const cancel = new AbortController();
  const timer = window.setTimeout(async () => {
    for (const { id } of entries.slice(0, 3)) {
      if (cancel.signal.aborted || scope !== current.scope || !current.connected) break;
      try {
        const response = await workspaceFetch(`/api/v1/${area}/requests/${id}`, { signal: cancel.signal });
        if (!response.ok || current.stale) break;
      } catch { break; }
    }
  }, 400);
  return () => { clearTimeout(timer); cancel.abort(); };
}

export function revokeWorkspace() {
  current.connected = false;
  current.scope = "";
  try { localStorage.removeItem(GRANT); } catch { /* Storage unavailable. */ }
}

export function rememberWorkspace(user: WorkspaceUser) {
  const { id, username, permissions, roles, workspaceScope } = user;
  if (!workspaceScope) return;
  try {
    localStorage.setItem(GRANT, JSON.stringify({
      user: { id, username, permissions, roles, workspaceScope }, expires: Date.now() + offlineWindow,
    }));
  } catch { storageFailed(); }
}

function storageFailed() {
  current.storageError = true;
  changed();
}

export async function prunePages() {
  await pages.db.transaction("rw",pages,async () => {
    await pages.where("time").belowOrEqual(Date.now() - offlineWindow).delete();
    await pages.orderBy("time").reverse().offset(500).delete();
  });
}

export async function cachedPage(scope: string, path: string) {
  if (!scope || !cacheable(path) || current.scope !== scope) return;
  const page = await pages.get(pageKey(scope, path)).catch(storageFailed);
  if (current.scope === scope && storedGrant()?.user.workspaceScope === scope &&
      page && page.time + offlineWindow > Date.now()) return page;
}

export function scopedHeaders(scope: string, init?: HeadersInit) {
  const headers = new Headers(init);
  headers.set("X-ROM-Scope", scope);
  return headers;
}

const readable = /^\/api\/v1\/(operations|item-photos\/branches|manager\/requests|warehouse\/requests|notifications|reports|requisitions?|admin\/(branches|suppliers|units|categories|history|document-numbering|audit-logs|users|permissions|roles|items|item-setup))(\/|\?|$)/;
export function cacheable(path: string) {
  if (/^\/api\/v1\/operations\/(assignments|task-events|invoice-workspace|variances|training)(\/|\?|$)/.test(path)) return false;
  return readable.test(path) && !path.includes("..") && !/\/(export|image|cart-images|download)(\?|\/|$)/.test(path);
}

export async function workspaceFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const scope = current.scope;
  if (!scope) return workspaceRequest("", path, init);
  if (!cacheable(path) || (init.method ?? "GET") !== "GET") {
    if (!current.connected) throw new Error(i18n.t("liveRequired"));
    return workspaceRequest(scope, path, { ...init, headers: scopedHeaders(scope, init.headers),
      signal: init.signal ?? AbortSignal.timeout(60000) });
  }
  const key = pageKey(scope, path);
  if (current.connected) {
    let response: Response | undefined;
    try {
      response = await workspaceRequest(scope, path, { ...init, headers: scopedHeaders(scope, init.headers),
        signal: AbortSignal.any([...(init.signal ? [init.signal] : []), AbortSignal.timeout(20000)]) });
    } catch (error) {
      if (init.signal?.aborted) throw error;
    }
    if (current.scope !== scope) throw new DOMException("Access changed", "AbortError");
    if (response && response.status < 500) {
      if (response.ok && response.headers.get("content-type")?.includes("application/json")) {
        const copy = response.clone();
        const storing=copy.text().then(json => {
          if (scope !== current.scope || /"(passwordHash|password|csrfToken|accessToken)"\s*:/i.test(json)) return;
          if (/X-Amz-Signature=/i.test(json)) {
            json = JSON.stringify(JSON.parse(json), (_, value) =>
              typeof value === "string" && /X-Amz-Signature=/i.test(value) ? workspacePhoto(scope,value) ?? null : value);
          }
          return pages.put({ time: Date.now(), json }, key);
        }).catch(storageFailed);
        if(path===myTasks)await storing;
      } else if ([403,404].includes(response.status)) {
        void pages.delete(key).catch(storageFailed);
        if (response.status === 403 && (await response.clone().json().catch(() => null))?.code === "WORKSPACE_CHANGED") endSession();
      }
      return response;
    }
    current.stale = true;
    changed();
  }
  const page = await cachedPage(scope, path);
  if (current.scope !== scope || storedGrant()?.user.workspaceScope !== scope) throw new Error(i18n.t("sessionExpired"));
  if (!page || page.time + offlineWindow <= Date.now()) throw new Error(i18n.t("offlineMissing"));
  return new Response(page.json, { headers: { "Content-Type": "application/json" } });
}

export class Queued extends Error {}
export async function listWork(scope: string): Promise<Work[]> {
  const rows = await pending.where("scope").equals(scope).toArray();
  return rows.filter(row => !isRetiredWork(row)).sort((a, b) => a.created - b.created);
}

export async function discardWork(key: string) {
  await pending.delete(key);
  changed();
}

// Only versioned operations, unique codes and server-deduplicated receipts
// are replayable. Never retain a request header, cookie, password or CSRF token.
export async function withQueue<T>(path: string, method: string, payload: unknown, label: string,
  send: () => Promise<T>): Promise<T> {
  const scope = current.scope;
  if (!scope) return send();
  const body = payload as Record<string, unknown>;
  const resource = resourceFor(path, method, body);
  if (!resource) {
    if (!current.connected) throw new Error(i18n.t("liveRequired"));
    return send();
  }
  // Persist first even on a slow but apparently online connection. The same
  // dispatcher is the sole writer in both cases, with a fresh session token.
  if (current.scope !== scope || storedGrant()?.user.workspaceScope !== scope) throw new Error(i18n.t("sessionExpired"));
  const work: Work = { generation: CART_GENERATION, path, method, body, scope, label, resource, key: crypto.randomUUID(), created: Date.now() };
  try { await pending.add(work); requestStorageOnce(); }
  catch (error) {
    if ((error as Error)?.name === "ConstraintError") throw new Error(i18n.t("alreadyQueued"));
    storageFailed();
    throw new Error(i18n.t("cartStorage"));
  }
  scheduleSync();
  changed();
  throw new Queued(i18n.t("cartLocal"));
}

export async function queueTask(scope:string,task:{id:string;version:number;runId:string},status:string,note:string,label:string){
  const now=new Date(),key=crypto.randomUUID();
  if(!scope||scope!==current.scope||storedGrant()?.user.workspaceScope!==scope)throw new Error(i18n.t("sessionExpired"));
  await pending.db.transaction("rw",pending,pages,async()=>{
    const counter="task-device:"+scope;
    const prev=await pages.get(counter);
    const device=prev?JSON.parse(prev.json):{deviceId:crypto.randomUUID(),sequence:0};
    device.sequence++;
    const body={operationId:key,assignmentId:task.id,assignmentVersion:task.version,runId:task.runId,
      deviceId:device.deviceId,sequence:device.sequence,actedAt:now.toISOString(),offsetMinutes:-now.getTimezoneOffset(),
      status,...(status==="purchased"?{}:{note:note.trim()})};
    const resource=resourceFor(taskPath,"POST",body);
    if(!resource||current.scope!==scope||storedGrant()?.user.workspaceScope!==scope)throw new Error("Invalid task");
    await pages.put({json:JSON.stringify(device),time:+now},counter);
    await pending.add({generation:CART_GENERATION,key,scope,body,resource,path:taskPath,method:"POST",label,created:+now});
  });
  requestStorageOnce();
  scheduleSync();
  changed();
}

export async function syncWork(scope: string, signal: AbortSignal) {
  const active = () => !signal.aborted && current.connected && current.scope === scope && storedGrant()?.user.workspaceScope === scope;
  const rows = await listWork(scope);
  const work = rows.find(row => !row.problem);
  if (!work || !active()) return;
  if (!work.resource || work.resource !== resourceFor(work.path, work.method, work.body)) throw new Error("Invalid operation");
  const headers = scopedHeaders(scope);
  const options = { credentials: "same-origin", cache: "no-store", headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(isImageUpload(work.path, work.body) ? imageTimeoutMs : 60000)]) } as const;
  const token = await workspaceRequest(scope, "/api/v1/auth/csrf", options);
  if (!active()) return;
  if ([401,403].includes(token.status)) return endSession();
  if (!token.ok) throw new Error("CSRF unavailable");
  const csrf = (await token.json()).csrfToken;
  if (!csrf || !active()) return;
  headers.set("X-CSRF-Token", csrf);
  const payload = wireBody(work.path, work.body, headers);
  current.sending = work.key;
  try {
    const response = await workspaceRequest(scope, work.path, { ...options, method: work.method, body: payload });
    if (!active()) return;
    if (response.status === 401) return endSession();
    if (response.status === 403) {
      const code = (await response.json().catch(() => null))?.code;
      if (code === "WORKSPACE_CHANGED" || code === "ACCOUNT_DISABLED") return endSession();
    }
    if (response.status >= 500 || [408,429].includes(response.status)) throw new Error("Retry later");
    if (!response.ok) {
      await pending.update(work.key, {problem: response.status});
      changed();
    } else {
      if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("Unconfirmed response");
      const result=await response.json();
      if (!photoConfirmed(work.path, result)) throw new Error("Unconfirmed image");
      await pending.db.transaction("rw",pending,pages,async()=>{
        await acknowledgeTask(work,result);
        await forgetRequestPages(scope,work.path);
        await pending.delete(work.key);
      });
      changed();
      window.dispatchEvent(new CustomEvent<SyncedWork>(SYNCED, { detail: {
        scope, path: work.path,
        version: typeof work.body.expectedRowVersion === "number" ? work.body.expectedRowVersion : undefined,
      } }));
    }
  } finally { current.sending = ""; }
}
