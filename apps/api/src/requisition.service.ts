import { randomUUID } from "node:crypto";
import { measuredTransaction, timed } from "./operation-timing.js";
import { cartDetail } from "./cart-detail.js";
import { CatalogChanges } from "./catalog-changes.js";
import { saveCartBatch, type CartBatch } from "./cart-batch.js";
import { cartReceipt } from "./cart-receipt.js";
import { catalogPageIds, popularLinks, readBranchPos, requestableItem, visibleLinks } from "./branch-pos.js";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, RecordStatus, RequestStatus } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";
import { BranchScopeService } from "./security.js";
import { ItemSupplierService } from "./item-supplier.service.js";
import { RequestLinePreparationService } from "./request-line-preparation.service.js";
import { RequestSubmissionService } from "./request-submission.service.js";
import { posKey } from "./item-images.js";
import { StorageService } from "./storage.service.js";
import { DocumentNumberingService } from "./document-numbering.service.js";

type Tx = Prisma.TransactionClient;
type ListInput = { page: number; pageSize: number; popular?: "1"; search?: string };
type CartInput = { branchItemId: string; itemUnitId: string; requestedQuantity: string | number; expectedRowVersion?: number };
type RequestLineWithDisplay = Prisma.RequestItemGetPayload<{ include: { itemSnapshot: true; itemUnitSnapshot: { include: { unit: true } } } }>;

