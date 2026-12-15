import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { comparisonPrices, comparisonTotals, unitResolver, referencePrice, useReference } from "../apps/api/src/warehouse-prices.js";
import type { HistoricalCardPurchase } from "../apps/api/src/historical-item-purchases.js";

const d = (n: number) => new Prisma.Decimal(n);
it("uses a matching reference only for estimates, without generating purchase history", () => {
  const link = { referenceUnitId: "piece", referenceCost: d(0.325), referenceSource: "Water" };
  expect(referencePrice(link, "carton")).toBeUndefined();
  expect(referencePrice({ ...link, referenceCost: d(0) }, "piece")).toBeUndefined();
  const totals = comparisonTotals([], [], [], []);
  useReference(totals, "a", referencePrice(link, "piece"));
  expect(comparisonPrices(totals.get("a"), d(12))).toMatchObject({
    reference: { cost: "3.9", source: "Water" }, lastCost: null, averageCost: null, lastPurchasedAt: null, historicalCount: 0,
  });
  expect(totals.has("b")).toBe(false);
  const purchased = comparisonTotals([], [], [native("receipt", 1)], []);
  useReference(purchased, "a", referencePrice(link, "piece"));
  const prices = comparisonPrices(purchased.get("a"), d(1));
  expect(prices.reference).toBeUndefined();
  expect(prices).toMatchObject({ lastCost: "0.5", averageCost: "0.5" });
});
const unit = (code: string, factor = 1) => ({ conversionFactorToBase: d(factor), unit: { code, nameAr: code, nameEn: null } });
const row = (id: string, cost: number, overrides: Partial<HistoricalCardPurchase> = {}): HistoricalCardPurchase => ({
  id, supplierId: "a", supplierName: "A", supplierCode: "A", source: "historical", purchasedOn: "2026-10-01",
  sourceRow: 1, documentNumber: id, documentId: id, sourceUrl: null, invoiceReference: null,
  quantity: "100", unitCost: String(cost), unitCode: "PC", taxLabel: "ضريبة مشتريات غير شاملة", ...overrides,
});
const native = (id: string, amount: number, invoiceReference: string | null = null) => ({
  id, supplierId: "a", invoiceReference, purchasedOn: new Date("2026-10-01"), createdAt: new Date("2026-10-01"),
  netAmount: d(amount), baseQuantity: d(2),
});

describe("warehouse price comparison", () => {
  it("reproduces both supplier prices independently in chronological order", () => {
    const rows = ["a","b"].flatMap((supplierId,i) => ["2026-11-20","2026-10-01","2026-10-15"]
      .map((purchasedOn,j) => row("P"+j, [12,10,11][j]! - i, { supplierId, purchasedOn })));
    const totals = comparisonTotals([unit("PC")], rows, [], []);
    expect(comparisonPrices(totals.get("a"), d(1))).toMatchObject({ lastCost: "12", averageCost: "11", lastPurchasedAt: "2026-11-20" });
    expect(comparisonPrices(totals.get("b"), d(1))).toMatchObject({ lastCost: "11", averageCost: "10" });
  });

  it("converts source quantities once, then applies the requested unit snapshot", () => {
    const history = [row("P1", 24, { unitCode: "CTN", quantity: "2" }), row("P2", 3, { quantity: "4" })];
    const result = comparisonTotals([unit("PC"), unit("CTN",12)], history, [], []);
    expect(comparisonPrices(result.get("a"), d(6))).toMatchObject({ lastCost: "18", averageCost: "12.857143", historicalCount: 2 });
  });

  it("uses metric identities or explicit packs and rejects contradictory dimensions and missing mappings", () => {
    const kg = unitResolver([unit("KILO")]);
    expect(kg("** kilo (1000.0 gm)**")?.toFixed()).toBe("1");
    expect(kg("GRAM")?.toFixed()).toBe("0.001");
    expect(kg("** CTN (12500.0 GRAM)**")?.toFixed()).toBe("12.5");
    expect(kg("** kilo (2500.0 GRAM)**")).toBeNull();
    expect(kg("** LTR (1000.0 GRAM)**")).toBeNull();
    expect(kg("PC")).toBeNull();
    expect(unitResolver([unit("LTR")])("ML")?.toFixed()).toBe("0.001");
    expect(unitResolver([unit("ML")])("** LTR (1000.0 ML)**")?.toFixed()).toBe("1000");
    expect(unitResolver([unit("PC"), unit("CTN",12)])("** CTN (24 PC)**")).toBeNull();
    expect(unitResolver([unit("PC")])("** PC (80.0 PC)**")).toBeNull();
  });

  it("keeps different lines, but never counts the same invoice across all three sources", () => {
    const history = [row("P10", 88), row("other", 33, { invoiceReference: "P10" }), row("P2", 2, { quantity: "2" })];
    const totals = comparisonTotals([unit("PC")],history,[native("a1",10," p١٠ "),native("a2",12,"P10")],[native("o",23,"P10")]);
    expect(comparisonPrices(totals.get("a"), d(1))).toMatchObject({ lastCost: "6", averageCost: "4.333333", historicalCount: 1 });
    const duplicate = row("P1", 1, { quantity: "1" });
    const sameOrder = comparisonTotals([unit("PC")],[duplicate, duplicate, row("line2", 3, { sourceRow: 2, quantity:"1", documentNumber:"P1" })],[],[]);
    expect(comparisonPrices(sameOrder.get("a"),d(1))).toMatchObject({ lastCost:"3", averageCost:"2",historicalCount:2 });
  });

  it("compares dates before source priority and weights opening and operational quantities", () => {
    const history = [row("P9",4,{ quantity:"6",purchasedOn:"2026-10-02" })];
    const result = comparisonTotals([unit("PC")],history,[native("w",18)],[native("o",8)]);
    expect(comparisonPrices(result.get("a"), d(1))).toMatchObject({ averageCost:"5",lastCost:"4",lastDocument:"P9" });
  });

  it("does not turn unverified unit, tax, free or incomplete history into a quote", () => {
    const result = comparisonTotals([unit("PC")],[
      row("A",1,{unitCode:"BOX"}),row("B",1,{taxLabel:"ضريبة مشتريات شاملة"}),row("C",1,{taxLabel:null}),
      row("D",0),row("E",1,{purchasedOn:null}),row("F",1,{unitCost:null}),
    ],[],[]);
    expect(comparisonPrices(result.get("a"),d(1))).toMatchObject({lastCost:null,averageCost:null,lastPurchasedAt:null,excluded:{unit:1,tax:2,invalid:3}});
  });
});
