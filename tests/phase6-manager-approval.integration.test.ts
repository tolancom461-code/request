import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import request from "supertest";
import { ActorType, ApprovalDecision, PrismaClient, RequestStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { createApplication } from "../apps/api/src/main.js";
import { secureMysqlUrl } from "../apps/api/src/config.js";

const prisma = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(process.env.DATABASE_URL ?? "") } } });
const password = "phase6-test-password";
const url = (path: string) => `/api/v1${path}`;
type Login = { cookie: string; csrf: string };
function expectSubmissionTiming(header: string) {
  const fields = header.split(", ");
  expect(fields.map(field => field.split(";")[0]).sort()).toEqual([
    "access", "db", "db_max", "grants", "rom", "session", "transaction", "tx_close", "tx_open",
  ]);
  for (const field of fields) {
    expect(field).toMatch(field.startsWith("db;")
      ? /^db;dur=\d+\.\d;desc="[1-9]\d* calls"$/
      : /^\w+;dur=\d+\.\d$/);
  }
}
let app: NestFastifyApplication;
let suffix = "";
let branchId = "";
let otherBranchId = "";
let branchItemId = "";
let baseUnitId = "";
let alternateUnitId = "";
let foreignUnitId = "";
let employeeId = "";
let employeeLogin: Login;
let managerLogin: Login;
let otherManagerLogin: Login;
let warehouseLogin: Login;
const requestIds: string[] = [];
const fixtureUserIds: string[] = [];

const mutationHeaders = (login: Login) => ({ Cookie: login.cookie, Origin: "http://localhost:5173", "X-CSRF-Token": login.csrf });

async function login(username: string): Promise<Login> {
  const response = await request(app.getHttpServer()).post(url("/auth/login")).send({ username, password });
  expect(response.status).toBe(201);
  return { cookie: String(response.headers["set-cookie"]?.[0]).split(";")[0], csrf: response.body.csrfToken as string };
}

async function createUser(roleCode: string, branchIds: string[]) {
  const user = await prisma.user.create({ data: { username: `p6-${roleCode}-${suffix}-${randomUUID().slice(0, 5)}`, email: `p6-${roleCode}-${suffix}-${randomUUID().slice(0, 5)}@example.test`, passwordHash: await argon2.hash(password) } });
  fixtureUserIds.push(user.id);
  const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  for (const scopedBranchId of branchIds) await prisma.userBranchScope.create({ data: { userId: user.id, branchId: scopedBranchId } });
  return user;
}

async function createPendingRequest(quantity = "2") {
  const created = await request(app.getHttpServer()).post(url("/requisitions")).set(mutationHeaders(employeeLogin)).send({ branchId });
  expect(created.status).toBe(201);
  const withLine = await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/items`)).set(mutationHeaders(employeeLogin)).send({ branchItemId, itemUnitId: baseUnitId, requestedQuantity: quantity, expectedRowVersion: created.body.rowVersion });
  expect(withLine.status).toBe(201);
  const submitted = await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/submit`)).set(mutationHeaders(employeeLogin)).send({ expectedRowVersion: withLine.body.rowVersion });
  expect(submitted.status).toBe(201);
  expect(submitted.body.status).toBe(RequestStatus.pending_approval);
  const detail = await request(app.getHttpServer()).get(url(`/requisitions/${created.body.id}`)).set("Cookie", employeeLogin.cookie);
  expect(detail.status).toBe(200);
  requestIds.push(created.body.id);
  return detail.body as { id: string; rowVersion: number; submittedAt: string; items: Array<{ id: string }> };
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
  const runs=await prisma.warehouseRun.findMany({where:{createdByUserId:{in:fixtureUserIds}}});
  const ids=runs.map(r=>r.id);
  await prisma.auditLog.deleteMany({where:{entityId:{in:ids}}});
  await prisma.warehouseSheet.deleteMany({where:{runId:{in:ids}}});
  await prisma.warehouseRun.deleteMany({where:{id:{in:ids}}});
  await prisma.itemSupplier.deleteMany({where:{item:{sku:{startsWith:"P6-SKU-"+suffix}}}});
  const users = fixtureUserIds.length ? await prisma.user.findMany({ where: { id: { in: fixtureUserIds } } }) : [];
  for (const user of users) {
    await prisma.notification.deleteMany({ where: { recipientUserId: user.id } });
    await prisma.userBranchScope.deleteMany({ where: { userId: user.id } });
    await prisma.userRole.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.branchItem.deleteMany({ where: { branchId } });
  await prisma.itemUnit.deleteMany({ where: { item: { sku: { startsWith: `P6-SKU-${suffix}` } } } });
  await prisma.item.deleteMany({ where: { sku: { startsWith: `P6-SKU-${suffix}` } } });
  await prisma.unit.deleteMany({ where: { code: { startsWith: `P6-U-${suffix}` } } });
  await prisma.supplier.deleteMany({ where: { supplierCode: { startsWith: `P6-SUP-${suffix}` } } });
  await prisma.category.deleteMany({ where: { code: { startsWith: `P6-CAT-${suffix}` } } });
  await prisma.branch.deleteMany({ where: { code: { in: [`P6-BR-${suffix}`, `P6-OTHER-${suffix}`] } } });
}

