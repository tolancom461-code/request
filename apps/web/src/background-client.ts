import { binding, carts, removeTrialReplicas, syncLock, syncTag, type Binding } from "./background-store";
import { CART_PREFIX, CART_UPDATED, removeTrialCarts } from "./cart-storage";
import { draftKey, drafts, pending, removeTrialDrafts, removeTrialPages, removeTrialWork } from "./offline-db";
import { cartSize } from "./sync-contract";
import { offlineWindow } from "./branch-cache";

type User = { id: string; workspaceScope?: string; posBranchId?: string; permissions?: string[]; offlineBoot?: boolean };
type Registration = ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
function supported() {
  try { return !!navigator.locks && !!navigator.serviceWorker && "SyncManager" in window; }
  catch { return false; }
}

export function renewBackground(actor: string, branch?: string, scope?: string) {
  if (!supported()) return;
  void binding.db.transaction("rw", binding, async () => {
    const active = await binding.get("current");
    if (active?.actor === actor && active.branch === branch && (branch || scope === active.scope)) {
      await binding.update("current", { expires: Date.now() + offlineWindow });
    }
  }).catch(() => undefined);
}

// Registration can be denied or deferred indefinitely. Never block a save.
let registering: Promise<void> | undefined;
export function scheduleSync() {
  if (!supported() || registering) return;
  registering = navigator.serviceWorker.ready.then((reg: Registration) => reg.sync?.register(syncTag))
    .catch(() => undefined).finally(() => { registering = undefined; });
}

export function stopBackground(actor?: string) {
  if (!supported()) return;
  void binding.db.transaction("rw", binding, async () => {
    if (!actor || (await binding.get("current"))?.actor === actor) await binding.delete("current");
  }).catch(() => undefined);
}

// Complete the handoff before React restores a cart, even on an offline boot.
export async function reconcileBackground() {
  removeTrialCarts();
  if (!window.indexedDB) return;
  await Promise.allSettled([removeTrialReplicas(), removeTrialDrafts(), removeTrialPages(), removeTrialWork()]);
  if (!navigator.locks) return;
  await navigator.locks.request(syncLock, async () => {
    for (const row of await carts.toArray()) {
      if (!row.progressed) continue;
      if (row.id === CART_PREFIX + row.actor + ":" + row.branchId && localStorage.getItem(row.id) === row.source) {
        const q = row.remaining;
        await drafts.put(q.base, draftKey(row.actor + ":" + row.branchId));
        if (localStorage.getItem(row.id) !== row.source) continue;
        if (q.pending.length || q.submitKey) localStorage.setItem(row.id, JSON.stringify(q));
        else localStorage.removeItem(row.id);
      }
      await carts.delete(row.id);
    }
  });
}

async function mirror(owner: Binding) {
  const prefix = CART_PREFIX + owner.actor + ":";
  const hasCart = await binding.db.transaction("rw", binding, carts, async () => {
    const active = await binding.get("current");
    if (active?.scope !== owner.scope || active.actor !== owner.actor || active.expires <= Date.now()) return false;
    const previous = await carts.where("actor").equals(owner.actor).toArray();
    const seen = new Set<string>();
    if (owner.cart) {
      for (let i = 0; i < localStorage.length; i++) {
        const id = localStorage.key(i);
        if (!id?.startsWith(prefix)) continue;
        const source = localStorage.getItem(id);
        const branchId = id.slice(prefix.length);
        if (!source) continue;
        try { cartSize(owner, { branch: { id: branchId }, raw: source }); }
        catch { continue; } // Leave invalid local state for the UI to resolve.
        const old = previous.find(row => row.id === id);
        seen.add(id);
        if (old?.source === source) continue;
        await carts.put({ id, actor: owner.actor, scope: owner.scope, branchId, source, remaining: JSON.parse(source) });
      }
    }
    for (const old of previous) if (!seen.has(old.id) && !old.progressed) await carts.delete(old.id);
    return seen.size > 0;
  });
  if (hasCart || (!owner.branch && await pending.where("scope").equals(owner.scope).count())) scheduleSync();
}

export function watchBackground(user: User) {
  if (!supported()) return;
  let disposed = false;
  const ready = binding.db.transaction("rw", binding, async () => {
    if (user.offlineBoot) {
      const active = await binding.get("current");
      if (active?.actor === user.id && active.branch === user.posBranchId &&
          (!user.workspaceScope || active.scope === user.workspaceScope)) return active;
      return;
    }
    if (!user.workspaceScope) { await binding.delete("current"); return; }
    const owner = { actor: user.id, scope: user.workspaceScope, branch: user.posBranchId,
      cart: !!user.permissions?.includes("request.submit"), expires: Date.now() + offlineWindow };
    await binding.put(owner, "current");
    return owner;
  });
  const refresh = () => {
    void ready.then(owner => { if (owner && !disposed) return mirror(owner); }).catch(() => undefined);
  };
  const hidden = () => { if (document.visibilityState === "hidden") refresh(); };
  refresh();
  window.addEventListener(CART_UPDATED, refresh);
  window.addEventListener("pagehide", refresh);
  document.addEventListener("visibilitychange", hidden);
  return () => {
    disposed = true;
    window.removeEventListener(CART_UPDATED, refresh);
    window.removeEventListener("pagehide", refresh);
    document.removeEventListener("visibilitychange", hidden);
  };
}
