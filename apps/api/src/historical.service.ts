import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { writeQuantities } from "./quantity-summaries.js";
import { invalidatePurchaseHistory } from "./purchase-price-summaries.js";
import { createHash, randomUUID } from "node:crypto";
import { PrismaService } from "./prisma.service.js";
import { parseHistoricalWorkbook } from "./historical-import-parser.js";
import { buildHistoricalRelationships, type HistoricalRelationshipFilters, type HistoricalRelationshipKind } from "./historical-relationships.js";
import { buildHistoricalCatalog, historicalCatalogLineMatches, type HistoricalCatalogFilters,
  type HistoricalCatalogKind, type HistoricalCatalogSourceLine } from "./historical-catalog.js";

type Page = { page: number; pageSize: number };
type RowStatus = "pending" | "imported" | "duplicate" | "conflict" | "invalid";
type ImportKind = "purchase" | "transfer";
type EntityKind = "item" | "supplier" | "branch" | "warehouse" | "unit";
type ParsedRow = Awaited<ReturnType<typeof parseHistoricalWorkbook>>["rows"][number];
type NormalizedRow = ParsedRow["normalizedData"];
type Transaction = Prisma.TransactionClient;
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const normalizedName = (value: string) => value.trim().replace(/\s+/g, " ");
const entityKey = (kind: EntityKind, name: string | null, code: string | null = null) =>
  !name && !code ? null : sha(JSON.stringify([kind, code ? "code" : "name", code || normalizedName(name!)]));
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const skip = (query: Page) => (query.page - 1) * query.pageSize;
const relations = { supplier: true, branch: true, warehouse: true } as const;

// Keep repeated identical lines in the multiset. Only source coordinates and navigation URLs vary on a re-export.
export function historicalDocumentHash(kind: string, rows: NormalizedRow[]) {
  const content = rows.map(row => {
    const { sourceUrl: _sourceUrl, ...fields } = row;
    return JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))));
  }).sort();
  return sha(JSON.stringify([kind, content]));
}

@Injectable()
export class HistoricalService {
  private relationshipSourceCache?: { expiresAt: number; lines: HistoricalCatalogSourceLine[] };
  private relationshipSourceInFlight?: Promise<HistoricalCatalogSourceLine[]>;
  private relationshipCacheVersion = 0;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private invalidateRelationshipSource() {
    this.relationshipCacheVersion++;
    this.relationshipSourceCache = undefined;
    this.relationshipSourceInFlight = undefined;
  }

  private relationshipSource(): Promise<HistoricalCatalogSourceLine[]> {
    if (this.relationshipSourceCache && this.relationshipSourceCache.expiresAt > Date.now()) {
      return Promise.resolve(this.relationshipSourceCache.lines);
    }
    if (this.relationshipSourceInFlight) return this.relationshipSourceInFlight;
    const version = this.relationshipCacheVersion;
    const load: Promise<HistoricalCatalogSourceLine[]> = this.prisma.historicalDocumentLine.findMany({
      where: { document: { kind: { in: ["purchase", "transfer"] } } },
      select: {
        id: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true,
        document: { select: { id: true, kind: true, number: true, documentDate: true, sourceStatus: true,
          supplier: { select: { name: true, sourceCode: true } }, branch: { select: { name: true, sourceCode: true } }, warehouse: { select: { name: true } } } },
      },
    }).then(lines => {
      // A commit may finish while this read is in flight. Such a read must not repopulate the new cache.
      if (version === this.relationshipCacheVersion) this.relationshipSourceCache = { expiresAt: Date.now() + 30_000, lines };
      return lines;
    }).finally(() => {
      if (this.relationshipSourceInFlight === load) this.relationshipSourceInFlight = undefined;
    });
    this.relationshipSourceInFlight = load;
    return load;
  }

  async relationships(query: Page & HistoricalRelationshipFilters & { kind: HistoricalRelationshipKind }) {
    const result = buildHistoricalRelationships(await this.relationshipSource(), query.kind, query);
    return { data: result.data.slice(skip(query), skip(query) + query.pageSize), total: result.data.length,
      page: query.page, pageSize: query.pageSize, summary: result.summary };
  }

