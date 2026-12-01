import "reflect-metadata";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { HistoricalController } from "../src/historical.controller.js";
import { HistoricalService } from "../src/historical.service.js";
import { buildHistoricalRelationships, historicalRelationshipIdentity, type HistoricalRelationshipSourceLine } from "../src/historical-relationships.js";
import type { PrismaService } from "../src/prisma.service.js";

const source = (
  values: Partial<HistoricalRelationshipSourceLine> = {},
  document: Partial<HistoricalRelationshipSourceLine["document"]> = {},
): HistoricalRelationshipSourceLine => ({
  id: "line1", sourceCode: "000123", sourceName: "حليب", sourceUnit: "علبة", quantity: "1",
  ...values,
  document: { id: "doc1", number: "P001", kind: "purchase", documentDate: "2026-01-01", sourceStatus: "أمر شراء",
    supplier: { name: "شركة اسواق ع .العثيم" }, branch: null, warehouse: null, ...document },
});

describe("historical relationship evidence", () => {
  test("merges supplier VAT annotations, punctuation, spacing and copied cards while preserving raw aliases", () => {
    const lines = [
      source(),
      source({ id: "line2", sourceName: "** حليب **" }, { id: "doc2", supplier: { name: "** شركة اسواق ع .العثيم ‒ 300057178310003 **" } }),
      source({ id: "line3", sourceName: "\u200fحليب  " }, { id: "doc3", supplier: { name: "شركة اسواق ع .العثيم (نسخة)" } }),
    ];
    const result = buildHistoricalRelationships(lines, "supplier");
    expect(result.summary).toEqual({ links: 1, items: 1, parties: 1, lines: 3, documents: 3 });
    expect(result.data[0]).toMatchObject({ itemCode: "000123", itemName: "حليب", partyName: "شركة اسواق ع العثيم", lineCount: 3,
      units: [{ name: "علبة", quantity: "3", lineCount: 3 }] });
    expect(result.data[0].partyNames).toHaveLength(3);
    expect(result.lineIdsByRelationship.get(result.data[0].id)).toEqual(["line1", "line2", "line3"]);
  });

  test("preserves name order and never merges different products just because their source code matches", () => {
    const lines = [
      source({ sourceCode: "000003", sourceName: "موناليزا شوكولاتة" }, { supplier: { name: "شركة شريف عبدالله باكرمان" } }),
      source({ id: "line2", sourceCode: "000003", sourceName: "لحم تندرليون" }, { supplier: { name: "شركة شريف عبدالله باكرمان" } }),
      source({ id: "line3", sourceCode: "000003", sourceName: "موناليزا شوكولاتة" }, { supplier: { name: "شركة عبدالله شريف باكرمان" } }),
      source({ id: "line4", sourceCode: "3", sourceName: "موناليزا شوكولاتة" }, { supplier: { name: "شركة شريف عبدالله باكرمان" } }),
    ];
    const result = buildHistoricalRelationships(lines, "supplier");
    expect(result.summary).toMatchObject({ links: 4, items: 3, parties: 2 });
    expect(result.data.filter(link => link.itemCode === "000003")).toHaveLength(3);
    expect(buildHistoricalRelationships(lines, "supplier", { search: "000003" }).data).toHaveLength(3);
  });

  test("does not erase a fifteen digit barcode while searching or reorder a supplier name", () => {
    const lines = [source({ sourceCode: "000012345678901" })];
    expect(buildHistoricalRelationships(lines, "supplier", { search: "000012345678901" }).summary.links).toBe(1);
    expect(buildHistoricalRelationships(lines, "supplier", { search: "000012345678902" }).summary.links).toBe(0);
  });

  test("accepts only actual positive purchases; a zero price does not prevent a supplier relationship", () => {
    const lines = [
      source(), source({ id: "closed" }, { id: "doc2", sourceStatus: "مقفل" }),
      source({ id: "quotation" }, { sourceStatus: "طلب عرض سعر" }),
      source({ id: "cancelled" }, { sourceStatus: "ملغي" }),
      source({ id: "unknown" }, { sourceStatus: null }),
      source({ id: "zero", quantity: "0" }), source({ id: "negative", quantity: "-1" }),
    ];
    const result = buildHistoricalRelationships(lines, "supplier");
    expect(result.summary).toEqual({ links: 1, items: 1, parties: 1, lines: 2, documents: 2 });
    expect(result.lineIdsByRelationship.get(result.data[0].id)).toEqual(["line1", "closed"]);
  });

  test("excludes main-warehouse destinations and zero transfers but retains a real branch sharing a document prefix", () => {
    const document = { kind: "transfer", supplier: null, sourceStatus: "المنتهية", branch: { name: "COOL BAR" }, warehouse: { name: "COOL BAR" } };
    const lines = [source({}, document), source({ id: "zero", quantity: "0" }, document),
      source({ id: "negative", quantity: "-1" }, document),
      source({ id: "main1" }, { ...document, branch: { name: "المخزن الرئيسى" } }),
      source({ id: "main2" }, { ...document, branch: { name: "المخزن الرئيسي" } }),
      source({ id: "branch2" }, { ...document, id: "doc2", branch: { name: "BUNSHUB" }, warehouse: { name: "المخزن الرئيسى" } }),
      source({ id: "missing" }, { ...document, branch: null })];
    const result = buildHistoricalRelationships(lines, "branch");
    expect(result.summary).toEqual({ links: 2, items: 1, parties: 2, lines: 2, documents: 2 });
    expect(result.data.some(link => link.partyName === "COOL BAR")).toBe(true);
  });

  test("sums fractional and large quantities exactly, without combining distinct units or changing global Decimal precision", () => {
    const precision = Prisma.Decimal.precision;
    const result = buildHistoricalRelationships([
      source({ id: "a", quantity: "0.1" }), source({ id: "b", quantity: "0.2" }),
      source({ id: "c", quantity: "999999999999999999.999999", sourceUnit: "كيلو" }),
      source({ id: "d", quantity: "999999999999999999.999999", sourceUnit: "كيلو" }),
    ], "supplier");
    expect(result.data[0].units).toEqual(expect.arrayContaining([
      { name: "علبة", quantity: "0.3", lineCount: 2 },
      { name: "كيلو", quantity: "1999999999999999999.999998", lineCount: 2 },
    ]));
    expect(Prisma.Decimal.precision).toBe(precision);
  });

  test("keeps keys stable across date filters, preserves null dates and counts distinct documents", () => {
    const lines = [source(), source({ id: "line2" }, { id: "doc2", documentDate: "2026-01-02" }),
      source({ id: "line3" }, { id: "doc2", documentDate: "2026-01-02" }),
      source({ id: "undated" }, { id: "doc3", documentDate: null })];
    const all = buildHistoricalRelationships(lines, "supplier");
    const filtered = buildHistoricalRelationships(lines, "supplier", { from: "2026-01-02", to: "2026-01-02" });
    expect(all.data[0].id).toBe(filtered.data[0].id);
    expect(filtered.summary).toEqual({ links: 1, items: 1, parties: 1, lines: 2, documents: 1 });
    expect(all.data[0]).toMatchObject({ firstDate: "2026-01-01", lastDate: "2026-01-02" });
    expect(buildHistoricalRelationships([lines[3]], "supplier").data[0]).toMatchObject({ firstDate: null, lastDate: null });
    expect(filtered.data[0].id).toBe(historicalRelationshipIdentity("supplier", "000123", "حليب", "شركة اسواق ع .العثيم"));
  });

  test("searches original supplier aliases while summary reflects all matching links before pagination", () => {
    const lines = [source({}, { supplier: { name: "** العثيم 300057178310003 **" } }),
      source({ id: "other", sourceCode: "000124", sourceName: "سكر" }, { supplier: { name: "** العثيم 300057178310003 **" } })];
    const result = buildHistoricalRelationships(lines, "supplier", { search: "300057178310003" });
    expect(result.summary).toEqual({ links: 2, items: 2, parties: 1, lines: 2, documents: 1 });
    expect(buildHistoricalRelationships(lines, "supplier", { search: "غير موجود" }).summary)
      .toEqual({ links: 0, items: 0, parties: 0, lines: 0, documents: 0 });
  });
});

