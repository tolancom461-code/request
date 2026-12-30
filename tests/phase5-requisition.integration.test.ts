import argon2 from "argon2";
import request from "supertest";
import { PrismaClient, RecordStatus, RequestStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApplication } from "../apps/api/src/main.js";
import { secureMysqlUrl } from "../apps/api/src/config.js";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";

const prisma = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(process.env.DATABASE_URL ?? "") } } });
const password = "phase5-test-password";
let app: NestFastifyApplication;
let suffix = "";
let ownerId = "";
let branchId = "";
let otherBranchId = "";
let categoryId = "";
let branchItemId = "";
let itemUnitId = "";
let otherUnitId = "";
let ownerCookie = "";
let ownerCsrf = "";
let otherCookie = "";
let otherCsrf = "";

const url = (path: string) => `/api/v1${path}`;
const mutate = (cookie: string, csrf: string) => ({ Cookie: cookie, Origin: "http://localhost:5173", "X-CSRF-Token": csrf });

async function login(username: string) {
  const response = await request(app.getHttpServer()).post(url("/auth/login")).send({ username, password });
  expect(response.status).toBe(201);
  return { cookie: String(response.headers["set-cookie"]?.[0]).split(";")[0], csrf: response.body.csrfToken as string };
}

async function cleanup() {
  const requests = await prisma.requestRecord.findMany({ where: { createdByUserId: ownerId }, include: { items: { select: { id: true } } } });
  for (const entry of requests) {
    await prisma.requestStatusHistory.deleteMany({ where: { requestId: entry.id } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: entry.id }, { entityId: { in: entry.items.map((line) => line.id) } }] } });
    await prisma.requestItem.deleteMany({ where: { requestId: entry.id } });
    await prisma.requestRecord.delete({ where: { id: entry.id } });
  }
  await prisma.auditLog.deleteMany({ where: { entityId: branchId, entityType: "branch" } });
  const owner = await prisma.user.findUnique({ where: { id: ownerId } });
  if (owner) {
    await prisma.userBranchScope.deleteMany({ where: { userId: ownerId } });
    await prisma.userRole.deleteMany({ where: { userId: ownerId } });
    await prisma.user.delete({ where: { id: ownerId } });
  }
  await prisma.auditLog.deleteMany({ where: { actorUserId: { in: (await prisma.user.findMany({where:{ username: "p5-pos-" + suffix }})).map(u => u.id) } } });
  const users = await prisma.user.findMany({ where: { email: { contains: suffix } } });
  for (const user of users) {
    await prisma.userBranchScope.deleteMany({ where: { userId: user.id } });
    await prisma.userRole.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.branchItem.deleteMany({ where: { branchId } });
  await prisma.itemUnit.deleteMany({ where: { item: { sku: { startsWith: `P5-SKU-${suffix}` } } } });
  await prisma.item.deleteMany({ where: { sku: { startsWith: `P5-SKU-${suffix}` } } });
  await prisma.unit.deleteMany({ where: { code: { startsWith: `P5-U-${suffix}` } } });
  await prisma.supplier.deleteMany({ where: { supplierCode: { startsWith: `P5-SUP-${suffix}` } } });
  await prisma.category.deleteMany({ where: { code: { startsWith: `P5-CAT-${suffix}` } } });
  await prisma.branch.deleteMany({ where: { code: { in: [`P5-BR-${suffix}`, `P5-OTHER-${suffix}`] } } });
}

