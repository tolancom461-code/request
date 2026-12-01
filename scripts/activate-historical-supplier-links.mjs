import { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  planHistoricalSupplierActivation,
  HistoricalSupplierActivationService,
} from "../apps/api/src/historical-supplier-activation.ts";

const args = process.argv.slice(2);
const applying = args.includes("--apply");
const flag = name => {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const directory = resolve(".backups/operational-supplier-links");
const planPath = resolve(flag("--plan") ?? `${directory}/plan.json`);
const progressPath = resolve(`${planPath}.progress.json`);
const rawUrl = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
if (!rawUrl) throw new Error("Database configuration is missing.");
const url = new URL(rawUrl);
if (url.pathname !== "/REQUEST") throw new Error("This operation is limited to the authorized REQUEST database.");
url.searchParams.delete("ssl");
url.searchParams.set("sslaccept", "strict");
url.searchParams.set("connection_limit", "1");
url.searchParams.set("connect_timeout", "20");
url.searchParams.set("pool_timeout", "60");
const target = { host: url.hostname, database: url.pathname.slice(1) };
const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
const serializable = value => JSON.parse(JSON.stringify(value));
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function inventory() {
  const [items, suppliers, categories, itemSuppliers] = await Promise.all([
    prisma.item.findMany(), prisma.supplier.findMany(), prisma.category.findMany(), prisma.itemSupplier.findMany(),
  ]);
  return serializable({ items, suppliers, categories, itemSuppliers });
}

async function sourceLines() {
  const lines = await prisma.historicalDocumentLine.findMany({
    where: { document: { kind: "purchase" } },
    select: { id: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true,
      document: { select: { id: true, kind: true, number: true, documentDate: true, sourceStatus: true,
        supplier: { select: { name: true } }, branch: { select: { name: true } }, warehouse: { select: { name: true } } } } },
    orderBy: { id: "asc" },
  });
  return serializable(lines);
}

async function protectedState() {
  const [branches, branchItems, units, itemUnits, openingPurchases, receipts, historicalDocuments, historicalLines] = await Promise.all([
    prisma.branch.findMany({ orderBy: { id: "asc" } }), prisma.branchItem.findMany({ orderBy: { id: "asc" } }),
    prisma.unit.findMany({ orderBy: { id: "asc" } }), prisma.itemUnit.findMany({ orderBy: { id: "asc" } }),
    prisma.openingPurchase.count(), prisma.purchaseReceipt.count(), prisma.historicalDocument.count(), prisma.historicalDocumentLine.count(),
  ]);
  return serializable({ branches, branchItems, units, itemUnits, openingPurchases, receipts, historicalDocuments, historicalLines });
}

try {
  await mkdir(directory, { recursive: true });
  if (!applying) {
    const [lines, current, protectedBefore] = await Promise.all([sourceLines(), inventory(), protectedState()]);
    const plan = planHistoricalSupplierActivation(lines, current);
    const bundle = { target, preparedAt: new Date().toISOString(), plan,
      baseline: current, protectedBefore, protectedDigest: digest(protectedBefore) };
    await writeFile(planPath, JSON.stringify(bundle, null, 2), "utf8");
    console.log(JSON.stringify({ mode: "preview", planPath, operationId: plan.operationId,
      sourceFingerprint: plan.sourceFingerprint, summary: plan.summary }));
  } else {
    const bundle = JSON.parse(await readFile(planPath, "utf8"));
    if (digest(bundle.target) !== digest(target)) throw new Error("The plan targets a different database.");
    if (!flag("--fingerprint") || flag("--fingerprint") !== bundle.plan.sourceFingerprint) {
      throw new Error("Apply requires the source fingerprint printed by the reviewed preview.");
    }
    const liveSource = await sourceLines();
    const livePlan = planHistoricalSupplierActivation(liveSource, await inventory(), { operationId: bundle.plan.operationId });
    if (livePlan.sourceFingerprint !== bundle.plan.sourceFingerprint) throw new Error("Historical purchases changed. Prepare a new preview.");
    const service = new HistoricalSupplierActivationService(prisma);
    let progress;
    try { progress = JSON.parse(await readFile(progressPath, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; progress = { operationId: bundle.plan.operationId, nextOffset: 0, batches: [] }; }
    if (progress.operationId !== bundle.plan.operationId) throw new Error("The checkpoint belongs to a different operation.");
    while (true) {
      const result = await service.applyNext(bundle.plan, { type: "system", userId: null }, { offset: progress.nextOffset, batchSize: 100 });
      progress.nextOffset = result.nextOffset;
      progress.batches.push(result);
      progress.updatedAt = new Date().toISOString();
      await writeFile(progressPath, JSON.stringify(progress, null, 2), "utf8");
      console.log(JSON.stringify({ event: "supplier_links_batch", ...result }));
      if (result.done) break;
    }
    const [after, protectedAfter] = await Promise.all([inventory(), protectedState()]);
    const protectedUnchanged = digest(protectedAfter) === bundle.protectedDigest;
    await writeFile(resolve(directory, "after.json"), JSON.stringify({ operationId: bundle.plan.operationId,
      finishedAt: new Date().toISOString(), after, protectedAfter, protectedUnchanged }, null, 2), "utf8");
    if (!protectedUnchanged) throw new Error("The protected branch/unit/history snapshot changed; inspect the verification output.");
    console.log(JSON.stringify({ event: "supplier_links_finished", operationId: bundle.plan.operationId,
      protectedUnchanged, counts: { items: after.items.length, suppliers: after.suppliers.length,
        links: after.itemSuppliers.length, defaults: after.items.filter(item => item.defaultSupplierId).length } }));
  }
} catch (error) {
  let message = error instanceof Error ? error.message : "Operation failed.";
  message = message.replace(/mysql:\/\/[^\s]+/g, "[database URL redacted]");
  if (url.password) message = message.replaceAll(url.password, "[redacted]").replaceAll(decodeURIComponent(url.password), "[redacted]");
  console.error(JSON.stringify({ error: error?.name ?? "Error", code: error?.code ?? error?.errorCode ?? null, message }));
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
