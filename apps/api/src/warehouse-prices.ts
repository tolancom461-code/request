import { Prisma } from "@prisma/client";
import type { HistoricalCardPurchase } from "./historical-item-purchases.js";

const Decimal = Prisma.Decimal.clone({ precision: 80 });
type Unit = {
  conversionFactorToBase: Prisma.Decimal;
  unit: { code: string; nameAr: string; nameEn: string | null };
};
type Native = {
  id: string; supplierId: string; purchasedOn: Date; createdAt: Date;
  baseQuantity: Prisma.Decimal; netAmount: Prisma.Decimal; invoiceReference: string | null;
  sheetNumber?: string | null;
};
type Movement = {
  id: string; supplierId: string; date: string; source: "invoice" | "warehouse" | "opening" | "historical";
  amount: Prisma.Decimal; base: Prisma.Decimal; order: number; document: string; references: string[];
};

const normalized = (value: string) => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toUpperCase()
  .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15));
const aliases = new Map<string, string>();
for (const [code, names] of Object.entries({
  G: ["G", "GM", "GRAM", "GRAMS", "جرام", "غرام", "جم"],
  KG: ["KG", "KILO", "KILOGRAM", "KILOGRAMS", "كيلو", "كيلوجرام", "كيلوغرام"],
  ML: ["ML", "MILLILITER", "MILLILITRE", "ملليلتر", "مل"],
  L: ["L", "LTR", "LITR", "LITER", "LITRE", "لتر"],
  PC: ["PC", "PCS", "PIECE", "حبة", "حبه"],
  PCE: ["PCE", "قطعة", "قطعه"],
  CTN: ["CTN", "CARTON", "كرتون"],
  PKT: ["PKT", "PACKET", "باكيت"],
})) for (const name of names) aliases.set(name, code);

const canonical = (name: string) => aliases.get(name) ?? name;
const metric = new Map<string, [string, number]>([
  ["KG", ["mass", 1000]], ["G", ["mass", 1]], ["L", ["volume", 1000]], ["ML", ["volume", 1]],
]);

// Resolve each source unit to a quantity in the item's base unit. No density or pack-size assumptions.
export function unitResolver(units: readonly Unit[]) {
  const factors = new Map<string, Prisma.Decimal | null>();
  function add(key: string, factor: Prisma.Decimal) {
    if (!key || !factor.gt(0)) return;
    if (factors.has(key) && !factors.get(key)?.eq(factor)) factors.set(key, null);
    else factors.set(key, factor);
  }
  for (const entry of units) {
    const factor = new Decimal(entry.conversionFactorToBase);
    for (const raw of [entry.unit.code, entry.unit.nameAr, entry.unit.nameEn]) {
      if (!raw) continue;
      const key = canonical(normalized(raw));
      add(key, factor);
      const dimension = metric.get(key);
      if (dimension) for (const [target, [kind, scale]] of metric) {
        if (dimension[0] === kind) add(target, factor.mul(scale).div(dimension[1]));
      }
    }
  }
  return (source: string): Prisma.Decimal | null => {
    const label = normalized(source).replace(/^\*+|\*+$/g, "").trim();
    const packed = /^([^()]+?)\s*\(\s*(\d+(?:\.\d+)?)\s+([^()]+?)\s*\)$/.exec(label);
    if (!packed) return factors.get(canonical(label)) ?? null;
    const outer = canonical(packed[1]!.trim());
    const inner = canonical(packed[3]!.trim());
    const size = new Decimal(packed[2]!);
    if (!size.gt(0) || (outer === inner && !size.eq(1))) return null;
    const dimension = metric.get(outer);
    if (dimension) {
      const inside = metric.get(inner);
      if (!inside || dimension[0] !== inside[0] || !size.mul(inside[1]).eq(dimension[1])) return null;
    }
    const derived = factors.get(inner)?.mul(size);
    if (!derived || (factors.has(outer) && !factors.get(outer)?.eq(derived))) return null;
    return derived;
  };
}

const priority = { invoice: 3, warehouse: 2, opening: 1, historical: 0 };
export const purchaseReference = (value: string | null) => value ? normalized(value).replace(/\s/g, "") : "";
const reference = purchaseReference;
const compare = (a: Movement, b: Movement) => b.date.localeCompare(a.date)
  || priority[b.source] - priority[a.source]
  || (a.source === "historical" ? b.document.localeCompare(a.document, "en", { numeric: true }) : 0) || b.order - a.order || b.id.localeCompare(a.id);
type Reasons = { unit: number; tax: number; invalid: number };
type Group = { rows: Movement[]; excluded: Reasons };
export type ComparisonTotals = {
  reference?: ReferencePrice;
  last: Movement | undefined; totalAmount: Prisma.Decimal; totalBaseQuantity: Prisma.Decimal;
  purchaseCount: number; minimumCost: Prisma.Decimal | null; maximumCost: Prisma.Decimal | null;
  basePrices?: { last: Prisma.Decimal; average: Prisma.Decimal };
  historicalCount: number; excluded: Reasons;
};

export function emptyComparison(): ComparisonTotals {
  return { last: undefined, totalAmount: new Decimal(0), totalBaseQuantity: new Decimal(0),
    purchaseCount: 0, minimumCost: null, maximumCost: null, historicalCount: 0,
    excluded: { unit: 0, tax: 0, invalid: 0 } };
}

