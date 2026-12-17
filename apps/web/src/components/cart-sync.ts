import { useEffect, useRef, useState } from "react";
import { CART_DRAINED, CART_PREFIX } from "../cart-storage";
import type { BranchNames } from "../branch-name";
export type ApiError = Error & { status?: number };
export type Branch = BranchNames & { id: string; code: string };
export type CatalogItem = { units?: ItemUnit[]; branchItemId: string; sku: string; barcode: string | null; imageAvailable: boolean; imageUrl: string | null; categoryId: string; nameAr: string; nameEn: string; nameUr: string; baseUnit: { code: string; nameAr: string; nameEn: string } | null };
export type CatalogPage = { page: number; pageSize: number; total: number; data: CatalogItem[] };
export type ItemUnit = { id: string; code: string; nameAr: string; nameEn: string; isBaseUnit: boolean };
export type RequestLine = { units?: ItemUnit[]; id: string; branchItemId: string; itemId: string; itemUnitId: string; item: { nameAr: string; nameEn: string; nameUr: string }; sku: string; unit: { code: string; nameAr: string; nameEn: string }; requestedQuantity: string; lineStatus: "active" | "excluded"; addedAfterFirstSubmission: boolean };
export type RequestDetail = { id: string; decisionReason?: string | null; requestNumber: string; branch: Branch; status: "draft" | "returned" | "pending_approval" | "ready" | "approved" | "rejected" | "cancelled" | "sent_to_warehouse" | "preparing" | "dispatched" | "completed"; rowVersion: number; submittedAt: string | null; items: RequestLine[] };

type Command = { key: string; kind: "add" | "edit" | "remove"; line: RequestLine };
type Queue = { base: RequestDetail | null; branch: Branch | null; pending: Command[] };
type Delta = { id: string; rowVersion: number; changedLineId: string };
type Reply = (RequestDetail & { firstLineSaved?: boolean }) | Delta;
type Send = (path: string, method: "POST" | "PATCH" | "DELETE", body: unknown, key: string) => Promise<Reply>;
type Failure = { message: string; status: number };
const empty: Queue = { base: null, branch: null, pending: [] };

function apply(cart: RequestDetail, command: Command, changedLineId?: string): RequestDetail {
  const { kind, line } = command;
  const index = cart.items.findIndex(x => x.lineStatus === "active" && x.branchItemId === line.branchItemId);
  const items = cart.items.slice();
  if (kind === "remove") {
    if (index >= 0) items.splice(index, 1);
  } else {
    const previous = items[index];
    const updated = { ...line, id: changedLineId ?? previous?.id ?? line.id,
      addedAfterFirstSubmission: previous?.addedAfterFirstSubmission ?? cart.status === "returned" };
    if (index < 0) items.push(updated);
    else items[index] = updated;
  }
  return { ...cart, items };
}

function project(q: Queue): RequestDetail | null {
  if (!q.pending.length || !q.branch) return q.base;
  const start: RequestDetail = q.base ?? { id: "", branch: q.branch, status: "draft",
    requestNumber: "", rowVersion: 0, submittedAt: null, items: [] };
  return q.pending.reduce((cart, op) => apply(cart, op), start);
}

async function sendHead(q: Queue, send: Send) {
  const op = q.pending[0]!;
  const { branchItemId, itemUnitId, requestedQuantity } = op.line;
  const data = { branchItemId, itemUnitId, requestedQuantity };
  const request = q.base;
  if (!request) {
    return send("/api/v1/requisitions", "POST", { branchId: q.branch!.id, firstLine: data }, op.key);
  }
  const root = "/api/v1/requisitions/" + request.id;
  const body = { ...data, expectedRowVersion: request.rowVersion };
  if (op.kind === "add") {
    return send(root + (request.status === "returned" ? "/returned-items" : "/items"), "POST", body, op.key);
  }
  // A queued edit may refer to a line whose real ID only just arrived.
  const target = request.items.find(x => x.lineStatus === "active" && x.branchItemId === branchItemId);
  if (!target) throw Object.assign(new Error("Cart changed"), { status: 409 });
  const path = root + "/items/" + target.id;
  return op.kind === "edit" ? send(path, "PATCH", body, op.key)
    : send(path + "?expectedRowVersion=" + request.rowVersion, "DELETE", undefined, op.key);
}

function acknowledge(q: Queue, reply: Reply): Queue {
  const [head, ...rest] = q.pending;
  if (!head || !reply?.id || !Number.isInteger(reply.rowVersion)) throw new Error("Invalid cart response");
  if ("changedLineId" in reply) {
    if (!q.base || q.base.id !== reply.id || reply.rowVersion !== q.base.rowVersion + 1 || !reply.changedLineId) {
      throw Object.assign(new Error("Cart changed"), { status: 409 });
    }
    return { ...q, base: { ...apply(q.base, head, reply.changedLineId), rowVersion: reply.rowVersion }, pending: rest };
  }
  if (reply.branch.id !== q.branch?.id || !["draft","returned"].includes(reply.status)) {
    throw Object.assign(new Error("Cart changed"), { status: 409 });
  }
  // The server located an existing draft. Persist the second step before sending it.
  const resume = !q.base && reply.firstLineSaved === false;
  const matching = reply.items.find(x => x.branchItemId === head.line.branchItemId && x.lineStatus === "active");
  if (matching && head.line.units) matching.units = head.line.units;
  return { base: reply, branch: reply.branch, pending: resume ? [{ ...head, key: crypto.randomUUID() }, ...rest] : rest };
}

