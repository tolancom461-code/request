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
