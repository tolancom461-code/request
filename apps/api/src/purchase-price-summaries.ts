import { createHash } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import { Prisma, type PurchasePriceSummary } from "@prisma/client";
import { activeItemUnits } from "./operations-data.js";
import { HistoricalItemPurchaseHistory, type CardHistoryItem, type CardHistorySupplier } from "./historical-item-purchases.js";
import { comparisonPrices, comparisonTotals, emptyComparison, purchaseReference, type ComparisonTotals } from "./warehouse-prices.js";

type Tx = Prisma.TransactionClient;
type Units = Awaited<ReturnType<typeof activeItemUnits>>;
export type PricingItem = CardHistoryItem & { suppliers: CardHistorySupplier[] };
type Context = PricingItem & { units: Units; baseUnitId: string | null; inputKey: string };
type Projection = {
  itemId: string; supplierId: string; inputKey: string; baseUnitId: string | null;
  totals: ComparisonTotals; nativeCount: number;
};
const Decimal = Prisma.Decimal.clone({ precision: 80 });
export const priceKey = (item: string, supplier: string) => item + ":" + supplier;

function grouped<T extends { itemId: string }>(rows: T[]) {
  const byItem = new Map<string, T[]>();
  for (const row of rows) {
    const list = byItem.get(row.itemId) ?? [];
    list.push(row);
    byItem.set(row.itemId, list);
  }
  return byItem;
}

// Include the actual conversion inputs, not unrelated edits such as photos or logos.
function contexts(items: PricingItem[], units: Units): Context[] {
  const byItem = grouped(units);
  return items.map(item => {
    const current = byItem.get(item.id) ?? [];
    const base = current.find(u => u.isBaseUnit && u.activeBaseItemId === item.id && u.conversionFactorToBase.eq(1));
    const inputKey = createHash("sha256").update(JSON.stringify([
      1, item.sku, item.barcode, item.nameAr, base?.unitId,
      current.map(u => [u.id, u.unitId, u.conversionFactorToBase.toFixed(), u.unit.code, u.unit.nameAr, u.unit.nameEn]).sort(),
      item.suppliers.map(s => [s.id, s.code, s.name]).sort(),
    ])).digest("hex");
    return { ...item, units: current, baseUnitId: base?.unitId ?? null, inputKey };
  });
}

const nativeFields = {
  id: true, itemId: true, supplierId: true, baseQuantity: true, netAmount: true,
  purchasedOn: true, createdAt: true, invoiceReference: true,
} as const;

// The rebuild and the uncached path use the same matching, tax and duplicate rules.
async function calculate(tx: Tx, items: Context[], history = new HistoricalItemPurchaseHistory(), approving?:string) {
  const suppliers = new Map(items.flatMap(item => item.suppliers).map(s => [s.id, s]));
  const where = { itemId: { in: items.map(item => item.id) } };
  const imported = await history.loadMany(tx, items, [...suppliers.values()],
    new Map(items.map(i => [i.id, i.suppliers])));
  const receipts = grouped((await tx.purchaseReceipt.findMany({ where, select: {
    ...nativeFields, allocation: { select: { sheet: { select: { number: true } } } },
  } })).map(({ allocation, ...row }) => ({ ...row, sheetNumber: allocation.sheet?.number })));
  const openings = grouped(await tx.openingPurchase.findMany({ where, select: nativeFields }));
  const posted = grouped(await tx.invoiceCostLine.findMany({ where: { ...where, reversedVersion: null }, select: {...nativeFields,invoiceId:true} }));
  const projections: Projection[] = [];
  for (const item of items) {
    const actual = receipts.get(item.id) ?? [];
    const opening = openings.get(item.id) ?? [];
    const invoices = posted.get(item.id) ?? [];
    const incoming = approving && invoices.find(row => row.invoiceId === approving);
    if (incoming) {
      const ref = purchaseReference(incoming.invoiceReference);
      const day = incoming.purchasedOn.toISOString().slice(0,10);
      if (ref && imported.get(item.id)?.some(row => row.supplierId === incoming.supplierId && row.purchasedOn === day &&
        [row.documentNumber,row.invoiceReference].some(value => purchaseReference(value) === ref)))
        throw new ConflictException("Invoice already imported.");
    }
    const prices = comparisonTotals(item.units, imported.get(item.id) ?? [], actual, opening, invoices);
    const counts = new Map(item.suppliers.map(s => [s.id, 0]));
    // An opening can predate the operational link. Never create a supplier link here.
    for (const row of [...actual, ...opening, ...invoices]) counts.set(row.supplierId, (counts.get(row.supplierId) ?? 0) + 1);
    for (const [supplierId, nativeCount] of counts) {
      projections.push({ itemId: item.id, supplierId, nativeCount, baseUnitId: item.baseUnitId,
        inputKey: item.inputKey, totals: prices.get(supplierId) ?? emptyComparison() });
    }
  }
  return projections;
}

