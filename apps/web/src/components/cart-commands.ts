import type { BranchNames } from "../branch-name";
export type ApiError = Error & { status?: number };
export type Branch = BranchNames & { id: string; code: string };
export type CatalogItem = { localImage?: string; units?: ItemUnit[]; branchItemId: string; sku: string; barcode: string | null; imageAvailable: boolean; imageUrl: string | null; categoryId: string; nameAr: string; nameEn: string; nameUr: string; baseUnit: { code: string; nameAr: string; nameEn: string } | null };
export type CatalogPage = { page: number; pageSize: number; total: number; data: CatalogItem[] };
export type ItemUnit = { id: string; code: string; nameAr: string; nameEn: string; isBaseUnit: boolean };
export type RequestLine = { units?: ItemUnit[]; id: string; branchItemId: string; itemId: string; itemUnitId: string; item: { nameAr: string; nameEn: string; nameUr: string }; sku: string; unit: { code: string; nameAr: string; nameEn: string }; requestedQuantity: string; lineStatus: "active" | "excluded"; addedAfterFirstSubmission: boolean };
export type RequestDetail = { id: string; decisionReason?: string | null; requestNumber: string; branch: Branch; status: "draft" | "returned" | "pending_approval" | "ready" | "approved" | "rejected" | "cancelled" | "sent_to_warehouse" | "preparing" | "dispatched" | "completed"; rowVersion: number; submittedAt: string | null; items: RequestLine[] };

export type Command = { key: string; kind: "add" | "edit" | "remove"; line: RequestLine };
export type Queue = { submitKey?: string; base: RequestDetail | null; branch: Branch | null; pending: Command[] };
type Delta = { id: string; rowVersion: number; changedLineId: string };
type BatchReply = { id: string; rowVersion: number; changes: { key: string; changedLineId: string }[] };
export type Reply = (RequestDetail & { firstLineSaved?: boolean; submissionKey?: string }) | Delta | BatchReply;
export type Send = (path: string, method: "POST" | "PATCH" | "DELETE", body: unknown, key: string) => Promise<Reply>;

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

export function project(q: Queue): RequestDetail | null {
  if (!q.pending.length || !q.branch) return q.base;
  const start: RequestDetail = q.base ?? { id: "", branch: q.branch, status: "draft",
    requestNumber: "", rowVersion: 0, submittedAt: null, items: [] };
  return q.pending.reduce((cart, op) => apply(cart, op), start);
}

export async function sendHead(q: Queue, send: Send, batch = true) {
  const op = q.pending[0]!;
  // Create/resume first, checking for an unseen draft before any bulk writes.
  const submitKey = q.pending.length <= 100 ? q.submitKey : undefined;
  if (batch && q.base && (q.pending.length > 1 || submitKey)) {
    const commands = q.pending.slice(0, 100).map(({ key, kind, line }) => ({
      key, kind, branchItemId: line.branchItemId,
      ...(kind !== "remove" && { itemUnitId: line.itemUnitId, requestedQuantity: line.requestedQuantity }),
    }));
    const data = { expectedRowVersion: q.base.rowVersion, status: q.base.status, commands };
    const root = "/api/v1/requisitions/" + q.base.id;
    try {
      if (submitKey) {
        const response = await send(root + "/cart-submit", "POST", data, submitKey);
        if (!response || !("branch" in response) || response.id !== q.base.id ||
            response.branch?.id !== q.base.branch.id || response.submissionKey !== submitKey ||
            !response.status || response.status === "draft" || !Number.isInteger(response.rowVersion) ||
            response.rowVersion < q.base.rowVersion + commands.length + 1 || !response.requestNumber) {
          throw Object.assign(new Error("Submission not confirmed"), { status: 502 });
        }
        return response;
      }
      const response = await send(root + "/cart-batch", "POST", data, op.key);
      if (!response || !("changes" in response) || !Array.isArray(response.changes) ||
          response.changes.length !== commands.length) {
        throw Object.assign(new Error("Incomplete cart response"), { status: 502 });
      }
      return response;
    } catch (error) {
      // Isolate an invalid line for correction, replay a previously saved prefix,
      // or use the old endpoint during a rolling deploy. Never bypass auth errors.
      if (![400, 404, 409].includes((error as ApiError).status ?? 0)) throw error;
    }
  }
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

export function acknowledge(q: Queue, reply: Reply): Queue {
  const [head, ...rest] = q.pending;
  if (!head || !reply?.id || !Number.isInteger(reply.rowVersion)) throw new Error("Invalid cart response");
  if ("changes" in reply) {
    let base = q.base;
    if (!base || reply.id !== base.id || !reply.changes.length || reply.rowVersion !== base.rowVersion + reply.changes.length)
      throw Object.assign(new Error("Cart changed"), { status: 409 });
    for (const [i, change] of reply.changes.entries()) {
      const command = q.pending[i];
      if (!command || change.key !== command.key || !change.changedLineId)
        throw Object.assign(new Error("Cart changed"), { status: 409 });
      base = apply(base, command, change.changedLineId);
    }
    return { ...q, base: { ...base, rowVersion: reply.rowVersion }, pending: q.pending.slice(reply.changes.length) };
  }
  if ("changedLineId" in reply) {
    if (!q.base || q.base.id !== reply.id || reply.rowVersion !== q.base.rowVersion + 1 || !reply.changedLineId) {
      throw Object.assign(new Error("Cart changed"), { status: 409 });
    }
    return { ...q, base: { ...apply(q.base, head, reply.changedLineId), rowVersion: reply.rowVersion }, pending: rest };
  }
  if (q.base && q.submitKey && reply.submissionKey === q.submitKey && reply.status !== "draft" && reply.id === q.base.id &&
      reply.branch.id === q.base.branch.id && reply.rowVersion >= q.base.rowVersion + q.pending.length + 1) {
    return { branch: reply.branch, base: null, pending: [] };
  }
  if (reply.branch.id !== q.branch?.id || !["draft","returned"].includes(reply.status)) {
    throw Object.assign(new Error("Cart changed"), { status: 409 });
  }
  // The server located an existing draft. Persist the second step before sending it.
  const resume = !q.base && reply.firstLineSaved === false;
  const matching = reply.items.find(x => x.branchItemId === head.line.branchItemId && x.lineStatus === "active");
  if (matching && head.line.units) matching.units = head.line.units;
  return { ...q, base: reply, branch: reply.branch, pending: resume ? [{ ...head, key: crypto.randomUUID() }, ...rest] : rest };
}
