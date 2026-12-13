import { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { planHistoricalBranchActivation, HistoricalBranchActivationService } from "../apps/api/src/historical-branch-activation.ts";

const args = process.argv.slice(2);
const flag = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const applying = args.includes("--apply");
const directory = resolve(".backups/operational-branch-links");
const planPath = resolve(flag("--plan") ?? `${directory}/plan.json`);
const progressPath = `${planPath}.progress.json`;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const serializable = value => JSON.parse(JSON.stringify(value));
let prisma;
let url;

async function currentState() {
  const [items, branches, branchItems, categories, units, itemUnits, suppliers, itemSuppliers] = await Promise.all([
    prisma.item.findMany({ orderBy: { id: "asc" } }), prisma.branch.findMany({ orderBy: { id: "asc" } }),
    prisma.branchItem.findMany({ orderBy: { id: "asc" } }), prisma.category.findMany({ orderBy: { id: "asc" } }),
    prisma.unit.findMany({ orderBy: { id: "asc" } }), prisma.itemUnit.findMany({ orderBy: { id: "asc" } }),
    prisma.supplier.findMany({ orderBy: { id: "asc" } }),
    prisma.itemSupplier.findMany({ orderBy: [{ itemId: "asc" }, { supplierId: "asc" }] }),
  ]);
  return serializable({ items, branches, branchItems, categories, units, itemUnits, suppliers, itemSuppliers });
}

async function sourceLines() {
  return serializable(await prisma.historicalDocumentLine.findMany({
    where: { document: { kind: { in: ["purchase", "transfer"] } } },
    select: { id: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true,
      document: { select: { id: true, kind: true, number: true, documentDate: true, sourceStatus: true,
        supplier: { select: { name: true } }, branch: { select: { name: true } }, warehouse: { select: { name: true } } } } },
    orderBy: { id: "asc" },
  }));
}

try {
  await mkdir(directory, { recursive: true });
  if (!applying) {
    const snapshot = JSON.parse(await readFile(resolve(flag("--snapshot") ?? `${directory}/inventory.json`), "utf8"));
    const plan = planHistoricalBranchActivation(snapshot.sourceLines, { ...snapshot.inventory, auditMappings: snapshot.auditMappings });
    const bundle = { target: snapshot.target, preparedAt: new Date().toISOString(), plan, planDigest: digest(plan),
      baseline: snapshot.inventory, baselineDigest: digest(snapshot.inventory), sourceDigest: digest(snapshot.sourceLines),
      protectedBefore: snapshot.protectedState, protectedDigest: snapshot.protectedDigest };
    await writeFile(planPath, JSON.stringify(bundle, null, 2), "utf8");
    console.log(JSON.stringify({ mode: "preview", planPath, operationId: plan.operationId,
      sourceFingerprint: plan.sourceFingerprint, summary: plan.summary,
      branches: plan.branches.map(branch => ({ name: branch.nameAr, create: branch.create,
        linkedItems: plan.links.filter(link => link.branchId === branch.id).length })) }));
  } else {
    const bundle = JSON.parse(await readFile(planPath, "utf8"));
    if (digest(bundle.plan) !== bundle.planDigest) throw new Error("The reviewed plan was modified.");
    if (!flag("--fingerprint") || flag("--fingerprint") !== bundle.plan.sourceFingerprint) throw new Error("Apply requires the reviewed source fingerprint.");
    const rawUrl = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!rawUrl) throw new Error("Database configuration is missing.");
    url = new URL(rawUrl);
    if (url.pathname !== "/REQUEST" || digest(bundle.target) !== digest({ host: url.hostname, database: "REQUEST" })) throw new Error("The plan targets a different database.");
    url.searchParams.delete("ssl"); url.searchParams.set("sslaccept", "strict");
    url.searchParams.set("connection_limit", "1"); url.searchParams.set("connect_timeout", "20"); url.searchParams.set("pool_timeout", "60");
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    let progress;
    try { progress = JSON.parse(await readFile(progressPath, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const [liveSource, before] = await Promise.all([sourceLines(), currentState()]);
    if (digest(liveSource) !== bundle.sourceDigest) throw new Error("Source data changed. Prepare a fresh reviewed preview.");
    if (!progress && digest(before) !== bundle.baselineDigest) throw new Error("Operational data changed. Prepare a fresh reviewed preview.");
    if (progress && (progress.operationId !== bundle.plan.operationId || progress.planDigest !== bundle.planDigest)) throw new Error("The checkpoint belongs to another operation.");
    progress ??= { operationId: bundle.plan.operationId, planDigest: bundle.planDigest, nextOffset: 0, batches: [] };
    // Persist the start before any writes so a lost connection can resume the same audited plan.
    await writeFile(progressPath, JSON.stringify(progress, null, 2), "utf8");
    const service = new HistoricalBranchActivationService(prisma);
    while (true) {
      const result = await service.applyNext(bundle.plan, { type: "system", userId: null }, { offset: progress.nextOffset, batchSize: 100 });
      progress.nextOffset = result.nextOffset; progress.batches.push(result); progress.updatedAt = new Date().toISOString();
      await writeFile(progressPath, JSON.stringify(progress, null, 2), "utf8");
      console.log(JSON.stringify({ event: "branch_links_batch", ...result }));
      if (result.done) break;
    }
    const after = await currentState();
    const checks = {};
    for (const kind of ["items", "branches", "branchItems", "categories"]) {
      const byId = new Map(after[kind].map(row => [row.id, row]));
      checks[`${kind}Preserved`] = bundle.baseline[kind].every(row => digest(row) === digest(byId.get(row.id)));
    }
    for (const kind of ["units", "itemUnits", "suppliers", "itemSuppliers"]) checks[`${kind}Unchanged`] = digest(after[kind]) === digest(bundle.baseline[kind]);
    const pairs = new Set(after.branchItems.map(link => JSON.stringify([link.branchId, link.itemId])));
    checks.allPlannedLinksPresent = bundle.plan.links.every(link => pairs.has(JSON.stringify([link.branchId, link.itemId])));
    const counts = await Promise.all([prisma.historicalDocument.count(), prisma.historicalDocumentLine.count(), prisma.openingPurchase.count(),
      prisma.purchaseReceipt.count(), prisma.requestRecord.count(), prisma.requestItem.count(), prisma.userBranchScope.count()]);
    checks.protectedCountsUnchanged = digest(counts) === digest(bundle.protectedBefore.counts);
    checks.sourceUnchanged = digest(await sourceLines()) === bundle.sourceDigest;
    const report = { operationId: bundle.plan.operationId, sourceFingerprint: bundle.plan.sourceFingerprint,
      finishedAt: new Date().toISOString(), checks, after, counts };
    await writeFile(resolve(directory, "applied-report.json"), JSON.stringify(report, null, 2), "utf8");
    if (Object.values(checks).some(result => result !== true)) throw new Error("Verification needs review; inspect applied-report.json before further actions.");
    console.log(JSON.stringify({ event: "branch_links_finished", operationId: report.operationId, checks,
      counts: { branches: after.branches.length, items: after.items.length, branchItems: after.branchItems.length,
        linkedItems: new Set(after.branchItems.filter(link => link.status === "active" && !link.deletedAt).map(link => link.itemId)).size } }));
  }
} catch (error) {
  let message = error instanceof Error ? error.message : "Branch linking failed.";
  message = message.replace(/mysql:\/\/[^\s]+/g, "[database URL redacted]");
  if (url?.password) message = message.replaceAll(url.password, "[redacted]").replaceAll(decodeURIComponent(url.password), "[redacted]");
  console.error(JSON.stringify({ error: error?.name ?? "Error", code: error?.code ?? error?.errorCode ?? null, message }));
  process.exitCode = 1;
} finally { if (prisma) await prisma.$disconnect(); }
