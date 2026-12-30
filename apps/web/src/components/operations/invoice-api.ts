import { read } from "./core";

export const endpoint = "/api/v1/invoices";
export type MapRow = Record<string, any>;
export const get = <T = MapRow,>(part: string) => read<T>(endpoint + part, { cache: "no-store" });
export async function send(path: string, value: unknown) {
  const { csrfToken } = await read<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store" });
  const file = value instanceof FormData;
  return read<MapRow>(endpoint + path, {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken, ...(file ? {} : { "Content-Type": "application/json" }) },
    body: file ? value : JSON.stringify(value),
  });
}
