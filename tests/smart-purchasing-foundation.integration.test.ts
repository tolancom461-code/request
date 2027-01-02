import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createApplication } from "../apps/api/src/main.js";
import { secureMysqlUrl } from "../apps/api/src/config.js";
import { StorageService } from "../apps/api/src/storage.service.js";
import { resolveWorkspaceAccess, workspaceRoutes } from "../apps/web/src/workspace-access";

// Synthetic actors and documents belong only to a disposable test target.
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(new URL(url).pathname) ||
    url !== process.env.DATABASE_URL || url !== process.env.APP_DATABASE_URL) {
  throw new Error("An isolated verification database is required");
}
const db = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(url) } } });
const tag = randomUUID().slice(0, 8);
const roles = ["system_admin", "branch_employee", "branch_manager", "warehouse_worker",
  "warehouse_manager", "restaurant_assistant", "purchase_agent", "data_entry","senior_management"] as const;
type Role = typeof roles[number];
type Session = { id: string; headers: Record<string,string>; permissions: string[]; ip: string };
const sessions = {} as Record<Role, Session>;
const prefix = "/api/v1";
const employee = "branch_employee", manager = "branch_manager", worker = "warehouse_worker";
const warehouse = "warehouse_manager", assistant = "restaurant_assistant", admin = "system_admin";
let app: NestFastifyApplication;
let branchId: string, other: string, inactive: string, supplierId: string, alternative: string;
type Product = { itemId: string; branchItemId: string; unitId: string; packId: string };
let potato: Product, milk: Product, oil: Product;

async function call(role: Role, path: string, body?: object, expected = body ? 201 : 200, method: "POST"|"GET"|"PATCH" = body ? "POST" : "GET") {
  const {headers, ip} = sessions[role];
  const response = await app.inject({method, url: prefix + path, headers, remoteAddress: ip, payload: body});
  expect(response.statusCode, role + " " + path + " " + response.statusCode).toBe(expected);
  if (expected >= 400) expect(response.headers["server-timing"]).toBeUndefined();
  if (expected === 201 && (path === "/operations/issue" || path === "/operations/warehouse")) {
    const timing = String(response.headers["server-timing"]);
    expect(timing).toContain("access;dur=");
    expect(timing).toContain("transaction;dur=");
    expect(timing).toContain("tx_open;dur=");
    expect(timing).toContain("tx_close;dur=");
    expect(timing).toMatch(/db;dur=\d+\.\d;desc="\d+ calls"/);
    expect(timing.includes("pricing;dur=")).toBe(path === "/operations/issue");
  }
  return response.json();
}

beforeAll(async () => {
  const branch = (code: string, status: "active"|"inactive" = "active") =>
    db.branch.create({data:{code:code+tag, nameAr:"فرع اختبار "+code, nameEn:"Test "+code, status}});
  branchId = (await branch("SP1")).id;
  other = (await branch("SP2")).id;
  inactive = (await branch("SP3","inactive")).id;
  const supplier = (code: string) => db.supplier.create({data:{supplierCode:code+tag, supplierName:"مورد اختبار "+code}});
  supplierId = (await supplier("A")).id;
  alternative = (await supplier("B")).id;
  const category = await db.category.create({data:{code:tag,nameAr:"اختبار",nameEn:"Test"}});
  async function product(code:string,name:string,unit:string,pack:string,factor:number) {
    const item = await db.item.create({data:{sku:code+tag, nameAr:name, nameEn:code, nameUr:code,
      categoryId:category.id, defaultSupplierId:supplierId}});
    const itemId = item.id;
    await db.itemSupplier.createMany({data:[supplierId,alternative].map(supplierId => ({itemId,supplierId}))});
    const branchItemId = (await db.branchItem.create({data:{itemId,branchId}})).id;
    async function addUnit(label:string, conversion:number, base:boolean) {
      const u = await db.unit.create({data:{code:code+tag+(base?"B":"P"),nameAr:label,nameEn:label}});
      return (await db.itemUnit.create({data:{itemId, unitId:u.id, conversionFactorToBase:conversion,
        isBaseUnit:base, activeBaseItemId:base ? itemId : null}})).id;
    }
    return {itemId, branchItemId, unitId:await addUnit(unit,1,true), packId:await addUnit(pack,factor,false)};
  }
  potato = await product("potato","بطاطس","كجم","كيس",10);
  milk = await product("milk","حليب","حبة","كرتون",24);
  oil = await product("oil","زيت","تنكة","صندوق",4);
  app = await createApplication();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const password = randomUUID();
  const passwordHash = await argon2.hash(password);
  for (const [index, code] of roles.entries()) {
    const role = await db.role.findUniqueOrThrow({where:{code}});
    const user = await db.user.create({data:{username:`SP-${tag}-${index}`, passwordHash,
      roles:{create:{roleId:role.id}}, ...([admin,"purchase_agent","data_entry"].includes(code) ? {} : {branchScopes:{create:{branchId}}})}});
    const ip = "127.0.0." + (index+2);
    const login = await app.inject({method:"POST",url:prefix+"/auth/login",remoteAddress:ip,payload:{username:user.username,password}});
    expect(login.statusCode).toBe(201);
    const {csrfToken, user: actor} = login.json();
    sessions[code] = {id:user.id, permissions:actor.permissions, ip, headers:{
      cookie:String(login.headers["set-cookie"]).split(";")[0], origin:"http://localhost:5173", "x-csrf-token":csrfToken,
    }};
  }
}, 120000);

// Each scenario represents its own set of workstations. Keep the real per-IP limit within a scenario.
let scenario=1;
beforeEach(()=>{
  scenario++;
  for(const [index,session] of Object.values(sessions).entries())session.ip="127.0."+scenario+"."+(index+2);
});

afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});

// Keep the expected access matrix independent of route metadata and seed grants.
it("SP-01 checks every primary workspace against a live controller for nine roles", async () => {
  const endpoints: Record<string,string> = {
    "#/purchases/tasks":"/operations/my-assignments", "#/purchases/invoices":"/operations/invoice-workspace",
    "#dashboard":"/reports/dashboard", "#/requisitions":"/requisitions",
    "#/manager/requisitions":"/operations/inbox", "#/warehouse/inspection":"/operations/inspection",
    "#/warehouse/training":"/operations/training", "#/warehouse/memory":"/invoices/memory/queue", "#/warehouse/requests":"/operations/warehouse", "#/reports":"/reports/filters",
    "#/chef/catalog":"/chef/"+branchId+"/catalog?page=1&mode=all",
    "#/chef/recipes":"/chef/"+branchId+"/work",
    "#/chef/trials":"/chef/"+branchId+"/work",
    "#/chef/approved":"/chef/"+branchId+"/work",
    "#/chef/metrics":"/chef/"+branchId+"/work",
    "#/chef/purchases":"/chef/purchases",
    "#/chef/warehouse":"/chef/meals/warehouse", "#/chef/worker":"/chef/meals/worker",
    "#/chef/agent":"/chef/meals/agent", "#/chef/management":"/chef/meals/management",
    "#/item-photos":"/item-photos/branches", "#/admin/items":"/admin/items",
    "#/admin/audit":"/admin/audit-logs", "#/admin/user-activity":"/admin/users/"+sessions[admin].id+"/activity",
    "#/admin/history":"/admin/history/summary",
    ...Object.fromEntries(["branches","suppliers","units","categories","users","roles","document-numbering"]
      .map(path => ["#/admin/"+path,"/admin/"+path])),
  };
  expect(workspaceRoutes.map(r=>r.path).sort()).toEqual(Object.keys(endpoints).sort());
  const allowed: Record<Role,string[]> = {
    senior_management:["#/chef/management"],system_admin:Object.keys(endpoints), branch_employee:["#/requisitions"],
    branch_manager:["#dashboard","#/manager/requisitions","#/reports","#/chef/catalog","#/chef/recipes","#/chef/trials","#/chef/approved","#/chef/metrics","#/chef/purchases"],
    warehouse_worker:["#/warehouse/inspection","#/chef/worker"],
    warehouse_manager:["#dashboard","#/warehouse/requests","#/warehouse/training","#/warehouse/memory","#/reports","#/chef/warehouse"],
    purchase_agent:["#/purchases/tasks","#/chef/agent"],data_entry:["#/purchases/invoices"],
    restaurant_assistant:["#/item-photos"],
  };
  for (const role of roles) {
    for (const [route,path] of Object.entries(endpoints)) {
      const ok = allowed[role].includes(route);
      expect(resolveWorkspaceAccess(route,sessions[role].permissions,[role]).path, role + route)
        .toBe(ok ? route : allowed[role][0]);
      // The access matrix is a separate synthetic client from the invoice journey.
      const response = await app.inject({method:"GET",url:prefix+path,headers:sessions[role].headers,
        remoteAddress:"127.0.1."+(roles.indexOf(role)+2)});
      expect(response.statusCode,role+" "+path).toBe(ok ? 200 : 403);
      if (!ok) expect(response.headers["server-timing"]).toBeUndefined();
    }
  }
}, 120000);

it("SP-01 keeps active-branch checks for photo management without leaking the administrator scope", async () => {
  const root="/item-photos/branches";
  const ids = (rows: {id:string}[]) => rows.map(r=>r.id);
  expect(ids(await call(assistant,root))).toEqual([branchId]);
  const all = ids(await call(admin,root));
  expect(all).toEqual(expect.arrayContaining([branchId,other]));
  expect(all).not.toContain(inactive);
  expect(ids((await call(admin,root+"/"+branchId)).items)).toContain(potato.itemId);
  expect((await call(admin,root+"/"+other)).items).toHaveLength(0);
  await call(admin,root+"/"+inactive,undefined,403);
  await call(assistant,root+"/"+other,undefined,403);
  await call(assistant,root+"/"+other+"/items/"+potato.itemId+"/image",{},403);
  await call(worker,"/operations/issue",{},403);
  await call(warehouse,"/operations/inspection",{},403);
});

async function submit(rows:{item:Product, quantity:string}[]) {
  const initial=await call(employee,"/requisitions",{branchId});
  const path="/requisitions/"+initial.id;
  let version = initial.rowVersion;
  for (const {item,quantity} of rows) {
    const added=await call(employee,path+"/items",{branchItemId:item.branchItemId,itemUnitId:item.unitId,
      requestedQuantity:quantity,expectedRowVersion:version});
    version=added.rowVersion;
  }
  await call(employee,path+"/submit",{expectedRowVersion:version});
  return call(manager,"/manager/requests/"+initial.id);
}
type Batch = {id:string|null,kind:string,revision:number,orders:{id:string,version:number}[],
  groups:{itemId:string,buy:string|null,available:string|null,suggested:string|null}[]};
async function batch(id: string, inspect = false) {
  const result=await call(inspect?worker:warehouse,inspect?"/operations/inspection":"/operations/warehouse");
  const found = (result.batches as Batch[]).find(b=>b.orders.some(o=>o.id===id));
  expect(found).toBeDefined();
  return found!;
}
const input = (b:Batch) => ({kind:b.kind,runId:b.id,revision:b.revision,
  requests:b.orders.map(({id,version})=>({id,version}))});

if (process.env.ROM_PROFILE_LOCAL === "1" && new URL(url).hostname === "127.0.0.1") {
  it("DB-005 profiles the monthly flow on an isolated MySQL instance", async () => {
    const { profileMonthly } = await import("./operation-profile.js");
    await profileMonthly({app, db, branchId, supplierId, milk, branch:sessions[employee],
      manager:sessions[manager], warehouse:sessions[warehouse]});
  }, 240_000);
}