export const cartKey = (actor: string, branch: string) => CART_PREFIX + actor + ":" + branch;
export function useCartSync(actor: string | undefined, online: boolean, send: Send) {
  const [queue, setQueue] = useState<Queue>(empty);
  const ref = useRef(queue);
  const raw = useRef<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [retry, setRetry] = useState(0);
  const attempts = useRef(0);
  const sender = useRef(send);
  sender.current = send;
  const commit = (q: Queue) => {
    const branch = q.branch ?? ref.current.branch;
    if (actor && branch) {
      try {
        const key = cartKey(actor, branch.id);
        if (localStorage.getItem(key) !== raw.current) {
          setFailure({ status: -2, message: "" });
          return false;
        }
        const next = q.pending.length ? JSON.stringify(q) : null;
        if (next) localStorage.setItem(key, next);
        else {
          localStorage.removeItem(key);
          // The browser only emits the native storage event in other tabs.
          if (raw.current) window.dispatchEvent(new Event(CART_DRAINED));
        }
        raw.current = next;
      } catch {
        setFailure({ status: -1, message: "" });
        return false;
      }
    }
    ref.current = q;
    setQueue(q);
    return true;
  };
  const restore = (branch: Branch | null, base: RequestDetail | null = null) => {
    if (ref.current.pending.length) return;
    setFailure(null);
    raw.current = null;
    let q: Queue = { branch, base, pending: [] };
    if (actor && branch) {
      try {
        const stored = localStorage.getItem(cartKey(actor, branch.id));
        if (stored) {
          const parsed = JSON.parse(stored) as Queue;
          if (parsed.branch?.id !== branch.id || (parsed.base && parsed.base.branch.id !== branch.id)
            || !Array.isArray(parsed.pending) || !parsed.pending.length ||
            parsed.pending.some(op => !op.line?.unit || !op.key || !["edit","add","remove"].includes(op.kind))) throw new Error();
          q = parsed;
          raw.current = stored;
        }
      } catch { setFailure({ status: -1, message: "" }); }
    }
    ref.current = q;
    setQueue(q);
  };
  const enqueue = (branch: Branch, kind: Command["kind"], line: RequestLine) => {
    const q = ref.current;
    if ((failure && !transient) || (q.branch && q.branch.id !== branch.id)) return false;
    return commit({ ...q, branch, pending: [...q.pending, { key: crypto.randomUUID(), kind, line }] });
  };
  const head = queue.pending[0];
  const transient = !!failure && (failure.status === 0 || failure.status >= 500 || [408,429].includes(failure.status));
  useEffect(() => {
    if (!head || !online || failure) return;
    let active = true;
    const snapshot = ref.current;
    void sendHead(snapshot, sender.current).then(reply => {
      if (!active || ref.current.pending[0]?.key !== head.key) return;
      if (commit(acknowledge(ref.current, reply))) attempts.current = 0;
    }).catch((error: ApiError) => {
      if (active) setFailure({ message: error.message, status: error.status ?? 0 });
    });
    return () => { active = false; };
  }, [head, online, failure, retry]);

  const retryNow = () => { setFailure(null); setRetry(x => x + 1); };
  useEffect(() => {
    if (!online || !transient || !head || attempts.current >= 5) return;
    const timer = window.setTimeout(() => { attempts.current++; retryNow(); }, 1000 * 2 ** attempts.current);
    return () => window.clearTimeout(timer);
  }, [online, transient, head, retry]);

  const correct = (quantity: string, unit: ItemUnit) => {
    if (failure?.status !== 400 || !head || head.kind === "remove") return;
    const line = { ...head.line, requestedQuantity: quantity, unit, itemUnitId: unit.id };
    const revised = { ...head, key: crypto.randomUUID(), line };
    if (commit({ ...ref.current, pending: [revised, ...ref.current.pending.slice(1)] })) retryNow();
  };
  const discard = async (read: (id: string) => Promise<RequestDetail>) => {
    const q = ref.current;
    const current = q.base ? await read(q.base.id) : null;
    const base = current && ["draft","returned"].includes(current.status) ? current : null;
    if (commit({ branch: q.branch, base, pending: [] })) setFailure(null);
  };
  return { request: project(queue), pending: queue.pending.length, failure, transient, retryNow,
    enqueue, restore, discard, correct, canCorrect: failure?.status === 400 && head?.kind !== "remove", failedLine: head?.line };
}
