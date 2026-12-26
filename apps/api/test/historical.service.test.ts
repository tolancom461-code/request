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

function fixture(inputs: HistoricalNormalizedData[], kind = "purchase") {
  let sequence = 0;
  let state = {
    rows: inputs.map((row, index) => ({ id: `row${index}`, batchId: "batch", sourceRow: index + 5,
      sourceDocumentNumber: row.number || null, normalizedData: row, rawData: { original: index }, issues: [], status: "pending", documentId: null })),
    docs: [] as any[], entities: [] as any[], lines: [] as any[], audits: [] as any[], priceRevision: 1,
  };
  let failLines = false;
  const matches = (row: any, where: any): boolean => Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === "OR") return value.some((condition: any) => matches(row, condition));
    return value?.in ? value.in.includes(row[key]) : row[key] === value;
  });
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => strings.join("").includes("GROUP BY")
      ? [...new Set(state.rows.filter(row => row.status === "pending").map(row => row.sourceDocumentNumber))].slice(0, 20).map(number => ({ number }))
      : [{ id: "batch" }]),
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, changes: Prisma.Sql, batchId: string) => {
      if (_strings.join("").includes("UPDATE purchase_price_state")) { state.priceRevision++; return 1; }
      const changesByNumber = new Map<string | null, { status: string; documentId: string | null; reason: string | null }>();
      for (let index = 0; index < changes.values.length; index += 4) {
        changesByNumber.set(changes.values[index] as string | null, {
          status: changes.values[index + 1] as string,
          documentId: changes.values[index + 2] as string | null,
          reason: changes.values[index + 3] as string | null,
        });
      }
      let count = 0;
      for (const row of state.rows) {
        const change = changesByNumber.get(row.sourceDocumentNumber);
        if (row.batchId !== batchId || row.status !== "pending" || !change) continue;
        Object.assign(row, { status: change.status, documentId: change.documentId });
        if (change.reason) (row.issues as string[]).push(change.reason);
        count++;
      }
      return count;
    }),
    historicalImportBatch: { findUnique: vi.fn(async () => ({ id: "batch", kind })) },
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
      findMany: vi.fn(async ({ where, select }: any) => state.docs.filter(doc => matches(doc, where)).map(doc =>
        select?.lines ? {
          ...doc,
          branch: state.entities.find(e => e.id === doc.branchId),
          supplier: state.entities.find(e => e.id === doc.supplierId),
          lines: state.lines.filter(l => l.documentId === doc.id).map(l => ({
            ...l, quantity: l.quantity == null ? null : new Prisma.Decimal(l.quantity),
          })),
        } : doc)),
      createMany: vi.fn(async ({ data }: any) => { state.docs.push(...data); return { count: data.length }; }),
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
    reportQuantitySummary: { createMany: vi.fn(async ({ data }: any) => ({ count: data.length })) },
    auditLog: { findMany: vi.fn(async () => []), createMany: vi.fn(async ({ data }: any) => { state.audits.push(...data); return { count: data.length }; }) },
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

  test("twenty documents share bulk entity, header, status and audit writes and resume the next group", async () => {
    const f = fixture(Array.from({ length: 24 }, (_, index) => normalized({
      number: `P${index}`, itemCode: `item${index}`, partyName: `supplier${index}`,
    })));
    const first = await f.service.commit("user", "batch");
    expect(first.processedDocuments).toBe(20); expect(first.remaining).toBe(4); expect(first.done).toBe(false);
    expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(f.tx.historicalDocument.createMany).toHaveBeenCalledTimes(1);
    expect(f.tx.historicalEntity.createMany).toHaveBeenCalledTimes(1);
    expect(f.tx.historicalEntity.findMany).toHaveBeenCalledTimes(1);
    expect(f.tx.historicalDocumentLine.createMany).toHaveBeenCalledTimes(1);
    expect(f.tx.auditLog.createMany).toHaveBeenCalledTimes(1);
    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(2); // status batch and price invalidation
    expect(f.state().priceRevision).toBe(2);
    expect(f.state().entities.filter(entity => entity.kind === "supplier")).toHaveLength(20);
    const second = await f.service.commit("user", "batch");
    expect(second.processedDocuments).toBe(4); expect(second.done).toBe(true);
    expect(f.state().priceRevision).toBe(3);
    expect(f.state().docs).toHaveLength(24); expect(f.state().lines).toHaveLength(24); expect(f.state().audits).toHaveLength(24);
    expect(f.state().rows.every(row => row.status === "imported" && row.documentId)).toBe(true);
  });

  test("a bulk storage failure rolls back every document in the selected group", async () => {
    const f = fixture([normalized(), normalized({ number: "P99999", partyName: "مورد آخر" })]);
    f.failLines();
    await expect(f.service.commit("user", "batch")).rejects.toThrow("storage failure");
    expect(f.state().docs).toHaveLength(0); expect(f.state().entities).toHaveLength(0);
    expect(f.state().rows.every(row => row.status === "pending" && row.documentId === null)).toBe(true);
  });

  test("bulk transfer import resolves every branch and warehouse and keeps source decimals", async () => {
    const f = fixture([
      normalized({ number: "INT1", partyName: "فرع أ", warehouseName: "المستودع أ", quantity: "12.123456", unitCost: "0.123456789012", totalCost: "1.496722924583" }),
      normalized({ number: "INT2", partyName: "فرع ب", warehouseName: "المستودع ب" }),
    ], "transfer");
    await f.service.commit("user", "batch");
    expect(f.state().priceRevision).toBe(1);
    const branches = new Map(f.state().entities.filter(entity => entity.kind === "branch").map(entity => [entity.name, entity.id]));
    expect(f.tx.reportQuantitySummary.createMany).toHaveBeenCalledWith({ data: expect.arrayContaining([
      expect.objectContaining({ kind: "transfer", quantity: "12.123456", sourceBranch: "فرع أ", branchId: null }),
    ]) });
    const warehouses = new Map(f.state().entities.filter(entity => entity.kind === "warehouse").map(entity => [entity.name, entity.id]));
    expect(f.state().docs[0]).toMatchObject({ branchId: branches.get("فرع أ"), warehouseId: warehouses.get("المستودع أ"), supplierId: null });
    expect(f.state().docs[1]).toMatchObject({ branchId: branches.get("فرع ب"), warehouseId: warehouses.get("المستودع ب"), supplierId: null });
    expect(f.state().lines[0]).toMatchObject({ quantity: "12.123456", unitCost: "0.123456789012", totalCost: "1.496722924583" });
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
