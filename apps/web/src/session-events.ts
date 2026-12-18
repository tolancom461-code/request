export const CATALOG_CHANGED = "catalog-changed";
export const WORKFLOW_CHANGED = "workflow-changed";
export const SESSION_EXPIRED_EVENT = "restaurant:session-expired";
export const PAGE_PERMISSION_DENIED_EVENT = "restaurant:page-permission-denied";

export function accountDisabled(body: unknown) {
  return !!body && typeof body === "object" && "code" in body && body.code === "ACCOUNT_DISABLED";
}

export function endSession(disabled = false) {
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { disabled } }));
}

export function notifySessionExpired(status: number, body: unknown) {
  if (
    status === 401 && body && typeof body === "object" &&
    (accountDisabled(body) || ("message" in body && body.message === "Authentication is required."))
  ) {
    endSession(accountDisabled(body));
  }
}

// EventSource cannot expose a 401 response body. Recheck the session on failure
// and when a suspended mobile app or browser tab becomes active again.
export function watchSession(recheck: () => void) {
  let stream: EventSource | undefined;
  let retry: number | undefined;
  function connect() {
    if (typeof EventSource === "undefined") return;
    stream = new EventSource("/api/v1/auth/events");
    for (const kind of [CATALOG_CHANGED,WORKFLOW_CHANGED]) {
      stream.addEventListener(kind, () => window.dispatchEvent(new Event(kind)));
    }
    stream.addEventListener("account-disabled", () => {
      stream?.close();
      endSession(true);
    });
    stream.onerror = () => {
      stream?.close();
      recheck();
      retry = window.setTimeout(connect, 15000);
    };
  }
  const visible = () => { if (document.visibilityState === "visible") recheck(); };
  const restored = (event: PageTransitionEvent) => { if (event.persisted) recheck(); };
  window.addEventListener("online", recheck);
  window.addEventListener("pageshow", restored);
  document.addEventListener("visibilitychange", visible);
  connect();
  return () => {
    window.clearTimeout(retry);
    stream?.close();
    window.removeEventListener("online", recheck);
    window.removeEventListener("pageshow", restored);
    document.removeEventListener("visibilitychange", visible);
  };
}

export function notifyApiAccess(status: number, body: unknown, method = "GET") {
  notifySessionExpired(status, body);
  if (status !== 403 || method.toUpperCase() !== "GET" || !body || typeof body !== "object") return;
  const permissionDenied = ("code" in body && body.code === "PERMISSION_REQUIRED") ||
    ("message" in body && body.message === "Required permission is missing.");
  if (permissionDenied) {
    window.dispatchEvent(new Event(PAGE_PERMISSION_DENIED_EVENT));
  }
}
