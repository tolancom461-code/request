import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, RecordStatus } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";

type Tx = Prisma.TransactionClient;
type NotificationListInput = { page: number; pageSize: number; state: "all" | "read" | "unread"; direction: "asc" | "desc" };
type Recipient = { id: string };
type RequestWithBranch = {
  id: string;
  requestNumber: string;
  branchId: string;
  createdByUserId: string;
  branch: { id: string; code: string; nameAr: string; nameEn: string; nameUr?: string | null };
};

@Injectable()
export class NotificationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async requestWithBranch(tx: Tx, requestId: string): Promise<RequestWithBranch> {
    return tx.requestRecord.findUniqueOrThrow({
      where: { id: requestId },
      select: { id: true, requestNumber: true, branchId: true, createdByUserId: true, branch: { select: { id: true, code: true, nameAr: true, nameEn: true, nameUr: true } } },
    });
  }

  private async activeOwner(tx: Tx, userId: string) {
    return tx.user.findFirst({ where: { id: userId, status: RecordStatus.active, deletedAt: null }, select: { id: true } });
  }

  private async scopedPermissionRecipients(tx: Tx, permissionCode: string, branchId: string): Promise<Recipient[]> {
    return tx.user.findMany({
      where: {
        status: RecordStatus.active,
        deletedAt: null,
        roles: { some: { role: { permissions: { some: { permission: { code: permissionCode } } } } } },
        OR: [
          { roles: { some: { role: { code: "system_admin" } } } },
          { branchScopes: { some: { branchId } } },
        ],
      },
      select: { id: true },
    });
  }

  private payload(request: RequestWithBranch, event: string, occurredAt: Date, route: string, reason?: string | null): Prisma.InputJsonValue {
    return {
      requestId: request.id,
      requestNumber: request.requestNumber,
      branch: { id: request.branch.id, code: request.branch.code, nameAr: request.branch.nameAr, nameEn: request.branch.nameEn, nameUr: request.branch.nameUr },
      event,
      occurredAt: occurredAt.toISOString(),
      route,
      ...(reason ? { reason } : {}),
    };
  }

  private async create(tx: Tx, type: string, recipients: Recipient[], payload: Prisma.InputJsonValue, occurredAt: Date) {
    const recipientIds = [...new Set(recipients.map((recipient) => recipient.id))];
    if (!recipientIds.length) return 0;
    await tx.notification.createMany({ data: recipientIds.map((recipientUserId) => ({ recipientUserId, type, payload, createdAt: occurredAt })) });
    return recipientIds.length;
  }

  async operationsChanges(tx: Tx, changes: { request: RequestWithBranch; reason: string }[]) {
    if (!changes.length) return;
    const branches = [...new Set(changes.map(c => c.request.branchId))];
    // Match the permission and the scope independently. Being an administrator
    // bypasses branch scope only, not the requirement to hold request.review.
    const recipients = await tx.$queryRaw<{ id: string; branchId: string | null; adminId: string | null }[]>`
      SELECT DISTINCT u.id, bs.branch_id AS branchId, adm.id AS adminId
      FROM users u
      JOIN user_roles ur ON ur.user_id = u.id
      JOIN role_permissions rp ON rp.role_id = ur.role_id
      JOIN permissions p ON p.id = rp.permission_id AND p.code = 'request.review'
      LEFT JOIN user_branch_scopes bs ON bs.user_id = u.id AND bs.branch_id IN (${Prisma.join(branches)})
      LEFT JOIN (user_roles ar JOIN roles adm ON adm.id = ar.role_id AND adm.code = 'system_admin')
        ON ar.user_id = u.id
      WHERE u.status = 'active' AND u.deleted_at IS NULL AND (adm.id IS NOT NULL OR bs.branch_id IS NOT NULL)`;
    const at = new Date();
    const data = changes.flatMap(({ request, reason }) => {
      const payload = this.payload(request, "warehouse_adjusted", at, "#/manager/requisitions", reason);
      const ids = new Set(recipients.filter(r => r.adminId || r.branchId === request.branchId).map(r => r.id));
      return [...ids].map(recipientUserId => ({ recipientUserId, type: "warehouse.adjusted", payload, createdAt: at }));
    });
    if (data.length) await tx.notification.createMany({ data });
  }

  async pendingApprovalInTransaction(tx: Tx, requestId: string, occurredAt: Date, loaded?: RequestWithBranch) {
    const request = loaded ?? await this.requestWithBranch(tx, requestId);
    const recipients = await this.scopedPermissionRecipients(tx, "request.review", request.branchId);
    return this.create(tx, "request.pending_approval", recipients, this.payload(request, "pending_approval", occurredAt, `#/manager/requisitions/${request.id}/review`), occurredAt);
  }

  async creatorStatusInTransaction(tx: Tx, requestId: string, type: "request.returned" | "request.rejected", event: "returned" | "rejected", occurredAt: Date, reason: string | null) {
    const request = await this.requestWithBranch(tx, requestId);
    const owner = await this.activeOwner(tx, request.createdByUserId);
    return this.create(tx, type, owner ? [owner] : [], this.payload(request, event, occurredAt, "#/requisitions", reason), occurredAt);
  }

  async approvedAndWarehouseInTransaction(tx: Tx, header: Omit<RequestWithBranch, "branch">, occurredAt: Date) {
    const [branch] = await tx.$queryRaw<(RequestWithBranch["branch"] & { ownerId: string | null })[]>`
      SELECT b.id, b.code, b.name_ar AS nameAr, b.name_en AS nameEn, b.name_ur AS nameUr, u.id AS ownerId
      FROM branches b LEFT JOIN users u ON u.id = ${header.createdByUserId}
        AND u.status = 'active' AND u.deleted_at IS NULL
      WHERE b.id = ${header.branchId}`;
    if (!branch) throw new NotFoundException("Request branch was not found.");
    const request = { ...header, branch };
    const warehouseRecipients = await this.scopedPermissionRecipients(tx, "warehouse.process", request.branchId);
    const payload = this.payload(request, "sent_to_warehouse", occurredAt, `#/warehouse/requests/${request.id}`);
    const rows = warehouseRecipients.map(({ id }) => ({
      recipientUserId: id, type: "warehouse.request_available", payload, createdAt: occurredAt,
    }));
    if (branch.ownerId) rows.push({
      recipientUserId: branch.ownerId, type: "request.approved", createdAt: occurredAt,
      payload: this.payload(request, "approved", occurredAt, "#/requisitions"),
    });
    if (rows.length) await tx.notification.createMany({ data: rows });
    return rows.length;
  }

  async list(userId: string, input: NotificationListInput) {
    const where: Prisma.NotificationWhereInput = {
      recipientUserId: userId,
      ...(input.state === "read" ? { readAt: { not: null } } : input.state === "unread" ? { readAt: null } : {}),
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({ where, orderBy: [{ createdAt: input.direction }, { id: input.direction }], skip: (input.page - 1) * input.pageSize, take: input.pageSize }),
    ]);
    return { items, page: input.page, pageSize: input.pageSize, total, totalPages: Math.max(1, Math.ceil(total / input.pageSize)) };
  }

  async unreadCount(userId: string) {
    return { unreadCount: await this.prisma.notification.count({ where: { recipientUserId: userId, readAt: null } }) };
  }

  async markRead(userId: string, notificationId: string) {
    const notification = await this.prisma.notification.findFirst({ where: { id: notificationId, recipientUserId: userId }, select: { id: true, readAt: true } });
    if (!notification) throw new NotFoundException("Notification was not found.");
    if (!notification.readAt) await this.prisma.notification.updateMany({ where: { id: notificationId, recipientUserId: userId, readAt: null }, data: { readAt: new Date() } });
    const current = await this.prisma.notification.findFirst({ where: { id: notificationId, recipientUserId: userId } });
    if (!current) throw new ConflictException("Notification ownership changed unexpectedly.");
    return current;
  }

  async markAllRead(userId: string) {
    const result = await this.prisma.notification.updateMany({ where: { recipientUserId: userId, readAt: null }, data: { readAt: new Date() } });
    return { markedCount: result.count };
  }
}
