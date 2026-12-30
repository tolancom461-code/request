import { BadRequestException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { imageSizeError, inspectUpload, readyKey, sourceKey, itemFormats, maxImageBytes, posKey, webpPair } from "./item-images.js";
import { createHash, randomUUID } from "node:crypto";
import { loadConfig } from "./config.js";


@Injectable()
export class StorageService {
  private readonly config = loadConfig();

  validateImage(contentType: string, size: number) {
    if (!Object.hasOwn(itemFormats, contentType)) throw new BadRequestException("Unsupported item image format.");
    if (size <= 0 || size > maxImageBytes) throw new BadRequestException(imageSizeError);
  }

  private s3?: S3Client;
  private legacyMap?: Promise<Record<string,string>>;

  // Old webp-v1 pairs have random names. Only use an exact, recorded source.
  async legacyOriginal(key:string) {
    this.legacyMap ??= this.client().send(new GetObjectCommand({
      Bucket:this.config.S3_BUCKET!, Key:"rom-display/originals-v1.json"
    }),{abortSignal:AbortSignal.timeout(5000)}).then(async r=>{
      if (!r.Body || !r.ContentLength || r.ContentLength>1024*1024) throw Error("Invalid image index");
      return JSON.parse(await r.Body.transformToString()) as Record<string,string>;
    }).catch(error=>{this.legacyMap=undefined;throw error});
    const value=(await this.legacyMap)[key];
    return typeof value==="string" && /^items\/[\w-]+\/[\w-]+\.(?:jpg|jpeg|png|webp)$/.test(value)
      && value.split("/")[1]===key.split("/")[1] ? value : null;
  }

  client() {
    if (!this.config.S3_ENDPOINT || !this.config.S3_BUCKET || !this.config.S3_ACCESS_KEY_ID || !this.config.S3_SECRET_ACCESS_KEY) {
      throw new ServiceUnavailableException("Object storage is not configured in this environment.");
    }
    return this.s3 ??= new S3Client({
      endpoint: this.config.S3_ENDPOINT,
      region: this.config.S3_REGION,
      forcePathStyle: this.config.S3_FORCE_PATH_STYLE === "true",
      credentials: { accessKeyId: this.config.S3_ACCESS_KEY_ID, secretAccessKey: this.config.S3_SECRET_ACCESS_KEY },
    });
  }

  async readItemImage(key: string) {
    if (!key.startsWith("items/")) throw new BadRequestException("Invalid image key.");
    const source = await this.client().send(new GetObjectCommand({Bucket:this.config.S3_BUCKET!, Key:key}));
    if (!source.Body || (source.ContentLength ?? 0) > maxImageBytes) {
      if (source.Body && "destroy" in source.Body) source.Body.destroy();
      throw new BadRequestException("Missing or oversized image.");
    }
    return source.Body.transformToByteArray();
  }

  async putItemImage(itemId: string, bytes: Uint8Array, _declaredType: string, declaredSize: number, fingerprint?: string) {
    if (bytes.byteLength !== declaredSize) throw new BadRequestException("Image byte length does not match the declared upload size.");
    const { extension: ext, mime } = await inspectUpload(bytes, "item");
    this.validateImage(mime, declaredSize);
    const Key = `items/${itemId}/upload-v1/${fingerprint ? fingerprint + "-" : ""}${randomUUID()}.${ext}`;
    await this.client().send(new PutObjectCommand({
      Bucket: this.config.S3_BUCKET!, Key, Body: bytes, ContentType: mime, ContentLength: bytes.length,
      ContentMD5: createHash("md5").update(bytes).digest("base64")
    }));
    return Key;
  }

  async convertUpload(key: string) {
    const target = readyKey(key);
    if (target === key) throw new Error("Invalid conversion source.");
    return this.writePair(target, await this.readItemImage(key), undefined, true);
  }

  async storePair(itemId: string, bytes: Uint8Array, contentType?: string, verify = false, fingerprint?: string) {
    const key = `items/${itemId}/webp-v1/${fingerprint ? fingerprint + "-" : ""}${randomUUID()}.webp`;
    return this.writePair(key, bytes, contentType, verify);
  }

  private async writePair(key: string, bytes: Uint8Array, contentType: string | undefined, verify: boolean) {
    const {main, pos} = await webpPair(bytes, contentType);
    const store = async (Key: string, Body: Buffer) => {
      await this.client().send(new PutObjectCommand({ Bucket: this.config.S3_BUCKET!, Key, Body,
        ContentType: "image/webp", ContentLength: Body.length,
        ContentMD5: createHash("md5").update(Body).digest("base64") }));
      if (verify && !Body.equals(await this.readItemImage(Key))) throw new Error("Image verification failed");
    };
    try {
      const results = await Promise.allSettled([store(key,main), store(posKey(key),pos)]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
      return key;
    } catch (error) {
      // Background retries overwrite deterministic outputs. Never remove their original.
      if (sourceKey(key) === key) await this.removeItemImage(key).catch(() => undefined);
      throw error;
    }
  }

  async signedItemImageUrl(key: string) {
    if (!key.startsWith("items/")) throw new BadRequestException("Invalid item image reference.");
    const client = this.client();
    return getSignedUrl(client, new GetObjectCommand({ Bucket: this.config.S3_BUCKET!, Key: key }), { expiresIn: 300 });
  }

  async removeItemImage(key: string | null | undefined) {
    if (!key) return;
    if (!key.startsWith("items/")) throw new BadRequestException("Invalid item image reference.");
    const client = this.client();
    await Promise.all([...new Set([readyKey(key), posKey(readyKey(key)), sourceKey(key)!])].map(Key =>
      client.send(new DeleteObjectCommand({ Bucket: this.config.S3_BUCKET!, Key }))));
  }
}
