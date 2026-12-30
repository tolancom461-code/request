import { notifySessionExpired } from "./session-events";

export type SessionUser = { workspaceScope?: string; posBranchId?: string; offlineBoot?: boolean; id: string; username: string; email: string | null; permissions?: string[]; roles?: string[] };

export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  const data = (await response.json().catch(() => null)) as T | null;
  notifySessionExpired(response.status, data);
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return data as T;
}
