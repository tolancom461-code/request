import { ConflictException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export type CartReceipt = { requestId: string; rowVersion: number; lineId: string | null; firstLineSaved: boolean };

// A unique audit row commits or rolls back together with the cart mutation.
// Scope the key to the actor, and reject reuse for a different payload.
export function cartReceipt(userId: string, operationId: string, payload: unknown) {
  const hex = createHash("sha256").update("cart:" + userId + ":" + operationId).digest("hex");
  const id = [hex.slice(0,8), hex.slice(8,12), "8"+hex.slice(13,16), "a"+hex.slice(17,20), hex.slice(20,32)].join("-");
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return {
    async read(tx: Tx) {
      const row = await tx.auditLog.findUnique({ where: { id }, select: { action: true, actorUserId: true, afterData: true } });
      if (!row) return null;
      const data = row.afterData as (CartReceipt & { digest: string }) | null;
      if (row.actorUserId !== userId || row.action !== "cart_synced" || data?.digest !== digest) {
        throw new ConflictException("Cart operation mismatch.");
      }
      return data;
    },
    async save(tx: Tx, data: CartReceipt) {
      await tx.auditLog.create({ data: {
        id, actorType: "user", actorUserId: userId, entityType: "request", entityId: data.requestId,
        action: "cart_synced", afterData: { ...data, digest },
      } });
    },
  };
}
