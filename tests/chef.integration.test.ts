import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, it, expect, vi } from "vitest";
import request from "supertest";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import { createApplication } from "../apps/api/src/main";
import { StorageService } from "../apps/api/src/storage.service";
import { secureMysqlUrl } from "../apps/api/src/config";
import { requestableItem } from "../apps/api/src/branch-pos";

if (
  !process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL ||
  !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(new URL(process.env.TEST_DATABASE_URL).pathname)
)
  throw Error("Isolated test database required");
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
  const session = await app.inject({
    method: "POST", url: "/api/v1/auth/login", remoteAddress: "127.0.3." + accounts.length,
    payload: { username: user.username, password },
  });
  expect(session.statusCode).toBe(201);
  const cookies = session.headers["set-cookie"]!;
  return {
    Cookie: (Array.isArray(cookies) ? cookies[0] : cookies).split(";")[0],
    Origin: origin,
    "X-CSRF-Token": session.json().csrfToken,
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

  await db.supplier.create({
    data: { id: supplierId, supplierCode: suffix, supplierName: "مورد تجريبي " + suffix },
  });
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

  const worker = await login("warehouse_worker"),
    agent = await login("purchase_agent"),
    senior = await login("senior_management"),
    otherChef = await login("branch_manager");
  const order = (await get("meals/worker", worker).expect(200)).body.rows[0];
  const move = "meals/" + order.id + "/advance";
  const step = (actor: Auth, action: string, revision: number, fields: object = {}) =>
    post(move, { action, revision, ...fields }, actor);
  const part = { id: line.id };
  expect((await get("meals/warehouse", outsider).expect(200)).body.rows).toHaveLength(0);
  await post(path + "/taste", { revision: 1, state: "testing", tasting: "", photos: [] }).expect(409);
  await step(chef, "inspect", 1, { lines: [] }).expect(403);
  await step(worker, "inspect", 1, { lines: [] }).expect(400);
  await step(worker, "inspect", 1, { lines: [{ ...part, stock: 0, stockUnit: "جرام" }] }).expect(201);
  await step(worker, "inspect", 1, { lines: [] }).expect(409);
  const plan = {
    lines: [{ ...part, buy: 1, buyUnit: "وحدة تجربة", draw: 0, unitId, supplierId, categoryId }],
    agentId: accounts[5],
  };
  await step(outsider, "plan", 2, plan).expect(403);
  await step(warehouse, "plan", 2, plan).expect(201);
  expect((await get("meals/agent", agent).expect(200)).body.rows[0].lines[0].buy).toBe(1);
  await step(agent, "shop", 3, { lines: [{ ...part, result: "unavailable", reason: "تاخر" }] }).expect(201);
  await step(worker, "dispatch", 4).expect(409);
  await step(warehouse, "plan", 4, plan).expect(201);
  await step(agent, "shop", 5, { lines: [{ ...part, result: "bought" }] }).expect(201);
  await step(worker, "dispatch", 6).expect(201);
  await step(otherChef, "receive", 7).expect(403);
  await step(chef, "issue", 7, { lineId: line.id, reason: "ناقص" }).expect(201);
  await step(chef, "receive", 8).expect(409);
  await step(worker, "dispatch", 8).expect(201);
  await step(chef, "receive", 9).expect(201);
  await post(path + "/taste", { revision: 10, state: "approved", tasting: "ok", photos: [photoId] }).expect(
    400
  );
  await post(path + "/taste", { revision: 10, state: "review", tasting: "", photos: [] }).expect(400);
  await post(path + "/taste", { revision: 10, state: "review", tasting: "ok", photos: [photoId] }).expect(201);
  await step(chef, "approve", 11).expect(403);
  expect((await get("meals/management", senior).expect(200)).body.rows[0].recipe.tasting).toBe("ok");
  expect(await db.item.count({ where: { nameAr: fresh.name } })).toBe(0);
  const itemId = (await step(senior, "approve", 11).expect(201)).body.items[0];
  await step(senior, "approve", 11).expect(409);
  expect(
    await db.item.count({
      where: { id: itemId, ...requestableItem, defaultSupplierId: supplierId, categoryId },
    })
  ).toBe(1);
  expect((await get(b + "/catalog?mode=active&page=1&q=" + suffix)).body.total).toBe(1);
  expect(await db.branchItem.count({ where: { itemId } })).toBe(1);
  await db.branchItem.create({ data: { itemId, branchId: other } });
  await post(b + "/items/" + itemId + "/link", { active: false }).expect(201);
  expect(await db.branchItem.count({ where: { itemId, status: "active", branchId: other } })).toBe(1);
  await post(b + "/items/" + itemId + "/link", { active: true }).expect(201);
  await post(b + "/recipes", {
    ...recipe,
    id: randomUUID(),
    previous: { id, revision: 12 },
    lines: [line],
  }).expect(201);
  const versions = (await get(b + "/work")).body.recipes;
  expect(versions.map((r: any) => r.photos)).toEqual([[], [photoId]]);
  expect(versions[0].lines[0].id).toEqual(itemId);
});

