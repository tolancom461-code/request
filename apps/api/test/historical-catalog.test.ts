import "reflect-metadata";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { NotFoundException } from "@nestjs/common";
import { buildHistoricalCatalog, type HistoricalCatalogSourceLine } from "../src/historical-catalog.js";
import { HistoricalService } from "../src/historical.service.js";
import type { PrismaService } from "../src/prisma.service.js";

const line = (id: string, overrides: Partial<HistoricalCatalogSourceLine> = {}): HistoricalCatalogSourceLine => ({
  id, sourceCode: "000003", sourceName: "حليب", sourceUnit: "LTR", quantity: "2",
  document: { id: `doc-${id}`, kind: "purchase", number: `P-${id}`, documentDate: "2026-11-01", sourceStatus: "أمر شراء",
    supplier: { name: "شركة اسواق ع .العثيم", sourceCode: "S001" }, branch: null, warehouse: null },
  ...overrides,
});
const withDocument = (id: string, document: Partial<HistoricalCatalogSourceLine["document"]>, overrides: Partial<HistoricalCatalogSourceLine> = {}) => {
  const entry = line(id, overrides); return { ...entry, document: { ...entry.document, ...document } };
};

describe("historical browsing catalog", () => {
  test("separates products sharing a code, preserves zero prefixes and normalizes only cosmetic item names", () => {
    const data = buildHistoricalCatalog([
      line("a"), line("b", { sourceName: " .حليب. " }), line("c", { sourceName: "شوكولاتة" }),
      line("d", { sourceCode: "3" }), line("e", { sourceCode: null, sourceName: "فراولة" }),
    ], "item").data;
    expect(data).toHaveLength(4);
    const milk = data.find(record => record.sourceCode === "000003" && record.name === "حليب")!;
    expect(milk.lineCount).toBe(2);
    expect(milk.documentCount).toBe(2);
    expect(milk.id).toMatch(/^[a-f0-9]{64}$/);
    expect(data.find(record => record.sourceCode === "3")?.id).not.toBe(milk.id);
  });

  test("combines supplier VAT/copy variants without merging reordered people names", () => {
    const source = [line("a"), withDocument("b", { supplier: { name: "شركة اسواق ع .العثيم ‒ 300057178310003 (نسخة)", sourceCode: "S001" } }),
      withDocument("c", { supplier: { name: "شريف عبدالله باكرمان" } }),
      withDocument("d", { supplier: { name: "عبدالله شريف باكرمان" } }),
    ];
    const result = buildHistoricalCatalog(source, "supplier");
    expect(result.data).toHaveLength(3);
    expect(result.data.find(record => record.name === "شركة اسواق ع العثيم")).toMatchObject({ sourceCode: "S001", lineCount: 2 });
    expect(buildHistoricalCatalog(source, "supplier", { search: "300057178310003" }).data).toHaveLength(1);
  });

  test("retains all source states, zero/null/negative quantities and identical source rows", () => {
    const source = [line("a", { quantity: "0" }), line("b", { quantity: null }), line("c", { quantity: "-3" }),
      withDocument("d", { sourceStatus: "عرض سعر" }), withDocument("e", { sourceStatus: "ملغي" }), line("f"), line("g")];
    const result = buildHistoricalCatalog(source, "item");
    expect(result.data[0].lineCount).toBe(7);
    expect(result.linesByRecord.get(result.data[0].id)?.map(row => row.id)).toEqual(source.map(row => row.id));
  });

  test("keeps IDs stable across period filters, excludes undated rows only with dates, and counts unique documents", () => {
    const source = [line("a"), withDocument("b", { id: "doc-a" }),
      withDocument("c", { documentDate: "2026-10-31" }), withDocument("d", { documentDate: null })];
    const all = buildHistoricalCatalog(source, "item").data[0];
    const nov = buildHistoricalCatalog(source, "item", { from: "2026-11-01", to: "2026-11-01" }).data[0];
    expect(all.documentCount).toBe(3); expect(all.lineCount).toBe(4);
    expect(nov.id).toBe(all.id); expect(nov.lineCount).toBe(2); expect(nov.documentCount).toBe(1);
    expect(nov.firstDate).toBe("2026-11-01"); expect(nov.lastDate).toBe("2026-11-01");
  });

  test("branch directory excludes the main warehouse without removing its movements from the item archive", () => {
    const source = [line("purchase"), withDocument("transfer", { kind: "transfer", supplier: null, branch: { name: "المخزن الرئيسي" } }),
      withDocument("branch", { kind: "transfer", supplier: null, branch: { name: "فرع .الملقا" } })];
    const result = buildHistoricalCatalog(source, "branch");
    expect(result.data.map(row => row.name)).toEqual(["فرع الملقا"]);
    expect(result.data).toHaveLength(1);
    const itemArchive = buildHistoricalCatalog(source, "item");
    expect(itemArchive.data[0].lineCount).toBe(3);
    expect(itemArchive.linesByRecord.get(itemArchive.data[0].id)?.map(row => row.id)).toContain("transfer");
    expect(source[1].document.branch?.name).toBe("المخزن الرئيسي");
  });
});

