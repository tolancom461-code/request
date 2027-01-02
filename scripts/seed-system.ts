import { PrismaClient } from "@prisma/client";
import { secureMysqlUrl } from "../apps/api/src/config.js";

const prisma = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(process.env.DATABASE_URL ?? "") } } });

const permissions = [
  ["item.photos.manage", "Manage assigned branches’ item photos"],
  ["profile.read", "Read own profile"],
  ["branch.read", "Read an assigned branch catalog"],
  ["request.submit", "Create and submit own-branch requests"],
  ["request.manager.review", "Review manager-assigned requests"],
  ["meal.approve", "اعتماد الوجبات النهائي"],
  ["chef.manage", "إدارة أصناف المطاعم وتجارب الوجبات"],
  ["request.review", "Read and review branch-scoped pending requests"],
  ["request.approve", "Approve branch-scoped pending requests"],
  ["request.return", "Return branch-scoped pending requests"],
  ["request.reject", "Reject branch-scoped pending requests"],
  ["purchase.assign", "Assign issued purchase sheets"],
  ["purchase.confirm", "Mark own purchase tasks"],
  ["purchase.tasks", "Read own purchase assignments"],
  ["invoice.workspace", "Access invoice workspace"],
  ["invoice.approve", "Approve, correct and cancel reviewed purchases"],
  ["warehouse.inspect", "Inspect daily stock"],
  ["warehouse.process", "Process warehouse requests"],
  ["purchase.prepare", "Prepare purchase plans"],
  ["purchase.issue", "Issue supplier purchase sheets"],
  ["purchase.record", "Record actual supplier purchases"],
  ["admin.manage", "Manage system administration resources"],
  ["reports.view", "View authorized operational reports"],
  ["reports.export", "Export authorized operational reports"],
] as const;

const rolePermissions: Record<string, string[]> = {
  system_admin: permissions.map(([code]) => code),
  restaurant_assistant: ["item.photos.manage"],
  branch_employee: ["profile.read", "branch.read", "request.submit"],
  senior_management: ["profile.read", "meal.approve"],
  branch_manager: ["chef.manage", "profile.read", "branch.read", "request.manager.review", "request.review", "request.approve", "request.return", "request.reject", "reports.view", "reports.export"],
  purchase_agent: ["profile.read", "purchase.tasks", "purchase.confirm"],
  data_entry: ["profile.read", "invoice.workspace", "invoice.approve"],
  warehouse_worker: ["profile.read", "warehouse.inspect"],
  warehouse_manager: ["purchase.assign", "profile.read", "branch.read", "warehouse.process", "purchase.prepare", "purchase.issue", "purchase.record", "reports.view", "reports.export"],
};

const roles = [
  ["restaurant_assistant", "مساعد مدير المطاعم"],
  ["system_admin", "System Admin"],
  ["branch_employee", "Branch Employee"],
  ["senior_management", "الإدارة العليا"],
  ["branch_manager", "الشيف التنفيذي"],
  ["purchase_agent", "مندوب المشتريات"],
  ["data_entry", "مدخل البيانات"],
  ["warehouse_worker", "عامل المستودع"],
  ["warehouse_manager", "Warehouse Manager"],
] as const;

async function main() {
  for (const [code, name] of permissions) {
    await prisma.permission.upsert({ where: { code }, update: { name }, create: { code, name } });
  }
  for (const [code, name] of roles) {
    const role = await prisma.role.upsert({ where: { code }, update: { name }, create: { code, name } });
    for (const permissionCode of rolePermissions[code]) {
      const permission = await prisma.permission.findUniqueOrThrow({ where: { code: permissionCode } });
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        update: {},
        create: { roleId: role.id, permissionId: permission.id },
      });
    }
  }
  console.log(JSON.stringify({ event: "system_roles_seeded", roles: roles.length, permissions: permissions.length }));
}

main().finally(() => prisma.$disconnect());
