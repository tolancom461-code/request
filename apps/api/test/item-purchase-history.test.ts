import "reflect-metadata";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { HistoricalItemPurchaseHistory, historicalCardMappings, summarizeHistoricalPurchases,
  type HistoricalCardPurchase } from "../src/historical-item-purchases.js";
import { PurchaseService } from "../src/purchase.service.js";
import { PurchaseHistoryController } from "../src/purchase.controller.js";
import type { PrismaService } from "../src/prisma.service.js";
import type { BranchScopeService } from "../src/security.js";
import type { DocumentNumberingService } from "../src/document-numbering.service.js";

const itemId = "11111111-1111-4111-8111-111111111111";
const supplierId = "22222222-2222-4222-8222-222222222222";
const otherSupplierId = "33333333-3333-4333-8333-333333333333";
const suppliers = [{ id: supplierId, code: "SUP1", name: "العثيم" }, { id: otherSupplierId, code: "SUP2", name: "مورد آخر" }];
const decimal = (value: string | null) => value === null ? null : new Prisma.Decimal(value);
const original = (values: Record<string, any> = {}, doc: Record<string, any> = {}) => ({
  id: "h1", sourceCode: "000123", sourceName: "حليب", sourceUnit: "علبة", quantity: decimal("2"), unitCost: decimal("11"),
  sourceRow: 7, taxLabel: "غير شاملة", reference: null,
  ...values,
  document: { id: "hd1", number: "P0001", documentDate: new Date("2026-01-01T00:00:00Z"), sourceUrl: "https://tolan.dgtera.com/web#id=1",
    kind: "purchase", sourceStatus: "أمر شراء", supplier: { id: "historical-supplier", name: "العثيم", sourceCode: null }, ...doc },
});

function importedFixture(rows = [original()], payloads: unknown[] = []) {
  const audit = vi.fn(async () => payloads.map(afterData => ({ afterData })));
  const find = vi.fn(async ({ where }: any) => rows.filter(row =>
    where.OR.some((condition: any) => condition.sourceCode === null ? row.sourceCode === null
      : typeof condition.sourceCode === "string" ? row.sourceCode === condition.sourceCode : condition.sourceCode.in.includes(row.sourceCode))
    && row.quantity?.gt(0) && row.document.kind === "purchase" && where.document.sourceStatus.in.includes(row.document.sourceStatus)));
  const tx = { auditLog: { findMany: audit }, historicalDocumentLine: { findMany: find } };
  return { helper: new HistoricalItemPurchaseHistory(), tx: tx as any, audit, find };
}
const card = { id: itemId, sku: "000123", barcode: null, nameAr: "حليب" };