  async catalog(query: Page & Omit<HistoricalCatalogFilters, "kind"> & { kind: HistoricalCatalogKind }) {
    const result = buildHistoricalCatalog(await this.relationshipSource(), query.kind, query);
    return { data: result.data.slice(skip(query), skip(query) + query.pageSize), total: result.data.length,
      page: query.page, pageSize: query.pageSize };
  }

  private async catalogRecord(recordKind: HistoricalCatalogKind, recordId: string) {
    const result = buildHistoricalCatalog(await this.relationshipSource(), recordKind);
    const record = result.data.find(entry => entry.id === recordId);
    if (!record) throw new NotFoundException("Historical record was not found.");
    return { record, lines: result.linesByRecord.get(recordId)! };
  }

  async catalogLines(query: Page & HistoricalCatalogFilters & { recordKind: HistoricalCatalogKind; recordId: string }) {
    const { record, lines: source } = await this.catalogRecord(query.recordKind, query.recordId);
    const lineIds = source.filter(line => historicalCatalogLineMatches(line, query)).map(line => line.id);
    if (!lineIds.length) return { record, data: [], total: 0, page: query.page, pageSize: query.pageSize };
    const data = await this.prisma.historicalDocumentLine.findMany({
      where: { id: { in: lineIds } }, include: { item: true, unit: true, document: { include: relations } },
      orderBy: [{ document: { documentDate: "desc" } }, { document: { number: "desc" } },
        { documentId: "asc" }, { position: "asc" }, { id: "asc" }], skip: skip(query), take: query.pageSize,
    });
    return { record, data: data.map(line => ({ ...line, quantity: line.quantity?.toString() ?? null,
      unitCost: line.unitCost?.toString() ?? null, totalCost: line.totalCost?.toString() ?? null,
      document: { ...line.document, documentDate: day(line.document.documentDate) } })),
      total: lineIds.length, page: query.page, pageSize: query.pageSize };
  }

  async catalogRelationships(query: Page & HistoricalRelationshipFilters & {
    recordKind: HistoricalCatalogKind; recordId: string; kind: HistoricalRelationshipKind;
  }) {
    const { record, lines } = await this.catalogRecord(query.recordKind, query.recordId);
    const result = buildHistoricalRelationships(lines, query.kind, query);
    return { record, data: result.data.slice(skip(query), skip(query) + query.pageSize), total: result.data.length,
      page: query.page, pageSize: query.pageSize, summary: result.summary };
  }

  async relationshipLines(query: Page & Omit<HistoricalRelationshipFilters, "search"> & {
    kind: HistoricalRelationshipKind; relationshipId: string;
  }) {
    const result = buildHistoricalRelationships(await this.relationshipSource(), query.kind, query);
    const lineIds = result.lineIdsByRelationship.get(query.relationshipId);
    if (!lineIds) throw new NotFoundException("Historical relationship was not found in this period.");
    const lines = await this.prisma.historicalDocumentLine.findMany({
      where: { id: { in: lineIds } },
      select: { id: true, sourceRow: true, sourceCode: true, sourceName: true, sourceUnit: true,
        quantity: true, unitCost: true, totalCost: true,
        document: { select: { id: true, kind: true, number: true, documentDate: true, sourceUrl: true, sourceStatus: true } } },
      orderBy: [{ document: { documentDate: "desc" } }, { document: { number: "desc" } },
        { documentId: "asc" }, { position: "asc" }, { id: "asc" }],
      skip: skip(query), take: query.pageSize,
    });
    return { data: lines.map(line => ({ ...line, quantity: line.quantity?.toString() ?? null,
      unitCost: line.unitCost?.toString() ?? null, totalCost: line.totalCost?.toString() ?? null,
      document: { ...line.document, documentDate: day(line.document.documentDate) } })),
      total: lineIds.length, page: query.page, pageSize: query.pageSize };
  }

