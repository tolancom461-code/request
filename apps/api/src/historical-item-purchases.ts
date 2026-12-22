import { Prisma } from "@prisma/client";
import { historicalItemKey, historicalPartyName } from "./historical-relationships.js";

type Tx = Pick<Prisma.TransactionClient, "auditLog" | "historicalDocumentLine">;
export type CardHistoryItem = { id: string; sku: string; barcode: string | null; nameAr: string };
export type CardHistorySupplier = { id: string; code: string; name: string };
export type CardHistoryFilters = { supplierId?: string; from?: string; to?: string };
export type HistoricalCardPurchase = {
  id: string; source: "historical"; supplierId: string; supplierCode: string; supplierName: string;
  quantity: string | null; unitCode: string; unitCost: string | null; purchasedOn: string | null;
  invoiceReference: string | null; documentId: string; documentNumber: string; sourceUrl: string | null;
  sourceRow: number; taxLabel: string | null;
};
type Identity = { code: string | null; name: string; key: string };
type MappingIndex = { items: Map<string, Map<string, Identity>>; suppliers: Map<string, string> };
const Decimal = Prisma.Decimal.clone({ precision: 80 });
const partyKey = (name: string) => historicalPartyName(name, "supplier").toLowerCase();
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

function identity(value: unknown): Identity | null {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 2 || !(parsed[0] === null || typeof parsed[0] === "string")
      || typeof parsed[1] !== "string" || !parsed[1].trim()) return null;
    return { code: parsed[0], name: parsed[1], key: historicalItemKey(parsed[0], parsed[1]) };
  } catch { return null; }
}

/** The activation audit keeps the original identity even after a card or supplier is renamed. */
export function historicalCardMappings(payloads: readonly unknown[]): MappingIndex {
  const index: MappingIndex = { items: new Map(), suppliers: new Map() };
  for (const payload of payloads) {
    const data = object(payload);
    if (!data) continue;
    if (Array.isArray(data.items)) for (const value of data.items) {
      const item = object(value);
      const parsed = identity(item?.sourceIdentity);
      if (!item || typeof item.itemId !== "string" || !parsed) continue;
      const identities = index.items.get(item.itemId) || new Map<string, Identity>();
      identities.set(parsed.key, parsed); index.items.set(item.itemId, identities);
    }
    if (Array.isArray(data.suppliers)) for (const value of data.suppliers) {
      const supplier = object(value);
      if (!supplier || typeof supplier.supplierId !== "string" || !Array.isArray(supplier.sourceNames)) continue;
      for (const sourceName of supplier.sourceNames) {
        if (typeof sourceName !== "string") continue;
        const key = partyKey(sourceName);
        // Payloads arrive newest first. Keep the most recent recorded mapping for a source name.
        if (key && !index.suppliers.has(key)) index.suppliers.set(key, supplier.supplierId);
      }
    }
  }
  return index;
}

export function matchesCardHistoryFilters(purchase: { supplierId: string; purchasedOn: string | null }, filters: CardHistoryFilters) {
  return (!filters.supplierId || purchase.supplierId === filters.supplierId)
    && (!(filters.from || filters.to) || Boolean(purchase.purchasedOn
      && (!filters.from || purchase.purchasedOn >= filters.from)
      && (!filters.to || purchase.purchasedOn <= filters.to)));
}

/** Source prices have no verified conversion to the operational base unit. Keep each unit and tax basis separate. */
export function summarizeHistoricalPurchases(purchases: readonly HistoricalCardPurchase[], filters: CardHistoryFilters = {}) {
  type Group = { first: HistoricalCardPurchase; count: number; pricedCount: number; quantity: Prisma.Decimal; amount: Prisma.Decimal };
  const groups = new Map<string, Group>();
  for (const purchase of purchases) {
    if (!matchesCardHistoryFilters(purchase, filters)) continue;
    const key = JSON.stringify([purchase.supplierId, purchase.unitCode, purchase.taxLabel]);
    let group = groups.get(key);
    if (!group) {
      group = { first: purchase, count: 0, pricedCount: 0, quantity: new Decimal(0), amount: new Decimal(0) };
      groups.set(key, group);
    }
    if ((purchase.purchasedOn || "") > (group.first.purchasedOn || "")
      || purchase.purchasedOn === group.first.purchasedOn && purchase.documentNumber.localeCompare(group.first.documentNumber) > 0
      || purchase.purchasedOn === group.first.purchasedOn && purchase.documentNumber === group.first.documentNumber
        && (purchase.sourceRow > group.first.sourceRow || purchase.sourceRow === group.first.sourceRow && purchase.id.localeCompare(group.first.id) > 0)) group.first = purchase;
    group.count++;
    if (purchase.quantity !== null && purchase.unitCost !== null) {
      const quantity = new Decimal(purchase.quantity);
      if (quantity.gt(0)) {
        group.quantity = group.quantity.plus(quantity); group.amount = group.amount.plus(quantity.mul(purchase.unitCost));
        group.pricedCount++;
      }
    }
  }
  return [...groups.values()].map(group => ({
    supplierId: group.first.supplierId, supplierCode: group.first.supplierCode, supplierName: group.first.supplierName,
    unitCode: group.first.unitCode, taxLabel: group.first.taxLabel, lastCost: group.first.unitCost,
    averageCost: group.quantity.gt(0) ? group.amount.div(group.quantity).toDecimalPlaces(12).toFixed() : null,
    lastPurchasedAt: group.first.purchasedOn, purchaseCount: group.count, pricedCount: group.pricedCount,
  })).sort((a, b) => a.supplierName.localeCompare(b.supplierName, "ar") || a.unitCode.localeCompare(b.unitCode)
    || (a.taxLabel || "").localeCompare(b.taxLabel || ""));
}