function fixture(source: HistoricalCatalogSourceLine[]) {
  const findMany = vi.fn(async (args: any) => {
    if (args.select) return source;
    const ids: string[] = args.where.id.in;
    const selected = source.filter(entry => ids.includes(entry.id));
    return selected.slice(args.skip, args.skip + args.take).map(entry => ({ ...entry,
      position: 1, sourceRow: 5, issues: [], taxLabel: "غير شاملة", reference: null, sourceData: {},
      quantity: entry.quantity === null ? null : new Prisma.Decimal(entry.quantity),
      unitCost: new Prisma.Decimal("0"), totalCost: new Prisma.Decimal("0"),
      document: { ...entry.document, documentDate: entry.document.documentDate ? new Date(entry.document.documentDate) : null },
    }));
  });
  const write = vi.fn(() => { throw new Error("Browsing must never write"); });
  const prisma = { historicalDocumentLine: { findMany, create: write, update: write, delete: write },
    historicalEntity: { create: write, update: write, delete: write }, $executeRaw: write, $transaction: write };
  return { service: new HistoricalService(prisma as unknown as PrismaService), findMany, write };
}

describe("read-only historical catalog service", () => {
  test("pages exact-identity lines, applies search/date/kind, and preserves zero costs", async () => {
    const source = [line("a"), line("b", { sourceName: "شوكولاتة" }),
      withDocument("c", { documentDate: "2026-10-01" }),
      withDocument("d", { kind: "transfer", number: "T-4", supplier: null, branch: { name: "الملقا" } }),
      line("e")];
    const { service, findMany, write } = fixture(source);
    const catalog = await service.catalog({ kind: "item", page: 1, pageSize: 20 });
    const record = catalog.data.find(row => row.name === "حليب")!;
    const query = { recordKind: "item" as const, recordId: record.id, page: 2, pageSize: 1, kind: "purchase" as const, from: "2026-11-01", to: "2026-11-01", search: "العثيم" };
    const result = await service.catalogLines(query);
    expect(result.total).toBe(2); expect(result.data).toHaveLength(1); expect(result.data[0].id).toBe("e");
    expect(result.data[0].unitCost).toBe("0"); expect(result.record.id).toBe(record.id);
    expect(findMany.mock.calls[1][0].where.id.in).toEqual(["a", "e"]);
    expect(findMany.mock.calls.filter(call => call[0].select)).toHaveLength(1);
    expect(write).not.toHaveBeenCalled();
  });

  test("merges supplier aliases but not unrelated suppliers, returns empty periods and rejects unknown records", async () => {
    const { service, write } = fixture([line("a"), withDocument("b", { supplier: { name: "شركة اسواق ع .العثيم 300057178310003" } }),
      withDocument("c", { supplier: { name: "مورد آخر" } })]);
    const result = await service.catalog({ kind: "supplier", page: 1, pageSize: 1, search: "العثيم" });
    expect(result.total).toBe(1); expect(result.data[0].lineCount).toBe(2);
    const lines = await service.catalogLines({ recordKind: "supplier", recordId: result.data[0].id, page: 1, pageSize: 20 });
    expect(lines.data.map(entry => entry.id)).toEqual(["a", "b"]);
    const empty = await service.catalogLines({ recordKind: "supplier", recordId: result.data[0].id, from: "2027-01-01", page: 1, pageSize: 20 });
    expect(empty.data).toEqual([]); expect(empty.total).toBe(0); expect(empty.record.id).toBe(result.data[0].id);
    await expect(service.catalogLines({ recordKind: "item", recordId: result.data[0].id, page: 1, pageSize: 20 })).rejects.toBeInstanceOf(NotFoundException);
    expect(write).not.toHaveBeenCalled();
  });

  test("scopes relationship evidence by exact record and keeps existing purchase eligibility", async () => {
    const { service, write } = fixture([line("a"), line("b", { sourceName: "شوكولاتة" }),
      withDocument("c", { sourceStatus: "عرض سعر" }), withDocument("d", { sourceStatus: "ملغي" }), line("zero", { quantity: "0" }),
      withDocument("e", { kind: "transfer", number: "T-4", supplier: null, branch: { name: "الملقا" } })]);
    const catalog = await service.catalog({ kind: "item", page: 1, pageSize: 20 });
    const milk = catalog.data.find(record => record.name === "حليب")!;
    expect(milk.lineCount).toBe(5);
    const query = { recordKind: "item" as const, recordId: milk.id, kind: "supplier" as const, page: 1, pageSize: 20 };
    const result = await service.catalogRelationships(query);
    expect(result.total).toBe(1); expect(result.data[0].itemName).toBe("حليب"); expect(result.data[0].lineCount).toBe(1);
    expect((await service.catalogRelationships({ ...query, search: "غير موجود" })).total).toBe(0);
    const branches = await service.catalogRelationships({ ...query, kind: "branch" });
    expect(branches.total).toBe(1); expect(branches.data[0].partyName).toBe("الملقا");
    expect(write).not.toHaveBeenCalled();
  });

  test("shares an in-flight source snapshot across simultaneous directory requests", async () => {
    const { service, findMany } = fixture([line("a")]);
    await Promise.all([service.catalog({ kind: "item", page: 1, pageSize: 20 }), service.catalog({ kind: "supplier", page: 1, pageSize: 20 })]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
