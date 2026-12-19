import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";

const D = Prisma.Decimal.clone({ precision: 60 });
const id = z.string().uuid();
const quantity = z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/);
const count = z.object({ itemId: id, unitId: id, quantity, factor: quantity });
const shared = z.object({
  kind: z.enum(["daily", "monthly"]),
  runId: id.nullable(),
  revision: z.number().int().min(0),
  requests: z
    .array(z.object({ id, version: z.number().int().positive() }))
    .min(1)
    .max(2000),
});
export const inspection = shared.extend({
  kind: z.literal("daily"),
  operationId: id,
  counts: z.array(count).min(1),
});
export const change = shared.and(
  z.discriminatedUnion("action", [
    z.object({ action: z.literal("edit"), lineId: id, quantity, unitId: id }),
    z.object({ action: z.literal("buy"), itemId: id, quantity: quantity.nullable() }),
    z.object({
      action: z.literal("assign"),
      itemId: id,
      requestId: id.nullable(),
      basis: z.enum(["last", "average"]),
      shares: z.array(z.object({ supplierId: id, quantity })).min(1),
    }),
    z.object({ action: z.literal("defaults") }),
  ])
);
export const issue = shared.extend({ action: z.literal("issue") });
export type Operation = z.infer<typeof inspection> | z.infer<typeof change> | z.infer<typeof issue>;
type Amount = { unitId: string; quantity: string; factor: string };
export type Distribution = { basis: "last" | "average"; shares: { supplierId: string; quantity: string }[] };
export type State = {
  stock: Record<string, Amount>;
  edits: Record<string, Amount>;
  purchase: Record<string, string>;
  allocation: Record<string, Distribution>;
};
export const newState = (): State => ({ stock: {}, edits: {}, purchase: {}, allocation: {} });
export type Entry = { id: string; requestId: string; itemId: string; original: Amount };
export function validateCounts(counts: z.infer<typeof count>[], units: Map<string, Map<string, string>>) {
  const stock: State["stock"] = {};
  for (const { itemId, quantity, unitId, factor } of counts) {
    const actual = units.get(itemId)?.get(unitId);
    if (!actual || !new D(actual).eq(factor) || stock[itemId])
      throw new ConflictException("Invalid, repeated or changed stock unit.");
    stock[itemId] = { quantity, unitId, factor: actual };
  }
  if (Object.keys(stock).length !== units.size)
    throw new BadRequestException("Enter a count for every item, including zero.");
  return stock;
}
// Demand and purchasing use base units. Only round once after aggregation.
// Reserve stock against the oldest requests first, without subtracting it twice.
export function requirements(lines: Entry[], state: State) {
  const groups = new Map<string, Entry[]>();
  for (const line of lines) {
    const list = groups.get(line.itemId) ?? [];
    list.push(line);
    groups.set(line.itemId, list);
  }
  return Array.from(groups, ([itemId, entries]) => {
    const stock = state.stock[itemId];
    const available = stock ? new D(stock.quantity).mul(stock.factor) : null;
    const parts = entries.map(line => {
      const amount = state.edits[line.id] ?? line.original;
      return {
        lineId: line.id,
        requestId: line.requestId,
        demand: new D(amount.quantity).mul(amount.factor).toFixed(),
        buy: "0",
      };
    });
    const demand = parts.reduce((n, p) => n.add(p.demand), new D(0));
    const suggested = available ? D.max(0, demand.sub(available)).toDecimalPlaces(6, D.ROUND_UP) : null;
    const buy = state.purchase[itemId] ?? suggested?.toFixed() ?? null;
    let remaining = new D(buy ?? 0);
    for (const part of [...parts].reverse()) {
      const assigned = D.min(remaining, new D(part.demand).toDecimalPlaces(6, D.ROUND_UP));
      part.buy = assigned.toFixed();
      remaining = remaining.sub(assigned);
    }
    if (remaining.gt(0)) parts[0].buy = remaining.add(parts[0].buy).toFixed();
    return {
      itemId,
      stock,
      available: available?.toFixed() ?? null,
      demand: demand.toFixed(),
      suggested: suggested?.toFixed() ?? null,
      buy,
      parts,
    };
  });
}
export type Group = ReturnType<typeof requirements>[number];
export function assign(
  state: State,
  g: Group,
  requestId: string | null,
  distribution: Distribution,
  allowed: Set<string>
) {
  const parts = g.parts.filter(p => !requestId || requestId === p.requestId);
  const seen = new Set<string>();
  const pool = distribution.shares.map(({ supplierId, quantity }) => {
    if (!allowed.has(supplierId) || seen.has(supplierId) || !new D(quantity).gt(0))
      throw new BadRequestException("Invalid supplier allocation.");
    seen.add(supplierId);
    return { supplierId, left: new D(quantity) };
  });
  if (
    !pool.length ||
    !parts.length ||
    !pool.reduce((v, r) => v.plus(r.left), new D(0)).eq(parts.reduce((v, r) => v.plus(r.buy), new D(0)))
  )
    throw new BadRequestException("Allocation must equal the purchase quantity.");
  for (const p of parts) {
    let left = new D(p.buy);
    const shares: Distribution["shares"] = [];
    for (const source of pool) {
      const n = D.min(left, source.left);
      if (n.gt(0)) shares.push({ supplierId: source.supplierId, quantity: n.toFixed() });
      source.left = source.left.minus(n);
      left = left.minus(n);
    }
    if (shares.length) state.allocation[p.lineId] = { basis: distribution.basis, shares };
  }
}
