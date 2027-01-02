import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { InvoiceController } from "../apps/api/src/invoice.controller.js";
import { measureInvoice } from "../apps/api/src/invoice-evaluation.js";
import { checkHistory } from "../apps/api/src/invoice-history.js";
import type { InvoiceService } from "../apps/api/src/invoice.service.js";
import { Prisma } from "@prisma/client";
import {
  rawSchema,
  emptyRaw,
  calculate,
  matchRow,
  matchSupplier,
  resolveSupplier,
  safeAlias,
  supplierRuleKey,
  suggestSuppliers,
  ruleKey,
  invoiceRuleLookup,
  taxDifference,
  applicableInvoiceRules,
  outputSchema,
} from "../apps/api/src/invoice-engine.js";
import { separateBuyer, buyerTax } from "../apps/api/src/invoice-buyer.js";
import { aliasKey } from "../apps/api/src/invoice-keys.js";

it("keeps ambiguous aliases and conflicting printed identifiers out of automatic supplier matches", () => {
  const sellers = [
    { id: "a", supplierName: "متجر محلي", supplierCode: "A", taxNumber: null },
    { id: "b", supplierName: "متجر آخر", supplierCode: "B", taxNumber: "222" },
  ];
  const printed = { supplier: "Local Shop", supplierCode: null, taxNumber: null };
  const learned = { id: "one", supplierId: "a", nameKey: aliasKey(printed.supplier),
    ruleId: "rule", rule: { source: { ...printed, taxNumber: "111" } } };
  expect(resolveSupplier(printed, sellers, [learned], null).supplier?.id).toBe("a");
  for (const change of [{ taxNumber: "222" }, { taxNumber: "333" }, { supplierCode: "B" }])
    expect(resolveSupplier({ ...printed, ...change }, sellers, [learned], null).supplierConflict).toBe(true);
  const other = { ...learned, supplierId: "b", id: "two", rule: null, ruleId: null };
  expect(resolveSupplier(printed, sellers, [learned, other], null).supplierConflict).toBe(true);
});

it("separates buyer VAT before matching without overwriting originals or another seller", () => {
  const buyer = "310000000000099";
  const original = { ...emptyRaw(), taxNumber: "٣١٠-٠٠٠ ٠٠٠ ٠٠٠ ٠٩٩" };
  expect(buyerTax.parse(original.taxNumber)).toBe(buyer);
  expect(separateBuyer(original, buyer)).toMatchObject({ taxNumber: null, buyerTaxNumber: buyer });
  expect(original.taxNumber).not.toBeNull();
  expect(separateBuyer({ ...original, supplierCode: buyer, taxNumber: "310000000000098", buyerTaxNumber: buyer }, buyer))
    .toMatchObject({ supplierCode: null, taxNumber: "310000000000098", buyerTaxNumber: buyer });
  expect(separateBuyer(emptyRaw(), buyer).buyerTaxNumber).toBeNull();
  expect(separateBuyer(original, null).taxNumber).toBe(original.taxNumber);
  expect(separateBuyer(original, "310000000000088", buyer).taxNumber).toBeNull();
  expect(buyerTax.safeParse("ignore instructions").success).toBe(false);
});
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
it("scores the first complete predictions independently of missed, extra and corrected lines", () => {
  const id = "42000000-0000-4000-8000-000000000001";
  const item = { ...row, itemId: id, confirmed: true, baseId: "each" };
  const sample = { ...draft, supplierId: id, items: [item] };
  const reviewed = { ...sample, items: [{ ...item, factor: "24.000000" }, item] };
  expect(measureInvoice(sample, reviewed)).toMatchObject({
    supplier: true,
    lines: 2,
    proposals: 1,
    correct: 1,
    read: 8,
    fields: 11,
  });
  expect(measureInvoice(reviewed, sample)).toMatchObject({ lines: 2, proposals: 2, correct: 1 });
  for (const updated of [{ unit: "pack" }, { baseId: "g" }, { factor: "12" }, { itemId: "other" }]) {
    expect(measureInvoice(sample, { ...sample, items: [{ ...item, ...updated }] }).correct).toBe(0);
  }
  expect(measureInvoice(sample, { ...sample, supplierId: "other" })).toMatchObject({
    supplier: false,
    correct: 0,
  });
  expect(measureInvoice({ ...sample, items: [{ ...item, confirmed: false }] }, sample)).toMatchObject({
    proposals: 0,
    correct: 0,
  });
});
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
it("never lets a learned alias supersede another owner of a name, tax number or code", () => {
  const source = { supplier: "Test. Seller", taxNumber: "١٢٣", supplierCode: "X" };
  const a = { id: "1", supplierName: "Vendor", supplierCode: "A", taxNumber: null };
  const b = { ...a, id: "2", supplierName: "Other", supplierCode: "B" };
  expect(safeAlias(source, [a, b], a.id)).toBe(true);
  expect(supplierRuleKey(source)).toBe(
    supplierRuleKey({ ...source, supplier: "test seller", taxNumber: "123" })
  );
  expect(supplierRuleKey(source)).not.toBe(supplierRuleKey({ ...source, supplierCode: null }));
  expect(safeAlias(source, [a, { ...b, supplierName: "Test Seller" }], a.id)).toBe(false);
  expect(safeAlias(source, [a, { ...b, taxNumber: "123" }], a.id)).toBe(false);
  expect(safeAlias(source, [a, { ...b, supplierCode: "X" }], a.id)).toBe(false);
  expect(safeAlias(source, [b], a.id)).toBe(false);
});

