import { binding, carts, removeTrialReplicas, syncLock, type Binding, type Replica } from "./background-store";
import { CART_GENERATION, CART_PREFIX, isRetiredWork } from "./cart-storage";
import { acknowledge, sendHead, type Reply, type Send } from "./components/cart-commands";
import { acknowledgeTask, forgetRequestPages, pages, pending, removeTrialWork } from "./offline-db";
import { cartSize, isImageUpload, imageTimeoutMs, isId, photoConfirmed, resourceFor, wireBody } from "./sync-contract";
import type { Work } from "./workspace-store";

class SessionEnded extends Error {}
const conflict = () => Object.assign(new Error("Unconfirmed cart"), { status: 409 });
const retry = () => new Error("Retry pending operations");
const options = (timeout = 12000) => ({ credentials: "same-origin", mode: "same-origin", cache: "no-store",
  redirect: "error", signal: AbortSignal.timeout(timeout) } as const);

async function authenticate(owner: Binding) {
  const me = await fetch("/api/v1/auth/me", options());
  if ([401,403].includes(me.status)) throw new SessionEnded();
  if (!me.ok) throw retry();
  const { user } = await me.json();
  if (user?.id !== owner.actor || user.workspaceScope !== owner.scope ||
      user.posBranchId !== owner.branch) throw new SessionEnded();
  const res = await fetch("/api/v1/auth/csrf", { ...options(), headers: { "X-ROM-Scope": owner.scope } });
  if ([401,403].includes(res.status)) throw new SessionEnded();
  if (!res.ok) throw retry();
  const { csrfToken } = await res.json();
  if (!csrfToken || typeof csrfToken !== "string") throw retry();
  return csrfToken;
}

async function write(owner: Binding, token: string, path: string, method: string, body: unknown, key?: string) {
  const headers = new Headers({ "X-ROM-Scope": owner.scope, "X-CSRF-Token": token });
  if (key) {
    headers.set("X-Cart-Actor", owner.actor);
    headers.set("X-Cart-Operation", key);
    headers.set("X-Cart-Generation", CART_GENERATION);
  }
  const payload = wireBody(path, body, headers);
  const res = await fetch(path, { ...options(isImageUpload(path, body) ? imageTimeoutMs : undefined), method, headers, body: payload });
  if (res.status === 401) throw new SessionEnded();
  if (res.status === 403) {
    const code = (await res.json().catch(() => null))?.code;
    if (!code || code === "WORKSPACE_CHANGED" || code === "ACCOUNT_DISABLED") throw new SessionEnded();
  }
  if (res.status >= 500 || [408,429].includes(res.status)) throw retry();
  if (!res.ok) throw Object.assign(new Error("Needs review"), { status: res.status });
  if (!res.headers.get("content-type")?.includes("application/json")) throw retry();
  const data = await res.json();
  if (!data || typeof data !== "object" || !photoConfirmed(path, data)) throw retry();
  return data;
}

async function syncWorkspace(owner: Binding, token: string, work: Work) {
  try {
    if (!work.resource || !work.body || work.resource !== resourceFor(work.path, work.method, work.body)) {
      throw Object.assign(new Error("Unsupported operation"), { status: 400 });
    }
    const response=await write(owner, token, work.path, work.method, work.body);
    await pending.db.transaction("rw", pending, pages, async () => {
      await acknowledgeTask(work,response);
      await forgetRequestPages(owner.scope, work.path);
      await pending.delete(work.key);
    });
  } catch (error) {
    const status = (error as {status?: number}).status;
    if (!status) throw error;
    await pending.update(work.key, {problem: status});
  }
}

async function syncCart(owner: Binding, token: string, replica: Replica) {
  const q = replica.remaining;
  try {
    try {
      if (replica.id !== CART_PREFIX + owner.actor + ":" + replica.branchId) throw conflict();
      cartSize(owner, {branch: {id: replica.branchId}, raw: JSON.stringify(q)});
    } catch { throw conflict(); }
    const send: Send = (path, method, body, key) => write(owner, token, path, method, body, key);
    if (q.pending.length) {
      const reply = await sendHead(q, send);
      // Never add to or submit another device's unseen draft.
      if (!q.base && "branch" in reply && reply.firstLineSaved === false &&
          reply.items.some(item => item.lineStatus === "active")) throw conflict();
      const next = acknowledge(q, reply);
      await carts.update(replica.id, { remaining: next, progressed: true });
    } else if (q.submitKey && q.base) {
      const request = q.base;
      const action = request.status === "returned" ? "resubmit" : "submit";
      const reply: Reply = await send("/api/v1/requisitions/" + request.id + "/" + action, "POST",
        { expectedRowVersion: request.rowVersion }, q.submitKey);
      if (!("branch" in reply) || reply.id !== request.id || reply.branch.id !== replica.branchId ||
          !Number.isInteger(reply.rowVersion) || reply.rowVersion <= request.rowVersion ||
          reply.status !== "pending_approval") throw conflict();
      await carts.update(replica.id, { remaining: { branch: q.branch, base: null, pending: [] }, progressed: true });
    }
  } catch (error) {
    if (!(error as {status?: number}).status) throw error;
    // The page can show the server error and offer correction/discard.
    await carts.update(replica.id, { blocked: true });
  }
}

// One operation per lock. A newly opened window can take over between steps.
// Rejections for transient failures tell the browser to retry if possible.
export async function replay(hasWindows: () => Promise<boolean>) {
  await Promise.all([removeTrialReplicas(), removeTrialWork()]);
  if (!navigator.locks) return;
  const owner = await binding.get("current");
  if (!owner || !isId(owner.actor) || !owner.scope || owner.expires <= Date.now()) return;
  let token: string | undefined;
  const deadline = Date.now() + 25000;
  try {
    for (let i = 0; i < 50 && Date.now() < deadline; i++) {
      const more = await navigator.locks.request(syncLock, async () => {
        const active = await binding.get("current");
        if (active?.scope !== owner.scope || active.actor !== owner.actor || active.expires <= Date.now()) return false;
        const work = !owner.branch && (await pending.where("scope").equals(owner.scope)
          .filter(row => !row.problem && !isRetiredWork(row)).sortBy("created"))[0];
        const cart = owner.cart && await carts.where("actor").equals(owner.actor)
          .filter(row => row.id.startsWith(CART_PREFIX) && row.scope === owner.scope && !row.blocked && !!(row.remaining.pending.length || row.remaining.submitKey)).first();
        if (!work && !cart) return false;
        if (await hasWindows()) throw retry();
        if (!token) return "verify";
        if (work) await syncWorkspace(owner, token, work);
        else if (cart) await syncCart(owner, token, cart);
        return true;
      });
      if (!more) return;
      // Do not delay a newly opened POS while waiting for auth round trips.
      if (more === "verify") token = await authenticate(owner);
    }
    throw retry();
  } catch (error) {
    if (!(error instanceof SessionEnded)) throw error;
    await binding.db.transaction("rw", binding, async () => {
      const active = await binding.get("current");
      if (active?.scope === owner.scope && active.expires === owner.expires) await binding.delete("current");
    });
  }
}
