import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, it, expect, vi } from "vitest";
import request from "supertest";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import { createApplication } from "../apps/api/src/main";
import { StorageService } from "../apps/api/src/storage.service";
import { secureMysqlUrl } from "../apps/api/src/config";
import { requestableItem } from "../apps/api/src/branch-pos";

const db = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(process.env.DATABASE_URL!) } } });
let app: Awaited<ReturnType<typeof createApplication>>;
const suffix = randomUUID().slice(0, 8),
  b = randomUUID(),
  other = randomUUID(),
  unitId = randomUUID(),
  categoryId = randomUUID(),
  supplierId = randomUUID();
const accounts: string[] = [];
const origin = "http://localhost:5173";
const base = "/api/v1/chef/";
type Auth = { Cookie: string; Origin: string; "X-CSRF-Token": string };
let chef: Auth, employee: Auth, warehouse: Auth, outsider: Auth;
async function login(code: string, branchId = b) {
  const password = randomUUID();
  const user = await db.user.create({
    data: { username: "chef" + randomUUID().slice(0, 8), passwordHash: await argon2.hash(password) },
  });
  accounts.push(user.id);
  const role = await db.role.findUniqueOrThrow({ where: { code } });
  await db.userRole.create({ data: { userId: user.id, roleId: role.id } });
  await db.userBranchScope.create({ data: { userId: user.id, branchId } });
  const session = await request(app.getHttpServer())
    .post("/api/v1/auth/login")
    .send({ username: user.username, password })
    .expect(201);
  return {
    Cookie: session.headers["set-cookie"][0].split(";")[0],
    Origin: origin,
    "X-CSRF-Token": session.body.csrfToken,
  };
}
const get = (path: string, actor = chef) =>
  request(app.getHttpServer())
    .get(base + path)
    .set(actor);
const post = (path: string, body: object, actor = chef) =>
  request(app.getHttpServer())
    .post(base + path)
    .set(actor)
    .send(body);
