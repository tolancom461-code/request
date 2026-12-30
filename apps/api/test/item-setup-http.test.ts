import "reflect-metadata";
import { Module, UnauthorizedException } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import { itemUploadLimits } from "../src/item-images.js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ItemsController } from "../src/items.controller.js";
import { ItemPhotosController } from "../src/item-photos.controller.js";
import { StorageService } from "../src/storage.service.js";
import { ItemsService } from "../src/items.service.js";
import { ItemSetupController } from "../src/item-setup.controller.js";
import { ItemSetupService } from "../src/item-setup.service.js";
import { PrismaService } from "../src/prisma.service.js";
import { SessionService } from "../src/session.service.js";
import { AccessGuard, AccessService } from "../src/security.js";

const itemId = "10000000-0000-4000-8000-000000000001";
const unitId = "10000000-0000-4000-8000-000000000002";
const categoryId = "10000000-0000-4000-8000-000000000003";
const branchId = "10000000-0000-4000-8000-000000000004";
const supplierId = "10000000-0000-4000-8000-000000000005";
const alternateSupplierId = "10000000-0000-4000-8000-000000000006";
const service = {
  options: vi.fn(),
  items: vi.fn(),
  saveItem: vi.fn(),
  setSupplier: vi.fn(),
  setSuppliers: vi.fn(),
  assignRestaurantItems: vi.fn(),
};
const audit = vi.fn();
const photoStorage = { putItemImage:vi.fn(async () => "items/shot.webp") };
const photoTx = {
    catalogRevision: { update: async () => ({revision:1n}) },
    catalogChange: { create: async () => ({}) },item:{updateMany:vi.fn(async ()=>({count:1}))}, auditLog:{create:audit}};
const prisma = {
  branch:{findMany:vi.fn(async ()=>[{id:branchId}]),findFirst:vi.fn(async ()=>({id:branchId}))},
  branchPosSettings:{findUnique:async ()=>null},
  category:{findMany:async ()=>[]},
  item:{
    findMany:vi.fn(async ()=>[{id:itemId,sku:"ABC",imageObjectKey:null}]),
    findUnique:vi.fn(async ({where}:{where:{id:string}})=>where.id===itemId ? {imageObjectKey:null}:null),
  },
  $transaction:async (fn:(tx:typeof photoTx)=>Promise<void>)=>fn(photoTx),
  $queryRaw: async (_query: TemplateStringsArray, userId: string) => userId === "assistant" ? [
    {id:userId, username:userId,roleCode:"restaurant_assistant",permissionCode:"item.photos.manage",branchId},
    {id:userId, username:userId,roleCode:"restaurant_assistant",permissionCode:"admin.manage",branchId},
  ] : [{
    id: userId, username: userId, email: null, roleCode: userId,
    permissionCode: userId === "admin" ? "admin.manage" : null, branchId: null,
  }],
};
const sessions = {
  requestSessionId: (request: { cookies: Record<string, string> }) =>
    request.cookies.session,
  get: async (id?: string) => (id ? { userId: id, csrfToken: "csrf" } : null),
  setCookie: vi.fn(),
  assertCsrf: (_session: unknown, token?: string, origin?: string) => {
    if (token !== "csrf" || origin !== "http://localhost:3000")
      throw new UnauthorizedException();
  },
};
@Module({
  controllers: [ItemSetupController, ItemPhotosController, ItemsController],
  providers: [
    ItemsService, {provide:StorageService,useValue:photoStorage},
    { provide: ItemSetupService, useValue: service },
    { provide: PrismaService, useValue: prisma },
    { provide: SessionService, useValue: sessions },
    AccessService,
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
class SetupTestModule {}

let app: NestFastifyApplication;
beforeAll(async () => {
  app = await NestFactory.create<NestFastifyApplication>(
    SetupTestModule,
    new FastifyAdapter(),
    { logger: false }
  );
  await app.register(cookie as never);
  await app.register(multipart as never, {
    limits: itemUploadLimits,
  });

  app.setGlobalPrefix("api/v1");
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(() => {
  vi.clearAllMocks();
  service.items.mockResolvedValue([]);
  service.saveItem.mockResolvedValue({ id: itemId });
});
const headers = {
  cookie: "session=admin",
  origin: "http://localhost:3000",
  "x-csrf-token": "csrf",
};

describe("Photo assistant routes", () => {
  const assistant = {...headers,cookie:"session=assistant"};
  const base = "/api/v1/item-photos/branches";
  const target = base+"/"+branchId;
  const upload = (item:string) => app.inject({
    method:"POST",url:target+"/items/"+item+"/image",
    headers:{...assistant,"content-type":"multipart/form-data; boundary=pic","x-rom-image-base":"-","x-rom-image-operation":itemId},
    payload:Buffer.from('--pic\r\nContent-Disposition: form-data; name="image"; filename="shot.jpg"\r\nContent-Type: image/jpeg\r\n\r\nphoto\r\n--pic--\r\n'),
  });
  it("restricts the catalog to assigned branches and projects only display fields",async ()=>{
    expect((await app.inject({method:"GET",url:base,headers})).statusCode).toBe(403);
    expect((await app.inject({method:"GET",url:base,headers:assistant})).statusCode).toBe(200);
    expect(prisma.branch.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:{in:[branchId]},status:"active"}}));
    expect((await app.inject({method:"GET",url:base+"/"+unitId,headers:assistant})).statusCode).toBe(403);
    expect(prisma.item.findMany).not.toHaveBeenCalled();
    expect((await app.inject({method:"GET",url:target,headers:assistant})).statusCode).toBe(200);
    expect(prisma.item.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select:{id:true,sku:true,barcode:true,nameAr:true,nameEn:true,nameUr:true,categoryId:true,imageObjectKey:true},
    }));
  });
  it("denies admin endpoints and image removal even with a stray admin grant",async ()=>{
    for (const url of ["/api/v1/admin/item-setup/items","/api/v1/admin/items"]) {
      expect((await app.inject({method:"GET",url,headers:assistant})).statusCode).toBe(403);
    }
    expect((await app.inject({method:"DELETE",url:"/api/v1/admin/items/"+itemId+"/image",headers:assistant})).statusCode).toBe(403);
    expect((await app.inject({method:"POST",url:target+"/items/"+itemId+"/image",headers:{cookie:assistant.cookie}})).statusCode).toBe(401);
  });
  it("checks the branch link on read and commit and records the actor in the audit trail",async ()=>{
    expect((await upload(unitId)).statusCode).toBe(404);
    expect(photoStorage.putItemImage).not.toHaveBeenCalled();
    expect((await upload(itemId)).statusCode).toBe(201);
    const filter = expect.objectContaining({id:itemId,branchItems:{some:{branchId,status:"active",deletedAt:null,
      branch:{status:"active",scopes:{some:{userId:"assistant"}}}}}});
    expect(prisma.item.findUnique).toHaveBeenCalledWith(expect.objectContaining({where:filter}));
    expect(photoTx.item.updateMany).toHaveBeenCalledWith({where:filter,data:{imageObjectKey:"items/shot.webp"}});
    expect(audit).toHaveBeenCalledWith({data:expect.objectContaining({actorUserId:"assistant",entityId:itemId,action:"image_replaced"})});
  });
});

