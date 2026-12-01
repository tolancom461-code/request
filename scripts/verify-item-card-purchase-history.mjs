import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";

const apiRequire = createRequire(new URL("../apps/api/package.json", import.meta.url));
apiRequire("reflect-metadata");
const { PurchaseService } = await import("../apps/api/dist/purchase.service.js");

const expectedIndex = process.argv.indexOf("--expected");
if (expectedIndex < 0 || !process.argv[expectedIndex + 1]) throw new Error("Provide the independently checked expected JSON report with --expected.");
const expected = JSON.parse(await readFile(resolve(process.argv[expectedIndex + 1]), "utf8"));
const rawUrl = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
if (!rawUrl) throw new Error("Database configuration is missing.");
const url = new URL(rawUrl);
if (url.pathname !== "/REQUEST") throw new Error("Verification is limited to REQUEST.");
url.searchParams.delete("ssl");
url.searchParams.set("sslaccept", "strict");
url.searchParams.set("connection_limit", "1");
url.searchParams.set("connect_timeout", "20");
url.searchParams.set("pool_timeout", "60");
const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
const history = new PurchaseService(prisma, {}, {});
const report = { checkedAt: new Date().toISOString(), samples: [], dateFilters: [], supplierFilters: [], nativeHistory: null };
try {
  for (const sample of expected.samples) {
    const result = await history.history(sample.itemId, 1);
    assert.equal(result.total, sample.rows, `Purchase count for ${sample.code}/${sample.name}`);
    assert.equal(result.purchases.length, Math.min(20, sample.rows));
    assert.ok(result.purchases.every(row => row.source === "historical"));
    assert.equal(new Set(result.purchases.map(row => row.supplierId)).size, sample.suppliers);
    const latest = sample.latest[0];
    const first = result.purchases[0];
    for (const [field, actual, wanted] of [
      ["date", first.purchasedOn, latest.date], ["document", first.documentNumber, latest.number],
      ["quantity", first.quantity, latest.quantity], ["cost", first.unitCost, latest.unitCost],
      ["unit", first.unitCode, latest.unit], ["supplier", first.supplierId, latest.supplierId],
      ["source row", first.sourceRow, latest.sourceRow],
    ]) assert.equal(actual, wanted, `${sample.code}: ${field}`);
    assert.ok(first.documentId && first.sourceUrl);
    report.samples.push({ itemId: sample.itemId, code: sample.code, total: result.total,
      suppliers: sample.suppliers, latestDocument: first.documentNumber, sourceRow: first.sourceRow,
      date: first.purchasedOn, quantity: first.quantity, unitCost: first.unitCost,
      unitCode: first.unitCode, historicalPriceGroups: result.historicalPrices.length });
    const supplierResult = await history.history(sample.itemId, 1, latest.supplierId);
    assert.ok(supplierResult.total > 0);
    assert.ok(supplierResult.purchases.every(row => row.supplierId === latest.supplierId));
    report.supplierFilters.push({ itemId: sample.itemId, supplierId: latest.supplierId, total: supplierResult.total });
  }
  const cream = expected.samples.find(sample => sample.code === "110273");
  if (cream) {
    const latest = cream.latest[0];
    const oneDay = await history.history(cream.itemId, 1, undefined, { from: latest.date, to: latest.date });
    assert.equal(oneDay.total, 1);
    assert.equal(oneDay.purchases[0].documentNumber, latest.number);
    const empty = await history.history(cream.itemId, 1, latest.supplierId, { from: "2030-01-01", to: "2030-01-01" });
    assert.equal(empty.total, 0);
    assert.equal(empty.purchases.length, 0);
    assert.ok(empty.suppliers.some(supplier => supplier.id === latest.supplierId));
    report.dateFilters.push({ itemId: cream.itemId, oneDay: oneDay.total, emptyFuture: empty.total, supplierKept: true });
  }
  const baseline = JSON.parse(await readFile(resolve(".backups/operational-supplier-links/plan.json"), "utf8"));
  const originalItem = baseline.baseline.items[0];
  if (originalItem) {
    const count = await prisma.openingPurchase.count({ where: { itemId: originalItem.id } });
    const result = await history.history(originalItem.id, 1);
    assert.equal(result.total, count);
    assert.ok(result.purchases.every(row => row.source !== "historical"));
    report.nativeHistory = { itemId: originalItem.id, total: result.total, source: "opening", historicalRows: 0 };
  }
  const directory = resolve(".backups/card-purchase-history");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "live-read-verification.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify({ verified: true, sampleCards: report.samples.length, supplierFilters: report.supplierFilters.length,
    dateFilters: report.dateFilters, nativeHistory: report.nativeHistory, report: resolve(directory, "live-read-verification.json") }));
} catch (error) {
  let message = error instanceof Error ? error.message : "Verification failed.";
  message = message.replace(/mysql:\/\/[^\s]+/g, "[database URL redacted]");
  if (url.password) message = message.replaceAll(url.password, "[redacted]").replaceAll(decodeURIComponent(url.password), "[redacted]");
  console.error(JSON.stringify({ error: error?.name ?? "Error", code: error?.code ?? error?.errorCode ?? null, message }));
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
