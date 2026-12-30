import type { Owner } from "./pending-backup";

export const maxImageBytes = 10 * 1024 * 1024;
export const imagePath = /^\/api\/v1\/(?:admin|item-photos\/branches\/([a-f\d-]{36}))\/items\/([a-f\d-]{36})\/image$/i;
export const imageTimeoutMs = 180_000;
export function photoConfirmed(path: string, response: unknown) {
  if (!imagePath.test(path)) return true;
  const key = (response as {imageObjectKey?: unknown} | null)?.imageObjectKey;
  return typeof key === "string" && key.startsWith("items/");
}
export const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif", "image/tiff"];
const posSettingsPath = /^\/api\/v1\/admin\/branches\/[a-f\d-]{36}\/pos$/i;
export function isImageUpload(path: string, body: unknown) {
  return imagePath.test(path) || (posSettingsPath.test(path) && !!body && typeof body === "object" && "logoUpload" in body);
}
export const maxLogoBytes = 5 * 1024 * 1024;
function binaryBytes(encoded: string) {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Store a serializable payload for encrypted backups. Send multipart data
// to the authenticated image endpoint, never JSON to an arbitrary URL.
export function wireBody(path: string, body: unknown, headers: Headers) {
  if (posSettingsPath.test(path) && body && typeof body === "object" && "logoUpload" in body) {
    const {logoUpload,...settings} = body;
    if (typeof logoUpload !== "string" || logoUpload.length > Math.ceil(maxLogoBytes / 3) * 4)
      throw Error("Invalid logo");
    const bytes = binaryBytes(logoUpload);
    if (!bytes.length || bytes.length > maxLogoBytes) throw Error("Invalid logo");
    const form = new FormData();
    form.append("settings", JSON.stringify(settings));
    form.append("logo", new Blob([bytes]), "logo");
    headers.delete("Content-Type");
    return form;
  }
  if (!imagePath.test(path)) {
    if (/^\/api\/v1\/manager\/requests\/[a-f\d-]{36}\/approve$/i.test(path)) headers.set("Prefer", "return=minimal");
    if (body !== undefined) headers.set("Content-Type","application/json");
    return JSON.stringify(body);
  }
  const image = body as Record<string, unknown>;
  if (!resourceFor(path, "POST", image)) throw new Error("Invalid image operation");
  // Avoid building an intermediate array of millions of characters on mobile.
  const bytes = binaryBytes(image.base64 as string);
  const form = new FormData();
  form.append("image", new Blob([bytes], {type: image.mime as string}), "image");
  headers.set("X-ROM-Image-Operation", String(image.operationId));
  headers.set("X-ROM-Image-Base", image.previous ? encodeURIComponent(String(image.previous)) : "-");
  return form;
}

export const taskPath="/api/v1/operations/task-events";
export const myTasks="/api/v1/operations/my-assignments";
export function resourceFor(path: string, method: string, body: Record<string, unknown>) {
  if (method==="POST" && path===taskPath && isId(body.operationId) && isId(body.assignmentId) &&
    isId(body.deviceId) && isId(body.runId) && Number.isInteger(body.assignmentVersion) && Number(body.assignmentVersion)>0 &&
    Number.isInteger(body.sequence) && Number(body.sequence)>0 && Number.isInteger(body.offsetMinutes) &&
    typeof body.actedAt==="string" && Number.isFinite(Date.parse(body.actedAt)) &&
    (body.status==="purchased" || (["pending","unavailable","deferred"].includes(String(body.status)) &&
    typeof body.note==="string" && body.note.trim() && body.note.length<=500))) return "task:"+body.assignmentId;
  if (method === "POST" && path === "/api/v1/operations/inspection" && isId(body.operationId) && body.kind === "daily" && Array.isArray(body.counts) && body.counts.length) return "inspection:"+body.operationId;
  const upload = imagePath.exec(path);
  if (upload && method === "POST" && (!upload[1] || isId(upload[1])) && isId(upload[2]) && isId(body.operationId) &&
      (body.previous === null || (typeof body.previous === "string" && body.previous.startsWith("items/") && body.previous.length <= 500)) &&
      imageTypes.includes(String(body.mime)) && typeof body.base64 === "string" &&
      body.base64.length > 0 && body.base64.length % 4 === 0 &&
      body.base64.length / 4 * 3 - (body.base64.endsWith("==") ? 2 : body.base64.endsWith("=") ? 1 : 0) <= maxImageBytes &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(body.base64)) return upload[1] ? "item-photo:" + upload[2] : path;
  const request = /^\/api\/v1\/(manager|warehouse)\/requests\/([a-f\d-]{36})\/(.+)$/i.exec(path);
  if (request) {
    const [, area, id, action] = request;
    const versioned = Number.isSafeInteger(body.expectedRowVersion) && Number(body.expectedRowVersion) > 0;
    const manager = method === "POST" ? /^(approve|return|reject|items\/[a-f\d-]{36}\/exclude)$/i
      : method === "PATCH" ? /^items\/[a-f\d-]{36}$/i : null;
    if (area === "manager" && versioned && manager?.test(action!)) return id;
    if (area === "warehouse" && method === "POST") {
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
  if (method === "PATCH" && posSettingsPath.test(path) && Number.isInteger(body.revision)) return path;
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
