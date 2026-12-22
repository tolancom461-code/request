// Only the optional panel subscribes. Keep the default fetch path untouched.
const actions = {
  csrf: ["الحماية", "CSRF", "تحفظ"],
  cart: ["حفظ السلة", "Cart", "ٹوکری"],
  submit: ["تقديم الطلب", "Submit", "درخواست بھیجیں"],
  inbox: ["الوارد", "Inbox", "ان باکس"],
  approve: ["اعتماد الطلب", "Approve", "منظوری"],
  queue: ["طابور المستودع", "Queue", "گودام کی فہرست"],
  prices: ["الأسعار", "Prices", "قیمتیں"],
  save: ["حفظ المستودع", "Warehouse save", "گودام میں محفوظ کریں"],
  issue: ["إصدار القائمة", "Issue", "فہرست جاری کریں"],
};
const fields = ["rom","access","session","grants","transaction","tx_open","tx_close","pricing","db","db_max"] as const;
export type Measurement = {
  label: string[];
  elapsed: number;
  calls?: number;
  phases: Partial<Record<typeof fields[number], number>>;
};
type Listener = { scope: string; record: (entry: Measurement) => void };
let active: Listener | undefined;

export function watchTimings(listener: Listener) {
  active = listener;
  return () => { if (active === listener) active = undefined; };
}

function action(path: string, method: string) {
  const route = path.split("?")[0];
  if (route === "/api/v1/auth/csrf") return actions.csrf;
  if (method === "GET") {
    if (route === "/api/v1/operations/inbox") return actions.inbox;
    if (route === "/api/v1/operations/prices") return actions.prices;
    if (route === "/api/v1/operations/warehouse") return actions.queue;
    return;
  }
  if (route === "/api/v1/operations/warehouse") return actions.save;
  if (route === "/api/v1/operations/issue") return actions.issue;
  if (/^\/api\/v1\/manager\/requests\/[^/]+\/approve$/.test(route)) return actions.approve;
  if (/^\/api\/v1\/requisitions\/[^/]+\/(submit|resubmit|cart-submit)$/.test(route)) return actions.submit;
  if (/^\/api\/v1\/requisitions(\/|$)/.test(route)) return actions.cart;
}

export function workspaceRequest(scope: string, path: string, init: RequestInit) {
  const listener = active;
  if (!listener || scope !== listener.scope) return fetch(path, init);
  const label = action(path, init.method ?? "GET");
  if (!label) return fetch(path, init);
  const start = performance.now();
  return fetch(path, init).then(response => {
    // Don't let a late response appear after a user change or let a diagnostic
    // failure cause a successful write to be replayed.
    if (active !== listener || !response.ok) return response;
    try {
      const elapsed = performance.now() - start;
      const header = response.headers.get("Server-Timing") ?? "";
      const phases: Measurement["phases"] = {};
      let calls: number | undefined;
      for (const part of header.split(",")) {
        const match = /^(\w+);dur=(\d+(?:\.\d+)?)(?:;desc="(\d+) calls")?$/.exec(part.trim());
        const key = fields.find(field => field === match?.[1]);
        if (!key || !match || !Number.isFinite(Number(match[2]))) continue;
        phases[key] = Number(match[2]);
        if (key === "db" && match[3]) calls = Number(match[3]);
      }
      if (phases.rom !== undefined) listener.record({ label, elapsed, phases, calls });
    } catch { /* Measurement is optional. */ }
    return response;
  });
}