describe("item card historical purchases", () => {
  test("limits large history reads, preserves identity ambiguity and isolates supplier names per item", async () => {
    const items = Array.from({ length: 151 }, (_, i) => ({ ...card, id: "i-" + i, sku: String(i) }));
    const f = importedFixture([
      original({ sourceCode: "0" }), original({ id: "tail", sourceCode: "150" }),
      original({ id: "ambiguous", sourceCode: "5" }),
    ]);
    const sameName = { ...suppliers[1]!, name: suppliers[0]!.name };
    const result = await f.helper.loadMany(f.tx, [...items, { ...items[5]!, id: "another" }],
      [suppliers[0]!, sameName], new Map([["i-0", [suppliers[0]!]], ["i-150", [sameName]]]));
    expect(f.find.mock.calls.map(([arg]) => arg.where.OR[0].sourceCode.in.length)).toEqual([150, 1]);
    expect(result.get("i-0")?.[0]?.supplierId).toBe(supplierId);
    expect(result.get("i-150")?.[0]?.supplierId).toBe(otherSupplierId);
    expect(result.size).toBe(2);
  });

  test("shows raw dates, document references, zero prices and nullable source values without a base unit", async () => {
    const f = importedFixture([original({ unitCost: decimal("0"), reference: "مرجع 7" }), original({ id: "null", unitCost: null }, { id: "hd2", documentDate: null, number: "P0002" })]);
    const rows = await f.helper.load(f.tx, card, suppliers);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ supplierId, quantity: "2", unitCost: "0", purchasedOn: "2026-01-01",
      source: "historical", documentId: "hd1", documentNumber: "P0001", invoiceReference: "مرجع 7", sourceRow: 7, taxLabel: "غير شاملة" });
    expect(rows[1]).toMatchObject({ unitCost: null, purchasedOn: null });
    expect(f.find.mock.calls[0][0].where.OR).toEqual([{ sourceCode: { in: ["000123"] } }]);
  });

  test("uses audited identity for internal SKUs and renames without mixing different names sharing 000003", async () => {
    const payloads = [{ items: [{ itemId, sourceIdentity: JSON.stringify(["000003", "شوكولاتة"]) }] },
      { suppliers: [{ supplierId, sourceNames: ["العثيم"] }] }];
    const f = importedFixture([original({ sourceCode: "000003", sourceName: "شوكولاتة" }), original({ id: "meat", sourceCode: "000003", sourceName: "لحم" })], payloads);
    const rows = await f.helper.load(f.tx, { ...card, sku: "HIST-ITEM-internal", nameAr: "اسم جديد" }, [{ ...suppliers[0], name: "اسم المورد الجديد" }]);
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ id: "h1", supplierId, supplierName: "العثيم" });
    expect(f.find.mock.calls[0][0].where.OR).toEqual([{ sourceCode: { in: ["000003"] } }]);
  });

  test("finds an audited no-code item and preserves separate duplicate source lines", async () => {
    const f = importedFixture([original({ id: "one", sourceCode: null }), original({ id: "two", sourceCode: null })],
      [{ items: [{ itemId, sourceIdentity: JSON.stringify([null, "حليب"]) }] }]);
    const rows = await f.helper.load(f.tx, { ...card, sku: "HIST-ITEM-no-code" }, suppliers);
    expect(rows.map(row => row.id)).toEqual(["one", "two"]);
  });

  test("does not use name alone for a manual card or remove leading zeros from codes", async () => {
    const f = importedFixture([original(), original({ id: "short", sourceCode: "123" })]);
    expect((await f.helper.load(f.tx, card, suppliers)).map(row => row.id)).toEqual(["h1"]);
    expect(await f.helper.load(f.tx, { ...card, sku: "unknown" }, suppliers)).toEqual([]);
  });

  test("rejects quotations, cancelled, zero and negative movements while retaining an eligible free purchase", async () => {
    const f = importedFixture([original({ id: "free", unitCost: decimal("0") }),
      original({ id: "quotation" }, { sourceStatus: "طلب عرض سعر" }), original({ id: "cancelled" }, { sourceStatus: "ملغي" }),
      original({ id: "zero", quantity: decimal("0") }), original({ id: "negative", quantity: decimal("-1") }),
      original({ id: "transfer" }, { kind: "transfer" })]);
    expect((await f.helper.load(f.tx, card, suppliers)).map(row => row.id)).toEqual(["free"]);
  });

  test("batches identities without leaking historical prices across products sharing one code", async () => {
    const f = importedFixture([original(), original({ id: "h2", sourceName: "لبن" })]);
    const second = { ...card, id: "second", nameAr: "لبن" };
    const result = await f.helper.loadMany(f.tx, [card, second], suppliers);
    expect(f.find).toHaveBeenCalledTimes(1);
    expect(result.get(card.id)?.map(row => row.id)).toEqual(["h1"]);
    expect(result.get(second.id)?.map(row => row.id)).toEqual(["h2"]);
    const ambiguous = await f.helper.loadMany(f.tx, [card, { ...card, id: "other" }], suppliers);
    expect(ambiguous.size).toBe(0);
  });

  test("uses one short mapping cache, retries failures and ignores malformed audit payloads", async () => {
    expect(historicalCardMappings([null, { items: [{ itemId, sourceIdentity: "bad json" }] }, { suppliers: [null] }]).items.size).toBe(0);
    const f = importedFixture(); const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    try {
      await Promise.all([f.helper.load(f.tx, card, suppliers), f.helper.load(f.tx, card, suppliers)]);
      expect(f.audit).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(30_001); await f.helper.load(f.tx, card, suppliers); expect(f.audit).toHaveBeenCalledTimes(2);
    } finally { clock.mockRestore(); }
    const failed = importedFixture(); failed.audit.mockRejectedValueOnce(new Error("offline"));
    await expect(failed.helper.load(failed.tx, card, suppliers)).rejects.toThrow("offline");
    await expect(failed.helper.load(failed.tx, card, suppliers)).resolves.toHaveLength(1);
  });

  test("keeps weighted prices separate by supplier, unit and tax basis and preserves full source precision", () => {
    const purchase = (id: string, unitCode: string, taxLabel: string | null, quantity: string, unitCost: string | null, purchasedOn = "2026-01-01"): HistoricalCardPurchase => ({
      id, source: "historical", supplierId, supplierCode: "SUP1", supplierName: "العثيم", quantity, unitCode, unitCost,
      purchasedOn, invoiceReference: null, documentId: "doc", documentNumber: id, sourceUrl: null, sourceRow: 7, taxLabel,
    });
    const rows = [purchase("a", "علبة", "غير شاملة", "1", "0.123456789012"), purchase("b", "علبة", "غير شاملة", "3", "1.123456789012", "2026-01-02"),
      purchase("c", "كيلو", "غير شاملة", "1", "50"), purchase("d", "علبة", "شاملة", "1", "60"),
      purchase("e", "علبة", null, "1", null)];
    const groups = summarizeHistoricalPurchases(rows);
    expect(groups).toHaveLength(4);
    expect(groups.find(group => group.unitCode === "علبة" && group.taxLabel === "غير شاملة"))
      .toMatchObject({ lastCost: "1.123456789012", averageCost: "0.873456789012", purchaseCount: 2, pricedCount: 2 });
    expect(groups.find(group => group.taxLabel === null)).toMatchObject({ lastCost: null, averageCost: null, pricedCount: 0 });
    expect(summarizeHistoricalPurchases(rows, { from: "2026-01-02", to: "2026-01-02" })).toHaveLength(1);
  });

  test("uses original source row order for a paid and free line on the same document instead of UUID order", async () => {
    const f = importedFixture([original({ id: "zz-paid", sourceRow: 7, quantity: decimal("1"), unitCost: decimal("10") }),
      original({ id: "aa-free", sourceRow: 8, quantity: decimal("3"), unitCost: decimal("0") })]);
    const rows = await f.helper.load(f.tx, card, suppliers);
    expect(summarizeHistoricalPurchases(rows)[0]).toMatchObject({ lastCost: "0", averageCost: "2.5", purchaseCount: 2 });
    const merged = historyFixture([original({ id: "zz-paid", sourceRow: 7 }), original({ id: "aa-free", sourceRow: 8, unitCost: decimal("0") })]);
    expect((await merged.service.history(itemId, 1)).purchases.map(purchase => purchase.id)).toEqual(["aa-free", "zz-paid"]);
  });
});

