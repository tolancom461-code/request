import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, expect, it, vi } from "vitest";
import { secureMysqlUrl } from "../apps/api/src/config.js";
import { activeItemUnits } from "../apps/api/src/operations-data.js";
import { HistoricalItemPurchaseHistory } from "../apps/api/src/historical-item-purchases.js";
import { comparisonPrices } from "../apps/api/src/warehouse-prices.js";
import { invalidatePurchaseHistory, priceKey, rebuildPriceBatch, refreshPurchasePrices,
  warehousePriceTotals } from "../apps/api/src/purchase-price-summaries.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(new URL(url).pathname) || url !== process.env.DATABASE_URL)
  throw new Error("An isolated verification database is required");
const db = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(url) } } });
afterAll(() => db.$disconnect());
const options = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
async function fixture() {
  const code = randomUUID().slice(0, 8);
  const category = await db.category.create({ data: { code, nameAr: "أغذية" } });
  const user = await db.user.create({ data: { username: "prices-" + code } });
  const supplier = await db.supplier.create({ data: { supplierCode: code, supplierName: "Vendor " + code } });
  const supplierId = supplier.id;
  const item = await db.item.create({ data: { sku: code, nameAr: "صنف", categoryId: category.id,
    supplierLinks: { create: { supplierId } } } });
  const itemId = item.id;
  const unit = await db.unit.create({ data: { code, nameAr: "حبة" } });
  const base = await db.itemUnit.create({ data: { itemId, unitId: unit.id, conversionFactorToBase: 1,
    isBaseUnit: true, activeBaseItemId: itemId } });
  const inputs = { ...item, suppliers: [{ id: supplierId, name: supplier.supplierName, code }] };
  const read = async (factor = 1) => {
    const rows = await warehousePriceTotals(db, [inputs], await activeItemUnits(db, [itemId]));
    return comparisonPrices(rows.get(priceKey(itemId, supplierId)), new Prisma.Decimal(factor));
  };
  const rebuild = (write: boolean) => db.$transaction(tx => rebuildPriceBatch(tx, [itemId], write), options);
  const stored = () => db.purchasePriceSummary.findUniqueOrThrow({ where: { itemId_supplierId: { itemId, supplierId } } });
  const opening = (day: number, cost: number, quantity = 100, multiplier = 1) => ({
    itemId, supplierId, operationId: randomUUID(), itemUnitId: base.id, unitCode: code, supplierCode: code,
    supplierName: supplier.supplierName, quantity, baseQuantity: quantity * multiplier, unitCost: cost,
    netAmount: quantity * cost, purchasedOn: new Date(Date.UTC(2026, 0, day)),
    invoiceReference: "TEST-" + day, recordedByUserId: user.id,
  });
  const append = (day: number, cost: number, rollback = false) => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM items WHERE id = ${itemId} FOR UPDATE`;
    await tx.openingPurchase.create({ data: opening(day, cost) });
    await refreshPurchasePrices(tx, itemId, [supplierId]);
    if (rollback) throw new Error("test rollback");
  }, options);
  return { code, supplier, itemId, supplierId, unit, read, rebuild, stored, opening, append };
}

it("keeps exact totals across backdated and concurrent purchases, replayed rebuilds and rollback", async () => {
  const f = await fixture();
  expect(await f.rebuild(true)).toMatchObject({ pairs: 1, priced: 0, mismatches: 0 });
  expect(await f.read()).toMatchObject({ lastCost: null, averageCost: null, lastPurchasedAt: null });
  await f.append(3, 12);
  await Promise.all([f.append(1, 10), f.append(2, 11)]);
  expect(await f.read()).toMatchObject({ lastCost: "12", averageCost: "11", lastDocument: "TEST-3" });
  await f.append(4, 13);
  await expect(f.append(5, 15, true)).rejects.toThrow("test rollback");
  const result = await f.stored();
  expect(result.purchaseCount).toBe(4);
  expect([result.totalBaseQuantity, result.totalAmount, result.minimumCost, result.maximumCost,
    result.averageCost, result.lastCost].map(x => x?.toFixed())).toEqual(["400", "4600", "10", "13", "11.5", "13"]);
  expect(await f.rebuild(false)).toMatchObject({ movements: 4, mismatches: 0 });
  expect(await f.rebuild(true)).toMatchObject({ movements: 4, pairs: 1, mismatches: 0 });
  expect(await db.openingPurchase.count({ where: { itemId: f.itemId } })).toBe(4);
});

it("uses the summary on a hit, converts before rounding and detects writes by an older app", async () => {
  const f = await fixture();
  await db.openingPurchase.create({ data: f.opening(1, 1, 1, 3) });
  await f.rebuild(true);
  const spy = vi.spyOn(HistoricalItemPurchaseHistory.prototype, "loadMany");
  try {
    expect(await f.read()).toMatchObject({ averageCost: "0.333333" });
    expect(await f.read(3)).toMatchObject({ lastCost: "1", averageCost: "1" });
    expect(spy).not.toHaveBeenCalled();
    await db.openingPurchase.create({ data: f.opening(2, 0, 1) });
    expect(await f.read()).toMatchObject({ lastCost: "0", averageCost: "0.25" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await f.stored()).purchaseCount).toBe(1);
    expect((await f.rebuild(false)).mismatches).toBe(1);
    expect((await f.rebuild(true)).mismatches).toBe(0);
    expect(await f.read()).toMatchObject({ lastCost: "0", averageCost: "0.25" });
  } finally { spy.mockRestore(); }
});

it("discards an outdated import or unit mapping, keeping exclusions separate from actual prices", async () => {
  const f = await fixture();
  await f.rebuild(true);
  const party = await db.historicalEntity.create({ data: { kind: "supplier", sourceKey: randomUUID(), name: f.supplier.supplierName } });
  await db.$transaction(async tx => {
    await tx.historicalDocument.create({ data: {
      kind: "purchase", number: "D-" + f.code, sourceStatus: "مقفل", contentHash: randomUUID(),
      documentDate: new Date("2026-01-10"), supplierId: party.id,
      lines: { create: ["علبة", "حبة", "حبة", "حبة"].map((sourceUnit, i) => ({
        position: i + 1, sourceRow: i + 1, sourceCode: f.code, sourceName: "صنف", sourceUnit,
        quantity: 4, unitCost: i === 2 ? null : 14, taxLabel: i === 1 ? "شاملة" : "غير شاملة",
        issues: [], sourceData: {},
      })) },
    } });
    await invalidatePurchaseHistory(tx);
  });
  expect(await f.read()).toMatchObject({ lastCost: "14", historicalCount: 1, excluded: { unit: 1, tax: 1, invalid: 1 } });
  expect(await f.rebuild(true)).toMatchObject({ historical: 1, excludedUnit: 1, excludedTax: 1, excludedInvalid: 1 });
  await db.unit.update({ where: { id: f.unit.id }, data: { nameAr: "غرام" } });
  expect(await f.read()).toMatchObject({ lastCost: null, averageCost: null, excluded: { unit: 2 } });
  expect(await f.rebuild(true)).toMatchObject({ priced: 0, excludedUnit: 2, mismatches: 0 });
  expect((await f.stored()).lastDocument).toBeNull();
});