type ReferencePrice = { cost: string; source: string };
type PriceLink = Pick<Prisma.ItemSupplierGetPayload<{}>, "referenceUnitId" | "referenceCost" | "referenceSource">;

// A reference can support an estimate, but must never contribute quantities or dates to purchase history.
export function referencePrice(link: PriceLink, baseUnitId: string | undefined): ReferencePrice | undefined {
  if (!baseUnitId || link.referenceUnitId !== baseUnitId || !link.referenceSource || !link.referenceCost?.gt(0)) return;
  return { cost: link.referenceCost.toFixed(), source: link.referenceSource };
}

export function useReference(totals: Map<string, ComparisonTotals>, supplierId: string, reference: ReferencePrice | undefined) {
  if (!reference || totals.get(supplierId)?.last) return;
  const current = totals.get(supplierId);
  totals.set(supplierId, { ...(current ?? emptyComparison()), reference });
}

export function comparisonTotals(units: readonly Unit[], history: readonly HistoricalCardPurchase[],
  receipts: readonly Native[], openings: readonly Native[], invoices: readonly Native[] = []) {
  const resolve = unitResolver(units);
  const groups = new Map<string, Group>();
  const groupFor = (supplier: string) => {
    const group = groups.get(supplier) ?? { rows: [], excluded: { unit: 0, tax: 0, invalid: 0 } };
    groups.set(supplier, group);
    return group;
  };
  for (const [source, rows] of [["invoice", invoices], ["warehouse", receipts], ["opening", openings]] as const) {
    for (const row of rows) {
      if (!row.baseQuantity.gt(0) || row.netAmount.lt(0)) continue;
      groupFor(row.supplierId).rows.push({
        id: row.id, supplierId: row.supplierId, date: row.purchasedOn.toISOString().slice(0, 10),
        source, base: new Decimal(row.baseQuantity), amount: new Decimal(row.netAmount),
        order: row.createdAt.getTime(), document: row.invoiceReference?.trim() || row.sheetNumber || "", references: [reference(row.invoiceReference)],
      });
    }
  }
  for (const row of history) {
    const group = groupFor(row.supplierId);
    if (!row.purchasedOn || !row.quantity || !row.unitCost || !new Decimal(row.quantity).gt(0) || !new Decimal(row.unitCost).gt(0)) {
      group.excluded.invalid++; continue;
    }
    if (!/^(?:ضريبة مشتريات )?غير شاملة$/.test(normalized(row.taxLabel ?? ""))) {
      group.excluded.tax++; continue;
    }
    const factor = resolve(row.unitCode);
    if (!factor) { group.excluded.unit++; continue; }
    group.rows.push({
      id: row.id, supplierId: row.supplierId, date: row.purchasedOn, source: "historical",
      amount: new Decimal(row.quantity).mul(row.unitCost), base: factor.mul(row.quantity),
      order: row.sourceRow, document: row.documentNumber,
      references: [reference(row.documentNumber), reference(row.invoiceReference)],
    });
  }

  const totals = new Map<string, ComparisonTotals>();
  for (const [supplierId, { rows, excluded }] of groups) {
    const seen = new Map<string, Movement["source"]>();
    const ids = new Set<string>();
    const result = { ...emptyComparison(), excluded };
    // For a shared invoice prefer approved invoices, then receipts, openings and imports.
    // Keep all distinct lines from the winning source, including partial receipts.
    for (const row of rows.sort(compare)) {
      const key = row.source + ":" + row.id;
      if (ids.has(key)) continue;
      ids.add(key);
      const refs = row.references.filter(Boolean).map(ref => row.date + ":" + ref);
      if (refs.some(ref => seen.has(ref) && seen.get(ref) !== row.source)) continue;
      for (const ref of refs) seen.set(ref, row.source);
      result.last ??= row;
      result.purchaseCount++;
      const cost = row.amount.div(row.base);
      if (result.minimumCost === null || cost.lt(result.minimumCost)) result.minimumCost = cost;
      if (result.maximumCost === null || cost.gt(result.maximumCost)) result.maximumCost = cost;
      result.totalAmount = result.totalAmount.add(row.amount);
      result.totalBaseQuantity = result.totalBaseQuantity.add(row.base);
      if (row.source === "historical") result.historicalCount++;
    }
    totals.set(supplierId, result);
  }
  return totals;
}

export function comparisonPrices(row: ComparisonTotals | undefined, factor: Prisma.Decimal) {
  const last = row?.last;
  // Avoid rounding twice for packs: convert from the exact amounts before rounding.
  const ready = factor.eq(1) ? row?.basePrices : undefined;
  return {
    reference: !last && row?.reference ? {
      source: row.reference.source, cost: new Decimal(row.reference.cost).mul(factor).toDecimalPlaces(6).toFixed(),
    } : undefined,
    lastCost: ready?.last.toFixed() ?? (last ? last.amount.mul(factor).div(last.base).toDecimalPlaces(6).toFixed() : null),
    averageCost: ready?.average.toFixed() ?? (row && last ? row.totalAmount.mul(factor).div(row.totalBaseQuantity).toDecimalPlaces(6).toFixed() : null),
    lastPurchasedAt: last?.date ?? null,
    lastDocument: last?.document || null,
    historicalCount: row?.historicalCount ?? 0,
    excluded: row?.excluded,
  };
}
