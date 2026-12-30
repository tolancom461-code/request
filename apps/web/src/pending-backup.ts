import { CART_GENERATION, CART_PREFIX, CART_UPDATED, isRetiredWork } from "./cart-storage";
import { cartSize, isId } from "./sync-contract";
import { listWork, resourceFor, restoreWork, type Work } from "./workspace-store";

export type Owner = { actor: string; scope: string; branch?: string; cart: boolean };
type Cart = { branch: { id: string }; raw: string };
export type Snapshot = { generation?: string; owner: Owner; carts: Cart[]; work: Work[]; count: number };
const prefix = (owner: Owner) => CART_PREFIX + owner.actor + ":";
const magic = new TextEncoder().encode("ROM-Q1");
const maxBytes = 32 * 1024 * 1024;
export function validateSnapshot(data: Snapshot, owner: Owner) {
  if (data.owner.actor !== owner.actor || data.owner.scope !== owner.scope ||
      data.owner.branch !== owner.branch || !Array.isArray(data.carts) || !Array.isArray(data.work) ||
      (owner.branch && data.work.length)) throw new Error("Wrong account");
  if (data.carts.length && data.generation !== CART_GENERATION) throw new Error("Retired cart backup");
  const branches = new Set<string>();
  let count = data.work.length;
  for (const cart of data.carts) {
    count += cartSize(owner, cart);
    if (branches.has(cart.branch.id)) throw new Error("Duplicate branch");
    branches.add(cart.branch.id);
  }
  for (const row of data.work) {
    if (!isId(row.key) || row.scope !== owner.scope || typeof row.label !== "string" ||
        typeof row.path !== "string" || isRetiredWork(row) || typeof row.method !== "string" || !row.resource ||
        !Number.isFinite(row.created) || (row.problem !== undefined && !Number.isInteger(row.problem)) ||
        row.resource !== resourceFor(row.path, row.method, row.body)) throw new Error("Invalid work");
  }
  if (count !== data.count) throw new Error("Invalid count");
  return data;
}

export async function collectPending(owner: Owner): Promise<Snapshot> {
  const work = owner.branch ? [] : await listWork(owner.scope);
  const carts: Cart[] = [];
  let count = work.length;
  if (owner.cart) {
    const start = prefix(owner);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(start)) continue;
      const id = key.slice(start.length);
      if (owner.branch && id !== owner.branch) continue;
      const cart = { branch: { id }, raw: localStorage.getItem(key)! };
      count += cartSize(owner, cart);
      carts.push(cart);
    }
    carts.sort((a,b) => a.branch.id.localeCompare(b.branch.id));
  }
  return { owner, work, carts, count, generation: CART_GENERATION };
}

export async function restorePending(data: Snapshot, owner: Owner, active: () => boolean) {
  validateSnapshot(data, owner);
  if (!data.count || (await collectPending(owner)).count || !active()) throw new Error("Not empty");
  const written = new Map<string,string>();
  try {
    for (const cart of data.carts) {
      const key = prefix(owner) + cart.branch.id;
      if (localStorage.getItem(key) !== null) throw new Error("Already exists");
      localStorage.setItem(key, cart.raw);
      written.set(key, cart.raw);
    }
    await restoreWork(owner.scope, data.work);
    if (written.size && typeof window !== "undefined") window.dispatchEvent(new Event(CART_UPDATED));
  } catch (error) {
    for (const [key, raw] of written) if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
    throw error;
  }
}

// Version 1: magic | 16-byte salt | 12-byte IV | AES-GCM ciphertext and tag.
export type Secret = { salt: Uint8Array<ArrayBuffer>; key: CryptoKey };
export async function deriveSecret(password: string, salt = crypto.getRandomValues(new Uint8Array(16)),
  usage: "encrypt" | "decrypt" = "encrypt"): Promise<Secret> {
  if (password.trim().length < 12) throw new Error("Short passphrase");
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    material, {name: "AES-GCM", length: 256}, false, [usage]);
  return { salt, key };
}

export async function encryptBackup(data: Snapshot, secret: Secret) {
  validateSnapshot(data, data.owner);
  if (!data.count) throw new Error("No pending operations");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify({ ...data, saved: Date.now() }));
  const cipher = await crypto.subtle.encrypt({name:"AES-GCM", iv, additionalData: magic}, secret.key, bytes);
  const blob = new Blob([magic, secret.salt, iv, cipher], { type: "application/octet-stream" });
  if (blob.size > maxBytes) throw new Error("Backup too large");
  return blob;
}

export async function decryptBackup(file: Blob, password: string, owner: Owner) {
  if (file.size > maxBytes || file.size < 51) throw new Error("Invalid file");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!magic.every((value,i) => value === bytes[i])) throw new Error("Unsupported version");
  const {key} = await deriveSecret(password, bytes.slice(6,22), "decrypt");
  const result = await crypto.subtle.decrypt({name:"AES-GCM", iv:bytes.slice(22,34), additionalData:magic}, key, bytes.slice(34));
  const { saved, ...data } = JSON.parse(new TextDecoder().decode(result));
  if (!Number.isFinite(saved) || !data.count) throw new Error("Invalid file");
  return { data: validateSnapshot(data, owner), saved: saved as number };
}
