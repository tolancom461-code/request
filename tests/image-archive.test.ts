import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { archiveInvoice, archiveLogo, copyVerified, imageHash, openInvoiceCopy } from "../apps/api/src/image-archive";
import { ImageWorker } from "../apps/api/src/image-worker";
import { InvoiceService } from "../apps/api/src/invoice.service";

const sharp = createRequire(new URL("../apps/api/package.json",import.meta.url))("sharp");
const image = () => sharp({create:{width:50,height:30,channels:4,background:"#4567"}}).png().toBuffer() as Promise<Buffer>;
const failure = (name:string) => Object.assign(new Error(name),{name});
const metadata = (bytes:Buffer,mime="image/png") => ({id:"file-1",size:bytes.length,mime,digest:imageHash(bytes)});
function store(access="private") {
  const files = new Map<string,{bytes:Buffer,type:string}>();
  const send = vi.fn(async (cmd:any) => {
    const {Bucket,Key,Body,ContentType,IfNoneMatch}=cmd.input;
    if (cmd.constructor.name==="GetBucketAclCommand") return {
      Owner:{ID:"owner"}, Grants:[{Grantee:access==="public"?{Type:"Group",URI:"AllUsers"}:{Type:"CanonicalUser",ID:"owner"},Permission:"FULL_CONTROL"}]
    };
    if (cmd.constructor.name==="GetBucketPolicyCommand") {
      if (access==="policy") return {Policy:"{}"};
      throw failure(access==="denied"?"AccessDenied":"NoSuchBucketPolicy");
    }
    const path=Bucket+"/"+Key;
    const row=files.get(path);
    if (Body) {
      expect(IfNoneMatch).toBe("*");
      if (row) throw failure("PreconditionFailed");
      files.set(path,{bytes:Buffer.from(Body),type:ContentType});
      return {};
    }
    if (!row) throw failure("NoSuchKey");
    return {ContentType:row.type,ContentLength:row.bytes.length,Body:{transformToByteArray:async()=>row.bytes}};
  });
  return {client:{send} as never,files,send};
}
beforeEach(()=>{
  vi.stubEnv("S3_BUCKET","catalog");
  vi.stubEnv("ROM_INVOICE_BUCKET","");
  vi.stubEnv("ROM_INVOICE_ARCHIVE_KEY",Buffer.alloc(32,2).toString("base64"));
});
afterEach(()=>vi.unstubAllEnvs());

