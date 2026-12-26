import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  rawSchema,
  emptyRaw,
  calculate,
  matchRow,
  ruleKey,
  outputSchema,
} from "../apps/api/src/invoice-engine.js";
const row = {
  ...emptyRaw().items[0],
  itemId: "milk",
  name: "Milk",
  quantity: "3",
  factor: "24",
  unit: "carton",
  price: "120",
  discount: "0",
  taxRate: "0",
  included: false,
};
const draft = {
  ...emptyRaw(),
  items: [row],
  supplierId: "a",
  supplier: "A",
  reason: null,
  history: null,
  reference: "123",
  date: "2026-01-01",
  currency: "SAR",
  discount: "0",
  net: "360",
  tax: "0",
  total: "360",
};
it("rejects malformed extractions and does not coerce codes or unread amounts", () => {
  expect(rawSchema.parse(emptyRaw()).items[0].price).toBeNull();
  expect(
    rawSchema.safeParse({ ...emptyRaw(), items: [{ ...emptyRaw().items[0], quantity: "2.3x" }] }).success
  ).toBe(false);
  expect(outputSchema().additionalProperties).toBe(false);
  const sample = readFileSync(new URL("../docs/examples/invoice-sp004.json", import.meta.url), "utf8");
  const parsed = rawSchema.parse(JSON.parse(sample));
  expect(parsed.items[0].code).toBe("00042");
  expect(calculate({ ...draft, ...parsed, items: [{ ...row, ...parsed.items[0] }] }).errors).toEqual([]);
});
it("converts packs only with a known factor and checks inclusive, exclusive and exempt tax", () => {
  expect(calculate(draft).lines[0]).toMatchObject({ quantity: "72", price: "5", net: "360.00", problems: [] });
  const v = calculate({
    ...draft,
    net: "300",
    tax: "30",
    total: "330",
    items: [
      { ...row, price: "115", quantity: "1", taxRate: "15", included: true },
      { ...row, quantity: "1", price: "110", discount: "10", taxRate: "15" },
      { ...row, quantity: "1", price: "100", factor: null },
    ],
  });
  expect(v.errors).toEqual([]);
  expect(v.lines[2].problems).toContain("unit");
  expect(calculate({ ...draft, total: "350" }).errors).toContain("total");
  expect(calculate({ ...draft, discount: "10", net: "350", total: "350" }).errors).toEqual([]);
});
it("keeps ambiguous names, conflicting barcodes and changed packs for review", () => {
  const product = {
    id: "1",
    sku: "m",
    barcode: "123",
    nameAr: "Milk",
    nameEn: null,
    nameUr: null,
    itemUnits: [
      {
        unitId: "u",
        isBaseUnit: true,
        unit: { nameAr: "each", nameEn: null, code: "ea" },
        conversionFactorToBase: new Prisma.Decimal(1),
      },
    ],
  };
  expect(matchRow(row, [product, { ...product, id: "2" }], []).itemId).toBeNull();
  expect(matchRow({ ...row, barcode: "321" }, [product], []).itemId).toBeNull();
  expect(matchRow({ ...row, pack: "12" }, [product], []).itemId).toBeNull();
  expect(
    matchRow({ ...row, pack: "12", barcode: "123" }, [{ ...product, nameAr: "Milk 120" }], []).itemId
  ).toBeNull();
  expect(ruleKey({ ...row, pack: "12" })).not.toBe(ruleKey({ ...row, pack: "24" }));
  expect(matchRow(row, [product], [{ itemId: "1", baseUnitId: "u", factor: new Prisma.Decimal(24) }]).factor).toBe(
    "24"
  );
});
