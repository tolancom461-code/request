import { Prisma, type PrismaClient, type Item, type Supplier } from "@prisma/client";
import { aliasKey, norm, productName, productWords, sellerName, sellerWords, taxId, term } from "./invoice-keys.js";

type Tx = Prisma.TransactionClient;
type Seller = Pick<Supplier, "id" | "supplierName" | "supplierCode" | "taxNumber">;
type Product = Pick<Item, "id" | "nameAr" | "nameEn" | "nameUr">;
type Printed = { supplier: string | null; supplierCode: string | null; taxNumber: string | null };
const unique = <T>(values: T[]) => [...new Set(values)];
const active = { status: "active", deletedAt: null } as const;
const sellerFields = { id: true, supplierName: true, supplierCode: true, taxNumber: true } as const;
const productFields = { id: true, nameAr: true, nameEn: true, nameUr: true } as const;
const sellerKeys = (s: Printed) => [
  ...(s.supplier ? [aliasKey(s.supplier)] : []),
  ...(s.supplierCode ? [term("code", norm(s.supplierCode))] : []),
  ...(s.taxNumber ? [term("tax", taxId(s.taxNumber))] : []),
  ...sellerWords(s.supplier).map(w => term("word", w)),
];

export async function indexSellers(tx: Pick<Tx, "supplierSearchTerm">, rows: Seller[], replace = true) {
  if (!rows.length) return;
  if (replace) await tx.supplierSearchTerm.deleteMany({ where: { supplierId: { in: rows.map(r => r.id) } } });
  await tx.supplierSearchTerm.createMany({
    data: rows.flatMap(s => sellerKeys({ ...s, supplier: s.supplierName }).map(term => ({ supplierId: s.id, term }))),
    skipDuplicates: true,
  });
}

export async function indexProducts(tx: Pick<Tx, "itemSearchTerm">, rows: Product[], replace = true) {
  if (!rows.length) return;
  if (replace) await tx.itemSearchTerm.deleteMany({ where: { itemId: { in: rows.map(r => r.id) } } });
  const data = rows.flatMap(i => unique([i.nameAr, i.nameEn, i.nameUr].map(productName).filter((name, index) => index === 0 || !!name).flatMap(name =>
    [term("name", name), ...productWords(name).map(w => term("word", w))]
  )).map(term => ({ itemId: i.id, term })));
  for (let i = 0; i < data.length; i += 2000)
    await tx.itemSearchTerm.createMany({ data: data.slice(i, i + 2000), skipDuplicates: true });
}

export function learnedAlias(rule: { id: string; supplierId: string; source: Prisma.JsonValue }) {
  const name = (rule.source as Prisma.JsonObject)?.supplier;
  if (typeof name !== "string" || !sellerName(name)) throw Error("Invalid approved supplier name");
  return { ruleId: rule.id, supplierId: rule.supplierId, name, nameKey: aliasKey(name) };
}

export function matchTargets(invoiceId: string, version: number, name: string) {
  return unique([name, ...sellerParts(name)].map(aliasKey)).map(nameKey => ({ invoiceId, version, nameKey }));
}

export async function requestMatches(tx: Tx, nameKey: string, actor: string) {
  await tx.invoiceMatchTarget.updateMany({
    where: { nameKey }, data: { requestedBy: actor, requestedAt: new Date() },
  });
}

// One bounded pass over missing entries on startup, never a catalog read per invoice.
export async function prepareInvoiceSearch(db: PrismaClient) {
  const batch = 100;
  for (;;) {
    const n = await db.$transaction(async tx => {
      const sellers = await tx.supplier.findMany({ where: { searchTerms: { none: {} } },
        select: sellerFields, orderBy: { id: "asc" }, take: batch });
      const products = await tx.item.findMany({ where: { searchTerms: { none: {} } },
        select: productFields, orderBy: { id: "asc" }, take: batch });
      const rules = await tx.invoiceSupplierRule.findMany({ where: { status: "approved", alias: null },
        select: { id: true, supplierId: true, source: true }, orderBy: { id: "asc" }, take: batch });
      const open = await tx.invoice.findMany({
        where: { status: { in: ["draft", "attention"] }, supplierId: null, supplierName: { not: null },
          matchTargets: { none: {} } }, select: { id: true, version: true, supplierName: true },
        orderBy: { id: "asc" }, take: batch,
      });
      if (open.length) await tx.invoiceMatchTarget.createMany({
        data: open.flatMap(r => matchTargets(r.id, r.version, r.supplierName!)), skipDuplicates: true,
      });
      await indexSellers(tx, sellers, false);
      await indexProducts(tx, products, false);
      if (rules.length) await tx.supplierAlias.createMany({ data: rules.map(learnedAlias), skipDuplicates: true });
      return Math.max(sellers.length, products.length, rules.length, open.length);
    }, { timeout: 30000 });
    if (n < batch) break;
  }
}

