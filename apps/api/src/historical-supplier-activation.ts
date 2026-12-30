import { recordCatalog } from "./catalog-changes.js";
import { buyerSettings, compactTax } from "./invoice-buyer.js";
import { indexProducts, indexSellers } from "./invoice-search.js";
import { invalidatePurchaseHistory } from "./purchase-price-summaries.js";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { buildHistoricalRelationships, historicalItemKey, historicalItemName, historicalPartyName,
  type HistoricalRelationshipSourceLine } from "./historical-relationships.js";

type ExistingItem = { id: string; sku: string; barcode: string | null; nameAr: string;
  status: string; deletedAt: Date | string | null; defaultSupplierId: string | null };
type ExistingSupplier = { id: string; supplierCode: string; supplierName: string; taxNumber: string | null;
  status: string; deletedAt: Date | string | null };
type ExistingCategory = { id: string; code: string; status: string; deletedAt: Date | string | null };
export type HistoricalSupplierActivationInventory = { items: ExistingItem[]; suppliers: ExistingSupplier[];
  categories: ExistingCategory[]; itemSuppliers: Array<{ itemId: string; supplierId: string }> };
export type HistoricalSupplierActivationActor = { type: "system"; userId: null } | { type: "user"; userId: string };
export type ActivationSupplier = { id: string; key: string; supplierCode: string; supplierName: string;
  taxNumber: string | null; status: string; sourceTaxNumbers: string[]; sourceNames: string[]; create: boolean };
export type ActivationItem = { id: string; key: string; sku: string; sourceCode: string | null; nameAr: string;
  create: boolean; supplierIds: string[]; defaultSupplierId: string | null; defaultSupplierCandidates: string[]; sourceLineIds: string[] };
export type HistoricalSupplierActivationPlan = {
  version: 1; operationId: string; sourceFingerprint: string;
  category: { id: string; code: string; nameAr: string; create: boolean };
  suppliers: ActivationSupplier[]; items: ActivationItem[];
  skipped: Array<{ kind: "item" | "supplier"; key: string; name: string; reason: string }>;
  summary: { sourceItems: number; sourceRelationships: number; sourceSuppliers: number; items: number; suppliers: number;
    itemsToCreate: number; suppliersToCreate: number; linksToCreate: number; defaultsToAssign: number; skipped: number };
};
export type HistoricalSupplierActivationCounts = { categoriesCreated: number; suppliersCreated: number;
  itemsCreated: number; linksCreated: number; defaultsAssigned: number; itemsSkipped: number };