// The fixed-point operands keep the exact totals available for conversions. A missing
// purchase has NULL prices; a recorded zero-cost receipt has an actual price of zero.
function ratio(amount: Prisma.Decimal, quantity: Prisma.Decimal) {
  if (!quantity.gt(0)) return Prisma.sql`NULL`;
  return Prisma.sql`ROUND(CAST(${amount.toFixed()} AS DECIMAL(65,24)) / CAST(${quantity.toFixed()} AS DECIMAL(65,24)), 6)`;
}

async function store(tx: Tx, projections: Projection[], revision: number) {
  for (let offset = 0; offset < projections.length; offset += 100) {
    const batch = projections.slice(offset, offset + 100);
    const tuples = batch.map(({ itemId, supplierId, inputKey, baseUnitId, nativeCount, totals: t }) => {
      const { last, excluded } = t;
      const amounts = [t.totalAmount, t.totalBaseQuantity, last?.amount, last?.base];
      if (amounts.some(n => n && (n.decimalPlaces() > 24 || n.gte("1e41"))))
        throw new RangeError("A purchase total cannot be represented exactly in the price summary.");
      return Prisma.sql`(${itemId}, ${supplierId}, ${baseUnitId}, ${revision}, ${inputKey}, ${nativeCount},
        ${t.purchaseCount}, ${t.historicalCount}, ${excluded.unit}, ${excluded.tax}, ${excluded.invalid},
        ${t.totalAmount.toFixed()}, ${t.totalBaseQuantity.toFixed()}, ${ratio(t.totalAmount, t.totalBaseQuantity)},
        ${t.minimumCost?.toFixed(6) ?? null}, ${t.maximumCost?.toFixed(6) ?? null},
        ${last ? ratio(last.amount, last.base) : Prisma.sql`NULL`},
        ${last?.amount.toFixed() ?? null}, ${last?.base.toFixed() ?? null}, ${last?.date ?? null},
        ${last?.document || null}, ${last?.source ?? null}, ${last?.id ?? null}, CURRENT_TIMESTAMP(3))`;
    });
    await tx.$executeRaw`
      INSERT INTO purchase_price_summaries
        (item_id, supplier_id, base_unit_id, history_revision, input_key, native_count,
         purchase_count, historical_count, excluded_unit, excluded_tax, excluded_invalid,
         total_amount, total_base_quantity, average_cost, minimum_cost, maximum_cost, last_cost,
         last_amount, last_base_quantity, last_purchased_on, last_document, last_source, last_movement_id, refreshed_at)
      VALUES ${Prisma.join(tuples)}
      ON DUPLICATE KEY UPDATE
        base_unit_id=VALUES(base_unit_id), history_revision=VALUES(history_revision),
        input_key=VALUES(input_key), native_count=VALUES(native_count), purchase_count=VALUES(purchase_count),
        historical_count=VALUES(historical_count), excluded_unit=VALUES(excluded_unit),
        excluded_tax=VALUES(excluded_tax), excluded_invalid=VALUES(excluded_invalid),
        total_amount=VALUES(total_amount), total_base_quantity=VALUES(total_base_quantity),
        average_cost=VALUES(average_cost), minimum_cost=VALUES(minimum_cost), maximum_cost=VALUES(maximum_cost),
        last_cost=VALUES(last_cost), last_amount=VALUES(last_amount), last_base_quantity=VALUES(last_base_quantity),
        last_purchased_on=VALUES(last_purchased_on), last_document=VALUES(last_document),
        last_source=VALUES(last_source), last_movement_id=VALUES(last_movement_id), refreshed_at=VALUES(refreshed_at)`;
  }
}

