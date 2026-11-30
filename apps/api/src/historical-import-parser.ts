import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import ExcelJS from "exceljs";

export type HistoricalImportKind = "purchase" | "transfer";

export interface HistoricalNormalizedData {
  number: string;
  sourceUrl: string | null;
  date: string | null;
  sourceStatus: string | null;
  itemCode: string | null;
  itemName: string;
  unit: string;
  partyName: string;
  warehouseName: string | null;
  quantity: string | null;
  unitCost: string | null;
  totalCost: string | null;
  taxLabel: string | null;
  reference: string | null;
}

export interface ParsedHistoricalRow {
  sourceRow: number;
  rawData: Record<string, unknown>;
  normalizedData: HistoricalNormalizedData;
  issues: string[];
}

export interface ParsedHistoricalWorkbook {
  sheetName: string;
  rows: ParsedHistoricalRow[];
}

const MAX_ROWS = 50_000;
const MAX_BYTES = 25 * 1024 * 1024;
const SourceDecimal = Prisma.Decimal.clone({ precision: 80 });
const text = (value: unknown) => String(value ?? "").trim();
const headerText = (value: unknown) => text(value).replace(/[\u064B-\u065F\u0670\u200E\u200F]/g, "").replace(/\s+/g, " ");

function valueOf(cell: ExcelJS.Cell): unknown {
  const value = cell.value;
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  if ("formula" in value || "sharedFormula" in value) return cell.result ?? null;
  if ("richText" in value) return value.richText.map(part => part.text).join("");
  if ("hyperlink" in value) return value.text;
  return value;
}

function originalValue(value: ExcelJS.CellValue): unknown {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  if (value === undefined) return null;
  // Formula text and cached results are retained as data. They are never evaluated.
  return JSON.parse(JSON.stringify(value));
}

function sourceLink(cell: ExcelJS.Cell, kind: HistoricalImportKind, issues: string[]): string | null {
  const formula = cell.formula;
  const match = formula?.match(/^\s*HYPERLINK\(\s*"((?:[^"]|"")*)"\s*[,;]/i);
  const raw = cell.hyperlink || match?.[1]?.replace(/""/g, '"');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const expectedModel = kind === "purchase" ? "purchase.order" : "stock.picking";
    if (raw.length > 1000 || url.protocol !== "https:" || url.hostname !== "tolan.dgtera.com"
      || url.port || url.username || url.password || url.pathname !== "/web"
      || fragment.get("model") !== expectedModel || !/^\d+$/.test(fragment.get("id") ?? "")) {
      throw new Error("Unsupported source URL");
    }
    return url.href;
  } catch {
    issues.push("رابط المستند يحتاج مراجعة");
    return null;
  }
}

function dateValue(value: unknown, issues: string[]): string | null {
  let candidate: string | undefined;
  if (value instanceof Date && !Number.isNaN(value.getTime())) candidate = value.toISOString().slice(0, 10);
  if (typeof value === "string") candidate = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T].*)?$/)?.[1];
  if (candidate) {
    const date = new Date(`${candidate}T00:00:00.000Z`);
    if (!Number.isNaN(+date) && date.toISOString().slice(0, 10) === candidate && candidate >= "1000-01-01") return candidate;
  }
  issues.push("تاريخ الحركة مفقود أو غير صالح");
  return null;
}

function decimalValue(value: unknown, scale: number, integerDigits: number, label: string, issues: string[]): string | null {
  const input = typeof value === "number" ? (Number.isFinite(value) ? value.toString() : "") : text(value);
  const normalized = input.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[٬,\s]/g, "").replace("٫", ".");
  if (!/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(normalized)) {
    issues.push(`${label} مفقودة أو غير صالحة`);
    return null;
  }
  const decimal = new SourceDecimal(normalized);
  if (!decimal.isFinite() || decimal.abs().gte(new SourceDecimal(10).pow(integerDigits))) {
    issues.push(`${label} تتجاوز سعة الحقل`);
    return null;
  }
  if (decimal.isNegative()) issues.push(`${label} سالبة وتحتاج مراجعة`);
  if (decimal.isZero()) issues.push(`${label} صفرية وتحتاج مراجعة`);
  const rounded = decimal.toDecimalPlaces(scale);
  if (rounded.abs().gte(new SourceDecimal(10).pow(integerDigits))) {
    issues.push(`${label} تتجاوز سعة الحقل بعد التقريب`);
    return null;
  }
  if (!rounded.eq(decimal)) issues.push(`${label} مقربة إلى ${scale} منازل مع حفظ القيمة الأصلية`);
  return rounded.toFixed();
}

