import { collectPending, encryptBackup, type Owner, type Secret, type Snapshot } from "./pending-backup";

type Folder = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
};
type Picker = (options: { mode: "readwrite" }) => Promise<Folder>;
const access = { mode: "readwrite" } as const;
const picker = () => (window as Window & { showDirectoryPicker?: Picker }).showDirectoryPicker;
export const canManage = () => !!(picker() && navigator.locks && window.indexedDB && crypto.subtle);
export const chooseFolder = () => picker()!.call(window, access);
export type Setting = { dir: Folder; name: string; secret: Secret; hash?: string; snapshot?: string; saved?: number };
const marker = (scope: string) => "rom.backup.folder:" + scope;
export function configured(scope: string) {
  try { return !!localStorage.getItem(marker(scope)); } catch { return false; }
}

async function config(scope: string, save?: Setting | null) {
  return new Promise<Setting | undefined>((resolve,reject) => {
    const request = indexedDB.open("rom-backup-handles", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("folders");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("folders", save === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("folders");
      tx.onabort = () => reject(tx.error);
      try {
        const op = save === undefined ? store.get(scope) : save ? store.put(save, scope) : store.delete(scope);
        tx.oncomplete = () => resolve(save === undefined ? op.result : save ?? undefined);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
const lock = (scope: string) => "rom:backup:" + scope;
export const setFolder = (scope: string, setting: Setting | null) =>
  navigator.locks.request(lock(scope), async () => {
    if (setting) {
      if (configured(scope)) throw new Error("Already configured");
      await config(scope, setting);
      localStorage.setItem(marker(scope), setting.name);
    } else {
      await config(scope, null);
      localStorage.removeItem(marker(scope));
    }
  });

function configuredName(scope: string, setting: Setting) {
  return localStorage.getItem(marker(scope)) === setting.name;
}
export function grantFolder(setting: Setting) {
  return setting.dir.requestPermission(access);
}

async function digest(blob: Blob) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

// Never clean up an arbitrary download, a renamed file, or one replaced by the user.
export async function updateFile(setting: Setting, data: Snapshot, active: () => boolean): Promise<Setting> {
  const { dir, name, secret } = setting;
  if (!/^ROM-[0-9a-f-]{36}\.romq$/.test(name)) throw new Error("Unmanaged path");
  let handle: FileSystemFileHandle | undefined;
  try { handle = await dir.getFileHandle(name); }
  catch (error) { if ((error as Error).name !== "NotFoundError") throw error; }
  if (handle) {
    if (!setting.hash || await digest(await handle.getFile()) !== setting.hash) throw new Error("File changed");
  }
  if (!active()) throw new Error("Settings changed");
  if (!data.count) {
    if (handle) await dir.removeEntry(name);
    return { dir, name, secret };
  }
  const snapshot = await digest(new Blob([JSON.stringify(data)]));
  if (handle && setting.snapshot === snapshot) return setting;
  const blob = await encryptBackup(data, secret);
  const hash = await digest(blob);
  if (!active()) throw new Error("Settings changed");
  handle ??= await dir.getFileHandle(name, {create:true});
  const stream = await handle.createWritable();
  try {
    await stream.write(blob);
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => undefined);
    throw error;
  }
  return {dir, name, secret, hash, snapshot, saved:Date.now()};
}

export async function refreshFolder(owner: Owner, active: () => boolean) {
  return navigator.locks.request(lock(owner.scope), async () => {
    const setting = await config(owner.scope);
    if (!setting || !configuredName(owner.scope,setting)) throw new Error("Folder missing");
    if (await setting.dir.queryPermission(access) !== "granted") return { setting, denied:true };
    const data = await collectPending(owner);
    if (!data.count && !setting.hash) return { setting, denied:false };
    const next = await updateFile(setting, data, () => active() && configuredName(owner.scope,setting));
    if (next !== setting) await config(owner.scope,next);
    return { setting:next, denied:false };
  });
}
