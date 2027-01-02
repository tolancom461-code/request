import { buyerSettings, compactTax, separateBuyer } from "./invoice-buyer.js";
import { aliasKey } from "./invoice-keys.js";
import { aliasOwners, productCandidates, sellerCandidates, sellerParts } from "./invoice-search.js";
import { broadWords, digits, sellerName, taxId, sellerWords, productWords, productName, norm } from "./invoice-keys.js";
export { norm } from "./invoice-keys.js";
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
  buyerTaxNumber: text.optional(),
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
const legacyRaw = header.extend({ items: z.array(row).min(1).max(200) }).strict();
const signed = z
  .string()
  .regex(/^-?\d{1,12}(\.\d{1,6})?$/)
  .nullable();
const pageInfo = z
  .object({
    page: z.number().int().min(1).max(30),
    printedPageNumber: z.number().int().positive().max(9999).nullable(),
    printedTotalPages: z.number().int().positive().max(9999).nullable(),
    invoiceNumber: text,
  })
  .strict();
const currencyTotal = z.object({ currency: z.string().regex(/^[A-Z]{3}$/), total: signed }).strict();
const variant = z.object({
  schemaVersion: z.literal(3),
  pages: z.array(pageInfo).min(1).max(30),
  currencyTotals: z.array(currencyTotal).max(30),
  exchangeRate: dec,
  subtotalBeforeDiscount: signed,
  lineDiscountTotal: dec,
  invoiceDiscountPercent: dec,
  discountBasis: z.enum(["net", "gross"]).nullable(),
  lineTotalsBasis: z.enum(["beforeInvoiceDiscount", "afterInvoiceDiscount"]).nullable(),
  deliveryNet: signed,
  deliveryTax: signed,
  rounding: signed,
  paid: signed,
  balanceDue: signed,
});
const lineExtra = z.object({
  currency: text,
  continuedLine: z.boolean().nullable(),
  orderedQuantity: signed,
  deliveredQuantity: signed,
  freeQuantity: dec,
  listPrice: signed,
  priceBasis: z.enum(["beforeDiscount", "afterDiscount"]).nullable(),
  discountPercent: dec,
  freeLabel: text,
  lineType: z.enum(["purchase", "free", "return"]).nullable(),
  grossWeight: dec,
  netWeight: dec,
  weightUnit: text,
  additionalBarcodes: z.array(z.string().min(1).max(250)).max(30),
});
const amounts = { net: signed, tax: signed, total: signed };
const signedRow = row.extend({ ...amounts, price: signed, quantity: signed });
const v3Row = signedRow.extend(lineExtra.shape).strict();
export const rawV3 = header
  .omit({ discount: true, net: true, total: true })
  .extend({
    ...variant.shape,
    invoiceDiscount: dec,
    netAfterDiscount: signed,
    tax: signed,
    grandTotal: signed,
    items: z.array(v3Row).min(1).max(200),
  })
  .strict();
export const rawSchema = z.union([rawV3, legacyRaw]);
const uid = z.string().uuid().nullable();
const manualRow = signedRow
  .extend({
    ...lineExtra.partial().shape,
    itemId: uid,
    factor: dec,
    propose: z.boolean().optional(),
    historyPositions: z.array(z.number().int().positive()).max(200).optional(),
    historyNote: text.optional(),
    confirmed: z.boolean().optional(),
    freeConfirmed: z.boolean().optional(),
  })
  .strip();
export const draftSchema = header
  .extend({
    ...amounts,
    ...variant.partial().shape,
    supplierId: uid,
    proposeSupplier: z.boolean().optional(),
    reason: text,
    history: text,
    pagesConfirmed: z.boolean().optional(),
    items: z.array(manualRow).min(1).max(200),
  })
  .superRefine((v, ctx) => {
    if (
      v.schemaVersion === 3 &&
      (!variant.safeParse(v).success || v.items.some(l => !lineExtra.safeParse(l).success))
    )
      ctx.addIssue({ code: "custom", message: "Missing V3 fields" });
  });
type Row = z.infer<typeof signedRow> & Partial<z.infer<typeof lineExtra>>;
export type Raw = z.infer<typeof rawSchema>;
export type Draft = z.infer<typeof draftSchema>;
export function normalizeInvoice(value: Raw | Draft) {
  if (!("invoiceDiscount" in value)) return value;
  const { invoiceDiscount, netAfterDiscount, grandTotal, ...other } = value;
  return { ...other, discount: invoiceDiscount, net: netAfterDiscount, total: grandTotal };
}
export const ruleKey = (l: Row) =>
  digest(
    JSON.stringify(
      [l.name, l.code, l.barcode || l.additionalBarcodes?.[0] || null, l.brand, l.pack, l.unit].map(norm)
    )
  );

