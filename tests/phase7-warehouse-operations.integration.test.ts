import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import request from "supertest";
import { PrismaClient, RequestStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { createApplication } from "../apps/api/src/main.js";
import { secureMysqlUrl } from "../apps/api/src/config.js";

const prisma = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(process.env.DATABASE_URL ?? "") } } });
const password = "phase7-test-password";
const url = (path: string) => `/api/v1${path}`;
type Login = { cookie: string; csrf: string };
type RequestDetail = { id: string; rowVersion: number; submittedAt: string; items: Array<{ id: string; branchItemId: string; itemId: string; supplierSnapshot: { id: string } }> };
let app: NestFastifyApplication;
let suffix = "";
let branchId = "";
let otherBranchId = "";
let employeeLogin: Login;
let managerLogin: Login;
let workerLogin: Login;
let warehouseLogin: Login;
let otherWarehouseLogin: Login;
let branchItemAId = "";
let branchItemBId = "";
let alternateUnitAId = "";
let baseUnitBId = "";
let originalSupplierId = "";
const requestIds: string[] = [];

const mutationHeaders = (login: Login) => ({ Cookie: login.cookie, Origin: "http://localhost:5173", "X-CSRF-Token": login.csrf });

async function login(username: string): Promise<Login> {
  const response = await request(app.getHttpServer()).post(url("/auth/login")).send({ username, password });
  expect(response.status).toBe(201);
  return { cookie: String(response.headers["set-cookie"]?.[0]).split(";")[0], csrf: response.body.csrfToken as string };
}

async function createUser(roleCode: string, branchIds: string[]) {
  const user = await prisma.user.create({ data: { username: `p7-${roleCode}-${suffix}-${randomUUID().slice(0, 5)}`, email: `p7-${roleCode}-${suffix}-${randomUUID().slice(0, 5)}@example.test`, passwordHash: await argon2.hash(password) } });
  const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  for (const scopedBranchId of branchIds) await prisma.userBranchScope.create({ data: { userId: user.id, branchId: scopedBranchId } });
  return user;
}

async function createPending(withSecondLine = false) {
  const created = await request(app.getHttpServer()).post(url("/requisitions")).set(mutationHeaders(employeeLogin)).send({ branchId });
  expect(created.status).toBe(201);
  const first = await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/items`)).set(mutationHeaders(employeeLogin)).send({ branchItemId: branchItemAId, itemUnitId: alternateUnitAId, requestedQuantity: "2", expectedRowVersion: created.body.rowVersion });
  expect(first.status).toBe(201);
  const second = withSecondLine
    ? await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/items`)).set(mutationHeaders(employeeLogin)).send({ branchItemId: branchItemBId, itemUnitId: baseUnitBId, requestedQuantity: "7", expectedRowVersion: first.body.rowVersion })
    : first;
  if (withSecondLine) expect(second.status).toBe(201);
  const submitted = await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/submit`)).set(mutationHeaders(employeeLogin)).send({ expectedRowVersion: second.body.rowVersion });
  expect(submitted.status).toBe(201);
  expect(submitted.body.status).toBe(RequestStatus.pending_approval);
  const detail = await request(app.getHttpServer()).get(url(`/requisitions/${created.body.id}`)).set("Cookie", employeeLogin.cookie);
  expect(detail.status).toBe(200);
  requestIds.push(created.body.id);
  return detail.body as RequestDetail;
}

async function approveToWarehouse(pending: RequestDetail, excludeSecond = false, fulfillmentKind?: "monthly" | "daily") {
  let rowVersion = pending.rowVersion;
  if (excludeSecond) {
    const second = pending.items.find((line) => line.branchItemId === branchItemBId);
    expect(second).toBeTruthy();
    const excluded = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/items/${second!.id}/exclude`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: rowVersion, reason: "مستبعد من التشغيل" });
    expect(excluded.status).toBe(201);
    rowVersion = excluded.body.rowVersion;
  }
  const approved = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: rowVersion, fulfillmentKind });
  expect(approved.status).toBe(201);
  expect(approved.body).toMatchObject({ status: RequestStatus.sent_to_warehouse, warehouseAvailableAt: expect.any(String) });
  const lastStatuses = (body: { statusHistory: Array<{ toStatus: string }> }) =>
    body.statusHistory.slice(-2).map(event => event.toStatus);
  expect(lastStatuses(approved.body)).toEqual(["approved", "sent_to_warehouse"]);
  return approved.body as { id: string; requestNumber: string; rowVersion: number; warehouseAvailableAt: string; items: Array<{ id: string; lineStatus: string; supplierSnapshot: { id: string } }> };
}