beforeAll(async () => {
  process.env.PUBLIC_APP_ORIGIN = origin;
  for (const id of [b, other])
    await db.branch.create({ data: { id, code: id, nameAr: "فرع تجربة", nameEn: "Chef test" } });
  await db.unit.create({ data: { id: unitId, code: suffix, nameAr: "وحدة تجربة" } });
  await db.category.create({ data: { id: categoryId, code: suffix, nameAr: "فئة تجربة" } });
  if (!(await db.supplier.count({ where: { supplierName: "مورد داخلي", deletedAt: null, status: "active" } })))
    await db.supplier.create({ data: { id: supplierId, supplierCode: suffix, supplierName: "مورد داخلي" } });
  app = await createApplication();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const storage = app.get(StorageService);
  vi.spyOn(storage, "signedItemImageUrl").mockImplementation(async key => "https://example.test/" + key);
  vi.spyOn(storage, "putItemImage").mockImplementation(async id => "items/" + id + "/new.webp");
  vi.spyOn(storage, "readItemImage").mockResolvedValue(Buffer.from("mock"));
  vi.spyOn(storage, "storePair").mockImplementation(async id => "items/" + id + "/pair.webp");
  vi.spyOn(storage, "removeItemImage").mockResolvedValue(undefined);
  chef = await login("branch_manager");
  employee = await login("branch_employee");
  warehouse = await login("warehouse_manager");
  outsider = await login("warehouse_manager", other);
});
afterAll(async () => {
  await app?.close();
  const ids = [b, other];
  await db.chefPurchase.deleteMany({ where: { recipe: { branchId: { in: ids } } } });
  await db.chefRecipe.deleteMany({ where: { branchId: { in: ids } } });
  await db.chefTrial.deleteMany({ where: { branchId: { in: ids } } });
  await db.chefPhoto.deleteMany({ where: { branchId: { in: ids } } });
  await db.branchItem.deleteMany({ where: { branchId: { in: ids } } });
  await db.itemUnit.deleteMany({ where: { unitId } });
  await db.itemSupplier.deleteMany({ where: { item: { categoryId } } });
  await db.itemSearchTerm.deleteMany({ where: { item: { categoryId } } });
  await db.item.deleteMany({ where: { categoryId } });
  await db.category.deleteMany({ where: { id: categoryId } });
  await db.unit.deleteMany({ where: { id: unitId } });
  await db.supplier.deleteMany({ where: { id: supplierId } });
  await db.notification.deleteMany({ where: { recipientUserId: { in: accounts } } });
  await db.auditLog.deleteMany({ where: { actorUserId: { in: accounts } } });
  await db.serverSession.deleteMany({ where: { userId: { in: accounts } } });
  await db.userRole.deleteMany({ where: { userId: { in: accounts } } });
  await db.userBranchScope.deleteMany({ where: { userId: { in: accounts } } });
  await db.user.deleteMany({ where: { id: { in: accounts } } });
  await db.branch.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
  vi.restoreAllMocks();
});
it("limits chef and warehouse data by grant and branch", async () => {
  await get(b + "/work", employee).expect(403);
  await get(other + "/work").expect(403);
  await get("warehouse").expect(403);
  await get(b + "/work", warehouse).expect(403);
  expect((await get("branches").expect(200)).body.map((x: any) => x.id)).toEqual([b]);
});
it("takes a trial through ordering, tasting, approval, conversion and scoped deactivation", async () => {
  const photoId = (
    await request(app.getHttpServer())
      .post(base + b + "/photo")
      .set(chef)
      .attach("file", Buffer.from("mock"), "trial.png")
      .expect(201)
  ).body.id;
  const fresh = { name: "مكوّن " + suffix, unitId, photoId };
  const id = randomUUID(),
    line = { id: randomUUID(), name: "صوص", unit: "جرام", qty: 20 };
  const recipe = { id, name: "طبق", servings: 1, notes: "", lines: [{ ...line, fresh }] };
  const path = b + "/recipes/" + id;
  await post(b + "/recipes", recipe).expect(201);
  expect((await get(b + "/work?view=catalog").expect(200)).body).toMatchObject({
    recipes: [],
    trials: [],
    photos: [],
  });
  const convert = { trial: { id: line.id, revision: 1 }, create: { ...fresh, categoryId } };
  await post(b + "/products", convert).expect(400);
  const buy = { revision: 1, lines: [{ id: line.id, unit: "عبوة", qty: 1 }], notes: "" };
  await post(path + "/purchase", buy).expect(201);
  await post(path + "/purchase", buy).expect(409);
  const order = (await get("warehouse", warehouse).expect(200)).body[0];
  expect(order.lines[0].market).toEqual(fresh.name);
  expect((await get("warehouse", outsider)).body).toEqual([]);
  const move = "warehouse/" + order.id + "/status";
  await post(move, { state: "buying" }, outsider).expect(403);
  await post(move, { state: "purchased" }, warehouse).expect(409);
  await post(move, { state: "buying" }, warehouse).expect(201);
  await post(move, { state: "purchased" }, warehouse).expect(201);
  expect(await db.notification.count({ where: { recipientUserId: accounts[2], type: "chef.sent" } })).toBe(1);
  const taste = (state: string, revision: number, photos: string[] = []) =>
    post(path + "/taste", { state, revision, photos, tasting: "" });
  await taste("approved", 2).expect(409);
  await taste("testing", 2).expect(201);
  await taste("approved", 3, [photoId]).expect(201);
  await taste("rejected", 4).expect(409);
  const itemId = (await post(b + "/products", convert).expect(201)).body.id;
  expect(await db.item.count({ where: { id: itemId, ...requestableItem } })).toBe(1);
  expect((await get(b + "/catalog?mode=active&page=1&q=" + suffix)).body.total).toBe(1);
  await db.branchItem.create({ data: { itemId, branchId: other } });
  await post(b + "/items/" + itemId + "/link", { active: false }).expect(201);
  expect(await db.branchItem.count({ where: { itemId, status: "active", branchId: other } })).toBe(1);
  await post(b + "/items/" + itemId + "/link", { active: true }).expect(201);
  await post(b + "/recipes", { ...recipe, id: randomUUID(), previous: { id, revision: 4 }, lines: [line] }).expect(
    201
  );
  const versions = (await get(b + "/work")).body.recipes;
  expect(versions.map((r: any) => r.photos)).toEqual([[], [photoId]]);
  expect(versions[0].lines[0].id).toEqual(itemId);
});