// Preserve the printed unit and persisted keys when searching for variants.
export function invoiceRuleLookup(line: Row) {
  const key = ruleKey(line);
  const unit = norm(line.unit);
  // Keep the exact stored key. Probe a bounded set of equivalent print formats
  // with the same supplier, identifiers, brand and pack, never another size.
  const equivalent = new Set<string>();
  if (unit && norm(line.name)) {
    const units = new Set([unit, digits(unit)]);
    const plain = digits(unit).replace(/^\(1\)\s*/, "");
    const group = unitGroups.find(g => g.includes(plain));
    if (group) for (const u of group) {
      units.add(u);
      units.add("(1)" + u);
    }
    const name = productName(line.name);
    for (const u of units) equivalent.add(ruleKey({ ...line, unit: u }));
    for (const n of [name, name.replaceAll("×", "*")])
      equivalent.add(ruleKey({ ...line, name: n }));
    equivalent.delete(key);
  }
  // A missing sales unit may only produce a suggestion. Never turn a printed
  // weight into a guessed piece count or use the hint as the billed unit.
  const hints = new Map<string, string>();
  if (!unit && norm(line.name)) for (const u of unitGroups.flat()) {
    hints.set(ruleKey({ ...line, unit: u }), u);
  }
  const outer = /^اونر\s*([1-9][0-9]{0,3})\s*حبة$/.exec(unit);
  if (!outer || !line.name?.trim()) return { key, equivalent, hints };
  return {
    key,
    equivalent,
    hints,
    alternate: ruleKey({ ...line, unit: unit.replace(/^اونر/, "اوتر") }),
    pieces: Number(outer[1]),
  };
}

type DatedRule = {
  status?: string;
  effective: Date;
  matchKey: string;
  itemId: string;
  baseUnitId: string;
  factor: Prisma.Decimal;
};

// The query restricts supplier and date, newest first. Include negative decisions.
export function applicableInvoiceRules(
  lookup: ReturnType<typeof invoiceRuleLookup>,
  rules: DatedRule[],
  catalog: CatalogItem[]
) {
  const exact = rules.filter(r => r.matchKey === lookup.key);
  if (exact.length) {
    const decided = exact.filter(r => !r.status || r.status === "approved" || r.status === "withdrawn");
    return decided.filter(r => r.status !== "withdrawn" && +r.effective === +decided[0].effective);
  }
  const variants = rules.filter(r => lookup.equivalent.has(r.matchKey));
  if (variants.length) {
    if (variants.some(r => r.status && r.status !== "approved")) return [];
    // matchRow withholds conflicting ids, base units or factors.
    return variants;
  }
  if (!lookup.alternate || !lookup.pieces) return [];
  const alternatives = rules.filter(r => r.matchKey === lookup.alternate);
  const latest = alternatives.filter(r => +r.effective === +alternatives[0].effective);
  if (latest.length !== 1 || (latest[0].status && latest[0].status !== "approved") ||
      !latest[0].factor.eq(lookup.pieces)) return [];
  const rule = latest[0];
  const item = catalog.find(i => i.id === rule.itemId);
  return item?.itemUnits.some(u =>
    u.isBaseUnit && u.unitId === rule.baseUnitId && unitKey(u.unit.nameAr) === "حبة"
  ) ? latest : [];
}

export function emptyRaw(): z.infer<typeof legacyRaw> {
  return legacyRaw.parse({
    ...Object.fromEntries(Object.keys(header.shape).map(k => [k, null])),
    items: [Object.fromEntries(Object.keys(row.shape).map(k => [k, null]))],
  });
}
export function emptyV3(count = 1): z.infer<typeof rawV3> {
  const blank = (shape: z.ZodRawShape) =>
    Object.fromEntries(Object.entries(shape).map(([k, t]) => [k, t instanceof z.ZodArray ? [] : null]));
  return rawV3.parse({
    ...blank(rawV3.shape),
    schemaVersion: 3,
    pages: Array.from({ length: count }, (_, i) => ({ ...blank(pageInfo.shape), page: i + 1 })),
    items: [blank(v3Row.shape)],
  });
}
// Use the same field list for the extraction contract and strict server validation.
export function outputSchema(version: 2 | 3 = 3) {
  function describe(s: z.ZodTypeAny): Record<string, unknown> {
    if (s instanceof z.ZodObject) {
      const shape: z.ZodRawShape = s.shape;
      return {
        type: "object",
        additionalProperties: false,
        required: Object.keys(shape),
        properties: Object.fromEntries(Object.entries(shape).map(([key, v]) => [key, describe(v)])),
      };
    }
    if (s instanceof z.ZodOptional) return describe(s.unwrap());
    if (s instanceof z.ZodNullable) return { anyOf: [describe(s.unwrap()), { type: "null" }] };
    if (s instanceof z.ZodArray) return { type: "array", items: describe(s.element) };
    if (s instanceof z.ZodLiteral) return { type: "integer", enum: [s.value] };
    if (s instanceof z.ZodEnum) return { type: "string", enum: s.options };
    if (s instanceof z.ZodNumber) return { type: s.isInt ? "integer" : "number" };
    return { type: s instanceof z.ZodBoolean ? "boolean" : "string" };
  }
  return describe(version === 3 ? rawV3 : legacyRaw);
}
export function checkPages(d: Draft, count: number) {
  if (d.schemaVersion !== 3) return [];
  const pages = d.pages ?? [];
  if (
    pages.length !== count ||
    pages.some(
      (p, i) =>
        p.page !== i + 1 ||
        (p.printedPageNumber != null && p.printedPageNumber !== p.page) ||
        (p.printedTotalPages != null && p.printedTotalPages !== count) ||
        (p.invoiceNumber && norm(p.invoiceNumber) !== norm(d.reference))
    )
  )
    return ["pageMismatch"];
  if (d.items.some(l => !l.page || l.page > count || (l.continuedLine && l.page === 1))) return ["pageMismatch"];
  return !d.pagesConfirmed && pages.some(p => p.printedPageNumber == null || p.printedTotalPages == null)
    ? ["pageUnknown"]
    : [];
}

