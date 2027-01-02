import { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { PurchaseService } from "../apps/api/src/purchase.service.js";

const d = (value: number) => new Prisma.Decimal(value);
const supplier = { id: "s", supplierName: "Supplier", supplierCode: "S", status: "active", deletedAt: null };
const items = ["a", "b", "c"].map(id => ({ id, sku: id, nameAr: id, barcode: null }));
const unit = (itemId: string, factor: number) => ({
  id: itemId + factor, unitId: String(factor), activeBaseItemId: factor === 1 ? itemId : null,
  itemId, conversionFactorToBase: d(factor), isBaseUnit: factor === 1,
  unit: { code: String(factor), nameAr: String(factor), nameEn: null },
});
const opening = (itemId: string, amount: number, quantity: number, day: number) => ({
  id: itemId + day, itemId, supplierId: "s", netAmount: d(amount), baseQuantity: d(quantity),
  purchasedOn: new Date(Date.UTC(2026, 0, day)), createdAt: new Date(0), invoiceReference: null,
});

it("quotes each item's current and snapshotted pack from exact amounts, preserving zero and missing prices", async () => {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    itemSupplier: { findMany: async () => items.map(i => ({ itemId: i.id, supplierId: "s", supplier })) },
    openingPurchase: { findMany: async () => [opening("a", 1, 3, 2), opening("a", 2, 3, 1), opening("b", 0, 4, 1)] },
    purchaseReceipt: { findMany: async () => [] },
    invoiceCostLine: { findMany: async () => [] },
    auditLog: { findMany: async () => [] },
    historicalDocumentLine: { findMany: async () => [] },
  };
  const service = new PurchaseService(tx as never, {} as never, {} as never);
  const result = await service.operationsPrices(tx as never, items,
    [...items.map(i => unit(i.id, 1)), unit("a", 300), unit("b", 10)],
    [{ itemId: "a", factor: d(30) }, { itemId: "a", factor: d(300) }]);
  expect(result.a[0]).toMatchObject({ last: "0.333333", average: "0.5", quantity: "3", date: "2026-01-02" });
  expect(result.a[0].lastByFactor).toEqual({ "300": "100", "30": "10" });
  expect(result.b[0].lastByFactor).toEqual({ "10": "0" });
  expect(result.c[0]).toMatchObject({ last: null, average: null, excluded: { unit: 0, tax: 0, invalid: 0 } });
  expect(result.c[0].lastByFactor).toBeUndefined();
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
});