beforeAll(async () => {
  process.env.PUBLIC_APP_ORIGIN = "http://localhost:5173";
  await prisma.$connect();
  suffix = crypto.randomUUID().slice(0, 8);
  const role = await prisma.role.findUniqueOrThrow({ where: { code: "branch_employee" } });
  const branch = await prisma.branch.create({ data: { code: `P5-BR-${suffix}`, nameAr: "فرع طلب", nameEn: "Requisition Branch", nameUr: "درخواست برانچ" } });
  const other = await prisma.branch.create({ data: { code: `P5-OTHER-${suffix}`, nameAr: "فرع آخر", nameEn: "Other Branch" } });
  branchId = branch.id;
  otherBranchId = other.id;
  const category = await prisma.category.create({ data: { code: `P5-CAT-${suffix}`, nameAr: "فئة طلب", nameEn: "Request Category" } });
  categoryId = category.id;
  const item = await prisma.item.create({ data: { sku: `P5-SKU-${suffix}`, categoryId, nameAr: "صنف طلب", nameEn: "Requisition Item", nameUr: "درخواست آئٹم" } });
  const unit = await prisma.unit.create({ data: { code: `P5-U-${suffix}`, nameAr: "قطعة", nameEn: "Piece" } });
  const extraUnit = await prisma.unit.create({ data: { code: `P5-U-${suffix}-ALT`, nameAr: "علبة", nameEn: "Box" } });
  const base = await prisma.itemUnit.create({ data: { itemId: item.id, unitId: unit.id, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: item.id } });
  otherUnitId = (await prisma.itemUnit.create({ data: { itemId: item.id, unitId: extraUnit.id, conversionFactorToBase: 12, isBaseUnit: false } })).id;
  itemUnitId = base.id;
  const branchItem = await prisma.branchItem.create({ data: { branchId, itemId: item.id } });
  branchItemId = branchItem.id;
  const supplier = await prisma.supplier.create({ data: { supplierCode: `P5-SUP-${suffix}`, supplierName: "مورد طلب" } });
  await prisma.item.update({ where: { id: (await prisma.branchItem.findUniqueOrThrow({ where: { id: branchItemId } })).itemId }, data: { defaultSupplierId: supplier.id } });
  const owner = await prisma.user.create({ data: { username: `p5-owner-${suffix}`, email: `p5-owner-${suffix}@example.test`, passwordHash: await argon2.hash(password) } });
  ownerId = owner.id;
  await prisma.userRole.create({ data: { userId: owner.id, roleId: role.id } });
  await prisma.userBranchScope.create({ data: { userId: owner.id, branchId } });
  const otherUser = await prisma.user.create({ data: { username: `p5-other-${suffix}`, email: `p5-other-${suffix}@example.test`, passwordHash: await argon2.hash(password) } });
  await prisma.userRole.create({ data: { userId: otherUser.id, roleId: role.id } });
  await prisma.userBranchScope.create({ data: { userId: otherUser.id, branchId: otherBranchId } });
  app = await createApplication();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const ownerSession = await login(owner.username);
  ownerCookie = ownerSession.cookie;
  ownerCsrf = ownerSession.csrf;
  const otherSession = await login(otherUser.username);
  otherCookie = otherSession.cookie;
  otherCsrf = otherSession.csrf;
});

afterAll(async () => { await cleanup(); await app?.close(); await prisma.$disconnect(); });

