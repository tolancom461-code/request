import { useEffect, useRef, useState } from "react";
import { CART_DRAINED, CART_PREFIX, CART_RETRY, CART_UPDATED } from "../cart-storage";
import { requestStorageOnce } from "../offline-db";
import { saveDraft } from "../branch-cache";
import { acknowledge, project, sendHead, type ApiError, type Branch, type Command,
  type ItemUnit, type Queue, type RequestDetail, type RequestLine, type Send } from "./cart-commands";
export * from "./cart-commands";

type Failure = { message: string; status: number };
const empty: Queue = { base: null, branch: null, pending: [] };

export const cartKey = (actor: string, branch: string) => CART_PREFIX + actor + ":" + branch;
export function useCartSync(actor: string | undefined, online: boolean, send: Send, local = false) {
  const [submitted, setSubmitted] = useState<RequestDetail | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  const mirror = (q: Queue) => {
    if (actor && local && q.branch) {
      void saveDraft(actor, q.branch.id, q.base).catch(() => setStorageWarning(true));
    }
  };
  const [queue, setQueue] = useState<Queue>(empty);
  const ref = useRef(queue);
  const raw = useRef<string | null>(null);
  const unseenDraft = useRef<string | null>(null);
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
        const next = q.pending.length || q.submitKey ? JSON.stringify(q) : null;
        if (next) { localStorage.setItem(key, next); requestStorageOnce(); }
        else {
          localStorage.removeItem(key);
          // The browser only emits the native storage event in other tabs.
          if (raw.current) window.dispatchEvent(new Event(CART_DRAINED));
        }
        raw.current = next;
        window.dispatchEvent(new Event(CART_UPDATED));
      } catch {
        setFailure({ status: -1, message: "" });
        return false;
      }
    }
    mirror(q);
    ref.current = q;
    setQueue(q);
    return true;
  };
  const restore = (branch: Branch | null, base: RequestDetail | null = null) => {
    if (ref.current.pending.length || ref.current.submitKey) return;
    setFailure(null);
    raw.current = null;
    unseenDraft.current = null;
    let q: Queue = { branch, base, pending: [] };
    if (actor && branch) {
      try {
        const stored = localStorage.getItem(cartKey(actor, branch.id));
        if (stored) {
          const parsed = JSON.parse(stored) as Queue;
          if (parsed.branch?.id !== branch.id || (parsed.base && parsed.base.branch.id !== branch.id)
            || !Array.isArray(parsed.pending) || (!parsed.pending.length && !parsed.submitKey) ||
            (parsed.submitKey && (typeof parsed.submitKey !== "string" || (!parsed.pending.length && !parsed.base))) ||
            parsed.pending.some(op => !op.line?.unit || !op.key || !["edit","add","remove"].includes(op.kind))) throw new Error();
          if (parsed.submitKey && !local) throw new Error("Branch access required");
          q = parsed;
          raw.current = stored;
        }
      } catch { setFailure({ status: -1, message: "" }); }
    }
    mirror(q);
    ref.current = q;
    setQueue(q);
  };
  const enqueue = (branch: Branch, kind: Command["kind"], line: RequestLine) => {
    const q = ref.current;
    if (q.submitKey || (failure && !transient) || (q.branch && q.branch.id !== branch.id)) return false;
    return commit({ ...q, branch, pending: [...q.pending, { key: crypto.randomUUID(), kind, line }] });
  };
  const queueSubmit = () => {
    const q = ref.current;
    if (!local || q.submitKey || (failure && !transient) ||
      !project(q)?.items.some(item => item.lineStatus === "active")) return false;
    return commit({ ...q, submitKey: crypto.randomUUID() });
  };
  const head = queue.pending[0];
  const submission = !head && queue.submitKey;
  const transient = !!failure && (failure.status === 0 || failure.status >= 500 || [408,429].includes(failure.status));
  useEffect(() => {
    if (!head || !online || failure) return;
    let active = true;
    const snapshot = ref.current;
    void sendHead(snapshot, sender.current, local).then(reply => {
      if (!active || ref.current.pending[0]?.key !== head.key) return;
      // Do not merge or submit unseen lines if a different device created a draft.
      if (local && !snapshot.base && "branch" in reply && reply.firstLineSaved === false &&
        reply.branch.id === snapshot.branch?.id && reply.items.some(item => item.lineStatus === "active")) {
        unseenDraft.current = reply.id;
        setFailure({ message: "Cart changed", status: 409 });
        return;
      }
      const next = acknowledge(ref.current, reply);
      if (commit(next)) {
        attempts.current = 0;
        if (!next.base && "branch" in reply) setSubmitted(reply);
      }
    }).catch((error: ApiError) => {
      if (active) setFailure({ message: error.message, status: error.status ?? 0 });
    });
    return () => { active = false; };
  }, [head, online, failure, retry]);

  useEffect(() => {
    if (!submission || !online || failure) return;
    const request = ref.current.base;
    if (!request) return;
    let active = true;
    const action = request.status === "returned" ? "resubmit" : "submit";
    void sender.current("/api/v1/requisitions/" + request.id + "/" + action, "POST",
      { expectedRowVersion: request.rowVersion }, submission).then(reply => {
      if (!active || ref.current.submitKey !== submission) return;
      if (!("branch" in reply) || reply.id !== request.id || reply.branch.id !== request.branch.id ||
        reply.rowVersion <= request.rowVersion || reply.status === "draft") {
        throw Object.assign(new Error("Submission not confirmed"), { status: 409 });
      }
      if (commit({ branch: request.branch, base: null, pending: [] })) {
        attempts.current = 0;
        setSubmitted(reply);
      }
    }).catch((error: ApiError) => {
      if (active) setFailure({ message: error.message, status: error.status ?? 0 });
    });
    return () => { active = false; };
  }, [submission, online, failure, retry]);

  const retryNow = () => { setFailure(null); setRetry(x => x + 1); };
  useEffect(() => {
    if (!online || !transient || (!head && !submission) || (!local && attempts.current >= 5)) return;
    const timer = window.setTimeout(() => { attempts.current++; retryNow(); }, 1000 * 2 ** Math.min(5, attempts.current));
    return () => window.clearTimeout(timer);
  }, [online, transient, head, submission, retry, local]);

  useEffect(() => {
    if (online && local && transient) retryNow();
  }, [online]);

  // An in-flight request already has a sender. Only wake a delayed retry,
  // preserving its original operation key and all conflict checks.
  useEffect(() => {
    if (!actor || !online || !transient || (!head && !submission)) return;
    const retryCart = (event: Event) => {
      if ((event as CustomEvent<string>).detail === actor) retryNow();
    };
    window.addEventListener(CART_RETRY, retryCart);
    return () => window.removeEventListener(CART_RETRY, retryCart);
  }, [actor, online, transient, head, submission]);

  const correct = (quantity: string, unit: ItemUnit) => {
    if (failure?.status !== 400 || !head || head.kind === "remove") return;
    const line = { ...head.line, requestedQuantity: quantity, unit, itemUnitId: unit.id };
    const revised = { ...head, key: crypto.randomUUID(), line };
    if (commit({ ...ref.current, pending: [revised, ...ref.current.pending.slice(1)] })) retryNow();
  };
  const discard = async (read: (id: string) => Promise<RequestDetail>) => {
    const q = ref.current;
    const id = q.base?.id ?? unseenDraft.current;
    const current = id && failure?.status !== 404 ? await read(id) : null;
    unseenDraft.current = null;
    const base = current && ["draft","returned"].includes(current.status) ? current : null;
    if (commit({ branch: q.branch, base, pending: [] })) setFailure(null);
  };
  return { queueSubmit, submitting: !!queue.submitKey, submitted, storageWarning,
    request: project(queue), pending: queue.pending.length + Number(!!queue.submitKey), failure, transient, retryNow,
    enqueue, restore, discard, correct, canCorrect: failure?.status === 400 && !!head && head.kind !== "remove", failedLine: head?.line };
}