it("SP-02/03 simulates return, approval, stock count, pack edit and two supplier lists", async () => {
  const pending=await submit([{item:potato,quantity:"255"},{item:milk,quantity:"72"},{item:oil,quantity:"4"}]);
  const requestId = pending.id;
  const review="/manager/requests/"+requestId;
  const path="/requisitions/"+requestId;
  const line = pending.items.find((l:{itemId:string})=>l.itemId===potato.itemId);
  await call(manager,review+"/return",{expectedRowVersion:pending.rowVersion,reason:"مراجعة الكمية"});
  const sentBack=await call(employee,path);
  const changed=await call(employee,path+"/items/"+line.id,{
    branchItemId:potato.branchItemId,itemUnitId:potato.unitId,requestedQuantity:"250",expectedRowVersion:sentBack.rowVersion,
  },200,"PATCH");
  await call(employee,path+"/resubmit",{expectedRowVersion:changed.rowVersion});
  const again=await call(manager,review);
  const modified=await call(manager,review+"/items/"+line.id,{
    expectedRowVersion:again.rowVersion,itemUnitId:potato.unitId,requestedQuantity:"240",
  },200,"PATCH");
  await call(manager,review+"/approve",{fulfillmentKind:"daily",expectedRowVersion:modified.rowVersion});
  const b=await batch(requestId,true);
  const check = {...input(b),operationId:randomUUID(),counts:[
    {itemId:potato.itemId,unitId:potato.unitId,quantity:"40",factor:"1"},
    {itemId:milk.itemId,unitId:milk.unitId,quantity:"0",factor:"1"},
    {itemId:oil.itemId,unitId:oil.unitId,quantity:"4",factor:"1"},
  ]};
  await call(worker,"/operations/inspection",{...check,counts:check.counts.slice(0,2)},400);
  await call(worker,"/operations/inspection",{...check,counts:check.counts.map((c,i)=>i===1?{...c,quantity:""}:c)},400);
  expect(await db.warehouseRun.findUnique({where:{id:check.operationId}})).toBeNull();
  await call(worker,"/operations/inspection",check);
  await call(worker,"/operations/inspection",check);
  const inspected=await batch(requestId);
  expect(inspected.groups.find(g=>g.itemId===milk.itemId)).toMatchObject({available:"0",buy:"72"});
  const edit = {...input(inspected),action:"edit",lineId:line.id,unitId:potato.packId,quantity:"24"};
  await call(warehouse,"/operations/warehouse",edit);
  await call(warehouse,"/operations/warehouse",edit,409);
  const adjusted=await batch(requestId);
  expect(adjusted.groups.find(g=>g.itemId===potato.itemId)).toMatchObject({available:"40",buy:"200"});
  const notices=await db.notification.findMany({where:{recipientUserId:sessions[manager].id,type:"warehouse.adjusted"}});
  expect(notices).toHaveLength(1);
  expect(notices[0].payload).toMatchObject({requestId, reason:expect.stringContaining("24 كيس")});
  const submissions=await db.auditLog.findMany({where:{entityId:requestId,action:{in:["first_submitted","returned_request_resubmitted"]}}});
  expect(submissions).toHaveLength(2);
  for (const [action,qty] of [["first_submitted","255"],["returned_request_resubmitted","250"]]) {
    expect(submissions.find(row=>row.action===action)?.afterData).toMatchObject({
      branchId, submissionVersion:expect.any(Number), submittedOnThisAttempt:expect.any(String),
      snapshots:expect.arrayContaining([expect.objectContaining({id:line.id,snapshot:expect.objectContaining({
        requestedQuantity:qty,itemIdSnapshot:potato.itemId,itemUnitIdSnapshot:potato.unitId,
      })})]),
    });
  }
  expect((await db.requestItem.findUniqueOrThrow({where:{id:line.id}})).requestedQuantity.toFixed()).toBe("240");
  const allocation = {...input(adjusted),action:"assign",requestId:null,itemId:potato.itemId,basis:"last",
    shares:[{supplierId,quantity:"120"},{supplierId:alternative,quantity:"80"}]};
  await call(warehouse,"/operations/warehouse",allocation);
  await call(warehouse,"/operations/warehouse",{...input(await batch(requestId)),action:"defaults"});
  const issue={...input(await batch(requestId)),action:"issue"};
  await call(warehouse,"/operations/issue",issue);
  await call(warehouse,"/operations/issue",issue,409);
  const sheets=await db.warehouseSheet.findMany({where:{runId:check.operationId}});
  expect(sheets).toHaveLength(2);
  const issued=sheets.flatMap(s=>{
    expect(s.number).toMatch(/^Pur-\d{4}-\d{4,}$/);
    const rows=s.snapshot as Array<Record<string,string>>;
    expect(rows.every(r=>r.supplierId===s.supplierId)).toBe(true);
    return rows;
  });
  expect(issued).toHaveLength(3);
  const agentRole=await db.role.findUniqueOrThrow({where:{code:"purchase_agent"}});
  const agent=await db.user.create({data:{username:"batch-"+tag,passwordHash:"disabled",roles:{create:{roleId:agentRole.id}}}});
  const parts=sheets.flatMap(sheet=>(sheet.snapshot as Array<Record<string,string>>).map(row=>({
    sheetId:sheet.id,lineKey:row.sheetLineId,quantity:row.quantity,
  })));
  const command={operationId:randomUUID(),runId:check.operationId,revision:0,agentId:agent.id,parts};
  await call(warehouse,"/operations/assignments",command);
  expect(await db.purchaseAssignment.count({where:{agentId:agent.id}})).toBe(3);
  expect(await call("purchase_agent","/operations/my-assignments")).toEqual([]);
  const balances=await call(warehouse,"/operations/assignments?runId="+check.operationId);
  expect(balances.sheets.flatMap((s:{lines:{free:string}[]})=>s.lines.map(l=>l.free))).toEqual(["0","0","0"]);
  expect(new Set(issued.map(r=>r.sheetLineId)).size).toBe(3);
  expect(issued.every(r=>r.sheetLineId && r.requestId===requestId && r.branchId===branchId && r.factor==="1")).toBe(true);
  const split=issued.filter(r=>r.requestItemId===line.id);
  expect(split.map(r=>r.quantity).sort()).toEqual(["120","80"]);
  expect(split.every(r=>r.itemUnitId===potato.unitId)).toBe(true);
  expect(issued.find(r=>r.itemId===milk.itemId)?.quantity).toBe("72");
  expect(await db.purchaseReceipt.count({where:{itemId:{in:[potato.itemId,milk.itemId,oil.itemId]}}})).toBe(0);
},120000);

it("SP-03 bypasses inspection for a monthly order and never assumes an unknown balance is zero", async () => {
  const pending=await submit([{item:milk,quantity:"72"}]);
  await call(manager,"/manager/requests/"+pending.id+"/approve",{
    fulfillmentKind:"monthly",expectedRowVersion:pending.rowVersion,
  });
  const inspection=await call(worker,"/operations/inspection");
  expect(inspection.batches).toHaveLength(0);
  const monthly=await batch(pending.id);
  expect(monthly.kind).toBe("monthly");
  expect(monthly.groups[0]).toMatchObject({available:null,suggested:null,buy:null});
  const first=await call(warehouse,"/operations/warehouse",{...input(monthly),action:"defaults"});
  const unknown=await batch(pending.id);
  expect(first.batch).toEqual(unknown);
  expect(first.batch.orders[0].version).toBe(monthly.orders[0].version + 1);
  await call(warehouse,"/operations/issue",{...input(unknown),action:"issue"},400);
  const saved=await call(warehouse,"/operations/warehouse",{...input(unknown),action:"buy",itemId:milk.itemId,quantity:"45"});
  const manual = await batch(pending.id);
  expect(saved.batch).toEqual(manual);
  expect(manual.groups[0]).toMatchObject({available:null,suggested:null,buy:"45"});
  await call(warehouse,"/operations/warehouse",{...input(manual),action:"defaults"});
  const ready = await batch(pending.id);
  const issue = {...input(ready),action:"issue"};
  const unit = await db.itemUnit.findUniqueOrThrow({where:{id:milk.unitId}});
  const link = { itemId_supplierId: {itemId:milk.itemId, supplierId} };
  await db.itemSupplier.update({where:link,data:{
    referenceCost:"3.75",referenceSource:"Test",referenceUnitId:unit.unitId,
  }});
  const prices=await call(warehouse,"/operations/prices?ids="+pending.id);
  expect(prices[milk.itemId]).toContainEqual(expect.objectContaining({
    id:supplierId,last:null,average:null,reference:"3.75",
  }));
  await db.itemSupplier.update({where:link,data:{referenceCost:"4.25"}});
  // A supplier disabled after assignment must never be issued from cached prices.
  await db.supplier.update({where:{id:supplierId},data:{status:"inactive"}});
  try {
    await call(warehouse,"/operations/issue",issue,409);
    expect(await db.warehouseSheet.count({where:{runId:ready.id}})).toBe(0);
  } finally {
    await db.supplier.update({where:{id:supplierId},data:{status:"active"}});
  }
  const confirmed=await call(warehouse,"/operations/issue",issue);
  const archive=await call(warehouse,"/operations/warehouse?view=issued");
  expect(archive.batches.find((b:Batch)=>b.id===ready.id)).toEqual(confirmed.batch);
  expect(confirmed.batch.sheets[0].number).toMatch(/^Pur-/);
  expect(confirmed.batch.sheets[0].snapshot[0].cost).toBe("4.25");
  const quantity = await db.reportQuantitySummary.findMany({ where: { requestId: pending.id, kind: "issued" } });
  expect(quantity).toHaveLength(1);
  expect(quantity[0].quantity.toFixed()).toBe("45");
  expect(quantity[0].supplierId).toBe(supplierId);
  expect(await db.reportQuantitySummary.count({ where: { requestId: pending.id, kind: "received" } })).toBe(0);
  await call(warehouse,"/operations/issue",issue,409);
  const sheets = await db.warehouseSheet.findMany({where:{runId:ready.id}});
  expect(sheets).toHaveLength(1);
  expect(sheets[0]?.snapshot).toEqual([expect.objectContaining({
    requestId:pending.id,branchId,itemId:milk.itemId,quantity:"45",sheetLineId:expect.any(String),
  })]);
  const dispatch=await call(warehouse,"/operations/assignments?runId="+ready.id);
  expect(dispatch.sheets[0].lines[0]).toMatchObject({free:"45",lineKey:(sheets[0].snapshot as {sheetLineId:string}[])[0].sheetLineId});
  expect(await db.purchaseReceipt.count({where:{itemId:milk.itemId}})).toBe(0);
});