export const liveAlias = { OR: [{ ruleId: null }, { rule: { status: "approved" } }] } satisfies Prisma.SupplierAliasWhereInput;
export function supplierSearch(q: string): Prisma.SupplierWhereInput {
  return { OR: [
    { supplierCode: { contains: q } }, { supplierName: { contains: q } }, { taxNumber: { contains: q } },
    { aliases: { some: { ...liveAlias, name: { contains: q } } } },
    { searchTerms: { some: { term: { in: [aliasKey(q), term("tax", taxId(q)), term("code", norm(q))] } } } },
    { aliases: { some: { ...liveAlias, nameKey: aliasKey(q) } } },
  ] };
}

// Only use a bilingual header when BOTH complete halves point at the same identity.
export function sellerParts(name: string | null) {
  const pieces = name?.split(/\s+\/\s+/u) ?? [];
  return pieces.length === 2 && pieces.every(p => sellerName(p)) &&
    pieces.some(p => /\p{Script=Arabic}/u.test(p)) && pieces.some(p => /[a-z]/i.test(p))
    ? pieces : [];
}
export async function sellerCandidates(tx: Tx, source: Printed, ids: string[]) {
  const terms = unique([...sellerKeys(source), ...sellerParts(source.supplier).map(aliasKey)]);
  return tx.supplier.findMany({
    where: { ...active, OR: [{ id: { in: unique(ids) } }, { searchTerms: { some: { term: { in: terms } } } }] },
    select: sellerFields,
  });
}

export async function aliasOwners(tx: Tx, source: Printed, date: string | null) {
  const names = [source.supplier!, ...sellerParts(source.supplier)];
  return tx.supplierAlias.findMany({
    where: { nameKey: { in: names.map(aliasKey) }, supplier: active,
      OR: [{ ruleId: null }, ...(date ? [{ rule: { status: "approved", effective: { lte: new Date(date) } } }] : [])] },
    select: { id: true, nameKey: true, supplierId: true, ruleId: true, rule: { select: { source: true } } },
    orderBy: { id: "asc" },
  });
}

// The limit applies ONLY to fuzzy suggestions. Never truncate identifiers or collision checks.
export async function productCandidates(tx: Tx, supplierId: string, lines: {
  names: string[]; barcode: string[]; code: string | null;
}[], known: string[]) {
  const names = unique(lines.flatMap(l => l.names).filter(Boolean).map(n => term("name", n)));
  const words = unique(lines.flatMap(l => productWords(l.names[0])).map(w => term("word", w)));
  const ids = new Set(known);
  for (let offset = 0; offset < words.length; offset += 500) {
    const hits = await tx.$queryRaw<{ itemId: string }[]>`
      SELECT DISTINCT ranked.item_id AS itemId FROM (
        SELECT t.item_id, ROW_NUMBER() OVER (PARTITION BY t.term
          ORDER BY (s.supplier_id IS NOT NULL) DESC, t.item_id) AS pos
        FROM item_search_terms t
        JOIN items i ON i.id = t.item_id AND i.status = 'active' AND i.deleted_at IS NULL
        LEFT JOIN item_suppliers s ON s.item_id = t.item_id AND s.supplier_id = ${supplierId}
        WHERE t.term IN (${Prisma.join(words.slice(offset, offset + 500))})
      ) ranked WHERE ranked.pos <= 16`;
    for (const h of hits) ids.add(h.itemId);
  }
  return tx.item.findMany({
    where: { ...active, OR: [
      { id: { in: [...ids] } },
      { sku: { in: unique(lines.flatMap(l => l.code ? [l.code] : [])) } },
      { barcode: { in: unique(lines.flatMap(l => l.barcode)) } },
      { searchTerms: { some: { term: { in: names } } } },
    ] },
    select: { ...productFields, sku: true, barcode: true,
      itemUnits: { where: { status: "active", unit: { status: "active" } },
        select: { unitId: true, isBaseUnit: true, conversionFactorToBase: true,
          unit: { select: { nameAr: true, nameEn: true, code: true } } } },
    },
  });
}