export function calculate(d: Draft, pageCount = d.pages?.length ?? 1) {
  const errors = checkPages(d, pageCount);
  if (!d.supplierId || !d.reference?.trim() || !d.date || !d.supplier?.trim()) errors.push("header");
  const foreign =
    d.currency !== "SAR" ||
    d.items.some(l => l.currency != null && l.currency !== "SAR") ||
    !!d.currencyTotals?.some(v => v.currency !== "SAR");
  if (foreign) errors.push("currency");
  const val = (n?: string | null) => new D(n ?? 0);
  const zero = val("0");
  const bad = (key: string) => errors.push(key);
  const discountFor = (
    base: Prisma.Decimal,
    amount: string | null,
    pct: string | null | undefined,
    flag: () => void
  ) => {
    const calculated = base.mul(val(pct)).div(100).toDP(2);
    if (
      (amount == null && pct == null) ||
      val(pct).gt(100) ||
      (pct != null && amount != null && !calculated.eq(amount))
    )
      flag();
    return amount != null ? val(amount) : calculated;
  };
  const v3 = d.schemaVersion === 3;
  const rows = d.items.map(l => {
    const problems: string[] = [];
    const q = val(l.quantity),
      price = val(l.price),
      raw = q.mul(price).toDP(2);
    const returned =
      l.lineType === "return" ||
      q.lt(0) ||
      price.lt(0) ||
      [l.net, l.total, l.tax, l.deliveredQuantity, l.orderedQuantity, l.listPrice].some(x => val(x).lt(0));
    if (returned) problems.push("returnLine");
    if (!l.name?.trim() || !l.itemId) problems.push("item");
    if (!l.unit?.trim() || !val(l.factor).gt(0)) problems.push("unit");
    if (!q.gt(0)) problems.push(val(l.total).gt(0) ? "quantityCheck" : "amount");
    if (l.price === null) problems.push("amount");
    // Detect a shifted column only with contradictory evidence. A discount can legitimately equal net.
    const discountColumn =
      v3 &&
      !returned &&
      l.discount != null &&
      val(l.discount).gt(0) &&
      l.net != null &&
      val(l.discount).eq(l.net) &&
      ((d.lineDiscountTotal != null && val(l.discount).gt(d.lineDiscountTotal)) ||
        (!l.priceBasis && raw.lt(l.discount)));
    if (discountColumn) problems.push("discountColumn");
    const hintAllowed =
      v3 &&
      !foreign &&
      !returned &&
      l.lineType !== "free" &&
      !l.freeLabel &&
      !val(l.freeQuantity).gt(0) &&
      q.isZero() &&
      price.gt(0) &&
      l.included !== false &&
      (discountColumn || (l.discount != null && val(l.discount).isZero())) &&
      val(l.discountPercent).isZero() &&
      d.discount != null &&
      val(d.discount).isZero() &&
      val(d.invoiceDiscountPercent).isZero() &&
      l.net != null &&
      l.tax != null &&
      l.total != null &&
      val(l.total).gt(0) &&
      val(l.net).add(l.tax).eq(l.total);
    // A possible interpretation only, never used as the billed quantity or to calculate totals.
    const hint = hintAllowed ? val(l.total).div(price).toDP(6) : null;
    const quantityHint = hint?.gt(0) && hint.mul(price).toDP(2).eq(l.total!) ? hint.toFixed() : null;
    if (l.taxRate == null || val(l.taxRate).gt(100) || l.included === null) problems.push("tax");
    if (l.currency != null && l.currency !== d.currency) problems.push("currency");
    const after = l.priceBasis === "afterDiscount";
    const hasDiscount = val(l.discount).gt(0) || val(l.discountPercent).gt(0);
    if (v3 && hasDiscount && !l.priceBasis) problems.push("priceBasis");
    const list = l.listPrice != null ? q.mul(l.listPrice).toDP(2) : null;
    if (after && list == null && l.discountPercent != null && hasDiscount) problems.push("priceBasis");
    const before = after ? (list ?? raw.add(val(l.discount))) : raw;
    const discount = discountFor(before, l.discount, l.discountPercent, () => problems.push("discount"));
    const amount = after ? raw : before.minus(discount);
    if (amount.lt(0) || (after && !before.minus(discount).eq(raw))) problems.push("amount");
    const free = !returned && q.gt(0) && l.price !== null && amount.eq(0);
    const bonus = val(l.freeQuantity);
    if (v3) {
      if ((free || bonus.gt(0)) && !l.freeConfirmed) problems.push("freeReview");
      if (((l.lineType === "free" || l.freeLabel?.trim()) && !free && !bonus.gt(0)) || (free && bonus.gt(0)))
        problems.push("freeConflict");
      if (l.deliveredQuantity != null && !q.add(bonus).eq(l.deliveredQuantity)) problems.push("deliveryMismatch");
      if (l.netWeight != null && l.grossWeight != null && val(l.netWeight).gt(l.grossWeight))
        problems.push("weightMismatch");
    }
    const rate = val(l.taxRate).div(100);
    const split = (value: Prisma.Decimal, incl: boolean) => {
      const n = incl ? value.div(rate.add(1)).toDP(2) : value;
      const t = incl ? value.minus(n) : n.mul(rate).toDP(2);
      return { net: n, tax: t, total: n.add(t) };
    };
    const initial = split(amount, !!l.included);
    const basis = d.discountBasis === "gross" ? initial.total : d.discountBasis === "net" ? initial.net : amount;
    return {
      before,
      beforeNet: split(before, !!l.included).net,
      discount,
      basis,
      split,
      initial,
      returned,
      free,
      problems,
      bonus,
      quantityHint,
    };
  });
  const sum = (field: "before" | "beforeNet" | "discount" | "basis") =>
    rows.reduce((a, r) => a.add(r[field]), zero);
  // Unknown monetary inputs must not create fictitious discounts, tax or a negative invoice.
  const invalidLine = rows.some(r =>
    r.problems.some(k =>
      ["quantityCheck", "amount", "tax", "discount", "discountColumn", "priceBasis"].includes(k)
    )
  );
  const blocked = foreign || invalidLine || rows.some(r => r.returned);
  const base = blocked ? zero : sum("basis");
  if (!blocked) {
    if (
      d.subtotalBeforeDiscount != null &&
      !sum("before").eq(d.subtotalBeforeDiscount) &&
      !(v3 && d.items.some(l => l.included) && sum("beforeNet").eq(d.subtotalBeforeDiscount))
    )
      bad("subtotalBeforeDiscount");
    if (d.lineDiscountTotal != null && !sum("discount").eq(d.lineDiscountTotal)) bad("lineDiscountTotal");
  }
  const discount = blocked
    ? zero
    : discountFor(base, d.discount, d.invoiceDiscountPercent, () => bad("discount"));
  if (discount.gt(base)) bad("discount");
  if (v3 && discount.gt(0) && !d.discountBasis) bad("discountBasis");
  if (
    v3 &&
    discount.gt(0) &&
    !d.lineTotalsBasis &&
    d.items.some(l => [l.net, l.tax, l.total].some(x => x != null))
  )
    bad("lineTotalsBasis");

  let share = zero,
    cumulative = zero,
    net = val(d.deliveryNet),
    tax = val(d.deliveryTax);
  if (net.lt(0) || tax.lt(0) || (d.deliveryNet == null) !== (d.deliveryTax == null)) bad("deliveryCharge");
  const withhold =
    blocked ||
    errors.some(k =>
      ["discount", "discountBasis", "lineTotalsBasis", "deliveryCharge", "lineDiscountTotal"].includes(k)
    );
  const lines = rows.map((r, i) => {
    const l = d.items[i];
    if (!withhold) cumulative = cumulative.add(r.basis);
    const target = base.gt(0) ? discount.mul(cumulative).div(base).toDP(2) : zero;
    const allocated = target.minus(share);
    share = target;
    const actual = allocated.isZero()
      ? r.initial
      : r.split(r.basis.minus(allocated), d.discountBasis ? d.discountBasis === "gross" : !!l.included);
    if (!withhold) {
      net = net.add(actual.net);
      tax = tax.add(actual.tax);
    }
    const printed = d.lineTotalsBasis === "beforeInvoiceDiscount" ? r.initial : actual;
    if (!withhold && (["net", "tax", "total"] as const).some(k => l[k] != null && !printed[k].eq(l[k]!)))
      r.problems.push("lineTotal");
    // Missing VAT/discount fields can suppress the normal totals check. Even
    // without those fields a positive net cannot exceed both price bases.
    const extension = val(l.price).mul(val(l.quantity)).toDP(2);
    const shortExtension = v3 && withhold && !foreign && !r.returned && !r.free &&
      val(l.quantity).gt(0) && val(l.price).gt(0) && l.net != null && extension.add("0.01").lt(l.net);
    if (shortExtension) r.problems.push("priceQuantityMismatch");
    const qty = val(l.quantity).add(r.bonus).mul(val(l.factor));
    return {
      problems: [...new Set(r.problems)],
      quantityHint: r.quantityHint,
      ...(shortExtension ? { extension: extension.toFixed(2) } : {}),
      quantity: qty.toFixed(),
      free: r.free,
      returned: r.returned,
      invoiceShare: withhold ? null : allocated.toFixed(2),
      price:
        qty.gt(0) && !withhold && !r.problems.includes("lineTotal")
          ? actual.net.div(qty).toDP(6).toFixed()
          : null,
      net: withhold ? null : actual.net.toFixed(2),
      tax: withhold ? null : actual.tax.toFixed(2),
      total: withhold ? null : actual.total.toFixed(2),
    };
  });
  const total = net.add(tax).add(val(d.rounding));
  if (!withhold) {
    if (total.lt(0)) bad("rounding");
    if (d.paid != null && d.balanceDue != null && !val(d.paid).add(d.balanceDue).eq(total))
      bad("paymentMismatch");
    if (d.currencyTotals?.some(v => v.total == null || !total.eq(v.total))) bad("currencyTotals");
    if (d.net == null || !net.eq(d.net)) bad("net");
    if (d.tax == null || !tax.eq(d.tax)) bad("tax");
    if (d.total == null || !total.eq(d.total)) bad("total");
  }
  const totals =
    withhold || total.lt(0)
      ? { net: null, tax: null, total: null, invoiceDiscount: null }
      : {
          net: net.toFixed(2),
          tax: tax.toFixed(2),
          total: total.toFixed(2),
          invoiceDiscount: discount.toFixed(2),
        };
  return { errors: [...new Set(errors)], lines, totals };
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
type InvoiceSupplier = { id: string; supplierName: string; supplierCode: string; taxNumber: string | null };
type SellerSource = Pick<Draft, "supplier" | "taxNumber" | "supplierCode">;
export const supplierRuleKey = (s: SellerSource) =>
  digest(JSON.stringify([sellerName(s.supplier), taxId(s.taxNumber), norm(s.supplierCode)]));

// An alias never supersedes a different current owner of any printed identifier.
export function safeAlias(source: SellerSource, suppliers: InvoiceSupplier[], id: string) {
  const name = sellerName(source.supplier);
  if (!name || suppliers.some(s => s.id !== id && sellerName(s.supplierName) === name)) return false;
  const selected = matchSupplier(source, suppliers, id);
  return !!selected.supplier && !selected.supplierConflict;
}
export function suggestSuppliers(
  source: Pick<Draft, "supplier" | "taxNumber" | "supplierCode">,
  suppliers: InvoiceSupplier[]
) {
  const words = sellerWords(source.supplier),
    tax = taxId(source.taxNumber);
  if (!words.length) return [];
  const candidates = suppliers.map(s => ({ s, words: sellerWords(s.supplierName) }));
  const counts = new Map<string, number>();
  for (const c of candidates) for (const w of c.words) counts.set(w, (counts.get(w) ?? 0) + 1);
  return candidates
    .flatMap(({ s, words: other }) => {
      if (tax && taxId(s.taxNumber) && tax !== taxId(s.taxNumber)) return [];
      const common = words.filter(w => other.includes(w));
      if (common.length < 2 && !(common.length === 1 && common[0].length >= 4 && counts.get(common[0]) === 1))
        return [];
      return [
        {
          id: s.id,
          supplierName: s.supplierName,
          supplierCode: s.supplierCode,
          score: common.length / (words.length + other.length),
        },
      ];
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 3)
    .map(({ id, supplierName, supplierCode }) => ({ id, supplierName, supplierCode }));
}
export function matchSupplier(
  source: Pick<Draft, "supplier" | "supplierCode" | "taxNumber">,
  suppliers: InvoiceSupplier[],
  selectedId: string | null = null
) {
  const name = sellerName(source.supplier),
    tax = taxId(source.taxNumber),
    code = norm(source.supplierCode);
  const candidates = suppliers.filter(
    s =>
      (name && sellerName(s.supplierName) === name) ||
      (tax && taxId(s.taxNumber) === tax) ||
      (code && norm(s.supplierCode) === code)
  );
  const candidate = selectedId
    ? suppliers.find(s => s.id === selectedId)
    : candidates.length === 1
      ? candidates[0]
      : undefined;
  const conflict =
    !!candidate &&
    (!!(tax && taxId(candidate.taxNumber) && taxId(candidate.taxNumber) !== tax) ||
      !!(code && norm(candidate.supplierCode) !== code && !selectedId) ||
      suppliers.some(
        s =>
          s.id !== candidate.id &&
          ((code && norm(s.supplierCode) === code) || (tax && taxId(s.taxNumber) === tax))
      ));
  // An empty tax number in ROM does not contradict a unique exact seller name.
  const unverifiedTax = !!(
    candidate &&
    tax &&
    !taxId(candidate.taxNumber) &&
    sellerName(candidate.supplierName) !== name &&
    !selectedId
  );
  return {
    supplier: !selectedId && (conflict || unverifiedTax) ? undefined : candidate,
    supplierConflict: conflict || unverifiedTax || (!selectedId && candidates.length > 1),
  };
}

export function taxDifference(source: SellerSource, suppliers: InvoiceSupplier[]) {
  const tax = compactTax(source.taxNumber);
  if (!/^\d{15}$/.test(tax)) return null;
  const words = sellerWords(source.supplier);
  const possible = suppliers.flatMap(s => {
    const other = compactTax(s.taxNumber);
    if (!/^\d{15}$/.test(other) || !sellerWords(s.supplierName).some(w => words.includes(w))) return [];
    const diff = [...tax].flatMap((c, i) => c !== other[i] ? [i + 1] : []);
    return diff.length === 1 ? [{ position: diff[0], name: s.supplierName }] : [];
  });
  return possible.length === 1 ? possible[0] : null;
}

const descriptors = new Set(["احمر", "حمراء", "اخضر", "خضراء", "اسود", "سوداء", "ابيض", "بيضاء",
  "اصفر", "صفراء", "طازج", "طازجه", "مغلف", "كبير", "صغير", "بلاستيك", "ورقي", "red", "black", "white"]);
function wordScore(words: string[], names: string[]) {
  if (!words.length) return 0;
  const matches = words.filter(w => names.includes(w));
  if (words.some(w => !descriptors.has(w)) && matches.every(w => descriptors.has(w))) return 0;
  if (words.some(w => !broadWords.has(w)) && !matches.some(w => !broadWords.has(w))) return 0;
  return (matches.length * 40) / words.length;
}
const unitGroups = [
  ["كيلوجرام", "كيلوغرام", "كيلو", "كجم", "كج", "كغ", "kg", "kilogram"],
  ["جرام", "غرام", "جم", "g", "gm", "gram"],
  ["كرتون", "كرتونة", "ctn", "carton"],
  ["لتر", "ltr", "liter", "litre"],
  ["ملليلتر", "مل", "ml", "milliliter"],
  ["قطعة", "قطعه", "pcs", "pc", "piece"],
  ["حبة", "حبه", "each", "ea"],
];
function unitKey(s: string | null) {
  const plain = digits(norm(s)).replace(/^\(1\)\s*/, "");
  return unitGroups.find(group => group.includes(plain))?.[0] ?? plain;
}
function matchingUnits(item: CatalogItem, unit: string | null) {
  const key = unitKey(unit);
  return !key
    ? []
    : item.itemUnits.filter(u => [u.unit.code, u.unit.nameAr, u.unit.nameEn].some(v => unitKey(v) === key));
}
function sizes(s: string) {
  return s.match(/\d+(?:\.\d+)?/g) ?? [];
}
function indexCatalog(items: CatalogItem[]) {
  return items.map(i => {
    const names = [i.nameAr, i.nameEn, i.nameUr].map(productName).filter(Boolean);
    return { i, names, words: [...new Set(names.flatMap(productWords))], numbers: names.flatMap(sizes) };
  });
}
function weightNames(l: Row) {
  const name = productName(l.name), words = productWords(name), numbers = sizes(name);
  const kg = unitKey(l.unit) === "كيلوجرام" && !l.pack && !l.brand && !numbers.length;
  const stem = kg ? name.replace(/\s+(?:بالكيلو|كيلو|كجم|كيلوجرام)$/u, "") : "";
  return new Set(stem && words.length ? [stem + " بالكيلو", stem + " 1 كيلو", stem + " 1 كجم"] : []);
}
export function matchRow(
  l: Row,
  items: CatalogItem[],
  learned: { itemId: string; baseUnitId: string; factor: Prisma.Decimal }[],
  linked: ReadonlySet<string> = new Set(),
  index = indexCatalog(items),
  purchased: ReadonlySet<string> = new Set()
) {
  const unique = [
    ...new Map(learned.map(r => [JSON.stringify([r.itemId, r.baseUnitId, r.factor.toFixed()]), r])).values(),
  ];
  const known = unique.filter(r =>
    items.some(i => i.id === r.itemId && i.itemUnits.some(u => u.isBaseUnit && u.unitId === r.baseUnitId))
  );
  const name = productName(l.name),
    words = productWords(name),
    numbers = sizes(name);
  const kgNames = weightNames(l);
  const ranked = index
    .map(({ i, names, words: tokens, numbers: catalogNumbers }) => {
      const exact = words.length > 0 && names.includes(name);
      const kgName = kgNames.size > 0 && names.some(v => kgNames.has(v));
      const weighed = kgName && linked.has(i.id) && matchingUnits(i, l.unit).length === 1;
      const barcode = !!l.barcode && l.barcode === i.barcode;
      const memory = known.find(r => r.itemId === i.id);
      const byCode = !!l.code && l.code === i.sku;
      let score = memory
        ? 100
        : barcode
          ? 90
          : exact
            ? 80
            : weighed
              ? 75
              : byCode
                ? 65
                : wordScore(words, tokens);
      if (score > 0 && score <= 40) {
        if (numbers.length && catalogNumbers.length)
          score += numbers.every(n => catalogNumbers.includes(n)) ? 10 : -Math.min(10, score / 2);
        if (purchased.has(i.id)) score += 9;
        else if (linked.has(i.id)) score += 6;
        if (matchingUnits(i, l.unit).length === 1) score += 3;
      }
      return { i, score, barcode, memory, exact, weighed, kgName, byCode };
    })
    .filter(v => v.score)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(purchased.has(b.i.id)) - Number(purchased.has(a.i.id)) ||
        Number(linked.has(b.i.id)) - Number(linked.has(a.i.id)) ||
        a.i.sku.localeCompare(b.i.sku)
    );
  const best = ranked[0];
  const unsafe =
    !best ||
    best.score === ranked[1]?.score ||
    known.length !== unique.length ||
    known.length > 1 ||
    (!!l.barcode && !best.barcode && !best.memory) ||
    ranked.slice(1).some(x => x.barcode || x.exact || x.kgName || x.byCode) ||
    (!!best.memory && !!l.barcode && !!best.i.barcode && !best.barcode) ||
    (!best.memory &&
      !!(l.pack || l.brand) &&
      ![l.pack, l.brand].every(p => !p || (" " + norm(best.i.nameAr) + " ").includes(" " + norm(p) + " ")));
  const auto = !unsafe && best.score >= 75;
  const units = best ? matchingUnits(best.i, l.unit) : [];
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
            : best.exact || best.weighed
              ? "name"
              : "similar",
    alternatives: ranked.slice(0, 4).map(({ i }) => ({
      id: i.id,
      name: i.nameAr,
      sku: i.sku,
      purchased: purchased.has(i.id),
      linked: linked.has(i.id),
      units: i.itemUnits.map(u => ({
        unit: { nameAr: u.unit.nameAr },
        isBaseUnit: u.isBaseUnit,
        conversionFactorToBase: u.conversionFactorToBase.toFixed(),
      })),
    })),
  };
}