it("SP-002 splits a frozen line, handles retries, transfers and concurrent managers",async()=>{
  const path="/operations/assignments",mine="/operations/my-assignments",rep="purchase_agent";
  const run=await db.warehouseRun.create({data:{kind:"monthly",state:{},issuedAt:new Date(),createdByUserId:sessions[warehouse].id}});
  const supplier=await db.supplier.findUniqueOrThrow({where:{id:supplierId}});
  const requestNumber="TEST-"+randomUUID();
  await db.requestRecord.create({data:{warehouseRunId:run.id,requestNumber,branchId,createdByUserId:sessions[employee].id,
    fulfillmentKind:"monthly",status:"completed",approvedAt:new Date(),
    items:{create:{branchItemIdSnapshot:milk.branchItemId,itemIdSnapshot:milk.itemId,itemUnitIdSnapshot:milk.unitId,
      supplierIdSnapshot:supplierId,supplierCodeSnapshot:supplier.supplierCode,supplierNameSnapshot:supplier.supplierName,
      requestedQuantity:45,baseQuantitySnapshot:45,conversionFactorSnapshot:1}}}});
  const legacy={name:"حليب",sku:"milk"+tag,request:requestNumber,branch:"SP1",unit:"حبة",quantity:"45",supplier:supplier.supplierName,cost:"4"};
  const sheet=await db.warehouseSheet.create({data:{runId:run.id,supplierId,number:"SP-"+tag,snapshot:[legacy,{...legacy,unit:"?"}]}});
  const runId=sheet.runId, get=path+"?runId="+runId;
  const role=await db.role.findUniqueOrThrow({where:{code:rep}});
  const password=randomUUID();
  const second=await db.user.create({data:{username:"second-"+tag,passwordHash:await argon2.hash(password),roles:{create:{roleId:role.id}}}});
  const login=await app.inject({method:"POST",url:prefix+"/auth/login",remoteAddress:"127.0.0.23",payload:{username:second.username,password}});
  expect(login.statusCode).toBe(201);
  const secondTasks=async()=> (await app.inject({method:"GET",url:prefix+mine,remoteAddress:"127.0.0.23",
    headers:{cookie:String(login.headers["set-cookie"]).split(";")[0]}})).json();
  const board=await call(warehouse,get);
  expect(board.agents.length).toBeGreaterThanOrEqual(2);
  expect(board.sheets[0].blocked).toBe(1);
  const line=board.sheets[0].lines[0];
  expect(line.lineKey).toBe("legacy-0");
  const part={sheetId:sheet.id,lineKey:line.lineKey,quantity:"20.123456"};
  const a={operationId:randomUUID(),runId,agentId:sessions[rep].id,revision:0,parts:[part]};
  for(const r of [employee,manager,worker,assistant,rep,"data_entry"] as const){
    await call(r,get,undefined,403);await call(r,path,a,403);
  }
  await call(warehouse,path,{...a,parts:[part,part]},400);
  await call(warehouse,path,{...a,agentId:sessions[worker].id},400);
  await call(warehouse,path,{...a,parts:[part,{...part,lineKey:randomUUID()}]},409);
  expect((await call(warehouse,path,a)).revision).toBe(1);
  expect((await call(warehouse,path,a)).replay).toBe(true);
  await call(warehouse,path,{...a,agentId:second.id},409);
  const tasks=await call(rep,mine);
  expect(tasks).toHaveLength(1);
  expect(Object.keys(tasks[0]).sort()).toEqual(["id","itemId","version","number","supplier","supplierId","runId","event","name","sku","unit","quantity"].sort());
  expect(tasks[0].itemId).toBe(milk.itemId);
  expect(tasks[0].quantity).toBe(part.quantity);
  expect(await secondTasks()).toEqual([]);
  const split={...a,operationId:randomUUID(),agentId:second.id,revision:1};
  await call(admin,path,{...split,parts:[{...part,quantity:"24.876545"}]},409);
  await call(admin,path,split);
  const transfer={...split,revision:2,operationId:randomUUID(),fromAgentId:a.agentId};
  await call(warehouse,path,transfer,400);
  await call(warehouse,path,{...transfer,reason:"swap",parts:[{...part,quantity:"21"}]},409);
  const race=await Promise.all([warehouse,admin].map(r=>app.inject({method:"POST",url:prefix+path,
    headers:sessions[r as Role].headers,remoteAddress:sessions[r as Role].ip,payload:{...transfer,operationId:randomUUID(),reason:"swap"}})));
  expect(race.map(x=>x.statusCode).sort()).toEqual([201,409]);
  expect(await call(rep,mine)).toEqual([]);
  const after=await call(warehouse,get);
  expect(after.history).toHaveLength(3);
  expect(await secondTasks()).toEqual([expect.objectContaining({quantity:"40.246912",version:2})]);
  expect(after.sheets[0].lines[0]).toMatchObject({free:"4.753088",shares:[{quantity:"40.246912",version:2}]});
  const eventPath="/operations/task-events";
  const mark={operationId:randomUUID(),runId,assignmentId:tasks[0].id,assignmentVersion:1,deviceId:randomUUID(),
    sequence:1,offsetMinutes:180,actedAt:"2026-10-01T05:20:00.000Z",status:"purchased"};
  for(const role of [employee,manager,warehouse,worker,"data_entry",assistant] as const) await call(role,eventPath,mark,403);
  await call(rep,eventPath,mark,409);
  await call(rep,eventPath,mark,409);
  expect((await call(warehouse,get)).events).toMatchObject([{conflict:true,status:"purchased"}]);
  const task=(await secondTasks())[0];
  expect(task.event).toBeNull();
  await call(rep,eventPath,{...mark,assignmentId:task.id,operationId:randomUUID()},403);
  const send=(payload:object)=>app.inject({method:"POST",url:prefix+eventPath,remoteAddress:"127.0.0.23",
    headers:{cookie:String(login.headers["set-cookie"]).split(";")[0],origin:"http://localhost:5173","x-csrf-token":login.json().csrfToken},payload});
  const exception={...mark,operationId:randomUUID(),assignmentId:task.id,assignmentVersion:2,sequence:2,status:"deferred"};
  expect((await send(exception)).statusCode).toBe(400);
  expect((await send({...exception,note:"later"})).statusCode).toBe(201);
  const buy={...mark,operationId:randomUUID(),assignmentId:task.id,assignmentVersion:3,sequence:3};
  expect((await send({...buy,quantity:4})).statusCode).toBe(400);
  const first=await send(buy), retry=await send(buy);
  expect(first.statusCode).toBe(201);
  expect(retry.json()).toEqual(first.json());
  expect(first.json().receivedAt).not.toBe(buy.actedAt);
  expect((await send({...buy,sequence:5})).statusCode).toBe(409);
  expect((await secondTasks())[0].event.status).toBe("purchased");
  expect(await db.purchaseTaskEvent.count({where:{assignmentId:task.id}})).toBe(2);
  const done=await call(admin,get);
  expect(done.trips[0].visits[0]).toMatchObject({count:1,first:buy.actedAt});
  await call(warehouse,path,{...a,fromAgentId:second.id,revision:done.revision,reason:"late",operationId:randomUUID()},409);
  expect((await db.warehouseSheet.findUniqueOrThrow({where:{id:sheet.id}})).snapshot).toEqual(sheet.snapshot);
  await db.userBranchScope.deleteMany({where:{userId:sessions[warehouse].id,branchId}});
  try{ await call(warehouse,get,undefined,403); }finally{
    await db.userBranchScope.create({data:{userId:sessions[warehouse].id,branchId}});
  }
});

it("keeps grouped warehouse notices and the returned batch inside each account's branch scope", async () => {
  const link = await db.branchItem.create({data:{branchId:other,itemId:milk.itemId}});
  const supplier = await db.supplier.findUniqueOrThrow({where:{id:supplierId}});
  const ids: string[] = [];
  for (const [branch, branchItemId] of [[branchId,milk.branchItemId],[other,link.id]]) {
    const row = await db.requestRecord.create({ data: {
      branchId:branch, createdByUserId:sessions[admin].id, requestNumber:"TEST-"+randomUUID(),
      fulfillmentKind:"monthly", status:"sent_to_warehouse", approvedAt:new Date(),
      items:{create:{branchItemIdSnapshot:branchItemId,itemIdSnapshot:milk.itemId,itemUnitIdSnapshot:milk.unitId,
        supplierIdSnapshot:supplierId,supplierCodeSnapshot:supplier.supplierCode,supplierNameSnapshot:supplier.supplierName,
        requestedQuantity:2,baseQuantitySnapshot:2,conversionFactorSnapshot:1}},
    }});
    ids.push(row.id);
  }
  const all=await call(admin,"/operations/warehouse");
  const pending = all.batches.find((b:Batch)=>b.kind==="monthly" && !b.id);
  const op={...input(pending),action:"buy",itemId:milk.itemId,quantity:"3"};
  await call(warehouse,"/operations/warehouse",op,409);
  const saved=await call(admin,"/operations/warehouse",op);
  expect(saved.batch.orders.map((r:{id:string})=>r.id).sort()).toEqual([...ids].sort());
  const limited=await call(warehouse,"/operations/warehouse");
  expect(limited.batches.some((b:Batch)=>b.id===saved.batch.id)).toBe(false);
  await call(warehouse,"/operations/warehouse",{...op,...input(saved.batch)},403);
  const notices=await db.notification.findMany({where:{type:"warehouse.adjusted",
    recipientUserId:{in:[sessions[manager].id,sessions[admin].id,sessions[worker].id]}}});
  const received=(role:Role)=>notices.filter(n=>n.recipientUserId===sessions[role].id)
    .map(n=>(n.payload as {requestId:string}).requestId).filter(id=>ids.includes(id)).sort();
  expect(received(manager)).toEqual([ids[0]]);
  expect(received(admin)).toEqual([...ids].sort());
  expect(received(worker)).toEqual([]);
});

it("SP-01 limits administrator photo writes to items of the selected branch and audits the actor", async () => {
  const key = "test/" + tag + ".webp";
  const store = vi.spyOn(app.get(StorageService), "putItemImage").mockResolvedValue(key);
  const upload = (branch: string) => request(app.getHttpServer())
    .post(prefix + "/item-photos/branches/" + branch + "/items/" + potato.itemId + "/image")
    .set(sessions[admin].headers)
    .set("x-rom-image-operation", randomUUID())
    .set("x-rom-image-base", "-")
    .attach("file", Buffer.from("fixture for storage stub"), {filename:"test.png", contentType:"image/png"});
  try {
    expect((await upload(other)).status).toBe(404);
    expect(store).not.toHaveBeenCalled();
    expect((await upload(branchId)).status).toBe(201);
    expect((await upload(branchId)).status).toBe(409);
    expect(store).toHaveBeenCalledTimes(1);
    const log = await db.auditLog.findFirstOrThrow({where:{
      entityId:potato.itemId, actorUserId:sessions[admin].id, action:"image_replaced",
    }});
    expect(log.afterData).toMatchObject({branchId});
  } finally {
    store.mockRestore();
    await db.item.updateMany({where:{id:potato.itemId,imageObjectKey:key},data:{imageObjectKey:null}});
  }
});

it("DB-003 rejects a partially invalid cart, refreshes changed snapshots together and accepts a replay once", async () => {
  const draft = await call(employee, "/requisitions", { branchId });
  const path = "/requisitions/" + draft.id;
  let version = draft.rowVersion;
  for (const item of [potato, milk, oil]) {
    const line = await call(employee, path + "/items", {
      branchItemId: item.branchItemId, itemUnitId: item.packId, requestedQuantity: "2.5", expectedRowVersion: version,
    });
    version = line.rowVersion;
  }
  const headers = sessions[employee].headers;
  sessions[employee].headers = {
    ...headers, "x-cart-actor": sessions[employee].id, "x-cart-generation": "3", "x-cart-operation": randomUUID(),
  };
  const send = (status: number) => call(employee, path + "/submit", { expectedRowVersion: version }, status);
  const notices = () => db.notification.findMany({ where: {
    type: "request.pending_approval", payload: { path: "$.requestId", equals: draft.id },
  } });
  const newOwner = { where: { id: potato.itemId }, data: { defaultSupplierId: alternative } };
  try {
    await db.item.update(newOwner);
    await db.itemUnit.update({ where: { id: milk.packId }, data: { conversionFactorToBase: "12.345678" } });
    await db.branchItem.update({ where: { id: oil.branchItemId }, data: { status: "inactive" } });
    await send(400);
    await db.branchItem.update({ where: { id: oil.branchItemId }, data: { status: "active" } });
    await db.itemUnit.update({ where: { id: oil.packId }, data: { status: "inactive" } });
    await send(400);
    expect(await db.requestRecord.findUniqueOrThrow({ where: { id: draft.id } }))
      .toMatchObject({ status: "draft", rowVersion: version, submittedAt: null });
    expect(await db.requestItem.count({ where: { requestId: draft.id, supplierIdSnapshot: alternative } })).toBe(0);
    expect(await notices()).toHaveLength(0);
    await db.itemUnit.update({ where: { id: oil.packId }, data: { status: "active" } });
    await send(201);
    await send(201);
    const lines = await db.requestItem.findMany({ where: { requestId: draft.id } });
    expect(lines).toHaveLength(3);
    const saved = (p: Product) => lines.find(l => l.itemIdSnapshot === p.itemId)!;
    expect(saved(potato).supplierIdSnapshot).toBe(alternative);
    expect(saved(potato).baseQuantitySnapshot.toFixed()).toBe("25");
    expect(saved(milk).supplierIdSnapshot).toBe(supplierId);
    expect(saved(milk).conversionFactorSnapshot.toFixed()).toBe("12.345678");
    expect(saved(milk).baseQuantitySnapshot.toFixed()).toBe("30.864195");
    expect(saved(oil).baseQuantitySnapshot.toFixed()).toBe("10");
    const logs = await db.auditLog.findMany({ where: { entityId: draft.id, action: "first_submitted" } });
    expect(logs).toHaveLength(1);
    for (const data of [logs[0].beforeData, logs[0].afterData]) {
      expect((data as { snapshots: unknown[] }).snapshots).toHaveLength(3);
    }
    const received = (await notices()).filter(n => n.recipientUserId === sessions[manager].id);
    expect(received).toHaveLength(1);
    expect(received[0].payload).toMatchObject({ requestId: draft.id, branch: { id: branchId } });
  } finally {
    sessions[employee].headers = headers;
    await db.item.update({ where: { id: potato.itemId }, data: { defaultSupplierId: supplierId } });
    await db.itemUnit.update({ where: { id: milk.packId }, data: { conversionFactorToBase: 24 } });
    await db.itemUnit.update({ where: { id: oil.packId }, data: { status: "active" } });
    await db.branchItem.update({ where: { id: oil.branchItemId }, data: { status: "active" } });
  }
});

