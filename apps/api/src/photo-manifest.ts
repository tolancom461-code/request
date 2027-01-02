import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { requestableItem } from "./branch-pos.js";
import { isPair, posKey } from "./item-images.js";
import type { PrismaService } from "./prisma.service.js";
import { workspaceScope, type UserAccess } from "./security.js";
import type { StorageService } from "./storage.service.js";

export function photoRights(user:UserAccess) {
  const assistant = user.roles.includes("restaurant_assistant");
  const has = (p:string) => !assistant && user.permissions.includes(p);
  const admin = user.roles.includes("system_admin") && has("admin.manage");
  const branch:Prisma.BranchWhereInput = {
    status:"active", ...(admin ? {} : {id:{in:user.branchIds}, scopes:{some:{userId:user.id}}})
  };
  return {admin, branch, has};
}

// These conditions are a union of the actual work queues, never client-provided ids.
export function photoFilter(user:UserAccess, candidates:string[]=[]):Prisma.ItemWhereInput {
  const {admin,branch,has} = photoRights(user);
  if (admin) return {deletedAt:null};
  const OR:Prisma.ItemWhereInput[]=[];
  if (user.permissions.includes("item.photos.manage") || has("chef.manage") || has("chef.catalog") || has("warehouse.process") ||
    has("request.submit") || has("request.review"))
    OR.push({...requestableItem,branchItems:{some:{status:"active",deletedAt:null,branch}}});
  if (has("warehouse.inspect"))
    OR.push({snapshots:{some:{lineStatus:"active",request:{branch,fulfillmentKind:"daily",
      warehouseRunId:null,status:{in:["sent_to_warehouse","preparing"]}}}}});
  if (has("purchase.tasks"))
    OR.push({snapshots:{some:{purchaseAssignments:{some:{
      agentId:user.id,quantity:{gt:0},sheet:{run:{issuedAt:{not:null}}}
    }}}}});
  if (has("invoice.workspace"))
    OR.push({status:"active",deletedAt:null,OR:[{id:{in:candidates}},{invoiceLines:{some:{invoice:{status:{in:["attention","draft"]}}}}}]});
  return {OR};
}

export const logoPath=(branch:string,hash:string)=>"/api/v1/display/brand/"+branch+"/"+hash;

export async function photoManifest(db:PrismaService, storage:StorageService, user:UserAccess, previous?:string) {
  const {branch,admin,has}=photoRights(user);
  const scope=workspaceScope(user);
  // Only product ids cross this boundary. No document, amount or attachment is read by the client.
  const candidates:string[]=[];
  if (!admin && has("invoice.workspace")) {
    const rows=await db.$queryRaw<{ids:string|null}[]>(Prisma.sql`
      SELECT DISTINCT CAST(JSON_EXTRACT(l.detail,'$.alternatives[*].id') AS CHAR) AS ids
      FROM invoice_lines l JOIN invoices d ON d.id=l.invoice_id WHERE d.status IN ('attention','draft')`);
    for (const row of rows) if (row.ids) {
      const ids=JSON.parse(row.ids);
      if (Array.isArray(ids)) for(const id of ids) if(typeof id==="string") candidates.push(id);
    }
  }
  const review=has("meal.approve") && user.roles.includes("senior_management");
  const meals=has("chef.manage") || review ? await db.chefRecipe.findMany({
    where:{branch,...(has("chef.manage")?{}:{state:"review",purchase:{chefId:{not:null}}})},select:{photos:true}
  }) : [];
  // A test assignment must not unlock the other components or the full branch catalog.
  const jobs:Prisma.ChefPurchaseWhereInput[]=[];
  if(!admin){
    if(has("warehouse.inspect"))jobs.push({recipe:{branch},state:{in:["checking","transfer","correction"]}});
    if(has("warehouse.process") && has("purchase.prepare"))jobs.push({recipe:{branch},state:"planning"});
    if(review)jobs.push({recipe:{branch},state:"review"});
    if(has("purchase.tasks") && has("purchase.confirm"))jobs.push({recipe:{branch:{status:"active"}},agentId:user.id,state:"shopping"});
  }
  const pending=jobs.length ? await db.chefPurchase.findMany({
    where:{chefId:{not:null},OR:jobs},select:{lines:true,state:true}
  }):[];
  const taskKeys=pending.flatMap(o=>(o.lines as {key?:string;buy?:number;result?:string}[])
    .filter(p=>o.state!=="shopping" || (!!p.buy && !p.result)).map(p=>p.key));
  const mealPhotos=meals.flatMap(m=>Array.isArray(m.photos)?m.photos.filter((id):id is string=>typeof id==="string"):[]);
  const [items,experiments,logos]=await Promise.all([
    db.item.findMany({where:{...photoFilter(user,[...new Set(candidates)]),imageObjectKey:{not:null}},select:{imageObjectKey:true}}),
    has("chef.manage") || review ? db.chefPhoto.findMany({where:{branch,OR:[...(has("chef.manage")?[{trials:{some:{branch}}}]:[]),{id:{in:mealPhotos}}]},select:{objectKey:true}}) : [],
    admin || (has("request.review") && user.branchIds.length) ? db.$queryRaw<{branchId:string;hash:string}[]>(Prisma.sql`
      SELECT s.branch_id AS branchId, SHA2(s.logo_data_url,256) AS hash
      FROM branch_pos_settings s JOIN branches b ON b.id=s.branch_id
      WHERE b.status='active' AND s.logo_data_url LIKE 'data:image/webp;%'
      ${admin?Prisma.empty:Prisma.sql`AND b.id IN (${Prisma.join(user.branchIds)})
        AND EXISTS (SELECT 1 FROM user_branch_scopes bs WHERE bs.branch_id=b.id AND bs.user_id=${user.id})`}`) : []
  ]);
  const keys=new Set<string>();
  for(const key of [...taskKeys,...items.map(i=>i.imageObjectKey),...experiments.map(i=>i.objectKey)])
    if (key && isPair(key)) keys.add(posKey(key));
  const brands=logos.map(row=>logoPath(row.branchId,row.hash));
  const version=createHash("sha256").update(JSON.stringify([scope,[...keys].sort(),brands.sort()])).digest("hex");
  if (previous===version) return {scope,version,unchanged:true};
  const urls=[...brands];
  const files=[...keys];
  for(let i=0;i<files.length;i+=32) {
    const batch=await Promise.all(files.slice(i,i+32).map(key=>storage.signedItemImageUrl(key)));
    urls.push(...batch);
  }
  return {scope,version,urls};
}
