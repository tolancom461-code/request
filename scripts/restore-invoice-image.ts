// Supply the object key relative to the bucket. Default: authenticate and verify in memory.
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import { imageHash, openInvoiceCopy } from "../apps/api/src/image-archive.js";
import { StorageService } from "../apps/api/src/storage.service.js";

const { GetObjectCommand } = createRequire(new URL("../apps/api/package.json",import.meta.url))("@aws-sdk/client-s3");
async function run() {
  const [Key,output] = process.argv.slice(2);
  const parts = Key?.match(/^invoices\/v1\/[\w-]+\/([a-f0-9]{64})\/(?:original\.(?:jpeg|png|webp|pdf)|([a-f0-9]{64})\.webp)\.enc$/);
  if (!Key || !parts || process.argv.length > 4) throw Error("Expected invoice archive object key and optional new file path");
  const store = new StorageService();
  const response = await store.client().send(new GetObjectCommand({Bucket:process.env.S3_BUCKET, Key}));
  if (!response.Body || !response.ContentLength || response.ContentLength > 16*1024*1024+28)
    throw Error("Invalid encrypted file");
  const data = openInvoiceCopy(Key,Buffer.from(await response.Body.transformToByteArray()));
  if (imageHash(data) !== (parts[2] ?? parts[1])) throw Error("Digest mismatch");
  if (output) await writeFile(output,data,{flag:"wx",mode:0o600});
  console.log({verified:true,saved:Boolean(output)});
}
run().catch(error=>{
  console.error("Restore failed",error.code ?? error.name);
  process.exitCode=1;
});