// Only exact, approved spellings can decide identity. Similarities remain suggestions.
export function resolveSupplier(
  source: SellerSource, suppliers: InvoiceSupplier[],
  aliases: Awaited<ReturnType<typeof aliasOwners>>, selectedId: string | null
) {
  const direct = matchSupplier(source, suppliers, selectedId);
  const none = { supplierRuleId: null, supplierAliasId: null };
  const conflict = { ...none, supplier: undefined, supplierConflict: true };
  if (!source.supplier || !aliases.length) return { ...direct, ...none };
  const key = aliasKey(source.supplier);
  const exact = aliases.filter(a => a.nameKey === key);
  const parts = sellerParts(source.supplier);
  const evidence = exact.length ? exact : aliases;
  const owners = new Set(evidence.map(a => a.supplierId));
  if (parts.length) {
    for (const part of parts) {
      const official = suppliers.filter(s => sellerName(s.supplierName) === sellerName(part));
      for (const s of official) owners.add(s.id);
      const approved = aliases.filter(a => a.nameKey === aliasKey(part));
      for (const a of approved) owners.add(a.supplierId);
      if (!exact.length && !official.length && !approved.length) return conflict;
    }
  }
  const id = evidence[0].supplierId;
  if (owners.size !== 1 || !safeAlias(source, suppliers, id)) return conflict;
  if (selectedId && selectedId !== id) return { ...direct, ...none };
  const supplier = suppliers.find(s => s.id === id)!;
  const tax = taxId(source.taxNumber), code = norm(source.supplierCode);
  const usable = evidence.filter(a => {
    const original = a.rule?.source as SellerSource | undefined;
    const ruleTax = taxId(original?.taxNumber ?? null);
    const ruleCode = norm(original?.supplierCode ?? null);
    return !(tax && ruleTax && tax !== ruleTax) &&
      !(code && code !== norm(supplier.supplierCode) && code !== ruleCode);
  });
  if (!usable.length || (!exact.length && parts.some(p =>
    !usable.some(a => a.nameKey === aliasKey(p)) && sellerName(p) !== sellerName(supplier.supplierName)
  ))) return conflict;
  const chosen = usable.find(a => a.rule && supplierRuleKey(a.rule.source as SellerSource) === supplierRuleKey(source))
    ?? usable.find(a => a.ruleId) ?? usable[0];
  return { supplier, supplierConflict: false, supplierRuleId: chosen.ruleId, supplierAliasId: chosen.id };
}

