import { CART_DRAINED, hasPendingCart } from "./cart-storage";

// Capture this before session lookup. Another tab can activate a release while
// we are logging in. A first install (no original controller) needs no reload.
function serviceWorkers() {
  try { return navigator.serviceWorker; } catch { return undefined; }
}
const container = serviceWorkers();
const initialController = container?.controller;

export function watchAppUpdates(
  actor?: string,
  workers = container,
  original = initialController,
  reload = () => window.location.reload(),
) {
  if (!workers) return;
  const service = workers;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const stop = () => lifetime.abort();
  let registration: ServiceWorkerRegistration | undefined;
  let requested: ServiceWorker | undefined;

  // User-initiated writes start with a gesture, before CSRF lookup or the
  // actual save. Never infer that an idle interval means editing has ended.
  for (const type of ["pointerdown", "keydown", "click", "input", "change", "submit"]) {
    window.addEventListener(type, stop, { capture: true, signal });
  }

  function applyWhenSafe() {
    if (signal.aborted || !navigator.onLine || document.hidden || hasPendingCart(actor)) return;
    if (original && service.controller && service.controller !== original) {
      stop();
      reload();
      return;
    }
    const waiting = registration?.waiting;
    if (!waiting || waiting === requested || waiting.state !== "installed") return;
    requested = waiting;
    waiting.postMessage({ type: "SKIP_WAITING" });
  }

  function watchInstall() {
    registration?.installing?.addEventListener("statechange", applyWhenSafe, { signal });
    applyWhenSafe();
  }

  async function check() {
    if (signal.aborted || !navigator.onLine) return;
    try {
      if (!registration) {
        registration = await service.register("/sw.js", { updateViaCache: "none" });
        if (signal.aborted) return;
        registration.addEventListener("updatefound", watchInstall, { signal });
        watchInstall();
      } else applyWhenSafe();
      if (!signal.aborted && registration.active && !registration.installing && !registration.waiting) {
        await registration.update();
      }
    } catch {
      // An unavailable update server must not prevent login or offline startup.
      // The next connection or launch will retry.
    }
  }

  service.addEventListener("controllerchange", applyWhenSafe, { signal });
  window.addEventListener(CART_DRAINED, applyWhenSafe, { signal });
  window.addEventListener("storage", applyWhenSafe, { signal });
  window.addEventListener("online", check, { signal });
  document.addEventListener("visibilitychange", applyWhenSafe, { signal });
  void check();
  return stop;
}