it("DB-003 keeps pagination, scoped totals, search and logos consistent across both inbox views", async () => {
  const initial = await call(manager, "/operations/inbox");
  const history = await call(manager, "/operations/inbox?history=1");
  const key = "DB003-" + tag;
  const seed = { branchId, createdByUserId: sessions[employee].id, submittedAt: new Date() };
  const logo = "data:image/png;base64,c2FtcGxl";
  await db.branchPosSettings.create({ data: { branchId, categoryOrder: [], logoDataUrl: logo } });
  await db.branchPosSettings.create({ data: { branchId: other, categoryOrder: [], logoDataUrl: "outside" } });
  await db.requestRecord.createMany({ data: [
    ...Array.from({ length: 16 }, (_, i) => ({
      ...seed, requestNumber: key + "-" + i, status: "pending_approval" as const,
    })),
    { ...seed, requestNumber: key + "-out", status: "pending_approval", branchId: other },
    { ...seed, requestNumber: key + "-rejected", status: "rejected" },
    { ...seed, requestNumber: key + "-returned", status: "returned" },
    { ...seed, requestNumber: key + "-draft", status: "draft", submittedAt: null },
  ] });
  const page = await call(manager, "/operations/inbox");
  expect(page).toMatchObject({ total: initial.total + 16, pending: initial.pending + 16,
    accepted: initial.accepted, rejected: initial.rejected + 1 });
  expect(page.logos).toEqual({ [branchId]: logo });
  const search = await call(manager, "/operations/inbox?q=" + key + "&page=2");
  expect(search).toMatchObject({ total: 16, pending: page.pending });
  expect(search.orders).toHaveLength(1);
  const empty = await call(manager, "/operations/inbox?q=" + key + "&page=3");
  expect(empty).toMatchObject({ total: 16, orders: [], logos: {}, items: {} });
  const reviewed = await call(manager, "/operations/inbox?history=1");
  expect(reviewed.total).toBe(history.total + 2);
  const filtered = await call(manager, "/operations/inbox?history=1&q=" + key + "-returned");
  expect(filtered).toMatchObject({ total: 1, pending: page.pending, rejected: page.rejected });
  expect(filtered.orders[0].status).toBe("returned");
});