describe("Phase 5 branch requisition workflow", () => {
  it("keeps offline cursors private to the authenticated employee and branch", async () => {
    const get = (cookie: string, cursor = "") => request(app.getHttpServer())
      .get(url("/requisition/offline")).set("Cookie", cookie).set("X-ROM-Catalog", cursor).expect(200);
    const {body:{catalog}} = await get(ownerCookie);
    expect(catalog.cursor).toMatch(/^[0-9a-f]{64}$/);
    expect(catalog.items.map((row: {branchItemId:string})=>row.branchItemId)).toEqual([branchItemId]);
    const unchanged = await get(ownerCookie,catalog.cursor);
    expect(unchanged.body.delta).toEqual({from:catalog.cursor,removed:[],total:1});
    expect(unchanged.body.catalog.items).toEqual([]);
    const other = await get(otherCookie,catalog.cursor);
    expect(other.body.delta).toBeUndefined();
    expect(other.body.catalog.branch.id).toBe(otherBranchId);
    expect(other.body.catalog.items).toEqual([]);
  });

  it("TC-P5-01 enforces authentication, permission, branch scope, requestable catalog and supplier secrecy", async () => {
    expect((await request(app.getHttpServer()).get(url(`/requisition/branches/${branchId}/categories`))).status).toBe(401);
    expect((await request(app.getHttpServer()).get(url(`/requisition/branches/${branchId}/categories`)).set("Cookie", otherCookie)).status).toBe(403);
    const branches = await request(app.getHttpServer()).get(url("/requisition/branches")).set("Cookie", ownerCookie);
    expect(branches.body).toMatchObject([{ id: branchId, nameUr: "درخواست برانچ" }]);
    const categories = await request(app.getHttpServer()).get(url(`/requisition/branches/${branchId}/categories`)).set("Cookie", ownerCookie);
    expect(categories.status).toBe(200);
    expect(categories.body[0].id).toBe(categoryId);
    const items = await request(app.getHttpServer()).get(url(`/requisition/branches/${branchId}/categories/${categoryId}/items`)).set("Cookie", ownerCookie);
    expect(items.status).toBe(200);
    expect(items.body.data[0]).toMatchObject({ branchItemId, sku: `P5-SKU-${suffix}` });
    expect(JSON.stringify(items.body)).not.toMatch(/supplier/i);
    const units = await request(app.getHttpServer()).get(url(`/requisition/branch-items/${branchItemId}/units`)).set("Cookie", ownerCookie);
    expect(units.status).toBe(200);
    expect(units.body).toHaveLength(2);
    expect(items.body.data[0].units).toEqual(expect.arrayContaining(units.body));
  });

  it("saves the first line with its number, rolls back invalid lines and preserves resumed carts", async () => {
    const send = (unit: string) => request(app.getHttpServer()).post(url("/requisitions"))
      .set(mutate(ownerCookie, ownerCsrf))
      .send({ branchId, firstLine: { branchItemId, itemUnitId: unit, requestedQuantity: "3" } });
    const counter = () => prisma.documentNumberSequence.findMany({ where: { prefix: "Req" }, orderBy: { year: "asc" } });
    const before = await counter();
    expect((await send(crypto.randomUUID())).status).toBe(400);
    expect(await counter()).toEqual(before);
    expect(await prisma.requestRecord.count({ where: { createdByUserId: ownerId, branchId } })).toBe(0);
    const saved = await send(itemUnitId);
    expect(saved.status).toBe(201);
    expect(saved.body.firstLineSaved).toBe(true);
    expect(saved.body.items).toHaveLength(1);
    expect(saved.body.items[0].requestedQuantity).toBe("3");
    const resumed = await send(otherUnitId);
    expect(resumed.body.id).toBe(saved.body.id);
    expect(resumed.body.firstLineSaved).toBe(false);
    expect(resumed.body.items).toEqual(saved.body.items);
    await prisma.requestRecord.update({ where: { id: saved.body.id }, data: { status: RequestStatus.rejected } });
  });

  it("replays acknowledged cart operations once, rejects stale versions and isolates actors", async () => {
    const server = app.getHttpServer();
    const headers = (key: string) => ({ ...mutate(ownerCookie, ownerCsrf), "X-Cart-Actor": ownerId, "X-Cart-Generation": "3", "X-Cart-Operation": key });
    const first = crypto.randomUUID();
    const data = { branchItemId, itemUnitId, requestedQuantity: "2" };
    const before = await prisma.requestRecord.count({where:{branchId}});
    await request(server).post(url("/requisitions"))
      .set({...mutate(ownerCookie,ownerCsrf),"X-Cart-Actor":ownerId,"X-Cart-Operation":first})
      .send({branchId,firstLine:data}).expect(410);
    await request(server).post(url("/requisitions"))
      .set({...headers(first),"X-Cart-Generation":"2"})
      .send({branchId,firstLine:data}).expect(410);
    expect(await prisma.requestRecord.count({where:{branchId}})).toBe(before);
    const create = () => request(server).post(url("/requisitions")).set(headers(first)).send({ branchId, firstLine: data });
    const result = await create();
    expect(result.status).toBe(201);
    const { id, rowVersion, items } = result.body;
    expect((await create()).body.id).toBe(id);
    const path = url("/requisitions/" + id + "/items/" + items[0].id);
    const key = crypto.randomUUID();
    const edit = (quantity: string, operation = key) => request(server).patch(path).set(headers(operation))
      .send({ ...data, requestedQuantity: quantity, expectedRowVersion: rowVersion });
    const saved = await edit("5");
    expect(saved.body).toEqual({ id, rowVersion: rowVersion + 1, changedLineId: items[0].id });
    expect((await edit("5")).body).toEqual(saved.body);
    expect((await edit("6")).status).toBe(409);
    expect((await edit("6", crypto.randomUUID())).status).toBe(409);
    const removeKey = crypto.randomUUID();
    const remove = () => request(server).delete(path + "?expectedRowVersion=" + saved.body.rowVersion).set(headers(removeKey));
    expect((await remove().set("X-Cart-Actor", crypto.randomUUID())).status).toBe(403);
    expect((await remove()).body.rowVersion).toBe(rowVersion + 2);
    expect((await remove()).body.rowVersion).toBe(rowVersion + 2);
    expect(await prisma.auditLog.count({ where: { action: "cart_synced", entityId: id } })).toBe(3);
    await prisma.requestRecord.update({ where: { id }, data: { status: RequestStatus.rejected } });
  });

  it("TC-P5-02 creates a server-numbered draft, enforces CSRF, ownership and line/unit validation", async () => {
    expect((await request(app.getHttpServer()).post(url("/requisitions")).set("Cookie", ownerCookie).send({ branchId })).status).toBe(401);
    const created = await request(app.getHttpServer()).post(url("/requisitions")).set(mutate(ownerCookie, ownerCsrf)).send({ branchId });
    expect(created.status).toBe(201);
    expect(created.body.requestNumber).toMatch(/^Req-\d{4}-\d{4,}$/);
    const requestId = created.body.id as string;
    const resumed = await request(app.getHttpServer()).post(url("/requisitions")).set(mutate(ownerCookie, ownerCsrf)).send({ branchId });
    expect(resumed.status).toBe(201);
    expect(resumed.body.id).toBe(requestId);
    expect((await request(app.getHttpServer()).get(url(`/requisitions/${requestId}`)).set("Cookie", otherCookie)).status).toBe(404);
    expect((await request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId: otherUnitId, requestedQuantity: "0" })).status).toBe(400);
    for (const requestedQuantity of ["1000000000000", "999999999999", 0.0000001]) {
      const invalid = await request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`))
        .set(mutate(ownerCookie, ownerCsrf))
        .send({ branchItemId, itemUnitId: otherUnitId, requestedQuantity, expectedRowVersion: created.body.rowVersion });
      expect(invalid.status).toBe(400);
    }
    const line = await request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId, requestedQuantity: "2", expectedRowVersion: created.body.rowVersion });
    expect(line.status).toBe(201);
    expect(line.body.items).toHaveLength(1);
    const updated = await request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId: otherUnitId, requestedQuantity: "3", expectedRowVersion: line.body.rowVersion });
    expect(updated.status).toBe(201);
    expect(updated.body.items).toHaveLength(1);
    expect(updated.body.items[0].requestedQuantity).toBe("3");
    await prisma.requestRecord.update({ where: { id: requestId }, data: { status: RequestStatus.rejected } });
  });

  it("TC-P5-03 keeps one active cart line under concurrent add and allows exactly one concurrent submit", async () => {
    const created = await request(app.getHttpServer()).post(url("/requisitions")).set(mutate(ownerCookie, ownerCsrf)).send({ branchId });
    const requestId = created.body.id as string;
    const outcomes = await Promise.all([
      request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId, requestedQuantity: "1", expectedRowVersion: created.body.rowVersion }),
      request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId, requestedQuantity: "2", expectedRowVersion: created.body.rowVersion }),
    ]);
    expect(outcomes.filter((entry) => entry.status === 201)).toHaveLength(1);
    expect(outcomes.filter((entry) => entry.status === 409)).toHaveLength(1);
    const draft = await request(app.getHttpServer()).get(url(`/requisitions/${requestId}`)).set("Cookie", ownerCookie);
    expect(draft.body.items.filter((line: { lineStatus: string }) => line.lineStatus === "active")).toHaveLength(1);
    const submitted = await Promise.all([
      request(app.getHttpServer()).post(url(`/requisitions/${requestId}/submit`)).set(mutate(ownerCookie, ownerCsrf)).send({ expectedRowVersion: draft.body.rowVersion }),
      request(app.getHttpServer()).post(url(`/requisitions/${requestId}/submit`)).set(mutate(ownerCookie, ownerCsrf)).send({ expectedRowVersion: draft.body.rowVersion }),
    ]);
    expect(submitted.filter((entry) => entry.status === 201)).toHaveLength(1);
    expect(submitted.filter((entry) => [400, 409].includes(entry.status))).toHaveLength(1);
    expect((await prisma.requestStatusHistory.count({ where: { requestId, fromStatus: RequestStatus.draft, toStatus: RequestStatus.pending_approval } }))).toBe(1);
  });

  it.each([false, true])("TC-P5-04 supports returned branch edit, snapshot refresh and atomic resubmission (keyed: %s)", async keyed => {
    const created = await request(app.getHttpServer()).post(url("/requisitions")).set(mutate(ownerCookie, ownerCsrf)).send({ branchId });
    const requestId = created.body.id as string;
    const line = await request(app.getHttpServer()).post(url(`/requisitions/${requestId}/items`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId, requestedQuantity: "1", expectedRowVersion: created.body.rowVersion });
    const submit = (action: string, version: number) => {
      const headers = { ...mutate(ownerCookie, ownerCsrf), ...(keyed ? {
        "X-Cart-Actor": ownerId, "X-Cart-Generation": "3", "X-Cart-Operation": crypto.randomUUID(),
      } : {}) };
      return () => request(app.getHttpServer()).post(url(`/requisitions/${requestId}/${action}`))
        .set(headers).send({ expectedRowVersion: version });
    };
    const send = submit("submit", line.body.rowVersion);
    const first = await send();
    expect(first.status).toBe(201);
    if (keyed) expect((await send()).body).toEqual(first.body);
    const initialSubmittedAt = first.body.submittedAt;
    await prisma.requestRecord.update({ where: { id: requestId }, data: { status: RequestStatus.returned } });
    const returned = await request(app.getHttpServer()).get(url(`/requisitions/${requestId}`)).set("Cookie", ownerCookie);
    const edited = await request(app.getHttpServer()).patch(url(`/requisitions/${requestId}/items/${returned.body.items[0].id}`)).set(mutate(ownerCookie, ownerCsrf)).send({ branchItemId, itemUnitId: otherUnitId, requestedQuantity: "4", expectedRowVersion: returned.body.rowVersion });
    expect(edited.status).toBe(200);
    const again = submit("resubmit", edited.body.rowVersion);
    const resubmitted = await again();
    expect(resubmitted.status).toBe(201);
    if (keyed) {
      expect((await again()).body).toEqual(resubmitted.body);
      expect(await prisma.requestStatusHistory.count({ where: { requestId, toStatus: "pending_approval" } })).toBe(2);
    }
    expect(resubmitted.body.status).toBe(RequestStatus.pending_approval);
    expect(resubmitted.body.submittedAt).toBe(initialSubmittedAt);
  });

  it("limits POS configuration to admins, preserves branch order, counts only available items and rejects stale changes", async () => {
    const admin = await prisma.user.create({ data: { username: "p5-pos-" + suffix, email: "p5-pos-" + suffix + "@example.test", passwordHash: await argon2.hash(password) } });
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "system_admin" } });
    await prisma.userRole.create({ data: { userId: admin.id, roleId: role.id } });
    const session = await login(admin.username);
    const server = app.getHttpServer();
    const path = url("/admin/branches/" + branchId + "/pos");
    const base = url("/requisition/branches/" + branchId);
    const view = () => request(server).get(base + "/categories?view=pos").set("Cookie", ownerCookie);
    const save = (body: object) => request(server).patch(path).set(mutate(session.cookie, session.csrf)).send(body);
    expect((await request(server).get(path).set("Cookie", ownerCookie)).status).toBe(403);
    expect((await request(server).get(base + "/categories?view=pos").set("Cookie", otherCookie)).status).toBe(403);
    expect((await view()).body).toMatchObject({ categories: [{ id: categoryId, itemCount: 1 }], popularCount: 0, logoDataUrl: null });
    const second = await prisma.category.create({ data: { code: "P5-CAT-" + suffix + "-2", nameAr: "مشروبات", nameUr: "مشروبات" } });
    const source = await prisma.itemUnit.findUniqueOrThrow({ where: { id: itemUnitId }, include: { item: true } });
    const item = await prisma.item.create({ data: { categoryId: second.id, sku: "P5-SKU-" + suffix + "-2", nameAr: "ماء", defaultSupplierId: source.item.defaultSupplierId } });
    await prisma.branchItem.create({ data: { branchId, itemId: item.id } });
    expect((await view()).body.categories).toHaveLength(1);
    await prisma.itemUnit.create({ data: { itemId: item.id, unitId: source.unitId, conversionFactorToBase: 1, isBaseUnit: true, activeBaseItemId: item.id } });
    const body = { revision: 0, categoryOrder: [second.id, categoryId], logoDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
    expect((await request(server).patch(path).set(mutate(ownerCookie, ownerCsrf)).send(body)).status).toBe(403);
    expect((await save({ ...body, logoDataUrl: "data:image/svg+xml;base64,Zm9v" })).status).toBe(400);
    expect((await save({ ...body, categoryOrder: [categoryId, categoryId] })).status).toBe(409);
    expect((await save({ ...body, categoryOrder: [categoryId, crypto.randomUUID()] })).status).toBe(409);
    expect((await save(body)).status).toBe(200);
    expect((await save(body)).status).toBe(409);
    expect((await view()).body).toMatchObject({ logoDataUrl: body.logoDataUrl, categories: [
      { id: second.id, itemCount: 1, nameUr: "مشروبات" }, { id: categoryId, itemCount: 1 },
    ] });
    const page = (n: number) => request(server).get(base + "/items?pageSize=1&locale=ar&page=" + n).set("Cookie", ownerCookie);
    expect((await page(1)).body).toMatchObject({ total: 2, data: [{ categoryId: second.id }] });
    expect((await page(2)).body).toMatchObject({ total: 2, data: [{ categoryId }] });
    expect((await request(server).get(base + "/items?locale=invalid").set("Cookie", ownerCookie)).status).toBe(400);
    const other = await request(server).get(url("/requisition/branches/" + otherBranchId + "/categories?view=pos")).set("Cookie", otherCookie);
    expect(other.body).toMatchObject({ categories: [], logoDataUrl: null, popularCount: 0 });
    expect((await save({ ...body, revision: 1, logoDataUrl: null })).status).toBe(200);
    expect((await view()).body.logoDataUrl).toBeNull();
    const bytes = Buffer.from(body.logoDataUrl.split(",")[1]!, "base64");
    const upload = (cookie: string, csrf: string) => request(server).patch(path).set(mutate(cookie,csrf))
      .field("settings",JSON.stringify({...body, revision:2, logoDataUrl:null}))
      .attach("logo",bytes,{filename:"wrong.jpg",contentType:"image/jpeg"});
    expect((await upload(ownerCookie,ownerCsrf)).status).toBe(403);
    expect((await upload(session.cookie,session.csrf)).status).toBe(200);
    expect((await view()).body.logoDataUrl).toBe(body.logoDataUrl);
    expect((await view()).body).not.toHaveProperty("logoOriginal");
    const original = async () => (await prisma.branchPosSettings.findUniqueOrThrow({where:{branchId}})).logoOriginal;
    expect(Buffer.from((await original())!).equals(bytes)).toBe(true);
    expect((await save({...body, revision:3, keepLogo:true, logoDataUrl:null})).status).toBe(200);
    expect(Buffer.from((await original())!).equals(bytes)).toBe(true);
    expect((await save({...body, revision:4, logoDataUrl:null})).status).toBe(200);
    expect(await original()).toBeNull();
  });

  it("includes only recent approved and still requestable products in branch popularity", async () => {
    const server = app.getHttpServer();
    const base = url("/requisition/branches/" + branchId);
    const popular = () => request(server).get(base + "/items?popular=1").set("Cookie", ownerCookie);
    const draft = await request(server).post(url("/requisitions")).set(mutate(ownerCookie, ownerCsrf))
      .send({ branchId, firstLine: { branchItemId, itemUnitId, requestedQuantity: "2" } });
    expect(draft.status).toBe(201);
    const where = { id: draft.body.id };
    expect((await popular()).body.total).toBe(0);
    await prisma.requestRecord.update({ where, data: { status: "approved", submittedAt: new Date(Date.now() - 91 * 86400000) } });
    expect((await popular()).body.total).toBe(0);
    await prisma.requestRecord.update({ where, data: { submittedAt: new Date() } });
    expect((await popular()).body.data).toMatchObject([{ branchItemId }]);
    const view = await request(server).get(base + "/categories?view=pos").set("Cookie", ownerCookie);
    expect(view.body.popularCount).toBe(1);
    await prisma.branchItem.update({ where: { id: branchItemId }, data: { status: "inactive" } });
    expect((await popular()).body.total).toBe(0);
  });
});
