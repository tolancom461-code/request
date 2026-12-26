import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { z } from "zod";
export const digest = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
const D = Prisma.Decimal.clone({ precision: 60, rounding: Prisma.Decimal.ROUND_HALF_UP });
const text = z.string().max(250).nullable(),
  dec = z
    .string()
    .regex(/^\d{1,12}(\.\d{1,6})?$/)
    .nullable();
const row = z
  .object({
    name: z.string().max(500).nullable(),
    code: text,
    barcode: text,
    brand: text,
    pack: text,
    unit: text,
    quantity: dec,
    price: dec,
    discount: dec,
    taxRate: dec,
    included: z.boolean().nullable(),
    tax: dec,
    net: dec,
    total: dec,
    page: z.number().int().min(1).max(30).nullable(),
    box: z.array(z.number().min(0).max(1)).length(4).nullable(),
  })
  .strict();
const header = z.object({
  supplier: text,
  taxNumber: text,
  supplierCode: text,
  reference: z.string().max(150).nullable(),
  date: z.string().date().nullable(),
  deliveryDate: z.string().date().nullable(),
  currency: text,
  payment: text,
  discount: dec,
  net: dec,
  tax: dec,
  total: dec,
});
export const rawSchema = header.extend({ items: z.array(row).min(1).max(200) }).strict();
const uid = z.string().uuid().nullable();
export const draftSchema = header.extend({
  supplierId: uid,
  reason: text,
  history: text,
  items: z
    .array(
      row
        .extend({
          itemId: uid,
          factor: dec,
          propose: z.boolean().optional(),
          confirmed: z.boolean().optional(),
        })
        .strip()
    )
    .min(1)
    .max(200),
});
type Row = z.infer<typeof row>;
export type Raw = z.infer<typeof rawSchema>;
export type Draft = z.infer<typeof draftSchema>;
export const norm = (v: string | null) =>
  v
    ?.normalize("NFKC")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/[\sـً-ْ]+/g, " ")
    .trim() || "";
export const ruleKey = (l: Row) =>
  digest(JSON.stringify([l.name, l.code, l.barcode, l.brand, l.pack, l.unit].map(norm)));
export function emptyRaw(): Raw {
  return rawSchema.parse({
    ...Object.fromEntries(Object.keys(header.shape).map(k => [k, null])),
    items: [Object.fromEntries(Object.keys(row.shape).map(k => [k, null]))],
  });
}
export function outputSchema() {
  const format = (fields: string[], line = false): Record<string, unknown> => ({
    type: "object",
    additionalProperties: false,
    required: fields,
    properties: Object.fromEntries(
      fields.map(k => [
        k,
        k === "items"
          ? { type: "array", items: format(Object.keys(row.shape), true) }
          : line && k === "box"
            ? { type: ["array", "null"], items: { type: "number" } }
            : { type: [k === "included" ? "boolean" : k === "page" ? "integer" : "string", "null"] },
      ])
    ),
  });
  return format(Object.keys(rawSchema.shape));
}