it("checks all seven lines, splits supply, rejects premature approval and promotes three cards atomically", async () => {
  const worker = await login("warehouse_worker"),
    senior = await login("senior_management");
  const real: string[] = [];
  for (let i = 0; i < 4; i++) {
    const item = await db.item.create({
      data: {
        sku: randomUUID(),
        nameAr: suffix + " stock " + i,
        categoryId,
        defaultSupplierId: supplierId,
        status: "inactive",
      },
    });
    await db.itemUnit.create({
      data: { itemId: item.id, unitId, isBaseUnit: true, activeBaseItemId: item.id, conversionFactorToBase: 1 },
    });
    await db.itemSupplier.create({ data: { itemId: item.id, supplierId } });
    await db.item.update({ where: { id: item.id }, data: { status: "active" } });
    await db.branchItem.create({ data: { branchId: b, itemId: item.id } });
    real.push(item.id);
  }
  const extras = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of extras) {
    const photoId = (
      await request(app.getHttpServer())
        .post(base + b + "/photo")
        .set(chef)
        .attach("file", Buffer.from("mock"), "trial.png")
        .expect(201)
    ).body.id;
    await post(b + "/trials", { id, name: "تجريبي " + id, photoId, unitId }).expect(201);
  }
  expect((await get(b + "/work")).body.trials.filter((t: any) => !t.itemId)).toHaveLength(3);
  const lines = real.concat(extras).map(id => ({ id, qty: 2, unit: "وحدة تجربة", name: id }));
  const id = randomUUID();
  await post(b + "/recipes", { id, name: "تجربة سبعة", lines, notes: "", servings: 1 }).expect(201);
  const order = await db.chefPurchase.findUniqueOrThrow({ where: { recipeId: id } });
  const path = "meals/" + order.id + "/advance";
  const counts = lines.map((l, i) => ({ id: l.id, stock: i === 0 ? 1 : 2, stockUnit: l.unit }));
  await post(path, { action: "inspect", revision: 1, lines: counts.slice(0, 6) }, worker).expect(400);
  await post(path, { action: "inspect", revision: 1, lines: counts }, worker).expect(201);
  const plan = counts.map((l, i) => ({
    id: l.id,
    buy: 2 - l.stock,
    draw: l.stock,
    buyUnit: l.stockUnit,
    ...(i < 4 ? {} : { categoryId, supplierId, unitId }),
  }));
  const agent = await login("purchase_agent");
  await post(path, { action: "plan", revision: 2, lines: plan, agentId: accounts.at(-1) }, warehouse).expect(
    201
  );
  expect((await get("meals/agent", agent)).body.rows[0].lines.length).toBe(1);
  await post(path, { action: "shop", revision: 3, lines: [{ id: real[0], result: "bought" }] }, agent).expect(
    201
  );
  await post(path, { action: "dispatch", revision: 4 }, worker).expect(201);
  await post(path, { action: "receive", revision: 5 }).expect(201);
  const mealPhoto = (
    await request(app.getHttpServer())
      .post(base + b + "/photo")
      .set(chef)
      .attach("file", Buffer.from("mock"), "meal.png")
      .expect(201)
  ).body.id;
  await post(b + "/recipes/" + id + "/taste", {
    revision: 6,
    state: "review",
    tasting: "تمت التجربة",
    photos: [mealPhoto],
  }).expect(201);
  const cards = () => db.chefTrial.count({ where: { id: { in: extras }, itemId: { not: null } } });
  expect(await cards()).toBe(0);
  const storage = app.get(StorageService);
  vi.mocked(storage.readItemImage).mockRejectedValueOnce(new Error("Simulated image failure"));
  await post(path, { action: "approve", revision: 7 }, senior).expect(500);
  expect(await cards()).toBe(0);
  expect((await db.chefRecipe.findUniqueOrThrow({ where: { id } })).state).toBe("review");
  const saved = await post(path, { action: "approve", revision: 7 }, senior).expect(201);
  expect(saved.body.items).toHaveLength(3);
  expect(await cards()).toBe(3);
  expect(await db.branchItem.count({ where: { branchId: b, itemId: { in: saved.body.items } } })).toBe(3);
});

