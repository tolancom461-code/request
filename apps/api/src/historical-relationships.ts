import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";

export type HistoricalRelationshipKind = "supplier" | "branch";
export type HistoricalRelationshipFilters = { search?: string; from?: string; to?: string };
export type HistoricalRelationshipSourceLine = {
  id: string;
  sourceCode: string | null;
  sourceName: string;
  sourceUnit: string;
  quantity: Prisma.Decimal.Value | null;
  document: {
    id: string;
    kind: string;
    number: string;
    documentDate: Date | string | null;
    sourceStatus: string | null;
    supplier: { name: string } | null;
    branch: { name: string } | null;
    warehouse: { name: string } | null;
  };
};
export type HistoricalRelationship = {
  id: string;
  kind: HistoricalRelationshipKind;
  itemCode: string | null;
  itemName: string;
  partyName: string;
  partyNames: string[];
  lineCount: number;
  documentCount: number;
  firstDate: string | null;
  lastDate: string | null;
  units: Array<{ name: string; quantity: string; lineCount: number }>;
};
export type HistoricalRelationshipSummary = { links: number; items: number; parties: number; lines: number; documents: number };

// Quantity columns have 24 digits, and their sum may require more. Keep this precision local.
const Quantity = Prisma.Decimal.clone({ precision: 60 });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const spaces = (value: string) => value.replace(/\p{Cf}/gu, "").trim().replace(/\s+/g, " ");
const outerDecoration = (value: string) => spaces(value).replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, "").trim();

/** Cosmetic name changes do not create a second item. Codes remain literal identifiers. */
export const historicalItemName = (value: string) => outerDecoration(value);
export const historicalItemKey = (code: string | null, name: string) =>
  JSON.stringify([code || null, historicalItemName(name).toLowerCase()]);

/** Supplier VAT annotations and a copied-card suffix do not change the company name. */
export function historicalPartyName(value: string, kind: HistoricalRelationshipKind | "warehouse") {
  let name = spaces(value);
  if (kind === "supplier") {
    name = name.replace(/(?<![\p{L}\p{N}])\d{15}(?![\p{L}\p{N}])/gu, " ")
      .replace(/\(\s*نسخة\s*\)(?=[\p{P}\p{S}\s]*$)/gu, " ");
  }
  return spaces(name.replace(/[\p{P}\p{S}]/gu, " "));
}

export function historicalRelationshipIdentity(kind: HistoricalRelationshipKind, code: string | null, name: string, party: string) {
  return hash([kind, historicalItemKey(code, name), historicalPartyName(party, kind).toLowerCase()]);
}

function date(value: Date | string | null): string | null {
  if (value === null) return null;
  return typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

export const isMainWarehouse = (name: string) => ["المخزن الرئيسى", "المخزن الرئيسي"].includes(name.toLowerCase());

/** Build historical evidence only. It never chooses a default supplier or enables a POS item. */
export function buildHistoricalRelationships(
  lines: readonly HistoricalRelationshipSourceLine[],
  kind: HistoricalRelationshipKind,
  filters: HistoricalRelationshipFilters = {},
) {
  type Group = {
    relationship: HistoricalRelationship;
    itemKey: string;
    partyKey: string;
    aliases: Set<string>;
    documents: Set<string>;
    lineIds: string[];
    units: Map<string, { quantity: Prisma.Decimal; lineCount: number }>;
  };
  const groups = new Map<string, Group>();
  for (const line of lines) {
    if (line.document.kind !== (kind === "supplier" ? "purchase" : "transfer") || line.quantity === null) continue;
    const quantity = new Quantity(line.quantity);
    if (!quantity.isFinite() || !quantity.greaterThan(0)) continue;
    if (kind === "supplier" && !["أمر شراء", "مقفل"].includes(spaces(line.document.sourceStatus || ""))) continue;
    const party = kind === "supplier" ? line.document.supplier : line.document.branch;
    if (!party) continue;
    const partyName = historicalPartyName(party.name, kind);
    if (!partyName) continue;
    if (kind === "branch") {
      // Other warehouse labels were inferred from document prefixes, so equality cannot prove a self-transfer.
      if (isMainWarehouse(partyName)) continue;
    }
    const itemName = historicalItemName(line.sourceName);
    if (!itemName) continue;
    const movementDate = date(line.document.documentDate);
    if ((filters.from || filters.to) && (!movementDate || (filters.from && movementDate < filters.from) || (filters.to && movementDate > filters.to))) continue;
    const itemKey = historicalItemKey(line.sourceCode, itemName);
    const partyKey = partyName.toLowerCase();
    const id = historicalRelationshipIdentity(kind, line.sourceCode, itemName, party.name);
    let group = groups.get(id);
    if (!group) {
      group = {
        relationship: { id, kind, itemCode: line.sourceCode || null, itemName, partyName, partyNames: [],
          lineCount: 0, documentCount: 0, firstDate: null, lastDate: null, units: [] },
        itemKey, partyKey, aliases: new Set(), documents: new Set(), lineIds: [], units: new Map(),
      };
      groups.set(id, group);
    }
    group.aliases.add(party.name);
    group.documents.add(line.document.id);
    group.lineIds.push(line.id);
    group.relationship.lineCount++;
    if (movementDate && (!group.relationship.firstDate || movementDate < group.relationship.firstDate)) group.relationship.firstDate = movementDate;
    if (movementDate && (!group.relationship.lastDate || movementDate > group.relationship.lastDate)) group.relationship.lastDate = movementDate;
    const unit = group.units.get(line.sourceUnit) || { quantity: new Quantity(0), lineCount: 0 };
    unit.quantity = unit.quantity.plus(quantity);
    unit.lineCount++;
    group.units.set(line.sourceUnit, unit);
  }

  const search = spaces(filters.search || "").toLowerCase();
  const selected = [...groups.values()].filter(group => !search || [group.relationship.itemCode || "", group.relationship.itemName,
    group.relationship.partyName, ...group.aliases].some(value => spaces(value).toLowerCase().includes(search)));
  selected.sort((a, b) => a.relationship.partyName.localeCompare(b.relationship.partyName, "ar")
    || a.relationship.itemName.localeCompare(b.relationship.itemName, "ar")
    || (a.relationship.itemCode || "").localeCompare(b.relationship.itemCode || "")
    || a.relationship.id.localeCompare(b.relationship.id));

  const documents = new Set<string>();
  const items = new Set<string>();
  const parties = new Set<string>();
  const lineIdsByRelationship = new Map<string, string[]>();
  let lineCount = 0;
  const data = selected.map(group => {
    group.documents.forEach(id => documents.add(id));
    items.add(group.itemKey); parties.add(group.partyKey); lineCount += group.relationship.lineCount;
    lineIdsByRelationship.set(group.relationship.id, group.lineIds);
    return { ...group.relationship, documentCount: group.documents.size,
      partyNames: [...group.aliases].sort((a, b) => a.localeCompare(b, "ar")),
      units: [...group.units].map(([name, unit]) => ({ name, quantity: unit.quantity.toString(), lineCount: unit.lineCount }))
        .sort((a, b) => a.name.localeCompare(b.name)) };
  });
  const summary: HistoricalRelationshipSummary = { links: data.length, items: items.size, parties: parties.size, lines: lineCount, documents: documents.size };
  return { data, summary, lineIdsByRelationship };
}
