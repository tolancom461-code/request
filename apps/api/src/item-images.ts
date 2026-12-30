import { BadRequestException } from "@nestjs/common";
import sharp from "sharp";

export const maxImageBytes = 10 * 1024 * 1024;
// The multipart parser may mark a file truncated as soon as the limit is reached.
// Read one extra byte so a file of exactly 10 MiB is accepted.
export const itemUploadLimits = { files: 1, fileSize: maxImageBytes + 1, parts: 10 };
export const itemUploadOptions = { limits: itemUploadLimits, throwFileSizeLimit: false };
export const imageSizeError = "Image size must be between 1 byte and 10 MiB.";
export const itemFormats: Record<string, string> = {
  "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp",
  "image/avif": "heif", "image/tiff": "tiff", "image/gif": "gif",
};
export const uploadKey = (key: string) => /^items\/[^/]+\/upload-v1\/[a-f0-9-]+\.(jpeg|png|webp|gif|avif|tiff)$/.test(key);
export const isPair = (key: string) => /^items\/[^/]+\/(?:webp-v1\/[a-f0-9-]+|webp-v2\/[a-f0-9-]+\.(jpeg|png|webp|gif|avif|tiff))\.webp$/.test(key);
export const posKey = (key: string) => isPair(key) ? key.replace(/\.webp$/, "-pos.webp") : key;
export const readyKey = (key: string) => uploadKey(key) ? key.replace("/upload-v1/", "/webp-v2/") + ".webp" : key;
export const sourceKey = (key: string | null) => key && isPair(key) && key.includes("/webp-v2/")
  ? key.replace("/webp-v2/", "/upload-v1/").slice(0,-5) : key;

// A re-encode is not a new user edit. Identify retries by the original upload.
export const samePhoto = (a:string|null,b:string|null) => sourceKey(a) === sourceKey(b);

async function inspect(bytes: Uint8Array, declaredType?: string) {
  try {
    if (!bytes.length || bytes.length > maxImageBytes) throw new Error();
    const image = sharp(bytes, {limitInputPixels: 40000000, failOn: "error"});
    const meta = await image.metadata();
    if (!meta.format || !Object.values(itemFormats).includes(meta.format) ||
        (declaredType && itemFormats[declaredType] !== meta.format) ||
        (meta.pages ?? 1) !== 1 || (meta.format === "heif" && meta.compression !== "av1")) throw new Error();
    return { image, meta, extension: meta.format === "heif" ? "avif" : meta.format };
  } catch {
    throw new BadRequestException("Invalid, animated or unsupported item image.");
  }
}

// A multipart type or filename is only a hint. Use the decoder's format for
// both storage metadata and the suffix. Keep narrower policies per document.
export async function inspectUpload(bytes: Uint8Array, purpose: "item" | "logo" | "invoice") {
  const {image, extension, meta} = await inspect(bytes);
  if (purpose !== "item" && !["jpeg", "png", "webp"].includes(extension))
    throw new BadRequestException("Unsupported document image format.");
  // Check decodability before accepting a damaged image, independently of the WebP encoder.
  try {
    await image.resize(8,8).raw().toBuffer();
  } catch {
    throw new BadRequestException("Damaged image.");
  }
  return { extension, mime: "image/" + extension, width:meta.width, height:meta.height };
}

export async function webpPair(bytes: Uint8Array, declaredType?: string) {
  try {
    const {image} = await inspect(bytes, declaredType);
    const render = (side: number, quality: number) => image.clone().rotate()
      .resize({width:side, height:side, fit:"inside", withoutEnlargement:true})
      .webp({quality}).toBuffer();
    // Generate both from the source, avoiding a second lossy encode.
    const main = await render(1200, 90);
    const pos = await render(400, 85);
    return {main, pos};
  } catch {
    throw new BadRequestException("Invalid, animated or unsupported item image.");
  }
}
