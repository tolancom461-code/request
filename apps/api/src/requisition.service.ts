import { popularLinks, readBranchPos, requestableItem, visibleLinks } from "./branch-pos.js";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, RecordStatus, RequestStatus } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";
import { BranchScopeService } from "./security.js";
import { ItemSupplierService } from "./item-supplier.service.js";
import { RequestLinePreparationService } from "./request-line-preparation.service.js";
import { RequestSubmissionService } from "./request-submission.service.js";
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

  async catalogItems(userId: string, branchId: string, categoryId: string | undefined, input: ListInput) {
    await this.assertBranch(userId, branchId);
    const where = this.catalogWhere(branchId, categoryId, input.search);
    const popular = input.popular ? await popularLinks(this.prisma, branchId) : null;
    if (popular) where.id = { in: popular };
    const offset = (input.page - 1) * input.pageSize;
    const [total, pageRows] = await this.prisma.$transaction([
      this.prisma.branchItem.count({ where }),
      this.prisma.branchItem.findMany({
        where, orderBy: [{ item: { sku: "asc" } }, { id: "asc" }],
        skip: popular ? 0 : offset, take: popular ? 15 : input.pageSize,
        include: { item: { include: { itemUnits: { where: { status: "active" }, include: { unit: true } } } } },
      }),
    ]);
    const ordered = popular
      ? pageRows.sort((a, b) => popular.indexOf(a.id) - popular.indexOf(b.id)).slice(offset, offset + input.pageSize)
      : pageRows;
    const data = await Promise.all(ordered.map(async (row) => {
      const baseUnit = row.item.itemUnits.find((entry) => entry.isBaseUnit) ?? row.item.itemUnits[0];
      return {
        branchItemId: row.id,
        sku: row.item.sku,
        barcode: row.item.barcode,
        imageAvailable: Boolean(row.item.imageObjectKey),
        imageUrl: row.item.imageObjectKey ? await this.storage.signedItemImageUrl(row.item.imageObjectKey) : null,
        categoryId: row.item.categoryId,
        baseUnit: baseUnit ? {
          code: baseUnit.unit.code,
          nameAr: baseUnit.unit.nameAr,
          nameEn: baseUnit.unit.nameEn ?? baseUnit.unit.nameAr,
        } : null,
        ...this.localized(row.item),
      };
    }));
    return { page: input.page, pageSize: input.pageSize, total, data };
  }

  async units(userId: string, branchItemId: string) {
    const row = await this.prisma.branchItem.findUnique({ include: { item: { include: { itemUnits: { where: { status: RecordStatus.active }, include: { unit: true } } } } }, where: { id: branchItemId } });
    if (!row) throw new NotFoundException("Catalog item was not found.");
    await this.assertBranch(userId, row.branchId);
    if (row.status !== RecordStatus.active || row.item.status !== RecordStatus.active || row.item.deletedAt || !await this.suppliers.resolveForBranchItem(this.prisma as unknown as Tx, row.id)) throw new BadRequestException("Catalog item is not requestable.");
    return row.item.itemUnits.map((entry) => ({ id: entry.id, code: entry.unit.code, nameAr: entry.unit.nameAr, nameEn: entry.unit.nameEn ?? entry.unit.nameAr, isBaseUnit: entry.isBaseUnit }));
  }

  async createDraft(userId: string, branchId: string, firstLine?: Omit<CartInput, "expectedRowVersion">) {
    await this.assertBranch(userId, branchId);
    const { requestId, firstLineSaved } = await this.numbering.transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const existing = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM requests
        WHERE branch_id = ${branchId} AND created_by_user_id = ${userId} AND status = 'draft'
        ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`;
      // A resumed cart must still use optimistic locking on its existing lines.
      if (existing[0]) return { requestId: existing[0].id, firstLineSaved: false };
      const requestNumber = await this.numbering.next(tx, "requisition");
      const request = await tx.requestRecord.create({ data: { requestNumber, branchId, createdByUserId: userId, status: RequestStatus.draft } });
      await tx.auditLog.create({ data: { actorType: "user", actorUserId: userId, entityType: "request", entityId: request.id, action: "draft_created", afterData: { branchId } } });
      if (firstLine) {
        await this.lines.upsertDraftLineInTransaction(tx, { ...firstLine, actorUserId: userId, requestId: request.id });
      }
      return { requestId: request.id, firstLineSaved: Boolean(firstLine) };
    });
    // A locking read can observe a newer draft than TiDB's transaction snapshot.
    // Read its details after commit, also releasing the numbering lock sooner.
    const detail = await this.prisma.$transaction(tx => this.detailInTransaction(tx, requestId), { maxWait: 10_000, timeout: 60_000 });
    return firstLine ? { ...detail, firstLineSaved } : detail;
  }

  private async lockRequest(tx: Tx, requestId: string, expectedRowVersion?: number) {
    await tx.$executeRaw`SELECT id FROM requests WHERE id = ${requestId} FOR UPDATE`;
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: requestId } });
    if (expectedRowVersion !== undefined && request.rowVersion !== expectedRowVersion) throw new ConflictException("Draft changed concurrently; reload it before editing.");
    return request;
  }

  private async bumpDraftVersion(tx: Tx, requestId: string, expectedRowVersion?: number) {
    const request = await this.lockRequest(tx, requestId, expectedRowVersion);
    await this.bumpLockedRequestVersion(tx, request);
  }

  private async bumpLockedRequestVersion(tx: Tx, request: { id: string; rowVersion: number }) {
    const updated = await tx.requestRecord.updateMany({ where: { id: request.id, rowVersion: request.rowVersion }, data: { rowVersion: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictException("Draft changed concurrently; reload it before editing.");
  }

  async addOrUpdateLine(userId: string, requestId: string, input: CartInput) {
    const request = await this.assertOwnedRequest(userId, requestId);
    if (request.status !== RequestStatus.draft) throw new BadRequestException("Only a draft may be edited here.");
    return this.prisma.$transaction(async (tx) => {
      await this.bumpDraftVersion(tx, requestId, input.expectedRowVersion);
      const result = await this.lines.upsertDraftLineInTransaction(tx, { requestId, actorUserId: userId, branchItemId: input.branchItemId, itemUnitId: input.itemUnitId, requestedQuantity: input.requestedQuantity });
      return { ...(await this.detailInTransaction(tx, requestId)), lastMutation: result.created ? "created" : "updated" };
    }, { maxWait: 10_000, timeout: 60_000 });
  }

  async editLine(userId: string, requestId: string, requestItemId: string, input: CartInput) {
    await this.assertOwnedRequest(userId, requestId);
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockRequest(tx, requestId, input.expectedRowVersion);
      if (locked.status === RequestStatus.draft) {
        await this.lines.updateDraftLineInTransaction(tx, { requestId, requestItemId, actorUserId: userId, branchItemId: input.branchItemId, itemUnitId: input.itemUnitId, requestedQuantity: input.requestedQuantity });
      } else if (locked.status === RequestStatus.returned && locked.submittedAt) {
        await this.lines.changeReturnedLineInTransaction(tx, { requestId, requestItemId, actorUserId: userId, branchItemId: input.branchItemId, itemUnitId: input.itemUnitId, requestedQuantity: input.requestedQuantity });
      } else throw new BadRequestException("Request lines are read-only in the current status.");
      await this.bumpLockedRequestVersion(tx, locked);
      return this.detailInTransaction(tx, requestId);
    }, { maxWait: 10_000, timeout: 60_000 });
  }

  async removeLine(userId: string, requestId: string, requestItemId: string, expectedRowVersion?: number) {
    const request = await this.assertOwnedRequest(userId, requestId);
    if (request.status !== RequestStatus.draft && request.status !== RequestStatus.returned) throw new BadRequestException("Request lines are read-only in the current status.");
    return this.prisma.$transaction(async (tx) => {
      await this.bumpDraftVersion(tx, requestId, expectedRowVersion);
      await this.lines.excludeLineInTransaction(tx, { requestId, requestItemId, actorUserId: userId });
      return this.detailInTransaction(tx, requestId);
    }, { maxWait: 10_000, timeout: 60_000 });
  }

  async addReturnedLine(userId: string, requestId: string, input: CartInput) {
    await this.assertOwnedRequest(userId, requestId);
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockRequest(tx, requestId, input.expectedRowVersion);
      if (locked.status !== RequestStatus.returned || !locked.submittedAt) throw new BadRequestException("Only a returned request may add a new line.");
      const existing = await tx.requestItem.findMany({ where: { requestId, branchItemIdSnapshot: input.branchItemId, lineStatus: "active" } });
      if (existing.length > 1) throw new ConflictException("Returned request has duplicate active item lines.");
      if (existing[0]) {
        await this.lines.changeReturnedLineInTransaction(tx, { requestId, requestItemId: existing[0].id, actorUserId: userId, branchItemId: input.branchItemId, itemUnitId: input.itemUnitId, requestedQuantity: input.requestedQuantity });
      } else await this.lines.addReturnedLineInTransaction(tx, { requestId, actorUserId: userId, branchItemId: input.branchItemId, itemUnitId: input.itemUnitId, requestedQuantity: input.requestedQuantity });
      await this.bumpLockedRequestVersion(tx, locked);
      return this.detailInTransaction(tx, requestId);
    }, { maxWait: 10_000, timeout: 60_000 });
  }

  async submitDraft(userId: string, requestId: string, expectedRowVersion?: number) {
    const request = await this.assertOwnedRequest(userId, requestId);
    if (request.status !== RequestStatus.draft) throw new BadRequestException("Only a draft may be submitted.");
    if (expectedRowVersion !== undefined && request.rowVersion !== expectedRowVersion) throw new ConflictException("Draft changed concurrently; reload it before submitting.");
    return this.submissions.submitFirstTime(requestId, userId);
  }

  async submit(userId: string, requestId: string, expectedRowVersion?: number) {
    await this.submitDraft(userId, requestId, expectedRowVersion);
    return this.requestDetail(userId, requestId);
  }

  async resubmit(userId: string, requestId: string, expectedRowVersion?: number) {
    const request = await this.assertOwnedRequest(userId, requestId);
    if (request.status !== RequestStatus.returned) throw new BadRequestException("Only a returned request may be resubmitted.");
    if (expectedRowVersion !== undefined && request.rowVersion !== expectedRowVersion) throw new ConflictException("Request changed concurrently; reload it before resubmitting.");
    await this.submissions.resubmitReturned(requestId, userId);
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
