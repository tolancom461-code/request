import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import request from "supertest";
import { PrismaClient, RequestStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { createApplication } from "../apps/api/src/main.js";
import { secureMysqlUrl } from "../apps/api/src/config.js";
import { checkQuantityBatch } from "../apps/api/src/quantity-summaries.js";

const prisma = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(process.env.DATABASE_URL ?? "") } } });
const password = "phase9-test-password";
const url = (path: string) => `/api/v1${path}`;
type Login = { cookie: string; csrf: string; userId: string };
type Detail = { id: string; rowVersion: number; status: string };
let app: NestFastifyApplication;
let suffix = "";
let branchId = "";
let otherBranchId = "";
let branchItemId = "";
let otherBranchItemId = "";
let unitId = "";
let supplierId = "";
let employee: Login;
let otherEmployee: Login;
let manager: Login;
let otherManager: Login;
let warehouse: Login;
let admin: Login;
let returningManager: Login;
let approvingManager: Login;
let rejectingManager: Login;
let returningManagerUsername = "";
let approvingManagerUsername = "";
let rejectingManagerUsername = "";
const requestIds: string[] = [];
const userIds: string[] = [];

const headers = (login: Login) => ({ Cookie: login.cookie, Origin: "http://localhost:5173", "X-CSRF-Token": login.csrf });
async function login(username: string): Promise<Login> {
  const response = await request(app.getHttpServer()).post(url("/auth/login")).send({ username, password });
  expect(response.status).toBe(201);
  const cookie = String(response.headers["set-cookie"]?.[0]).split(";")[0];
  const me = await request(app.getHttpServer()).get(url("/auth/me")).set("Cookie", cookie);
  return { cookie, csrf: response.body.csrfToken as string, userId: me.body.user.id as string };
}
async function createUser(roleCodes: string[], branchIds: string[], username = `p9-${suffix}-${randomUUID().slice(0, 6)}`) {
  const user = await prisma.user.create({ data: { username, email: `${randomUUID()}@example.test`, passwordHash: await argon2.hash(password) } });
  userIds.push(user.id);
  for (const roleCode of roleCodes) {
    const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }
  for (const scopedBranchId of branchIds) await prisma.userBranchScope.create({ data: { userId: user.id, branchId: scopedBranchId } });
  return user;
}
async function submit(loginUser: Login, scopedBranchId: string, scopedBranchItemId: string): Promise<Detail> {
  const created = await request(app.getHttpServer()).post(url("/requisitions")).set(headers(loginUser)).send({ branchId: scopedBranchId });
  expect(created.status).toBe(201);
  const line = await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/items`)).set(headers(loginUser)).send({ branchItemId: scopedBranchItemId, itemUnitId: unitId, requestedQuantity: "3", expectedRowVersion: created.body.rowVersion });
  expect(line.status).toBe(201);
  const submitted = await request(app.getHttpServer()).post(url(`/requisitions/${created.body.id}/submit`)).set(headers(loginUser)).send({ expectedRowVersion: line.body.rowVersion });
  expect(submitted.status).toBe(201);
  requestIds.push(created.body.id);
  const detail = await request(app.getHttpServer()).get(url(`/requisitions/${created.body.id}`)).set("Cookie", loginUser.cookie);
  expect(detail.status).toBe(200);
  return detail.body as Detail;
}
async function progressToCompleted(pending: Detail) {
  const approved = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(headers(manager)).send({ expectedRowVersion: pending.rowVersion });
  expect(approved.status).toBe(201);
  expect(approved.body.status).toBe(RequestStatus.sent_to_warehouse);
  // Completed documents are historical report fixtures. The operations center
  // no longer exposes the former delivery transitions.
  const states = [RequestStatus.sent_to_warehouse, RequestStatus.preparing, RequestStatus.ready, RequestStatus.dispatched, RequestStatus.completed];
  await prisma.$transaction(async tx => {
    await tx.requestRecord.update({where:{id:pending.id}, data:{status:RequestStatus.completed, rowVersion:{increment:4}}});
    for (const [i,toStatus] of states.slice(1).entries()) {
      await tx.requestStatusHistory.create({data:{requestId:pending.id,actorType:"user",actorUserId:warehouse.userId,
        fromStatus:states[i],toStatus,occurredAt:new Date()}});
    }
  });
}
async function cleanup() {
  await prisma.notification.deleteMany({ where: { recipientUserId: { in: userIds } } });
  for (const requestId of requestIds) {
    const lines = await prisma.requestItem.findMany({ where: { requestId }, select: { id: true } });
    await prisma.requestApproval.deleteMany({ where: { requestId } });
    await prisma.requestStatusHistory.deleteMany({ where: { requestId } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: requestId }, { entityId: { in: lines.map((line) => line.id) } }] } });
    await prisma.requestItem.deleteMany({ where: { requestId } });
    await prisma.requestRecord.deleteMany({ where: { id: requestId } });
  }
  await prisma.auditLog.deleteMany({ where: { actorUserId: { in: userIds } } });
  await prisma.userBranchScope.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.branchItem.deleteMany({ where: { branchId: { in: [branchId, otherBranchId] } } });
  await prisma.itemUnit.deleteMany({ where: { item: { sku: { startsWith: `P9-SKU-${suffix}` } } } });
  await prisma.item.deleteMany({ where: { sku: { startsWith: `P9-SKU-${suffix}` } } });
  await prisma.unit.deleteMany({ where: { code: { startsWith: `P9-U-${suffix}` } } });
  await prisma.supplier.deleteMany({ where: { id: supplierId } });
  await prisma.category.deleteMany({ where: { code: { startsWith: `P9-CAT-${suffix}` } } });
  await prisma.branch.deleteMany({ where: { id: { in: [branchId, otherBranchId] } } });
}

beforeAll(async () => {
  process.env.PUBLIC_APP_ORIGIN = "http://localhost:5173";
  await prisma.$connect();
  suffix = randomUUID().slice(0, 8);
  branchId = (await prisma.branch.create({ data: { code: `P9-BR-${suffix}`, nameAr: "فرع التقارير", nameEn: "Reports Branch" } })).id;
  otherBranchId = (await prisma.branch.create({ data: { code: `P9-OTHER-${suffix}`, nameAr: "فرع آخر", nameEn: "Other Branch" } })).id;
  const category = await prisma.category.create({ data: { code: `P9-CAT-${suffix}`, nameAr: "فئة التقارير", nameEn: "Reports Category" } });
  const item = await prisma.item.create({ data: { sku: `P9-SKU-${suffix}`, categoryId: category.id, nameAr: "صنف لقطة", nameEn: "Snapshot Item", nameUr: "اسنیپ شاٹ آئٹم" } });
  const unit = await prisma.unit.create({ data: { code: `P9-U-${suffix}`, nameAr: "قطعة", nameEn: "Piece" } });
  unitId = (await prisma.itemUnit.create({ data: { itemId: item.id, unitId: unit.id, conversionFactorToBase: 2, isBaseUnit: true, activeBaseItemId: item.id } })).id;
  branchItemId = (await prisma.branchItem.create({ data: { branchId, itemId: item.id } })).id;
  otherBranchItemId = (await prisma.branchItem.create({ data: { branchId: otherBranchId, itemId: item.id } })).id;
  supplierId = (await prisma.supplier.create({ data: { supplierCode: `P9-SUP-${suffix}`, supplierName: "Snapshot Supplier" } })).id;
  await prisma.item.update({ where: { id: (await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemId } })).itemId }, data: { defaultSupplierId: supplierId } });
  await prisma.item.update({ where: { id: (await prisma.branchItem.findUniqueOrThrow({ where: { id: otherBranchItemId } })).itemId }, data: { defaultSupplierId: supplierId } });
  const users = await Promise.all([
    createUser(["branch_employee"], [branchId], `=P9Creator-${suffix}`),
    createUser(["branch_employee"], [otherBranchId]),
    createUser(["branch_manager"], [branchId]),
    createUser(["branch_manager"], [otherBranchId]),
    createUser(["warehouse_manager"], [branchId]),
    createUser(["system_admin"], [branchId]),
    createUser(["branch_manager"], [branchId], `p9-return-${suffix}`),
    createUser(["branch_manager"], [branchId], `p9-approve-${suffix}`),
    createUser(["branch_manager"], [branchId], `p9-reject-${suffix}`),
  ]);
  app = await createApplication();
  // Start one loopback listener before the concurrent Supertest logins.
  await app.listen(0, "127.0.0.1");
  [employee, otherEmployee, manager, otherManager, warehouse, admin, returningManager, approvingManager, rejectingManager] = await Promise.all(users.map((user) => login(user.username)));
  [, , , , , , { username: returningManagerUsername }, { username: approvingManagerUsername }, { username: rejectingManagerUsername }] = users;
});

afterAll(async () => { await cleanup(); await app?.close(); await prisma.$disconnect(); });

describe("Quantity summaries", () => {
  // Keep the two HTTP suites independent under the normal per-IP request limit.
  afterAll(async () => {
    await app.close();
    app = await createApplication();
    await app.listen(0, "127.0.0.1");
  });
  it("DB-007 separates submission from approval and limits quantity pages and exports to the branch", async () => {
    const own = await submit(employee, branchId, branchItemId);
    const other = await submit(otherEmployee, otherBranchId, otherBranchItemId);
    const read = (path: string) => request(app.getHttpServer()).get(url(path)).set("Cookie", manager.cookie);
    const { requestNumber } = await prisma.requestRecord.findUniqueOrThrow({ where: { id: own.id } });
    const filter = "search=" + encodeURIComponent(requestNumber);
    await prisma.requestItem.updateMany({ where: { requestId: own.id }, data: { requestedQuantity: 5, baseQuantitySnapshot: 10 } });
    await progressToCompleted(own);
    await prisma.$transaction(async tx => {
      expect((await checkQuantityBatch(tx, "requested", [own.id], false)).matched).toBe(true);
      await tx.reportQuantitySummary.deleteMany({ where: { requestId: own.id, kind: "requested" } });
      expect((await checkQuantityBatch(tx, "requested", [own.id], true)).missing).toBe(1);
      expect((await checkQuantityBatch(tx, "requested", [own.id], true)).missing).toBe(0);
      expect((await checkQuantityBatch(tx, "approved", [own.id], false)).matched).toBe(true);
    });
    const page = await read("/reports/quantities?" + filter + "&pageSize=1");
    expect(page.status).toBe(200);
    expect(page.body.total).toBe(2);
    expect(page.body.data).toHaveLength(1);
    const second = await read("/reports/quantities?" + filter + "&page=2&pageSize=1");
    expect([...page.body.data, ...second.body.data]).toEqual(expect.arrayContaining([
      expect.objectContaining({ movement: "requested", quantity: "3", documents: 1, documentNumber: requestNumber }),
      expect.objectContaining({ movement: "approved", quantity: "5", documents: 1, documentNumber: requestNumber }),
    ]));
    expect((await read("/reports/quantities?" + filter + "&movement=approved&status=completed")).body.total).toBe(1);
    expect((await read("/reports/quantities?branchId=" + otherBranchId)).status).toBe(403);
    const forbidden = await prisma.requestRecord.findUniqueOrThrow({ where: { id: other.id } });
    expect((await read("/reports/quantities?search=" + forbidden.requestNumber)).body.total).toBe(0);
    const csv = await read("/reports/export?report=quantities&movement=requested&" + filter);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(requestNumber);
    expect(csv.text).not.toContain(forbidden.requestNumber);
    expect(csv.text).not.toContain('"approved"');
    expect((await request(app.getHttpServer()).get(url("/reports/quantities")).set("Cookie", employee.cookie)).status).toBe(403);
  });
  it("DB-007 rolls back differences, filters quotes, and scopes transfer quantities by verified branch identity", async () => {
    const key = randomUUID().replaceAll("-", "");
    const source = await prisma.historicalEntity.create({ data: { sourceKey: key, kind: "branch", name: key } });
    const audit = await prisma.auditLog.create({ data: { entityType: "historical_branch_activation", actorType: "system",
      action: "history.branches_activation_prepared", entityId: source.id,
      afterData: { branches: [{ branchId, sourceIdentity: key }] } } });
    const ids: string[] = [];
    try {
      for (const [index, kind] of ["transfer", "purchase", "purchase"].entries()) {
        const doc = await prisma.historicalDocument.create({ data: { kind, number: key + index, contentHash: key,
          documentDate: new Date("2026-01-01"), sourceStatus: index === 2 ? "عرض سعر" : "أمر شراء",
          ...(index === 0 ? { branchId: source.id } : { supplierId: source.id }),
          lines: { create: ["kg", "kg", "box"].map((sourceUnit, position) => ({
            position, sourceRow: position + 1, sourceCode: "123", sourceName: "test", sourceUnit,
            quantity: "0.125", issues: [], sourceData: {},
          })) },
        } });
        ids.push(doc.id);
      }
      await prisma.$transaction(async tx => {
        expect((await checkQuantityBatch(tx, "transfer", [ids[0]], true)).rows).toBe(2);
        expect((await checkQuantityBatch(tx, "imported", ids.slice(1), true)).rows).toBe(2);
      });
      await expect(prisma.$transaction(async tx => {
        await tx.reportQuantitySummary.updateMany({ where: { historyId: ids[0] }, data: { quantity: "100" } });
        await checkQuantityBatch(tx, "transfer", [ids[0]], true);
      })).rejects.toThrow(/discrepancy/);
      const read = async (account: Login, detail = false) => {
        const res = await request(app.getHttpServer()).get(url("/reports/quantities?search=" + key
          + "&from=2025-12-31T21:00:00.000Z&to=2026-01-01T20:59:59.999Z"
          + (detail ? "&byDocument=1" : ""))).set("Cookie", account.cookie);
        expect(res.status).toBe(200);
        return res.body;
      };
      expect((await read(otherManager)).total).toBe(0);
      expect((await read(manager)).data).toEqual(expect.arrayContaining([
        expect.objectContaining({ movement: "transfer", unit: "kg", quantity: "0.25" }),
        expect.objectContaining({ movement: "transfer", unit: "box", quantity: "0.125" }),
      ]));
      expect((await read(manager)).total).toBe(2);
      expect((await read(manager, true)).data[0]).toMatchObject({ documentNumber: key + "0", movementDate: "2026-01-01" });
      expect((await read(admin)).total).toBe(4);
    } finally {
      await prisma.historicalDocumentLine.deleteMany({ where: { documentId: { in: ids } } });
      await prisma.historicalDocument.deleteMany({ where: { id: { in: ids } } });
      await prisma.auditLog.delete({ where: { id: audit.id } });
      await prisma.historicalEntity.delete({ where: { id: source.id } });
    }
  });
});

describe("Phase 9 reports and dashboards", () => {
  it("TC-P9-01 enforces authentication, report permissions, and server-side branch scope", async () => {
    const own = await submit(employee, branchId, branchItemId);
    await submit(otherEmployee, otherBranchId, otherBranchItemId);
    expect((await request(app.getHttpServer()).get(url("/reports/dashboard"))).status).toBe(401);
    expect((await request(app.getHttpServer()).get(url("/reports/dashboard")).set("Cookie", employee.cookie)).status).toBe(403);
    const scoped = await request(app.getHttpServer()).get(url("/reports/requests?pageSize=50")).set("Cookie", manager.cookie);
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.map((row: { id: string }) => row.id)).toContain(own.id);
    expect(scoped.body.data.every((row: { branch: { id: string } }) => row.branch.id === branchId)).toBe(true);
    expect((await request(app.getHttpServer()).get(url(`/reports/requests?branchId=${otherBranchId}`)).set("Cookie", manager.cookie)).status).toBe(403);
    const all = await request(app.getHttpServer()).get(url("/reports/requests?pageSize=50")).set("Cookie", admin.cookie);
    expect(all.status).toBe(200);
    expect(all.body.data.some((row: { branch: { id: string } }) => row.branch.id === otherBranchId)).toBe(true);
  });

  it("TC-P9-02 reports frozen supplier and base quantity snapshots after current master data changes", async () => {
    const pending = await submit(employee, branchId, branchItemId);
    await prisma.supplier.update({ where: { id: supplierId }, data: { supplierName: "Mutated Current Supplier" } });
    const suppliers = await request(app.getHttpServer()).get(url("/reports/suppliers")).set("Cookie", manager.cookie);
    expect(suppliers.status).toBe(200);
    const snapshot = suppliers.body.data.find((row: { supplierSnapshot: { code: string } }) => row.supplierSnapshot.code === `P9-SUP-${suffix}`);
    expect(snapshot.supplierSnapshot.name).toBe("Snapshot Supplier");
    const items = await request(app.getHttpServer()).get(url("/reports/items")).set("Cookie", manager.cookie);
    expect(items.status).toBe(200);
    expect(Number(items.body.data.find((row: { item: { sku: string } }) => row.item.sku === `P9-SKU-${suffix}`).totalBaseQuantity)).toBeGreaterThanOrEqual(6);
    expect(pending.status).toBe(RequestStatus.pending_approval);
  });

  it("TC-P9-03 derives dashboard, lifecycle, approval, and warehouse values from committed transitions", async () => {
    await progressToCompleted(await submit(employee, branchId, branchItemId));
    const dashboard = await request(app.getHttpServer()).get(url("/reports/dashboard")).set("Cookie", manager.cookie);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.kpis.submittedRequests).toBeGreaterThanOrEqual(3);
    expect(Number(dashboard.body.kpis.totalActiveRequestedBaseQuantity)).toBeGreaterThanOrEqual(18);
    const lifecycle = await request(app.getHttpServer()).get(url("/reports/status-lifecycle")).set("Cookie", manager.cookie);
    expect(lifecycle.status).toBe(200);
    expect(lifecycle.body.transitionEventCounts.completed).toBeGreaterThanOrEqual(1);
    const approvals = await request(app.getHttpServer()).get(url("/reports/approvals")).set("Cookie", manager.cookie);
    expect(approvals.status).toBe(200);
    expect(approvals.body.decisionCounts.approved).toBeGreaterThanOrEqual(1);
    const warehouseReport = await request(app.getHttpServer()).get(url("/reports/warehouse")).set("Cookie", manager.cookie);
    expect(warehouseReport.status).toBe(200);
    expect(warehouseReport.body.counts.completedEvents).toBeGreaterThanOrEqual(1);
    for (const filter of ["status=draft", "search=unmatched-" + randomUUID()]) {
      const filtered = async (path: string) => {
        const response = await request(app.getHttpServer()).get(url("/reports/" + path + "?" + filter)).set("Cookie", manager.cookie);
        expect(response.status).toBe(200);
        return response.body;
      };
      expect((await filtered("warehouse")).counts.completedEvents).toBe(0);
      expect((await filtered("approvals")).decisionCounts.approved).toBe(0);
      const lifecycle = await filtered("status-lifecycle");
      expect(lifecycle.transitionEventCounts.completed).toBe(0);
      expect(lifecycle.currentStatusDistribution.completed).toBe(0);
    }
  });

  it("TC-P9-04 exports only authorized scoped rows with CSV escaping and no mutable payloads", async () => {
    const branches = url("/reports/export?from=2026-11-18T21%3A00%3A00.000Z&to=2026-12-19T20%3A59%3A59.999Z&page=1&pageSize=15&sort=submittedAt&direction=desc&report=branches");
    for (const account of [manager, warehouse, admin]) {
      const response = await request(app.getHttpServer()).get(branches).set("Cookie", account.cookie);
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("text/csv");
    }
    const forbidden = await request(app.getHttpServer()).get(branches).set("Cookie", employee.cookie);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.code).toBe("PERMISSION_REQUIRED");
    const denied = await request(app.getHttpServer()).get(url("/reports/export?report=requests")).set("Cookie", employee.cookie);
    expect(denied.status).toBe(403);
    const foreign = await request(app.getHttpServer()).get(url(`/reports/export?report=requests&branchId=${otherBranchId}`)).set("Cookie", manager.cookie);
    expect(foreign.status).toBe(403);
    const exported = await request(app.getHttpServer()).get(url("/reports/export?report=requests")).set("Cookie", manager.cookie);
    expect(exported.status).toBe(200);
    expect(exported.headers["content-type"]).toContain("text/csv");
    expect(exported.text.startsWith("\uFEFF")).toBe(true);
    expect(exported.text).toContain("'=P9Creator-");
    expect(exported.text).not.toContain('"=P9Creator-');
    expect(exported.text).not.toContain(otherBranchId);
  });

  it("TC-P9-05 records dashboard and request-report timings on the isolated database", async () => {
    for (let index = 0; index < 12; index += 1) {
      const submittedAt = new Date(Date.now() - (index + 1) * 60_000);
      const reportRequest = await prisma.requestRecord.create({
        data: {
          requestNumber: `P9-PERF-${suffix}-${index}`,
          branchId,
          createdByUserId: employee.userId,
          status: index % 3 === 0 ? RequestStatus.completed : RequestStatus.pending_approval,
          submittedAt,
          approvedAt: index % 3 === 0 ? new Date(submittedAt.getTime() + 60_000) : null,
          warehouseAvailableAt: index % 3 === 0 ? new Date(submittedAt.getTime() + 120_000) : null,
        },
      });
      requestIds.push(reportRequest.id);
      await prisma.requestItem.create({
        data: {
          requestId: reportRequest.id,
          branchItemIdSnapshot: branchItemId,
          itemIdSnapshot: (await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemId } })).itemId,
          itemUnitIdSnapshot: unitId,
          supplierIdSnapshot: supplierId,
          supplierCodeSnapshot: `P9-SUP-${suffix}`,
          supplierNameSnapshot: "Snapshot Supplier",
          requestedQuantity: "3",
          conversionFactorSnapshot: "2",
          baseQuantitySnapshot: "6",
        },
      });
      await prisma.requestStatusHistory.create({ data: { requestId: reportRequest.id, actorType: "user", actorUserId: employee.userId, fromStatus: RequestStatus.draft, toStatus: RequestStatus.pending_approval, occurredAt: submittedAt } });
      if (index % 3 === 0) {
        await prisma.requestStatusHistory.create({ data: { requestId: reportRequest.id, actorType: "user", actorUserId: manager.userId, fromStatus: RequestStatus.pending_approval, toStatus: RequestStatus.approved, occurredAt: new Date(submittedAt.getTime() + 60_000) } });
        await prisma.requestStatusHistory.create({ data: { requestId: reportRequest.id, actorType: "user", actorUserId: manager.userId, fromStatus: RequestStatus.approved, toStatus: RequestStatus.sent_to_warehouse, occurredAt: new Date(submittedAt.getTime() + 120_000) } });
        await prisma.requestStatusHistory.create({ data: { requestId: reportRequest.id, actorType: "user", actorUserId: warehouse.userId, fromStatus: RequestStatus.sent_to_warehouse, toStatus: RequestStatus.completed, occurredAt: new Date(submittedAt.getTime() + 180_000) } });
      }
    }
    const dashboardStartedAt = Date.now();
    const dashboard = await request(app.getHttpServer()).get(url("/reports/dashboard")).set("Cookie", manager.cookie);
    const dashboardMs = Date.now() - dashboardStartedAt;
    const requestsStartedAt = Date.now();
    const detailed = await request(app.getHttpServer()).get(url("/reports/requests?page=1&pageSize=50&sort=submittedAt&direction=desc")).set("Cookie", manager.cookie);
    const requestsMs = Date.now() - requestsStartedAt;
    expect(dashboard.status).toBe(200);
    expect(detailed.status).toBe(200);
    expect(dashboardMs).toBeLessThan(60_000);
    expect(requestsMs).toBeLessThan(60_000);
    console.info("phase9-performance", JSON.stringify({ fixtureRequests: 12, dashboardMs, requestsMs, environment: "Isolated test fixture" }));
  });

  it("TC-P9C1-01 attributes a resubmitted approval duration only to the manager who approved it", async () => {
    const before = await request(app.getHttpServer()).get(url("/reports/approvals")).set("Cookie", admin.cookie);
    expect(before.status).toBe(200);
    const pending = await submit(employee, branchId, branchItemId);
    const returned = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/return`)).set(headers(returningManager)).send({ expectedRowVersion: pending.rowVersion, reason: "مراجعة مدير A" });
    expect(returned.status).toBe(201);
    const employeeView = await request(app.getHttpServer()).get(url(`/requisitions/${pending.id}`)).set("Cookie", employee.cookie);
    expect(employeeView.status).toBe(200);
    const changed = await request(app.getHttpServer()).patch(url(`/requisitions/${pending.id}/items/${employeeView.body.items[0].id}`)).set(headers(employee)).send({ branchItemId, itemUnitId: unitId, requestedQuantity: "4", expectedRowVersion: employeeView.body.rowVersion });
    expect(changed.status).toBe(200);
    const resubmitted = await request(app.getHttpServer()).post(url(`/requisitions/${pending.id}/resubmit`)).set(headers(employee)).send({ expectedRowVersion: changed.body.rowVersion });
    expect(resubmitted.status).toBe(201);
    const latest = await prisma.reportQuantitySummary.findMany({ where: { requestId: pending.id, kind: "requested" } });
    expect(latest.map(row => row.quantity.toFixed())).toEqual(["4"]);
    const approved = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/approve`)).set(headers(approvingManager)).send({ expectedRowVersion: resubmitted.body.rowVersion });
    expect(approved.status).toBe(201);
    expect(approved.body.status).toBe(RequestStatus.sent_to_warehouse);
    const report = await request(app.getHttpServer()).get(url("/reports/approvals")).set("Cookie", admin.cookie);
    expect(report.status).toBe(200);
    const returnedRow = report.body.byManager.find((row: { actor: { id: string } }) => row.actor.id === returningManager.userId);
    const approvedRow = report.body.byManager.find((row: { actor: { id: string } }) => row.actor.id === approvingManager.userId);
    expect(returnedRow).toMatchObject({ approved: 0, returned: 1, rejected: 0, averageApprovalCycleMinutes: null });
    expect(approvedRow).toMatchObject({ approved: 1, returned: 0, rejected: 0 });
    expect(typeof approvedRow.averageApprovalCycleMinutes).toBe("number");
    expect(report.body.decisionCounts.approved).toBe(before.body.decisionCounts.approved + 1);
    expect(report.body.decisionCounts.returned).toBe(before.body.decisionCounts.returned + 1);
    expect(report.body.decisionCounts.total).toBe(before.body.decisionCounts.total + 2);
    const beforeBranch = before.body.byBranch.find((row: { branch: { id: string } }) => row.branch.id === branchId) ?? { approved: 0, returned: 0, rejected: 0 };
    const afterBranch = report.body.byBranch.find((row: { branch: { id: string } }) => row.branch.id === branchId);
    expect(afterBranch).toMatchObject({ approved: beforeBranch.approved + 1, returned: beforeBranch.returned + 1, rejected: beforeBranch.rejected });
    const exported = await request(app.getHttpServer()).get(url("/reports/export?report=approvals")).set("Cookie", admin.cookie);
    expect(exported.status).toBe(200);
    expect(exported.text).toContain(returningManagerUsername);
    expect(exported.text).toContain(approvingManagerUsername);
    expect(exported.text).toContain(`"${returningManagerUsername}","0","1","0","N/A"`);
  });

  it("TC-P9C1-02 keeps a rejecting-only manager approval duration null", async () => {
    const pending = await submit(employee, branchId, branchItemId);
    const rejected = await request(app.getHttpServer()).post(url(`/manager/requests/${pending.id}/reject`)).set(headers(rejectingManager)).send({ expectedRowVersion: pending.rowVersion, reason: "قرار رفض نهائي" });
    expect(rejected.status).toBe(201);
    expect(rejected.body.status).toBe(RequestStatus.rejected);
    expect((await request(app.getHttpServer()).post(url(`/requisitions/${pending.id}/resubmit`)).set(headers(employee)).send({ expectedRowVersion: rejected.body.rowVersion })).status).toBe(400);
    const report = await request(app.getHttpServer()).get(url("/reports/approvals")).set("Cookie", admin.cookie);
    expect(report.status).toBe(200);
    const rejectedRow = report.body.byManager.find((row: { actor: { id: string } }) => row.actor.id === rejectingManager.userId);
    expect(rejectedRow).toMatchObject({ approved: 0, returned: 0, rejected: 1, averageApprovalCycleMinutes: null });
    const exported = await request(app.getHttpServer()).get(url("/reports/export?report=approvals")).set("Cookie", admin.cookie);
    expect(exported.status).toBe(200);
    expect(exported.text).toContain(`"${rejectingManagerUsername}","0","0","1","N/A"`);
  });
});