@Injectable()
export class RequisitionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(BranchScopeService) private readonly branchScopes: BranchScopeService,
    @Inject(ItemSupplierService) private readonly suppliers: ItemSupplierService,
    @Inject(RequestLinePreparationService) private readonly lines: RequestLinePreparationService,
    @Inject(RequestSubmissionService) private readonly submissions: RequestSubmissionService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(DocumentNumberingService) private readonly numbering: DocumentNumberingService,
  ) {}

  private async assertBranch(userId: string, branchId: string) {
    const branch = await this.prisma.branch.findFirst({ where: { id: branchId, status: RecordStatus.active } });
    if (!branch) throw new BadRequestException("The selected branch is not active.");
    await this.branchScopes.assertAllowed(userId, branchId);
    return branch;
  }

  private async assertOwnedRequest(userId: string, requestId: string) {
    const request = await this.prisma.requestRecord.findFirst({ where: { id: requestId, createdByUserId: userId } });
    if (!request) throw new NotFoundException("Request was not found.");
    await this.branchScopes.assertAllowed(userId, request.branchId);
    return request;
  }

  private localized(item: { nameAr: string; nameEn: string | null; nameUr: string | null }) {
    return { nameAr: item.nameAr, nameEn: item.nameEn ?? item.nameAr, nameUr: item.nameUr ?? item.nameAr };
  }

  private catalogWhere(branchId: string, categoryId?: string, search?: string): Prisma.BranchItemWhereInput {
    return {
      ...visibleLinks(branchId),
      item: {
        ...requestableItem,
        ...(categoryId && { categoryId }),
        ...(search && { OR: ["sku","barcode","nameAr","nameEn","nameUr"].map(key => ({ [key]: { contains: search } })) }),
      },
    };
  }

  async branches(userId: string) {
    const scope = await this.branchScopes.scopeFor(userId);
    const rows = await this.prisma.branch.findMany({ where: { status: RecordStatus.active, ...(scope.isSystemAdmin ? {} : { id: { in: scope.branchIds } }) }, orderBy: { code: "asc" } });
    return rows.map((branch) => ({ id: branch.id, code: branch.code, nameAr: branch.nameAr, nameEn: branch.nameEn, nameUr: branch.nameUr }));
  }

  async categories(userId: string, branchId: string, includePos = false) {
    await this.assertBranch(userId, branchId);
    const [pos, popular] = await Promise.all([
      readBranchPos(this.prisma, branchId),
      includePos ? popularLinks(this.prisma, branchId) : [],
    ]);
    return includePos ? { ...pos, popularCount: popular.length } : pos.categories;
  }

  async catalogItems(userId: string, branchId: string, categoryId: string | undefined, input: ListInput & { locale?: "ar" | "en" | "ur" }) {
    await this.assertBranch(userId, branchId);
    const where = this.catalogWhere(branchId, categoryId, input.search);
    const popular = input.popular ? await popularLinks(this.prisma, branchId) : null;
    if (popular) where.id = { in: popular };
    const offset = (input.page - 1) * input.pageSize;
    const { total, ordered } = await this.prisma.$transaction(async tx => {
      const total = await tx.branchItem.count({ where });
      if (offset >= total) return { total, ordered: [] };
      const ids = popular ?? (input.search ? null :
        await catalogPageIds(tx, branchId, categoryId, input.locale ?? "ar", offset, input.pageSize));
      const rows = await tx.branchItem.findMany({
        where: ids ? { ...where, id: { in: ids } } : where,
        orderBy: [{ item: { sku: "asc" } }, { id: "asc" }],
        skip: ids ? 0 : offset, take: ids ? ids.length : input.pageSize,
        include: { item: { include: { itemUnits: { where: { status: "active" }, include: { unit: true } } } } },
      });
      if (ids) rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      return { total, ordered: popular ? rows.slice(offset, offset + input.pageSize) : rows };
    });
    const data = await this.catalogData(ordered);
    return { page: input.page, pageSize: input.pageSize, total, data };
  }

  // Only paged workspaces need this fallback when reopening a cart outside the visible page.
  async cartImages(userId: string, branchId: string, links: string[]) {
    await this.assertBranch(userId, branchId);
    const rows = await this.prisma.branchItem.findMany({
      where: { ...this.catalogWhere(branchId), id: { in: links } },
      select: { id: true, item: { select: { imageObjectKey: true } } },
    });
    return Promise.all(rows.map(async ({id, item}) => ({
      branchItemId: id,
      imageUrl: item.imageObjectKey
        ? await this.storage.signedItemImageUrl(posKey(item.imageObjectKey)).catch(() => null)
        : null,
    })));
  }

  private readonly catalogChanges = new CatalogChanges();

  async offlineCatalog(actor: string, username: string, branchId: string, cursor?: string) {
    await this.branchScopes.assertAllowed(actor, branchId);
    const { branch, pos, popular, rows, draft, plan } = await this.prisma.$transaction(async tx => {
      const {branch, plan} = await this.catalogChanges.plan(tx,actor,branchId,cursor);
      const pos = plan.reusePos ?? await readBranchPos(tx, branchId);
      const popular = await popularLinks(tx, branchId, plan.reusePos ? plan.base?.links : undefined);
      const rows = plan.ids?.length === 0 ? [] : await tx.branchItem.findMany({
        where: { ...this.catalogWhere(branchId), ...(plan.ids && {itemId:{in:plan.ids}}) },
        include: { item: { include: { itemUnits: { where: { status: "active" }, include: { unit: true } } } } },
      });
      const current = await tx.requestRecord.findFirst({
        where: { branchId, createdByUserId: actor, status: "draft" },
        orderBy: { updatedAt: "desc" }, select: { id: true },
      });
      const draft = current ? await this.detailInTransaction(tx, current.id) : null;
      return { branch, pos, popular, rows, draft, plan };
    }, { maxWait: 10000, timeout: 30000, isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead });
    const changes = this.catalogChanges.finish(actor,branchId,plan,rows,pos);
    const items = await this.catalogData(rows);
    return { actor, username, delta: changes.delta, catalog: { cursor: changes.cursor, branch, pos: { ...pos, popularCount: popular.length }, items, popular, draft } };
  }

  private catalogData(ordered: Prisma.BranchItemGetPayload<{
    include: { item: { include: { itemUnits: { include: { unit: true } } } } }
  }>[]) {
    return Promise.all(ordered.map(async (row) => {
      const baseUnit = row.item.itemUnits.find((entry) => entry.isBaseUnit) ?? row.item.itemUnits[0];
      return {
        branchItemId: row.id,
        sku: row.item.sku,
        barcode: row.item.barcode,
        imageAvailable: Boolean(row.item.imageObjectKey),
        imageUrl: row.item.imageObjectKey ? await this.storage.signedItemImageUrl(posKey(row.item.imageObjectKey)) : null,
        categoryId: row.item.categoryId,
        units: row.item.itemUnits.map(entry => ({
          id: entry.id, code: entry.unit.code, nameAr: entry.unit.nameAr,
          nameEn: entry.unit.nameEn ?? entry.unit.nameAr, isBaseUnit: entry.isBaseUnit,
        })),
        baseUnit: baseUnit ? {
          code: baseUnit.unit.code,
          nameAr: baseUnit.unit.nameAr,
          nameEn: baseUnit.unit.nameEn ?? baseUnit.unit.nameAr,
        } : null,
        ...this.localized(row.item),
      };
    }));
  }

  async units(userId: string, branchItemId: string) {
    const row = await this.prisma.branchItem.findUnique({ include: { item: { include: { itemUnits: { where: { status: RecordStatus.active }, include: { unit: true } } } } }, where: { id: branchItemId } });
    if (!row) throw new NotFoundException("Catalog item was not found.");
    await this.assertBranch(userId, row.branchId);
    if (row.status !== RecordStatus.active || row.item.status !== RecordStatus.active || row.item.deletedAt || !await this.suppliers.resolveForBranchItem(this.prisma as unknown as Tx, row.id)) throw new BadRequestException("Catalog item is not requestable.");
    return row.item.itemUnits.map((entry) => ({ id: entry.id, code: entry.unit.code, nameAr: entry.unit.nameAr, nameEn: entry.unit.nameEn ?? entry.unit.nameAr, isBaseUnit: entry.isBaseUnit }));
  }

  async createDraft(userId: string, branchId: string, firstLine?: Omit<CartInput, "expectedRowVersion">, operationId?: string) {
    await this.assertBranch(userId, branchId);
    const receipt = operationId && firstLine ? cartReceipt(userId, operationId, { branchId, firstLine }) : null;
    const result = await this.numbering.transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const previous = await receipt?.read(tx);
      if (previous) return previous;
      const existing = await tx.$queryRaw<Array<{ id: string; row_version: number }>>`SELECT id, row_version FROM requests
        WHERE branch_id = ${branchId} AND created_by_user_id = ${userId} AND status = 'draft'
        ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`;
      // Resume first. Never overwrite another device's line without its version.
      if (existing[0]) {
        const resumed = { requestId: existing[0].id, rowVersion: Number(existing[0].row_version), firstLineSaved: false, lineId: null };
        await receipt?.save(tx, resumed);
        return resumed;
      }
      // The user lock and draft check above make this a new, empty request.
      // Validate before locking the annual sequence. No need to re-read an empty cart.
      const snapshot = firstLine && (await this.lines.snapshotResolver(tx, branchId, [firstLine]))(firstLine);
      const requestId = randomUUID();
      const requestNumber = await this.numbering.next(tx, "requisition");
      await tx.requestRecord.createMany({ data: [{ id: requestId, requestNumber, branchId,
        createdByUserId: userId, status: RequestStatus.draft, rowVersion: 1 }] });
      const audits: Prisma.AuditLogCreateManyInput[] = [
        { actorType: "user", actorUserId: userId, entityType: "request", entityId: requestId,
          action: "draft_created", afterData: { branchId } },
      ];
      const lineId = snapshot ? randomUUID() : null;
      if (snapshot && lineId) {
        await tx.requestItem.createMany({ data: [{ requestId, id: lineId, ...snapshot }] });
        audits.push({ actorType: "user", actorUserId: userId, entityType: "request_item", entityId: lineId,
          action: "draft_line_added", afterData: { requestedQuantity: snapshot.requestedQuantity.toString(),
            itemUnitId: snapshot.itemUnitIdSnapshot } });
      }
      const created = { requestId, rowVersion: 1, lineId, firstLineSaved: Boolean(snapshot) };
      if (receipt) audits.push(receipt.record(created));
      await tx.auditLog.createMany({ data: audits });
      return created;
    });
    // Read after commit so a resumed draft is not hidden by a TiDB snapshot.
    const detail = await cartDetail(this.prisma, result.requestId, userId);
    if (receipt && (detail.status !== "draft" || detail.rowVersion !== result.rowVersion)) {
      throw new ConflictException("Draft changed while resuming.");
    }
    return firstLine ? { ...detail, firstLineSaved: result.firstLineSaved } : detail;
  }

  async submitBatch(userId: string, requestId: string, batch: CartBatch, submitKey: string) {
    await this.batch(userId, requestId, batch, submitKey);
    // A reviewer may have decided before a lost response is replayed.
    // Confirm the exact operation and return the latest state in that case.
    return { ...await cartDetail(this.prisma, requestId, userId), submissionKey: submitKey };
  }

  async batch(userId: string, requestId: string, batch: CartBatch, submitKey?: string) {
    return timed("transaction", () => measuredTransaction(this.prisma, async tx => {
      const [request] = await tx.$queryRaw<Array<{ branchId: string; rowVersion: number; status: RequestStatus; submittedAt: Date | null }>>`
        SELECT branch_id AS branchId, row_version AS rowVersion, status, submitted_at AS submittedAt
        FROM requests WHERE id = ${requestId} AND created_by_user_id = ${userId} FOR UPDATE`;
      if (!request) throw new NotFoundException("Request was not found.");
      const scope = await this.branchScopes.scopeFor(userId, request.branchId);
      const changes = await saveCartBatch(tx, this.lines, userId, requestId, request, batch);
      const rowVersion = batch.expectedRowVersion + changes.length;
      if (submitKey) {
        // Save and hand off in the same transaction. Each line and the submission
        // retain their original keys for retries from a tab or the service worker.
        await this.submissions.submitCartInTransaction(tx, requestId, userId, rowVersion, batch.status, submitKey, scope);
      }
      return { id: requestId, rowVersion, changes };
    }, { maxWait: 10_000, timeout: 60_000 }));
  }

  private async mutateLine(userId: string, requestId: string, operationId: string | undefined,
    command: { kind: "add" | "returned"; input: CartInput } |
      { kind: "edit"; lineId: string; input: CartInput } |
      { kind: "remove"; lineId: string; expectedRowVersion?: number }) {
    const expected = command.kind === "remove" ? command.expectedRowVersion : command.input.expectedRowVersion;
    if (operationId && expected === undefined) throw new BadRequestException("Missing cart version.");
    const receipt = operationId ? cartReceipt(userId, operationId, { requestId, command }) : null;
    return this.prisma.$transaction(async tx => {
      const [request] = await tx.$queryRaw<Array<{ branchId: string; rowVersion: number; status: RequestStatus; submittedAt: Date | null }>>`
        SELECT branch_id AS branchId, row_version AS rowVersion, status, submitted_at AS submittedAt
        FROM requests WHERE id = ${requestId} AND created_by_user_id = ${userId} FOR UPDATE`;
      if (!request) throw new NotFoundException("Request was not found.");
      await this.branchScopes.assertAllowed(userId, request.branchId);
      const previous = await receipt?.read(tx);
      if (previous) return { id: requestId, rowVersion: previous.rowVersion, changedLineId: previous.lineId };
      const version = Number(request.rowVersion);
      if (expected !== undefined && version !== expected) throw new ConflictException("Draft changed concurrently; reload it before editing.");
      const returned = request.status === "returned" && !!request.submittedAt;
      if ((!returned && request.status !== "draft") || (command.kind === "add" && returned) || (command.kind === "returned" && !returned)) {
        throw new BadRequestException("Request lines are read-only in the current status.");
      }
      const context = { requestId, actorUserId: userId };
      let lineId: string;
      let lastMutation: string | undefined;
      if (command.kind === "remove") {
        lineId = command.lineId;
        await this.lines.excludeLineInTransaction(tx, { ...context, requestItemId: lineId });
      } else if (command.kind === "edit") {
        lineId = command.lineId;
        const change = { ...context, ...command.input, requestItemId: lineId };
        if (returned) await this.lines.changeReturnedLineInTransaction(tx, change);
        else await this.lines.updateDraftLineInTransaction(tx, change);
      } else if (returned) {
        const existing = await tx.requestItem.findMany({
          where: { requestId, branchItemIdSnapshot: command.input.branchItemId, lineStatus: "active" }, select: { id: true },
        });
        if (existing.length > 1) throw new ConflictException("Returned request has duplicate active item lines.");
        const change = { ...context, ...command.input };
        const line = existing[0]
          ? await this.lines.changeReturnedLineInTransaction(tx, { ...change, requestItemId: existing[0].id })
          : await this.lines.addReturnedLineInTransaction(tx, change);
        lineId = line.id;
      } else {
        const result = await this.lines.upsertDraftLineInTransaction(tx, { ...context, ...command.input });
        lineId = result.line.id;
        lastMutation = result.created ? "created" : "updated";
      }
      const updated = await tx.requestRecord.updateMany({
        where: { id: requestId, rowVersion: version, status: request.status }, data: { rowVersion: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictException("Draft changed concurrently; reload it before editing.");
      if (receipt) {
        await receipt.save(tx, { requestId, rowVersion: version + 1, lineId, firstLineSaved: false });
        return { id: requestId, rowVersion: version + 1, changedLineId: lineId };
      }
      // Keep the full response for older clients.
      return { ...await this.detailInTransaction(tx, requestId), lastMutation };
    }, { maxWait: 10_000, timeout: 60_000 });
  }

  addOrUpdateLine(userId: string, requestId: string, input: CartInput, operationId?: string) {
    return this.mutateLine(userId, requestId, operationId, { kind: "add", input });
  }

  editLine(userId: string, requestId: string, requestItemId: string, input: CartInput, operationId?: string) {
    return this.mutateLine(userId, requestId, operationId, { kind: "edit", lineId: requestItemId, input });
  }

  removeLine(userId: string, requestId: string, requestItemId: string, expectedRowVersion?: number, operationId?: string) {
    return this.mutateLine(userId, requestId, operationId, { kind: "remove", lineId: requestItemId, expectedRowVersion });
  }

  addReturnedLine(userId: string, requestId: string, input: CartInput, operationId?: string) {
    return this.mutateLine(userId, requestId, operationId, { kind: "returned", input });
  }

  async submitDraft(userId: string, requestId: string, expectedRowVersion?: number) {
    const request = await this.assertOwnedRequest(userId, requestId);
    if (request.status !== RequestStatus.draft) throw new BadRequestException("Only a draft may be submitted.");
    if (expectedRowVersion !== undefined && request.rowVersion !== expectedRowVersion) throw new ConflictException("Draft changed concurrently; reload it before submitting.");
    return this.submissions.submitFirstTime(requestId, userId, expectedRowVersion);
  }

  async submit(userId: string, requestId: string, expectedRowVersion?: number, operationId?: string) {
    if (operationId) {
      const scope = await this.branchScopes.scopeFor(userId);
      await this.submissions.submitSavedCart(requestId, userId, expectedRowVersion, "draft", operationId, scope);
      return cartDetail(this.prisma, requestId, userId);
    }
    await this.submitDraft(userId, requestId, expectedRowVersion);
    return this.requestDetail(userId, requestId);
  }

  async resubmit(userId: string, requestId: string, expectedRowVersion?: number, operationId?: string) {
    if (operationId) {
      const scope = await this.branchScopes.scopeFor(userId);
      await this.submissions.submitSavedCart(requestId, userId, expectedRowVersion, "returned", operationId, scope);
      return cartDetail(this.prisma, requestId, userId);
    }
    const request = await this.assertOwnedRequest(userId, requestId);
    if (request.status !== RequestStatus.returned) throw new BadRequestException("Only a returned request may be resubmitted.");
    if (expectedRowVersion !== undefined && request.rowVersion !== expectedRowVersion) throw new ConflictException("Request changed concurrently; reload it before resubmitting.");
    await this.submissions.resubmitReturned(requestId, userId, expectedRowVersion);
    return this.requestDetail(userId, requestId);
  }

  private lineDto(line: RequestLineWithDisplay) {
    return { id: line.id, branchItemId: line.branchItemIdSnapshot, itemId: line.itemIdSnapshot, itemUnitId: line.itemUnitIdSnapshot, item: this.localized(line.itemSnapshot), sku: line.itemSnapshot.sku, unit: { code: line.itemUnitSnapshot.unit.code, nameAr: line.itemUnitSnapshot.unit.nameAr, nameEn: line.itemUnitSnapshot.unit.nameEn ?? line.itemUnitSnapshot.unit.nameAr }, requestedQuantity: line.requestedQuantity.toString(), lineStatus: line.lineStatus, addedAfterFirstSubmission: line.addedAfterFirstSubmission };
  }

  private async detailInTransaction(tx: Tx, requestId: string) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: requestId }, include: { branch: true, items: { include: { itemSnapshot: true, itemUnitSnapshot: { include: { unit: true } } }, orderBy: { id: "asc" } } } });
    const decision = request.status === RequestStatus.returned || request.status === RequestStatus.rejected
      ? await tx.requestApproval.findFirst({
          where: { requestId, decision: request.status },
          orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
          select: { comment: true },
        })
      : null;
    return { decisionReason: decision?.comment ?? null, id: request.id, requestNumber: request.requestNumber, branch: { id: request.branch.id, code: request.branch.code, nameAr: request.branch.nameAr, nameEn: request.branch.nameEn, nameUr: request.branch.nameUr }, status: request.status, rowVersion: request.rowVersion, submittedAt: request.submittedAt, items: request.items.map((line) => this.lineDto(line)) };
  }

  async requestDetail(userId: string, requestId: string) {
    await this.assertOwnedRequest(userId, requestId);
    return this.readDetail(requestId);
  }

  private readDetail(requestId: string) {
    return this.prisma.$transaction((tx) => this.detailInTransaction(tx, requestId), { maxWait: 10_000, timeout: 60_000 });
  }

  async myRequests(userId: string, input: ListInput) {
    const scope = await this.branchScopes.scopeFor(userId);
    const where = { createdByUserId: userId, ...(input.search && { OR: [{ requestNumber: { contains: input.search } }, { branch: { nameAr: { contains: input.search } } }, { branch: { nameEn: { contains: input.search } } }, { branch: { nameUr: { contains: input.search } } }, { branch: { code: { contains: input.search } } }] }), ...(scope.isSystemAdmin ? {} : { branchId: { in: scope.branchIds } }) };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.requestRecord.count({ where }),
      this.prisma.requestRecord.findMany({ where, include: { branch: true, _count: { select: { items: { where: { lineStatus: "active" } } } } }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], skip: (input.page - 1) * input.pageSize, take: input.pageSize }),
    ]);
    return { page: input.page, pageSize: input.pageSize, total, data: rows.map((row) => ({ id: row.id, requestNumber: row.requestNumber, branch: { id: row.branch.id, code: row.branch.code, nameAr: row.branch.nameAr, nameEn: row.branch.nameEn, nameUr: row.branch.nameUr }, status: row.status, submittedAt: row.submittedAt, activeLineCount: row._count.items, rowVersion: row.rowVersion })) };
  }
}
