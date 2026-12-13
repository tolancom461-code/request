import { createHash } from "node:crypto";
import { historicalItemKey, historicalItemName, historicalPartyName,
  type HistoricalRelationshipSourceLine } from "./historical-relationships.js";

export type HistoricalCatalogKind = "item" | "supplier" | "branch";
export type HistoricalCatalogSourceLine = HistoricalRelationshipSourceLine & {
  document: HistoricalRelationshipSourceLine["document"] & {
    supplier: { name: string; sourceCode?: string | null } | null;
    branch: { name: string; sourceCode?: string | null } | null;
  };
};
export type HistoricalCatalogFilters = { search?: string; from?: string; to?: string; kind?: "purchase" | "transfer" };
export type HistoricalCatalogRecord = {
  id: string; kind: HistoricalCatalogKind; name: string; sourceCode: string | null;
  lineCount: number; documentCount: number; firstDate: string | null; lastDate: string | null;
};

const spaces = (value: string) => value.replace(/\p{Cf}/gu, "").trim().replace(/\s+/g, " ");
const day = (value: Date | string | null) => value === null ? null : typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);

function identity(line: HistoricalCatalogSourceLine, kind: HistoricalCatalogKind) {
  if (kind === "supplier" && line.document.kind !== "purchase") return null;
  if (kind === "branch" && line.document.kind !== "transfer") return null;
  const party = kind === "item" ? null : line.document[kind];
  if (kind !== "item" && !party) return null;
  const name = kind === "item" ? historicalItemName(line.sourceName) : historicalPartyName(party!.name, kind);
  // The source records warehouse destinations as branches. Keep them in the document archive,
  // while the restaurant directory follows the same known-warehouse exclusion as relationships.
  if (kind === "branch" && ["المخزن الرئيسى", "المخزن الرئيسي"].includes(name)) return null;
  const key = kind === "item" ? historicalItemKey(line.sourceCode, line.sourceName) : name.toLowerCase();
  return {
    id: createHash("sha256").update(JSON.stringify(["historical-catalog", kind, key])).digest("hex"),
    name: name || line.sourceName,
    code: kind === "item" ? line.sourceCode || null : party!.sourceCode || null,
    alias: kind === "item" ? line.sourceName : party!.name,
  };
}

export function historicalCatalogLineMatches(line: HistoricalCatalogSourceLine, filters: HistoricalCatalogFilters) {
  if (filters.kind && line.document.kind !== filters.kind) return false;
  const date = day(line.document.documentDate);
  if ((filters.from || filters.to) && (!date || (filters.from && date < filters.from) || (filters.to && date > filters.to))) return false;
  const search = spaces(filters.search || "").toLowerCase();
  return !search || [line.sourceCode || "", line.sourceName, line.document.number,
    line.document.supplier?.name || "", line.document.branch?.name || "", line.document.warehouse?.name || ""]
    .some(value => spaces(value).toLowerCase().includes(search));
}

/** A read-only index over source rows. It preserves all document states and quantities. */
export function buildHistoricalCatalog(lines: readonly HistoricalCatalogSourceLine[], kind: HistoricalCatalogKind, filters: Omit<HistoricalCatalogFilters, "kind"> = {}) {
  type Group = { record: HistoricalCatalogRecord; documents: Set<string>; codes: Set<string>; aliases: Set<string>; lines: HistoricalCatalogSourceLine[] };
  const groups = new Map<string, Group>();
  for (const line of lines) {
    if (!["purchase", "transfer"].includes(line.document.kind)) continue;
    if (!historicalCatalogLineMatches(line, { from: filters.from, to: filters.to })) continue;
    const entry = identity(line, kind);
    if (!entry) continue;
    let group = groups.get(entry.id);
    if (!group) {
      group = { record: { id: entry.id, kind, name: entry.name, sourceCode: entry.code,
        lineCount: 0, documentCount: 0, firstDate: null, lastDate: null },
      documents: new Set(), codes: new Set(), aliases: new Set(), lines: [] };
      groups.set(entry.id, group);
    }
    if (entry.code) group.codes.add(entry.code);
    group.aliases.add(entry.alias);
    group.lines.push(line);
    group.documents.add(line.document.id);
    group.record.lineCount++;
    const date = day(line.document.documentDate);
    if (date && (!group.record.firstDate || date < group.record.firstDate)) group.record.firstDate = date;
    if (date && (!group.record.lastDate || date > group.record.lastDate)) group.record.lastDate = date;
  }
  const search = spaces(filters.search || "").toLowerCase();
  const selected = [...groups.values()].filter(group => !search || [group.record.name, ...group.codes, ...group.aliases]
    .some(value => spaces(value).toLowerCase().includes(search)));
  selected.sort((a, b) => a.record.name.localeCompare(b.record.name, "ar")
    || (a.record.sourceCode || "").localeCompare(b.record.sourceCode || "") || a.record.id.localeCompare(b.record.id));
  const data = selected.map(group => ({ ...group.record,
    sourceCode: group.codes.size === 1 ? [...group.codes][0] : null, documentCount: group.documents.size }));
  const linesByRecord = new Map(selected.map(group => [group.record.id, group.lines]));
  return { data, linesByRecord };
}
