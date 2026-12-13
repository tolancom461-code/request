import { type ReactNode, useEffect, useState } from "react";
import { Pagination, Table, TableBody, TableCell, TableContainer, TableHead, TableRow } from "@mui/material";
import { notifyApiAccess } from "../session-events";

export type DocumentKind = "purchase" | "transfer";
export type EntityKind = "item" | "supplier" | "branch" | "warehouse" | "unit";
export type Entity = { id: string; kind: EntityKind; sourceCode: string | null; name: string };
export type Page<T> = { data: T[]; total: number; page: number; pageSize: number };
export type HistoricalDocument = {
  id: string; kind: DocumentKind; number: string; sourceUrl: string | null;
  documentDate: string | null; sourceStatus: string | null;
  supplier: Entity | null; branch: Entity | null; warehouse: Entity | null; _count?: { lines: number };
};
export type DocumentLine = {
  id: string; position: number; sourceRow: number; sourceCode: string | null; sourceName: string;
  sourceUnit: string; quantity: string | null; unitCost: string | null; totalCost: string | null;
  taxLabel: string | null; reference: string | null; issues: string[]; sourceData: unknown;
};
export type DocumentDetail = HistoricalDocument & {
  lines: DocumentLine[];
  importRows?: Array<{ sourceRow: number; sheetName: string; batch: { id: string; fileName: string } }>;
};
export type EntityLine = DocumentLine & { document: HistoricalDocument };
export type Summary = { documents: number; lines: number; batches: number; entities: Record<EntityKind, number> };
export type RelationshipKind = "supplier" | "branch";
export type HistoricalRelationship = {
  id: string; kind: RelationshipKind; itemCode: string | null; itemName: string;
  partyName: string; partyNames: string[]; lineCount: number; documentCount: number;
  firstDate: string | null; lastDate: string | null;
  units: Array<{ name: string; quantity: string; lineCount: number }>;
};
export type RelationshipsResult = Page<HistoricalRelationship> & {
  summary: { links: number; items: number; parties: number; lines: number; documents: number };
};
export type RelationshipLine = Pick<DocumentLine, "id" | "sourceRow" | "sourceCode" | "sourceName" | "sourceUnit" | "quantity" | "unitCost" | "totalCost"> & {
  document: Pick<HistoricalDocument, "id" | "kind" | "number" | "documentDate" | "sourceUrl" | "sourceStatus">;
};

export const apiRoot = "/api/v1/admin/history";

export async function historyApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
  const body: unknown = await response.json().catch(() => null);
  notifyApiAccess(response.status, body, init?.method);
  if (!response.ok) {
    const message = body && typeof body === "object" && "message" in body ? String(body.message) : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

export async function postHistory<T>(path: string, form?: FormData): Promise<T> {
  const csrf = await historyApi<{ csrfToken: string }>("/api/v1/auth/csrf");
  return historyApi<T>(path, { method: "POST", headers: { "X-CSRF-Token": csrf.csrfToken }, body: form });
}

export function useHistoryQuery<T>(path: string | null, revision: number) {
  const key = `${revision}:${path ?? ""}`;
  const [response, setResponse] = useState<{ key: string; data: T | null; error: string | null; loading: boolean } | null>(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setResponse({ key, data: null, error: null, loading: true });
    void historyApi<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResponse({ key, data, error: null, loading: false });
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setResponse({ key, data: null, error: caught instanceof Error ? caught.message : "HTTP error", loading: false });
    });
    return () => controller.abort();
  }, [path, key]);
  const current = path && response?.key === key ? response : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: Boolean(path && (!current || current.loading)) };
}

export function value(input: unknown) {
  return input === null || input === undefined || input === "" ? "—" : String(input);
}

export function historicalSourceLink(input: string | null) {
  if (!input) return null;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && url.hostname === "tolan.dgtera.com" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function validHistoryRange(from: string, to: string) {
  const validDate = (input: string) => {
    if (!input) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return false;
    const date = new Date(`${input}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input;
  };
  return validDate(from) && validDate(to) && (!from || !to || from <= to);
}

export function HistoryTable({ headers, children, label }: { headers: string[]; children: ReactNode; label?: string }) {
  return <TableContainer><Table size="small" aria-label={label}><TableHead><TableRow>{headers.map((header, index) => <TableCell key={`${index}:${header}`} sx={{ whiteSpace: "nowrap" }}>{header}</TableCell>)}</TableRow></TableHead><TableBody>{children}</TableBody></Table></TableContainer>;
}

export function HistoryPagination({ total, page, size = 20, onChange }: { total: number; page: number; size?: number; onChange: (page: number) => void }) {
  return total > size ? <Pagination count={Math.ceil(total / size)} page={page} onChange={(_, next) => onChange(next)} sx={{ mt: 2 }} /> : null;
}
