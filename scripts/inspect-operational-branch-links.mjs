import { PrismaClient } from "@prisma/client";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

const rawUrl = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
if (!rawUrl) throw new Error("Database configuration is missing.");
const url = new URL(rawUrl);
if (url.pathname !== "/REQUEST") throw new Error("Inspection is limited to the authorized REQUEST database.");
url.searchParams.delete("ssl");
url.searchParams.set("sslaccept", "strict");
url.searchParams.set("connection_limit", "1");
url.searchParams.set("connect_timeout", "20");
url.searchParams.set("pool_timeout", "60");
const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
const serializable = value => JSON.parse(JSON.stringify(value));
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
try {
  const [items, branches, branchItems, categories, units, itemUnits, suppliers, itemSuppliers, sourceLines, audits, counts] = await Promise.all([
    prisma.item.findMany({ orderBy: { id: "asc" } }),
    prisma.branch.findMany({ orderBy: { id: "asc" } }),
    prisma.branchItem.findMany({ orderBy: { id: "asc" } }),
    prisma.category.findMany({ orderBy: { id: "asc" } }),
    prisma.unit.findMany({ orderBy: { id: "asc" } }),
    prisma.itemUnit.findMany({ orderBy: { id: "asc" } }),
    prisma.supplier.findMany({ orderBy: { id: "asc" } }),
    prisma.itemSupplier.findMany({ orderBy: [{ itemId: "asc" }, { supplierId: "asc" }] }),
    prisma.historicalDocumentLine.findMany({
      where: { document: { kind: { in: ["purchase", "transfer"] } } },
      select: { id: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true,
        document: { select: { id: true, kind: true, number: true, documentDate: true, sourceStatus: true,
          supplier: { select: { name: true } }, branch: { select: { name: true } }, warehouse: { select: { name: true } } } } },
      orderBy: { id: "asc" },
    }),
    prisma.auditLog.findMany({ where: { entityType: { in: ["historical_supplier_activation", "historical_branch_activation"] } },
      select: { id: true, action: true, entityType: true, afterData: true }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }] }),
    Promise.all([prisma.historicalDocument.count(), prisma.historicalDocumentLine.count(), prisma.openingPurchase.count(),
      prisma.purchaseReceipt.count(), prisma.requestRecord.count(), prisma.requestItem.count(), prisma.userBranchScope.count()]),
  ]);
  const inventory = serializable({ items, branches, branchItems, categories, units, itemUnits, suppliers, itemSuppliers });
  const protectedState = serializable({ units, itemUnits, suppliers, itemSuppliers, counts });
  const result = { capturedAt: new Date().toISOString(), target: { host: url.hostname, database: "REQUEST" }, inventory,
    sourceLines: serializable(sourceLines), auditMappings: audits.map(row => row.afterData),
    audits: serializable(audits), protectedState, protectedDigest: digest(protectedState) };
  const directory = resolve(".backups/operational-branch-links");
  await mkdir(directory, { recursive: true });
  const output = resolve(directory, process.argv.includes("--after") ? "after-inventory.json" : "inventory.json");
  await writeFile(output, JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify({ inventory: output, counts: { items: items.length, branches: branches.length, branchItems: branchItems.length,
    sourceLines: sourceLines.length, audits: audits.length, units: units.length, itemUnits: itemUnits.length,
    supplierLinks: itemSuppliers.length, historicalDocuments: counts[0], historicalLines: counts[1],
    openingPurchases: counts[2], purchaseReceipts: counts[3], requests: counts[4], requestItems: counts[5], userScopes: counts[6] },
    branchNames: branches.map(branch => ({ code: branch.code, name: branch.nameAr, status: branch.status })) }));
} catch (error) {
  let message = error instanceof Error ? error.message : "Inspection failed.";
  message = message.replace(/mysql:\/\/[^\s]+/g, "[database URL redacted]");
  if (url.password) message = message.replaceAll(url.password, "[redacted]").replaceAll(decodeURIComponent(url.password), "[redacted]");
  console.error(JSON.stringify({ error: error?.name ?? "Inspection failed", code: error?.code ?? error?.errorCode ?? null, message }));
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
