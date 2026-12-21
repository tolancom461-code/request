import { cartReceipt } from "./cart-receipt.js";
import { BadRequestException, ConflictException, Inject, Injectable, Optional } from "@nestjs/common";
import { ActorType, Prisma, RequestStatus } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";
import { RequestLinePreparationService } from "./request-line-preparation.service.js";
import { NotificationService } from "./notification.service.js";

type Transaction = Prisma.TransactionClient;

@Injectable()
export class RequestSubmissionService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(RequestLinePreparationService) private readonly lines: RequestLinePreparationService, @Optional() @Inject(NotificationService) private readonly notifications?: NotificationService) {}

  private async transition(tx: Transaction, input: { operationId?: string; requestId: string; actorUserId: string; expectedStatus: RequestStatus; expectedRowVersion?: number; action: string; preserveSubmittedAt: boolean }) {
    const { operationId, requestId, action, expectedRowVersion, actorUserId } = input;
    if (operationId && expectedRowVersion === undefined) throw new BadRequestException("Missing cart version.");
    const receipt = operationId ? cartReceipt(actorUserId, operationId, { requestId, action, expectedRowVersion }) : null;
    if (await receipt?.read(tx)) return tx.requestRecord.findUniqueOrThrow({ where: { id: requestId } });
    const request = await tx.requestRecord.findUnique({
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
    await this.notifications?.pendingApprovalInTransaction(tx, request.id, occurredAt, request);
    if (receipt) return { ...request, submittedAt, status: RequestStatus.pending_approval, rowVersion: request.rowVersion + 1 };
    return tx.requestRecord.findUniqueOrThrow({ where: { id: request.id } });
  }

  submitCartInTransaction(tx: Transaction, requestId: string, actorUserId: string, expectedRowVersion: number,
    expectedStatus: "draft" | "returned", operationId: string) {
    const returned = expectedStatus === "returned";
    return this.transition(tx, { requestId, actorUserId, expectedRowVersion, expectedStatus, operationId,
      action: returned ? "returned_request_resubmitted" : "first_submitted", preserveSubmittedAt: returned });
  }

  async submitFirstTime(requestId: string, actorUserId: string, expectedRowVersion?: number, operationId?: string) {
    return this.prisma.$transaction(
      (tx) => this.transition(tx, { operationId, requestId, actorUserId, expectedRowVersion, expectedStatus: RequestStatus.draft, action: "first_submitted", preserveSubmittedAt: false }),
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  async resubmitReturned(requestId: string, actorUserId: string, expectedRowVersion?: number, operationId?: string) {
    return this.prisma.$transaction(
      (tx) => this.transition(tx, { operationId, requestId, actorUserId, expectedRowVersion, expectedStatus: RequestStatus.returned, action: "returned_request_resubmitted", preserveSubmittedAt: true }),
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