beforeAll(async () => {
  process.env.PUBLIC_APP_ORIGIN = "http://localhost:5173";
  await prisma.$connect();
  suffix = randomUUID().slice(0, 8);
  const branch = await prisma.branch.create({ data: { code: `P6-BR-${suffix}`, nameAr: "فرع مدير", nameEn: "Manager Branch" } });
  const otherBranch = await prisma.branch.create({ data: { code: `P6-OTHER-${suffix}`, nameAr: "فرع خارج النطاق", nameEn: "Out of Scope Branch" } });
  branchId = branch.id;
  otherBranchId = otherBranch.id;
  const category = await prisma.category.create({ data: { code: `P6-CAT-${suffix}`, nameAr: "فئة اعتماد", nameEn: "Approval Category" } });
  const item = await prisma.item.create({ data: { sku: `P6-SKU-${suffix}`, categoryId: category.id, nameAr: "صنف اعتماد", nameEn: "Approval Item", nameUr: "منظوری آئٹم" } });
  const foreignItem = await prisma.item.create({ data: { sku: `P6-SKU-${suffix}-FOREIGN`, categoryId: category.id, nameAr: "صنف أجنبي", nameEn: "Foreign Item", nameUr: "غیر ملکی آئٹم" } });
  const baseUnit = await prisma.unit.create({ data: { code: `P6-U-${suffix}`, nameAr: "قطعة", nameEn: "Piece" } });
  const alternateUnit = await prisma.unit.create({ data: { code: `P6-U-${suffix}-ALT`, nameAr: "علبة", nameEn: "Box" } });
  const foreignUnit = await prisma.unit.create({ data: { code: `P6-U-${suffix}-FOREIGN`, nameAr: "وحدة أجنبية", nameEn: "Foreign Unit" } });
  baseUnitId = (await prisma.itemUnit.create({ data: { itemId: item.id, unitId: baseUnit.id, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: item.id } })).id;
  alternateUnitId = (await prisma.itemUnit.create({ data: { itemId: item.id, unitId: alternateUnit.id, conversionFactorToBase: 12, isBaseUnit: false } })).id;
  foreignUnitId = (await prisma.itemUnit.create({ data: { itemId: foreignItem.id, unitId: foreignUnit.id, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: foreignItem.id } })).id;
  const branchItem = await prisma.branchItem.create({ data: { branchId, itemId: item.id } });
  branchItemId = branchItem.id;
  const supplier = await prisma.supplier.create({ data: { supplierCode: `P6-SUP-${suffix}`, supplierName: "مورد اللقطة" } });
  await prisma.item.update({ where: { id: (await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemId } })).itemId }, data: { defaultSupplierId: supplier.id } });
  await prisma.itemSupplier.create({data:{itemId:item.id,supplierId:supplier.id}});
  const employee = await createUser("branch_employee", [branchId]);
  employeeId = employee.id;
  const manager = await createUser("branch_manager", [branchId]);
  const otherManager = await createUser("branch_manager", [otherBranchId]);
  const warehouse = await createUser("warehouse_manager", [branchId]);
  app = await createApplication();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  employeeLogin = await login(employee.username);
  managerLogin = await login(manager.username);
  otherManagerLogin = await login(otherManager.username);
  warehouseLogin = await login(warehouse.username);
});