export function calculate(d: Draft) {
  const errors: string[] = [];
  if (!d.supplierId || !d.reference?.trim() || !d.date || !d.supplier?.trim()) errors.push("header");
  if (d.currency !== "SAR") errors.push("currency");
  if (d.discount == null) errors.push("discount");
  const amounts = d.items.map(l =>
    new D(l.quantity || 0)
      .mul(l.price || 0)
      .minus(l.discount || 0)
      .toDP(2)
  );
  const sum = amounts.reduce((a, b) => a.add(b), new D(0)),
    discount = new D(d.discount || 0);
  if (discount.gt(sum)) errors.push("discount");
  let share = new D(0),
    net = new D(0),
    tax = new D(0),
    cumulative = new D(0);
  const lines = d.items.map((l, i) => {
    const problems: string[] = [];
    if (!l.name?.trim() || !l.itemId) problems.push("item");
    if (!l.unit?.trim() || !Number(l.factor)) problems.push("unit");
    if (!Number(l.quantity) || l.price === null || l.discount === null || amounts[i].lt(0))
      problems.push("amount");
    if (l.taxRate == null || Number(l.taxRate) > 100 || l.included === null) problems.push("tax");
    cumulative = cumulative.add(amounts[i]);
    const target = sum.gt(0) ? discount.mul(cumulative).div(sum).toDP(2) : new D(0);
    const value = amounts[i].minus(target.minus(share));
    share = target;
    const rate = new D(l.taxRate || 0).div(100);
    const n = l.included ? value.div(rate.add(1)).toDP(2) : value;
    const t = l.included ? value.minus(n) : n.mul(rate).toDP(2);
    const total = n.add(t);
    net = net.add(n);
    tax = tax.add(t);
    if (
      [
        ["net", n],
        ["tax", t],
        ["total", total],
      ].some(([k, v]) => {
        const a = l[k as "net" | "tax" | "total"];
        return a !== null && !(v as Prisma.Decimal).eq(a);
      })
    )
      problems.push("lineTotal");
    const qty = new D(l.quantity || 0).mul(l.factor || 0);
    return {
      problems,
      quantity: qty.toFixed(),
      price: qty.gt(0) ? n.div(qty).toDP(6).toFixed() : null,
      net: n.toFixed(2),
      tax: t.toFixed(2),
      total: total.toFixed(2),
    };
  });
  const totals = { net: net.toFixed(2), tax: tax.toFixed(2), total: net.add(tax).toFixed(2) };
  for (const k of ["net", "tax", "total"] as const)
    if (d[k] === null || !new D(totals[k]).eq(d[k]!)) errors.push(k);
  return { errors, lines, totals };
}
type CatalogItem = {
  id: string;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string | null;
  nameUr: string | null;
  itemUnits: {
    unitId: string;
    isBaseUnit: boolean;
    conversionFactorToBase: Prisma.Decimal;
    unit: { nameAr: string; nameEn: string | null; code: string };
  }[];
};
export function matchRow(
  l: Row,
  items: CatalogItem[],
  learned: { itemId: string; baseUnitId: string; factor: Prisma.Decimal }[]
) {
  const unique = [
    ...new Map(learned.map(r => [JSON.stringify([r.itemId, r.baseUnitId, r.factor.toFixed()]), r])).values(),
  ];
  const known = unique.filter(r =>
    items.some(i => i.id === r.itemId && i.itemUnits.some(u => u.isBaseUnit && u.unitId === r.baseUnitId))
  );
  const words = norm(l.name).split(" ").filter(Boolean);
  const ranked = items
    .map(i => {
      const names = [i.nameAr, i.nameEn, i.nameUr].map(norm).filter(Boolean);
      const exact = names.includes(norm(l.name));
      const barcode = !!l.barcode && l.barcode === i.barcode;
      const memory = known.find(r => r.itemId === i.id);
      const score = memory
        ? 100
        : barcode
          ? 90
          : exact
            ? 80
            : l.code === i.sku
              ? 65
              : (words.filter(w => names.some(n => n.split(" ").includes(w))).length * 40) / (words.length || 1);
      return { i, score, barcode, memory, exact };
    })
    .filter(v => v.score)
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const unsafe =
    !best ||
    best.score === ranked[1]?.score ||
    known.length !== unique.length ||
    known.length > 1 ||
    (!!l.barcode && !best.barcode && !best.memory) ||
    ranked.slice(1).some(x => x.barcode || x.exact) ||
    (!!best.memory && !!l.barcode && !!best.i.barcode && !best.barcode) ||
    (!best.memory &&
      !!(l.pack || l.brand) &&
      ![l.pack, l.brand].every(p => !p || (" " + norm(best.i.nameAr) + " ").includes(" " + norm(p) + " ")));
  const auto = !unsafe && best.score >= 80;
  const units =
    best?.i.itemUnits.filter(
      u => !!l.unit && [u.unit.nameAr, u.unit.nameEn, u.unit.code].map(norm).includes(norm(l.unit))
    ) || [];
  return {
    itemId: auto ? best.i.id : null,
    factor: auto
      ? (best.memory?.factor.toFixed() ?? (units.length === 1 ? units[0].conversionFactorToBase.toFixed() : null))
      : null,
    evidence: !best
      ? "missing"
      : unsafe
        ? "conflict"
        : best.memory
          ? "memory"
          : best.barcode
            ? "barcode"
            : best.exact
              ? "name"
              : "similar",
    alternatives: ranked.slice(0, 4).map(({ i }) => ({ id: i.id, name: i.nameAr, sku: i.sku })),
  };
}

