import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Prisma, PrismaClient } from "@prisma/client";
import { checkQuantityBatch, collectQuantities, kinds } from "../apps/api/src/quantity-summaries.js";

// Run after deployment of the tables. Never default to a live target or to write mode.
async function run() {
  const [mode, target, ...extra] = process.argv.slice(2);
  if (!target || extra.length || !["--preview", "--verify", "--apply"].includes(mode))
    throw new Error("Expected --preview, --verify or --apply and an explicit database name.");
  const url = new URL(process.env.DATABASE_URL ||
    (target === "REQUEST" ? parseEnv(readFileSync(".env", "utf8")).DATABASE_URL : "") || "");
  const live = target === "REQUEST" && url.hostname.endsWith(".tidbcloud.com");
  const test = /^REQUEST_verify_[a-f0-9]{8}$/.test(target) && url.hostname === "127.0.0.1";
  if ((!live && !test) || url.protocol !== "mysql:" || url.pathname !== "/" + target ||
    url.searchParams.get("sslaccept") !== "strict" || url.searchParams.has("socket"))
    throw new Error("Unexpected database target.");
  const db = new PrismaClient({ datasources: { db: { url: url.href } }, log: [] });
  try {
    const [connected] = await db.$queryRaw<{ name: string }[]>`SELECT DATABASE() AS name`;
    // The local Windows test server folds schema names to lower case.
    if (connected?.name !== target && !(test && connected?.name === target.toLowerCase()))
      throw new Error("Unexpected database target.");
    const select = { id: true } as const;
    for (const kind of kinds) {
      const docs = kind === "requested" || kind === "approved" ?
        await db.requestRecord.findMany({ where: kind === "approved" ? { approvedAt: { not: null } } : { submittedAt: { not: null } }, select })
        : kind === "issued" ? await db.warehouseSheet.findMany({ select })
        : kind === "opening" ? await db.openingPurchase.findMany({ select })
        : kind === "received" ? await db.purchaseReceipt.findMany({ select })
        : await db.historicalDocument.findMany({ where: { kind: kind === "imported" ? "purchase" : "transfer" }, select });
      const ids = docs.map(d => d.id).sort();
      let discrepancies = 0, missing = 0, rows = 0, withoutRows = 0, unassignedTransfers = 0;
      const size = mode === "--apply" ? 80 : 300;
      for (let i = 0; i < ids.length; i += size) {
        const batch = ids.slice(i, i + size);
        if (mode === "--preview") {
          const data = await collectQuantities(db, kind, batch);
          rows += data.length;
          withoutRows += batch.length - new Set(data.map(d => d.documentId)).size;
          if (kind === "transfer") unassignedTransfers += data.filter(d => !d.branchId).length;
          continue;
        }
        const result = await db.$transaction(tx => checkQuantityBatch(tx, kind, batch, mode === "--apply"),
          { timeout: 120000, maxWait: 10000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
        if (!result.matched) discrepancies++;
        missing += result.missing;
        rows += result.rows;
        withoutRows += result.withoutRows;
      }
      const status = mode === "--preview" ? { unassignedTransfers } :
        { discrepancies, ...(mode === "--apply" ? { added: missing } : { missing }) };
      console.log(JSON.stringify({ mode, kind, documents: ids.length, rows, withoutRows, ...status }));
      if (discrepancies || (withoutRows && kind !== "transfer" && kind !== "imported")) process.exitCode = 1;
    }
  } finally {
    await db.$disconnect();
  }
}

run().catch(error => {
  console.error("Quantity check stopped.", error.code ?? error.name, error.meta?.code ?? "");
  process.exitCode = 1;
});