it("SP-004 keeps source bytes, versions and prices separate and restricts learning", async () => {
  const engine = await import("../apps/api/src/invoice-engine.js");
  const { emptyRaw } = engine;
  const { createRequire } = await import("node:module");
  const apiRequire = createRequire(new URL("../apps/api/package.json", import.meta.url));
  const { PDFDocument } = apiRequire("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.addPage();
  const bytes = Buffer.from(await doc.save());
  const entry = "data_entry";
  expect(process.env.ROM_INVOICE_BUCKET).toBeFalsy();
  const upload = async (b: Buffer, sample = false) => {
    const boundary = "rom" + tag;
    return app.inject({
      method: "POST",
      url: prefix + "/invoices" + (sample ? "?sample=1" : ""),
      headers: { ...sessions[entry].headers, "content-type": "multipart/form-data; boundary=" + boundary },
      remoteAddress: sessions[entry].ip,
      payload: Buffer.concat([
        Buffer.from(
          "--" +
            boundary +
            '\r\nContent-Disposition: form-data; name="file"; filename="test.pdf"\r\nContent-Type: application/pdf\r\n\r\n'
        ),
        b,
        Buffer.from("\r\n--" + boundary + "--\r\n"),
      ]),
    });
  };
  await call("purchase_agent", "/invoices", undefined, 403);
  await call(warehouse, "/invoices", undefined, 403);
  expect((await upload(Buffer.from("corrupt"))).statusCode).toBe(400);
  const response = await upload(bytes);
  expect(response.statusCode, response.body).toBe(201);
  const { id } = response.json(),
    path = "/invoices/" + id;
  expect((await upload(bytes)).json()).toMatchObject({ id, duplicate: true });
  const initial = await call(entry, path);
  expect(initial.files[0].pages).toBe(2);
  const file = "/invoices/file/" + initial.files[0].id;
  await call("purchase_agent", file, undefined, 403);
  const downloaded = await app.inject({
    method: "GET",
    url: prefix + file,
    headers: sessions[entry].headers,
    remoteAddress: sessions[entry].ip,
  });
  expect(downloaded.rawPayload.equals(bytes)).toBe(true);
  const before = await db.purchaseReceipt.count();
  const buyer = "310000000000099";
  const buyerState = (await call(admin, "/invoices")).settings.buyer;
  const body = { taxNumber: buyer, revision: buyerState.revision };
  await call(entry, "/invoices/buyer", body, 403);
  await call(admin, "/invoices/buyer", { ...body, taxNumber: "123" }, 400);
  await call(admin, "/invoices/buyer", { ...body, taxNumber: "310 000 000 000 099" });
  expect((await call(admin, "/invoices")).settings.buyer.taxNumber).toBe(buyer);
  await call(admin, "/invoices/buyer", body, 409);
  await call(admin, "/admin/suppliers/" + supplierId, { taxNumber: buyer }, 400, "PATCH");
  const raw = {
    ...emptyRaw(),
    date: "2026-12-01",
    currency: "SAR",
    supplier: "مورد اختبار A",
    supplierCode: "A" + tag,
    reference: tag,
    discount: "0",
    net: "360",
    tax: "0",
    total: "360",
    items: [
      {
        ...emptyRaw().items[0],
        name: "حليب تجريبي",
        price: "120",
        quantity: "3",
        unit: "كرتون",
        pack: "24",
        taxRate: "0",
        included: false,
        discount: "0",
        page: 2,
      },
    ],
  };
  // A valid mapping should be learnable even when another line is incomplete.
  const partialFile = await PDFDocument.create();
  partialFile.addPage([401, 602]);
  const trainingId = (await upload(Buffer.from(await partialFile.save()))).json().id;
  const trainingPath = "/invoices/" + trainingId;
  const printed = {
    ...raw, taxNumber: buyer, reference: tag + "-training", supplier: "مصدر للتدريب " + tag, supplierCode: null,
    items: [
      { ...raw.items[0], name: "صندوق تدريبي " + tag, page: 1 },
      { ...raw.items[0], name: "بند ناقص", unit: null, page: 1 },
    ],
  };
  await call(entry, trainingPath, { action: "import", version: 1, data: printed });
  expect((await call(entry, trainingPath)).draft).toMatchObject({ taxNumber: null, buyerTaxNumber: buyer });
  const mapped = {
    ...(await call(entry, trainingPath)).draft, supplierId, proposeSupplier: true, taxNumber: buyer,
    items: [
      { ...printed.items[0], itemId: milk.itemId, factor: "24", confirmed: true, propose: true },
      { ...printed.items[1], itemId: null, factor: null },
    ],
  };
  await call(entry, trainingPath, { action: "draft", version: 3,
    data: { ...mapped, items: [{ ...mapped.items[0], confirmed: false }, mapped.items[1]] } });
  await call(entry, trainingPath, { action: "propose", version: 4, data: mapped }, 400);
  await call(entry, trainingPath, { action: "draft", version: 4, data: mapped });
  await call(warehouse, trainingPath, { action: "propose", version: 5 }, 403);
  await call(entry, trainingPath, { action: "propose", version: 5 });
  await call(entry, trainingPath, { action: "propose", version: 5 }, 409);
  const draftAfter = await call(entry, trainingPath);
  const sellerProposal = await db.invoiceSupplierRule.findFirstOrThrow({ where: { invoiceId: trainingId } });
  expect(sellerProposal.source).toMatchObject({ taxNumber: null });
  expect(draftAfter.draft).toMatchObject({ buyerTaxNumber: buyer, taxNumber: null });
  expect(draftAfter).toMatchObject({
    version: 6, status: "attention", purchaseDraft: null,
    draft: { proposeSupplier: false, submittedRules: { supplier: true, positions: [1] } },
  });
  const preview = trainingPath + "/preview?version=6";
  await call(warehouse, preview, undefined, 403);
  await call(entry, trainingPath + "/preview?version=5", undefined, 409);
  expect((await call(entry, preview)).supplier).toBeNull();
  const seller = await db.invoiceSupplierRule.findFirstOrThrow({ where: { invoiceId: trainingId } });
  const learned = await db.invoiceRule.findFirstOrThrow({ where: { invoiceId: trainingId } });
  const sellerPath = "/invoices/rules/" + seller.id;
  const linePath = "/invoices/rules/" + learned.id;
  await call(entry, sellerPath, { kind: "supplier", status: "approved" }, 403);
  await call(warehouse, sellerPath, { kind: "supplier", status: "approved" });
  await call(warehouse, linePath, { status: "approved" });
  const previewed = await call(admin, preview);
  expect(previewed.alias).toBe(true);
  expect(previewed.items[0]).toMatchObject({ factor: "24", conversion: true, evidence: "memory" });
  expect(previewed.items[1].conversion).toBe(false);
  expect((await call(admin, trainingPath)).version).toBe(6);
  expect(await db.invoiceJob.count({ where: { invoiceId: trainingId } })).toBe(0);
  expect(await call(admin, trainingPath + "/version/2")).toEqual(printed);
  await call(admin, trainingPath, { action: "draft", version: 6, data: mapped });
  await call(admin, trainingPath, { action: "propose", version: 7 });
  expect(await db.invoiceSupplierRule.count({ where: { invoiceId: trainingId } })).toBe(1);
  expect(await db.invoiceRule.count({ where: { invoiceId: trainingId } })).toBe(1);
  await call(warehouse, sellerPath, { kind: "supplier", status: "withdrawn" });
  await call(warehouse, linePath, { status: "withdrawn" });
  await call(admin, trainingPath, { action: "draft", version: 8, data: mapped });
  await call(admin, trainingPath, { action: "propose", version: 9 });
  await call(admin, trainingPath, { action: "draft", version: 10,
    data: { ...mapped, supplier: "تصحيح " + tag, proposeSupplier: false } });
  const stale = await db.invoiceSupplierRule.findFirstOrThrow({ where: { invoiceId: trainingId, status: "pending" } });
  await call(warehouse, "/invoices/rules/" + stale.id, { kind: "supplier", status: "approved" }, 409);
  await call(warehouse, "/invoices/rules/" + stale.id, { kind: "supplier", status: "rejected" });
  const staleItem = await db.invoiceRule.findFirstOrThrow({ where: { invoiceId: trainingId, status: "pending" } });
  await call(warehouse, "/invoices/rules/" + staleItem.id, { status: "approved" }, 409);
  await call(warehouse, "/invoices/rules/" + staleItem.id, { status: "rejected" });
  expect(await db.purchaseReceipt.count()).toBe(before);
  await call(
    entry,
    path,
    {
      action: "draft",
      version: 1,
      data: {
        ...raw,
        supplierId,
        history: null,
        reason: null,
        items: [{ ...raw.items[0], itemId: milk.itemId, factor: "24" }],
      },
    },
    409
  );
  await call(
    entry,
    path,
    { action: "import", version: 1, data: { ...raw, items: [{ ...raw.items[0], page: 3 }] } },
    400
  );
  // Interrupt matching after JSON persistence, then recover from that same immutable input.
  const interrupted = await upload(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    )
  );
  expect(interrupted.statusCode).toBe(201);
  const recover = "/invoices/" + interrupted.json().id;
  const recoveredRaw = { ...raw, reference: tag + "-recovered", items: [{ ...raw.items[0], page: 1 }] };
  const outage = vi.spyOn(engine, "processInvoice").mockRejectedValueOnce(new Error("test interruption"));
  try {
    await call(entry, recover, { action: "import", version: 1, data: recoveredRaw }, 500);
  } finally {
    outage.mockRestore();
  }
  expect(await call(entry, recover)).toMatchObject({ version: 2, draft: null, status: "attention" });
  expect(await call(entry, recover + "/version/2")).toEqual(recoveredRaw);
  await call(entry, recover, { action: "process", version: 2 });
  expect((await call(entry, recover)).draft.reference).toBe(recoveredRaw.reference);
  await call(entry, path, { action: "import", version: 1, data: raw });
  const extracted = await call(entry, path);
  expect(extracted.status).toBe("attention");
  await call(entry, path, { action: "process", version: 1 }, 409);
  const data = {
    ...extracted.draft,
    supplierId,
    items: [{ ...extracted.draft.items[0], itemId: milk.itemId, factor: "24", propose: true, confirmed: true }],
  };
  await call(entry, path, { action: "review", version: 3, data: { ...data, total: "361" } }, 400);
  await call(entry, path, { action: "draft", version: 3, data });
  await call(entry, path, { action: "process", version: 4 });
  expect((await call(entry, path + "/version/4")).items[0].calc.quantity).toBe("72");
  await call(entry, path, { action: "review", version: 5, data });
  expect(await call(entry, path + "/version/2")).toEqual(raw);
  expect(await call(entry, path)).toMatchObject({
    status: "reviewed",
    purchaseDraft: { version: 6, snapshot: {
      supplierId, reference: tag, totals: { total: "360.00" },
      lines: [{ itemId: milk.itemId, quantity: "3", baseQuantity: "72", unitCost: "5" }],
    } },
  });
  const drafts = await call(entry, "/invoices?status=purchases&term=" + encodeURIComponent("٣٦٠٫٠٠"));
  expect(drafts.rows.some((r: { id: string }) => r.id === id)).toBe(true);
  await call(entry, path, { action: "review", version: 5, data }, 409);
  expect(await db.invoicePurchaseDraft.count({ where: { invoiceId: id } })).toBe(1);
  await call(entry, path, { action: "draft", version: 6, data }, 409);
  const rule = (await call(warehouse, "/invoices/rules")).find((r: { invoiceId: string }) => r.invoiceId === id);
  await call(entry, "/invoices/rules/" + rule.id, { status: "approved" }, 403);
  await call(warehouse, "/invoices/rules/" + rule.id, { status: "approved" });
  await call(warehouse, "/invoices/rules/" + rule.id, { status: "rejected" }, 409);
  const historical = await db.historicalDocument.create({ data: {
    number: "MEM-" + tag, kind: "purchase", sourceStatus: "أمر شراء", contentHash: engine.digest(tag),
    lines: { create: [1, 2].map(position => ({
      position, sourceRow: position, sourceName: "حليب", quantity: position * 24, sourceUnit: "حبة",
      issues: [], sourceData: {}, reference: "ref-" + tag,
    })) },
  } });
  const [found] = await call(entry, "/invoices/lookup?kind=history&q=ref-" + tag);
  expect(found.lines.map((l: { position: number }) => l.position)).toEqual([1, 2]);
  const historicalDraft = {
    ...(await call(entry, recover)).draft,
    history: historical.number,
    supplierId, supplier: "اسم على العبوة " + tag, supplierCode: null, proposeSupplier: true,
    items: [{ ...data.items[0], page: 1, propose: false, historyPositions: [1, 2] }],
  };
  await call(entry, recover, { action: "review", version: 3, data: {
    ...historicalDraft, supplierId: alternative, history: null,
    items: [{ ...historicalDraft.items[0], historyPositions: [] }],
  } }, 400);
  await call(entry, recover, { action: "review", version: 3, data: historicalDraft }, 400);
  historicalDraft.items[0].historyNote = "ثلاث عبوات من 24";
  await call(entry, recover, { action: "review", version: 3, data: historicalDraft });
  expect(await call(entry, recover)).toMatchObject({ historicalId: historical.id, purchaseDraft: null });
  const aliasPath = "/invoices/rules?kind=supplier";
  await call(entry, aliasPath, undefined, 403);
  const alias = (await call(warehouse, aliasPath)).find((x: { invoiceId: string }) => x.invoiceId === interrupted.json().id);
  const decideAlias = "/invoices/rules/" + alias.id;
  const approve = { kind: "supplier", status: "approved" };
  await call(entry, decideAlias, approve, 403);
  const aliasInput = { ...raw, supplier: historicalDraft.supplier, supplierCode: null };
  const matchAlias = (date: string) => db.$transaction(tx => engine.processInvoice(tx, { ...aliasInput, date }, false, 2));
  expect((await matchAlias("2026-12-02")).items[0].alternatives).toEqual([]);
  await call(warehouse, decideAlias, approve);
  expect((await matchAlias("2026-11-30")).supplierId).toBeNull();
  expect(await matchAlias("2026-12-02")).toMatchObject({
    supplierId, supplierRuleId: alias.id, items: [{ itemId: milk.itemId, factor: "24", evidence: "memory" }],
  });
  const learnedSeller = (await call(admin, "/admin/suppliers/" + supplierId)).aliases.find((x: any) => x.ruleId === alias.id);
  expect(learnedSeller.name).toBe(historicalDraft.supplier);
  await call(admin, "/admin/suppliers/" + supplierId + "/aliases", { remove: learnedSeller.id }, 409);
  await call(admin, decideAlias, { kind: "supplier", status: "withdrawn" });
  expect((await matchAlias("2026-12-02")).supplierId).toBeNull();
  expect((await call(entry, recover)).draft.supplierId).toBe(supplierId);
  expect(await db.invoicePurchaseDraft.count({ where: { invoiceId: interrupted.json().id } })).toBe(0);
  await call(warehouse, decideAlias, approve, 409);
  // One completed review, without proposal checkboxes or posting a receipt.
  const first = {
    ...raw, supplier: "First printed seller " + tag, supplierCode: null, reference: tag + "-first",
    items: [{ ...raw.items[0], page: 1, name: "New carton " + tag, code: "B-" + tag }],
  };
  const reviewFile = async (width: number, source: typeof first) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([width, 650]);
    const invoiceId = (await upload(Buffer.from(await pdf.save()))).json().id;
    const route = "/invoices/" + invoiceId;
    await call(admin, route, { action: "import", version: 1, data: source });
    return { invoiceId, route, draft: (await call(admin, route)).draft };
  };
  const a = await reviewFile(441, first);
  expect(a.draft.supplierId).toBeNull();
  const selected = { ...a.draft, supplierId, items: [
    { ...a.draft.items[0], itemId: milk.itemId, confirmed: true, factor: "24" },
  ] };
  await call(entry, a.route, { action: "draft", version: 3, data: selected });
  const chosen = (await call(entry, a.route)).draft;
  await call(entry, a.route, { action: "review", version: 4, data: { ...chosen, total: "361" } }, 400);
  const sourceCount = (invoiceId: string) => Promise.all([
    db.invoiceSupplierRule.count({ where: { invoiceId } }), db.invoiceRule.count({ where: { invoiceId } }),
  ]);
  expect(await sourceCount(a.invoiceId)).toEqual([0, 0]);
  await call(entry, a.route, { action: "review", version: 4, data: chosen });
  expect((await call(entry, a.route)).draft.proposedOnReview).toEqual({ supplier: true, positions: [1] });
  const auto = await db.invoiceRule.findFirstOrThrow({ where: { invoiceId: a.invoiceId } });
  expect(auto).toMatchObject({status:"pending",decidedBy:null,source:{proposedOnReview:true}});
  const aliasProposal=await db.invoiceSupplierRule.findFirstOrThrow({where:{invoiceId:a.invoiceId}});
  expect(aliasProposal).toMatchObject({status:"pending",activeKey:null});
  expect(await db.supplierAlias.count({where:{ruleId:aliasProposal.id}})).toBe(0);
  const ruleRoute="/invoices/rules/"+auto.id;
  await call(warehouse,ruleRoute,{status:"deferred"});
  const sellerInbox = await call(warehouse,"/invoices/rules?kind=supplier&status=pending");
  const attachment = sellerInbox.find((row:any)=>row.id===aliasProposal.id).invoice.files[0].id;
  const privateFile = "/invoices/memory/file/"+attachment;
  await call(entry,privateFile,undefined,403);
  const previewResponse=await app.inject({method:"GET",url:prefix+privateFile,headers:sessions[warehouse].headers});
  expect(previewResponse.statusCode).toBe(200);
  expect(previewResponse.headers["cache-control"]).toContain("no-store");
  await call(warehouse,"/invoices/rules/"+aliasProposal.id,{kind:"supplier",status:"approved"});
  expect((await db.invoiceRule.findUniqueOrThrow({where:{id:auto.id}})).status).toBe("deferred");
  const proposalDetail = "/invoices/memory/detail?invoiceId="+a.invoiceId+"&position=1&version=5&proposal="+auto.id;
  expect((await call(warehouse,proposalDetail)).line.itemId).toBe(milk.itemId);
  await call(warehouse,ruleRoute,{status:"approved",correction:{
    itemId:milk.itemId,unit:first.items[0].unit,factor:"24"
  }});
  await call(warehouse,privateFile,undefined,404);
  const later = { ...first, date: "2026-12-02", reference: tag + "-later", total: "300", net: "300",
    items: [{ ...first.items[0], quantity: "2", price: "150" }] };
  const b = await reviewFile(442, later);
  expect(b.draft).toMatchObject({ supplierId, items: [
    { itemId: milk.itemId, evidence: "memory", factor: "24", calc: { quantity: "48" } },
  ] });
  await call(entry, b.route, { action: "review", version: 3, data: b.draft });
  expect(await sourceCount(b.invoiceId)).toEqual([0, 0]);
  const predict = (source: Parameters<typeof engine.processInvoice>[1]) =>
    db.$transaction(tx => engine.processInvoice(tx, source, false, 1));
  expect((await predict({ ...later, date: "2026-11-30" })).supplierId).toBeNull();
  expect((await predict({ ...later, items: [{ ...later.items[0], pack: "12" }] })).items[0].evidence).not.toBe("memory");
  expect((await predict({ ...later, supplier: "Other " + tag, supplierCode: "B" + tag })).items[0].evidence).not.toBe("memory");
  const missingUnit = { ...later, items: [{ ...later.items[0], unit: null }] };
  expect((await predict(missingUnit)).items[0]).toMatchObject({
    unit: null, unitSuggestion: { itemId: milk.itemId, unit: "كرتون", factor: "24" },
  });
  const fix = await reviewFile(445, { ...first, reference: tag + "-fix", date: "2026-12-03" });
  await call(admin, fix.route, { action: "review", version: 3, data: { ...fix.draft, items: [
    { ...fix.draft.items[0], itemId: milk.itemId, confirmed: true, factor: "12", propose: true },
  ] } });
  const correction = await db.invoiceRule.findFirstOrThrow({ where: { invoiceId: fix.invoiceId } });
  expect(correction).toMatchObject({ status: "pending", source: {
    previousRule: { id: auto.id, invoiceId: a.invoiceId, itemId: milk.itemId, factor: "24", effective: first.date },
  } });
  await call(warehouse, "/invoices/rules/" + correction.id, { status: "rejected" });
  expect((await predict({ ...later, date: "2026-12-04" })).items[0].factor).toBe("24");
  await call(entry, "/invoices/rules/" + auto.id, { status: "withdrawn" }, 403);
  await call(warehouse, "/invoices/rules/" + auto.id, { status: "withdrawn" });
  expect((await predict(missingUnit)).items[0].unitSuggestion).toBeNull();
  const c = await reviewFile(443, { ...first, reference: tag + "-after-withdrawal" });
  expect(c.draft.items[0].evidence).not.toBe("memory");
  await call(entry, c.route, { action: "review", version: 3, data: { ...c.draft, items: selected.items } });
  expect(await sourceCount(c.invoiceId)).toEqual([0, 0]);
  // The same printed key cannot teach two different factors in one review.
  const ambiguous = { ...first.items[0], name: "Assorted " + tag };
  const pair = await reviewFile(444, { ...first, net: "720", total: "720", items: [ambiguous, ambiguous],
    reference: tag + "-pair" });
  await call(admin, pair.route, { action: "review", version: 3, data: { ...pair.draft,
    items: ["12", "24"].map(factor => ({ ...ambiguous, itemId: milk.itemId, confirmed: true, factor })) } });
  expect(await sourceCount(pair.invoiceId)).toEqual([0, 0]);
  const aliasRule = await db.invoiceSupplierRule.findFirstOrThrow({ where: { invoiceId: a.invoiceId } });
  await call(warehouse, "/invoices/rules/" + aliasRule.id, { kind: "supplier", status: "withdrawn" });
  expect((await predict(later)).supplierId).toBeNull();
  expect(await db.purchaseReceipt.count()).toBe(before);
  // Group identical unresolved lines, protect the saved choices and guard every manager action.
  const target={invoiceId:trainingId,version:11,position:2};
  const memory="/invoices/memory/";
  await call(entry,memory+"queue",undefined,403);
  await call(entry,memory+"decide",{targets:[target],state:"deferred"},403);
  await call("branch_employee",memory+"queue",undefined,403);
  const queue=await call(warehouse,memory+"queue");
  expect(queue.rows.some((g:any)=>g.refs.some((r:any)=>r.invoiceId===trainingId&&r.position===2))).toBe(true);
  const detail=memory+"detail?invoiceId="+trainingId+"&version=11&position=2";
  await call(entry,detail,undefined,403);
  expect((await call(warehouse,detail)).line.name).toBe("بند ناقص");
  await call(warehouse,memory+"decide",{targets:[target],state:"deferred"});
  await call(warehouse,memory+"decide",{targets:[target],state:"rejected"},409);
  expect((await call(admin,memory+"queue?state=deferred")).rows.some((g:any)=>g.refs.some((r:any)=>r.invoiceId===trainingId))).toBe(true);
  const approvedMapping={itemId:milk.itemId,unit:"كرتون",factor:"24"};
  await call(warehouse,memory+"decide",{targets:[{...target,version:12}],state:"approved",mapping:approvedMapping});
  expect((await call(admin,trainingPath)).draft.items[1]).toMatchObject({...approvedMapping,confirmed:true});
  expect(await db.purchaseReceipt.count()).toBe(before);
  // Two drafts share one printed identity. A stale second draft rolls the entire decision back.
  const original = await db.invoiceRevision.findUniqueOrThrow({
    where:{invoiceId_version:{invoiceId:trainingId,version:11}},
  });
  const template = original.payload as any;
  const identical = {...template.items[1],name:"Batch "+tag,code:"QA-"+tag,unit:"كرتون"};
  const targets = [];
  for(const suffix of ["a","b"]){
    const reference="batch-"+tag+suffix;
    const items=[identical,identical];
    const copy=await db.invoice.create({data:{
      creatorId:original.actorId,number:reference,reference,fingerprint:randomUUID(),status:"attention",
      supplierId:template.supplierId,issuedOn:new Date(template.date),supplierName:template.supplier,
      files:{create:{position:1,name:"test.png",pages:1,size:1,mime:"image/png",digest:randomUUID()}},
      versions:{create:{version:1,kind:"draft",actorId:original.actorId,payload:{...template,reference,items}}},
      lines:{create:items.map((detail,i)=>({position:i+1,detail,sourceName:detail.name}))}
    }});
    targets.push({invoiceId:copy.id,position:1,version:1});
  }
  const grouped=await call(warehouse,memory+"queue?term="+tag);
  expect(grouped.rows.find((row:any)=>row.name===identical.name).refs).toHaveLength(4);
  const candidate=await db.item.findUniqueOrThrow({where:{id:milk.itemId}});
  const entryRow={...approvedMapping,invoiceId:targets[0].invoiceId,position:1,number:"batch-"+tag+"a",
    sku:candidate.sku,baseUnitId:(await db.itemUnit.findUniqueOrThrow({where:{id:milk.unitId}})).unitId,supplierId:template.supplierId,date:template.date,
    quantity:identical.quantity,price:identical.price,sourceKey:engine.ruleKey(identical)};
  const handoff={format:"rom-memory-v1",entries:[entryRow]};
  await call(entry,memory+"stats",undefined,403);
  await call(warehouse,memory+"import",handoff,403);
  await call(entry,memory+"import",handoff,403);
  expect((await call(admin,memory+"import",{...handoff,entries:[{...entryRow,price:"9999"}]})).skipped).toHaveLength(1);
  const totals=(await call(warehouse,memory+"stats")).totals;
  expect(await call(admin,memory+"import",handoff)).toEqual({added:1,existing:0,skipped:[]});
  expect(await call(admin,memory+"import",handoff)).toEqual({added:0,existing:1,skipped:[]});
  const stats=await call(warehouse,memory+"stats");
  expect(stats.totals).toMatchObject({imported:1,matched:totals.matched,pending:totals.pending});
  const imported=await call(warehouse,memory+"queue?state=imported&supplier="+template.supplierId);
  expect(imported.count).toBe(1);
  expect(imported.rows[0].refs[0]).toMatchObject({...targets[0],version:2});
  expect((await call(warehouse,memory+"queue?state=imported&supplier=unknown")).count).toBe(0);
  const importedDetail=await call(warehouse,memory+"detail?invoiceId="+entryRow.invoiceId+"&position=1&version=2");
  expect(importedDetail.suggestion).toMatchObject(approvedMapping);
  expect(importedDetail.line.itemId).toBeNull();
  targets[0].version=2;
  const batchDecision={targets,state:"approved",mapping:approvedMapping};
  await call(warehouse,memory+"decide",batchDecision,409);
  expect(await call(admin,memory+"import",{...handoff,entries:[{...entryRow,invoiceId:targets[1].invoiceId,number:"batch-"+tag+"b"}]}))
    .toMatchObject({added:1});
  targets[1].version=2;
  await call(warehouse,memory+"decide",{...batchDecision,targets:[targets[0],{...targets[1],version:1}]},409);
  expect(await db.invoiceRule.count({where:{invoiceId:{in:targets.map(t=>t.invoiceId)}}})).toBe(0);
  expect(await call(warehouse,memory+"decide",batchDecision)).toMatchObject({lines:2,documents:2});
  for(const t of targets){
    const unchanged=await db.invoiceLine.findUniqueOrThrow({where:{invoiceId_position:{invoiceId:t.invoiceId,position:2}}});
    expect(unchanged.detail).toEqual(identical);
  }
  await call(warehouse,memory+"decide",{targets:[{...targets[0],position:2,version:3}],state:"rejected"});
  await call(warehouse,memory+"decide",{targets:[{...targets[1],position:2,version:3}],state:"missing"});
  expect((await call(warehouse,memory+"queue?state=missing")).count).toBe(1);
  const afterStats=(await call(warehouse,memory+"stats")).totals;
  expect(afterStats).toMatchObject({imported:0,missing:1,matched:totals.matched+2,pending:totals.pending-4});
  expect((await call(admin,memory+"import",handoff)).skipped).toHaveLength(1);
  const rejected=await call(warehouse,memory+"queue?state=rejected");
  expect(rejected.rows.some((row:any)=>row.name===identical.name)).toBe(true);
  // Use the actual queue and provider adapter without disclosing test data or making a paid request.
  const second = await PDFDocument.create();
  second.addPage();
  second.addPage();
  second.addPage();
  const next = (await upload(Buffer.from(await second.save()))).json();
  const reader = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        status: "completed",
        output: [{ content: [{ type: "output_text", text: JSON.stringify(raw) }] }],
        usage: { input_tokens: 15 },
      })
    )
  );
  vi.stubEnv("ROM_INVOICE_MODEL", "gpt-mock");
  vi.stubEnv("ROM_INVOICE_API_KEY", tag);
  try {
    await call(entry, "/invoices/" + next.id, { action: "read", version: 1, data: { provider: "DeepSeek" } }, 409);
    await call(entry, "/invoices/" + next.id, { action: "read", version: 1, data: { provider: "OpenAI" } });
    await vi.waitFor(
      async () =>
        expect((await db.invoice.findUniqueOrThrow({ where: { id: next.id } })).status).toBe("duplicate"),
      { timeout: 7000 }
    );
    const again = await call(entry, "/invoices/" + next.id);
    expect(again.draft.items[0]).toMatchObject({ itemId: milk.itemId, factor: "24", evidence: "memory" });
    expect(again.draft.duplicate).toBe(initial.number);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(reader.mock.calls[0][1]?.body))).toMatchObject({
      store: false,
      text: { format: { strict: true, type: "json_schema" } },
    });
    await call(entry, "/invoices/" + next.id, { action: "review", version: again.version, data }, 400);

    vi.stubEnv("ROM_INVOICE_MODEL", "deepseek-flash");
    vi.stubEnv("DEEPSEEK_API_KEY", tag);
    const config = (await call(entry, "/invoices")).settings;
    expect(config).toEqual({ enabled: true, provider: "DeepSeek" });
    const third = await PDFDocument.create();
    third.addPage();
    const single = (await upload(Buffer.from(await third.save()), true)).json();
    await call(warehouse, "/invoices/evaluation", undefined, 403);
    expect(await call(admin, "/invoices/evaluation")).toMatchObject({
      total: 1, rows: [{ id: single.id, evaluation: null }],
    });
    const template = engine.emptyV3();
    const pageOne = {
      ...template,
      supplier: raw.supplier,
      supplierCode: null,
      taxNumber: "310000000000099",
      reference: tag + "-ds",
      date: raw.date,
      currency: "SAR",
      invoiceDiscount: "0",
      netAfterDiscount: "360",
      tax: "0",
      grandTotal: "360",
      pages: [{ ...template.pages[0], printedPageNumber: 1, printedTotalPages: 1 }],
      items: [{ ...template.items[0], ...raw.items[0], page: 1 }],
    };
    vi.stubEnv("ROM_INVOICE_PDF_MODE", "vision");
    reader
      .mockReset()
      .mockResolvedValueOnce(
        Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(pageOne) } }] })
      );
    const route = "/invoices/" + single.id;
    await call(entry, route, { action: "read", version: 1, data: { provider: "DeepSeek" } });
    await vi.waitFor(
      async () => expect((await db.invoice.findUniqueOrThrow({ where: { id: single.id } })).version).toBe(4),
      { timeout: 7000 }
    );
    expect(reader.mock.calls.map(c => c[0])).toEqual(["https://api.deepseek.com/chat/completions"]);
    expect(JSON.parse(String(reader.mock.calls[0][1]?.body)).messages[0].content).toContain(buyer);
    const visual = JSON.parse(String(reader.mock.calls[0][1]?.body)).messages[1].content[1];
    expect(visual.image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    expect(await call(entry, route + "/version/3")).toEqual(pageOne);
    const extracted = await call(entry, route);
    const archived = await db.invoiceJob.findFirstOrThrow({ where: { invoiceId: single.id } });
    expect(archived.providerResponse).toBe(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(pageOne) } }] }));
    expect(extracted.jobs[0]).not.toHaveProperty("providerResponse");
    expect(extracted.draft.supplierId).toBe(supplierId);
    expect(extracted.draft).toMatchObject({ taxNumber: null, buyerTaxNumber: buyer });
    expect((await call(entry, route + "/preview?version=4")).buyerTaxNumber).toBe(buyer);
    expect(extracted.version).toBe(extracted.versions[0].version);
    expect(extracted.draft.items[0]).toMatchObject({ itemId: milk.itemId, factor: "24", evidence: "memory" });
    expect(String(reader.mock.calls[0][1]?.body)).not.toContain(milk.itemId);
    expect(String(reader.mock.calls[0][1]?.body)).not.toContain(supplierId);
    await call(entry, route, { action: "draft", version: 4, data }, 400);
    await call(
      entry,
      route,
      { action: "import", version: 4, data: { ...raw, items: [{ ...raw.items[0], page: 1 }] } },
      400
    );
    await call(
      entry,
      route,
      { action: "import", version: 4, data: { ...pageOne, pages: engine.emptyV3(2).pages } },
      400
    );
    // No further calls for local rematching, manual correction or final review.
    await call(entry, route, { action: "process", version: 4 });
    const localDraft = (await call(entry, route)).draft;
    localDraft.items[0].confirmed = true;
    localDraft.date = "2026-12-02";
    await call(entry, route, { action: "draft", version: 5, data: localDraft });
    await call(entry, route, { action: "draft", version: 5, data: { ...localDraft, date: "2026-12-03" } }, 409);
    const saved = (await call(entry, route)).draft;
    await call(entry, route, { action: "propose", version: 6 }, 400);
    await call(entry, route, { action: "draft", version: 6, data: { ...saved, proposeSupplier: true } }, 400);
    await call(entry, route, { action: "review", version: 6,
      data: { ...saved, items: [{ ...saved.items[0], propose: true }] } }, 400);
    expect(saved.date).toBe(localDraft.date);
    expect((await call(entry, route + "/version/3")).date).toBe(raw.date);
    expect(saved.items[0].calc).toMatchObject({ quantity: "72", price: "5" });
    await call(entry, route, { action: "review", version: 6, data: saved });
    expect(await sourceCount(single.id)).toEqual([0, 0]);
    expect((await call(entry, route)).status).toBe("reviewed");
    expect(await call(entry, "/invoices/evaluation?page=1")).toMatchObject({
      total: 1, rows: [{ id: single.id, evaluation: {
        rawVersion: 3, processedVersion: 4, model: "deepseek-flash",
        supplier: true, lines: 1, correct: 1, proposals: 1, read: 7, fields: 8,
      } }],
    });
    await call(warehouse, "/invoices/rules/" + rule.id, { status: "withdrawn" });
    const withdrawn = await db.invoiceRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect(withdrawn.decidedAt).not.toBeNull();
    expect(withdrawn.withdrawnAt).not.toBeNull();
    expect((await db.$transaction(tx => engine.processInvoice(tx, raw, false, 2))).items[0].evidence).not.toBe("memory");
    expect(reader).toHaveBeenCalledTimes(1);
    expect(await db.purchaseReceipt.count()).toBe(before);
  } finally {
    reader.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("SP-004 indexes aliases, refreshes only open unmatched drafts and never changes the primary name", async () => {
  // Model a separate workstation for this scenario. Keep the real per-IP limit active.
  for (const [index, role] of roles.entries()) sessions[role].ip = "127.0.1." + (index + 2);
  const { emptyRaw, processInvoice } = await import("../apps/api/src/invoice-engine.js");
  const { InvoiceService } = await import("../apps/api/src/invoice.service.js");
  const { prepareInvoiceSearch, productCandidates } = await import("../apps/api/src/invoice-search.js");
  const base = "/admin/suppliers/" + supplierId;
  const name = "Sample Foods " + tag;
  const original = (await call(admin, base)).supplierName;
  const invoice = await db.invoice.create({ data: {
    status: "attention", creatorId: sessions[admin].id, supplierName: name, version: 2,
    number: "Search-" + tag, fingerprint: randomUUID(),
    files: { create: { position: 1, name: "sample.png", mime: "image/png", pages: 1, size: 1, digest: "0".repeat(64) } },
    versions: { create: [{ version: 1, actorId: sessions[admin].id, kind: "received", payload: {} },
      { version: 2, actorId: sessions[admin].id, kind: "draft", payload: {
        ...emptyRaw(), supplier: name, supplierId: null, date: "2026-12-21", reference: tag + "-corrected",
        reason: null, history: null, items: [{ ...emptyRaw().items[0], name: "حليب", unit: "حبة", itemId: null, factor: null }]
      } }] }
  } });
  await prepareInvoiceSearch(db);
  await prepareInvoiceSearch(db);
  await call("data_entry", base + "/aliases", { name }, 403);
  await call(admin, base + "/aliases", { name: original }, 409);
  const entries = await call(admin, base + "/aliases", { name });
  const alias = entries.find((a: any) => a.name === name);
  await call(admin, "/admin/suppliers/" + alternative + "/aliases", { name: name.toUpperCase() }, 409);
  await call(admin, "/admin/suppliers/" + alternative, { supplierName: name }, 409, "PATCH");
  const service = app.get(InvoiceService);
  await service.refreshMatches();
  await service.refreshMatches();
  const doc = await call(admin, "/invoices/" + invoice.id);
  expect(doc).toMatchObject({ version: 3, supplierId, draft: { reference: tag + "-corrected", supplierAliasId: alias.id } });
  expect((await call(admin, base)).supplierName).toBe(original);
  expect(doc.supplierConfirmed).toBe(false);
  await db.auditLog.create({ data: { actorType: "system", action: "supplier_confirmed", entityType: "invoice",
    entityId: doc.id, afterData: { version: doc.version, supplierId } } });
  expect((await call(admin, "/invoices/" + doc.id)).supplierConfirmed).toBe(true);
  expect((await call("data_entry", "/invoices/lookup?kind=supplier&q=" + encodeURIComponent(name)))[0].id).toBe(supplierId);
  const test = (supplier: string) => db.$transaction(tx => processInvoice(tx,
    { ...emptyRaw(), supplier, date: "2026-12-21" }, false, 1));
  const undated = await db.$transaction(tx => processInvoice(tx, { ...emptyRaw(), supplier: name }, false, 1));
  expect(undated.supplierId).toBe(supplierId);
  expect((await test(original + " / " + name)).supplierId).toBe(supplierId);
  expect((await test("اسم مجهول / " + name)).supplierId).toBeNull();
  const hits = await db.$transaction(tx => productCandidates(tx, supplierId, [{ names: ["حليب"], code: null, barcode: [] }], []));
  expect(hits.map(i => i.id)).toContain(milk.itemId);
  expect(hits.map(i => i.id)).not.toContain(oil.itemId);
  await call(admin, base + "/aliases", { remove: alias.id });
  expect((await test(name)).supplierId).toBeNull();
  expect((await call(admin, "/invoices/" + invoice.id)).version).toBe(3);
});

it("SP-005 posts once, re-prices corrections atomically and reverses only the approved invoice", async()=>{
  const {createRequire}=await import("node:module");
  const {PDFDocument}=createRequire(new URL("../apps/api/package.json",import.meta.url))("pdf-lib");
  const {emptyRaw}=await import("../apps/api/src/invoice-engine.js");
  const entry="data_entry";
  const template=await db.item.findUniqueOrThrow({where:{id:milk.itemId}});
  const base=await db.itemUnit.findUniqueOrThrow({where:{id:milk.unitId}});
  const item=await db.item.create({data:{sku:"POST"+tag,nameAr:"اختبار اعتماد "+tag,nameEn:"POST",nameUr:"POST",
    categoryId:template.categoryId,defaultSupplierId:supplierId}});
  const itemId=item.id;
  await db.itemSupplier.create({data:{itemId,supplierId}});
  const postingUnit = await db.itemUnit.create({data:{itemId,unitId:base.unitId,isBaseUnit:true,activeBaseItemId:itemId,conversionFactorToBase:1}});
  const costs=async()=>{
    const row=await db.purchasePriceSummary.findUniqueOrThrow({where:{itemId_supplierId:{itemId,supplierId}}});
    return [row.purchaseCount,row.lastCost?.toFixed(),row.averageCost?.toFixed(),row.minimumCost?.toFixed(),row.maximumCost?.toFixed()];
  };
  const make=async(n:number,day:string,qty:number,price:number,sample=false)=>{
    const pdf=await PDFDocument.create();pdf.addPage([600+n,700]);
    const upload=await request(app.getHttpServer()).post(prefix+"/invoices"+(sample?"?sample=1":""))
      .set(sessions[entry].headers).attach("file",Buffer.from(await pdf.save()),{filename:"qa.pdf",contentType:"application/pdf"}).expect(201);
    const route="/invoices/"+upload.body.id;
    const raw={...emptyRaw(),date:day,currency:"SAR",supplier:"مورد اختبار A",supplierCode:"A"+tag,
      reference:"post-"+tag+n,discount:"0",net:String(qty*price),tax:"0",total:String(qty*price),
      items:[{...emptyRaw().items[0],name:item.nameAr,code:item.sku,price:String(price),quantity:String(qty),
        unit:"حبة",taxRate:"0",included:false,discount:"0",page:1}]};
    await call(entry,route,{action:"import",version:1,data:raw});
    const d=(await call(entry,route)).draft;
    const data={...d,supplierId,items:[{...d.items[0],itemId,factor:"1",confirmed:true}]};
    await call(entry,route,{action:"draft",version:3,data});
    await call(entry,route,{action:"review",version:4,data:(await call(entry,route)).draft});
    return {route,post:route+"/posting",id:upload.body.id};
  };
  const recent=await make(1,"2026-12-16",30,7);
  const earlier=await make(2,"2026-12-10",10,5);
  const holdout=await make(3,"2026-12-11",10,5,true);
  const approve={action:"approve",version:5,outsideReason:"Direct purchase"};
  await call(entry,holdout.post,approve,409);
  await call(warehouse,recent.post,approve,403);
  await call(entry,recent.post,{...approve,price:"0"},400);
  expect((await call(entry,recent.route)).mayPost).toBe(true);
  const {HistoricalItemPurchaseHistory}=await import("../apps/api/src/historical-item-purchases.js");
  const historical=vi.spyOn(HistoricalItemPurchaseHistory.prototype,"loadMany").mockResolvedValueOnce(new Map([[itemId,[{
    id:randomUUID(),source:"historical",supplierId,supplierCode:"A"+tag,supplierName:"A",purchasedOn:"2026-12-16",
    invoiceReference:"post-"+tag+"1",documentNumber:"QA",documentId:randomUUID(),sourceRow:1,quantity:"30",
    unitCost:"7",unitCode:"pcs",taxLabel:null,sourceUrl:null,
  }]]]));
  try { await call(entry,recent.post,approve,409); } finally { historical.mockRestore(); }
  expect(await db.invoiceCostLine.count({where:{invoiceId:recent.id}})).toBe(0);
  expect(await db.invoiceRevision.count({where:{invoiceId:recent.id,kind:"posted"}})).toBe(0);
  const responses=await Promise.all([call(entry,recent.post,approve),call(entry,recent.post,approve)]);
  expect(responses.map(r=>r.repeated).sort()).toEqual([false,true]);
  await call(admin,"/admin/item-setup/items/"+itemId+"/purchase-history/opening",{purchases:[{
    operationId:randomUUID(),supplierId,itemUnitId:postingUnit.id,quantity:"30",unitCost:"7",
    purchasedOn:"2026-12-16",invoiceReference:"post-"+tag+"1",
  }]},409);
  await call(entry,recent.route,{action:"draft",version:6,data:(await call(entry,recent.route)).draft},409);
  await call(admin,earlier.post,approve);
  expect(await costs()).toEqual([2,"7","6.5","5","7"]);
  const history=await call(admin,"/admin/item-setup/items/"+itemId+"/purchase-history");
  expect(history.purchases).toMatchObject([{source:"invoice",unitCost:"7"},{source:"invoice",unitCost:"5"}]);
  await call(entry,recent.post,{action:"cancel",version:6,reason:" "},400);
  await call(entry,earlier.post,{action:"correct",version:6,reason:"quantity and amount"});
  const draft=(await call(entry,earlier.route)).draft;
  await call(entry,earlier.route,{action:"draft",version:7,data:{...draft,reference:"changed"}},409);
  const fixed={...draft,net:"90",total:"90",items:[{...draft.items[0],price:"9"}]};
  await call(entry,earlier.route,{action:"draft",version:7,data:fixed});
  await call(entry,earlier.route,{action:"review",version:8,data:(await call(entry,earlier.route)).draft});
  expect(await costs()).toEqual([2,"7","6.5","5","7"]);
  await call(entry,earlier.post,{...approve,version:9});
  expect(await costs()).toEqual([2,"7","7.5","7","9"]);
  expect(await db.invoiceCostLine.count({where:{invoiceId:earlier.id,reversedVersion:10}})).toBe(1);
  const cancel={action:"cancel",version:6,reason:"duplicate source"};
  await call(entry,recent.post,cancel);
  expect((await call(entry,recent.post,cancel)).repeated).toBe(true);
  await call(entry,recent.post,approve);
  expect(await costs()).toEqual([1,"9","9","9","9"]);
  await call(entry,earlier.post,{...cancel,version:10});
  expect(await costs()).toEqual([0,undefined,undefined,undefined,undefined]);
  expect(await db.purchaseReceipt.count({where:{itemId}})).toBe(0);
  expect(await db.openingPurchase.count({where:{itemId}})).toBe(0);
},120000);

it("SP-006 splits invoice evidence, scopes decisions and withdraws covered supplemental tasks",async()=>{
  const entry="data_entry",agent="purchase_agent",route="/operations/variances";
  const {createRequire}=await import("node:module");
  const {PDFDocument}=createRequire(new URL("../apps/api/package.json",import.meta.url))("pdf-lib");
  const {emptyRaw}=await import("../apps/api/src/invoice-engine.js");
  const product=await db.item.findUniqueOrThrow({where:{id:oil.itemId}});
  async function issue(quantity:string){
    const pending=await submit([{item:oil,quantity}]);
    await call(manager,"/manager/requests/"+pending.id+"/approve",{fulfillmentKind:"monthly",expectedRowVersion:pending.rowVersion});
    const group=await batch(pending.id);
    await call(warehouse,"/operations/warehouse",{...input(group),action:"buy",itemId:oil.itemId,quantity});
    await call(warehouse,"/operations/warehouse",{...input(await batch(pending.id)),action:"defaults"});
    const ready=await batch(pending.id);
    await call(warehouse,"/operations/issue",{...input(ready),action:"issue"});
    const sheet=await db.warehouseSheet.findFirstOrThrow({where:{runId:ready.id!}});
    const line=(sheet.snapshot as {sheetLineId:string;itemId:string}[]).find(l=>l.itemId===oil.itemId)!;
    return {runId:ready.id!,sheetId:sheet.id,lineKey:line.sheetLineId};
  }
  async function invoice(n:number,qty:number){
    const pdf=await PDFDocument.create();pdf.addPage([772+n,768]);
    const upload=await request(app.getHttpServer()).post(prefix+"/invoices").set(sessions[entry].headers)
      .attach("file",Buffer.from(await pdf.save()),{filename:"sample.pdf",contentType:"application/pdf"}).expect(201);
    const url="/invoices/"+upload.body.id;
    const raw={...emptyRaw(),date:"2026-12-18",currency:"SAR",supplier:"مورد اختبار A",supplierCode:"A"+tag,
      reference:"split-"+tag+n,discount:"0",net:String(qty*8),tax:"0",total:String(qty*8),
      items:[{...emptyRaw().items[0],name:product.nameAr,code:product.sku,price:"8",quantity:String(qty),
        unit:"تنكة",taxRate:"0",included:false,discount:"0",page:1} ]};
    await call(entry,url,{action:"import",version:1,data:raw});
    const d=(await call(entry,url)).draft;
    await call(entry,url,{action:"draft",version:3,data:{...d,supplierId,items:[{...d.items[0],itemId:oil.itemId,factor:"1",confirmed:true}]}});
    await call(entry,url,{action:"review",version:4,data:(await call(entry,url)).draft});
    return url;
  }
  const a=await issue("60"),b=await issue("200");
  const share=(s:typeof a,quantity:string)=>({sheetId:s.sheetId,lineKey:s.lineKey,position:1,quantity});
  const detail=async(s:typeof a)=>(await call(warehouse,route+"/sheet?id="+s.sheetId)).rows.find((v:{sheetLineId:string})=>v.sheetLineId===s.lineKey);
  await call(entry,route,undefined,403);
  await call(agent,route,undefined,403);
  expect((await call(warehouse,route)).sheets.map((s:{id:string})=>s.id)).toContain(a.sheetId);
  const first=await invoice(1,100),second=await invoice(2,140),last=await invoice(3,20);
  const options=await call(entry,first+"/purchase-options");
  expect(options.options.map((s:{sheetId:string})=>s.sheetId)).toEqual(expect.arrayContaining([a.sheetId,b.sheetId]));
  await call(warehouse,first+"/purchase-options",undefined,403);
  const approval={action:"approve",version:5};
  await call(entry,first+"/posting",approval,400);
  await call(entry,first+"/posting",{...approval,parts:[share(a,"60"),share(b,"41")]},400);
  await call(entry,first+"/posting",{...approval,parts:[share(a,"60"),share(b,"40")]});
  await call(entry,first+"/posting",{...approval,parts:[share(a,"50"),share(b,"50")]},409);
  expect(await detail(a)).toMatchObject({status:"matched",actual:"60",amount:"480",unmarked:true});
  const before=await detail(b);
  await call(entry,second+"/posting",{...approval,parts:[share(b,"140")]});
  const row=await detail(b);
  expect(row).toMatchObject({status:"shortage",actual:"180",diff:"-20"});
  const payload={sheetId:b.sheetId,lineKey:b.lineKey,action:"reassign",agentId:sessions[agent].id,
    note:"missing 20",operationId:randomUUID(),fingerprint:row.fingerprint};
  const count=await db.notification.count({where:{recipientUserId:sessions[manager].id,type:"warehouse.adjusted"}});
  await call(entry,route+"/decision",payload,403);
  await call(warehouse,route+"/decision",{...payload,fingerprint:before.fingerprint},409);
  expect(await call(warehouse,route+"/decision",payload)).toEqual({repeated:false});
  expect(await call(warehouse,route+"/decision",payload)).toEqual({repeated:true});
  expect(await db.notification.count({where:{recipientUserId:sessions[manager].id,type:"warehouse.adjusted"}})).toBe(count+1);
  const tasks=async()=>(await call(agent,"/operations/my-assignments")).filter((t:{runId:string})=>t.runId===b.runId);
  expect(await tasks()).toMatchObject([{supplementary:true,quantity:"20"}]);
  await call(warehouse,"/operations/assignments?runId="+b.runId);
  await call(entry,last+"/posting",{...approval,parts:[share(b,"20")]});
  expect(await tasks()).toHaveLength(0);
  expect(await detail(b)).toMatchObject({status:"matched",actual:"200",changed:true});
  await call(entry,last+"/posting",{action:"cancel",version:6,reason:"test reversal"});
  const reversed=await detail(b);
  expect(reversed).toMatchObject({status:"shortage",actual:"180"});
  expect(reversed.options).not.toContain("accept");
  await call(warehouse,route+"/decision",{...payload,operationId:randomUUID(),fingerprint:reversed.fingerprint});
  expect(await tasks()).toMatchObject([{supplementary:true,quantity:"20"}]);
  const active=await detail(b);
  expect(active.options).not.toContain("close");
  await call(warehouse,route+"/decision",{...payload,operationId:randomUUID(),fingerprint:active.fingerprint},400);
  const policy={id:product.id,kind:"item",revision:0,shortage:"15",surplus:"5",ceiling:"200"};
  await call(warehouse,route+"/policy",policy,403);
  await call(admin,route+"/policy",policy);
  await call(admin,route+"/policy",policy,409);
  expect((await detail(b)).itemPolicy).toMatchObject({shortage:"15",revision:1});
  const independent=await invoice(4,9);
  await call(entry,independent+"/posting",{...approval,parts:[share(b,"5")],outsideReason:"priority"});
  const outside=await call(warehouse,route+"/outside?term=split-"+tag+"4");
  expect(outside.rows).toMatchObject([{amount:"32",actual:"4",percent:null,status:"outside"}]);
  expect((await detail(b)).actual).toBe("185");
  await call(warehouse,route+"/decision",{action:"emergency",note:"urgent",operationId:randomUUID(),
    fingerprint:outside.rows[0].fingerprint,lineKey:outside.rows[0].sheetLineId});
  expect((await call(warehouse,route+"/outside?term=split-"+tag+"4")).rows[0].pending).toBe(false);
},120000);

it("SP-007 checks version gates, exclusive control, audit and emergency shutdown in the test lab",async()=>{
  const path="/operations/training";
  const profile={name:"Lab-"+tag,company:"Demo",branch:"Test",warehouse:"W",language:"ar",mode:"hybrid",origin:"https://training.invalid"};
  const create={command:{action:"create",profile}};
  await call(warehouse,path,create,403);
  await call(admin,path,{command:{action:"create",profile:{...profile,password:"never-store"}}},400);
  const {systemId}=await call(admin,path,create);
  const library=await call(warehouse,path);
  expect(library.admin).toBe(false);
  const lesson={source:"video",steps:library.fields.map((source:string,second:number)=>({
    source,target:source,second,via:second%2?"api":"browser"
  }))};
  let revision=1,lessonId:string|undefined;
  async function send(role:Role,action:string,extra:object={},status=201){
    const body={systemId,lessonId,revision,command:{action,...extra}};
    const r=await call(role,path,body,status);
    if(status===201)revision++;
    return r;
  }
  lessonId=(await send(warehouse,"draft",{lesson})).lessonId;
  await send(warehouse,"approve",{},409);
  await send(warehouse,"review");
  await send(warehouse,"start",{scenario:"normal"});
  await send(admin,"take");
  await call(warehouse,path,{systemId,lessonId,revision:revision-1,command:{action:"step"}},409);
  await send(warehouse,"step",{},409);
  await send(admin,"step");
  await send(admin,"resume");
  await send(admin,"finish");
  await send(warehouse,"approve",{},409);
  for(const scenario of library.scenarios.slice(1)){
    await send(warehouse,"start",{scenario});
    await send(warehouse,"finish");
  }
  await send(warehouse,"approve");
  const current=async()=> (await call(warehouse,path)).systems.find((s:{id:string})=>s.id===systemId);
  expect((await current()).lessons[0]).toMatchObject({version:1,status:"approved",rehearsal:{state:"blocked",scenario:"attachment"}});
  await send(warehouse,"toggle",{enabled:false},403);
  await send(admin,"toggle",{enabled:false});
  await send(warehouse,"restore",{},409);
  await send(admin,"toggle",{enabled:true});
  expect((await current()).lessons[0].status).toBe("suspended");
  await send(warehouse,"restore");
  const second=await send(warehouse,"draft",{lesson});
  expect((await current()).lessons).toMatchObject([{id:second.lessonId,status:"draft",version:2},{id:lessonId,status:"approved"}]);
  expect(await db.auditLog.count({where:{entityType:"training",entityId:lessonId,action:"training.take",actorUserId:sessions[admin].id}})).toBe(1);
},120000);

it("serves a private WebP preview while preserving the exact invoice download", async () => {
  expect(process.env.ROM_INVOICE_BUCKET).toBeFalsy();
  const { ImageWorker } = await import("../apps/api/src/image-worker.js");
  const { createRequire } = await import("node:module");
  const sharp = createRequire(new URL("../apps/api/package.json", import.meta.url))("sharp");
  const jpeg = await sharp({create:{width:80,height:64,channels:3,background:"#"+tag.slice(0,6)}}).jpeg().toBuffer();
  const entry = sessions.data_entry;
  const upload = await request(app.getHttpServer()).post(prefix+"/invoices")
    .set(entry.headers).attach("file",jpeg,{filename:"sample.png",contentType:"image/png"}).expect(201);
  const invoice = await call("data_entry","/invoices/"+upload.body.id);
  expect(invoice.files[0]).toMatchObject({name:"sample.png", mime:"image/jpeg"});
  const path = "/invoices/file/"+invoice.files[0].id;
  await call("branch_employee",path+"?view=preview",undefined,403);
  const read = (suffix:string) => app.inject({method:"GET",url:prefix+path+suffix,headers:entry.headers,remoteAddress:entry.ip});
  const initialPreview=await read("?view=preview");
  expect(initialPreview.statusCode).toBe(200);
  expect(initialPreview.rawPayload.equals(jpeg)).toBe(true);
  await app.get(ImageWorker).tick();
  const preview=await read("?view=preview");
  expect(preview.headers["content-type"]).toContain("image/webp");
  expect(preview.headers["cache-control"]).toContain("no-store");
  expect((await read("")).rawPayload.equals(jpeg)).toBe(true);
});
