import "reflect-metadata";
import { describe, expect, test, vi } from "vitest";
import { HistoricalService, historicalDocumentHash } from "../src/historical.service.js";
import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { HistoricalNormalizedData } from "../src/historical-import-parser.js";
import type { PrismaService } from "../src/prisma.service.js";

const normalized = (overrides: Partial<HistoricalNormalizedData> = {}): HistoricalNormalizedData => ({
  number: "P01234", sourceUrl: "https://tolan.dgtera.com/web#id=1234&model=purchase.order",
  date: "2026-11-01", sourceStatus: "أمر شراء", itemCode: "000123", itemName: "حليب", unit: "علبة",
  partyName: "المورد", warehouseName: null, quantity: "2", unitCost: "11", totalCost: "22", taxLabel: "غير شاملة", reference: null,
  ...overrides,
});

function fixture(inputs: HistoricalNormalizedData[]) {
  let sequence = 0;
  let state = {
    rows: inputs.map((row, index) => ({ id: `row${index}`, batchId: "batch", sourceRow: index + 5,
      sourceDocumentNumber: row.number || null, normalizedData: row, rawData: { original: index }, issues: [], status: "pending", documentId: null })),
    docs: [] as any[], entities: [] as any[], lines: [] as any[], audits: [] as any[],
  };
  let failLines = false;
  const matches = (row: any, where: any) => Object.entries(where).every(([key, value]: [string, any]) =>
    key === "id" && value?.in ? value.in.includes(row.id) : row[key] === value);
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "batch" }]),
    historicalImportBatch: { findUniqueOrThrow: vi.fn(async () => ({ id: "batch", kind: "purchase" })) },
    historicalImportRow: {
      findMany: vi.fn(async ({ where }: any) => state.rows.filter(row => matches(row, where))),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const rows = state.rows.filter(row => matches(row, where));
        rows.forEach(row => Object.assign(row, data)); return { count: rows.length };
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(state.rows.find(row => row.id === where.id)!, data)),
      groupBy: vi.fn(async () => Object.entries(state.rows.reduce((counts: Record<string, number>, row) => {
        counts[row.status] = (counts[row.status] || 0) + 1; return counts;
      }, {})).map(([status, count]) => ({ status, _count: count }))),
    },
    historicalDocument: {
      findUnique: vi.fn(async ({ where }: any) => state.docs.find(doc => matches(doc, where.kind_sourceSystem_number)) ?? null),
      create: vi.fn(async ({ data }: any) => { const doc = { id: `doc${++sequence}`, ...data }; state.docs.push(doc); return doc; }),
    },
    historicalEntity: {
      createMany: vi.fn(async ({ data }: any) => {
        for (const entry of data) {
          if (!state.entities.some(entity => entity.sourceKey === entry.sourceKey)) state.entities.push({ id: `entity${++sequence}`, ...entry });
        }
        return { count: data.length };
      }),
      findMany: vi.fn(async ({ where }: any) => state.entities.filter(entity => where.sourceKey.in.includes(entity.sourceKey))),
    },
    historicalDocumentLine: {
      createMany: vi.fn(async ({ data }: any) => {
        if (failLines) throw new Error("storage failure");
        state.lines.push(...data); return { count: data.length };
      }),
    },
    auditLog: { create: vi.fn(async ({ data }: any) => { state.audits.push(data); return data; }) },
  };
  const prisma = {
    ...tx,
    historicalImportBatch: { findUnique: vi.fn(async () => ({ id: "batch" })) },
    $queryRaw: vi.fn(async () => [...new Set(state.rows.filter(row => row.status === "pending").map(row => row.sourceDocumentNumber))]
      .slice(0, 20).map(number => ({ number }))),
    $transaction: vi.fn(async (work: (client: any) => Promise<unknown>) => {
      const before = structuredClone(state);
      try { return await work(tx); } catch (error) { state = before; throw error; }
    }),
  };
  const service = new HistoricalService(prisma as unknown as PrismaService);
  return { service, tx, prisma, state: () => state, failLines: () => { failLines = true; } };
}

