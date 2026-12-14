import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { secureMysqlUrl } from "../apps/api/src/config.js";

const targetUrl = process.env.TARGET_TIDB_DATABASE_URL ?? process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
const prisma = targetUrl ? new PrismaClient({ datasources: { db: { url: secureMysqlUrl(targetUrl) } } }) : null;
const appUrl = process.env.APP_DATABASE_URL ?? process.env.DATABASE_URL;
const appPrisma = appUrl ? new PrismaClient({ datasources: { db: { url: secureMysqlUrl(appUrl) } } }) : null;
const applicationTables = new Set(["users", "roles", "permissions", "role_permissions", "user_roles", "branches", "user_branch_scopes", "categories", "items", "units", "item_units", "item_suppliers", "branch_items", "suppliers", "requests", "request_items", "request_approvals", "request_status_history", "audit_logs", "notifications", "server_sessions", "document_number_sequences", "purchase_plans", "purchase_allocations", "purchase_sheets", "purchase_receipts", "opening_purchases", "_prisma_migrations"]);

afterAll(async () => {
  await prisma?.$disconnect();
  await appPrisma?.$disconnect();
});

async function assertConnectedDatabase(client: PrismaClient, url: string) {
  const name = new URL(url).pathname.slice(1);
  const rows = await client.$queryRaw<Array<{ databaseName: string | null }>>`SELECT DATABASE() AS databaseName`;
  expect(rows).toHaveLength(1);
  // Windows MySQL canonicalizes schema names on disk. Never relax the target check for a live database.
  if (process.env.RUN_DATABASE_TESTS === "1" && /^REQUEST_verify_[a-f0-9]{8}$/.test(name) && rows[0]?.databaseName !== name) {
    const [settings] = await client.$queryRaw<Array<{ mode: number | bigint }>>`SELECT @@lower_case_table_names AS mode`;
    expect(Number(settings?.mode)).toBe(1);
    expect(rows[0]?.databaseName).toBe(name.toLowerCase());
    return;
  }
  expect(rows[0]?.databaseName).toBe(name);
}

describe("TiDB target migration connection", () => {
  it("accepts the protected target connection through a TLS read-only probe", async () => {
    expect(targetUrl).toBeTruthy();
    await assertConnectedDatabase(prisma!, targetUrl!);
  }, 60_000);

  it("accepts the managed application database secret through a TLS read-only probe", async () => {
    expect(appUrl).toBeTruthy();
    await assertConnectedDatabase(appPrisma!, appUrl!);
  }, 60_000);

  it("reads the target table inventory without writing data", async () => {
    const tables = await prisma!.$queryRaw<Array<{ tableName: string }>>`SELECT table_name AS tableName FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name`;
    const existingApplicationTables = tables.map((table) => table.tableName).filter((table) => applicationTables.has(table));
    console.log(JSON.stringify({ event: "target_tidb_read_only_inventory", databaseTableCount: tables.length, applicationTableCount: existingApplicationTables.length, applicationTables: existingApplicationTables }));
    expect(existingApplicationTables).toEqual([...applicationTables].sort());
  }, 60_000);
});
