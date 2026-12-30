import { recordCatalog } from "../apps/api/src/catalog-changes.ts";
import { PrismaClient, Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { planHistoricalBranchActivation } from "../apps/api/src/historical-branch-activation.ts";

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const applying = args.includes("--apply");
const from = flag("--from");
if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from) || new Date(`${from}T00:00:00Z`).toISOString().slice(0, 10) !== from) throw new Error("Provide the confirmed inclusive start date with --from YYYY-MM-DD.");
const directory = resolve(".backups/operational-branch-links");
const file = resolve(directory, `period-${from}.json`);
const read = async name => JSON.parse(await readFile(resolve(directory, name), "utf8"));
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const serializable = value => JSON.parse(JSON.stringify(value));
const pairKey = link => JSON.stringify([link.branchId, link.itemId]);
const stableId = key => {
  const chars = digest(key).slice(0, 32).split(""); chars[12] = "5"; chars[16] = ((parseInt(chars[16], 16) & 3) | 8).toString(16);
  const hex = chars.join(""); return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
};
let prisma;
let url;
try {
  await mkdir(directory, { recursive: true });
  const original = await read("plan.json");
  const snapshot = await read("inventory.json");
  const applied = await read("applied-report.json");
  if (applied.operationId !== original.plan.operationId || Object.values(applied.checks).some(value => value !== true)) throw new Error("The original branch assignment must be verified before refining it.");
  if (!applying) {
    const filtered = planHistoricalBranchActivation(snapshot.sourceLines, { ...applied.after, auditMappings: snapshot.auditMappings }, { from });
    const retained = new Set(filtered.links.map(pairKey));
    const previousPairs = new Set(original.baseline.branchItems.map(pairKey));
    const originalNew = original.plan.links.filter(link => link.create && !previousPairs.has(pairKey(link)));
    const deactivate = originalNew.filter(link => !retained.has(pairKey(link)));
    const bundle = { version: 1, operationId: randomUUID(), originalOperationId: original.plan.operationId,
      target: original.target, preparedAt: new Date().toISOString(), from, sourceDigest: original.sourceDigest,
      baselineDigest: digest(applied.after), expectedActiveLinks: filtered.links, deactivate,
      summary: { activeLinks: filtered.links.length, activeItems: filtered.items.length,
        activeBranches: new Set(filtered.links.map(link => link.branchId)).size, linksToDeactivate: deactivate.length },
      protectedBefore: { items: applied.after.items, branches: applied.after.branches, categories: applied.after.categories,
        units: applied.after.units, itemUnits: applied.after.itemUnits, suppliers: applied.after.suppliers,
        itemSuppliers: applied.after.itemSuppliers, counts: applied.counts } };
    await writeFile(file, JSON.stringify({ ...bundle, fingerprint: digest(bundle) }, null, 2), "utf8");
    console.log(JSON.stringify({ mode: "preview", file, operationId: bundle.operationId, from, fingerprint: digest(bundle), summary: bundle.summary }));
  } else {
    const prepared = JSON.parse(await readFile(file, "utf8"));
    const { fingerprint, ...bundle } = prepared;
    if (digest(bundle) !== fingerprint || flag("--fingerprint") !== fingerprint || bundle.from !== from) throw new Error("Apply requires the reviewed period plan fingerprint.");
    const raw = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!raw) throw new Error("Database configuration is missing.");
    url = new URL(raw);
    if (url.pathname !== "/REQUEST" || digest(bundle.target) !== digest({ host: url.hostname, database: "REQUEST" })) throw new Error("Period plan targets a different database.");
    url.searchParams.delete("ssl"); url.searchParams.set("sslaccept", "strict"); url.searchParams.set("connection_limit", "1");
    url.searchParams.set("connect_timeout", "20"); url.searchParams.set("pool_timeout", "60");
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const liveSource = serializable(await prisma.historicalDocumentLine.findMany({
      where: { document: { kind: { in: ["purchase", "transfer"] } } },
      select: { id: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true,
        document: { select: { id: true, kind: true, number: true, documentDate: true, sourceStatus: true,
          supplier: { select: { name: true } }, branch: { select: { name: true } }, warehouse: { select: { name: true } } } } },
      orderBy: { id: "asc" },
    }));
    if (digest(liveSource) !== bundle.sourceDigest) throw new Error("Source data changed; review a fresh period plan.");
    const beforeLinks = await prisma.branchItem.findMany({ orderBy: { id: "asc" } });
    const [currentItems, currentBranches, currentCategories, currentUnits, currentItemUnits, currentSuppliers, currentItemSuppliers, currentCounts, priorBatches] = await Promise.all([
      prisma.item.findMany({ orderBy: { id: "asc" } }), prisma.branch.findMany({ orderBy: { id: "asc" } }),
      prisma.category.findMany({ orderBy: { id: "asc" } }), prisma.unit.findMany({ orderBy: { id: "asc" } }), prisma.itemUnit.findMany({ orderBy: { id: "asc" } }),
      prisma.supplier.findMany({ orderBy: { id: "asc" } }), prisma.itemSupplier.findMany({ orderBy: [{ itemId: "asc" }, { supplierId: "asc" }] }),
      Promise.all([prisma.historicalDocument.count(), prisma.historicalDocumentLine.count(), prisma.openingPurchase.count(), prisma.purchaseReceipt.count(), prisma.requestRecord.count(), prisma.requestItem.count(), prisma.userBranchScope.count()]),
      prisma.auditLog.findMany({ where: { entityId: bundle.operationId, action: "history.branches_period_refined" }, select: { afterData: true } }),
    ]);
    const currentProtected = serializable({ items: currentItems, branches: currentBranches, categories: currentCategories,
      units: currentUnits, itemUnits: currentItemUnits, suppliers: currentSuppliers, itemSuppliers: currentItemSuppliers, counts: currentCounts });
    for (const [key, baseline] of Object.entries(bundle.protectedBefore)) {
      if (digest(currentProtected[key]) !== digest(baseline)) throw new Error("Operational data changed before period refinement: " + key);
    }
    const baselineLinks = new Map(applied.after.branchItems.map(link => [link.id, link]));
    const ownedIds = new Set(bundle.deactivate.map(link => link.id));
    const processedIds = new Set(priorBatches.flatMap(batch => Array.isArray(batch.afterData?.linkIds) ? batch.afterData.linkIds : []));
    if (beforeLinks.length !== baselineLinks.size) throw new Error("Restaurant assignments changed before period refinement.");
    for (const current of beforeLinks) {
      const baseline = baselineLinks.get(current.id);
      if (baseline && digest(serializable(current)) === digest(baseline)) continue;
      const ownEarlierBatch = baseline && ownedIds.has(current.id) && processedIds.has(current.id)
        && pairKey(current) === pairKey(baseline) && current.status === "inactive" && current.deletedAt;
      if (!ownEarlierBatch) throw new Error("Restaurant assignment state changed; review a fresh period plan.");
    }
    const byId = new Map(beforeLinks.map(link => [link.id, link]));
    for (const wanted of bundle.deactivate) {
      const current = byId.get(wanted.id);
      if (!current || pairKey(current) !== pairKey(wanted)) throw new Error("Assignment identity changed; nothing else will be modified.");
    }
    let deactivated = 0;
    for (let offset = 0; offset < bundle.deactivate.length; offset += 100) {
      const batch = bundle.deactivate.slice(offset, offset + 100);
      const changed = await prisma.$transaction(async tx => {
        const ids = batch.map(link => link.id).sort();
        await tx.$queryRaw`SELECT id FROM branch_items WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
        const current = await tx.branchItem.findMany({ where: { id: { in: ids } } });
        if (current.length !== batch.length || current.some(link => !batch.some(wanted => wanted.id === link.id && pairKey(wanted) === pairKey(link)))) throw new Error("Assignment identity changed during period refinement.");
        const now = new Date();
        const result = await tx.branchItem.updateMany({ where: { id: { in: ids }, status: "active", deletedAt: null }, data: { status: "inactive", deletedAt: now } });
        if (result.count) await recordCatalog(tx, current.map(link => link.itemId));
        await tx.auditLog.createMany({ data: [{ id: stableId([bundle.operationId, offset]), actorType: "system", actorUserId: null,
          entityType: "historical_branch_activation", entityId: bundle.operationId, action: "history.branches_period_refined",
          beforeData: { links: serializable(current) }, afterData: { originalOperationId: bundle.originalOperationId,
            from, offset, processed: batch.length, deactivated: result.count, linkIds: ids } }], skipDuplicates: true });
        return result.count;
      }, { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      deactivated += changed;
      console.log(JSON.stringify({ event: "branch_period_batch", from, processed: offset + batch.length, deactivated: changed }));
    }
    const [items, branches, branchItems, categories, units, itemUnits, suppliers, itemSuppliers, counts] = await Promise.all([
      prisma.item.findMany({ orderBy: { id: "asc" } }), prisma.branch.findMany({ orderBy: { id: "asc" } }), prisma.branchItem.findMany({ orderBy: { id: "asc" } }),
      prisma.category.findMany({ orderBy: { id: "asc" } }), prisma.unit.findMany({ orderBy: { id: "asc" } }), prisma.itemUnit.findMany({ orderBy: { id: "asc" } }),
      prisma.supplier.findMany({ orderBy: { id: "asc" } }), prisma.itemSupplier.findMany({ orderBy: [{ itemId: "asc" }, { supplierId: "asc" }] }),
      Promise.all([prisma.historicalDocument.count(), prisma.historicalDocumentLine.count(), prisma.openingPurchase.count(), prisma.purchaseReceipt.count(), prisma.requestRecord.count(), prisma.requestItem.count(), prisma.userBranchScope.count()]),
    ]);
    const after = serializable({ items, branches, branchItems, categories, units, itemUnits, suppliers, itemSuppliers, counts });
    const checks = {};
    for (const [key, before] of Object.entries(bundle.protectedBefore)) checks[`${key}Unchanged`] = digest(after[key]) === digest(before);
    const active = after.branchItems.filter(link => link.status === "active" && !link.deletedAt);
    const targetPairs = new Set(bundle.expectedActiveLinks.map(pairKey));
    checks.activePairsMatch = active.length === targetPairs.size && active.every(link => targetPairs.has(pairKey(link)));
    const removedIds = new Set(bundle.deactivate.map(link => link.id));
    checks.onlyOwnedLinksChanged = beforeLinks.filter(link => !removedIds.has(link.id)).every(link => digest(serializable(link)) === digest(after.branchItems.find(row => row.id === link.id)));
    checks.linksRetained = after.branchItems.length === beforeLinks.length;
    const report = { operationId: bundle.operationId, originalOperationId: bundle.originalOperationId, from, finishedAt: new Date().toISOString(),
      deactivated, checks, summary: bundle.summary, after };
    await writeFile(resolve(directory, `period-${from}-applied.json`), JSON.stringify(report, null, 2), "utf8");
    if (Object.values(checks).some(value => value !== true)) throw new Error("Period refinement requires review; inspect the saved verification report.");
    console.log(JSON.stringify({ event: "branch_period_finished", from, deactivated, summary: report.summary, checks }));
  }
} catch (error) {
  let message = error instanceof Error ? error.message : "Period refinement failed.";
  message = message.replace(/mysql:\/\/[^\s]+/g, "[database URL redacted]");
  if (url?.password) message = message.replaceAll(url.password, "[redacted]").replaceAll(decodeURIComponent(url.password), "[redacted]");
  console.error(JSON.stringify({ error: error?.name ?? "Error", code: error?.code ?? error?.errorCode ?? null, message })); process.exitCode = 1;
} finally { if (prisma) await prisma.$disconnect(); }
