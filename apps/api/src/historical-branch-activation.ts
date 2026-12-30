import { recordCatalog } from "./catalog-changes.js";
import { indexProducts } from "./invoice-search.js";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { historicalCardMappings } from "./historical-item-purchases.js";
import { buildHistoricalRelationships, historicalItemKey, historicalItemName, historicalPartyName,
  type HistoricalRelationshipSourceLine } from "./historical-relationships.js";

type ExistingItem = { id: string; sku: string; barcode: string | null; nameAr: string; status: string;
  deletedAt: Date | string | null; defaultSupplierId?: string | null };
type ExistingBranch = { id: string; code: string; nameAr: string; nameEn: string; status: string };
type ExistingLink = { id: string; branchId: string; itemId: string; status: string; deletedAt: Date | string | null };
export type HistoricalBranchActivationInventory = {
  items: ExistingItem[]; branches: ExistingBranch[]; branchItems: ExistingLink[];
  categories: Array<{ id: string; code: string; status: string; deletedAt: Date | string | null }>;
  auditMappings: readonly unknown[];
};
export type HistoricalBranchActivationActor = { type: "system"; userId: null } | { type: "user"; userId: string };
export type ActivationBranch = ExistingBranch & { key: string; sourceNames: string[]; create: boolean };
export type BranchActivationItem = {
  id: string; key: string; sku: string; barcode: string | null; nameAr: string;
  sourceCode: string | null; sourceName: string; create: boolean; sourceLineIds: string[]; branchIds: string[];
};
export type BranchActivationLink = { id: string; branchId: string; itemId: string; sourceLineIds: string[]; create: boolean };
export type HistoricalBranchActivationPlan = {
  version: 1; operationId: string; sourceFingerprint: string;
  filters?: { from?: string };
  category: { id: string; code: string; nameAr: string; create: boolean };
  branches: ActivationBranch[]; items: BranchActivationItem[]; links: BranchActivationLink[];
  skipped: Array<{ kind: "item"; key: string; name: string; reason: string; sourceLineIds: string[] }>;
  summary: { sourceItems: number; sourceBranches: number; sourceRelationships: number; branchesToCreate: number;
    itemsToCreate: number; linksToCreate: number; existingLinks: number; existingInactiveLinks: number;
    inactiveBranches: number; skippedItems: number; skippedRelationships: number };
};
export type HistoricalBranchActivationCounts = { categoriesCreated: number; branchesCreated: number; itemsCreated: number;
  linksCreated: number; linksPreserved: number };
