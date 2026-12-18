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
export const isPair = (key: string) => /^items\/[^/]+\/webp-v1\/[a-f0-9-]+\.webp$/.test(key);
export const posKey = (key: string) => isPair(key) ? key.replace(/\.webp$/, "-pos.webp") : key;

export async function webpPair(bytes: Uint8Array, declaredType?: string) {
  try {
    if (!bytes.length || bytes.length > maxImageBytes) throw new Error();
    const image = sharp(bytes, {limitInputPixels: 40000000, failOn: "error"});
    const meta = await image.metadata();
    if (!meta.format || !Object.values(itemFormats).includes(meta.format) ||
        (declaredType && itemFormats[declaredType] !== meta.format) ||
        (meta.pages ?? 1) !== 1 || (meta.format === "heif" && meta.compression !== "av1")) throw new Error();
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