async function readStored(tx: Tx, ids: string[]) {
  // The count check also detects inserts made by a previous API release during rollout.
  // Both source tables are append-only and indexed by (item_id, supplier_id).
  return tx.$queryRaw<PurchasePriceSummary[]>`
    SELECT p.item_id AS itemId, p.supplier_id AS supplierId, p.base_unit_id AS baseUnitId,
           p.history_revision AS historyRevision, p.input_key AS inputKey, p.native_count AS nativeCount,
           p.purchase_count AS purchaseCount, p.historical_count AS historicalCount,
           p.excluded_unit AS excludedUnit, p.excluded_tax AS excludedTax, p.excluded_invalid AS excludedInvalid,
           p.total_amount AS totalAmount, p.total_base_quantity AS totalBaseQuantity, p.average_cost AS averageCost,
           p.minimum_cost AS minimumCost, p.maximum_cost AS maximumCost, p.last_cost AS lastCost,
           p.last_amount AS lastAmount, p.last_base_quantity AS lastBaseQuantity, p.last_purchased_on AS lastPurchasedOn,
           p.last_document AS lastDocument, p.last_source AS lastSource, p.last_movement_id AS lastMovementId,
           p.refreshed_at AS refreshedAt
    FROM purchase_price_summaries p JOIN purchase_price_state v ON v.id = 1 AND v.revision = p.history_revision
    WHERE p.item_id IN (${Prisma.join(ids)}) AND p.native_count =
      (SELECT COUNT(*) FROM purchase_receipts r WHERE r.item_id=p.item_id AND r.supplier_id=p.supplier_id)
      + (SELECT COUNT(*) FROM opening_purchases o WHERE o.item_id=p.item_id AND o.supplier_id=p.supplier_id)
      + (SELECT COUNT(*) FROM invoice_cost_lines c WHERE c.item_id=p.item_id AND c.supplier_id=p.supplier_id AND c.reversed_version IS NULL)`;
}

function fromStored(p: PurchasePriceSummary): ComparisonTotals | null {
  const t: ComparisonTotals = { ...emptyComparison(), purchaseCount: p.purchaseCount,
    totalAmount: new Decimal(p.totalAmount), totalBaseQuantity: new Decimal(p.totalBaseQuantity),
    historicalCount: p.historicalCount, minimumCost: p.minimumCost, maximumCost: p.maximumCost,
    excluded: { unit: p.excludedUnit, tax: p.excludedTax, invalid: p.excludedInvalid } };
  if (!p.purchaseCount) {
    if (!p.totalAmount.isZero() || !p.totalBaseQuantity.isZero() || p.historicalCount ||
      [p.lastCost, p.averageCost, p.minimumCost, p.maximumCost, p.lastPurchasedOn, p.lastDocument,
        p.lastMovementId, p.lastAmount, p.lastBaseQuantity, p.lastSource].some(value => value !== null)) return null;
    return t;
  }
  if (!p.lastPurchasedOn || !p.lastMovementId || !p.lastAmount || !p.lastBaseQuantity?.gt(0)
    || !p.totalBaseQuantity.gt(0) || !p.lastCost || !p.averageCost || !p.minimumCost || !p.maximumCost
    || (p.lastSource !== "invoice" && p.lastSource !== "warehouse" && p.lastSource !== "opening" && p.lastSource !== "historical")) return null;
  t.last = { id: p.lastMovementId, supplierId: p.supplierId, source: p.lastSource,
    date: p.lastPurchasedOn.toISOString().slice(0,10), document: p.lastDocument ?? "",
    amount: new Decimal(p.lastAmount), base: new Decimal(p.lastBaseQuantity), order: 0, references: [] };
  t.basePrices = { last: p.lastCost, average: p.averageCost };
  return t;
}

export async function warehousePriceTotals(tx: Tx, items: PricingItem[], units: Units) {
  const totals = new Map<string, ComparisonTotals>();
  if (!items.length) return totals;
  const current = contexts(items, units);
  const rows = await readStored(tx, current.map(i => i.id));
  const ready = new Map(rows.map(p => [priceKey(p.itemId, p.supplierId), p]));
  const missing = current.filter(item => item.suppliers.some(s => {
    const key = priceKey(item.id, s.id);
    const row = ready.get(key);
    if (!row || row.inputKey !== item.inputKey || row.baseUnitId !== item.baseUnitId) return true;
    const value = fromStored(row);
    if (!value) return true;
    totals.set(key, value);
    return false;
  }));
  if (missing.length) {
    for (const row of await calculate(tx, missing)) totals.set(priceKey(row.itemId, row.supplierId), row.totals);
  }
  // Preserve the distinction between no history and excluded historical rows.
  for (const [key, t] of totals) if (!t.last && !Object.values(t.excluded).some(Boolean)) totals.delete(key);
  return totals;
}