export async function processInvoice(tx: Prisma.TransactionClient, input: Raw | Draft, manual: boolean) {
  const typed = input as Draft;
  const suppliers = await tx.supplier.findMany({
    where: { status: "active", deletedAt: null },
    select: { id: true, supplierName: true, taxNumber: true, supplierCode: true },
  });
  const candidates = suppliers.filter(
    s =>
      (!!input.taxNumber && s.taxNumber === input.taxNumber) ||
      (!!input.supplierCode && s.supplierCode === input.supplierCode) ||
      norm(s.supplierName) === norm(input.supplier)
  );
  const conflict = (s: (typeof suppliers)[number]) =>
    (!!input.taxNumber && s.taxNumber !== input.taxNumber) ||
    (!!input.supplierCode && s.supplierCode !== input.supplierCode);
  const supplier = manual
    ? suppliers.find(s => s.id === typed.supplierId)
    : candidates.length === 1 && !conflict(candidates[0])
      ? candidates[0]
      : undefined;
  const supplierId = supplier?.id ?? null;
  const catalog = await tx.item.findMany({
    where: { status: "active", deletedAt: null },
    select: {
      id: true,
      sku: true,
      barcode: true,
      nameAr: true,
      nameEn: true,
      nameUr: true,
      itemUnits: {
        where: { status: "active", unit: { status: "active" } },
        select: {
          unitId: true,
          isBaseUnit: true,
          conversionFactorToBase: true,
          unit: { select: { nameAr: true, nameEn: true, code: true } },
        },
      },
    },
  });
  const links = supplierId
    ? await tx.itemSupplier.findMany({ where: { supplierId }, select: { itemId: true } })
    : [];
  const linked = new Set(links.map(x => x.itemId));
  const rules =
    supplierId && input.date
      ? await tx.invoiceRule.findMany({
          where: {
            supplierId,
            status: "approved",
            effective: { lte: new Date(input.date) },
            matchKey: { in: input.items.map(ruleKey) },
          },
          orderBy: { effective: "desc" },
        })
      : [];
  const matches = input.items.map((l, i) => {
    const key = ruleKey(l);
    const eligible = rules.filter(r => r.matchKey === key);
    const m = matchRow(
      l,
      catalog,
      eligible.filter(r => +r.effective === +eligible[0].effective)
    );
    m.alternatives.sort((a, b) => Number(linked.has(b.id)) - Number(linked.has(a.id)));
    const choice = manual ? typed.items[i] : m;
    const item = catalog.find(v => v.id === choice.itemId);
    const base = item?.itemUnits.find(u => u.isBaseUnit);
    return {
      ...l,
      ...m,
      confirmed: manual ? typed.items[i].confirmed === true : !!(m.itemId && m.factor),
      propose: manual && typed.items[i].propose === true,
      itemId: item?.id ?? null,
      factor: base ? choice.factor : null,
      baseId: base?.unitId ?? null,
      base: base?.unit.nameAr ?? null,
      romName: item?.nameAr ?? null,
    };
  });
  const draft = {
    ...input,
    supplierId,
    items: matches,
    reason: typed.reason || null,
    history: typed.history || null,
  };
  const result = calculate(draft);
  if (
    supplier &&
    ((supplier.taxNumber && input.taxNumber && supplier.taxNumber !== input.taxNumber) ||
      (input.supplierCode && suppliers.some(s => s.id !== supplier.id && s.supplierCode === input.supplierCode)))
  )
    result.errors.push("supplierConflict");
  const revision = await tx.purchasePriceState.findUnique({ where: { id: 1 } });
  const prices =
    supplierId && revision
      ? await tx.purchasePriceSummary.findMany({
          where: {
            supplierId,
            historyRevision: revision.revision,
            itemId: { in: matches.flatMap(m => (m.itemId ? [m.itemId] : [])) },
          },
          select: {
            itemId: true,
            baseUnitId: true,
            lastCost: true,
            lastPurchasedOn: true,
            lastBaseQuantity: true,
          },
        })
      : [];
  const items = matches.map((m, i) => {
    const p = prices.find(x => x.itemId === m.itemId && x.baseUnitId === m.baseId);
    const c = result.lines[i];
    if (m.propose && m.barcode && catalog.some(x => x.id !== m.itemId && x.barcode === m.barcode))
      c.problems.push("conflict");
    if (m.itemId && !m.confirmed) c.problems.push("confirm");
    const item = catalog.find(v => v.id === m.itemId);
    const knownUnit =
      item?.itemUnits.filter(
        u => !!m.unit && [u.unit.code, u.unit.nameAr, u.unit.nameEn].map(norm).includes(norm(m.unit))
      ) ?? [];
    if (knownUnit.length === 1 && m.factor && !knownUnit[0].conversionFactorToBase.eq(m.factor) && !m.pack)
      c.problems.push("factor");
    const last = input.currency === "SAR" ? (p?.lastCost?.toFixed() ?? null) : null;
    return {
      ...m,
      linked: !!m.itemId && linked.has(m.itemId),
      calc: c,
      last,
      lastDate: p?.lastPurchasedOn?.toISOString().slice(0, 10),
      lastQuantity: p?.lastBaseQuantity?.toFixed(),
      change:
        last && c.price && Number(last) > 0 ? new D(c.price).minus(last).div(last).mul(100).toFixed(2) : null,
    };
  });
  return {
    ...draft,
    romSupplier: supplier?.supplierName ?? null,
    items,
    errors: result.errors,
    totals: result.totals,
    valid: !result.errors.length && items.every(l => !l.calc.problems.length),
  };
}
