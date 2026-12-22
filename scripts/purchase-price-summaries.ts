import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Prisma, PrismaClient } from "@prisma/client";
import { rebuildPriceBatch } from "../apps/api/src/purchase-price-summaries.js";
import { HistoricalItemPurchaseHistory } from "../apps/api/src/historical-item-purchases.js";

// Run after deployment of the tables. Never default to a live target or to write mode.
async function run() {
  const [mode, target, ...extra] = process.argv.slice(2);
  if (!target || extra.length || (mode !== "--apply" && mode !== "--verify"))
    throw new Error("Expected --verify or --apply and an explicit database name.");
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
    const revision = async () => (await db.purchasePriceState.findUniqueOrThrow({ where: { id: 1 } })).revision;
    const start = await revision();
    const items = await db.item.findMany({ select: { id: true }, orderBy: { id: "asc" } });
    const history = new HistoricalItemPurchaseHistory();
    const totals: Record<string, number> = {};
    const size = 150;
    for (let i = 0; i < items.length; i += size) {
      const ids = items.slice(i, i + size).map(row => row.id);
      const { revision: current, ...stats } = await db.$transaction(async tx => {
        const batch = await rebuildPriceBatch(tx, ids, mode === "--apply", history);
        if (batch.revision !== start) throw new Error("History changed. Repeat the run.");
        return batch;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 120000 });
      for (const [key, value] of Object.entries(stats)) totals[key] = (totals[key] ?? 0) + value;
      if ((i / size + 1) % 5 === 0) console.log(JSON.stringify({ revision: current, checked: i + ids.length, pairs: totals.pairs }));
    }
    if (await revision() !== start) throw new Error("History changed. Repeat the run.");
    console.log(JSON.stringify({ mode, revision: start, items: items.length, ...totals }));
    if (totals.mismatches) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

run().catch(error => {
  const message = String(error.message);
  const safe = /^(?:Expected --verify|Unexpected database target|History changed|Summary verification failed|A purchase total cannot)/.test(message);
  console.error("Price summary job stopped.", safe ? message : error.code ?? error.name, error.meta?.code ?? "");
  process.exitCode = 1;
});
