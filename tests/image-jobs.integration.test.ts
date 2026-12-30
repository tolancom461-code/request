import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { secureMysqlUrl } from "../apps/api/src/config";
import { ImageWorker } from "../apps/api/src/image-worker";
import { ItemsService } from "../apps/api/src/items.service";
import { AdminService } from "../apps/api/src/admin.service";
import { InvoiceSource } from "../apps/api/src/invoice-source";
import { InvoiceService } from "../apps/api/src/invoice.service";
import { digest } from "../apps/api/src/invoice-engine";
import { StorageService } from "../apps/api/src/storage.service";
import { posKey, readyKey, sourceKey } from "../apps/api/src/item-images";
import { queuePhoto } from "../apps/api/src/image-queue";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(new URL(url).pathname) || url !== process.env.DATABASE_URL)
  throw Error("Isolated test database only");
const db = new PrismaClient({datasources:{db:{url:secureMysqlUrl(url)}}});
const sharp = createRequire(new URL("../apps/api/package.json", import.meta.url))("sharp");
const storage = new StorageService();
const invoices = new InvoiceSource(storage,db as never);
const makeWorker = () => new ImageWorker(db as never,storage,invoices);
const items = new ItemsService(db as never, storage);
const actor = randomUUID(), branchId = randomUUID(), categoryId = randomUUID(), itemId = randomUUID();
const photo = randomUUID(), fileId = randomUUID();
const keys = new Map<string,Buffer>();
let failSmall = false, jpg: Buffer;
const current = async () => (await db.item.findUniqueOrThrow({where:{id:itemId}})).imageObjectKey!;
const getJob = (ownerId: string) => db.imageJob.findFirst({where:{ownerId}});
beforeAll(async()=>{
  vi.stubEnv("ROM_INVOICE_BUCKET","");
  vi.stubEnv("ROM_INVOICE_ARCHIVE_KEY",Buffer.alloc(32,1).toString("base64"));
  vi.stubEnv("S3_BUCKET","isolated-catalog");
  vi.spyOn(storage,"client").mockReturnValue({send: async (cmd:any)=>{
    const {Key,Body,Bucket} = cmd.input;
    if (cmd.constructor.name==="GetBucketAclCommand")
      return {Owner:{ID:"test"},Grants:[{Grantee:{Type:"CanonicalUser",ID:"test"},Permission:"FULL_CONTROL"}]};
    if (cmd.constructor.name==="GetBucketPolicyCommand")
      throw Object.assign(Error(),{name:"NoSuchBucketPolicy"});
    if (Key.startsWith("invoices/")) expect(Bucket).toBe(process.env.ROM_INVOICE_BUCKET || "isolated-catalog");
    if (Body) {
      if (failSmall && Key.endsWith("-pos.webp")) throw Error("simulated partial write");
      keys.set(Key,Buffer.from(Body));
      return {};
    }
    if(cmd.constructor.name==="DeleteObjectCommand"){keys.delete(Key);return {}}
    const data=keys.get(Key);
    if(!data) throw Object.assign(Error("missing object"),{name:"NoSuchKey"});
    return {ContentLength:data.length,ContentType:Key.endsWith(".enc")?"application/octet-stream":Key.endsWith(".png")?"image/png":Key.endsWith(".jpeg")?"image/jpeg":"image/webp",
      Body:{transformToByteArray: async()=>data}};
  }} as never);
  jpg = await sharp({create:{width:780,height:640,channels:3,background:"#357"}}).jpeg().toBuffer();
  await db.user.create({data:{id:actor,username:actor,passwordHash:randomUUID()}});
  await db.branch.create({data:{id:branchId,code:branchId,nameAr:"اختبار",nameEn:"Test"}});
  await db.category.create({data:{id:categoryId,code:categoryId,nameAr:"اختبار"}});
  await db.item.create({data:{id:itemId,sku:itemId,nameAr:"اختبار",categoryId}});
});
afterAll(async()=>{
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await db.imageJob.deleteMany({where:{ownerId:{in:[photo,itemId,fileId,branchId]}}});
  await db.chefPhoto.deleteMany({where:{id:photo}});
  await db.branchPosSettings.deleteMany({where:{branchId}});
  await db.branch.deleteMany({where:{id:branchId}});
  await db.item.deleteMany({where:{id:itemId}});
  await db.category.deleteMany({where:{id:categoryId}});
  await db.invoicePart.deleteMany({where:{fileId}});
  await db.invoiceFile.deleteMany({where:{id:fileId}});
  await db.invoiceRevision.deleteMany({where:{actorId:actor}});
  await db.invoice.deleteMany({where:{creatorId:actor}});
  await db.auditLog.deleteMany({where:{actorUserId:actor}});
  await db.user.deleteMany({where:{id:actor}});
  await db.$disconnect();
});

