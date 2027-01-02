import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  rawV3,
  normalizeInvoice,
  calculate,
  draftSchema,
  checkPages,
  emptyV3,
} from "../apps/api/src/invoice-engine.js";
const sample = rawV3.parse(
  JSON.parse(readFileSync(new URL("../docs/examples/invoice-v3.json", import.meta.url), "utf8"))
);
const id = "6de24a08-e24b-4400-a932-111111111111";
function draft() {
  return draftSchema.parse({
    ...normalizeInvoice(sample),
    supplierId: id,
    reason: null,
    history: null,
    items: sample.items.map(l => ({ ...l, itemId: id, factor: "1", confirmed: true })),
  });
}
it("checks the printed totals without overwriting the source", () => {
  const d = draft(),
    result = calculate(d);
  expect(result.errors).toEqual([]);
  expect(result.totals).toMatchObject({ net: "900.00", tax: "135.00", total: "1035.00" });
  expect(result.lines[0]).toMatchObject({ price: "90", problems: [], invoiceShare: "100.00" });
  expect(sample.grandTotal).toBe("1035");
  expect(rawV3.safeParse({ ...sample, items: [{ ...sample.items[0], freeConfirmed: true }] }).success).toBe(false);
  expect(calculate({ ...d, net: "899", tax: "136", total: "999" }).errors).toEqual(["net", "tax", "total"]);
});
it("flags an impossible printed net even when VAT and discounts prevent calculating totals", () => {
  const d = draft();
  Object.assign(d.items[0], { quantity: "2", price: "20", net: "70", included: null, discount: null });
  const result = calculate(d);
  expect(result.lines[0].problems).toContain("priceQuantityMismatch");
  expect(result.lines[0]).toMatchObject({ extension: "40.00", price: null });
  expect(d.items[0].price).toBe("20");
  d.items[0].net = "40";
  expect(calculate(d).lines[0].problems).not.toContain("priceQuantityMismatch");
});
it("checks page sequence, page count, continued lines and per-page references", () => {
  const d = draft();
  d.pages = emptyV3(2).pages;
  expect(checkPages(d, 2)).toEqual(["pageUnknown"]);
  d.pagesConfirmed = true;
  expect(checkPages(d, 2)).toEqual([]);
  expect(checkPages(d, 3)).toEqual(["pageMismatch"]);
  d.items[0].continuedLine = true;
  expect(checkPages(d, 2)).toEqual(["pageMismatch"]);
  d.items[0].page = 2;
  expect(checkPages(d, 2)).toEqual([]);
  for (const v of [
    { printedPageNumber: 1 },
    { printedPageNumber: 3 },
    { printedTotalPages: 3 },
    { invoiceNumber: "OTHER" },
  ]) {
    expect(checkPages({ ...d, pages: [d.pages[0], { ...d.pages[1], ...v }] }, 2)).toEqual(["pageMismatch"]);
  }
});
it("checks both printed discount representations without subtracting twice", () => {
  const d = draft();
  Object.assign(d, { discount: "0", subtotalBeforeDiscount: "1000", lineDiscountTotal: "100" });
  Object.assign(d.items[0], {
    price: "90",
    listPrice: "100",
    priceBasis: "afterDiscount",
    discount: "100",
    discountPercent: "10",
  });
  expect(calculate(d).lines[0]).toMatchObject({ problems: [], price: "90" });
  expect(calculate(d).errors).toEqual([]);
  d.items[0].discountPercent = "20";
  expect(calculate(d).lines[0].problems).toContain("discount");
  d.items[0].priceBasis = null;
  expect(calculate(d).lines[0].problems).toContain("priceBasis");
});
it("checks pre-discount printed rows and gross header discount", () => {
  const d = draft();
  Object.assign(d, {
    discount: "115",
    discountBasis: "gross",
    invoiceDiscountPercent: "10",
    lineTotalsBasis: "beforeInvoiceDiscount",
  });
  d.items[0].total = "1150";
  expect(calculate(d).errors).toEqual([]);
  expect(calculate(d).lines[0].problems).toEqual([]);
  d.lineTotalsBasis = "afterInvoiceDiscount";
  expect(calculate(d).lines[0].problems).toContain("lineTotal");
  d.lineTotalsBasis = null;
  d.discountBasis = null;
  expect(calculate(d).errors).toEqual(expect.arrayContaining(["lineTotalsBasis", "discountBasis"]));
});
it("distributes a single cent once, including across repeated items", () => {
  const d = draft();
  d.discount = "0.01";
  d.items.push({ ...d.items[0] }, { ...d.items[0] });
  expect(calculate(d).lines.map(x => x.invoiceShare)).toEqual(["0.00", "0.01", "0.00"]);
});
it("keeps foreign amounts apart even when the printed exchange rate is known", () => {
  const d = draft();
  d.exchangeRate = "3.75";
  d.currencyTotals = [{ currency: "USD", total: "2" }];
  d.items.push({ ...d.items[0], currency: "USD" });
  const result = calculate(d);
  expect(result.errors).toContain("currency");
  expect(result.totals.total).toBeNull();
  expect(result.lines.every(x => x.price === null && x.invoiceShare === null)).toBe(true);
});
it("preserves returns but excludes the document from purchase pricing", () => {
  const d = draft();
  d.items.push({ ...d.items[0], quantity: "-1" });
  const result = calculate(d);
  expect(result.lines[1].problems).toContain("returnLine");
  expect(result.totals.total).toBeNull();
  expect(result.lines[0].price).toBeNull();
});
it("requires explicit confirmation for free items and rejects zero quantity", () => {
  const d = draft();
  d.items.push({ ...d.items[0], price: "0", freeLabel: "هدية", lineType: "free" });
  expect(calculate(d).lines[1].problems).toContain("freeReview");
  d.items[1].freeConfirmed = true;
  expect(calculate(d).lines[1].problems).toEqual([]);
  expect(calculate(d).errors).toEqual([]);
  d.items[1].quantity = "0";
  expect(calculate(d).lines[1].problems).toContain("amount");
});
it("counts bonus units exactly once, distinguishes delivered quantity and checks weights", () => {
  const d = draft();
  Object.assign(d.items[0], {
    orderedQuantity: "20",
    freeQuantity: "2",
    deliveredQuantity: "12",
    freeConfirmed: true,
  });
  expect(calculate(d).lines[0]).toMatchObject({ price: "75", quantity: "12", problems: [] });
  Object.assign(d.items[0], { deliveredQuantity: "11", netWeight: "20", grossWeight: "10" });
  expect(calculate(d).lines[0].problems).toEqual(["deliveryMismatch", "weightMismatch"]);
});
it("adds delivery, signed rounding and checks balance without mistaking it for the invoice total", () => {
  const d = draft();
  Object.assign(d, {
    deliveryNet: "10",
    deliveryTax: "1.50",
    net: "910",
    tax: "136.5",
    rounding: "-0.01",
    total: "1046.49",
    paid: "1000",
    balanceDue: "46.49",
  });
  expect(calculate(d).errors).toEqual([]);
  d.balanceDue = "0";
  expect(calculate(d).errors).toEqual(["paymentMismatch"]);
});
it("withholds invalid calculations when net values drift into the discount column", () => {
  const d = draft();
  Object.assign(d, {
    discount: "0",
    lineDiscountTotal: "0",
    subtotalBeforeDiscount: "30",
    net: "30",
    tax: "4.50",
    total: "34.50",
  });
  const line = d.items[0];
  Object.assign(line, {
    price: "46",
    quantity: "0",
    discount: "10",
    net: "10",
    tax: "1.50",
    total: "11.50",
    included: null,
    taxRate: null,
  });
  d.items.push({ ...line, price: "23", quantity: "1", discount: "20", net: "20", tax: "3", total: "23" });
  const result = calculate(d);
  expect(result.totals.total).toBeNull();
  expect(
    result.lines.every(r => r.price === null && r.net === null && r.problems.includes("discountColumn"))
  ).toBe(true);
  expect(result.lines[0].problems).toContain("quantityCheck");
  expect(result.lines[0].quantityHint).toBe("0.25");
  expect(line.quantity).toBe("0");
  expect(line.discount).toBe("10");
  for (const row of d.items) Object.assign(row, { taxRate: "15", included: true, discount: "0" });
  line.quantity = "0.25";
  const fixed = calculate(d);
  expect(fixed.totals.total).toBe("34.50");
  expect(fixed.errors).toEqual([]);
  expect(fixed.lines.every(r => !r.problems.length)).toBe(true);
});
it("keeps a real 50 percent discount when it happens to equal net", () => {
  const d = draft();
  Object.assign(d, { discount: "0", lineDiscountTotal: "500", net: "500", tax: "75", total: "575" });
  Object.assign(d.items[0], { discount: "500", priceBasis: "beforeDiscount", net: "500" });
  const r = calculate(d);
  expect(r.lines[0].problems).toEqual([]);
  expect(r.totals.total).toBe("575.00");
});
it("never suggests a paid quantity for a gift, an unverified discount or a return", () => {
  for (const patch of [
    { lineType: "free" },
    { discount: "15" },
    { lineType: "return" },
    { tax: "10" },
    { included: false },
  ]) {
    const d = draft();
    d.discount = "0";
    Object.assign(d.items[0], {
      quantity: "0",
      net: "10",
      tax: "1.50",
      total: "11.50",
      price: "46",
      included: null,
      ...patch,
    });
    expect(calculate(d).lines[0].quantityHint).toBeNull();
  }
});
it("does not show negative estimates for excessive invoice discounts or guess a missing tax basis", () => {
  const d = draft();
  d.discount = "1500";
  expect(calculate(d).totals.total).toBeNull();
  d.discount = "0";
  d.items[0].included = null;
  expect(calculate(d).totals.total).toBeNull();
});
