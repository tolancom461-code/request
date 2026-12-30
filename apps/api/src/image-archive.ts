import { GetBucketAclCommand, GetBucketPolicyCommand, GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import sharp from "sharp";
import { inspectUpload } from "./item-images.js";
import type { BranchPosSettings, InvoiceFile } from "@prisma/client";

export const imageHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function invoiceWebp(data: Buffer) {
  return sharp(data, {limitInputPixels:40000000, failOn:"error"})
    .rotate().resize({width:3000,height:3000,fit:"inside",withoutEnlargement:true})
    .webp({quality:94}).toBuffer();
}

export async function logoWebp(bytes: Buffer) {
  const webp = await sharp(bytes, {limitInputPixels:640*320, failOn:"error"})
    .rotate().resize({width:640,height:320,fit:"inside",withoutEnlargement:true}).webp({quality:92}).toBuffer();
  if (webp.length > 256*1024) throw Error("Logo too large");
  return webp;
}

// Read back both existing files and new writes. A mismatch never authorizes an overwrite.
export async function copyVerified(client: S3Client, Bucket: string, Key: string, Body: Buffer, ContentType: string,
  verify = (remote:Buffer) => Body.equals(remote)) {
  const read = async () => {
    const response = await client.send(new GetObjectCommand({Bucket,Key}), {abortSignal:AbortSignal.timeout(30000)});
    if (!response.Body || response.ContentLength !== Body.length || response.ContentType !== ContentType) {
      if (response.Body && "destroy" in response.Body) response.Body.destroy();
      throw Error("Archive metadata mismatch");
    }
    if (!verify(Buffer.from(await response.Body.transformToByteArray()))) throw Error("Archive data mismatch");
  };
  try {
    await read();
    return "existing";
  } catch (error) {
    if ((error as Error).name !== "NoSuchKey") throw error;
  }
  try {
    await client.send(new PutObjectCommand({
      Bucket, Key, Body, ContentType, ContentLength:Body.length, IfNoneMatch:"*",
      CacheControl:"private, no-store", ContentMD5:createHash("md5").update(Body).digest("base64")
    }), {abortSignal:AbortSignal.timeout(30000)});
  } catch (error) {
    if ((error as Error).name !== "PreconditionFailed") throw error;
  }
  await read();
  return "copied";
}

type Logo = Pick<BranchPosSettings,"branchId"|"logoOriginal"|"logoDataUrl">;
export async function archiveLogo(client:S3Client, bucket:string, row:Logo) {
  if (!bucket || !row.logoDataUrl || !/^[\w-]+$/.test(row.branchId)) throw Error("Invalid logo source");
  const display = Buffer.from(row.logoDataUrl.split(",")[1]!, "base64");
  // Logos imported before migration 26 may have only the inline display file.
  const source = row.logoOriginal ? Buffer.from(row.logoOriginal) : display;
  const {mime,extension} = await inspectUpload(source, "logo");
  const path = "logos/" + row.branchId + "/" + imageHash(source) + "/";
  const original = await copyVerified(client,bucket,path+"original."+extension,source,mime);
  const webp = row.logoDataUrl.startsWith("data:image/webp;") ? display : await logoWebp(display);
  const preview = await copyVerified(client,bucket,path+imageHash(webp)+".webp",webp,"image/webp");
  return {original,preview};
}

function archiveKey() {
  const encoded = process.env.ROM_INVOICE_ARCHIVE_KEY ?? "";
  const key = Buffer.from(encoded,"base64");
  if (key.length !== 32 || key.toString("base64") !== encoded)
    throw Error("Archive key missing or invalid");
  return key;
}

// Bind each encrypted file to its exact object path, including the format version.
// v1 layout: 12-byte IV, 16-byte GCM authentication tag, ciphertext.
export function openInvoiceCopy(path:string, encrypted:Buffer) {
  if (!path.startsWith("invoices/v1/") || encrypted.length <= 28) throw Error("Invalid encrypted archive");
  const decipher = createDecipheriv("aes-256-gcm",archiveKey(),encrypted.subarray(0,12));
  decipher.setAAD(Buffer.from(path));
  decipher.setAuthTag(encrypted.subarray(12,28));
  return Buffer.concat([decipher.update(encrypted.subarray(28)),decipher.final()]);
}

async function encryptedCopy(client:S3Client,bucket:string,path:string,data:Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm",archiveKey(),iv);
  cipher.setAAD(Buffer.from(path));
  const bytes = Buffer.concat([cipher.update(data),cipher.final()]);
  const sealed = Buffer.concat([iv,cipher.getAuthTag(),bytes]);
  return copyVerified(client,bucket,path,sealed,"application/octet-stream",
    remote=>data.equals(openInvoiceCopy(path,remote)));
}

// Only encrypted backup objects may share the catalog bucket, never the live invoice source.
export async function privateArchiveBucket(client:S3Client) {
  archiveKey();
  const Bucket = process.env.S3_BUCKET;
  if (!Bucket || process.env.ROM_INVOICE_BUCKET) throw Error("Archive requires database storage");
  const acl = await client.send(new GetBucketAclCommand({Bucket}));
  if (!acl.Owner?.ID || !acl.Grants?.length || acl.Grants.some(g => {
    const grantee = g.Grantee;
    if (grantee?.Type === "CanonicalUser") return grantee.ID !== acl.Owner?.ID;
    return grantee?.URI !== "http://acs.amazonaws.com/groups/s3/LogDelivery" ||
      !["WRITE","READ_ACP"].includes(g.Permission ?? "");
  })) throw Error("Private invoice archive required");
  try {
    await client.send(new GetBucketPolicyCommand({Bucket}));
  } catch (error) {
    if ((error as Error).name === "NoSuchBucketPolicy") return Bucket;
    throw error;
  }
  throw Error("Unexpected invoice archive policy");
}

export async function archiveInvoice(client:S3Client, file:Pick<InvoiceFile,"id"|"digest"|"size"|"mime">,
  bytes:Buffer, preview?:Buffer|null) {
  const ext = new Map([["image/jpeg","jpeg"],["image/png","png"],["image/webp","webp"],["application/pdf","pdf"]]).get(file.mime);
  if (!ext || !/^[\w-]+$/.test(file.id) || file.size !== bytes.length || imageHash(bytes) !== file.digest)
    throw Error("Invalid invoice source");
  const bucket = await privateArchiveBucket(client);
  const path = "invoices/v1/"+file.id+"/"+file.digest+"/";
  const original = await encryptedCopy(client,bucket,path+"original."+ext+".enc",bytes);
  if (ext === "pdf" || ext === "webp") return {original};
  const data = preview ?? await invoiceWebp(bytes);
  const result = await encryptedCopy(client,bucket,path+imageHash(data)+".webp.enc",data);
  return {original,preview:result};
}