describe("historical import document integrity", () => {
  test("document hash ignores navigation and source order while preserving repeated lines", () => {
    const a = normalized(); const b = normalized({ itemCode: "222", itemName: "سكر" });
    expect(historicalDocumentHash("purchase", [a, b])).toBe(historicalDocumentHash("purchase", [b, { ...a, sourceUrl: null }]));
    expect(historicalDocumentHash("purchase", [a, a])).not.toBe(historicalDocumentHash("purchase", [a]));
    expect(historicalDocumentHash("purchase", [a])).not.toBe(historicalDocumentHash("transfer", [a]));
  });

  test("preserves duplicate legitimate lines, source values, and original document number", async () => {
    const f = fixture([normalized(), normalized()]);
    const result = await f.service.commit("user", "batch");
    expect(result.done).toBe(true); expect(result.counts.imported).toBe(2);
    expect(f.state().docs).toHaveLength(1); expect(f.state().docs[0].number).toBe("P01234");
    expect(f.state().lines).toHaveLength(2); expect(f.state().lines[0]).toMatchObject({ sourceCode: "000123", quantity: "2", unitCost: "11", totalCost: "22" });
    expect(f.state().entities.filter(entity => entity.kind === "item")).toHaveLength(1);
  });

  test("resuming a completed batch adds no document or lines", async () => {
    const f = fixture([normalized()]); await f.service.commit("user", "batch");
    const result = await f.service.commit("user", "batch");
    expect(result.processedDocuments).toBe(0); expect(result.done).toBe(true);
    expect(f.state().docs).toHaveLength(1); expect(f.state().lines).toHaveLength(1);
  });

  test("a failed line write rolls back document, entities, row statuses and audit", async () => {
    const f = fixture([normalized()]); f.failLines();
    await expect(f.service.commit("user", "batch")).rejects.toThrow("storage failure");
    expect(f.state().docs).toEqual([]); expect(f.state().entities).toEqual([]); expect(f.state().audits).toEqual([]);
    expect(f.state().rows[0].status).toBe("pending");
  });

  test("document commits use read committed isolation to resolve concurrently created identities", async () => {
    const f = fixture([normalized()]);
    await f.service.commit("user", "batch");
    expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    }));
  });

  test("unresolved identities roll back the document and leave its source rows resumable", async () => {
    const f = fixture([normalized()]);
    f.tx.historicalEntity.findMany.mockResolvedValue([]);
    let failure: unknown;
    try { await f.service.commit("user", "batch"); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(ConflictException);
    expect((failure as ConflictException).getResponse()).toMatchObject({ code: "HISTORICAL_ENTITY_RETRY" });
    expect(f.state().docs).toEqual([]); expect(f.state().lines).toEqual([]);
    expect(f.state().entities).toEqual([]); expect(f.state().audits).toEqual([]);
    expect(f.state().rows[0].status).toBe("pending");
  });

  test("reimported document skips the same content and reports changed content as conflict", async () => {
    const f = fixture([normalized()]); await f.service.commit("user", "batch");
    f.state().rows.push({ ...f.state().rows[0], id: "replay", sourceRow: 30, status: "pending", documentId: null });
    expect((await f.service.commit("user", "batch")).counts.duplicate).toBe(1);
    f.state().rows.push({ ...f.state().rows[0], id: "changed", sourceRow: 31, status: "pending", documentId: null,
      normalizedData: normalized({ quantity: "3", totalCost: "33" }) });
    expect((await f.service.commit("user", "batch")).counts.conflict).toBe(1);
    expect(f.state().docs).toHaveLength(1); expect(f.state().lines).toHaveLength(1);
    expect(f.state().rows.at(-1)!.issues.length).toBeGreaterThan(0);
  });

  test("inconsistent header metadata is preserved for review without selecting a party", async () => {
    const f = fixture([normalized(), normalized({ partyName: "طرف آخر" })]);
    const result = await f.service.commit("user", "batch");
    expect(result.counts.conflict).toBe(2); expect(f.state().docs).toEqual([]);
    expect(f.state().rows.every(row => row.rawData !== null && row.issues.length > 0)).toBe(true);
  });

  test("missing document number remains an explicit invalid source row", async () => {
    const f = fixture([normalized({ number: "" })]);
    const result = await f.service.commit("user", "batch");
    expect(result.counts.invalid).toBe(1); expect(result.done).toBe(true); expect(f.state().docs).toEqual([]);
  });

  test("same item code with another name retains both original names and flags the second line", async () => {
    const f = fixture([normalized(), normalized({ itemName: "اسم آخر للحليب" })]);
    await f.service.commit("user", "batch");
    expect(f.state().lines.map(row => row.sourceName)).toEqual(["حليب", "اسم آخر للحليب"]);
    expect(f.state().lines[1].issues.length).toBeGreaterThan(0);
  });

  test("ledger search matches the line itself without including unrelated sibling lines", async () => {
    const findMany = vi.fn(async () => []);
    const count = vi.fn(async () => 0);
    const service = new HistoricalService({ historicalDocumentLine: { findMany, count } } as unknown as PrismaService);
    await service.lines({ page: 1, pageSize: 25, entityId: "supplier-id", search: "000123", kind: "purchase", from: "2026-11-01" });
    const where = (findMany.mock.calls[0] as unknown as [any])[0].where;
    expect(where.document).toEqual({ kind: "purchase", documentDate: { gte: new Date("2026-11-01T00:00:00.000Z") } });
    expect(where.AND[0].OR).toContainEqual({ sourceCode: { contains: "000123" } });
    expect(where.AND[0].OR[2].document.OR.some((condition: any) => "lines" in condition)).toBe(false);
    expect(where.OR[2].document.OR).toContainEqual({ supplierId: "supplier-id" });
    expect((count.mock.calls[0] as unknown as [any])[0].where).toEqual(where);
  });
});
