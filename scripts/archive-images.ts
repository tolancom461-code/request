// Read-only inventory unless --apply is supplied. Never modifies the database.
import { PrismaService } from "../apps/api/src/prisma.service.js";
import { StorageService } from "../apps/api/src/storage.service.js";
import { archiveLogo, privateArchiveBucket } from "../apps/api/src/image-archive.js";
import { InvoiceSource } from "../apps/api/src/invoice-source.js";

const db = new PrismaService();
const storage = new StorageService();
const apply = process.argv.includes("--apply");
const invoices = process.argv.includes("--invoices");
const limit = Number(process.argv.find(arg=>arg.startsWith("--limit="))?.slice(8) ?? Number.MAX_SAFE_INTEGER);
async function run() {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid limit");
  if (invoices) {
    const files = await db.invoiceFile.findMany({
      where:{objectKey:null},select:{id:true},orderBy:{id:"asc"}
    });
    console.log({invoiceFiles:files.length,apply});
    if (!apply) return;
    await privateArchiveBucket(storage.client());
    const source = new InvoiceSource(storage,db);
    const totals = {verified:0,copied:0,existing:0,previews:0};
    const selected = files.slice(0,limit);
    const copy = async ({id}:{id:string}) => {
      const file = await db.invoiceFile.findUniqueOrThrow({where:{id}});
      const result = await source.archive(file);
      totals[result.original]++;
      if (result.preview) {
        totals[result.preview]++;
        totals.previews++;
      }
      totals.verified++;
      if (totals.verified % 10 === 0) console.log({verified:totals.verified});
    };
    for (let i=0; i<selected.length; i+=3) {
      const batch = await Promise.allSettled(selected.slice(i,i+3).map(copy));
      for (const result of batch) if (result.status==="rejected") throw result.reason;
    }
    console.log({invoiceFiles:totals});
    return;
  }
  const logos = await db.branchPosSettings.findMany({
    where:{logoDataUrl:{not:null}},select:{branchId:true},orderBy:{branchId:"asc"}
  });
  console.log({logos:logos.length, apply});
  if (!apply) return;
  const totals = {verified:0, copied:0, existing:0};
  for (const {branchId} of logos.slice(0,limit)) {
    const row = await db.branchPosSettings.findUniqueOrThrow({
      where:{branchId},select:{branchId:true,logoDataUrl:true,logoOriginal:true}
    });
    const result = await archiveLogo(storage.client(),process.env.S3_BUCKET!,row);
    totals[result.original]++;
    totals[result.preview]++;
    totals.verified++;
  }
  console.log({logos:totals});
}
run().catch(error=>{
  console.error(error.name, error.$metadata?.httpStatusCode ?? "", /^Archive |^Invalid logo/.test(error.message)?error.message:"");
  process.exitCode=1;
}).finally(()=>db.$disconnect());
