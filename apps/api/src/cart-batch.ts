import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { Prisma, RequestStatus } from "@prisma/client";
import { cartReceipt } from "./cart-receipt.js";
import type { RequestLinePreparationService } from "./request-line-preparation.service.js";

type Change = { key: string; branchItemId: string } & (
  | { kind: "add" | "edit"; itemUnitId: string; requestedQuantity: string | number }
  | { kind: "remove" }
);
export type CartBatch = { expectedRowVersion: number; status: "draft" | "returned"; commands: Change[] };
type Locked = { branchId: string; rowVersion: number; status: RequestStatus; submittedAt: Date | null };
const conflict = () => new ConflictException("Cart changed. Reload it before editing.");

// Use the same payload and operation key as the individual endpoints. A reply
// can be lost and the next attempt may have more changes, or run in the PWA.
function receipt(actor: string, requestId: string, op: Change, expectedRowVersion: number, returned: boolean, lineId: string) {
  const input = op.kind !== "remove" && {
    branchItemId: op.branchItemId, itemUnitId: op.itemUnitId, requestedQuantity: op.requestedQuantity, expectedRowVersion,
  };
  const command = op.kind === "remove" ? { kind: "remove", lineId, expectedRowVersion }
    : op.kind === "edit" ? { kind: "edit", lineId, input }
    : { kind: returned ? "returned" : "add", input };
  return cartReceipt(actor, op.key, { requestId, command });
}

export async function saveCartBatch(tx: Prisma.TransactionClient, service: RequestLinePreparationService,
  actor: string, requestId: string, request: Locked, batch: CartBatch) {
  const { commands, expectedRowVersion: start } = batch;
  const returned = batch.status === "returned";
  const version = Number(request.rowVersion);
  if (new Set(commands.map(op => op.key)).size !== commands.length) throw new BadRequestException("Duplicate cart operation.");
  if (version !== start) {
    if (version < start + commands.length) throw conflict();
    const ids = commands.map(op => cartReceipt(actor, op.key, null).id);
    const rows = await tx.auditLog.findMany({
      where: { id: { in: ids }, entityId: requestId },
      select: { id: true, action: true, actorUserId: true, afterData: true },
    });
    const byId = new Map(rows.map(row => [row.id, row]));
    return commands.map((op, i) => {
      const row = byId.get(ids[i]!);
      const lineId = (row?.afterData as { lineId?: string } | null)?.lineId;
      if (!row || !lineId) throw conflict();
      const saved = receipt(actor, requestId, op, start + i, returned, lineId).verify(row);
      if (saved?.rowVersion !== start + i + 1 || saved.requestId !== requestId) throw conflict();
      return { key: op.key, changedLineId: lineId };
    });
  }
  if (request.status !== batch.status || returned !== !!request.submittedAt) throw conflict();
  const active = await tx.requestItem.findMany({
    where: { requestId, lineStatus: "active", branchItemIdSnapshot: { in: commands.map(op => op.branchItemId) } },
  });
  const resolve = await service.snapshotResolver(tx, request.branchId, commands.flatMap(op => op.kind === "remove" ? [] : [op]));
  type Snapshot = ReturnType<typeof resolve>;
  type Line = Snapshot & { id: string };
  const current = new Map<string, Line>(active.map(line => [line.branchItemIdSnapshot, line]));
  if (current.size !== active.length) throw conflict();
  const created = new Map<string, Line>();
  const updates = new Map<string, Snapshot>();
  const removed = new Set<string>();
  const audits: Prisma.AuditLogCreateManyInput[] = [];
  const now = new Date();
  const removalReason = returned ? "returned_request_line_removed" : "removed_before_first_submission";
  const values = (s: Snapshot) => ({
    requestedQuantity: s.requestedQuantity.toString(), itemUnitId: s.itemUnitIdSnapshot,
    ...(returned && { conversionFactor: s.conversionFactorSnapshot.toString() }),
  });
  // Apply the original sequence in memory, including remove followed by re-add.
  // Persist final line values once and keep every individual audit and receipt.
  const results = commands.map((op, i) => {
    const old = current.get(op.branchItemId);
    if (!old && op.kind !== "add") throw conflict();
    const id = old?.id ?? randomUUID();
    const audit = { entityType: "request_item", entityId: id, actorType: "user", actorUserId: actor } as const;
    if (op.kind === "remove") {
      current.delete(op.branchItemId);
      removed.add(id);
      audits.push({ ...audit, action: "request_line_excluded", beforeData: { lineStatus: "active" },
        afterData: { lineStatus: "excluded", removalReason } });
    } else {
      const next = resolve(op);
      if (old && returned) {
        if (old.itemIdSnapshot !== next.itemIdSnapshot) throw conflict();
        // Returned lines retain the earlier supplier until resubmission.
        next.supplierIdSnapshot = old.supplierIdSnapshot;
        next.supplierCodeSnapshot = old.supplierCodeSnapshot;
        next.supplierNameSnapshot = old.supplierNameSnapshot;
      }
      const line = { ...next, id };
      current.set(op.branchItemId, line);
      if (!old || created.has(id)) created.set(id, line);
      else updates.set(id, next);
      audits.push({
        ...audit, action: (returned ? "returned" : "draft") + (old ? "_line_updated" : "_line_added"),
        ...(old && { beforeData: values(old) }),
        afterData: !old && returned ? { addedAfterFirstSubmission: true, requestedQuantity: next.requestedQuantity.toString() } : values(next),
      });
    }
    audits.push(receipt(actor, requestId, op, start + i, returned, id).record({
      requestId, rowVersion: start + i + 1, lineId: id, firstLineSaved: false,
    }));
    return { key: op.key, changedLineId: id };
  });
  const claimed = await tx.requestRecord.updateMany({
    where: { id: requestId, rowVersion: start, status: batch.status },
    data: { rowVersion: { increment: commands.length } },
  });
  if (claimed.count !== 1) throw conflict();
  if (created.size) await tx.requestItem.createMany({
    data: [...created.values()].map(line => ({ ...line, requestId,
      ...(returned && { addedAfterFirstSubmission: true, addedByUserId: actor, addedAt: now }),
    })),
  });
  for (const [id, data] of updates) await tx.requestItem.update({ where: { id }, data });
  if (removed.size) {
    const result = await tx.requestItem.updateMany({
      where: { requestId, id: { in: [...removed] }, lineStatus: "active" },
      data: { lineStatus: "excluded", removedByUserId: actor, removedAt: now, removalReason },
    });
    if (result.count !== removed.size) throw conflict();
  }
  await tx.auditLog.createMany({ data: audits });
  return results;
}