export async function processInvoice(
  tx: Prisma.TransactionClient,
  source: Raw | Draft,
  manual: boolean,
  pageCount: number,
  buyerAtRead?: string | null
) {
  const { taxNumber: buyer } = await buyerSettings(tx);
  const input: Omit<Draft, "items" | "supplierId" | "history" | "reason"> & { items: Row[] } =
    separateBuyer(normalizeInvoice(source), buyer, buyerAtRead);
  const typed = input as Draft;
  const selectedId = manual ? typed.supplierId : null;
  const owners = sellerName(input.supplier)
    ? (await aliasOwners(tx, input, input.date)).filter(a => {
        const tax = (a.rule?.source as Prisma.JsonObject | undefined)?.taxNumber;
        return typeof tax !== "string" || !buyer || compactTax(tax) !== buyer;
      })
    : [];
  const suppliers = await sellerCandidates(tx, input, [...(selectedId ? [selectedId] : []), ...owners.map(a => a.supplierId)]);
  for (const s of suppliers) if (buyer && compactTax(s.taxNumber) === buyer) s.taxNumber = null;
  const decision = resolveSupplier(input, suppliers, owners, selectedId);
  const { supplier, supplierConflict, supplierRuleId, supplierAliasId } = decision;
  const supplierId = supplierConflict ? null : (supplier?.id ?? null);
  const lookups = input.items.map(invoiceRuleLookup);
  const rules =
    supplierId && input.date
      ? await tx.invoiceRule.findMany({
          where: {
            supplierId,
            effective: { lte: new Date(input.date) },
            matchKey: { in: [...new Set(lookups.flatMap(l => [l.key, ...l.equivalent, ...l.hints.keys(),
              ...(l.alternate ? [l.alternate] : [])]))] },
          },
          select: { itemId: true, baseUnitId: true, factor: true, matchKey: true, status: true, effective: true },
          orderBy: { effective: "desc" },
        })
      : [];
  const catalog = supplierId ? await productCandidates(tx, supplierId, input.items.map(l => ({
    names: [productName(l.name), ...weightNames(l)],
    code: l.code,
    barcode: [...(l.barcode ? [l.barcode] : []), ...(l.additionalBarcodes ?? [])],
  })), [...rules.filter(r => r.status === "approved").map(r => r.itemId),
    ...(manual ? typed.items.flatMap(l => l.itemId ? [l.itemId] : []) : [])]) : [];
  const candidates = catalog.map(i => i.id);
  const links = supplierId
    ? await tx.itemSupplier.findMany({ where: { supplierId, itemId: { in: candidates } }, select: { itemId: true } })
    : [];
  const linked = new Set(links.map(x => x.itemId));
  const revision = supplierId ? await tx.purchasePriceState.findUnique({ where: { id: 1 } }) : null;
  const prices =
    supplierId && revision
      ? await tx.purchasePriceSummary.findMany({
          where: { supplierId, itemId: { in: candidates }, historyRevision: revision.revision, purchaseCount: { gt: 0 } },
          select: {
            itemId: true,
            baseUnitId: true,
            lastCost: true,
            lastPurchasedOn: true,
            lastBaseQuantity: true,
          },
        })
      : [];
  const purchased = new Set(prices.map(x => x.itemId));
  const index = indexCatalog(catalog);
  const matches = input.items.map((l, i) => {
    const eligible = applicableInvoiceRules(lookups[i], rules, catalog);
    const extra = (l as Row).additionalBarcodes ?? [];
    const codes = [...new Set([l.barcode, ...extra].filter((v): v is string => !!v))];
    const row = codes.length === 1 && !l.barcode ? { ...l, barcode: codes[0] } : l;
    const m = matchRow(row, catalog, eligible, linked, index, purchased);
    const hints = lookups[i].hints;
    const possible = hints.size ? rules.filter(r => hints.has(r.matchKey)) : [];
    const hint = possible.length === 1 && possible[0].status === "approved" ? possible[0] : null;
    const hintItem = hint && catalog.find(c => c.id === hint.itemId &&
      c.itemUnits.some(u => u.isBaseUnit && u.unitId === hint.baseUnitId));
    const unitSuggestion = hint && hintItem && codes.length <= 1 &&
      (!typed.items[i].itemId || typed.items[i].itemId === hint.itemId) &&
      matchRow(row, catalog, [hint], linked, index, purchased).itemId === hint.itemId
      ? { unit: hints.get(hint.matchKey), itemId: hint.itemId, name: hintItem.nameAr, sku: hintItem.sku,
          factor: hint.factor.toFixed(), base: hintItem.itemUnits.find(u => u.isBaseUnit)!.unit.nameAr }
      : null;
    if (codes.length > 1) {
      m.itemId = null;
      m.factor = null;
      m.evidence = "conflict";
    }
    const useManual = manual && !!typed.items[i].itemId;
    const choice = useManual ? typed.items[i] : m;
    const item = catalog.find(v => v.id === choice.itemId);
    const base = item?.itemUnits.find(u => u.isBaseUnit);
    return {
      ...l,
      ...m,
      unitSuggestion,
      evidence: useManual && (choice.itemId !== m.itemId || choice.factor !== m.factor)
        ? "savedChoice" : m.evidence,
      confirmed: !!item && (useManual ? typed.items[i].confirmed === true : !!m.factor),
      propose: manual && typed.items[i].propose === true,
      historyPositions: manual ? (typed.items[i].historyPositions ?? []) : [],
      historyNote: manual ? typed.items[i].historyNote?.trim() || null : null,
      itemId: item?.id ?? null,
      factor: base ? choice.factor : null,
      baseId: base?.unitId ?? null,
      base: base?.unit.nameAr ?? null,
      romName: item?.nameAr ?? null,
      sku: item?.sku ?? null,
      purchased: !!item && purchased.has(item.id),
    };
  });
  const draft = {
    ...input,
    supplierId,
    items: matches,
    reason: typed.reason || null,
    history: typed.history || null,
    proposeSupplier: manual && typed.proposeSupplier === true,
    supplierRuleId,
    supplierAliasId,
    matchingVersion: 2,
  };
  const result = calculate(draft, pageCount);
  const canLearnSupplier = !!supplierId && safeAlias(input, suppliers, supplierId) &&
    owners.every(a => a.supplierId === supplierId) &&
    sellerParts(input.supplier).every(part => !suppliers.some(s =>
      s.id !== supplierId && sellerName(s.supplierName) === sellerName(part)));
  if (supplierConflict) result.errors.push("supplierConflict");
  if (draft.proposeSupplier && (!supplierId || !safeAlias(input, suppliers, supplierId)))
    result.errors.push("aliasConflict");
  const items = matches.map((m, i) => {
    const p = prices.find(x => x.itemId === m.itemId && x.baseUnitId === m.baseId);
    const c = result.lines[i];
    const codes = new Set([m.barcode, ...((m as Row).additionalBarcodes ?? [])].filter(Boolean));
    if (
      m.propose &&
      (codes.size > 1 || catalog.some(x => x.id !== m.itemId && x.barcode && codes.has(x.barcode)))
    )
      c.problems.push("conflict");
    if (m.itemId && !m.confirmed) c.problems.push("confirm");
    const item = catalog.find(v => v.id === m.itemId);
    const canLearnItem = codes.size <= 1 &&
      (!item?.barcode || !codes.size || codes.has(item.barcode)) &&
      !catalog.some(x => x.id !== m.itemId && ((x.barcode && codes.has(x.barcode)) || (m.code && m.code === x.sku)));
    const knownUnit = item ? matchingUnits(item, m.unit) : [];
    if (knownUnit.length === 1 && m.factor && !knownUnit[0].conversionFactorToBase.eq(m.factor) && !m.pack)
      c.problems.push("factor");
    const last = result.totals.total !== null && !c.free ? (p?.lastCost?.toFixed() ?? null) : null;
    return {
      ...m,
      canLearnItem,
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
    canLearnSupplier,
    taxDifference: supplierId ? null : taxDifference(input, suppliers),
    romSupplier: supplierId ? (supplier?.supplierName ?? null) : null,
    romSupplierCode: supplierId ? (supplier?.supplierCode ?? null) : null,
    supplierAlternatives: supplier || supplierConflict ? [] : suggestSuppliers(input, suppliers),
    items,
    errors: result.errors,
    totals: result.totals,
    valid: !result.errors.length && items.every(l => !l.calc.problems.length),
  };
}