it("publishes the JPEG first, survives a partial WebP write and resumes once after restart",async()=>{
  const revision = (await db.catalogRevision.findUniqueOrThrow({where:{id:1}})).revision;
  const changes = () => db.catalogChange.findMany({where:{revision:{gt:revision}},select:{itemIds:true,branchId:true}});
  const op={id:randomUUID(),previous:null};
  const save = () => items.replaceImage(itemId,jpg,"image/jpeg",jpg.length,actor,op);
  await save();
  const original = await current();
  expect(original.endsWith(".jpeg")).toBe(true);
  expect(keys.size).toBe(1);
  expect(keys.get(original)?.equals(jpg)).toBe(true);
  expect(posKey(original)).toBe(original);
  failSmall=true;
  await makeWorker().tick();
  expect(await current()).toBe(original);
  expect(keys.get(original)?.equals(jpg)).toBe(true);
  const job = (await getJob(itemId))!;
  expect(job.attempts).toBe(1);
  expect(await changes()).toEqual([{itemIds:[itemId],branchId:null}]);
  expect(job.runAt.getTime()).toBeGreaterThan(Date.now());
  failSmall=false;
  await db.imageJob.update({where:{id:job.id},data:{runAt:new Date(0)}});
  const convert=vi.spyOn(storage,"convertUpload");
  await Promise.all([makeWorker().tick(), makeWorker().tick()]);
  expect(convert).toHaveBeenCalledTimes(1);
  const ready=await current();
  expect(ready).toBe(readyKey(original));
  expect(await changes()).toEqual(Array(2).fill({itemIds:[itemId],branchId:null}));
  expect(sourceKey(ready)).toBe(original);
  expect(await getJob(itemId)).toBeNull();
  expect((await sharp(keys.get(ready)).metadata()).format).toBe("webp");
  expect((await sharp(keys.get(posKey(ready))).metadata()).width).toBe(400);
  expect((await save()).imageObjectKey).toBe(ready);
  expect(await getJob(itemId)).toBeNull();
  await items.replaceImage(itemId,jpg,"image/jpeg",jpg.length,actor,{id:randomUUID(),previous:original});
  expect(await current()).not.toBe(original);
  await makeWorker().tick();
});

it("never overwrites a newer photo during conversion", async()=>{
  await items.replaceImage(itemId,jpg,"image/jpeg",jpg.length,actor);
  const original=await current();
  const replacement="items/"+itemId+"/new.png";
  vi.spyOn(storage,"convertUpload").mockImplementationOnce(async key=>{
    await db.item.update({where:{id:itemId},data:{imageObjectKey:replacement}});
    return readyKey(key);
  });
  await makeWorker().tick();
  expect(await current()).toBe(replacement);
  expect(await getJob(itemId)).toBeNull();
  expect(original).not.toEqual(replacement);
});

