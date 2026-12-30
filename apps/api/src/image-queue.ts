import type { Prisma } from "@prisma/client";
import { uploadKey } from "./item-images.js";

// Only enqueue new-format uploads, never imports that already point at a WebP pair.
export async function queuePhoto(tx: Prisma.TransactionClient, kind: "chef" | "item", ownerId: string, source?: string) {
  if (source && uploadKey(source)) await tx.imageJob.create({data:{kind,ownerId,source}});
}
