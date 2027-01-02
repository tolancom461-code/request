import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";

type Tx = Prisma.TransactionClient;
type Recipient = string | {id:string;branchIds:string[];hideMeals?:boolean};
export function notificationScope(user:Recipient): Prisma.NotificationWhereInput {
  if (typeof user === "string") return {recipientUserId:user};
  return {recipientUserId:user.id, ...(user.hideMeals ? {NOT:{type:{startsWith:"chef."}}} : {}),
    OR:user.branchIds.map(id=>({payload:{path:"$.branch.id",equals:id}}))};
}
type NotificationListInput = { page: number; pageSize: number; state: "all" | "read" | "unread"; direction: "asc" | "desc" };
type RequestWithBranch = {
  id: string;
  requestNumber: string;
  branchId: string;
  createdByUserId: string;
  branch: { id: string; code: string; nameAr: string; nameEn: string; nameUr?: string | null };
};
type RequestHeader = Omit<RequestWithBranch, "branch">;

// Match AccessService's photo-only override for accounts with legacy role combinations.
const operationalRecipient = Prisma.sql`u.status = 'active' AND u.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM user_roles pr JOIN roles photo ON photo.id = pr.role_id
                  WHERE pr.user_id = u.id AND photo.code = 'restaurant_assistant')`;

@Injectable()
export class NotificationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async branchWithOwner(tx: Tx, header: RequestHeader) {
    const [branch] = await tx.$queryRaw<(RequestWithBranch["branch"] & { ownerId: string | null })[]>`
      SELECT b.id, b.code, b.name_ar AS nameAr, b.name_en AS nameEn, b.name_ur AS nameUr,
             (SELECT u.id FROM users u WHERE u.id = ${header.createdByUserId} AND ${operationalRecipient}) AS ownerId
      FROM branches b
      WHERE b.id = ${header.branchId}`;
    if (!branch) throw new NotFoundException("Request branch was not found.");
    return branch;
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

  private notifyScoped(tx: Tx, branchId: string, occurredAt: Date,
    permission: "request.review" | "warehouse.process" | "chef.manage" | "warehouse.inspect" | "meal.approve", type: string, payload: Prisma.InputJsonValue,
    owner?: { id: string; payload: Prisma.InputJsonValue }) {
    // EXISTS gives one delivery per user even when several roles grant permission.
    // An administrator bypasses branch scope only. The creator's approval is a separate event.
    const approved = owner ? Prisma.sql`
      UNION ALL SELECT UUID(), ${owner.id}, 'request.approved', ${JSON.stringify(owner.payload)}, ${occurredAt}`
      : Prisma.empty;
    const extraGrant = (type === "chef.sent" || type === "chef.planning") ? Prisma.sql`AND EXISTS (
      SELECT 1 FROM user_roles ru JOIN role_permissions rr ON rr.role_id=ru.role_id
      JOIN permissions pp ON pp.id=rr.permission_id WHERE ru.user_id=u.id AND pp.code='purchase.prepare'
    )` : Prisma.empty;
    return tx.$executeRaw`
      INSERT INTO notifications (id, recipient_user_id, type, payload, created_at)
      SELECT UUID(), u.id, ${type}, ${JSON.stringify(payload)}, ${occurredAt}
      FROM users u
      WHERE ${operationalRecipient} ${extraGrant}
        AND EXISTS (
          SELECT 1 FROM user_roles ur
          JOIN role_permissions rp ON rp.role_id = ur.role_id
          JOIN permissions p ON p.id = rp.permission_id
          WHERE ur.user_id = u.id AND p.code = ${permission}
        )
        AND (
          EXISTS (SELECT 1 FROM user_branch_scopes bs WHERE bs.user_id = u.id AND bs.branch_id = ${branchId})
          OR EXISTS (SELECT 1 FROM user_roles ar JOIN roles r ON r.id = ar.role_id
                     WHERE ar.user_id = u.id AND r.code = 'system_admin')
        )
      ${approved}`;
  }

  async meal(tx:Tx,branch:RequestWithBranch["branch"],number:string,state:string,chefId:string,agentId?:string|null) {
    const occurredAt = new Date(), type = "chef."+state;
    const worker = ["checking","transfer","correction"].includes(state);
    const route = worker ? "worker" : state==="planning" ? "warehouse" : state==="shopping" ? "agent"
      : state==="review" ? "management" : "purchases";
    const payload={branch,requestNumber:number,occurredAt:occurredAt.toISOString(),route:"#/chef/"+route};
    if (worker || state==="planning" || state==="review")
      return this.notifyScoped(tx,branch.id,occurredAt,worker?"warehouse.inspect":state==="planning"?"warehouse.process":"meal.approve",type,payload);
    return tx.notification.create({data:{recipientUserId:state==="shopping"?agentId!:chefId,type,payload}});
  }