type ActivationPrisma = Pick<Prisma.TransactionClient, "catalogRevision" | "catalogChange" | "itemSearchTerm" | "item" | "branch" | "category" | "branchItem" | "auditLog" | "$queryRaw">;
type ActivationClient = { $transaction<T>(work: (tx: ActivationPrisma) => Promise<T>, options?: {
  maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel;
}): Promise<T> };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const folded = (value: string) => value.toLowerCase();
const branchKey = (value: string) => folded(historicalPartyName(value, "branch"));
const sourceDay = (value: Date | string | null) => value instanceof Date ? value.toISOString().slice(0, 10) : value?.slice(0, 10) || "";
function stableId(namespace: string, key: string) {
  const value = hash([namespace, key]).slice(0, 32).split("");
  value[12] = "5"; value[16] = ((parseInt(value[16], 16) & 3) | 8).toString(16);
  const hex = value.join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
const internalItemSku = (key: string) => "HIST-ITEM-" + hash(key).slice(0, 24);
const emptyCounts = (): HistoricalBranchActivationCounts => ({ categoriesCreated: 0, branchesCreated: 0,
  itemsCreated: 0, linksCreated: 0, linksPreserved: 0 });
const categoryCode = "HIST-UNCLASSIFIED";
const linkKey = (branchId: string, itemId: string) => JSON.stringify([branchId, itemId]);

/** Builds an additive plan only. No unit, supplier, default or existing record status is changed. */
export function planHistoricalBranchActivation(
  sourceLines: readonly HistoricalRelationshipSourceLine[], inventory: HistoricalBranchActivationInventory,
  options: { operationId?: string; from?: string } = {},
): HistoricalBranchActivationPlan {
  if (options.from && (!/^\d{4}-\d{2}-\d{2}$/.test(options.from)
    || !Number.isFinite(Date.parse(options.from + "T00:00:00.000Z"))
    || new Date(options.from + "T00:00:00.000Z").toISOString().slice(0, 10) !== options.from))
    throw new Error("Branch activation start date must be a valid ISO date (YYYY-MM-DD).");
  const filters = options.from ? { from: options.from } : {};
  const relationships = buildHistoricalRelationships(sourceLines, "branch", filters);
  const eligibleIds = new Set([...relationships.lineIdsByRelationship.values()].flat());
  const eligible = sourceLines.filter(line => eligibleIds.has(line.id));
  const sourceIdentities = [...new Set(sourceLines.map(line => historicalItemKey(line.sourceCode, line.sourceName)))].sort();
  // Bind a supplied inclusive cutoff to the reviewed plan, while retaining legacy all-time fingerprints.
  const sourceFingerprint = hash({ ...(options.from ? { filters } : {}), identities: sourceIdentities, transfers: eligible.map(line => [line.id, line.sourceCode,
    line.sourceName, line.sourceUnit, line.quantity?.toString() ?? null, line.document.id, line.document.number,
    sourceDay(line.document.documentDate), line.document.sourceStatus, line.document.branch?.name ?? null,
    line.document.warehouse?.name ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) });
  const categoryBefore = inventory.categories.find(category => category.code === categoryCode);
  const category = { id: categoryBefore?.id || stableId("historical-category", categoryCode), code: categoryCode,
    nameAr: "مستوردة — غير مصنفة", create: !categoryBefore };
  const skipped: HistoricalBranchActivationPlan["skipped"] = [];
  const branchSources = new Map<string, { name: string; aliases: Set<string> }>();
  for (const relationship of relationships.data) {
    const key = branchKey(relationship.partyName);
    const entry = branchSources.get(key) || { name: relationship.partyName, aliases: new Set<string>() };
    relationship.partyNames.forEach(name => entry.aliases.add(name)); branchSources.set(key, entry);
  }
  const branches: ActivationBranch[] = [];
  const reservedBranchCodes = new Set(inventory.branches.map(branch => folded(branch.code)));
  for (const [key, entry] of [...branchSources].sort(([a], [b]) => a.localeCompare(b))) {
    if (entry.name.length > 200) throw new Error("Historical restaurant name exceeds 200 characters: " + entry.name);
    const id = stableId("historical-branch", key);
    const matches = inventory.branches.filter(branch => branch.id === id || branchKey(branch.nameAr) === key || branchKey(branch.nameEn) === key);
    if (matches.length > 1) throw new Error("More than one restaurant matches historical identity: " + key);
    const before = matches[0]; const code = before?.code || "HIST-BR-" + hash(key).slice(0, 24);
    if (!before && reservedBranchCodes.has(folded(code))) throw new Error("Historical restaurant code belongs to another restaurant.");
    reservedBranchCodes.add(folded(code));
    branches.push({ id: before?.id || id, code, nameAr: before?.nameAr || entry.name,
      // Branch.nameEn is required. Preserve the original name verbatim rather than invent a translation.
      nameEn: before?.nameEn || entry.name, status: before?.status || "active", key,
      sourceNames: [...entry.aliases].sort(), create: !before });
  }
  const branchByKey = new Map(branches.map(branch => [branch.key, branch]));
  const audits = historicalCardMappings(inventory.auditMappings);
  const bySourceIdentity = new Map<string, Set<string>>();
  for (const [itemId, identities] of audits.items) for (const key of identities.keys()) {
    const ids = bySourceIdentity.get(key) || new Set<string>(); ids.add(itemId); bySourceIdentity.set(key, ids);
  }
  const identitiesByCode = new Map<string, Set<string>>();
  for (const line of sourceLines) if (line.sourceCode) {
    const key = folded(line.sourceCode); const identities = identitiesByCode.get(key) || new Set<string>();
    identities.add(historicalItemKey(line.sourceCode, line.sourceName)); identitiesByCode.set(key, identities);
  }
  const groups = new Map<string, typeof relationships.data>();
  for (const relationship of relationships.data) {
    const key = historicalItemKey(relationship.itemCode, relationship.itemName);
    const group = groups.get(key) || []; group.push(relationship); groups.set(key, group);
  }
  const reservedSkus = new Set(inventory.items.map(item => folded(item.sku)));
  const items: BranchActivationItem[] = [];
  for (const [key, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const first = group[0]; const id = stableId("historical-item", key); const fallbackSku = internalItemSku(key);
    const mappedIds = bySourceIdentity.get(key) || new Set<string>();
    const matches = inventory.items.filter(item => mappedIds.has(item.id) || item.id === id || item.sku === fallbackSku
      || Boolean(first.itemCode && historicalItemName(item.nameAr).toLowerCase() === historicalItemName(first.itemName).toLowerCase()
        && (item.sku === first.itemCode || item.barcode === first.itemCode)));
    const available = matches.filter(item => !item.deletedAt);
    if (available.length > 1) throw new Error("More than one operational item matches historical identity: " + key);
    const before = available[0];
    const sourceLineIds = [...new Set(group.flatMap(relationship => relationships.lineIdsByRelationship.get(relationship.id)!))].sort();
    if (!before && matches.length) {
      skipped.push({ kind: "item", key, name: first.itemName, reason: "Existing item is deleted; it was not recreated or reactivated.", sourceLineIds }); continue;
    }
    if (mappedIds.size && !matches.length) throw new Error("An audited historical item no longer exists; inspect the source mapping: " + key);
    if (first.itemName.length > 250) throw new Error("Historical item name exceeds 250 characters: " + first.itemName);
    let sku = before?.sku || fallbackSku;
    if (!before && first.itemCode && first.itemCode.length <= 80 && identitiesByCode.get(folded(first.itemCode))?.size === 1
      && !reservedSkus.has(folded(first.itemCode))) sku = first.itemCode;
    if (!before && reservedSkus.has(folded(sku))) throw new Error("Historical item SKU belongs to another item.");
    reservedSkus.add(folded(sku));
    items.push({ id: before?.id || id, key, sku, barcode: before?.barcode ?? null,
      nameAr: before?.nameAr || first.itemName, sourceCode: first.itemCode, sourceName: first.itemName,
      create: !before, sourceLineIds, branchIds: [...new Set(group.map(row => branchByKey.get(branchKey(row.partyName))!.id))].sort() });
  }
  if (items.some(item => item.create) && categoryBefore?.deletedAt) throw new Error("The historical category is deleted; no new items were created.");
  const itemByKey = new Map(items.map(item => [item.key, item]));
  const currentLinks = new Map(inventory.branchItems.map(link => [linkKey(link.branchId, link.itemId), link]));
  const links = relationships.data.flatMap(relationship => {
    const item = itemByKey.get(historicalItemKey(relationship.itemCode, relationship.itemName));
    if (!item) return [];
    const branch = branchByKey.get(branchKey(relationship.partyName))!; const key = linkKey(branch.id, item.id);
    return [{ id: currentLinks.get(key)?.id || stableId("historical-branch-item", key), branchId: branch.id, itemId: item.id,
      sourceLineIds: [...relationships.lineIdsByRelationship.get(relationship.id)!].sort(), create: !currentLinks.has(key) }];
  }).sort((a, b) => a.branchId.localeCompare(b.branchId) || a.itemId.localeCompare(b.itemId));
  return { version: 1, operationId: options.operationId || randomUUID(), sourceFingerprint, filters, category, branches, items, links, skipped,
    summary: { sourceItems: relationships.summary.items, sourceBranches: relationships.summary.parties, sourceRelationships: relationships.summary.links,
      branchesToCreate: branches.filter(branch => branch.create).length, itemsToCreate: items.filter(item => item.create).length,
      linksToCreate: links.filter(link => link.create).length, existingLinks: links.filter(link => !link.create).length,
      existingInactiveLinks: links.filter(link => { const before = currentLinks.get(linkKey(link.branchId, link.itemId)); return before && (before.status !== "active" || Boolean(before.deletedAt)); }).length,
      inactiveBranches: branches.filter(branch => branch.status !== "active").length, skippedItems: skipped.length,
      skippedRelationships: relationships.summary.links - links.length } };
}

/** Applies only additive inserts in short transactions. Existing statuses, units and suppliers are not mutated. */
export class HistoricalBranchActivationService {
  private initialized = new Set<string>();
  constructor(private readonly prisma: ActivationClient) {}
  private audit(tx: ActivationPrisma, plan: HistoricalBranchActivationPlan, actor: HistoricalBranchActivationActor,
    suffix: string, afterData: Prisma.InputJsonValue) {
    return tx.auditLog.createMany({ data: [{ id: stableId("historical-branch-activation-audit", plan.operationId + ":" + suffix),
      actorType: actor.type, actorUserId: actor.userId, entityType: "historical_branch_activation", entityId: plan.operationId,
      action: suffix === "bootstrap" ? "history.branches_activation_prepared" : "history.branches_activation_applied",
      afterData: { operationId: plan.operationId, sourceFingerprint: plan.sourceFingerprint, filters: plan.filters ?? {}, ...afterData as object } }], skipDuplicates: true });
  }

  private async bootstrap(plan: HistoricalBranchActivationPlan, actor: HistoricalBranchActivationActor) {
    const counts = emptyCounts();
    if (this.initialized.has(plan.operationId)) return counts;
    // The historical source has few restaurants; bound bootstrap separately for future larger imports.
    if (plan.branches.length > 100) throw new Error("Branch activation bootstrap is limited to 100 restaurants per reviewed plan.");
    await this.prisma.$transaction(async tx => {
      if (plan.items.some(item => item.create)) {
        counts.categoriesCreated = (await tx.category.createMany({ data: [{ id: plan.category.id, code: plan.category.code,
          nameAr: plan.category.nameAr, nameEn: null, status: "active" }], skipDuplicates: true })).count;
        const categories = await tx.category.findMany({ where: { id: plan.category.id }, select: { id: true, deletedAt: true } });
        if (categories.length !== 1 || categories[0].deletedAt) throw new Error("Historical category changed. Prepare a new plan.");
      }
      const creates = plan.branches.filter(branch => branch.create);
      if (creates.length) counts.branchesCreated = (await tx.branch.createMany({ data: creates.map(branch => ({ id: branch.id,
        code: branch.code, nameAr: branch.nameAr, nameEn: branch.nameEn, status: "active" as const })), skipDuplicates: true })).count;
      const branches = await tx.branch.findMany({ where: { id: { in: plan.branches.map(branch => branch.id) } },
        select: { id: true, code: true, nameAr: true, nameEn: true, status: true } });
      if (branches.length !== plan.branches.length || plan.branches.some(branch => !branches.some(current => current.id === branch.id
        && current.code === branch.code && current.nameAr === branch.nameAr && current.nameEn === branch.nameEn)))
        throw new Error("Restaurant identity changed. Prepare a new plan.");
      await this.audit(tx, plan, actor, "bootstrap", { counts, branches: plan.branches.map(branch => ({ branchId: branch.id,
        sourceIdentity: branch.key, sourceNames: branch.sourceNames })) });
    }, { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    this.initialized.add(plan.operationId); return counts;
  }

  async applyNext(plan: HistoricalBranchActivationPlan, actor: HistoricalBranchActivationActor = { type: "system", userId: null },
    options: { offset?: number; batchSize?: number } = {}) {
    if (plan.version !== 1) throw new Error("Unsupported branch activation plan.");
    const offset = options.offset ?? 0; const batchSize = options.batchSize ?? 100;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100)
      throw new Error("Branch activation requires a nonnegative offset and a batch size from 1 to 100.");
    const counts = await this.bootstrap(plan, actor);
    const batch = plan.links.slice(offset, offset + batchSize);
    if (!batch.length) return { nextOffset: offset, done: true, counts };
    const itemIds = [...new Set(batch.map(link => link.itemId))].sort();
    const branchIds = [...new Set(batch.map(link => link.branchId))].sort();
    const items = plan.items.filter(item => itemIds.includes(item.id));
    if (items.length !== itemIds.length) throw new Error("Plan references an unknown item.");
    await this.prisma.$transaction(async tx => {
      const creates = items.filter(item => item.create);
      if (creates.length) counts.itemsCreated = (await tx.item.createMany({ data: creates.map(item => ({ id: item.id, sku: item.sku,
        nameAr: item.nameAr, nameEn: null, nameUr: null, barcode: null, categoryId: plan.category.id, status: "inactive" as const })), skipDuplicates: true })).count;
      await tx.$queryRaw`SELECT id FROM items WHERE id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`;
      if (creates.length) await indexProducts(tx, await tx.item.findMany({
        where: { id: { in: creates.map(i => i.id) } }, select: { id: true, nameAr: true, nameEn: true, nameUr: true }
      }), false);
      const currentItems = await tx.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, sku: true, barcode: true, nameAr: true, deletedAt: true } });
      if (currentItems.length !== items.length || items.some(item => !currentItems.some(current => current.id === item.id && !current.deletedAt
        && current.sku === item.sku && current.barcode === item.barcode && current.nameAr === item.nameAr)))
        throw new Error("Operational item identity changed or was deleted. Prepare a new plan.");
      await tx.$queryRaw`SELECT id FROM branches WHERE id IN (${Prisma.join(branchIds)}) ORDER BY id FOR UPDATE`;
      const currentBranches = await tx.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, code: true, nameAr: true, nameEn: true } });
      if (currentBranches.length !== branchIds.length || currentBranches.some(current => !plan.branches.some(branch => branch.id === current.id
        && branch.code === current.code && branch.nameAr === current.nameAr && branch.nameEn === current.nameEn)))
        throw new Error("Restaurant identity changed. Prepare a new plan.");
      counts.linksCreated = (await tx.branchItem.createMany({ data: batch.map(link => ({ id: link.id,
        branchId: link.branchId, itemId: link.itemId, status: "active" as const })), skipDuplicates: true })).count;
      const currentLinks = await tx.branchItem.findMany({ where: { branchId: { in: branchIds }, itemId: { in: itemIds } },
        select: { id: true, branchId: true, itemId: true, status: true, deletedAt: true } });
      const byKey = new Map(currentLinks.map(link => [linkKey(link.branchId, link.itemId), link]));
      if (batch.some(link => !byKey.has(linkKey(link.branchId, link.itemId)))) throw new Error("Some restaurant assignments were not inserted; the batch was rolled back.");
      if (counts.linksCreated) await recordCatalog(tx, itemIds);
      counts.linksPreserved = batch.length - counts.linksCreated;
      await this.audit(tx, plan, actor, String(offset), { offset, nextOffset: offset + batch.length, counts,
        items: items.map(item => ({ itemId: item.id, sourceIdentity: item.key, sourceCode: item.sourceCode,
          sourceName: item.sourceName, sourceLineIds: item.sourceLineIds })),
        links: batch.map(link => ({ ...link, ...byKey.get(linkKey(link.branchId, link.itemId)),
          deletedAt: byKey.get(linkKey(link.branchId, link.itemId))!.deletedAt?.toISOString() ?? null })) });
    }, { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    return { nextOffset: offset + batch.length, done: offset + batch.length >= plan.links.length, counts };
  }

  async execute(plan: HistoricalBranchActivationPlan, actor: HistoricalBranchActivationActor = { type: "system", userId: null },
    onBatch?: (result: { nextOffset: number; done: boolean; counts: HistoricalBranchActivationCounts }) => void | Promise<void>) {
    const totals = emptyCounts(); let offset = 0; let done = false;
    do {
      const result = await this.applyNext(plan, actor, { offset });
      for (const field of Object.keys(totals) as Array<keyof HistoricalBranchActivationCounts>) totals[field] += result.counts[field];
      offset = result.nextOffset; done = result.done; await onBatch?.(result);
    } while (!done);
    return { operationId: plan.operationId, sourceFingerprint: plan.sourceFingerprint, completedLinks: offset, counts: totals };
  }
}