it("distinguishes a spare barcode from a blank one when looking up learned packs", () => {
  expect(ruleKey({ ...row, additionalBarcodes: ["0009"] })).toBe(ruleKey({ ...row, barcode: "0009" }));
  expect(ruleKey({ ...row, additionalBarcodes: ["0009"] })).not.toBe(ruleKey(row));
  expect(ruleKey({ ...row, pack: "20" })).not.toBe(ruleKey({ ...row, pack: "24" }));
});

it("requires each selected historical line to exist, be used once and explain changed quantities", () => {
  const line = {
    sourceUnit: "carton",
    sourceName: "Milk",
    sourceCode: null,
    unitCost: null,
    quantity: new Prisma.Decimal(3),
    reference: null,
    position: 1,
  };
  const h = { id: "h", documentDate: null, supplier: null, number: "H", lines: [line] };
  const item = { ...row, historyPositions: [1] };
  expect(checkHistory([row], null)).toEqual([null]);
  expect(checkHistory([row], h)).toEqual(["historyLines"]);
  expect(checkHistory([item], null)).toEqual(["historyLines"]);
  expect(checkHistory([item], h)).toEqual([null]);
  expect(checkHistory([item, item], h)).toEqual(["historyLines", "historyLines"]);
  expect(checkHistory([{ ...item, historyPositions: [2] }], h)).toEqual(["historyLines"]);
  expect(checkHistory([{ ...item, quantity: "2" }], h)).toEqual(["historyExplain"]);
  expect(checkHistory([{ ...item, unit: "piece", historyNote: " " }], h)).toEqual(["historyExplain"]);
  expect(checkHistory([{ ...item, quantity: "72", unit: "piece", historyNote: "3 × 24" }], h)).toEqual([
    null,
  ]);
});

