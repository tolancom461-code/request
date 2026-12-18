import type { Owner } from "./pending-backup";

export function resourceFor(path: string, method: string, body: Record<string, unknown>) {
  const request = /^\/api\/v1\/(manager|warehouse)\/requests\/([a-f\d-]{36})\/(.+)$/i.exec(path);
  if (request) {
    const [, area, id, action] = request;
    const versioned = Number.isSafeInteger(body.expectedRowVersion) && Number(body.expectedRowVersion) > 0;
    const manager = method === "POST" ? /^(approve|return|reject|items\/[a-f\d-]{36}\/exclude)$/i
      : method === "PATCH" ? /^items\/[a-f\d-]{36}$/i : null;
    if (area === "manager" && versioned && manager?.test(action!)) return id;
    if (area === "warehouse" && method === "POST") {
      if (versioned && /^(start-preparation|mark-ready|dispatch|complete)$/.test(action!)) return id;
      if (/^purchasing\/(plan|issue)$/.test(action!) && Number.isSafeInteger(body.expectedRevision) && Number(body.expectedRevision) >= 0) return id;
      if (action === "purchasing/receipts" && typeof body.operationId === "string" && body.operationId) return id;
    }
  }
  const master = /^\/api\/v1\/admin\/(branches|suppliers|units|categories)(?:\/([a-f\d-]{36}))?$/.exec(path);
  if (master) {
    if (method === "PATCH" && master[2] && body.offlineBefore) return path;
    const code = body.code ?? body.supplierCode;
    if (method === "POST" && !master[2] && typeof code === "string" && code.trim()) return path + ":" + code.trim().toLowerCase();
  }
  if (method === "PATCH" && /^\/api\/v1\/admin\/branches\/[a-f\d-]{36}\/pos$/.test(path) && Number.isInteger(body.revision)) return path;
  return undefined;
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const isId = (value: unknown) => typeof value === "string" && uuid.test(value);
export function cartSize(owner: Owner, cart: { branch: { id: string }; raw: string }) {
  const branch = cart.branch.id;
  const q = JSON.parse(cart.raw);
  if (!owner.cart || !isId(branch) || (owner.branch && branch !== owner.branch) ||
      q.branch?.id !== branch || !Array.isArray(q.pending) ||
      (q.submitKey !== undefined && !isId(q.submitKey)) ||
      (!q.pending.length && (!q.submitKey || !q.base)) ||
      (q.base && (!isId(q.base.id) || q.base.branch.id !== branch ||
        !["draft","returned"].includes(q.base.status) || !Number.isSafeInteger(q.base.rowVersion) ||
        !Array.isArray(q.base.items) || !q.base.items.every((item: {id: string}) => isId(item.id)))) ||
      (!q.base && q.pending[0]?.kind !== "add")) throw new Error("Invalid cart");
  for (const op of q.pending) {
    if (!isId(op.key) || !["add","edit","remove"].includes(op.kind) || !op.line?.unit ||
        !isId(op.line.branchItemId) || !isId(op.line.itemUnitId)) throw new Error("Invalid command");
  }
  return q.pending.length + Number(!!q.submitKey);
}
