import { BadRequestException } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import sharp from "sharp";
import { inspectUpload } from "./item-images.js";
import { validateLogo } from "./branch-pos.js";

const maxLogoBytes = 5 * 1024 * 1024;
const invalid = () => new BadRequestException("Invalid restaurant logo.");

export async function readLogoForm(request: FastifyRequest) {
  let settings: unknown, file: Buffer | undefined;
  for await (const part of request.parts({
    limits: { files: 1, fields: 1, parts: 3, fileSize: maxLogoBytes + 1, fieldSize: 32768 },
  })) {
    if (part.type === "file" && part.fieldname === "logo" && !file) {
      file = await part.toBuffer();
      if (part.file.truncated || !file.length || file.length > maxLogoBytes) throw invalid();
    } else if (part.type === "field" && part.fieldname === "settings" && typeof part.value === "string" && !part.valueTruncated) {
      try { settings = JSON.parse(part.value); } catch { throw invalid(); }
    } else throw invalid();
  }
  if (!file || !settings) throw invalid();
  return { settings, file };
}

// Older clients and queued changes supply an inline, already scaled logo.
export async function prepareBranchLogo(inline: string | null, file?: Buffer) {
  if (!file && inline === null) return null;
  if (file && (inline !== null || file.length > maxLogoBytes)) throw invalid();
  const encoded = inline?.match(/^data:image\/(?:png|jpeg|webp);base64,([a-zA-Z0-9+/=]+)$/)?.[1];
  if (!file && !encoded) throw invalid();
  const original = file ?? Buffer.from(encoded!, "base64");
  if (!file && original.toString("base64") !== encoded) throw invalid();
  const { mime, width, height } = await inspectUpload(original, "logo");
  const compact = width <= 640 && height <= 320 && original.length <= 256 * 1024;
  if (!file && !compact) throw invalid();
  let url = "data:" + mime + ";base64," + original.toString("base64");
  if (!compact) {
    // Only the display copy is resized. The worker converts it to WebP later.
    for (let side = 640; ; side = Math.floor(side * 0.8)) {
      const img = sharp(original, {limitInputPixels:40000000, failOn:"error"}).rotate()
        .resize({width:side, height:Math.floor(side / 2), fit:"inside", withoutEnlargement:true});
      const jpeg = mime === "image/jpeg";
      const copy = await (jpeg ? img.jpeg({quality:94}) : img.png()).toBuffer();
      if (copy.length <= 256 * 1024) {
        url = (jpeg ? "data:image/jpeg;base64," : "data:image/png;base64,") + copy.toString("base64");
        break;
      }
      if (side <= 32) throw invalid();
    }
  }
  validateLogo(url);
  return { url, original: Uint8Array.from(original) };
}