export class HistoricalItemPurchaseHistory {
  private cached?: { expiresAt: number; index: MappingIndex };
  private inFlight?: Promise<MappingIndex>;

  private mappings(tx: Tx): Promise<MappingIndex> {
    if (this.cached && this.cached.expiresAt > Date.now()) return Promise.resolve(this.cached.index);
    if (this.inFlight) return this.inFlight;
    const load = tx.auditLog.findMany({
      where: { entityType: "historical_supplier_activation", action: { in: ["history.suppliers_activation_prepared", "history.suppliers_activation_applied"] } },
      select: { afterData: true }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    }).then(rows => {
      const index = historicalCardMappings(rows.map(row => row.afterData));
      this.cached = { expiresAt: Date.now() + 30_000, index }; return index;
    }).finally(() => { if (this.inFlight === load) this.inFlight = undefined; });
    this.inFlight = load; return load;
  }

  async load(tx: Tx, item: CardHistoryItem, suppliers: readonly CardHistorySupplier[]): Promise<HistoricalCardPurchase[]> {
    return (await this.loadMany(tx, [item], suppliers)).get(item.id) ?? [];
  }

  // Resolve all original item identities in one pass, even for a multi-line warehouse request.
  async loadMany(tx: Tx, items: readonly CardHistoryItem[], suppliers: readonly CardHistorySupplier[],
    linked?: ReadonlyMap<string, readonly CardHistorySupplier[]>) {
    const index = await this.mappings(tx);
    const result = new Map<string, HistoricalCardPurchase[]>();
    const byIdentity = new Map<string, string | null>();
    const codeSet = new Set<string>();
    let missingCode = false;
    for (const item of items) {
      const identities = index.items.get(item.id) || new Map<string, Identity>();
      if (!identities.size) for (const code of [item.sku, item.barcode]) {
        if (!code) continue;
        const key = historicalItemKey(code, item.nameAr);
        identities.set(key, { code, name: item.nameAr, key });
      }
      for (const { key, code } of identities.values()) {
        if (code === null) missingCode = true;
        else codeSet.add(code);
        // Ambiguous identities must never transfer a price to another item.
        byIdentity.set(key, byIdentity.has(key) && byIdentity.get(key) !== item.id ? null : item.id);
      }
    }
    if (!byIdentity.size) return result;
    const codes = [...codeSet];
    const byId = new Map(suppliers.map(supplier => [supplier.id, supplier]));
    // Supplier-name fallback must not depend on other items present in a rebuild batch.
    function names(candidates: Iterable<CardHistorySupplier>) {
      const byName = new Map<string, CardHistorySupplier | undefined>();
      for (const supplier of candidates) {
        const key = partyKey(supplier.name);
        if (key) byName.set(key, byName.has(key) ? undefined : supplier);
      }
      return byName;
    }
    const fallback = names(byId.values());
    const byItem = new Map(Array.from(linked ?? [], ([id, local]) => [id, names(local)]));
    // Resolve ambiguous identities across the entire request before splitting the
    // historical fetch. Include no-code lines once, even when no codes are present.
    const seen = new Set<string>();
    for (let offset = 0; offset < Math.max(1, codes.length); offset += 150) {
      const batch = codes.slice(offset, offset + 150);
      const candidates: Prisma.HistoricalDocumentLineWhereInput[] = [
        ...(batch.length ? [{ sourceCode: { in: batch } }] : []),
        ...(offset === 0 && missingCode ? [{ sourceCode: null }, { sourceCode: "" }] : []),
      ];
      const rows = await tx.historicalDocumentLine.findMany({
        where: { quantity: { gt: 0 }, document: { kind: "purchase", sourceStatus: { in: ["أمر شراء", "مقفل"] } }, OR: candidates },
        select: { id: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true, unitCost: true,
          sourceRow: true, taxLabel: true, reference: true,
          document: { select: { id: true, number: true, documentDate: true, sourceUrl: true,
            supplier: { select: { id: true, name: true, sourceCode: true } } } } },
      });
      for (const line of rows) {
        const itemId = byIdentity.get(historicalItemKey(line.sourceCode, line.sourceName));
        if (!itemId || !line.document.supplier || seen.has(line.id)) continue;
        seen.add(line.id);
        const sourceSupplier = line.document.supplier;
        const mappedId = index.suppliers.get(partyKey(sourceSupplier.name));
        const supplier = mappedId ? byId.get(mappedId) : (byItem.get(itemId) ?? fallback).get(partyKey(sourceSupplier.name));
        const purchases = result.get(itemId) ?? [];
        result.set(itemId, purchases);
        purchases.push({ id: line.id, source: "historical", supplierId: supplier?.id || sourceSupplier.id,
          supplierCode: supplier?.code || sourceSupplier.sourceCode || "", supplierName: sourceSupplier.name,
          quantity: line.quantity?.toFixed() ?? null, unitCode: line.sourceUnit, unitCost: line.unitCost?.toFixed() ?? null,
          purchasedOn: line.document.documentDate?.toISOString().slice(0, 10) ?? null, invoiceReference: line.reference,
          documentId: line.document.id, documentNumber: line.document.number, sourceUrl: line.document.sourceUrl,
          sourceRow: line.sourceRow, taxLabel: line.taxLabel });
      }
    }
    return result;
  }
}
