import { recordCatalog } from "../apps/api/src/catalog-changes.js";
// Run with node --env-file=.env --import tsx scripts/convert-item-images.ts
// Default: read-only inventory. --apply [--limit=1] converts and checks both
// objects before publishing. Preserve the original and record a rollback map.
import { appendFileSync, mkdirSync } from "node:fs";
import { PrismaService } from "../apps/api/src/prisma.service.js";
import { StorageService } from "../apps/api/src/storage.service.js";
import { isPair } from "../apps/api/src/item-images.js";

const db = new PrismaService();
const storage = new StorageService();
const apply = process.argv.includes("--apply");
const limit = Number(process.argv.find(arg => arg.startsWith("--limit="))?.slice(8) ?? 100000);
const folder = ".backups/webp";
const manifest = folder + "/conversion-" + Date.now() + ".jsonl";

async function run() {
  const rows = await db.item.findMany({ where:{imageObjectKey:{not:null}}, select:{id:true,imageObjectKey:true}, orderBy:{id:"asc"} });
  const queue = rows.filter(row => !isPair(row.imageObjectKey!) && !row.imageObjectKey!.includes("/upload-v1/"));
  console.log({total:rows.length, converted:rows.length-queue.length, remaining:queue.length});
  if (!apply) return;
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid limit");
  mkdirSync(folder,{recursive:true});
  console.log({manifest});
  const jobs = queue.slice(0,limit);
  const planned = jobs.length;
  let converted = 0, conflicts = 0, failed = 0;
  const log = (row:object) => appendFileSync(manifest, JSON.stringify(row)+"\n",{mode:0o600});
  await Promise.all(Array.from({length: Math.min(8, planned)}, async () => {
    while (jobs.length && failed < 8) {
      const {id,imageObjectKey} = jobs.shift()!;
      try {
        const bytes = await storage.readItemImage(imageObjectKey!);
        const next = await storage.storePair(id,bytes,undefined,true);
        log({id,previous:imageObjectKey,next});
        const saved = await db.$transaction(async tx => {
          const result = await tx.item.updateMany({where:{id,imageObjectKey},data:{imageObjectKey:next}});
          if (result.count) await recordCatalog(tx, [id]);
          return result;
        });
        if (saved.count === 1) converted++;
        else conflicts++;
        if ((converted+conflicts)%100===0) console.log({converted,conflicts,failed});
      } catch (e) {
        const error = e as {name?:string;code?:string;$metadata?:{httpStatusCode?:number}};
        failed++;
        const reason = {name:error.name, code:error.code, http:error.$metadata?.httpStatusCode};
        log({id,failed:true,reason});
        console.error(reason);
      }
    }
  }));
  console.log({planned,converted,conflicts,failed,unprocessed:jobs.length});
  if (failed || conflicts || jobs.length) process.exitCode=1;
}

try { await run(); } catch (error) {
  console.error((error as Error).name, (error as {code?:string}).code);
  process.exitCode = 1;
} finally { await db.$disconnect(); }
