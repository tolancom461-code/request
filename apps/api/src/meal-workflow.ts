import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma, type ChefPurchase } from "@prisma/client";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { activeAgent } from "./assignments.js";
import { recordCatalog } from "./catalog-changes.js";
import { queuePhoto } from "./image-queue.js";
import { sourceKey, uploadKey } from "./item-images.js";
import { indexProducts } from "./invoice-search.js";
import type { StorageService } from "./storage.service.js";
import type { UserAccess } from "./security.js";

type Tx = Prisma.TransactionClient;
const id = z.string().uuid(),
  unit = z.string().trim().min(1).max(100);
const qty = z
  .number()
  .min(0)
  .max(999999)
  .refine(n => Number(n.toFixed(6)) === n);
const reason = z.string().trim().min(1).max(500);
const inspection = z.object({ id, stock: qty, stockUnit: unit });
const allocation = z.object({
  id,
  draw: qty,
  buy: qty,
  buyUnit: unit,
  supplierId: id.optional(),
  categoryId: id.optional(),
  unitId: id.optional(),
});
const outcome = z.object({ id, result: z.enum(["bought", "unavailable"]), reason: reason.optional() });
export const operation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("inspect"), lines: z.array(inspection) }),
  z.object({ action: z.literal("plan"), lines: z.array(allocation), agentId: id.optional() }),
  z.object({ action: z.literal("shop"), lines: z.array(outcome) }),
  z.object({ action: z.literal("dispatch") }),
  z.object({ action: z.literal("issue"), reason, lineId: id }),
  z.object({ action: z.literal("receive") }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("revise"), reason }),
  z.object({ action: z.literal("reject"), reason }),
]);
export type Part = {
  id: string;
  name: string;
  market: string;
  experimental: boolean;
  key: string | null;
  qty: number;
  unit: string;
  stock: number;
  stockUnit: string;
  draw: number;
  buy: number;
  buyUnit: string;
  categoryId?: string;
  unitId?: string;
  supplierId?: string;
  result?: string;
  reason?: string;
  buyerId?: string;
};
type Action = z.infer<typeof operation>;
const grants = {
  worker: ["warehouse.inspect"],
  warehouse: ["warehouse.process", "purchase.prepare"],
  agent: ["purchase.tasks", "purchase.confirm"],
  management: ["meal.approve"],
  chef: ["chef.manage"],
};
export type Lane = keyof typeof grants;
export function requireLane(user: UserAccess, lane: Lane) {
  if (
    !grants[lane].every(p => user.permissions.includes(p)) ||
    (lane === "management" && !user.roles.some(r => r === "system_admin" || r === "senior_management"))
  )
    throw new ForbiddenException();
}
export const routing: Record<Action["action"], [Lane, string[]]> = {
  inspect: ["worker", ["checking"]],
  plan: ["warehouse", ["planning"]],
  shop: ["agent", ["shopping"]],
  dispatch: ["worker", ["transfer", "correction"]],
  issue: ["chef", ["receipt"]],
  receive: ["chef", ["receipt"]],
  approve: ["management", ["review"]],
  revise: ["management", ["review"]],
  reject: ["management", ["review"]],
};
export function validateActor(user: UserAccess, order: ChefPurchase, action: Action["action"]) {
  const [lane, states] = routing[action];
  requireLane(user, lane);
  if (
    !user.roles.includes("system_admin") &&
    ((lane === "agent" && order.agentId !== user.id) || (lane === "chef" && order.chefId !== user.id))
  )
    throw new ForbiddenException();
  if (!order.chefId || !states.includes(order.state)) throw new ConflictException();
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new BadRequestException("Check all meal components.");
}
function combine<T extends { id: string }>(parts: Part[], updates: T[]) {
  const rows = new Map(updates.map(x => [x.id, x]));
  check(parts.length === updates.length && rows.size === parts.length && parts.every(p => rows.has(p.id)));
  return parts.map(p => ({ ...p, ...rows.get(p.id)! }));
}
export const basicUnits = ["جرام", "كيلوجرام", "ملليلتر", "لتر", "حبة", "شريحة", "عبوة", "باكت", "كرتون"];
async function verifyUnits(tx: Tx, values: string[]) {
  const names = [...new Set(values.filter(n => !basicUnits.includes(n)))];
  if (!names.length) return;
  const valid = await tx.unit.findMany({
    where: { status: "active", nameAr: { in: names } },
    select: { nameAr: true },
  });
  check(names.every(n => valid.some(v => v.nameAr === n)));
}
async function setup(tx: Tx, parts: Part[]) {
  const fresh = parts.filter(p => p.experimental);
  const unique = (vals: (string | undefined)[]) => [...new Set(vals.filter((x): x is string => !!x))];
  const units = unique(fresh.map(p => p.unitId)),
    categories = unique(fresh.map(p => p.categoryId)),
    suppliers = unique(parts.map(p => p.supplierId));
  const available = await tx.unit.findMany({
    where: { status: "active", id: { in: units } },
    select: { nameAr: true, id: true },
  });
  check(
    fresh.every(
      p =>
        p.categoryId &&
        p.unitId &&
        p.supplierId &&
        available.some(u => u.id === p.unitId && (!p.buy || p.buyUnit === u.nameAr))
    )
  );
  check(
    (await tx.category.count({ where: { id: { in: categories }, deletedAt: null, status: "active" } })) ===
      categories.length
  );
  check(
    (await tx.supplier.count({ where: { id: { in: suppliers }, deletedAt: null, status: "active" } })) ===
      suppliers.length
  );
}
export async function advance(tx: Tx, order: ChefPurchase, cmd: Action, actorId: string) {
  let parts = order.lines as unknown as Part[],
    state: string,
    agentId = order.agentId;
  const flow = { ...(order.workflow as Prisma.JsonObject) };
  const at = new Date().toISOString();
  switch (cmd.action) {
    case "inspect":
      parts = combine(parts, cmd.lines);
      await verifyUnits(
        tx,
        parts.map(p => p.stockUnit)
      );
      state = "planning";
      break;
    case "plan": {
      const next = combine(parts, cmd.lines);
      for (const [i, p] of next.entries()) {
        const prior = parts[i];
        check(p.draw <= p.stock && (p.draw > 0 || p.buy > 0));
        if ((!p.draw || p.stockUnit === p.unit) && (!p.buy || p.buyUnit === p.unit))
          check(Math.round((p.draw + p.buy) * 1e6) >= Math.round(p.qty * 1e6));
        if (prior.result === "bought") {
          check(p.buy === prior.buy && p.buyUnit === prior.buyUnit && p.supplierId === prior.supplierId);
        } else {
          delete p.result;
          delete p.reason;
        }
      }
      await verifyUnits(
        tx,
        next.filter(p => p.buy).map(p => p.buyUnit)
      );
      await setup(tx, next);
      parts = next;
      const shop = parts.some(p => p.buy && !p.result);
      if (shop) check(cmd.agentId && (await tx.user.count({ where: { ...activeAgent, id: cmd.agentId } })));
      agentId = shop ? cmd.agentId! : null;
      state = shop ? "shopping" : "transfer";
      break;
    }
    case "shop": {
      const assigned = parts.filter(p => p.buy > 0 && !p.result);
      const completed = combine(assigned, cmd.lines);
      check(completed.every(p => p.result === "bought" || p.reason));
      parts = parts.map(p => {
        const match = completed.find(l => l.id === p.id);
        return match ? { ...match, buyerId: actorId } : p;
      });
      state = parts.some(p => p.result === "unavailable") ? "planning" : "transfer";
      break;
    }
    case "dispatch":
      check(parts.every(p => !p.buy || p.result === "bought"));
      flow.transfer = {
        number: "TR-" + order.number + "-" + (Number(flow.sequence || 0) + 1),
        at,
        by: actorId,
        to: order.chefId,
      };
      flow.sequence = Number(flow.sequence || 0) + 1;
      delete flow.issue;
      state = "receipt";
      break;
    case "issue":
      check(parts.some(p => p.id === cmd.lineId));
      flow.issue = { id: cmd.lineId, reason: cmd.reason, at };
      state = "correction";
      break;
    case "receive":
      check(flow.transfer);
      flow.received = { at, by: actorId };
      state = "testing";
      break;
    case "approve":
      state = "approved";
      break;
    case "reject":
    case "revise":
      flow.reason = cmd.reason;
      state = cmd.action === "reject" ? "rejected" : "revise";
      break;
  }
  return { state, workflow: flow, lines: parts, agentId };
}

