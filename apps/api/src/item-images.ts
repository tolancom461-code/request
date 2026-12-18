import { BadRequestException } from "@nestjs/common";
import sharp from "sharp";

export const maxImageBytes = 5 * 1024 * 1024;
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