it("supports withdrawal only, revision and rejection without enabling experimental stock", async () => {
  const worker = await login("warehouse_worker"),
    senior = await login("senior_management");
  const freshId = randomUUID();
  const photo = async () =>
    (
      await request(app.getHttpServer())
        .post(base + b + "/photo")
        .set(chef)
        .attach("file", Buffer.from("mock"), "meal.png")
        .expect(201)
    ).body.id;
  await post(b + "/trials", { id: freshId, name: "تست " + freshId, photoId: await photo(), unitId }).expect(
    201
  );
  let previous: { id: string; revision: number } | undefined;
  for (const action of ["revise", "reject"]) {
    const id = randomUUID(),
      line = { id: freshId, name: "تجريبي", qty: 1, unit: "حبة" };
    await post(b + "/recipes", {
      id,
      name: "تجربة سحب",
      previous,
      servings: 1,
      notes: "",
      lines: [line],
    }).expect(201);
    const order = await db.chefPurchase.findUniqueOrThrow({ where: { recipeId: id } });
    const path = "meals/" + order.id + "/advance";
    await post(
      path,
      { action: "inspect", revision: 1, lines: [{ id: freshId, stock: 1, stockUnit: "حبة" }] },
      worker
    ).expect(201);
    const plan = {
      action: "plan",
      revision: 2,
      lines: [{ id: freshId, buy: 0, buyUnit: "وحدة تجربة", draw: 1, unitId, supplierId, categoryId }],
    };
    await post(path, { ...plan, lines: [{ ...plan.lines[0], draw: 2 }] }, warehouse).expect(400);
    expect((await post(path, plan, warehouse).expect(201)).body.state).toBe("transfer");
    await post(path, { action: "dispatch", revision: 3 }, worker).expect(201);
    await post(path, { action: "receive", revision: 4 }).expect(201);
    await post(b + "/recipes/" + id + "/taste", {
      revision: 5,
      state: "review",
      tasting: "تمت",
      photos: [await photo()],
    }).expect(201);
    await post(path, { action, revision: 6, reason: "تغيير الرسبي" }, senior).expect(201);
    expect((await db.chefTrial.findUniqueOrThrow({ where: { id: freshId } })).itemId).toBeNull();
    previous = { id, revision: 7 };
  }
});