it("converts chef photos after lease expiry and preserves transparent restaurant logos",async()=>{
  const key=await storage.putItemImage(photo,jpg,"image/jpeg",jpg.length);
  await db.$transaction(async tx=>{
    await tx.chefPhoto.create({data:{id:photo,branchId,objectKey:key}});
    await queuePhoto(tx,"chef",photo,key);
  });
  await db.imageJob.updateMany({where:{ownerId:photo},data:{attempts:1,runAt:new Date(0)}});
  const png=await sharp({create:{width:48,height:24,channels:4,background:"#44556680"}}).png().toBuffer();
  const admin=new AdminService(db as never,null as never,null as never);
  await admin.saveBranchPos(branchId,{revision:0,categoryOrder:[],logoDataUrl:"data:image/png;base64,"+png.toString("base64")},actor);
  await makeWorker().tick();
  expect((await db.chefPhoto.findUniqueOrThrow({where:{id:photo}})).objectKey).toEqual(readyKey(key));
  const logo=(await db.branchPosSettings.findUniqueOrThrow({where:{branchId}})).logoDataUrl!;
  const stored=(await db.branchPosSettings.findUniqueOrThrow({where:{branchId}})).logoOriginal!;
  expect(Buffer.from(stored).equals(png)).toBe(true);
  expect(keys.get("logos/"+branchId+"/"+digest(png)+"/original.png")?.equals(png)).toBe(true);
  expect(await getJob(branchId)).toBeNull();
  expect(logo.startsWith("data:image/webp;")).toBe(true);
  expect((await sharp(Buffer.from(logo.split(",")[1]!,"base64")).metadata()).hasAlpha).toBe(true);
});

it("keeps invoice source, fingerprint and duplicate detection intact when generating a preview",async()=>{
  const numbers={transaction:(run:any)=>db.$transaction(run),next:async()=>randomUUID()};
  const service = new InvoiceService(db as never,numbers as never,invoices,null as never);
  const file={id:fileId,position:1,name:"test.jpg",mime:"image/jpeg",pages:1,size:jpg.length,digest:digest(jpg),bytes:jpg};
  const created=await service.create([file],actor);
  const row=await db.invoiceFile.findUniqueOrThrow({where:{id:fileId}});
  expect(await invoices.preview(row)).toBeNull();
  await makeWorker().tick();
  expect((await sharp(await invoices.preview(row)).metadata()).format).toBe("webp");
  expect((await invoices.read(row)).equals(jpg)).toBe(true);
  expect(keys.get("invoices/v1/"+fileId+"/"+digest(jpg)+"/original.jpeg.enc")?.equals(jpg)).toBe(false);
  expect(await getJob(fileId)).toBeNull();
  expect(await service.create([file],actor)).toMatchObject({id:created.id,duplicate:true});
  await db.invoicePreview.update({where:{fileId},data:{bytes:Uint8Array.from([1,2])}});
  expect(await invoices.preview(row)).toBeNull();
  expect((await invoices.read(row)).equals(jpg)).toBe(true);
});

it("keeps private invoice previews in the invoice bucket and verifies their contents",async()=>{
  vi.stubEnv("ROM_INVOICE_BUCKET","isolated-invoice-images");
  try {
    const id=randomUUID();
    const record={id,position:1,name:"scan.jpg",mime:"image/jpeg",pages:1,size:jpg.length,digest:digest(jpg),bytes:jpg};
    const stored=await invoices.store(record);
    if(!("objectKey" in stored)) throw Error("Expected private storage");
    const variant=await invoices.makePreview({...stored,invoiceId:randomUUID()});
    expect(variant.objectKey).toEqual(stored.objectKey+"/preview.webp");
    expect(variant.bytes).toBeNull();
    expect(keys.get(stored.objectKey)?.equals(jpg)).toBe(true);
    expect((await sharp(keys.get(variant.objectKey!)).metadata()).format).toEqual("webp");
    expect(variant.digest).toBe(digest(keys.get(variant.objectKey!)!));
  } finally {vi.stubEnv("ROM_INVOICE_BUCKET","")}
});