function historyFixture(importedRows = [original()], nativeRows: any[] = []) {
  const imported = importedFixture(importedRows);
  const native = nativeRows.map((row, index) => ({ id: `n${index}`, source: "opening", supplierId, supplierCode: "SUP1", supplierName: "العثيم",
    unitCode: "علبة", quantity: decimal("1"), unitCost: decimal("7"), purchasedOn: new Date("2026-01-01T00:00:00Z"), invoiceReference: null, ...row }));
  const flatten = (value: any): any[] => value && typeof value === "object" && Array.isArray(value.values) ? value.values.flatMap(flatten) : [value];
  const raw = vi.fn(async (parts: TemplateStringsArray, ...values: any[]) => {
    const text = parts.join(" ");
    if (text.includes("SUM(net_amount)")) {
      return [...new Set(native.map(row => row.supplierId))].map(id => ({ itemId, supplierId: id,
        lastPurchasedAt: native.find(row => row.supplierId === id)!.purchasedOn, lastAmount: decimal("7"), lastBaseQuantity: decimal("1"),
        totalAmount: decimal(String(7 * native.filter(row => row.supplierId === id).length)), totalBaseQuantity: decimal(String(native.filter(row => row.supplierId === id).length)),
        purchaseCount: BigInt(native.filter(row => row.supplierId === id).length) }));
    }
    const nested = values.find(value => value && typeof value === "object" && Array.isArray(value.values));
    const filterText = nested?.sql || ""; const flat = values.flatMap(flatten);
    const selectedSupplier = flat.find(value => typeof value === "string" && suppliers.some(supplier => supplier.id === value));
    const dates = flat.filter(value => value instanceof Date) as Date[];
    const from = filterText.includes("purchased_on >=") ? dates[0] : undefined;
    const to = filterText.includes("purchased_on <=") ? dates[filterText.includes("purchased_on >=") ? 1 : 0] : undefined;
    const selected = native.filter(row => (!selectedSupplier || row.supplierId === selectedSupplier) && (!from || row.purchasedOn >= from) && (!to || row.purchasedOn <= to));
    if (text.includes("COUNT(*)")) return [{ purchaseCount: BigInt(selected.length) }];
    return selected.slice(0, Number(values.at(-1)));
  });
  const tx = { ...imported.tx, item: { findUnique: vi.fn(async () => ({ ...card, itemUnits: [], supplierLinks: suppliers.map(supplier => ({ supplierId: supplier.id })) })) },
    supplier: { findMany: vi.fn(async () => suppliers.map(supplier => ({ id: supplier.id, supplierCode: supplier.code, supplierName: supplier.name }))) }, $queryRaw: raw };
  const prisma = { $transaction: async (work: (value: any) => Promise<any>) => work(tx) };
  return { service: new PurchaseService(prisma as unknown as PrismaService, {} as BranchScopeService, {} as DocumentNumberingService), raw };
}