it("reassigns only unavailable ingredients and requires a new transfer after a receipt discrepancy", async () => {
  const worker = await login("warehouse_worker");
  const first = await login("purchase_agent"), firstId = accounts.at(-1)!;
  const second = await login("purchase_agent"), secondId = accounts.at(-1)!;
  const otherChef = await login("branch_manager");
  const lines: { id: string; name: string; qty: number; unit: string }[] = [];
  for (const name of ["صوص تجريبي", "خبز تجريبي"]) {
    const photo = await request(app.getHttpServer())
      .post(base + b + "/photo").set(chef).attach("file", Buffer.from("mock"), "trial.png").expect(201);
    const id = randomUUID();
    await post(b + "/trials", { id, name, photoId: photo.body.id, unitId }).expect(201);
    lines.push({ id, name, qty: 1, unit: "وحدة تجربة" });
  }
  const recipeId = randomUUID();
  await post(b + "/recipes", { id: recipeId, name: "تجربة إعادة التحويل", lines, notes: "", servings: 1 }).expect(201);
  const order = await db.chefPurchase.findUniqueOrThrow({ where: { recipeId } });
  const path = "meals/" + order.id + "/advance";
  // Use a separate client address per role, as on the actual devices.
  async function act(actor: Auth, revision: number, action: string, data = {}, status = 201) {
    const ip = [worker, warehouse, first, second, otherChef, chef].indexOf(actor) + 10;
    const response = await app.inject({
      method: "POST", url: base + path, headers: actor, remoteAddress: "127.0.2." + ip,
      payload: { revision, action, ...data },
    });
    expect(response.statusCode, action + " / " + revision).toBe(status);
    return response.json();
  }
  const [a, c] = lines;
  const plan = lines.map(l => ({ id: l.id, draw: 0, buy: 1, buyUnit: l.unit, categoryId, supplierId, unitId }));
  await act(worker, 1, "inspect", { lines: lines.map(l => ({ id: l.id, stock: 0, stockUnit: l.unit })) });
  await act(warehouse, 2, "plan", { lines: plan, agentId: firstId });
  const results: { id: string; result: string; reason?: string }[] = [{ id: a.id, result: "bought" }, { id: c.id, result: "unavailable" }];
  await act(first, 3, "shop", { lines: results }, 400);
  results[1].reason = "نفدت الكمية";
  expect((await act(first, 3, "shop", { lines: results })).state).toBe("planning");
  await act(worker, 4, "dispatch", {}, 409);
  await act(warehouse, 4, "plan", { lines: plan, agentId: secondId });
  const work = (await get("meals/agent", second)).body.rows.find((row: { id: string }) => row.id === order.id);
  expect(work.lines.map((line: { id: string }) => line.id)).toEqual([c.id]);
  const last = { lines: [{ id: c.id, result: "bought" }] };
  await act(first, 5, "shop", last, 403);
  await act(second, 5, "shop", last);
  await act(worker, 6, "dispatch");
  await act(otherChef, 7, "receive", {}, 403);
  await act(chef, 7, "issue", { lineId: c.id, reason: "نقص في التحويل" });
  await act(chef, 8, "receive", {}, 409);
  await act(worker, 8, "dispatch");
  await act(chef, 9, "receive");
  await act(chef, 9, "receive", {}, 409);
  const saved = await db.chefPurchase.findUniqueOrThrow({ where: { recipeId } });
  expect(saved).toMatchObject({
    state: "testing",
    workflow: { sequence: 2, transfer: { number: "TR-" + order.number + "-2", to: order.chefId } },
    lines: [{ buyerId: firstId, result: "bought" }, { buyerId: secondId, result: "bought" }],
  });
  expect(await db.chefTrial.count({ where: { id: { in: [a.id, c.id] }, itemId: { not: null } } })).toBe(0);
});

it("creates a dedicated senior-management account through the admin API and requires branch scope", async () => {
  const admin = await login("system_admin");
  const seniorRole = await db.role.findUniqueOrThrow({ where: { code: "senior_management" } });
  const chefRole = await db.role.findUniqueOrThrow({ where: { code: "branch_manager" } });
  const username = "review" + suffix;
  const password = randomUUID();
  const create = (roleIds: string[], branchIds: string[]) =>
    request(app.getHttpServer()).post("/api/v1/admin/users").set(admin).send({ username, password, roleIds, branchIds });
  await create([seniorRole.id], []).expect(400);
  await create([seniorRole.id, chefRole.id], [b]).expect(400);
  await create([seniorRole.id], [b]).expect(201);
  const user = await db.user.findUniqueOrThrow({ where: { username } });
  accounts.push(user.id);
  const session = await request(app.getHttpServer())
    .post("/api/v1/auth/login")
    .send({ username, password })
    .expect(201);
  // Simulate the review workstation separately from the kitchen and warehouse clients.
  const headers = {cookie: session.headers["set-cookie"][0].split(";")[0]};
  const review = (path: string) => app.inject({method:"GET", url:base+path, headers, remoteAddress:"127.0.1.32"});
  expect((await review("meals/management")).statusCode).toBe(200);
  await get("meals/management", admin).expect(200);
  expect((await review("meals/worker")).statusCode).toBe(403);
  expect((await review(b+"/work")).statusCode).toBe(403);
});