describe("Protected item setup HTTP routes", () => {
  it.each([0, 1])("checks the inclusive 10 MiB multipart limit with %i extra byte", async extra => {
    const data = {sku:"TEST", nameAr:"صنف", nameEn:"Test", nameUr:"ٹیسٹ", categoryId, baseUnitId:unitId};
    const payload = Buffer.concat([
      Buffer.from(`--test\r\nContent-Disposition: form-data; name="data"\r\n\r\n${JSON.stringify(data)}\r\n` +
        '--test\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),
      Buffer.alloc(10 * 1024 * 1024 + extra),
      Buffer.from("\r\n--test--\r\n"),
    ]);
    const response = await app.inject({
      method: "POST", url: "/api/v1/admin/item-setup/items",
      headers: {...headers, "content-type": "multipart/form-data; boundary=test"}, payload,
    });
    expect(response.statusCode).toBe(extra ? 400 : 201);
    expect(service.saveItem).toHaveBeenCalledTimes(extra ? 0 : 1);
    if (!extra) expect(service.saveItem.mock.calls[0]![2].bytes.length).toBe(10 * 1024 * 1024);
  });

  it("requires authentication, admin permission and CSRF for the new routes", async () => {
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/v1/admin/item-setup/items",
        })
      ).statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/v1/admin/item-setup/items",
          headers: { cookie: "session=employee" },
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/v1/admin/item-setup/restaurants/${branchId}/items`,
          headers: { cookie: "session=admin" },
          payload: { itemIds: [], expectedItemIds: [] },
        })
      ).statusCode
    ).toBe(401);
    expect(service.assignRestaurantItems).not.toHaveBeenCalled();
  });

  it("accepts multilingual details and an image in a single multipart save", async () => {
    const data = {
      sku: "RICE",
      nameAr: "أرز",
      nameEn: "Rice",
      nameUr: "چاول",
      categoryId,
      baseUnitId: unitId,
    };
    const boundary = "setup-boundary";
    const payload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="data"\r\n\r\n${JSON.stringify(data)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="rice.png"\r\nContent-Type: image/png\r\n\r\npng-image\r\n--${boundary}--\r\n`
    );
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/admin/item-setup/items",
      headers: {
        ...headers,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload,
    });
    expect(response.statusCode).toBe(201);
    expect(service.saveItem).toHaveBeenCalledWith(
      "admin",
      { ...data, status: "active" },
      { bytes: Buffer.from("png-image"), contentType: "image/png" },
      undefined
    );
  });

  it("submits an entire restaurant selection and its previous state together", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/admin/item-setup/restaurants/${branchId}/items`,
      headers,
      payload: { itemIds: [itemId], expectedItemIds: [] },
    });
    expect(response.statusCode).toBe(201);
    expect(service.assignRestaurantItems).toHaveBeenCalledWith(
      "admin",
      branchId,
      [itemId],
      []
    );
  });

  it("passes the default, alternate links, and prior state through a protected save", async () => {
    const url = `/api/v1/admin/item-setup/items/${itemId}/suppliers`;
    const payload = {
      supplierIds: [supplierId, alternateSupplierId],
      defaultSupplierId: alternateSupplierId,
      expectedSupplierIds: [supplierId],
      expectedDefaultSupplierId: supplierId,
    };
    const denied = await app.inject({
      method: "POST",
      url,
      headers: { ...headers, cookie: "session=employee" },
      payload,
    });
    expect(denied.statusCode).toBe(403);
    expect(service.setSuppliers).not.toHaveBeenCalled();
    const response = await app.inject({ method: "POST", url, headers, payload });
    expect(response.statusCode).toBe(201);
    expect(service.setSuppliers).toHaveBeenCalledWith("admin", itemId, payload);
  });
});
