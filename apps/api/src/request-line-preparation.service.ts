import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { Prisma, RequestStatus } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { PrismaService } from "./prisma.service.js";
import { ItemSupplierService } from "./item-supplier.service.js";

type Transaction = Prisma.TransactionClient;
type SnapshotInput = { branchItemId: string; itemUnitId: string; requestedQuantity: Decimal.Value };

@Injectable()
export class RequestLinePreparationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(ItemSupplierService) private readonly suppliers: ItemSupplierService = new ItemSupplierService(prisma)) {}

  private async resolveSnapshot(tx: Transaction, requestId: string, input: SnapshotInput, knownBranchId?: string) {
    const branchId = knownBranchId ?? (await tx.requestRecord.findUniqueOrThrow({
      where: { id: requestId }, select: { branchId: true },
    })).branchId;
    const resolve = await this.snapshotResolver(tx, branchId, [input]);
    return resolve(input);
  }

  // Load only the links and units needed for this transaction, never product images.
  async snapshotResolver(tx: Transaction, branchId: string, inputs: SnapshotInput[]) {
    const selections = await this.suppliers.resolveCartInputs(tx,
      [...new Set(inputs.map(x => x.branchItemId))], [...new Set(inputs.map(x => x.itemUnitId))], branchId);
    return this.resolver(selections);
  }

  private resolver({ links, units: byId }: Awaited<ReturnType<ItemSupplierService["resolveCartInputs"]>>) {
    return (input: SnapshotInput) => {
      const requestedQuantity = new Decimal(input.requestedQuantity);
      if (!requestedQuantity.isFinite() || requestedQuantity.lte(0) || requestedQuantity.gte("1e12") || requestedQuantity.decimalPlaces() > 6) {
        throw new BadRequestException("Enter a positive quantity with up to 12 whole digits and 6 decimal places.");
      }
      const supplierSelection = links.get(input.branchItemId);
      if (!supplierSelection) throw new BadRequestException("Item or supplier is not active for this branch.");
      const itemUnit = byId.get(input.itemUnitId);
      if (!itemUnit || itemUnit.itemId !== supplierSelection.itemId) throw new BadRequestException("The selected unit is not active for this item.");
      const baseQuantitySnapshot = requestedQuantity.mul(itemUnit.conversionFactorToBase).toDecimalPlaces(6);
      if (baseQuantitySnapshot.lte(0) || baseQuantitySnapshot.gte("1e12")) {
        throw new BadRequestException("Quantity in the base unit is outside the supported range.");
      }
      return {
        requestedQuantity,
        branchItemIdSnapshot: input.branchItemId,
        itemIdSnapshot: supplierSelection.itemId,
        itemUnitIdSnapshot: input.itemUnitId,
        supplierIdSnapshot: supplierSelection.supplierId,
        supplierCodeSnapshot: supplierSelection.supplier.supplierCode,
        supplierNameSnapshot: supplierSelection.supplier.supplierName,
        conversionFactorSnapshot: itemUnit.conversionFactorToBase,
        baseQuantitySnapshot,
      };
    };
  }

  async prepareSnapshotInTransaction(tx: Transaction, requestId: string, input: SnapshotInput) {
    return this.resolveSnapshot(tx, requestId, input);
  }

  async upsertDraftLineInTransaction(tx: Transaction, input: SnapshotInput & { requestId: string; actorUserId: string }) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
    if (request.status !== RequestStatus.draft || request.submittedAt) throw new BadRequestException("Only a first-submission draft may be edited.");
    const existing = await tx.requestItem.findMany({ where: { requestId: input.requestId, branchItemIdSnapshot: input.branchItemId, lineStatus: "active" } });
    if (existing.length > 1) throw new ConflictException("Draft contains duplicate active lines for the same item.");
    const snapshot = await this.resolveSnapshot(tx, input.requestId, input, request.branchId);
    if (existing[0]) {
      const updated = await tx.requestItem.update({ where: { id: existing[0].id }, data: snapshot });
      await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: updated.id, action: "draft_line_updated", beforeData: { requestedQuantity: existing[0].requestedQuantity.toString(), itemUnitId: existing[0].itemUnitIdSnapshot }, afterData: { requestedQuantity: updated.requestedQuantity.toString(), itemUnitId: updated.itemUnitIdSnapshot } } });
      return { line: updated, created: false };
    }
    const created = await tx.requestItem.create({ data: { requestId: input.requestId, ...snapshot } });
    await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: created.id, action: "draft_line_added", afterData: { requestedQuantity: created.requestedQuantity.toString(), itemUnitId: created.itemUnitIdSnapshot } } });
    return { line: created, created: true };
  }

  async updateDraftLineInTransaction(tx: Transaction, input: SnapshotInput & { requestId: string; requestItemId: string; actorUserId: string }) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
    if (request.status !== RequestStatus.draft || request.submittedAt) throw new BadRequestException("Only a first-submission draft may be edited.");
    const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
    if (!line) throw new BadRequestException("Active request line was not found.");
    const snapshot = await this.resolveSnapshot(tx, input.requestId, input, request.branchId);
    const updated = await tx.requestItem.update({ where: { id: line.id }, data: snapshot });
    await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: line.id, action: "draft_line_updated", beforeData: { requestedQuantity: line.requestedQuantity.toString(), itemUnitId: line.itemUnitIdSnapshot }, afterData: { requestedQuantity: updated.requestedQuantity.toString(), itemUnitId: updated.itemUnitIdSnapshot } } });
    return updated;
  }

  async excludeLineInTransaction(tx: Transaction, input: { requestId: string; requestItemId: string; actorUserId: string; removalReason?: string }) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
    if (request.status !== RequestStatus.draft && (request.status !== RequestStatus.returned || !request.submittedAt)) throw new BadRequestException("Only draft or returned request lines may be excluded.");
    const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
    if (!line) throw new BadRequestException("Active request line was not found.");
    const removalReason = input.removalReason ?? (request.submittedAt ? "returned_request_line_removed" : "removed_before_first_submission");
    const updated = await tx.requestItem.update({ where: { id: line.id }, data: { lineStatus: "excluded", removedByUserId: input.actorUserId, removedAt: new Date(), removalReason } });
    await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: line.id, action: "request_line_excluded", beforeData: { lineStatus: "active" }, afterData: { lineStatus: "excluded", removalReason } } });
    return updated;
  }

  async createDraftLine(input: SnapshotInput & { requestId: string; actorUserId?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
      if (request.status !== RequestStatus.draft || request.submittedAt) {
        throw new BadRequestException("A draft line may be added only before first submission.");
      }
      // Draft values are provisional; authoritative values are refreshed at submission.
      const snapshot = await this.resolveSnapshot(tx, input.requestId, input, request.branchId);
      return tx.requestItem.create({ data: { requestId: input.requestId, ...snapshot } });
    });
  }

  async refreshAuthoritativeSnapshots(tx: Transaction, requestId: string, branchId: string) {
    const inputs = await this.suppliers.submissionInputs(tx, requestId, branchId);
    const activeLines = inputs.lines;
    if (!activeLines.length) throw new BadRequestException("A request requires at least one active line.");
    const resolve = this.resolver(inputs);
    const updates: Array<{ id: string; snapshot: ReturnType<typeof resolve> }> = [];
    const changes: Array<{ id: string; before: Record<string, string>; after: Record<string, string> }> = [];
    for (const line of activeLines) {
      const before = {
        itemIdSnapshot: line.itemIdSnapshot,
        requestedQuantity: line.requestedQuantity.toFixed(),
        branchItemIdSnapshot: line.branchItemIdSnapshot,
        itemUnitIdSnapshot: line.itemUnitIdSnapshot,
        supplierIdSnapshot: line.supplierIdSnapshot,
        supplierCodeSnapshot: line.supplierCodeSnapshot,
        supplierNameSnapshot: line.supplierNameSnapshot,
        conversionFactorSnapshot: line.conversionFactorSnapshot.toString(),
        baseQuantitySnapshot: line.baseQuantitySnapshot.toString(),
      };
      const snapshot = resolve({
        branchItemId: line.branchItemIdSnapshot,
        itemUnitId: line.itemUnitIdSnapshot,
        requestedQuantity: line.requestedQuantity,
      });
      if (line.itemIdSnapshot !== snapshot.itemIdSnapshot || line.supplierIdSnapshot !== snapshot.supplierIdSnapshot ||
          line.supplierCodeSnapshot !== snapshot.supplierCodeSnapshot || line.supplierNameSnapshot !== snapshot.supplierNameSnapshot ||
          !line.conversionFactorSnapshot.eq(snapshot.conversionFactorSnapshot) || !line.baseQuantitySnapshot.eq(snapshot.baseQuantitySnapshot)) {
        updates.push({ id: line.id, snapshot });
      }
      changes.push({
        id: line.id,
        before,
        after: {
          itemIdSnapshot: snapshot.itemIdSnapshot,
          requestedQuantity: snapshot.requestedQuantity.toFixed(),
          branchItemIdSnapshot: snapshot.branchItemIdSnapshot,
          itemUnitIdSnapshot: snapshot.itemUnitIdSnapshot,
          supplierIdSnapshot: snapshot.supplierIdSnapshot,
          supplierCodeSnapshot: snapshot.supplierCodeSnapshot,
          supplierNameSnapshot: snapshot.supplierNameSnapshot,
          conversionFactorSnapshot: snapshot.conversionFactorSnapshot.toString(),
          baseQuantitySnapshot: snapshot.baseQuantitySnapshot.toString(),
        },
      });
    }
    // Validate the entire cart before writing. Never overwrite quantities or selected
    // units from the client, and keep the number of bound parameters bounded.
    for (let offset = 0; offset < updates.length; offset += 100) {
      const batch = updates.slice(offset, offset + 100);
      const cases = (key: keyof ReturnType<typeof resolve>) => Prisma.sql`CASE id
        ${Prisma.join(batch.map(({ id, snapshot }) => Prisma.sql`WHEN ${id} THEN ${snapshot[key]}`), " ")} END`;
      const changed = await tx.$executeRaw`
        UPDATE request_items SET
          item_id_snapshot = ${cases("itemIdSnapshot")},
          supplier_id_snapshot = ${cases("supplierIdSnapshot")},
          supplier_code_snapshot = ${cases("supplierCodeSnapshot")},
          supplier_name_snapshot = ${cases("supplierNameSnapshot")},
          conversion_factor_snapshot = ${cases("conversionFactorSnapshot")},
          base_quantity_snapshot = ${cases("baseQuantitySnapshot")}
        WHERE request_id = ${requestId} AND line_status = 'active'
          AND id IN (${Prisma.join(batch.map(row => row.id))})`;
      if (changed !== batch.length) throw new ConflictException("Request lines changed during submission.");
    }
    return changes;
  }

  private async requireReturnedRequest(tx: Transaction, requestId: string) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: requestId } });
    if (request.status !== RequestStatus.returned || !request.submittedAt) {
      throw new BadRequestException("Only a previously submitted returned request may be edited.");
    }
    return request;
  }

  async changeReturnedLineInTransaction(tx: Transaction, input: SnapshotInput & { requestId: string; requestItemId: string; actorUserId: string }) {
    await this.requireReturnedRequest(tx, input.requestId);
    const quantity = new Decimal(input.requestedQuantity);
    if (quantity.lte(0)) throw new BadRequestException("Requested quantity must be positive.");
    const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
    if (!line) throw new BadRequestException("Active request line was not found.");
    if (input.branchItemId !== line.branchItemIdSnapshot) throw new BadRequestException("The selected item does not match the returned request line.");
    const validUnit = await tx.itemUnit.findFirst({ where: { id: input.itemUnitId, itemId: line.itemIdSnapshot, status: "active" } });
    if (!validUnit) throw new BadRequestException("The selected unit is not active for this item.");
    const updated = await tx.requestItem.update({
      where: { id: line.id },
      data: {
        requestedQuantity: quantity,
        itemUnitIdSnapshot: validUnit.id,
        conversionFactorSnapshot: validUnit.conversionFactorToBase,
        baseQuantitySnapshot: quantity.mul(validUnit.conversionFactorToBase),
      },
    });
    await tx.auditLog.create({
      data: {
        actorType: "user",
        actorUserId: input.actorUserId,
        entityType: "request_item",
        entityId: line.id,
        action: "returned_line_updated",
        beforeData: { requestedQuantity: line.requestedQuantity.toString(), itemUnitId: line.itemUnitIdSnapshot, conversionFactor: line.conversionFactorSnapshot.toString() },
        afterData: { requestedQuantity: quantity.toString(), itemUnitId: validUnit.id, conversionFactor: validUnit.conversionFactorToBase.toString() },
      },
    });
    return updated;
  }

  async changePendingLineInTransaction(tx: Transaction, input: { requestId: string; requestItemId: string; itemUnitId: string; requestedQuantity: Decimal.Value; actorUserId: string }) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
    if (request.status !== RequestStatus.pending_approval) throw new BadRequestException("Only pending request lines may be reviewed.");
    const quantity = new Decimal(input.requestedQuantity);
    if (quantity.lte(0)) throw new BadRequestException("Requested quantity must be positive.");
    const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
    if (!line) throw new BadRequestException("Active request line was not found.");
    const validUnit = await tx.itemUnit.findFirst({ where: { id: input.itemUnitId, itemId: line.itemIdSnapshot, status: "active" } });
    if (!validUnit) throw new BadRequestException("The selected unit is not active for this item.");
    const updated = await tx.requestItem.update({
      where: { id: line.id },
      data: {
        requestedQuantity: quantity,
        itemUnitIdSnapshot: validUnit.id,
        conversionFactorSnapshot: validUnit.conversionFactorToBase,
        baseQuantitySnapshot: quantity.mul(validUnit.conversionFactorToBase),
      },
    });
    await tx.auditLog.create({
      data: {
        actorType: "user",
        actorUserId: input.actorUserId,
        entityType: "request_item",
        entityId: line.id,
        action: "manager_pending_line_updated",
        beforeData: { requestedQuantity: line.requestedQuantity.toString(), itemUnitId: line.itemUnitIdSnapshot, conversionFactor: line.conversionFactorSnapshot.toString() },
        afterData: { requestedQuantity: quantity.toString(), itemUnitId: validUnit.id, conversionFactor: validUnit.conversionFactorToBase.toString() },
      },
    });
    return updated;
  }

  async excludePendingLineInTransaction(tx: Transaction, input: { requestId: string; requestItemId: string; actorUserId: string; removalReason: string }) {
    const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
    if (request.status !== RequestStatus.pending_approval) throw new BadRequestException("Only pending request lines may be excluded.");
    const removalReason = input.removalReason.trim();
    if (!removalReason) throw new BadRequestException("A line exclusion reason is required.");
    const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
    if (!line) throw new BadRequestException("Active request line was not found.");
    const removedAt = new Date();
    const updated = await tx.requestItem.update({ where: { id: line.id }, data: { lineStatus: "excluded", removedByUserId: input.actorUserId, removedAt, removalReason } });
    await tx.auditLog.create({
      data: {
        actorType: "user",
        actorUserId: input.actorUserId,
        entityType: "request_item",
        entityId: line.id,
        action: "manager_pending_line_excluded",
        beforeData: { lineStatus: line.lineStatus, requestedQuantity: line.requestedQuantity.toString(), itemUnitId: line.itemUnitIdSnapshot },
        afterData: { lineStatus: "excluded", removedAt: removedAt.toISOString(), removalReason },
      },
    });
    return updated;
  }

  // Legacy helper retained for accepted Phase 2A service-level callers. The P-005-C1 HTTP
  // mutation path deliberately does not call it: RequisitionService passes its locked Tx
  // to changeReturnedLineInTransaction so quantity and unit are one business mutation.
  async changeReturnedLineQuantity(input: { requestId: string; requestItemId: string; requestedQuantity: Decimal.Value; actorUserId: string }) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireReturnedRequest(tx, input.requestId);
      const quantity = new Decimal(input.requestedQuantity);
      if (quantity.lte(0)) throw new BadRequestException("Requested quantity must be positive.");
      const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
      if (!line) throw new BadRequestException("Active request line was not found.");
      const updated = await tx.requestItem.update({ where: { id: line.id }, data: { requestedQuantity: quantity } });
      await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: line.id, action: "returned_line_quantity_changed", beforeData: { requestedQuantity: line.requestedQuantity.toString() }, afterData: { requestedQuantity: quantity.toString() } } });
      return updated;
    });
  }

  // Legacy helper retained for accepted Phase 2A service-level callers; see the note above.
  async changeReturnedLineUnit(input: { requestId: string; requestItemId: string; itemUnitId: string; actorUserId: string }) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireReturnedRequest(tx, input.requestId);
      const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
      if (!line) throw new BadRequestException("Active request line was not found.");
      const validUnit = await tx.itemUnit.findFirst({ where: { id: input.itemUnitId, itemId: line.itemIdSnapshot, status: "active" } });
      if (!validUnit) throw new BadRequestException("The selected unit is not active for this item.");
      const updated = await tx.requestItem.update({ where: { id: line.id }, data: { itemUnitIdSnapshot: validUnit.id } });
      await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: line.id, action: "returned_line_unit_changed", beforeData: { itemUnitId: line.itemUnitIdSnapshot }, afterData: { itemUnitId: validUnit.id } } });
      return updated;
    });
  }

  async excludeLine(input: { requestId: string; requestItemId: string; actorUserId: string; removalReason?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: input.requestId } });
      if (request.status !== RequestStatus.draft && (request.status !== RequestStatus.returned || !request.submittedAt)) {
        throw new BadRequestException("Only draft or returned request lines may be excluded.");
      }
      const line = await tx.requestItem.findFirst({ where: { id: input.requestItemId, requestId: input.requestId, lineStatus: "active" } });
      if (!line) throw new BadRequestException("Active request line was not found.");
      const removalReason = input.removalReason ?? (request.submittedAt ? "returned_request_line_removed" : "removed_before_first_submission");
      const updated = await tx.requestItem.update({ where: { id: line.id }, data: { lineStatus: "excluded", removedByUserId: input.actorUserId, removedAt: new Date(), removalReason } });
      await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: line.id, action: "request_line_excluded", beforeData: { lineStatus: "active" }, afterData: { lineStatus: "excluded", removalReason } } });
      return updated;
    });
  }

  async addReturnedLineInTransaction(tx: Transaction, input: SnapshotInput & { requestId: string; actorUserId: string }) {
    const request = await this.requireReturnedRequest(tx, input.requestId);
    const snapshot = await this.resolveSnapshot(tx, input.requestId, input, request.branchId);
    const created = await tx.requestItem.create({ data: { requestId: input.requestId, ...snapshot, addedAfterFirstSubmission: true, addedByUserId: input.actorUserId, addedAt: new Date() } });
    await tx.auditLog.create({ data: { actorType: "user", actorUserId: input.actorUserId, entityType: "request_item", entityId: created.id, action: "returned_line_added", afterData: { addedAfterFirstSubmission: true, requestedQuantity: snapshot.requestedQuantity.toString() } } });
    return created;
  }

  // Legacy root transaction wrapper; the P-005-C1 HTTP path uses addReturnedLineInTransaction.
  async addReturnedLine(input: SnapshotInput & { requestId: string; actorUserId: string }) {
    return this.prisma.$transaction((tx) => this.addReturnedLineInTransaction(tx, input));
  }
}