describe("merged item card purchase history", () => {
  test("paginates the merged history and keeps all suppliers selectable for an empty filtered period", async () => {
    const imported = Array.from({ length: 25 }, (_, index) => original({ id: `h${index}` }, { id: `doc${index}`, number: `P${String(index).padStart(4, "0")}`, documentDate: new Date("2026-02-01T00:00:00Z") }));
    const f = historyFixture(imported);
    const first = await f.service.history(itemId, 1); const second = await f.service.history(itemId, 2);
    expect(first.total).toBe(25); expect(first.purchases).toHaveLength(15); expect(second.purchases).toHaveLength(10);
    expect(new Set([...first.purchases, ...second.purchases].map(row => row.id)).size).toBe(25);
    const empty = await f.service.history(itemId, 1, supplierId, { from: "2027-01-01" });
    expect(empty.total).toBe(0); expect(empty.purchases).toEqual([]); expect(empty.suppliers.map(supplier => supplier.id)).toContain(supplierId);
    expect(first.unitCode).toBe(""); expect(first.units).toEqual([]); expect(first.historicalPrices).toHaveLength(1);
  });

  test("merges native and historical sources at page boundaries without changing native comparison prices", async () => {
    const native = Array.from({ length: 23 }, (_, index) => ({ id: `native${index}`, purchasedOn: new Date("2026-03-01T00:00:00Z"), invoiceReference: `ref${23 - index}` }));
    const imported = [original({ id: "new" }, { documentDate: new Date("2026-04-01T00:00:00Z") }), original({ id: "old" })];
    const f = historyFixture(imported, native);
    const first = await f.service.history(itemId, 1); const second = await f.service.history(itemId, 2);
    expect(first.total).toBe(25); expect(first.purchases[0].id).toBe("new");
    expect(first.purchases.slice(1).map(row => row.id)).toEqual(native.slice(0, 14).map(row => row.id));
    expect(second.purchases.map(row => row.id)).toEqual([...native.slice(14).map(row => row.id), "old"]);
    expect(first.suppliers.find(supplier => supplier.id === supplierId)?.lastCost).toBe("7");
    expect(first.historicalPrices[0].lastCost).toBe("11"); expect(first.comparisonScope).toBe("all-time-operational");
    const outside = await f.service.history(itemId, 100_000); expect(outside.purchases).toEqual([]);
  });

  test("applies supplier and inclusive date filters to the unified rows and count", async () => {
    const f = historyFixture([original({ id: "jan" }), original({ id: "feb" }, { documentDate: new Date("2026-02-01T00:00:00Z") }),
      original({ id: "other" }, { documentDate: new Date("2026-02-01T00:00:00Z"), supplier: { id: "h-other", name: "مورد آخر", sourceCode: null } })],
    [{ id: "native-jan" }, { id: "native-feb", purchasedOn: new Date("2026-02-01T00:00:00Z") }]);
    const result = await f.service.history(itemId, 1, supplierId, { from: "2026-02-01", to: "2026-02-01" });
    expect(result.total).toBe(2); expect(result.purchases.map(row => row.id)).toEqual(["native-feb", "feb"]);
    expect(result.historicalPrices).toHaveLength(1); expect(result.suppliers).toHaveLength(2);
  });

  test("prefers a native invoice reference and falls back to the purchase sheet number without a historical document link", async () => {
    const f = historyFixture([], [{ id: "invoice", source: "warehouse", invoiceReference: "INV-42", documentNumber: "PUR-1" },
      { id: "sheet", source: "warehouse", invoiceReference: null, documentNumber: "PUR-2" }]);
    const result = await f.service.history(itemId, 1);
    expect(result.purchases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "invoice", documentNumber: "INV-42", invoiceReference: "INV-42", documentId: null }),
      expect.objectContaining({ id: "sheet", documentNumber: "PUR-2", invoiceReference: null, documentId: null }),
    ]));
  });

  test("validates real dates and date ranges under the administrator permission", () => {
    const history = vi.fn(); const controller = new PurchaseHistoryController({ history } as unknown as PurchaseService);
    controller.history(itemId, { from: "2026-02-01", to: "2026-02-28" });
    expect(history).toHaveBeenCalledWith(itemId, 1, undefined, { from: "2026-02-01", to: "2026-02-28" });
    expect(() => controller.history(itemId, { from: "2026-02-30" })).toThrow();
    expect(() => controller.history(itemId, { from: "2026-02-02", to: "2026-02-01" })).toThrow();
    expect(Reflect.getMetadata("requiredPermissions", PurchaseHistoryController)).toEqual(["admin.manage"]);
  });
});