type ActivationPrisma = Pick<Prisma.TransactionClient, "catalogRevision" | "catalogChange" | "invoiceBuyerSettings" | "itemSearchTerm" | "supplierSearchTerm" | "item" | "supplier" | "category" | "itemSupplier" | "auditLog" | "$queryRaw" | "$executeRaw">;
type ActivationClient = { $transaction<T>(work: (tx: ActivationPrisma) => Promise<T>, options?: {
  maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel;
}): Promise<T> };

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const folded = (value: string) => value.toLowerCase();
const supplierKey = (value: string) => folded(historicalPartyName(value, "supplier"));
const sourceDay = (value: Date | string | null) => value instanceof Date ? value.toISOString().slice(0, 10) : value?.slice(0, 10) || "";
function stableId(namespace: string, key: string) {
  const value = hash([namespace, key]).slice(0, 32).split("");
  value[12] = "5"; value[16] = ((parseInt(value[16], 16) & 3) | 8).toString(16);
  const hex = value.join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
const internalItemSku = (key: string) => "HIST-ITEM-" + hash(key).slice(0, 24);
const internalSupplierCode = (key: string) => "HIST-SUP-" + hash(key).slice(0, 24);
const emptyCounts = (): HistoricalSupplierActivationCounts => ({ categoriesCreated: 0, suppliersCreated: 0,
  itemsCreated: 0, linksCreated: 0, defaultsAssigned: 0, itemsSkipped: 0 });
const categoryCode = "HIST-UNCLASSIFIED";

/** Prepare an additive, replayable import. Source records and restaurant assignments are never changed. */
export function planHistoricalSupplierActivation(
  sourceLines: readonly HistoricalRelationshipSourceLine[],
  inventory: HistoricalSupplierActivationInventory,
  options: { operationId?: string } = {},
): HistoricalSupplierActivationPlan {
  const relationships = buildHistoricalRelationships(sourceLines, "supplier");
  const eligibleIds = new Set([...relationships.lineIdsByRelationship.values()].flat());
  const eligible = sourceLines.filter(line => eligibleIds.has(line.id));
  const byId = new Map(eligible.map(line => [line.id, line]));
  const sourceFingerprint = hash(eligible.map(line => [line.id, line.sourceCode, line.sourceName, line.sourceUnit,
    line.quantity?.toString() ?? null, line.document.id, line.document.number, sourceDay(line.document.documentDate),
    line.document.sourceStatus, line.document.supplier?.name ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  const skipped: HistoricalSupplierActivationPlan["skipped"] = [];
  const categoryBefore = inventory.categories.find(category => category.code === categoryCode);
  const category = { id: categoryBefore?.id || stableId("historical-category", categoryCode), code: categoryCode,
    nameAr: "مستوردة — غير مصنفة", create: !categoryBefore };

  const supplierSources = new Map<string, { name: string; names: Set<string> }>();
  for (const relationship of relationships.data) {
    const key = supplierKey(relationship.partyName);
    const entry = supplierSources.get(key) || { name: relationship.partyName, names: new Set<string>() };
    relationship.partyNames.forEach(name => entry.names.add(name)); supplierSources.set(key, entry);
  }
  const sourceTaxOwners = new Map<string, Set<string>>();
  for (const [key, entry] of supplierSources) for (const name of entry.names) {
    for (const match of name.matchAll(/(?<![\p{L}\p{N}])\d{15}(?![\p{L}\p{N}])/gu)) {
      const owners = sourceTaxOwners.get(match[0]) || new Set<string>(); owners.add(key); sourceTaxOwners.set(match[0], owners);
    }
  }
  const suppliers: ActivationSupplier[] = [];
  for (const [key, entry] of [...supplierSources].sort(([a], [b]) => a.localeCompare(b))) {
    if (entry.name.length > 200) throw new Error("Historical supplier name exceeds 200 characters: " + entry.name);
    const id = stableId("historical-supplier", key);
    const matches = inventory.suppliers.filter(supplier => supplier.id === id || supplierKey(supplier.supplierName) === key)
      .sort((a, b) => Number(Boolean(a.deletedAt)) - Number(Boolean(b.deletedAt))
        || Number(b.status === "active") - Number(a.status === "active") || a.id.localeCompare(b.id));
    const before = matches.find(supplier => !supplier.deletedAt);
    if (!before && matches.length) {
      skipped.push({ kind: "supplier", key, name: entry.name, reason: "Existing supplier is deleted; its status was preserved." });
      continue;
    }
    const taxes = [...sourceTaxOwners].filter(([, owners]) => owners.has(key)).map(([tax]) => tax).sort();
    const candidateTax = taxes.length === 1 && sourceTaxOwners.get(taxes[0])!.size === 1
      && !inventory.suppliers.some(supplier => supplier.taxNumber === taxes[0] && supplier.id !== before?.id) ? taxes[0] : null;
    const code = before?.supplierCode || internalSupplierCode(key);
    if (!before && inventory.suppliers.some(supplier => supplier.id === id || folded(supplier.supplierCode) === folded(code)))
      throw new Error("Historical supplier identifier is already assigned to another supplier.");
    suppliers.push({ id: before?.id || id, key, supplierCode: code, supplierName: before?.supplierName || entry.name,
      taxNumber: before?.taxNumber ?? (before ? null : candidateTax), status: before?.status || "active", sourceTaxNumbers: taxes,
      sourceNames: [...entry.names].sort(), create: !before });
  }
  const supplierByKey = new Map(suppliers.map(supplier => [supplier.key, supplier]));
  const itemGroups = new Map<string, typeof relationships.data>();
  const identitiesByCode = new Map<string, Set<string>>();
  for (const relationship of relationships.data) {
    const key = historicalItemKey(relationship.itemCode, relationship.itemName);
    const group = itemGroups.get(key) || []; group.push(relationship); itemGroups.set(key, group);
    if (relationship.itemCode) {
      const codes = identitiesByCode.get(folded(relationship.itemCode)) || new Set<string>(); codes.add(key);
      identitiesByCode.set(folded(relationship.itemCode), codes);
    }
  }
  const reservedSkus = new Set(inventory.items.map(item => folded(item.sku)));
  const items: ActivationItem[] = [];
  for (const [key, group] of [...itemGroups].sort(([a], [b]) => a.localeCompare(b))) {
    const first = group[0]; const id = stableId("historical-item", key); const fallbackSku = internalItemSku(key);
    const exact = inventory.items.filter(item => first.itemCode && historicalItemName(item.nameAr).toLowerCase() === historicalItemName(first.itemName).toLowerCase()
      && (item.sku === first.itemCode || item.barcode === first.itemCode));
    const imported = inventory.items.filter(item => item.id === id || item.sku === fallbackSku);
    const matches = [...new Map([...exact, ...imported].map(item => [item.id, item])).values()];
    const available = matches.filter(item => !item.deletedAt);
    if (available.length > 1) throw new Error("More than one operational item matches historical identity: " + key);
    const before = available[0];
    if (!before && matches.length) {
      skipped.push({ kind: "item", key, name: first.itemName, reason: "Existing item is deleted; its status was preserved." }); continue;
    }
    if (first.itemName.length > 250) throw new Error("Historical item name exceeds 250 characters: " + first.itemName);
    const usableRelationships = group.filter(relationship => supplierByKey.has(supplierKey(relationship.partyName)));
    if (!usableRelationships.length) continue;
    const sourceLineIds = usableRelationships.flatMap(relationship => relationships.lineIdsByRelationship.get(relationship.id)!).sort();
    const latest = sourceLineIds.map(lineId => byId.get(lineId)!).sort((a, b) =>
      sourceDay(b.document.documentDate).localeCompare(sourceDay(a.document.documentDate))
      || b.document.number.localeCompare(a.document.number) || b.document.id.localeCompare(a.document.id) || a.id.localeCompare(b.id));
    const candidateSuppliers = [...new Map(latest.map(line => {
      const supplier = supplierByKey.get(supplierKey(line.document.supplier!.name))!;
      return [supplier.id, supplier] as const;
    })).values()];
    const defaultSupplierCandidates = candidateSuppliers.map(supplier => supplier.id);
    const defaultSupplierId = before?.defaultSupplierId || candidateSuppliers.find(supplier => supplier.status === "active")?.id || null;
    let sku = before?.sku || fallbackSku;
    if (!before && first.itemCode && first.itemCode.length <= 80 && identitiesByCode.get(folded(first.itemCode))?.size === 1
      && !reservedSkus.has(folded(first.itemCode))) sku = first.itemCode;
    if (!before && reservedSkus.has(folded(sku))) throw new Error("Historical item SKU is already assigned to another item.");
    reservedSkus.add(folded(sku));
    items.push({ id: before?.id || id, key, sku, sourceCode: first.itemCode, nameAr: before?.nameAr || first.itemName,
      create: !before, supplierIds: [...new Set(usableRelationships.map(relationship => supplierByKey.get(supplierKey(relationship.partyName))!.id))].sort(),
      defaultSupplierId, defaultSupplierCandidates, sourceLineIds });
  }
  const currentLinks = new Set(inventory.itemSuppliers.map(link => JSON.stringify([link.itemId, link.supplierId])));
  const beforeById = new Map(inventory.items.map(item => [item.id, item]));
  return { version: 1, operationId: options.operationId || randomUUID(), sourceFingerprint, category, suppliers, items, skipped,
    summary: { sourceItems: relationships.summary.items, sourceRelationships: relationships.summary.links, sourceSuppliers: relationships.summary.parties,
      items: items.length, suppliers: suppliers.length, itemsToCreate: items.filter(item => item.create).length,
      suppliersToCreate: suppliers.filter(supplier => supplier.create).length,
      linksToCreate: items.reduce((sum, item) => sum + item.supplierIds.filter(supplierId => !currentLinks.has(JSON.stringify([item.id, supplierId]))).length, 0),
      defaultsToAssign: items.filter(item => !beforeById.get(item.id)?.defaultSupplierId && item.defaultSupplierId).length,
      skipped: skipped.length } };
}

/** Applies the trusted plan in short additive transactions. No branch or unit models are accessed. */
export class HistoricalSupplierActivationService {
  private initialized = new Set<string>();
  constructor(private readonly prisma: ActivationClient) {}

  private async audit(tx: ActivationPrisma, plan: HistoricalSupplierActivationPlan, actor: HistoricalSupplierActivationActor,
    suffix: string, afterData: Prisma.InputJsonValue) {
    const added = await tx.auditLog.createMany({ data: [{ id: stableId("historical-supplier-activation-audit", plan.operationId + ":" + suffix),
      actorType: actor.type, actorUserId: actor.userId, entityType: "historical_supplier_activation", entityId: plan.operationId,
      action: suffix === "bootstrap" ? "history.suppliers_activation_prepared" : "history.suppliers_activation_applied",
      afterData: { operationId: plan.operationId, sourceFingerprint: plan.sourceFingerprint, ...afterData as object } }], skipDuplicates: true });
    if (added.count) await invalidatePurchaseHistory(tx);
  }

  private async bootstrap(plan: HistoricalSupplierActivationPlan, actor: HistoricalSupplierActivationActor) {
    const counts = emptyCounts();
    if (this.initialized.has(plan.operationId)) return counts;
    await this.prisma.$transaction(async tx => {
      const category = await tx.category.createMany({ data: [{ id: plan.category.id, code: plan.category.code,
        nameAr: plan.category.nameAr, nameEn: null, status: "active" }], skipDuplicates: true });
      counts.categoriesCreated = category.count;
      const suppliers = plan.suppliers.filter(supplier => supplier.create);
      if (suppliers.length) {
        const { taxNumber: buyer } = await buyerSettings(tx);
        const result = await tx.supplier.createMany({ data: suppliers.map(supplier => ({ id: supplier.id, supplierCode: supplier.supplierCode,
          supplierName: supplier.supplierName, taxNumber: buyer && compactTax(supplier.taxNumber) === buyer ? null : supplier.taxNumber, status: "active" as const })), skipDuplicates: true });
        counts.suppliersCreated = result.count;
        await indexSellers(tx, await tx.supplier.findMany({ where: { id: { in: suppliers.map(s => s.id) } } }), false);
      }
      const [categories, existingSuppliers] = await Promise.all([
        tx.category.findMany({ where: { id: plan.category.id }, select: { id: true } }),
        tx.supplier.findMany({ where: { id: { in: plan.suppliers.map(supplier => supplier.id) } }, select: { id: true } }),
      ]);
      if (categories.length !== 1 || existingSuppliers.length !== plan.suppliers.length)
        throw new Error("Operational supplier setup changed. Rebuild the plan before resuming.");
      await this.audit(tx, plan, actor, "bootstrap", { counts, suppliers: plan.suppliers.map(supplier => ({ supplierId: supplier.id,
        sourceNames: supplier.sourceNames, sourceTaxNumbers: supplier.sourceTaxNumbers })) });
    }, { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    this.initialized.add(plan.operationId);
    return counts;
  }

  async applyNext(plan: HistoricalSupplierActivationPlan, actor: HistoricalSupplierActivationActor = { type: "system", userId: null },
    options: { offset?: number; batchSize?: number } = {}) {
    if (plan.version !== 1) throw new Error("Unsupported supplier activation plan.");
    const offset = options.offset ?? 0; const batchSize = options.batchSize ?? 100;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100)
      throw new Error("Supplier activation requires a nonnegative offset and a batch size from 1 to 100.");
    const counts = await this.bootstrap(plan, actor);
    const batch = plan.items.slice(offset, offset + batchSize);
    if (!batch.length) return { nextOffset: offset, done: true, counts };
    await this.prisma.$transaction(async tx => {
      const creates = batch.filter(item => item.create);
      if (creates.length) {
        const result = await tx.item.createMany({ data: creates.map(item => ({ id: item.id, sku: item.sku, nameAr: item.nameAr,
          categoryId: plan.category.id, nameEn: null, nameUr: null, barcode: null, status: "inactive" as const })), skipDuplicates: true });
        counts.itemsCreated = result.count;
      }
      const itemIds = batch.map(item => item.id).sort();
      await tx.$queryRaw`SELECT id FROM items WHERE id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`;
      if (creates.length) await indexProducts(tx, await tx.item.findMany({
        where: { id: { in: creates.map(i => i.id) } }, select: { id: true, nameAr: true, nameEn: true, nameUr: true }
      }), false);
      const currentItems = await tx.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, defaultSupplierId: true, deletedAt: true } });
      if (currentItems.length !== batch.length) throw new Error("Operational item setup changed. Rebuild the plan before resuming.");
      const supplierIds = [...new Set(batch.flatMap(item => item.supplierIds))].sort();
      await tx.$queryRaw`SELECT id FROM suppliers WHERE id IN (${Prisma.join(supplierIds)}) ORDER BY id FOR UPDATE`;
      const currentSuppliers = await tx.supplier.findMany({ where: { id: { in: supplierIds }, deletedAt: null }, select: { id: true, status: true } });
      const available = new Set(currentSuppliers.map(supplier => supplier.id));
      const activeSuppliers = new Set(currentSuppliers.filter(supplier => supplier.status === "active").map(supplier => supplier.id));
      const current = new Map(currentItems.map(item => [item.id, item]));
      const activeBatch = batch.filter(item => !current.get(item.id)!.deletedAt);
      counts.itemsSkipped = batch.length - activeBatch.length;
      const links = activeBatch.flatMap(item => item.supplierIds.filter(supplierId => available.has(supplierId)).map(supplierId => ({ itemId: item.id, supplierId })));
      if (links.length) counts.linksCreated = (await tx.itemSupplier.createMany({ data: links, skipDuplicates: true })).count;
      const defaults = activeBatch.filter(item => !current.get(item.id)!.defaultSupplierId).flatMap(item => {
        const defaultSupplierId = item.defaultSupplierCandidates.find(supplierId => activeSuppliers.has(supplierId));
        return defaultSupplierId ? [{ id: item.id, defaultSupplierId }] : [];
      });
      if (defaults.length) {
        const changes = Prisma.join(defaults.map(item => Prisma.sql`SELECT ${item.id} AS item_id, ${item.defaultSupplierId} AS supplier_id`), " UNION ALL ");
        counts.defaultsAssigned = await tx.$executeRaw`
          UPDATE items AS item_row
          JOIN (${changes}) AS changes ON changes.item_id = item_row.id
          SET item_row.default_supplier_id = changes.supplier_id
          WHERE item_row.default_supplier_id IS NULL AND item_row.deleted_at IS NULL`;
      }
      if (counts.defaultsAssigned) await recordCatalog(tx, defaults.map(item => item.id));
      const assignedDefaults = new Map(defaults.map(item => [item.id, item.defaultSupplierId]));
      await this.audit(tx, plan, actor, String(offset), { offset, nextOffset: offset + batch.length, counts,
        items: activeBatch.map(item => ({ itemId: item.id, sourceIdentity: item.key, sourceCode: item.sourceCode,
          sourceName: item.nameAr, supplierIds: item.supplierIds.filter(id => available.has(id)),
          defaultSupplierId: current.get(item.id)!.defaultSupplierId || assignedDefaults.get(item.id) || null, sourceLineIds: item.sourceLineIds })) });
    }, { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    return { nextOffset: offset + batch.length, done: offset + batch.length >= plan.items.length, counts };
  }

  async execute(plan: HistoricalSupplierActivationPlan, actor: HistoricalSupplierActivationActor = { type: "system", userId: null },
    onBatch?: (result: { nextOffset: number; done: boolean; counts: HistoricalSupplierActivationCounts }) => void | Promise<void>) {
    const totals = emptyCounts(); let offset = 0; let done = false;
    do {
      const result = await this.applyNext(plan, actor, { offset });
      for (const field of Object.keys(totals) as Array<keyof HistoricalSupplierActivationCounts>) totals[field] += result.counts[field];
      offset = result.nextOffset; done = result.done; await onBatch?.(result);
    } while (!done);
    return { operationId: plan.operationId, sourceFingerprint: plan.sourceFingerprint, completedItems: offset, counts: totals };
  }
}