function boundedText(value: unknown, maximum: number, label: string, issues: string[]): string {
  if (value && typeof value === "object" && !(value instanceof Date)) {
    issues.push(`${label} تحتوي قيمة Excel غير صالحة`);
    return "";
  }
  const result = text(value);
  if (result.length > maximum) {
    issues.push(`${label} تتجاوز سعة الحقل مع حفظ القيمة الأصلية`);
    return "";
  }
  return result;
}

function columnMapping(sheet: ExcelJS.Worksheet, kind: HistoricalImportKind): { header: number; columns: Record<string, number> } | null {
  const names: Record<string, string> = {
    code: "باركود / رمز الصنف", name: "اسم الصنف", unit: "وحدة الصنف",
    party: kind === "purchase" ? "اسم المورد" : "الفرع المستلم",
    date: kind === "purchase" ? "تاريخ الشراء" : "تاريخ التحويل",
    quantity: kind === "purchase" ? "الكمية" : "الكمية المحولة",
    cost: kind === "purchase" ? "سعر شراء الوحدة" : "تكلفة الوحدة (محسوبة)",
    number: kind === "purchase" ? "رقم أمر الشراء" : "رقم إذن التحويل",
    status: kind === "purchase" ? "حالة المستند" : "حالة التحويل",
    ...(kind === "purchase" ? { tax: "ضريبة البند" } : { total: "تكلفة الكمية المحولة", reference: "المستند المرجعي" }),
  };
  for (let index = 1; index <= Math.min(sheet.rowCount, 30); index++) {
    const headers = new Map<string, number>();
    sheet.getRow(index).eachCell((cell, column) => headers.set(headerText(valueOf(cell)), column));
    const columns: Record<string, number> = {};
    for (const [field, label] of Object.entries(names)) {
      const column = headers.get(headerText(label));
      if (column) columns[field] = column;
    }
    if (Object.keys(columns).length === Object.keys(names).length) return { header: index, columns };
  }
  return null;
}