function serviceFixture(lines = [source(), source({ id: "line2", sourceCode: "000124", sourceName: "سكر" })]) {
  const findMany = vi.fn(async (query: any) => query.where?.id ? lines.filter(line => query.where.id.in.includes(line.id))
    .slice(query.skip, query.skip + query.take).map(line => ({ id: line.id, sourceRow: 5, sourceCode: line.sourceCode,
      sourceName: line.sourceName, sourceUnit: line.sourceUnit, quantity: new Prisma.Decimal(line.quantity || 0),
      unitCost: new Prisma.Decimal(0), totalCost: null, document: { ...line.document,
        documentDate: line.document.documentDate ? new Date(String(line.document.documentDate)) : null, sourceUrl: null } })) : lines);
  const prisma = { historicalDocumentLine: { findMany }, historicalImportRow: { groupBy: vi.fn(async () => []) } };
  const service = new HistoricalService(prisma as unknown as PrismaService);
  return { service, findMany };
}

describe("historical relationship endpoints", () => {
  test("paginates aggregate links while keeping filtered totals and deduplicating concurrent source reads", async () => {
    const f = serviceFixture();
    const [one, two] = await Promise.all([
      f.service.relationships({ kind: "supplier", page: 1, pageSize: 1 }),
      f.service.relationships({ kind: "supplier", page: 2, pageSize: 1 }),
    ]);
    expect(f.findMany).toHaveBeenCalledTimes(1);
    expect(one.data).toHaveLength(1); expect(two.data).toHaveLength(1);
    expect(one.data[0].id).not.toBe(two.data[0].id);
    expect(one.total).toBe(2); expect(one.summary).toMatchObject({ links: 2, items: 2, lines: 2 });
    const query = f.findMany.mock.calls[0][0];
    expect(query.select.sourceData).toBeUndefined(); expect(query.select.issues).toBeUndefined();
    expect(query.select.document.select.importRows).toBeUndefined();
  });

  test("expires the single source cache after thirty seconds and retries a failed read", async () => {
    const f = serviceFixture(); const now = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
      now.mockReturnValue(30_101);
      await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
      expect(f.findMany).toHaveBeenCalledTimes(2);
    } finally { now.mockRestore(); }
    const failed = serviceFixture(); failed.findMany.mockRejectedValueOnce(new Error("offline"));
    await expect(failed.service.relationships({ kind: "supplier", page: 1, pageSize: 25 })).rejects.toThrow("offline");
    await expect(failed.service.relationships({ kind: "supplier", page: 1, pageSize: 25 })).resolves.toMatchObject({ total: 2 });
  });

  test("invalidates cached relationships only after a successful import commit", async () => {
    const f = serviceFixture(); const commit = vi.spyOn(f.service as any, "commitGroup").mockRejectedValueOnce(new Error("rolled back"));
    await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
    await expect(f.service.commit("user", "batch")).rejects.toThrow("rolled back");
    await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
    expect(f.findMany).toHaveBeenCalledTimes(1);
    commit.mockResolvedValue(0);
    await f.service.commit("user", "batch");
    await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
    expect(f.findMany).toHaveBeenCalledTimes(2);
  });

  test("an old in-flight read cannot restore stale data after a commit", async () => {
    const f = serviceFixture(); let finish!: (lines: HistoricalRelationshipSourceLine[]) => void;
    f.findMany.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const old = f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
    vi.spyOn(f.service as any, "commitGroup").mockResolvedValue(0);
    await f.service.commit("user", "batch");
    await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
    finish([]); await old;
    expect((await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 })).total).toBe(2);
    expect(f.findMany).toHaveBeenCalledTimes(2);
  });

  test("returns paginated original evidence for a canonical pair and serializes zero prices and null values", async () => {
    const f = serviceFixture(); const links = await f.service.relationships({ kind: "supplier", page: 1, pageSize: 25 });
    const target = links.data.find(link => link.itemCode === "000123")!;
    const evidence = await f.service.relationshipLines({ kind: "supplier", relationshipId: target.id, page: 1, pageSize: 25 });
    expect(evidence.total).toBe(1); expect(evidence.data).toHaveLength(1);
    expect(evidence.data[0]).toMatchObject({ sourceCode: "000123", quantity: "1", unitCost: "0", totalCost: null,
      document: { number: "P001", documentDate: "2026-01-01", sourceUrl: null } });
    await expect(f.service.relationshipLines({ kind: "supplier", relationshipId: "f".repeat(64), page: 1, pageSize: 25 }))
      .rejects.toThrow("Historical relationship was not found");
  });

  test("validates paging, date ranges and pair keys under the existing administrator permission", () => {
    const history = { relationships: vi.fn(), relationshipLines: vi.fn() };
    const controller = new HistoricalController(history as unknown as HistoricalService);
    controller.relationships({});
    expect(history.relationships).toHaveBeenCalledWith({ kind: "supplier", page: 1, pageSize: 25 });
    expect(() => controller.relationships({ kind: "wrong" })).toThrow();
    expect(() => controller.relationships({ pageSize: 101 })).toThrow();
    expect(() => controller.relationships({ from: "2026-11-02", to: "2026-11-01" })).toThrow();
    expect(() => controller.relationshipLines({ relationshipId: "not-a-key" })).toThrow();
    expect(Reflect.getMetadata("requiredPermissions", HistoricalController)).toEqual(["admin.manage"]);
  });
});