afterAll(async () => { await cleanup(); await app?.close(); await prisma.$disconnect(); });

describe("Phase 6 branch manager approval workflow", () => {
  it("saves 20 items in a batch, rejects mismatched units atomically and replays without duplicate lines or submissions", async () => {
    const link = await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemId }, include: { item: true } });
    const base = await prisma.itemUnit.findUniqueOrThrow({ where: { id: baseUnitId } });
    const extra = Array.from({ length: 19 }, (_, i) => ({
      id: randomUUID(), itemId: randomUUID(), itemUnitId: randomUUID(), sku: `P6-SKU-${suffix}-batch-${i}`,
    }));
    await prisma.item.createMany({ data: extra.map(x => ({
      id: x.itemId, sku: x.sku, categoryId: link.item.categoryId, nameAr: x.sku, nameEn: x.sku, nameUr: x.sku,
      defaultSupplierId: link.item.defaultSupplierId,
    })) });
    await prisma.itemUnit.createMany({ data: extra.map(x => ({
      id: x.itemUnitId, itemId: x.itemId, unitId: base.unitId, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: x.itemId,
    })) });
    await prisma.branchItem.createMany({ data: extra.map(x => ({ id: x.id, branchId, itemId: x.itemId })) });
    const created = await request(app.getHttpServer()).post(url("/requisitions")).set(mutationHeaders(employeeLogin)).send({ branchId });
    expect(created.status).toBe(201);
    const { id, rowVersion } = created.body;
    requestIds.push(id);
    const root = "/requisitions/" + id;
    const commands = [{ id: branchItemId, itemUnitId: baseUnitId }, ...extra].map(x => ({
      kind: "add", key: randomUUID(), branchItemId: x.id, itemUnitId: x.itemUnitId, requestedQuantity: "2",
    }));
    const headers = (key: string) => ({ ...mutationHeaders(employeeLogin), "X-Cart-Actor": employeeId, "X-Cart-Generation": "2", "X-Cart-Operation": key });
    const save = (ops: typeof commands) => request(app.getHttpServer()).post(url(root + "/cart-batch"))
      .set(headers(ops[0]!.key)).send({ status: "draft", commands: ops, expectedRowVersion: rowVersion });
    expect((await save([...commands.slice(0, -1), { ...commands[19]!, itemUnitId: foreignUnitId }])).status).toBe(400);
    expect(await prisma.requestItem.count({ where: { requestId: id } })).toBe(0);
    const start = Date.now();
    const first = await save(commands);
    const elapsed = Date.now() - start;
    expect(first.status).toBe(201);
    expect(first.body.rowVersion).toBe(rowVersion + 20);
    expect((await save(commands)).body).toEqual(first.body);
    expect((await save([{ ...commands[0]!, requestedQuantity: "18" }, ...commands.slice(1)])).status).toBe(409);
    const single = await request(app.getHttpServer()).post(url(root + "/items")).set(headers(commands[0]!.key))
      .send({ branchItemId, itemUnitId: baseUnitId, requestedQuantity: "2", expectedRowVersion: rowVersion });
    expect(single.body.changedLineId).toBe(first.body.changes[0].changedLineId);
    expect(await prisma.requestItem.count({ where: { requestId: id } })).toBe(20);
    const changes = [
      { kind: "edit", key: randomUUID(), branchItemId, itemUnitId: alternateUnitId, requestedQuantity: "3" },
      { kind: "remove", key: randomUUID(), branchItemId },
      { kind: "add", key: randomUUID(), branchItemId, itemUnitId: baseUnitId, requestedQuantity: "7" },
    ];
    const edit = () => request(app.getHttpServer()).post(url(root + "/cart-batch")).set(headers(changes[0]!.key))
      .send({ status: "draft", commands: changes, expectedRowVersion: first.body.rowVersion });
    const edited = await edit();
    expect(edited.status).toBe(201);
    expect((await edit()).body).toEqual(edited.body);
    expect(edited.body.changes[2].changedLineId).not.toBe(first.body.changes[0].changedLineId);
    const key = randomUUID();
    const submit = () => request(app.getHttpServer()).post(url(root + "/submit")).set(headers(key))
      .send({ expectedRowVersion: edited.body.rowVersion });
    const sent = Date.now();
    const submitted = await submit();
    const submissionTime = Date.now() - sent;
    expect(submitted.status).toBe(201);
    expect(submitted.body.status).toBe("pending_approval");
    expectSubmissionTiming(submitted.headers["server-timing"]);
    expect(submitted.body.items.filter((x: { lineStatus: string }) => x.lineStatus === "active")).toHaveLength(20);
    const inbox = await request(app.getHttpServer()).get(url("/operations/inbox?history=0&page=1&q=")).set("Cookie", managerLogin.cookie);
    expect(inbox.status).toBe(200);
    expect(inbox.body.orders.some((x: { id: string }) => x.id === id)).toBe(true);
    console.info("Local 20 lines, ms", { save: elapsed, submit: submissionTime, submitThroughInbox: Date.now() - sent });
    expect((await submit()).body.rowVersion).toBe(submitted.body.rowVersion);
    expect(await prisma.requestStatusHistory.count({ where: { requestId: id, toStatus: "pending_approval" } })).toBe(1);
  });

  it("commits the final cart commands and submission together, including a lost reply", async ({onTestFinished}) => {
    // Keep this retry-heavy scenario in its own per-IP rate limit window.
    const isolated = await createApplication();
    onTestFinished(() => isolated.close());
    await isolated.init();
    await isolated.getHttpAdapter().getInstance().ready();
    const server = isolated.getHttpServer();
    const headers = (key: string) => ({ ...mutationHeaders(employeeLogin), "X-Cart-Actor": employeeId,
      "X-Cart-Generation": "2", "X-Cart-Operation": key });
    const firstLine = { branchItemId, itemUnitId: baseUnitId, requestedQuantity: "1" };
    const draft = await request(server).post(url("/requisitions")).set(headers(randomUUID()))
      .send({branchId, firstLine}).expect(201);
    const {id,rowVersion} = draft.body;
    requestIds.push(id);
    const path = url("/requisitions/" + id + "/cart-submit");
    const key = randomUUID();
    const edits = [2,3].map(n => ({...firstLine,kind:"edit",key:randomUUID(),requestedQuantity:String(n)}));
    const send = (commands: unknown[], version = rowVersion) => request(server).post(path).set(headers(key))
      .send({commands, expectedRowVersion:version, status:"draft"});
    await send([{...edits[0],key}]).expect(403);
    await send(edits, rowVersion+1).expect(409);
    await send([{kind:"remove",branchItemId,key:randomUUID()}]).expect(400);
    expect(await prisma.requestRecord.findUnique({where:{id}})).toMatchObject({status:"draft",rowVersion});
    expect(await prisma.requestItem.count({where:{requestId:id,lineStatus:"active"}})).toBe(1);
    const result = await send(edits).expect(201);
    expectSubmissionTiming(result.headers["server-timing"]);
    expect(result.body).toMatchObject({id,submissionKey:key,requestNumber:draft.body.requestNumber,status:"pending_approval",
      rowVersion:rowVersion+3,items:[{requestedQuantity:"3",lineStatus:"active"}]});
    expect((await send(edits).expect(201)).body).toEqual(result.body);
    await send([{...edits[0],requestedQuantity:"99"},edits[1]]).expect(409);
    expect(await prisma.requestStatusHistory.count({where:{requestId:id,toStatus:"pending_approval"}})).toBe(1);
    const inbox = await request(server).get(url("/operations/inbox")).set("Cookie",managerLogin.cookie).expect(200);
    expect(inbox.body.orders).toContainEqual(expect.objectContaining({id}));
  });

  it("TC-P6-01 enforces authentication, precise permissions, CSRF, server-side pending scope, and guessed-ID protection", async () => {
    const pending = await createPendingRequest();
    expect((await request(app.getHttpServer()).get(url("/manager/requests"))).status).toBe(401);
    expect((await request(app.getHttpServer()).get(url("/manager/requests")).set("Cookie", employeeLogin.cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(url("/manager/requests")).set("Cookie", warehouseLogin.cookie)).status).toBe(403);
    const inbox = await request(app.getHttpServer()).get(url("/manager/requests?page=1&pageSize=10")).set("Cookie", managerLogin.cookie);
    expect(inbox.status).toBe(200);
    expect(inbox.body.data.some((entry: { id: string }) => entry.id === pending.id)).toBe(true);
    expect((await request(app.getHttpServer()).get(url(`/manager/requests/${pending.id}`)).set("Cookie", otherManagerLogin.cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set("Cookie", managerLogin.cookie).send({ expectedRowVersion: pending.rowVersion })).status).toBe(401);
  });

  it("TC-P6-02 makes pending line edit and logical exclusion atomic, audited, scoped, and row-version safe", async () => {
    const pending = await createPendingRequest();
    const before = await prisma.requestItem.findUniqueOrThrow({ where: { id: pending.items[0].id } });
    const beforeAudit = await prisma.auditLog.count({ where: { entityId: before.id, action: "manager_pending_line_updated" } });
    const foreign = await request(app.getHttpServer()).patch(url(`/manager/requests/${pending.id}/items/${before.id}`)).set(mutationHeaders(managerLogin)).send({ itemUnitId: foreignUnitId, requestedQuantity: "7", expectedRowVersion: pending.rowVersion });
    expect(foreign.status).toBe(400);
    const afterForeign = await prisma.requestItem.findUniqueOrThrow({ where: { id: before.id } });
    expect(afterForeign.requestedQuantity.toString()).toBe(before.requestedQuantity.toString());
    expect(afterForeign.itemUnitIdSnapshot).toBe(before.itemUnitIdSnapshot);
    expect(await prisma.auditLog.count({ where: { entityId: before.id, action: "manager_pending_line_updated" } })).toBe(beforeAudit);
    const edited = await request(app.getHttpServer()).patch(url(`/manager/requests/${pending.id}/items/${before.id}`)).set(mutationHeaders(managerLogin)).send({ itemUnitId: alternateUnitId, requestedQuantity: "3", expectedRowVersion: pending.rowVersion });
    expect(edited.status).toBe(200);
    expect(edited.body.rowVersion).toBe(pending.rowVersion + 1);
    expect(edited.body.items[0]).toMatchObject({ requestedQuantity: "3", itemUnitId: alternateUnitId, lineStatus: "active" });
    expect((await request(app.getHttpServer()).patch(url(`/manager/requests/${pending.id}/items/${before.id}`)).set(mutationHeaders(managerLogin)).send({ itemUnitId: baseUnitId, requestedQuantity: "4", expectedRowVersion: pending.rowVersion })).status).toBe(409);
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/items/${before.id}/exclude`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: edited.body.rowVersion, reason: "  " })).status).toBe(400);
    const excluded = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/items/${before.id}/exclude`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: edited.body.rowVersion, reason: "لا يلزم للطلب" });
    expect(excluded.status).toBe(201);
    expect(excluded.body.rowVersion).toBe(edited.body.rowVersion + 1);
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/items/${before.id}/exclude`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: edited.body.rowVersion, reason: "قرار قديم" })).status).toBe(409);
    const persisted = await prisma.requestItem.findUniqueOrThrow({ where: { id: before.id } });
    expect(persisted.lineStatus).toBe("excluded");
    expect(persisted.removalReason).toBe("لا يلزم للطلب");
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: excluded.body.rowVersion })).status).toBe(400);
    expect((await prisma.requestRecord.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe(RequestStatus.pending_approval);
    expect(await prisma.requestApproval.count({ where: { requestId: pending.id } })).toBe(0);
  });

  it("TC-P6-03 returns with mandatory reason, preserves submittedAt, and remains compatible with P-005-C1 edit/resubmit before approval handoff", async () => {
    const pending = await createPendingRequest();
    const originalSubmittedAt = pending.submittedAt;
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/return`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion, reason: "" })).status).toBe(400);
    const returned = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/return`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion, reason: "يرجى مراجعة الكمية" });
    expect(returned.status).toBe(201);
    expect(returned.body).toMatchObject({ status: RequestStatus.returned, submittedAt: originalSubmittedAt, rowVersion: pending.rowVersion + 1 });
    expect(returned.body.approvals.map((entry: { decision: string }) => entry.decision)).toContain(ApprovalDecision.returned);
    expect(await prisma.requestStatusHistory.count({ where: { requestId: pending.id, fromStatus: RequestStatus.pending_approval, toStatus: RequestStatus.returned, actorType: ActorType.user } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: pending.id, action: "manager_request_returned" } })).toBe(1);
    const employeeView = await request(app.getHttpServer()).get(url(`/requisitions/${pending.id}`)).set("Cookie", employeeLogin.cookie);
    expect(employeeView.body.decisionReason).toBe("يرجى مراجعة الكمية");
    expect(employeeView.body.approvals).toBeUndefined();
    const changed = await request(app.getHttpServer()).patch(url(`/requisitions/${pending.id}/items/${employeeView.body.items[0].id}`)).set(mutationHeaders(employeeLogin)).send({ branchItemId, itemUnitId: alternateUnitId, requestedQuantity: "4", expectedRowVersion: employeeView.body.rowVersion });
    expect(changed.status).toBe(200);
    const resubmitted = await request(app.getHttpServer()).post(url(`/requisitions/${pending.id}/resubmit`)).set(mutationHeaders(employeeLogin)).send({ expectedRowVersion: changed.body.rowVersion });
    expect(resubmitted.status).toBe(201);
    expect(resubmitted.body.decisionReason).toBeNull();
    expect(resubmitted.body).toMatchObject({ status: RequestStatus.pending_approval, submittedAt: originalSubmittedAt });
    const inboxAfterResubmit = await request(app.getHttpServer()).get(url("/manager/requests?page=1&pageSize=30")).set("Cookie", managerLogin.cookie);
    expect(inboxAfterResubmit.body.data.some((entry: { id: string }) => entry.id === pending.id)).toBe(true);
    const beforeApproval = await prisma.requestItem.findUniqueOrThrow({ where: { id: employeeView.body.items[0].id } });
    const approved = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: resubmitted.body.rowVersion, comment: "موافق" });
    expect(approved.status).toBe(201);
    expect(approved.body).toMatchObject({ status: RequestStatus.sent_to_warehouse, approvedAt: expect.any(String), warehouseAvailableAt: expect.any(String) });
    const afterApproval = await prisma.requestItem.findUniqueOrThrow({ where: { id: beforeApproval.id } });
    expect(afterApproval.supplierIdSnapshot).toBe(beforeApproval.supplierIdSnapshot);
    const history = await prisma.requestStatusHistory.findMany({ where: { requestId: pending.id }, orderBy: { occurredAt: "asc" } });
    expect(history.some((entry) => entry.fromStatus === RequestStatus.pending_approval && entry.toStatus === RequestStatus.approved && entry.actorType === ActorType.user)).toBe(true);
    expect(history.some((entry) => entry.fromStatus === RequestStatus.approved && entry.toStatus === RequestStatus.sent_to_warehouse && entry.actorType === ActorType.system && entry.actorUserId === null)).toBe(true);
    expect(await prisma.requestApproval.count({ where: { requestId: pending.id, decision: ApprovalDecision.approved } })).toBe(1);
  });

  it("TC-P6-04 rejects with a mandatory reason and keeps the rejected request terminal for normal employee and manager flows", async () => {
    const pending = await createPendingRequest();
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/reject`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion, reason: "" })).status).toBe(400);
    const rejected = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/reject`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion, reason: "الطلب غير مناسب" });
    expect(rejected.status).toBe(201);
    expect(rejected.body.status).toBe(RequestStatus.rejected);
    const rejectedView = await request(app.getHttpServer()).get(url(`/requisitions/${pending.id}`)).set("Cookie", employeeLogin.cookie);
    expect(rejectedView.body.decisionReason).toBe("الطلب غير مناسب");
    expect(rejected.body.approvals.map((entry: { decision: string }) => entry.decision)).toContain(ApprovalDecision.rejected);
    expect(await prisma.requestStatusHistory.count({ where: { requestId: pending.id, fromStatus: RequestStatus.pending_approval, toStatus: RequestStatus.rejected, actorType: ActorType.user } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: pending.id, action: "manager_request_rejected" } })).toBe(1);
    expect((await request(app.getHttpServer()).post(url(`/requisitions/${pending.id}/resubmit`)).set(mutationHeaders(employeeLogin)).send({ expectedRowVersion: rejected.body.rowVersion })).status).toBe(400);
    expect((await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: rejected.body.rowVersion })).status).toBe(409);
    expect((await request(app.getHttpServer()).patch(url(`/manager/requests/${pending.id}/items/${pending.items[0].id}`)).set(mutationHeaders(managerLogin)).send({ itemUnitId: baseUnitId, requestedQuantity: "9", expectedRowVersion: rejected.body.rowVersion })).status).toBe(409);
  });

  it("TC-P6-05 permits exactly one concurrent manager decision and leaves one decision/history trail", async () => {
    const pending = await createPendingRequest();
    const outcomes = await Promise.all([
      request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion }),
      request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/return`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion, reason: "سباق عودة" }),
      request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/reject`)).set(mutationHeaders(managerLogin)).send({ expectedRowVersion: pending.rowVersion, reason: "سباق رفض" }),
    ]);
    expect(outcomes.filter((entry) => entry.status === 201)).toHaveLength(1);
    expect(outcomes.filter((entry) => entry.status === 409)).toHaveLength(2);
    expect(await prisma.requestApproval.count({ where: { requestId: pending.id } })).toBe(1);
    const finalRequest = await prisma.requestRecord.findUniqueOrThrow({ where: { id: pending.id } });
    expect([RequestStatus.returned, RequestStatus.rejected, RequestStatus.sent_to_warehouse]).toContain(finalRequest.status);
    expect(finalRequest.createdByUserId).toBe(employeeId);
  });

  it("routes by kind, protects counts, preserves the approval and issues only the shortage once", async () => {
    // Earlier approval fixtures now enter the daily board too. Close only those
    // test requests before measuring this scenario's two orders and shortage.
    await prisma.requestRecord.updateMany({
      where: { id: { in: requestIds }, branchId, status: RequestStatus.sent_to_warehouse },
      data: { status: RequestStatus.completed },
    });
    const worker=await login((await createUser("warehouse_worker",[branchId])).username);
    const other=await login((await createUser("warehouse_worker",[otherBranchId])).username);
    const read=(who:Login,area:string)=>request(app.getHttpServer()).get(url("/operations/"+area)).set("Cookie",who.cookie);
    const write=(who:Login,area:string,body:object)=>request(app.getHttpServer()).post(url("/operations/"+area)).set(mutationHeaders(who)).send(body);
    const daily=await createPendingRequest("20");
    const monthly=await createPendingRequest("6");
    for(const o of [daily,monthly]){
      const ack = await request(app.getHttpServer()).post(url(`/manager/requests/${o.id}/approve`)).set(mutationHeaders(managerLogin))
        .set("Prefer", "return=minimal")
        .send({expectedRowVersion:o.rowVersion,fulfillmentKind:o===daily?"daily":"monthly"}).expect(201);
      expect(ack.body).toEqual({id:o.id, status:"sent_to_warehouse", rowVersion:o.rowVersion+1});
    }
    await read(worker,"warehouse").expect(403);
    expect((await read(other,"inspection")).body.batches).toEqual([]);
    const result=await read(worker,"inspection").expect(200);
    expect(result.text).not.toMatch(/supplier|price|cost/i);
    const [batch]=result.body.batches;
    expect(batch.orders.map((o:{id:string})=>o.id)).toEqual([daily.id]);
    const itemId=batch.groups[0].itemId;
    const payload={kind:"daily",runId:null,operationId:randomUUID(),revision:0,requests:[{id:daily.id,version:batch.orders[0].version}],
      counts:[{itemId,quantity:"1",unitId:alternateUnitId,factor:"12"}]};
    await write(worker,"inspection",{...payload,counts:[]}).expect(400);
    await write(worker,"inspection",{...payload,counts:[{...payload.counts[0],factor:"1"}]}).expect(409);
    await write(worker,"inspection",payload).expect(201);
    await write(worker,"inspection",payload).expect(201);
    const board=await read(warehouseLogin,"warehouse").expect(200);
    const run=board.body.batches.find((b:{id:string})=>b.id===payload.operationId);
    expect(run.groups[0].buy).toBe("8");
    expect(board.body.batches.find((b:{kind:string})=>b.kind==="monthly").groups[0].buy).toBeNull();
    const base={kind:"daily",runId:run.id,requests:[{id:daily.id,version:run.orders[0].version}],revision:1};
    const edit={...base,action:"edit",lineId:daily.items[0].id,quantity:"24",unitId:baseUnitId};
    await write(warehouseLogin,"warehouse",edit).expect(201);
    await write(warehouseLogin,"warehouse",edit).expect(409);
    expect((await prisma.requestItem.findUniqueOrThrow({where:{id:edit.lineId}})).requestedQuantity.toFixed()).toBe("20");
    expect(await prisma.notification.count({where:{type:"warehouse.adjusted",recipientUserId:{in:fixtureUserIds}}})).toBeGreaterThan(0);
    await write(warehouseLogin,"warehouse",{...base,revision:2,action:"defaults"}).expect(201);
    const issue={...base,revision:3,action:"issue"};
    await write(warehouseLogin,"issue",issue).expect(201);
    await write(warehouseLogin,"issue",issue).expect(409);
    const sheets=await prisma.warehouseSheet.findMany({where:{runId:run.id}});
    expect(sheets).toHaveLength(1);
    expect(sheets[0].snapshot).toMatchObject([{quantity:"12"}]);
    expect((await read(warehouseLogin,"adjustments")).body.rows[0].changes[0]).toContain(batch.orders[0].number);
    await read(worker,"adjustments").expect(403);
    const history=await read(warehouseLogin,"warehouse?view=issued").expect(200);
    expect(history.body.batches[0].sheets[0].number).toBe(sheets[0].number);
    const open=await read(warehouseLogin,"warehouse").expect(200);
    expect(open.body.batches).toHaveLength(1);
    const month=open.body.batches[0];
    const manual={kind:"monthly",runId:null,revision:0,requests:[{id:monthly.id,version:month.orders[0].version}],action:"buy",itemId,quantity:"4"};
    const created=await write(warehouseLogin,"warehouse",manual).expect(201);
    const refreshed=(await read(warehouseLogin,"warehouse")).body.batches[0];
    expect(refreshed.id).toBe(created.body.runId);
    const assigned={...manual,runId:created.body.runId,revision:refreshed.revision,action:"assign",requestId:null,basis:"average",
      requests:[{id:monthly.id,version:refreshed.orders[0].version}]};
    await write(warehouseLogin,"warehouse",{...manual,runId:created.body.runId,revision:1}).expect(409);
    const price=await read(warehouseLogin,"prices?ids="+monthly.id).expect(200);
    const supplierId=price.body[itemId][0].id;
    await write(warehouseLogin,"warehouse",{...assigned,shares:[{supplierId,quantity:"5"}]}).expect(400);
    await write(warehouseLogin,"warehouse",{...assigned,shares:[{supplierId,quantity:"4"}]}).expect(201);
    expect((await read(warehouseLogin,"warehouse")).body.batches[0].groups[0].buy).toBe("4");
  });

});