export async function parseHistoricalWorkbook(bytes: Buffer, kind: HistoricalImportKind): Promise<ParsedHistoricalWorkbook> {
  if (bytes.length > MAX_BYTES) throw new BadRequestException("حجم ملف السجل يتجاوز 25 ميجابايت.");
  if (kind !== "purchase" && kind !== "transfer") throw new BadRequestException("نوع السجل غير صالح.");
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new BadRequestException("تعذر قراءة الملف. اختر مصنف Excel بصيغة XLSX صالحًا.");
  }
  const candidates = workbook.worksheets.map(sheet => ({ sheet, mapping: columnMapping(sheet, kind) })).filter(entry => entry.mapping);
  if (candidates.length !== 1) throw new BadRequestException("يجب أن يحتوي الملف ورقة سجل واحدة بعناوين أعمدة الملف المعتمد.");
  const { sheet, mapping } = candidates[0];
  const { header, columns } = mapping!;
  const rows: ParsedHistoricalRow[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= header || !row.hasValues) return;
    if (rows.length >= MAX_ROWS) throw new BadRequestException("عدد بنود الملف يتجاوز 50000 بند.");
    const issues: string[] = [];
    const rawData: Record<string, unknown> = {};
    row.eachCell({ includeEmpty: true }, (cell, index) => {
      const label = headerText(valueOf(sheet.getRow(header).getCell(index))) || `column_${index}`;
      rawData[`${index}:${label}`] = { address: cell.address, value: originalValue(cell.value) };
      if (cell.type === ExcelJS.ValueType.Error || (valueOf(cell) && typeof valueOf(cell) === "object" && "error" in (valueOf(cell) as object))) {
        issues.push(`خطأ Excel في الخلية ${cell.address}`);
      }
    });
    const get = (key: string) => columns[key] ? valueOf(row.getCell(columns[key])) : null;
    const number = boundedText(get("number"), 200, "رقم المستند", issues);
    if (!number) issues.push("رقم المستند مفقود أو غير صالح");
    const itemName = boundedText(get("name"), 500, "اسم الصنف", issues);
    const unit = boundedText(get("unit"), 250, "وحدة الصنف", issues);
    const partyName = boundedText(get("party"), 500, kind === "purchase" ? "اسم المورد" : "الفرع المستلم", issues);
    if (!itemName) issues.push("اسم الصنف مفقود");
    if (!unit) issues.push("وحدة الصنف مفقودة");
    if (!partyName) issues.push("طرف الحركة مفقود");
    const itemCode = boundedText(get("code"), 250, "كود الصنف", issues) || null;
    if (!itemCode) issues.push("كود الصنف مفقود ويحتاج مطابقة");
    if (typeof get("code") === "number" && (!Number.isSafeInteger(get("code")) || Number(get("code")) >= 1e15)) issues.push("دقة كود الصنف الرقمي تحتاج مراجعة");
    const quantity = decimalValue(get("quantity"), 6, 18, "الكمية", issues);
    const unitCost = decimalValue(get("cost"), 12, 12, "تكلفة الوحدة", issues);
    let totalCost: string | null = null;
    if (kind === "transfer") {
      totalCost = decimalValue(get("total"), 12, 24, "إجمالي التكلفة", issues);
      rawData.totalCostBasis = "source";
      if (quantity !== null && unitCost !== null && totalCost !== null && new SourceDecimal(quantity).mul(unitCost).sub(totalCost).abs().gt("0.02")) {
        issues.push("تكلفة الكمية تختلف عن حاصل الكمية وتكلفة الوحدة");
      }
    } else if (quantity !== null && unitCost !== null) {
      totalCost = new SourceDecimal(quantity).mul(unitCost).toDecimalPlaces(12).toFixed();
      if (new SourceDecimal(totalCost).abs().gte(new SourceDecimal(10).pow(24))) {
        totalCost = null;
        issues.push("إجمالي التكلفة يتجاوز سعة الحقل");
      }
      rawData.totalCostBasis = "quantity_times_source_unit_price";
    }
    const taxLabel = boundedText(get("tax"), 250, "وصف الضريبة", issues) || null;
    if (kind === "purchase" && (!taxLabel || taxLabel === "null" || !taxLabel.includes("غير شاملة"))) issues.push("أساس الضريبة يحتاج مراجعة قبل مقارنة التكاليف");
    const sourceStatus = boundedText(get("status"), 100, "حالة المستند", issues) || null;
    if (!sourceStatus) issues.push("حالة المستند مفقودة");
    if (sourceStatus && /عرض.*سعر|ملغ/.test(sourceStatus)) issues.push("حالة المستند تحتاج تصنيفًا في مراجعة البيانات");
    const warehouseName = kind === "transfer" ? number.match(/^(.+?)\/(?:INT|OUT)\//i)?.[1]?.trim() || null : null;
    if (kind === "transfer" && !warehouseName) issues.push("اسم المستودع المصدر يحتاج تحققًا");
    if (warehouseName) rawData.warehouseNameBasis = "document_number_prefix";
    rows.push({ sourceRow: rowNumber, rawData, normalizedData: {
      number, sourceUrl: sourceLink(row.getCell(columns.number), kind, issues), date: dateValue(get("date"), issues),
      sourceStatus, itemCode, itemName, unit, partyName, warehouseName, quantity, unitCost, totalCost, taxLabel,
      reference: boundedText(get("reference"), 1000, "المستند المرجعي", issues) || null,
    }, issues: [...new Set(issues)] });
  });
  if (!rows.length) throw new BadRequestException("لا توجد بنود في ورقة السجل.");
  return { sheetName: sheet.name, rows };
}