export async function invalidatePurchaseHistory(tx: Pick<Tx, "$executeRaw">) {
  const count = await tx.$executeRaw`UPDATE purchase_price_state SET revision = revision + 1 WHERE id = 1`;
  if (count !== 1) throw new Error("Missing purchase price revision.");
}

async function prepare(tx: Tx, ids: string[], history?: HistoricalItemPurchaseHistory, approving?:string) {
  const state = await tx.purchasePriceState.findUniqueOrThrow({ where: { id: 1 } });
  const items = await tx.item.findMany({
    where: { id: { in: ids } }, select: { id: true, sku: true, barcode: true, nameAr: true,
      supplierLinks: { where: { supplier: { status: "active", deletedAt: null } },
        select: { supplier: { select: { id: true, supplierCode: true, supplierName: true } } } } },
  });
  const current = contexts(items.map(({supplierLinks, ...i}) => ({
    ...i, suppliers: supplierLinks.map(({ supplier: s }) => ({ id: s.id, code: s.supplierCode, name: s.supplierName })),
  })), await activeItemUnits(tx, ids));
  const projections = await calculate(tx, current, history, approving);
  return { revision: state.revision, projections };
}

// Call only after locking the item in the source write transaction.
export async function refreshPurchasePrices(tx: Tx, itemId: string, suppliers: string[]) {
  const affected = new Set(suppliers);
  const batch = await prepare(tx, [itemId]);
  await store(tx, batch.projections.filter(p => affected.has(p.supplierId)), batch.revision);
}

// Locks for all affected items are already held. Remove obsolete summaries even
// when the supplier has no item link and its last posting has just been reversed.
export async function refreshInvoicePrices(tx: Tx, ids: string[], supplierId: string, approving?:string) {
  if (!ids.length) return;
  const batch = await prepare(tx, ids, undefined, approving);
  const prices = batch.projections.filter(p => p.supplierId === supplierId);
  const present = new Set(prices.map(p => p.itemId));
  const missing = ids.filter(id => !present.has(id));
  if (missing.length) await tx.purchasePriceSummary.deleteMany({where:{supplierId,itemId:{in:missing}}});
  await store(tx, prices, batch.revision);
}

function verify(p: Projection, stored: PurchasePriceSummary | undefined) {
  if (!stored || stored.inputKey !== p.inputKey || stored.baseUnitId !== p.baseUnitId ||
      stored.nativeCount !== p.nativeCount) return false;
  const t = fromStored(stored);
  const expected = p.totals;
  if (!t || !t.totalAmount.eq(expected.totalAmount) || !t.totalBaseQuantity.eq(expected.totalBaseQuantity)
    || t.purchaseCount !== expected.purchaseCount || t.last?.id !== expected.last?.id
    || t.last?.source !== expected.last?.source || t.last?.base.toFixed() !== expected.last?.base.toFixed()
    || t.last?.amount.toFixed() !== expected.last?.amount.toFixed()
    || t.minimumCost?.toFixed(6) !== expected.minimumCost?.toFixed(6)
    || t.maximumCost?.toFixed(6) !== expected.maximumCost?.toFixed(6)) return false;
  return JSON.stringify(comparisonPrices(t, new Decimal(1))) === JSON.stringify(comparisonPrices(expected, new Decimal(1)));
}

export async function rebuildPriceBatch(tx: Tx, ids: string[], write: boolean, history?: HistoricalItemPurchaseHistory) {
  if (!ids.length) throw new Error("Empty price rebuild batch.");
  if (write) await tx.$queryRaw`SELECT id FROM items WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const { revision, projections } = await prepare(tx, ids, history);
  if (write) await store(tx, projections, revision);
  const rows = new Map((await readStored(tx, ids)).map(p => [priceKey(p.itemId, p.supplierId), p]));
  const mismatches = projections.filter(p => !verify(p, rows.get(priceKey(p.itemId, p.supplierId)))).length;
  if (write && mismatches) throw new Error("Summary verification failed. Batch rolled back.");
  return {
    revision, pairs: projections.length, mismatches,
    priced: projections.filter(p => p.totals.last).length,
    missingBase: projections.filter(p => !p.baseUnitId).length,
    movements: projections.reduce((n,p) => n + p.totals.purchaseCount, 0),
    historical: projections.reduce((n,p) => n + p.totals.historicalCount, 0),
    excludedUnit: projections.reduce((n,p) => n + p.totals.excluded.unit, 0),
    excludedTax: projections.reduce((n,p) => n + p.totals.excluded.tax, 0),
    excludedInvalid: projections.reduce((n,p) => n + p.totals.excluded.invalid, 0),
  };
}