async function cleanup() {
  for (const requestId of requestIds) {
    const lines = await prisma.requestItem.findMany({ where: { requestId }, select: { id: true } });
    await prisma.requestApproval.deleteMany({ where: { requestId } });
    await prisma.requestStatusHistory.deleteMany({ where: { requestId } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: requestId }, { entityId: { in: lines.map((line) => line.id) } }] } });
    await prisma.requestItem.deleteMany({ where: { requestId } });
    await prisma.requestRecord.deleteMany({ where: { id: requestId } });
  }
  const users = await prisma.user.findMany({ where: { email: { startsWith:"p7-", contains: "-" + suffix + "-", endsWith:"@example.test" } } });
  const runs = await prisma.warehouseRun.findMany({where:{createdByUserId:{in:users.map(u=>u.id)}}});
  await prisma.auditLog.deleteMany({where:{entityType:"warehouse_run",entityId:{in:runs.map(r=>r.id)}}});
  await prisma.warehouseRun.deleteMany({where:{id:{in:runs.map(r=>r.id)}}});
  for (const user of users) {
    await prisma.notification.deleteMany({ where: { recipientUserId: user.id } });
    await prisma.userBranchScope.deleteMany({ where: { userId: user.id } });
    await prisma.userRole.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.branchItem.deleteMany({ where: { branchId } });
  await prisma.itemUnit.deleteMany({ where: { item: { sku: { startsWith: `P7-SKU-${suffix}` } } } });
  await prisma.item.deleteMany({ where: { sku: { startsWith: `P7-SKU-${suffix}` } } });
  await prisma.unit.deleteMany({ where: { code: { startsWith: `P7-U-${suffix}` } } });
  await prisma.supplier.deleteMany({ where: { supplierCode: { startsWith: `P7-SUP-${suffix}` } } });
  await prisma.category.deleteMany({ where: { code: { startsWith: `P7-CAT-${suffix}` } } });
  await prisma.branch.deleteMany({ where: { code: { in: [`P7-BR-${suffix}`, `P7-OTHER-${suffix}`] } } });
}

beforeAll(async () => {
  process.env.PUBLIC_APP_ORIGIN = "http://localhost:5173";
  await prisma.$connect();
  suffix = randomUUID().slice(0, 8);
  const branch = await prisma.branch.create({ data: { code: `P7-BR-${suffix}`, nameAr: "فرع المستودع", nameEn: "Warehouse Branch" } });
  const otherBranch = await prisma.branch.create({ data: { code: `P7-OTHER-${suffix}`, nameAr: "فرع خارج نطاق المستودع", nameEn: "Out of Scope Warehouse Branch" } });
  branchId = branch.id;
  otherBranchId = otherBranch.id;
  const category = await prisma.category.create({ data: { code: `P7-CAT-${suffix}`, nameAr: "فئة مستودع", nameEn: "Warehouse Category" } });
  const itemA = await prisma.item.create({ data: { sku: `P7-SKU-${suffix}-A`, categoryId: category.id, nameAr: "صنف مستودع", nameEn: "Warehouse Item", nameUr: "گودام آئٹم" } });
  const itemB = await prisma.item.create({ data: { sku: `P7-SKU-${suffix}-B`, categoryId: category.id, nameAr: "صنف مستبعد", nameEn: "Excluded Item", nameUr: "خارج شدہ آئٹم" } });
  const piece = await prisma.unit.create({ data: { code: `P7-U-${suffix}-PC`, nameAr: "قطعة", nameEn: "Piece" } });
  const box = await prisma.unit.create({ data: { code: `P7-U-${suffix}-BOX`, nameAr: "علبة", nameEn: "Box" } });
  await prisma.itemUnit.create({ data: { itemId: itemA.id, unitId: piece.id, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: itemA.id } });
  alternateUnitAId = (await prisma.itemUnit.create({ data: { itemId: itemA.id, unitId: box.id, conversionFactorToBase: 12, isBaseUnit: false } })).id;
  baseUnitBId = (await prisma.itemUnit.create({ data: { itemId: itemB.id, unitId: piece.id, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: itemB.id } })).id;
  branchItemAId = (await prisma.branchItem.create({ data: { branchId, itemId: itemA.id } })).id;
  branchItemBId = (await prisma.branchItem.create({ data: { branchId, itemId: itemB.id } })).id;
  const originalSupplier = await prisma.supplier.create({ data: { supplierCode: `P7-SUP-${suffix}-ORIGINAL`, supplierName: "مورد اللقطة الأصلي" } });
  originalSupplierId = originalSupplier.id;
  await prisma.item.update({ where: { id: (await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemAId } })).itemId }, data: { defaultSupplierId: originalSupplier.id } });
  await prisma.item.update({ where: { id: (await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemBId } })).itemId }, data: { defaultSupplierId: originalSupplier.id } });
  const employee = await createUser("branch_employee", [branchId]);
  const manager = await createUser("branch_manager", [branchId]);
  const worker = await createUser("warehouse_worker", [branchId]);
  const warehouse = await createUser("warehouse_manager", [branchId]);
  const otherWarehouse = await createUser("warehouse_manager", [otherBranchId]);
  app = await createApplication();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  employeeLogin = await login(employee.username);
  managerLogin = await login(manager.username);
  workerLogin = await login(worker.username);
  warehouseLogin = await login(warehouse.username);
  otherWarehouseLogin = await login(otherWarehouse.username);
});

