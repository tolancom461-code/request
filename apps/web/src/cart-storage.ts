export const CART_PREFIX = "rom.cart.v1:";
export const CART_UPDATED = "rom:cart-updated";
export const CART_DRAINED = "rom:cart-drained";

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
