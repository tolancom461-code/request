import { captureRequestQuantities } from "./quantity-summaries.js";
import { measuredTransaction, timed } from "./operation-timing.js";
import { cartReceipt } from "./cart-receipt.js";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { BranchScope } from "./security.js";
import { ActorType, Prisma, RequestStatus } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";
import { RequestLinePreparationService } from "./request-line-preparation.service.js";
import { NotificationService } from "./notification.service.js";

type Transaction = Prisma.TransactionClient;
type CartHeader = {
  id: string; requestNumber: string; branchId: string; createdByUserId: string;
  status: RequestStatus; submittedAt: Date | null; rowVersion: number;
  code: string; nameAr: string; nameEn: string; nameUr: string | null;
  receiptId: string | null; action: string; actorUserId: string | null; afterData: Prisma.JsonValue;
};

// A single read inside the transaction checks ownership and loads both the
// notification header and the replay receipt, including on a lost response.
async function cartHeader(tx: Transaction, requestId: string, actor: string, scope: BranchScope,
  receipt: ReturnType<typeof cartReceipt>) {
  const [row] = await tx.$queryRaw<CartHeader[]>`
    SELECT r.id, r.request_number AS requestNumber, r.branch_id AS branchId,
           r.created_by_user_id AS createdByUserId, r.status, r.submitted_at AS submittedAt,
           r.row_version AS rowVersion, b.code, b.name_ar AS nameAr, b.name_en AS nameEn, b.name_ur AS nameUr,
           a.id AS receiptId, a.action, a.actor_user_id AS actorUserId, a.after_data AS afterData
    FROM requests r JOIN branches b ON b.id = r.branch_id
    LEFT JOIN audit_logs a ON a.id = ${receipt.id}
    WHERE r.id = ${requestId} AND r.created_by_user_id = ${actor}`;
  if (!row) throw new NotFoundException("Request was not found.");
  if (!scope.isSystemAdmin && !scope.branchIds.includes(row.branchId))
    throw new ForbiddenException("The user is not authorized for this branch.");
  const { id, requestNumber, branchId, createdByUserId, status, submittedAt, code, nameAr, nameEn, nameUr } = row;
  return {
    replay: !!receipt.verify(row.receiptId ? row : null),
    request: { id, requestNumber, branchId, createdByUserId, status, submittedAt, rowVersion: Number(row.rowVersion),
      branch: { id: branchId, code, nameAr, nameEn, nameUr } },
  };
}