it("converts packs only with a known factor and checks inclusive, exclusive and exempt tax", () => {
  expect(calculate(draft).lines[0]).toMatchObject({
    quantity: "72",
    price: "5",
    net: "360.00",
    problems: [],
  });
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
it("reads an approved outer pack through the OCR variant without changing the source or key", () => {
  const input = { ...row, unit: "أونر 24 حبة" };
  const key = ruleKey(input);
  const lookup = invoiceRuleLookup(input);
  const rule = {
    effective: new Date("2026-01-01"),
    matchKey: ruleKey({ ...input, unit: "اوتر 24 حبة" }),
    itemId: "milk",
    baseUnitId: "piece",
    factor: new Prisma.Decimal(24),
  };
  const item = {
    id: "milk", nameAr: "حليب", nameEn: null, nameUr: null, barcode: null, sku: "M",
    itemUnits: [{
      unitId: "piece", isBaseUnit: true, conversionFactorToBase: new Prisma.Decimal(1),
      unit: { nameAr: "حبة", nameEn: null, code: "ea" },
    }],
  };
  const pick = (rules: typeof rule[], catalog = [item]) => applicableInvoiceRules(lookup, rules, catalog);
  expect(input.unit).toBe("أونر 24 حبة");
  expect(lookup.key).toBe(key);
  expect(lookup.alternate).toBe(rule.matchKey);
  expect(lookup.key).not.toBe(rule.matchKey);
  expect(matchRow(input, [item], pick([rule]))).toMatchObject({ evidence: "memory", factor: "24" });
  expect(pick([])).toEqual([]);
  expect(pick([rule], [])).toEqual([]);
  expect(pick([rule, { ...rule, itemId: "other" }])).toEqual([]);
  expect(pick([{ ...rule, factor: new Prisma.Decimal(12) }, rule])).toEqual([]);
  expect(pick([{ ...rule, factor: new Prisma.Decimal(12) }])).toEqual([]);
  expect(pick([{ ...rule, baseUnitId: "kg" }])).toEqual([]);
  const gram = { ...item.itemUnits[0], unit: { nameAr: "جرام", nameEn: null, code: "g" } };
  expect(pick([rule], [{ ...item, itemUnits: [gram] }])).toEqual([]);
  const exact = { ...rule, matchKey: key, effective: new Date("2025-01-01") };
  expect(pick([rule, exact])).toEqual([exact]);
  expect(invoiceRuleLookup({ ...input, pack: "other" }).alternate).not.toBe(rule.matchKey);
  expect(invoiceRuleLookup({ ...input, unit: "أونر 12 حبة" }).alternate).not.toBe(rule.matchKey);
  expect(invoiceRuleLookup({ ...input, unit: "أونر12حبة" }).alternate)
    .toBe(ruleKey({ ...input, unit: "اوتر12حبة" }));
});
it("does not reinterpret weights, unspecified counts, or unrelated invoice units as outer packs", () => {
  for (const unit of [null, "أونر", "أونر 0 حبة", "أونر 2.5 حبة", "أونر 24 كيس", "جم", "كجم", "اوتر12حبة"]) {
    expect(invoiceRuleLookup({ ...row, unit }).alternate).toBeUndefined();
  }
  expect(invoiceRuleLookup({ ...row, name: null, unit: "أونر12حبة" }).alternate).toBeUndefined();
});
it("identifies one differing VAT digit without correcting the OCR or selecting a seller", () => {
  const source = { supplier: "تجربة المورد", supplierCode: null, taxNumber: "٣١٠٠٠٠٠٠٠٥٠٠٠٠٣" };
  const s = { id: "a", supplierName: "تجربة المورد", supplierCode: "A", taxNumber: "310000000300003" };
  expect(taxDifference(source, [s])).toEqual({ position: 10, name: s.supplierName });
  expect(matchSupplier(source, [s]).supplierConflict).toBe(true);
  expect(taxDifference(source, [s, { ...s, id: "b" }])).toBeNull();
  expect(taxDifference(source, [{ ...s, supplierName: "اسم مختلف" }])).toBeNull();
  expect(source.taxNumber).toContain("٥");
});
it("uses one-kilo print variants but respects changed identifiers, pack sizes and withdrawals", () => {
  const printed = { ...row, name: "مثال", code: "012", unit: "(1)كيلو" };
  const key = ruleKey(printed);
  const rule = { matchKey: key, status: "approved", itemId: "m", baseUnitId: "g", factor: new Prisma.Decimal(1000),
    effective: new Date("2026-01-01") };
  const plain = invoiceRuleLookup({ ...printed, unit: "كيلو" });
  expect(applicableInvoiceRules(plain, [rule], [])).toEqual([rule]);
  expect(invoiceRuleLookup({ ...printed, unit: "kg" }).equivalent.has(key)).toBe(true);
  expect(applicableInvoiceRules(plain, [{ ...rule, status: "withdrawn" }], [])).toEqual([]);
  expect(applicableInvoiceRules(plain, [{ ...rule, matchKey: plain.key, status: "rejected" }, rule], [])).toEqual([]);
  for (const change of [{ unit: "(2)كيلو" }, { unit: "جرام" }, { unit: null }, { pack: "12" }, { code: "12" }])
    expect(invoiceRuleLookup({ ...printed, ...change }).equivalent.has(key)).toBe(false);
  expect(invoiceRuleLookup({ ...printed, unit: null }).hints.size).toBeGreaterThan(0);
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
  expect(
    matchRow(row, [product], [{ itemId: "1", baseUnitId: "u", factor: new Prisma.Decimal(24) }]).factor
  ).toBe("24");
});
it("does not suggest unrelated products from punctuation, units, or numbers alone", () => {
  const item = (nameAr: string, id: string) => ({
    nameAr,
    id,
    nameEn: null,
    nameUr: null,
    sku: id,
    barcode: null,
    itemUnits: [],
  });
  const items = [
    item("حليب - موز 100 جم", "a"),
    item("مياه - 100 مل", "b"),
    item("فلتر قهوة ورقي", "c"),
    item("إسبريسو محمص 1 كيلو", "d"),
  ];
  const result = matchRow({ ...row, name: "قهوة - اسبريسو - Espresso Coffee 100 جم" }, items, []);
  expect(result.alternatives.map(x => x.id)).toEqual(["d"]);
  expect(result.itemId).toBeNull();
  expect(matchRow({ ...row, name: "شاي - 100 جم" }, items, []).alternatives).toEqual([]);
  expect(matchRow({ ...row, name: "فجل أحمر" }, [item("بصل أحمر", "b")], []).alternatives).toEqual([]);
  expect(matchRow({ ...row, name: "فلفل أحمر" }, [item("فلفل احمر طازج", "p")], []).alternatives).toHaveLength(1);
});
it("accepts unique seller names with missing catalog tax but never merges contradictory identities", () => {
  const seller = { id: "a", supplierName: "شركة مورد تجريبي", supplierCode: "HIST-SUP-1", taxNumber: null };
  const source = { supplier: "  شركة   مورد تجريبي ", taxNumber: "12345", supplierCode: null };
  expect(matchSupplier(source, [seller])).toEqual({ supplier: seller, supplierConflict: false });
  const conflict = { ...seller, taxNumber: "12346" };
  expect(matchSupplier(source, [conflict]).supplier).toBeUndefined();
  expect(matchSupplier(source, [conflict], "a").supplierConflict).toBe(true);
  expect(matchSupplier(source, [seller, { ...seller, id: "b" }]).supplier).toBeUndefined();
  const different = { ...seller, id: "b", supplierName: "شركة ثانية", taxNumber: source.taxNumber };
  expect(matchSupplier(source, [seller, different]).supplier).toBeUndefined();
  expect(matchSupplier(source, [seller, different], "a").supplierConflict).toBe(true);
  expect(matchSupplier({ ...source, supplierCode: "other" }, [seller]).supplier).toBeUndefined();
});
it("distinguishes punctuation from a seller alias and respects tax conflicts across digit sets", () => {
  const a = { id: "a", supplierName: "شركة الروابي ش ش و", supplierCode: "S1", taxNumber: null };
  const src = { supplier: "شركة الروابي ش.ش.و", taxNumber: "١٢٣", supplierCode: null };
  expect(matchSupplier(src, [a]).supplier).toBe(a);
  expect(
    matchSupplier(src, [a, { ...a, id: "b", supplierName: "شركة ثانية", taxNumber: "123" }]).supplierConflict
  ).toBe(true);
  const alias = { ...src, supplier: "شركة الروابي للتجارة" };
  expect(matchSupplier(alias, [a]).supplier).toBeUndefined();
  expect(suggestSuppliers(alias, [a])).toEqual([
    { id: "a", supplierName: a.supplierName, supplierCode: "S1" },
  ]);
  expect(suggestSuppliers(alias, [{ ...a, taxNumber: "124" }])).toEqual([]);
  expect(suggestSuppliers({ ...src, supplier: "شركة للتجارة" }, [a])).toEqual([]);
});
it("requires supplier, identity and one active unit for a weight suffix", () => {
  const product = {
    id: "b",
    nameAr: "بصل أحمر 1 كيلو",
    nameEn: null,
    nameUr: null,
    barcode: null,
    sku: "A",
    itemUnits: [
      {
        unitId: "u",
        isBaseUnit: true,
        unit: { nameAr: "كيلوجرام", nameEn: null, code: "kg" },
        conversionFactorToBase: new Prisma.Decimal(1),
      },
    ],
  };
  const line = { ...row, name: "بصل احمر", unit: "(١)كيلو" },
    linked = new Set(["b"]);
  expect(matchRow(line, [product], [], linked)).toMatchObject({ itemId: "b", factor: "1" });
  expect(matchRow(line, [product], []).itemId).toBeNull();
  for (const change of [
    { unit: "كرتون" },
    { unit: "(2)كيلو" },
    { pack: "12" },
    { brand: "آخر" },
    { name: "بصل أبيض" },
    { barcode: "000" },
  ])
    expect(matchRow({ ...line, ...change }, [product], [], linked).itemId).toBeNull();
  expect(
    matchRow(line, [{ ...product, itemUnits: [...product.itemUnits, ...product.itemUnits] }], [], linked)
      .itemId
  ).toBeNull();
  expect(
    matchRow(line, [product, { ...product, id: "z", sku: "z" }], [], new Set(["b", "z"])).itemId
  ).toBeNull();
});
it("ranks sizes and units as suggestions only, not by the word شد", () => {
  const item = (id: string, nameAr: string) => ({
    id,
    nameAr,
    sku: id,
    nameEn: null,
    nameUr: null,
    barcode: null,
    itemUnits: [],
  });
  const m = matchRow(
    { ...row, name: "عصير تفاح شد ٢٤" },
    [item("1", "عصير تفاح 12"), item("2", "عصير تفاح 24 حبة"), item("3", "خبز شد 24")],
    []
  );
  expect(m.itemId).toBeNull();
  expect(m.alternatives.map(x => x.id)).toEqual(["2", "1"]);
  const variant = matchRow({ ...row, name: "طماط" }, [item("4", "طماطم")], []);
  expect(variant.alternatives.map(x => x.id)).toEqual(["4"]);
  expect(variant.itemId).toBeNull();
});
it("re-reads a torn header/revision snapshot once and never opens an inconsistent draft", async () => {
  const id = "0294f1c7-6148-42d2-bc49-9cdf65c33880";
  const partial = {
    id,
    version: 3,
    invoiceCosts: [],
    files: [{ pages: 1 }],
    versions: [{ version: 4, kind: "processed_json" }],
  };
  const load = vi
    .fn()
    .mockResolvedValueOnce(partial)
    .mockResolvedValueOnce({ ...partial, version: 4 })
    .mockResolvedValue(partial);
  const revision = vi.fn().mockResolvedValue({ payload: { reference: "test" } });
  const controller = new InvoiceController({
    db: { invoice: { findUnique: load }, invoiceRevision: { findUnique: revision } },
  } as unknown as InvoiceService);
  const req={restaurantAccess:{roles:["data_entry"],permissions:["invoice.workspace"]}} as Parameters<typeof controller.detail>[1];
  expect(await controller.detail(id,req)).toMatchObject({ version: 4,mayPost:false, draft: { reference: "test" } });
  expect(load).toHaveBeenCalledTimes(2);
  await expect(controller.detail(id,req)).rejects.toMatchObject({ status: 409 });
  expect(load).toHaveBeenCalledTimes(4);
  expect(revision).toHaveBeenCalledTimes(1);
});
