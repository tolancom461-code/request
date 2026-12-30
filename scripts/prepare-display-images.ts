import { recordCatalog } from "../apps/api/src/catalog-changes.js";
// Backfill the display fields read by ROM. No object writes, invoice analysis or financial changes.
// TSX_TSCONFIG_PATH=apps/api/tsconfig.json node --env-file=.env --import tsx scripts/prepare-display-images.ts
import { PrismaService } from "../apps/api/src/prisma.service.js";
import { StorageService } from "../apps/api/src/storage.service.js";
import { InvoiceSource } from "../apps/api/src/invoice-source.js";
import { imageHash, invoiceWebp, logoWebp } from "../apps/api/src/image-archive.js";
import { inspectUpload } from "../apps/api/src/item-images.js";
import { validateLogo } from "../apps/api/src/branch-pos.js";

const db = new PrismaService();
const invoices = new InvoiceSource(new StorageService(),db);
const apply = process.argv.includes("--apply");
const limit = Number(process.argv.find(a=>a.startsWith("--limit="))?.slice(8) ?? Number.MAX_SAFE_INTEGER);
const prefix = "data:image/webp;base64,";
const decode = (url:string) => Buffer.from(url.split(",")[1]!, "base64");
const select = {branchId:true,revision:true,logoDataUrl:true,logoOriginal:true};

async function run() {
  if (!Number.isSafeInteger(limit) || limit<1) throw Error("Invalid limit");
  const rows=await db.branchPosSettings.findMany({where:{logoDataUrl:{not:null}},select,orderBy:{branchId:"asc"}});
  const files=await db.invoiceFile.findMany({where:{objectKey:null,mime:{in:["image/jpeg","image/png"]}},orderBy:{id:"asc"}});
  const stats={logos:rows.length,logosUpdated:0,logosVerified:0,files:files.length,added:0,filesVerified:0};
  console.log({apply,logos:rows.length,files:files.length});
  for (const row of rows.slice(0,limit)) {
    const url=row.logoDataUrl!;
    validateLogo(url);
    const current=decode(url);
    const original=Buffer.from(row.logoOriginal ?? current);
    await inspectUpload(original,"logo");
    const display=url.startsWith(prefix) ? url : prefix+(await logoWebp(current)).toString("base64");
    validateLogo(display);
    if ((await inspectUpload(decode(display),"logo")).mime!=="image/webp") throw Error("Invalid logo");
    if (display!==url) {
      if (!apply) continue;
      await db.$transaction(async tx => {
        const result=await tx.branchPosSettings.updateMany({
          where:{branchId:row.branchId,revision:row.revision,logoDataUrl:url,...(!row.logoOriginal?{logoOriginal:null}:{})},
          data:{logoDataUrl:display,...(!row.logoOriginal?{logoOriginal:Uint8Array.from(original)}:{})}
        });
        if (result.count!==1) throw Error("Concurrent logo update");
        await recordCatalog(tx, [], row.branchId);
      });
      stats.logosUpdated++;
    }
    const after=await db.branchPosSettings.findUniqueOrThrow({where:{branchId:row.branchId},select});
    if (after.logoDataUrl!==display || !original.equals(after.logoOriginal ?? decode(after.logoDataUrl)))
      throw Error("Logo verification failed");
    stats.logosVerified++;
  }
  const prepare = async (file:typeof files[number])=>{
    const original=await invoices.read(file);
    let preview=await invoices.preview(file);
    if (!preview) {
      const data=await invoiceWebp(original);
      if ((await inspectUpload(data,"invoice")).mime!=="image/webp") throw Error("Invalid preview");
      if (!apply) return;
      // Do not overwrite a concurrent worker's result or an existing damaged preview.
      await db.invoicePreview.create({data:{fileId:file.id,bytes:Uint8Array.from(data),digest:imageHash(data)}});
      stats.added++;
      preview=await invoices.preview(file);
      if (!preview?.equals(data)) throw Error("Preview mismatch");
    }
    if ((await inspectUpload(preview,"invoice")).mime!=="image/webp") throw Error("Invalid stored preview");
    const after=await db.invoiceFile.findUniqueOrThrow({where:{id:file.id}});
    if (after.digest!==file.digest || after.objectKey || !original.equals(await invoices.read(after)))
      throw Error("Original mismatch");
    stats.filesVerified++;
  };
  for(let i=0;i<Math.min(files.length,limit);i+=3) {
    const result=await Promise.allSettled(files.slice(i,Math.min(i+3,limit)).map(prepare));
    for(const res of result) if(res.status==="rejected") throw res.reason;
  }
  console.log(stats);
}
run().catch(e=>{console.error(e.name,e.code ?? "", e.constructor===Error ? e.message : "");process.exitCode=1})
  .finally(()=>db.$disconnect());
