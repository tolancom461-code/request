import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { RequisitionService } from "../apps/api/src/requisition.service";
import { ItemsService } from "../apps/api/src/items.service";
import { AdminService } from "../apps/api/src/admin.service";
import { recordCatalog } from "../apps/api/src/catalog-changes";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(new URL(url).pathname) || url !== process.env.DATABASE_URL)
  throw Error("Isolated test database only");
const db = new PrismaClient({datasources:{db:{url}},log:[{emit:"event",level:"query"}]});
const queries:string[] = [];
db.$on("query", e=>queries.push(e.query));
const actor = randomUUID(), branchId = randomUUID(), other = randomUUID();
const categoryId = randomUUID(), unitId = randomUUID(), supplierId = randomUUID();
const ids = Array.from({length:500},()=>randomUUID());
const scope = {assertAllowed:vi.fn(async()=>{})};
const services = [db,scope,null,null,null,null,null] as unknown as ConstructorParameters<typeof RequisitionService>;
const service = new RequisitionService(...services);
const read = (cursor?:string, branch=branchId) => service.offlineCatalog(actor,"test",branch,cursor);
const items = new ItemsService(db as never,null as never);
const admin = new AdminService(db as never,null as never,null as never);

beforeAll(async()=>{
  await db.user.create({data:{id:actor,username:actor}});
  await db.branch.createMany({data:[branchId,other].map(id=>({id,code:id,nameAr:"اختبار",nameEn:"Test"}))});
  await db.category.create({data:{id:categoryId,code:categoryId,nameAr:"اختبار"}});
  await db.unit.create({data:{id:unitId,code:unitId,nameAr:"حبة"}});
  await db.supplier.create({data:{id:supplierId,supplierCode:supplierId,supplierName:"اختبار"}});
  await db.item.createMany({data:ids.map(id=>({id,sku:id,nameAr:"اختبار",categoryId,defaultSupplierId:supplierId}))});
  await db.itemUnit.createMany({data:ids.map(itemId=>({itemId,unitId,isBaseUnit:true,activeBaseItemId:itemId,conversionFactorToBase:1}))});
  await db.branchItem.createMany({data:[...ids.map(itemId=>({branchId,itemId})),{branchId:other,itemId:ids[0]}]});
});
afterAll(async()=>{
  try {
    await db.auditLog.deleteMany({where:{actorUserId:actor}});
    await db.branchPosSettings.deleteMany({where:{branchId}});
    await db.branchItem.deleteMany({where:{branchId:{in:[branchId,other]}}});
    await db.itemUnit.deleteMany({where:{unitId}});
    await db.itemSearchTerm.deleteMany({where:{itemId:{in:ids}}});
    await db.item.deleteMany({where:{categoryId}});
    await db.unit.deleteMany({where:{id:unitId}});
    await db.category.deleteMany({where:{id:categoryId}});
    await db.supplier.deleteMany({where:{id:supplierId}});
    await db.branch.deleteMany({where:{id:{in:[branchId,other]}}});
    await db.user.deleteMany({where:{id:actor}});
  } finally {await db.$disconnect();}
});

it("reads no product rows for an unchanged branch and scopes both full and differential responses",async()=>{
  const {catalog} = await read();
  expect(catalog.items).toHaveLength(ids.length);
  queries.length=0;
  const none = await read(catalog.cursor);
  expect(none.delta).toEqual({from:catalog.cursor,total:500,removed:[]});
  expect(none.catalog.items).toEqual([]);
  expect(queries.filter(q=>/`(items|item_units|branch_items|units)`/.test(q))).toEqual([]);
  const second = await read(catalog.cursor,other);
  expect(second.delta).toBeUndefined();
  expect(second.catalog.items).toHaveLength(1);
  const link = catalog.items.find(i=>i.sku===ids[0])!.branchItemId;
  await items.setBranchStatus(ids[0],link,"inactive",actor);
  const removed = await read(catalog.cursor);
  expect(removed.delta).toMatchObject({removed:[link],total:499});
  expect(removed.catalog.pos.categories[0].itemCount).toBe(499);
  expect((await read(second.catalog.cursor,other)).delta).toMatchObject({removed:[],total:1});
  await items.setBranchStatus(ids[0],link,"active",actor);
  const restored = await read(removed.catalog.cursor);
  expect(restored.catalog.items.map(i=>i.branchItemId)).toEqual([link]);
  expect(restored.delta?.total).toBe(500);
  scope.assertAllowed.mockRejectedValueOnce(new Error("revoked"));
  await expect(read(restored.catalog.cursor)).rejects.toThrow("revoked");
});

it("returns one changed item and discards rolled-back revisions",async()=>{
  const {catalog} = await read();
  await expect(db.$transaction(async tx=>{
    await tx.item.update({where:{id:ids[2]},data:{nameAr:"تراجع"}});
    await recordCatalog(tx,[ids[2]]);
    throw Error("rollback");
  })).rejects.toThrow("rollback");
  expect((await read(catalog.cursor)).catalog.cursor).toBe(catalog.cursor);
  await items.update(ids[2],{nameAr:"تحديث"},actor);
  const result = await read(catalog.cursor);
  expect(result.catalog.items.map(i=>i.sku)).toEqual([ids[2]]);
  expect(result.catalog.items[0]).toMatchObject({nameAr:"تحديث"});
  expect(result.delta?.total).toBe(500);
});

it("refreshes shared unit data and excludes items of a disabled supplier",async()=>{
  const {catalog} = await read();
  await admin.updateUnit(unitId,{nameAr:"قطعة"},actor);
  const renamed = await read(catalog.cursor);
  expect(renamed.delta).toBeUndefined();
  expect(renamed.catalog.items[0].baseUnit?.nameAr).toBe("قطعة");
  await admin.setSupplierStatus(supplierId,{status:"inactive"},actor);
  const hidden = await read(renamed.catalog.cursor);
  expect(hidden.delta).toBeUndefined();
  expect(hidden.catalog.items).toEqual([]);
  await admin.setSupplierStatus(supplierId,{status:"active"},actor);
  expect((await read(hidden.catalog.cursor)).catalog.items).toHaveLength(500);
});

it("reflects POS settings without fetching all items and rejects an inactive branch",async()=>{
  const {catalog} = await read();
  await admin.saveBranchPos(branchId,{revision:catalog.pos.revision,categoryOrder:[categoryId],logoDataUrl:null},actor);
  const changed = await read(catalog.cursor);
  expect(changed.catalog.pos.revision).toBe(catalog.pos.revision+1);
  expect(changed.catalog.items).toEqual([]);
  expect(changed.delta?.total).toBe(ids.length);
  await db.branch.update({where:{id:branchId},data:{status:"inactive"}});
  try { await expect(read(changed.catalog.cursor)).rejects.toThrow("not active"); }
  finally { await db.branch.update({where:{id:branchId},data:{status:"active"}}); }
});

it("does not skip concurrent commits or lose updates on a repeated cursor",async()=>{
  const {catalog} = await read();
  const changed = ids.slice(10,14);
  await Promise.all(changed.map((id,index)=>items.update(id,{nameEn:"test "+index},actor)));
  for (let retry=0;retry<2;retry++) {
    const replay = await read(catalog.cursor);
    expect(replay.catalog.items.map(i=>i.sku).sort()).toEqual([...changed].sort());
    expect(replay.delta?.total).toBe(ids.length);
  }
});