@Injectable()
export class RequestSubmissionService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(RequestLinePreparationService) private readonly lines: RequestLinePreparationService, @Optional() @Inject(NotificationService) private readonly notifications?: NotificationService) {}

  private async transition(tx: Transaction, input: { cart?: { operationId: string; scope: BranchScope }; requestId: string; actorUserId: string; expectedStatus: RequestStatus; expectedRowVersion?: number; action: string; preserveSubmittedAt: boolean }) {
    const { cart, requestId, action, expectedRowVersion, actorUserId } = input;
    if (cart && expectedRowVersion === undefined) throw new BadRequestException("Missing cart version.");
    const receipt = cart ? cartReceipt(actorUserId, cart.operationId, { requestId, action, expectedRowVersion }) : null;
    const header = cart && receipt ? await cartHeader(tx, requestId, actorUserId, cart.scope, receipt) : null;
    if (header?.replay) return header.request;
    const request = header?.request ?? await tx.requestRecord.findUnique({
      where: { id: input.requestId },
      include: { branch: { select: { id: true, code: true, nameAr: true, nameEn: true, nameUr: true } } },
    });
    if (!request || request.status !== input.expectedStatus || (input.preserveSubmittedAt && !request.submittedAt) || (!input.preserveSubmittedAt && request.submittedAt)) {
      throw new BadRequestException("Request is not eligible for this submission transition.");
    }
    if (input.expectedRowVersion !== undefined && input.expectedRowVersion !== request.rowVersion) {
      throw new ConflictException("Request changed before submission.");
    }
    const snapshotChanges = await this.lines.refreshAuthoritativeSnapshots(tx, input.requestId, request.branchId);
    const occurredAt = new Date();
    const claimed = await tx.requestRecord.updateMany({
      where: { id: request.id, status: input.expectedStatus, rowVersion: request.rowVersion, submittedAt: input.preserveSubmittedAt ? { not: null } : null },
      data: input.preserveSubmittedAt ? { status: RequestStatus.pending_approval, rowVersion: { increment: 1 } } : { status: RequestStatus.pending_approval, submittedAt: occurredAt, rowVersion: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new ConflictException("Request submission was changed concurrently; retry with fresh state.");
    await tx.requestStatusHistory.createMany({ data: [{
      requestId, actorType: ActorType.user, actorUserId, fromStatus: input.expectedStatus,
      toStatus: RequestStatus.pending_approval, occurredAt,
    }] });
    const submittedAt = request.submittedAt ?? occurredAt;
    const audits: Prisma.AuditLogCreateManyInput[] = [{
      actorType: ActorType.user, actorUserId, entityType: "request", entityId: requestId, action, occurredAt,
      beforeData: { status: input.expectedStatus, submittedAt: request.submittedAt?.toISOString() ?? null,
        snapshots: snapshotChanges.map(change => ({ id: change.id, snapshot: change.before })) },
      afterData: { status: RequestStatus.pending_approval, submittedAt: submittedAt.toISOString(),
        branchId: request.branchId, submissionVersion: request.rowVersion + 1, submittedOnThisAttempt: occurredAt.toISOString(),
        snapshots: snapshotChanges.map(change => ({ id: change.id, snapshot: change.after })) },
    }];
    if (receipt) audits.push(receipt.record({ requestId, rowVersion: request.rowVersion + 1, lineId: null, firstLineSaved: false }));
    await tx.auditLog.createMany({ data: audits });
    await captureRequestQuantities(tx, "requested", requestId, occurredAt, input.preserveSubmittedAt);
    await this.notifications?.pendingApprovalInTransaction(tx, request, occurredAt);
    if (receipt) return { ...request, submittedAt, status: RequestStatus.pending_approval, rowVersion: request.rowVersion + 1 };
    return tx.requestRecord.findUniqueOrThrow({ where: { id: request.id } });
  }

  submitCartInTransaction(tx: Transaction, requestId: string, actorUserId: string, expectedRowVersion: number | undefined,
    expectedStatus: "draft" | "returned", operationId: string, scope: BranchScope) {
    const returned = expectedStatus === "returned";
    return this.transition(tx, { requestId, actorUserId, expectedRowVersion, expectedStatus, cart: { operationId, scope },
      action: returned ? "returned_request_resubmitted" : "first_submitted", preserveSubmittedAt: returned });
  }

  submitSavedCart(requestId: string, actorUserId: string, expectedRowVersion: number | undefined,
    status: "draft" | "returned", operationId: string, scope: BranchScope) {
    return timed("transaction", () => measuredTransaction(this.prisma,
      tx => this.submitCartInTransaction(tx, requestId, actorUserId, expectedRowVersion, status, operationId, scope),
      { maxWait: 10_000, timeout: 60_000 },
    ));
  }

  async submitFirstTime(requestId: string, actorUserId: string, expectedRowVersion?: number) {
    return this.prisma.$transaction(
      (tx) => this.transition(tx, { requestId, actorUserId, expectedRowVersion, expectedStatus: RequestStatus.draft, action: "first_submitted", preserveSubmittedAt: false }),
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  async resubmitReturned(requestId: string, actorUserId: string, expectedRowVersion?: number) {
    return this.prisma.$transaction(
      (tx) => this.transition(tx, { requestId, actorUserId, expectedRowVersion, expectedStatus: RequestStatus.returned, action: "returned_request_resubmitted", preserveSubmittedAt: true }),
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  async recordSystemEvent(requestId: string, toStatus: RequestStatus, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.requestRecord.findUniqueOrThrow({ where: { id: requestId } });
      const occurredAt = new Date();
      await tx.requestStatusHistory.create({ data: { requestId, actorType: ActorType.system, actorUserId: null, fromStatus: request.status, toStatus, reason, occurredAt } });
      return tx.auditLog.create({ data: { actorType: ActorType.system, actorUserId: null, entityType: "request", entityId: requestId, action: "system_status_event", afterData: { toStatus, reason }, occurredAt } });
    });
  }
}