  async summary() {
    const [documents, lines, batches, groups] = await Promise.all([
      this.prisma.historicalDocument.count(), this.prisma.historicalDocumentLine.count(),
      this.prisma.historicalImportBatch.count(), this.prisma.historicalEntity.groupBy({ by: ["kind"], _count: true }),
    ]);
    const entities = { item: 0, supplier: 0, branch: 0, warehouse: 0, unit: 0 };
    for (const group of groups) entities[group.kind as EntityKind] = group._count;
    return { documents, lines, batches, entities };
  }

  async imports(query: Page) {
    const [data, total] = await Promise.all([
      this.prisma.historicalImportBatch.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: skip(query), take: query.pageSize }),
      this.prisma.historicalImportBatch.count(),
    ]);
    return { data, total, ...query };
  }

  private async counts(batchId: string, tx: Transaction = this.prisma) {
    const groups = await tx.historicalImportRow.groupBy({ where: { batchId }, by: ["status"], _count: true });
    const counts = { pending: 0, imported: 0, duplicate: 0, conflict: 0, invalid: 0 };
    for (const group of groups) counts[group.status as RowStatus] = group._count;
    return counts;
  }

  async preview(userId: string, kind: ImportKind, fileName: string, bytes: Buffer) {
    const fileHash = sha(bytes);
    const existing = await this.prisma.historicalImportBatch.findUnique({ where: { kind_fileHash: { kind, fileHash } } });
    if (existing) return { id: existing.id, reused: true, rowCount: existing.rowCount };
    const parsed = await parseHistoricalWorkbook(bytes, kind);
    if (!parsed.rows.length) throw new BadRequestException("The workbook contains no source rows.");
    try {
      return await this.prisma.$transaction(async tx => {
        const batch = await tx.historicalImportBatch.create({ data: {
          kind, fileName: fileName.slice(0, 255), fileHash, rowCount: parsed.rows.length, createdByUserId: userId,
        } });
        for (let offset = 0; offset < parsed.rows.length; offset += 250) {
          await tx.historicalImportRow.createMany({ data: parsed.rows.slice(offset, offset + 250).map(row => ({
            batchId: batch.id, sourceRow: row.sourceRow, sheetName: parsed.sheetName,
            sourceDocumentNumber: row.normalizedData.number || null,
            rawData: json(row.rawData), normalizedData: json(row.normalizedData), issues: json(row.issues), status: "pending",
          })) });
        }
        await tx.auditLog.create({ data: {
          actorType: "user", actorUserId: userId, entityType: "historical_import", entityId: batch.id,
          action: "history.preview_created", afterData: { kind, fileName, rowCount: parsed.rows.length, fileHash },
        } });
        return { id: batch.id, reused: false, rowCount: batch.rowCount };
      }, { maxWait: 10_000, timeout: 120_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const batch = await this.prisma.historicalImportBatch.findUnique({ where: { kind_fileHash: { kind, fileHash } } });
        if (batch) return { id: batch.id, reused: true, rowCount: batch.rowCount };
      }
      throw error;
    }
  }

  async batch(batchId: string, query: Page & { status?: RowStatus }) {
    const batch = await this.prisma.historicalImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException("Import batch was not found.");
    const where = { batchId, ...(query.status ? { status: query.status } : {}) };
    const [rows, total, counts] = await Promise.all([
      this.prisma.historicalImportRow.findMany({ where, orderBy: { sourceRow: "asc" }, skip: skip(query), take: query.pageSize }),
      this.prisma.historicalImportRow.count({ where }), this.counts(batchId),
    ]);
    return { batch, counts, data: rows.map(row => ({
      ...(row.normalizedData as unknown as NormalizedRow), id: row.id, sourceRow: row.sourceRow, sheetName: row.sheetName,
      issues: row.issues, status: row.status, documentId: row.documentId,
    })), total, page: query.page, pageSize: query.pageSize };
  }

  private async documentEntities(tx: Transaction, kind: string, rows: NormalizedRow[]) {
    const entries = new Map<string, Prisma.HistoricalEntityCreateManyInput>();
    const add = (entityKind: EntityKind, name: string | null, code: string | null = null) => {
      const sourceKey = entityKey(entityKind, name, code);
      if (sourceKey && !entries.has(sourceKey)) entries.set(sourceKey, { sourceKey, kind: entityKind, sourceCode: code, name: name || code! });
    };
    for (const row of rows) {
      add(kind === "purchase" ? "supplier" : "branch", row.partyName);
      if (kind === "transfer") add("warehouse", row.warehouseName);
      add("item", row.itemName, row.itemCode);
      add("unit", row.unit);
    }
    if (entries.size) await tx.historicalEntity.createMany({ data: [...entries.values()], skipDuplicates: true });
    const entities = await tx.historicalEntity.findMany({ where: { sourceKey: { in: [...entries.keys()] } } });
    const byKey = new Map(entities.map(entity => [entity.sourceKey, entity]));
    if ([...entries.keys()].some(key => !byKey.has(key))) {
      throw new ConflictException({
        code: "HISTORICAL_ENTITY_RETRY",
        message: "تعذر تثبيت هوية أحد أطراف المستند بسبب عملية متزامنة. أعد استكمال دفعة الاستيراد.",
      });
    }
    return (entityKind: EntityKind, name: string | null, code: string | null = null) => {
      const key = entityKey(entityKind, name, code);
      return key ? byKey.get(key) ?? null : null;
    };
  }

  private async commitGroup(userId: string, batchId: string): Promise<number> {
    // Lock and select together so concurrent resumptions cannot split a document or skip source rows.
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM historical_import_batches WHERE id = ${batchId} FOR UPDATE`;
      const batch = await tx.historicalImportBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("Import batch was not found.");
      const selected = await tx.$queryRaw<Array<{ number: string | null }>>`
        SELECT source_document_number AS number FROM historical_import_rows
        WHERE batch_id = ${batchId} AND status = 'pending'
        GROUP BY source_document_number ORDER BY MIN(source_row) LIMIT 20`;
      if (!selected.length) return 0;
      const numbers = selected.flatMap(group => group.number === null ? [] : [group.number]);
      const sourceRows = await tx.historicalImportRow.findMany({
        where: { batchId, status: "pending", OR: [
          { sourceDocumentNumber: { in: numbers } },
          ...(selected.some(group => group.number === null) ? [{ sourceDocumentNumber: null }] : []),
        ] }, orderBy: { sourceRow: "asc" },
      });
      const byNumber = new Map<string | null, typeof sourceRows>();
      for (const source of sourceRows) {
        const group = byNumber.get(source.sourceDocumentNumber) ?? [];
        group.push(source);
        byNumber.set(source.sourceDocumentNumber, group);
      }
      const existing = await tx.historicalDocument.findMany({
        where: { kind: batch.kind, sourceSystem: "digetra", number: { in: numbers } },
      });
      const existingByNumber = new Map(existing.map(document => [document.number, document]));
      const updates: Array<{ number: string | null; status: RowStatus; documentId: string | null; reason: string | null }> = [];
      const pending: Array<{ number: string; id: string; contentHash: string; sources: typeof sourceRows }> = [];
      for (const [number, sources] of byNumber) {
        if (!number) {
          updates.push({ number, status: "invalid", documentId: null, reason: null });
          continue;
        }
        const rows = sources.map(source => source.normalizedData as unknown as NormalizedRow);
        const headers = new Set(rows.map(row => JSON.stringify([row.date, row.partyName, row.warehouseName, row.sourceStatus])));
        const contentHash = historicalDocumentHash(batch.kind, rows);
        const previous = existingByNumber.get(number);
        if (previous || headers.size > 1) {
          const duplicate = previous?.contentHash === contentHash && headers.size === 1;
          const reason = headers.size > 1
            ? "بيانات التاريخ أو الطرف أو الحالة مختلفة بين بنود المستند نفسه."
            : "رقم المستند محفوظ سابقًا بمحتوى مختلف. يلزم مراجعة المصدر.";
          updates.push({ number, status: duplicate ? "duplicate" : "conflict", documentId: previous?.id ?? null, reason: duplicate ? null : reason });
          continue;
        }
        pending.push({ number, id: randomUUID(), contentHash, sources });
      }
      if (pending.length) {
        const rows = pending.flatMap(group => group.sources.map(source => source.normalizedData as unknown as NormalizedRow));
        const entity = await this.documentEntities(tx, batch.kind, rows);
        const documents: Prisma.HistoricalDocumentCreateManyInput[] = [];
        const lines: Prisma.HistoricalDocumentLineCreateManyInput[] = [];
        const audits: Prisma.AuditLogCreateManyInput[] = [];
        for (const group of pending) {
          const first = group.sources[0].normalizedData as unknown as NormalizedRow;
          const party = entity(batch.kind === "purchase" ? "supplier" : "branch", first.partyName);
          const warehouse = batch.kind === "transfer" ? entity("warehouse", first.warehouseName) : null;
          documents.push({
            id: group.id, kind: batch.kind, sourceSystem: "digetra", number: group.number, sourceUrl: first.sourceUrl,
            documentDate: first.date ? new Date(first.date + "T00:00:00.000Z") : null,
            sourceStatus: first.sourceStatus, contentHash: group.contentHash,
            supplierId: batch.kind === "purchase" ? party?.id : null,
            branchId: batch.kind === "transfer" ? party?.id : null, warehouseId: warehouse?.id,
          });
          for (const [index, source] of group.sources.entries()) {
            const row = source.normalizedData as unknown as NormalizedRow;
            const item = entity("item", row.itemName, row.itemCode);
            const unit = entity("unit", row.unit);
            const issues = Array.isArray(source.issues) ? [...source.issues] : [];
            if (item && normalizedName(item.name) !== normalizedName(row.itemName)) {
              issues.push("كود الصنف مرتبط باسم آخر في السجل التاريخي. حُفظ اسم البند الأصلي للمراجعة.");
            }
            lines.push({
              documentId: group.id, position: index + 1, sourceRow: source.sourceRow,
              itemId: item?.id, unitId: unit?.id, sourceCode: row.itemCode, sourceName: row.itemName, sourceUnit: row.unit,
              quantity: row.quantity, unitCost: row.unitCost, totalCost: row.totalCost, taxLabel: row.taxLabel, reference: row.reference,
              issues: json(issues), sourceData: source.rawData as Prisma.InputJsonValue,
            });
          }
          updates.push({ number: group.number, status: "imported", documentId: group.id, reason: null });
          audits.push({ id: randomUUID(), actorType: "user", actorUserId: userId, entityType: "historical_document", entityId: group.id,
            action: "history.document_imported", afterData: { batchId, kind: batch.kind, number: group.number, count: group.sources.length } });
        }
        await tx.historicalDocument.createMany({ data: documents });
        for (let offset = 0; offset < lines.length; offset += 250) {
          await tx.historicalDocumentLine.createMany({ data: lines.slice(offset, offset + 250) });
        }
        await tx.auditLog.createMany({ data: audits });
        await writeQuantities(tx, batch.kind === "purchase" ? "imported" : "transfer", pending.map(group => group.id));
        if (batch.kind === "purchase") await invalidatePurchaseHistory(tx);
      }
      // One parameterized update links the whole selected group and appends conflict reasons to each row's own issues.
      const changes = Prisma.join(updates.map(update => Prisma.sql`
        SELECT ${update.number} AS document_number, ${update.status} AS row_status,
          ${update.documentId} AS document_id, ${update.reason} AS reason`), " UNION ALL ");
      await tx.$executeRaw`
        UPDATE historical_import_rows AS source_row
        JOIN (${changes}) AS changes ON source_row.source_document_number <=> changes.document_number
        SET source_row.status = changes.row_status, source_row.document_id = changes.document_id,
          source_row.issues = IF(changes.reason IS NULL, source_row.issues, JSON_ARRAY_APPEND(source_row.issues, '$', changes.reason))
        WHERE source_row.batch_id = ${batchId} AND source_row.status = 'pending'`;
      return byNumber.size;
    }, { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async commit(userId: string, batchId: string) {
    let processedDocuments = 0;
    try {
      processedDocuments = await this.commitGroup(userId, batchId);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !["P2002", "P2034"].includes(error.code)) throw error;
      processedDocuments = await this.commitGroup(userId, batchId);
    }
    this.invalidateRelationshipSource();
    const counts = await this.counts(batchId);
    return { processedDocuments, remaining: counts.pending, counts, done: counts.pending === 0 };
  }

  async entities(query: Page & { kind?: EntityKind; search?: string }) {
    const where: Prisma.HistoricalEntityWhereInput = {
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.search ? { OR: [{ name: { contains: query.search } }, { sourceCode: { contains: query.search } }] } : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.historicalEntity.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: skip(query), take: query.pageSize }),
      this.prisma.historicalEntity.count({ where }),
    ]);
    return { data, total, page: query.page, pageSize: query.pageSize };
  }

  private documentWhere(query: { kind?: ImportKind; entityId?: string; search?: string; from?: string; to?: string }): Prisma.HistoricalDocumentWhereInput {
    return {
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.entityId ? { OR: [
        { supplierId: query.entityId }, { branchId: query.entityId }, { warehouseId: query.entityId },
        { lines: { some: { OR: [{ itemId: query.entityId }, { unitId: query.entityId }] } } },
      ] } : {}),
      ...(query.from || query.to ? { documentDate: {
        ...(query.from ? { gte: new Date(query.from + "T00:00:00.000Z") } : {}),
        ...(query.to ? { lte: new Date(query.to + "T00:00:00.000Z") } : {}),
      } } : {}),
      ...(query.search ? { AND: [{ OR: [
        { number: { contains: query.search } }, { supplier: { name: { contains: query.search } } },
        { branch: { name: { contains: query.search } } }, { warehouse: { name: { contains: query.search } } },
        { lines: { some: { OR: [{ sourceName: { contains: query.search } }, { sourceCode: { contains: query.search } }] } } },
      ] }] } : {}),
    };
  }

  async documents(query: Page & { kind?: ImportKind; entityId?: string; search?: string; from?: string; to?: string }) {
    const where = this.documentWhere(query);
    const [docs, total] = await Promise.all([
      this.prisma.historicalDocument.findMany({ where, include: { ...relations, _count: { select: { lines: true } } },
        orderBy: [{ documentDate: "desc" }, { number: "desc" }, { id: "desc" }], skip: skip(query), take: query.pageSize }),
      this.prisma.historicalDocument.count({ where }),
    ]);
    return { data: docs.map(doc => ({ ...doc, documentDate: day(doc.documentDate) })), total, page: query.page, pageSize: query.pageSize };
  }

  async lines(query: Page & { kind?: ImportKind; entityId?: string; search?: string; from?: string; to?: string }) {
    const where: Prisma.HistoricalDocumentLineWhereInput = {
      document: this.documentWhere({ ...query, entityId: undefined, search: undefined }),
      ...(query.entityId ? { OR: [
        { itemId: query.entityId }, { unitId: query.entityId },
        { document: { OR: [{ supplierId: query.entityId }, { branchId: query.entityId }, { warehouseId: query.entityId }] } },
      ] } : {}),
      ...(query.search ? { AND: [{ OR: [
        { sourceName: { contains: query.search } }, { sourceCode: { contains: query.search } },
        { document: { OR: [
          { number: { contains: query.search } }, { supplier: { name: { contains: query.search } } },
          { branch: { name: { contains: query.search } } }, { warehouse: { name: { contains: query.search } } },
        ] } },
      ] }] } : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.historicalDocumentLine.findMany({ where, include: { item: true, unit: true, document: { include: relations } },
        orderBy: [{ document: { documentDate: "desc" } }, { documentId: "desc" }, { position: "asc" }], skip: skip(query), take: query.pageSize }),
      this.prisma.historicalDocumentLine.count({ where }),
    ]);
    return { data: data.map(line => ({ ...line, document: { ...line.document, documentDate: day(line.document.documentDate) } })),
      total, page: query.page, pageSize: query.pageSize };
  }

  async document(documentId: string) {
    const document = await this.prisma.historicalDocument.findUnique({ where: { id: documentId }, include: {
      ...relations, lines: { include: { item: true, unit: true }, orderBy: { position: "asc" } },
      importRows: { select: { sourceRow: true, sheetName: true, status: true, batch: { select: { id: true, fileName: true } } } },
    } });
    if (!document) throw new NotFoundException("Historical document was not found.");
    return { ...document, documentDate: day(document.documentDate) };
  }
}
