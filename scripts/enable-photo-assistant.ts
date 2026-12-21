import { PrismaClient } from "@prisma/client";
import { secureMysqlUrl } from "../apps/api/src/config.js";

const db = new PrismaClient({datasources:{db:{url:secureMysqlUrl(process.env.DATABASE_URL ?? "")}}});
const code = "restaurant_assistant";
const grant = "item.photos.manage";

async function run() {
  const apply = process.argv.includes("--apply");
  const result = await db.$transaction(async tx => {
    const role = await tx.role.findUnique({where:{code},include:{
      permissions:{include:{permission:true}}, _count:{select:{userRoles:true}},
    }});
    const permission = await tx.permission.findUnique({where:{code:grant}, include:{roles:{include:{role:{select:{code:true}}}}}});
    if (role && (role.name !== "مساعد مدير المطاعم" || role.permissions.some(p => p.permission.code !== grant)
      || (role._count.userRoles && !role.permissions.length))) throw new Error("Existing role needs manual review");
    if (permission?.roles.some(r => r.roleId !== role?.id && r.role.code !== "system_admin")) throw new Error("Existing permission needs manual review");
    if (!apply || role?.permissions.length) return {present:!!role,grants:role?.permissions.length ?? 0,users:role?._count.userRoles ?? 0};
    const target = role ?? await tx.role.create({data:{code,name:"مساعد مدير المطاعم"}});
    const access = permission ?? await tx.permission.create({data:{code:grant,name:"Manage assigned branches’ item photos"}});
    await tx.rolePermission.create({data:{roleId:target.id,permissionId:access.id}});
    return {present:true,grants:1,users:0};
  }, {timeout:30000});
  console.log(JSON.stringify(result));
}

run().catch(() => {console.error("Unable to verify or install the isolated photo role.");process.exitCode=1;})
  .finally(()=>db.$disconnect());
