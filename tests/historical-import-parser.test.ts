import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";
import { parseHistoricalWorkbook } from "../apps/api/src/historical-import-parser.js";

const requireApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
const ExcelJS = requireApi("exceljs");
const purchaseHeaders = ["رقم الصف", "باركود / رمز الصنف", "اسم الصنف", "وحدة الصنف", "اسم المورد", "تاريخ الشراء", "سعر شراء الوحدة", "الكمية", "رقم أمر الشراء", "حالة المستند", "ضريبة البند"];
const transferHeaders = ["رقم الصف", "باركود / رمز الصنف", "اسم الصنف", "وحدة الصنف", "الفرع المستلم", "تاريخ التحويل", "الكمية المحوّلة", "تكلفة الوحدة (محسوبة)", "تكلفة الكمية المحوّلة", "رقم إذن التحويل", "حالة التحويل", "المستند المرجعي"];
const purchaseRow = () => [1, "000007", "حليب", "PC", "مورد", new Date("2026-11-01T00:00:00Z"), 10, 2, {
  formula: 'HYPERLINK("https://tolan.dgtera.com/web#id=7&model=purchase.order&view_type=form","P00007")', result: "P00007",
}, "أمر شراء", "ضريبة مشتريات غير شاملة"];

async function bytes(headers: string[], rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("سجل الأصناف");
  sheet.addRow(["عنوان التقرير"]);
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("historical source workbook parser", () => {
  test("preserves cached document references, links, leading zero codes and repeated source lines", async () => {
    const row = purchaseRow();
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [row, row]), "purchase");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows.map(r => r.sourceRow)).toEqual([3, 4]);
    expect(parsed.rows[0].normalizedData).toMatchObject({ number: "P00007", itemCode: "000007", date: "2026-11-01", unitCost: "10", quantity: "2", totalCost: "20" });
    expect(parsed.rows[0].normalizedData.sourceUrl).toContain("model=purchase.order");
    expect(parsed.rows[0].rawData["9:رقم أمر الشراء"]).toMatchObject({ value: { formula: expect.stringContaining("HYPERLINK"), result: "P00007" } });
    expect(parsed.rows[0].rawData.totalCostBasis).toBe("quantity_times_source_unit_price");
  });

  test("retains source inclusive prices with an explicit review issue", async () => {
    const row = purchaseRow();
    row[6] = 11.5;
    row[10] = "ضريبة مشتريات شاملة";
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [row]), "purchase");
    expect(parsed.rows[0].normalizedData.unitCost).toBe("11.5");
    expect(parsed.rows[0].normalizedData.totalCost).toBe("23");
    expect(parsed.rows[0].issues).toContain("أساس الضريبة يحتاج مراجعة قبل مقارنة التكاليف");
  });

  test("uses cached transfer formulas and retains provenance of the warehouse prefix", async () => {
    const row = [1, "110001", "صنف", "PC", "فرع", new Date("2026-11-01T00:00:00Z"), 3,
      { formula: 'IF(G3=0,"",I3/G3)', result: 1 / 3 }, 1,
      { formula: 'HYPERLINK("https://tolan.dgtera.com/web#id=11&model=stock.picking","المستودع/INT/11")', result: "المستودع/INT/11" }, "المنتهية", null];
    const parsed = await parseHistoricalWorkbook(await bytes(transferHeaders, [row]), "transfer");
    expect(parsed.rows[0].normalizedData).toMatchObject({ number: "المستودع/INT/11", warehouseName: "المستودع", quantity: "3", unitCost: "0.333333333333", totalCost: "1" });
    expect(parsed.rows[0].rawData.warehouseNameBasis).toBe("document_number_prefix");
    expect(parsed.rows[0].rawData["8:تكلفة الوحدة (محسوبة)"]).toMatchObject({ value: { result: 1 / 3 } });
  });

  test("flags zero and malformed rows without dropping them", async () => {
    const zero = purchaseRow();
    zero[6] = 0;
    zero[7] = 0;
    const malformed = purchaseRow();
    malformed[5] = "2026-02-30";
    malformed[6] = { error: "#DIV/0!" };
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [zero, malformed]), "purchase");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].normalizedData).toMatchObject({ quantity: "0", unitCost: "0", totalCost: "0" });
    expect(parsed.rows[0].issues).toContain("الكمية صفرية وتحتاج مراجعة");
    expect(parsed.rows[1].normalizedData).toMatchObject({ date: null, unitCost: null, totalCost: null });
    expect(parsed.rows[1].issues).toContain("خطأ Excel في الخلية G4");
  });

  test("handles shared formulas using their cached document result", async () => {
    const first = purchaseRow();
    const second = purchaseRow();
    second[8] = { sharedFormula: "I3", result: "P00008" } as never;
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [first, second]), "purchase");
    expect(parsed.rows[1].normalizedData.number).toBe("P00008");
    expect(parsed.rows[1].rawData["9:رقم أمر الشراء"]).toMatchObject({ value: { sharedFormula: "I3", result: "P00008" } });
  });

  test("rejects untrusted links while retaining document identity and original formula", async () => {
    const row = purchaseRow();
    row[8] = { formula: 'HYPERLINK("https://tolan.dgtera.com.evil.example/web#id=7&model=purchase.order","P00007")', result: "P00007" };
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [row]), "purchase");
    expect(parsed.rows[0].normalizedData.number).toBe("P00007");
    expect(parsed.rows[0].normalizedData.sourceUrl).toBeNull();
    expect(parsed.rows[0].issues).toContain("رابط المستند يحتاج مراجعة");
  });

  test("detects decimal overflow caused by rounding before storing a line", async () => {
    const row = purchaseRow();
    row[6] = "999999999999.9999999999999" as never;
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [row]), "purchase");
    expect(parsed.rows[0].normalizedData.unitCost).toBeNull();
    expect(parsed.rows[0].issues).toContain("تكلفة الوحدة تتجاوز سعة الحقل بعد التقريب");
  });

  test("multiplies supported quantities and costs without losing their fractional precision", async () => {
    const row = purchaseRow();
    row[7] = "123456789.123456" as never;
    row[6] = "123456.123456" as never;
    const parsed = await parseHistoricalWorkbook(await bytes(purchaseHeaders, [row]), "purchase");
    expect(parsed.rows[0].normalizedData.totalCost).toBe("15241496599506.741961383936");
  });

  test("rejects a different report layout instead of importing guessed columns", async () => {
    await expect(parseHistoricalWorkbook(await bytes(["الصنف", "السعر"], [["حليب", 10]]), "purchase")).rejects.toThrow("بعناوين أعمدة الملف المعتمد");
  });
});
