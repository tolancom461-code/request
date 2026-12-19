// Fixed cutover from trial carts. This is NOT the application build number.
export const CART_GENERATION = "2";
export const CART_PREFIX = "rom.cart.v" + CART_GENERATION + ":";
export const TRIAL_CART_PREFIX = "rom.cart.v1:";

export function removeTrialCarts() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(TRIAL_CART_PREFIX)) localStorage.removeItem(key);
    }
  } catch { /* Blocked storage cannot be replayed. Retry at the next boot. */ }
}
export const CART_UPDATED = "rom:cart-updated";
export const CART_DRAINED = "rom:cart-drained";
export const CART_RETRY = "rom:cart-retry";

// Inspect only this account's keys. A draft without a submitKey must never
// become a submission just because someone chooses to sync before leaving.
export function pendingCartState(actor: string): "submission" | "edits" | "unknown" | null {
  const prefix = CART_PREFIX + actor + ":";
  let edits = false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const queue = JSON.parse(raw);
      if (queue?.submitKey) return "submission";
      if (!Array.isArray(queue?.pending) || !queue.pending.length) return "unknown";
      edits = true;
    }
    return edits ? "edits" : null;
  } catch {
    return "unknown";
  }
}

// A key exists only while operations are unacknowledged, even before POS mounts.
export function hasPendingCart(actor?: string) {
  const prefix = actor ? CART_PREFIX + actor + ":" : CART_PREFIX;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith(prefix)) return true;
    }
    return false;
  } catch {
    // If the queue cannot be inspected, don't force a reload.
    return true;
  }
}