  chefOrder(tx: Tx, branch: RequestWithBranch["branch"], number: string, state: string) {
    const sent = state === "sent", at = new Date();
    return this.notifyScoped(tx, branch.id, at, sent ? "warehouse.process" : "chef.manage",
      "chef." + state, { branch, requestNumber: number, occurredAt: at.toISOString(),
        route: sent ? "#/chef/warehouse" : "#/chef/purchases" });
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
      WHERE ${operationalRecipient} AND (adm.id IS NOT NULL OR bs.branch_id IS NOT NULL)`;
    const at = new Date();
    const data = changes.flatMap(({ request, reason }) => {
      const payload = this.payload(request, "warehouse_adjusted", at, "#/manager/requisitions", reason);
      const ids = new Set(recipients.filter(r => r.adminId || r.branchId === request.branchId).map(r => r.id));
      return [...ids].map(recipientUserId => ({ recipientUserId, type: "warehouse.adjusted", payload, createdAt: at }));
    });
    if (data.length) await tx.notification.createMany({ data });
  }

  async pendingApprovalInTransaction(tx: Tx, request: RequestWithBranch, occurredAt: Date) {
    return this.notifyScoped(tx, request.branchId, occurredAt, "request.review", "request.pending_approval",
      this.payload(request, "pending_approval", occurredAt, `#/manager/requisitions/${request.id}/review`));
  }

  async creatorStatusInTransaction(tx: Tx, header: RequestHeader, event: "returned" | "rejected", occurredAt: Date, reason: string) {
    const branch = await this.branchWithOwner(tx, header);
    if (!branch.ownerId) return 0;
    const payload = this.payload({ ...header, branch }, event, occurredAt, "#/requisitions", reason);
    const result = await tx.notification.createMany({ data: [{
      recipientUserId: branch.ownerId, type: `request.${event}`, payload, createdAt: occurredAt,
    }] });
    return result.count;
  }

  async approvedAndWarehouseInTransaction(tx: Tx, header: RequestHeader, occurredAt: Date) {
    const branch = await this.branchWithOwner(tx, header);
    const request = { ...header, branch };
    const payload = this.payload(request, "sent_to_warehouse", occurredAt, `#/warehouse/requests/${request.id}`);
    return this.notifyScoped(tx, request.branchId, occurredAt, "warehouse.process", "warehouse.request_available",
      payload, branch.ownerId ? { id: branch.ownerId, payload: this.payload(request, "approved", occurredAt, "#/requisitions") } : undefined);
  }

  async list(userId: Recipient, input: NotificationListInput) {
    const where: Prisma.NotificationWhereInput = {
      ...notificationScope(userId),
      ...(input.state === "read" ? { readAt: { not: null } } : input.state === "unread" ? { readAt: null } : {}),
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({ where, orderBy: [{ createdAt: input.direction }, { id: input.direction }], skip: (input.page - 1) * input.pageSize, take: input.pageSize }),
    ]);
    return { items, page: input.page, pageSize: input.pageSize, total, totalPages: Math.max(1, Math.ceil(total / input.pageSize)) };
  }

  async unreadCount(userId: Recipient) {
    return { unreadCount: await this.prisma.notification.count({ where: { ...notificationScope(userId), readAt: null } }) };
  }

  async markRead(userId: Recipient, notificationId: string) {
    const notification = await this.prisma.notification.findFirst({ where: { id: notificationId, ...notificationScope(userId) }, select: { id: true, readAt: true } });
    if (!notification) throw new NotFoundException("Notification was not found.");
    if (!notification.readAt) await this.prisma.notification.updateMany({ where: { id: notificationId, ...notificationScope(userId), readAt: null }, data: { readAt: new Date() } });
    const current = await this.prisma.notification.findFirst({ where: { id: notificationId, ...notificationScope(userId) } });
    if (!current) throw new ConflictException("Notification ownership changed unexpectedly.");
    return current;
  }

  async markAllRead(userId: Recipient) {
    const result = await this.prisma.notification.updateMany({ where: { ...notificationScope(userId), readAt: null }, data: { readAt: new Date() } });
    return { markedCount: result.count };
  }
}