afterAll(async () => { await cleanup(); await app?.close(); await prisma.$disconnect(); });

describe("Warehouse operations center", () => {
  const read = (account: Login, path = "/operations/warehouse") =>
    request(app.getHttpServer()).get(url(path)).set("Cookie",account.cookie);
  it("gates the operations board, enforces branch scope and requires CSRF", async () => {
    const sent = await approveToWarehouse(await createPending());
    expect((await request(app.getHttpServer()).get(url("/operations/warehouse"))).status).toBe(401);
    for (const user of [employeeLogin,managerLogin,workerLogin]) expect((await read(user)).status).toBe(403);
    const board = await read(warehouseLogin);
    expect(board.status).toBe(200);
    expect(board.body.batches[0].orders).toContainEqual(expect.objectContaining({id:sent.id,kind:"daily"}));
    expect((await read(otherWarehouseLogin)).body.batches).toEqual([]);
    expect((await request(app.getHttpServer()).post(url("/operations/warehouse")).set("Cookie",warehouseLogin.cookie).send({})).status).toBe(401);
  });
  it("routes monthly orders directly, preserving the approved units and excluding removed lines", async () => {
    const sent = await approveToWarehouse(await createPending(true),true,"monthly");
    const board = await read(warehouseLogin);
    const batch = board.body.batches.find((b:{kind:string})=>b.kind==="monthly");
    expect(batch.orders).toHaveLength(1);
    expect(batch.orders[0]).toMatchObject({id:sent.id,lines:[{quantity:"2",factor:"12",unitId:alternateUnitAId}]});
    expect(batch.groups[0].parts).toEqual([expect.objectContaining({requestId:sent.id,demand:"24"})]);
    const inspection = await read(workerLogin,"/operations/inspection");
    expect(inspection.status).toBe(200);
    expect(inspection.body.batches.every((b:{kind:string})=>b.kind==="daily")).toBe(true);
  });
  it("does not expose the old queue, grouping, detail or transitions", async () => {
    const sent = await approveToWarehouse(await createPending());
    const path = "/warehouse/requests";
    for (const endpoint of [path, path+"/groups", path+"/"+sent.id]) expect((await read(warehouseLogin,endpoint)).status).toBe(404);
    for (const action of ["start-preparation","mark-ready","dispatch","complete"]) {
      const res = await request(app.getHttpServer()).post(url(path+"/"+sent.id+"/"+action))
        .set(mutationHeaders(warehouseLogin)).send({expectedRowVersion:sent.rowVersion});
      expect(res.status).toBe(404);
    }
    expect(await prisma.requestRecord.findUnique({where:{id:sent.id}})).toMatchObject({status:"sent_to_warehouse",rowVersion:sent.rowVersion});
  });
  it("requires full inspection, accepts explicit zero and makes a retry idempotent", async () => {
    await approveToWarehouse(await createPending(true), false, "daily");
    const {body} = await read(workerLogin,"/operations/inspection");
    const batch = body.batches[0];
    const op = {kind:"daily",runId:null,revision:0,operationId:randomUUID(),
      requests:batch.orders.map(({id,version}:{id:string;version:number})=>({id,version})),
      counts:batch.groups.map(({itemId}:{itemId:string})=>{
        const line = batch.orders.flatMap((order:{lines:unknown[]})=>order.lines).find((l:{itemId:string})=>l.itemId===itemId);
        return {itemId,unitId:line.unitId,factor:line.factor,quantity:"0"};
      })};
    const submit = (data:unknown) => request(app.getHttpServer()).post(url("/operations/inspection")).set(mutationHeaders(workerLogin)).send(data);
    expect(op.counts).toHaveLength(2);
    expect((await submit({...op,counts:op.counts.slice(1)})).status).toBe(400);
    const accepted = await submit(op);
    expect(accepted.status).toBe(201);
    expect((await submit(op)).body).toEqual(accepted.body);
    expect((await read(workerLogin,"/operations/inspection")).body.batches).toEqual([]);
    const run = (await read(warehouseLogin)).body.batches.find((b:{id:string})=>b.id===accepted.body.runId);
    expect(run.groups).toHaveLength(2);
    expect(await prisma.auditLog.count({where:{entityId:accepted.body.runId,action:"warehouse.inspect"}})).toBe(1);
  });
});