// Copy the chef's photo before taking transactional locks. Each new card owns a separate object.
export type Copy = { id: string; key: string; source: string; trial: string; revision: number };
export async function prepareCards(
  db: Tx,
  storage: StorageService,
  branchId: string,
  parts: Part[],
  copies: Copy[]
) {
  const trials = await db.chefTrial.findMany({
    where: { branchId, itemId: null, id: { in: parts.filter(p => p.experimental).map(p => p.id) } },
    include: { photo: true },
  });
  for (const trial of trials) {
    const original = sourceKey(trial.photo.objectKey)!;
    const line = parts.find(p => p.id === trial.id)!;
    check(line.market === trial.name && sourceKey(line.key) === original);
    const bytes = await storage.readItemImage(original);
    const mime = uploadKey(original) ? "image/" + original.split(".").pop() : "image/webp";
    const id = randomUUID();
    const key = await storage.putItemImage(id, bytes, mime, bytes.length);
    copies.push({ id, key, source: original, trial: trial.id, revision: trial.revision });
  }
}
export async function activateCards(tx: Tx, branchId: string, parts: Part[], copies: Copy[]) {
  await setup(tx, parts);
  const cards = [];
  const ids: string[] = [];
  for (const p of parts.filter(p => p.experimental)) {
    const trial = await tx.chefTrial.findFirstOrThrow({
      where: { id: p.id, branchId },
      include: { photo: true },
    });
    if (trial.itemId) {
      check(
        await tx.branchItem.count({
          where: { branchId, itemId: trial.itemId, status: "active", deletedAt: null },
        })
      );
      continue;
    }
    const copy = copies.find(c => c.trial === p.id);
    if (
      !copy ||
      trial.revision !== copy.revision ||
      sourceKey(trial.photo.objectKey) !== copy.source ||
      trial.name !== p.market ||
      (await tx.item.count({ where: { nameAr: p.market, deletedAt: null } }))
    )
      throw new ConflictException();
    const { id, key } = copy;
    const item = await tx.item.create({
      data: {
        id,
        sku: "CHEF-" + id.slice(0, 13).toUpperCase(),
        nameAr: p.market,
        categoryId: p.categoryId!,
        defaultSupplierId: p.supplierId!,
        imageObjectKey: key,
        status: "inactive",
      },
    });
    await tx.itemUnit.create({
      data: {
        itemId: id,
        unitId: p.unitId!,
        isBaseUnit: true,
        activeBaseItemId: id,
        conversionFactorToBase: 1,
      },
    });
    await tx.itemSupplier.create({ data: { itemId: id, supplierId: p.supplierId! } });
    await tx.item.update({ where: { id }, data: { status: "active" } });
    if (
      !(
        await tx.chefTrial.updateMany({
          where: { id: p.id, branchId, itemId: null, revision: trial.revision },
          data: { itemId: id, unitId: p.unitId, revision: { increment: 1 } },
        })
      ).count
    )
      throw new ConflictException();
    await tx.branchItem.create({ data: { branchId, itemId: id } });
    await queuePhoto(tx, "item", id, key);
    cards.push(item);
    ids.push(id);
  }
  if (ids.length) {
    await indexProducts(tx, cards, false);
    await recordCatalog(tx, ids, branchId);
  }
  return ids;
}