it("retains a legacy inline PNG, deduplicates on retry and backs up a full replacement", async()=>{
  const {client,files}=store();
  const png=await image();
  const row={branchId:"br-1",logoDataUrl:"data:image/png;base64,"+png.toString("base64"),logoOriginal:null};
  expect(await archiveLogo(client,"catalog",row)).toEqual({original:"copied",preview:"copied"});
  expect(await archiveLogo(client,"catalog",row)).toEqual({original:"existing",preview:"existing"});
  const jpg=await sharp(png).jpeg().toBuffer();
  await archiveLogo(client,"catalog",{...row,logoOriginal:Uint8Array.from(jpg)});
  expect(files.size).toBe(4);
  expect(files.get("catalog/logos/br-1/"+imageHash(jpg)+"/original.jpeg")?.bytes).toEqual(jpg);
  expect((await sharp([...files.values()][1]!.bytes).metadata()).format).toBe("webp");
});
it("independently verifies originals and WebP copies, including reruns",async()=>{
  const {client,files}=store();
  const bytes=await image();
  const file=metadata(bytes);
  expect(await archiveInvoice(client,file,bytes)).toEqual({original:"copied",preview:"copied"});
  const [[key,original],[path,preview]]=[...files.entries()];
  const sourcePath = key.slice("catalog/".length);
  expect(original.bytes.equals(bytes)).toBe(false);
  expect(openInvoiceCopy(sourcePath,original.bytes)).toEqual(bytes);
  expect(()=>openInvoiceCopy(sourcePath+"x",original.bytes)).toThrow();
  const webp=openInvoiceCopy(path.slice("catalog/".length),preview.bytes);
  expect((await sharp(webp).metadata()).format).toBe("webp");
  expect(await archiveInvoice(client,file,bytes,webp)).toEqual({original:"existing",preview:"existing"});
  expect([...files.keys()].every(k=>k.startsWith("catalog/invoices/v1/file-1/") && k.endsWith(".enc"))).toBe(true);
  expect(files.size).toBe(2);
  original.bytes[28]^=1;
  await expect(archiveInvoice(client,file,bytes)).rejects.toThrow();
});
it.each(["public","policy","denied","invalid","unset"])("fails closed before an invoice PUT with %s storage",async access=>{
  if (access==="invalid" || access==="unset") vi.stubEnv("ROM_INVOICE_ARCHIVE_KEY",access==="invalid"?"invalid":"");
  const {client,files}=store(access);
  const bytes=await image();
  await expect(archiveInvoice(client,metadata(bytes),bytes)).rejects.toThrow();
  expect(files.size).toBe(0);
});
it("does not overwrite a damaged archive or copy a changed original",async()=>{
  const {client,files}=store();
  files.set("catalog/key",{bytes:Buffer.from("bad"),type:"image/png"});
  await expect(copyVerified(client,"catalog","key",Buffer.from("new"),"image/png")).rejects.toThrow("mismatch");
  expect(files.get("catalog/key")?.bytes.toString()).toBe("bad");
  await expect(archiveInvoice(client,metadata(Buffer.from("one")),Buffer.from("two"))).rejects.toThrow();
});
it("queues copies of uploaded images and PDF files in the invoice transaction",async()=>{
  const createMany=vi.fn();
  const tx={invoice:{create:async()=>({id:"test"})},imageJob:{createMany}};
  const service=new InvoiceService({invoice:{findUnique:async()=>null}} as never,
    {next:async()=>"number",transaction:(run:any)=>run(tx)} as never,{store:async()=>({})} as never,null as never);
  const files=["image/png","image/webp","application/pdf"].map((mime,i)=>({mime,id:String(i),digest:String(i)}));
  await service.create(files as never,"tester");
  expect(createMany.mock.calls[0]![0].data.map((job:any)=>job.kind)).toEqual(["invoice","invoice_archive","invoice_archive","invoice_archive"]);
});
it.each(["image/webp","application/pdf"])("keeps a single encrypted original for %s",async mime=>{
  const {client,files}=store();
  const bytes=mime==="image/webp"?await sharp(await image()).webp().toBuffer():Buffer.from("%PDF-1.7\n");
  const file=metadata(bytes,mime);
  expect(await archiveInvoice(client,file,bytes)).toEqual({original:"copied"});
  expect(files.size).toBe(1);
  vi.stubEnv("ROM_INVOICE_ARCHIVE_KEY",Buffer.alloc(32,3).toString("base64"));
  await expect(archiveInvoice(client,file,bytes)).rejects.toThrow();
  expect(files.size).toBe(1);
});
it("skips a superseded logo and a removed invoice before any storage call",async()=>{
  const jobs=["logo_archive","invoice_archive"].map(kind=>({id:kind,kind,source:"stale",ownerId:"1",attempts:0}));
  const deleteMany=vi.fn(async()=>({count:1}));
  const db={imageJob:{findMany:async()=>jobs,updateMany:async()=>({count:1}),deleteMany},
    invoiceFile:{findUnique:async()=>null},branchPosSettings:{findUnique:async()=>({logoDataUrl:"new",logoOriginal:await image()})},
    $transaction:(run:any)=>run(db)};
  const client=vi.fn();
  await new ImageWorker(db as never,{client} as never,null as never).tick();
  expect(client).not.toHaveBeenCalled();
  expect(deleteMany).toHaveBeenCalledTimes(2);
});
it("retries an unavailable archive without removing the original",async()=>{
  const file=metadata(await image());
  const job={id:"j",kind:"invoice_archive",ownerId:file.id,source:file.digest,attempts:0};
  const updateMany=vi.fn(async()=>({count:1})),deleteMany=vi.fn(async()=>({count:1}));
  const db={imageJob:{findMany:async()=>[job],updateMany,deleteMany},invoiceFile:{findUnique:async()=>file},
    $transaction:(run:any)=>run(db)};
  const archive=vi.fn().mockRejectedValueOnce(failure("Unavailable")).mockResolvedValueOnce({});
  const worker=new ImageWorker(db as never,null as never,{archive} as never);
  await worker.tick();
  expect(updateMany).toHaveBeenCalledTimes(2);
  expect(deleteMany).not.toHaveBeenCalled();
  job.attempts++;
  await worker.tick();
  expect(deleteMany).toHaveBeenCalledOnce();
});
