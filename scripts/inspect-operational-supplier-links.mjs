import { PrismaClient } from "@prisma/client";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const rawUrl = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
if (!rawUrl) throw new Error("Database configuration is missing.");
const url = new URL(rawUrl);
url.searchParams.delete("ssl");
url.searchParams.set("sslaccept", "strict");
url.searchParams.set("connection_limit", "1");
url.searchParams.set("connect_timeout", "20");
const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
try {
  const [items, suppliers, categories, units, branchItems, branches, historicalLines, historicalDocuments] = await Promise.all([
    prisma.item.findMany({ select: { id: true, sku: true, barcode: true, nameAr: true, nameEn: true, nameUr: true,
      categoryId: true, defaultSupplierId: true, status: true, deletedAt: true,
      supplierLinks: { select: { supplierId: true } }, itemUnits: { select: { id: true, unitId: true, isBaseUnit: true, conversionFactorToBase: true, status: true } } } }),
    prisma.supplier.findMany({ select: { id: true, supplierCode: true, supplierName: true, taxNumber: true, status: true, deletedAt: true } }),
    prisma.category.findMany(), prisma.unit.findMany(),
    prisma.branchItem.findMany({ orderBy: { id: "asc" } }),
    prisma.branch.findMany({ select: { id: true, code: true, nameAr: true, status: true }, orderBy: { id: "asc" } }),
    prisma.historicalDocumentLine.count(), prisma.historicalDocument.count(),
  ]);
  const result = { capturedAt: new Date().toISOString(), database: url.pathname.slice(1),
    counts: { items: items.length, suppliers: suppliers.length, categories: categories.length, units: units.length,
      supplierLinks: items.reduce((total, item) => total + item.supplierLinks.length, 0),
      defaults: items.filter(item => item.defaultSupplierId).length, branchItems: branchItems.length,
      branches: branches.length, historicalLines, historicalDocuments },
    items, suppliers, categories, units, branchItems, branches };
  const directory = resolve(".backups/operational-supplier-links");
  await mkdir(directory, { recursive: true });
  const path = resolve(directory, "inventory.json");
  await writeFile(path, JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify({ counts: result.counts, inventory: path }));
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof Error ? error.name : "Database inspection failed", code: error?.code ?? error?.errorCode ?? null }));
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
