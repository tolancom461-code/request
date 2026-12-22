import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it } from "vitest";
import { secureMysqlUrl } from "../apps/api/src/config.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(new URL(url).pathname) || url !== process.env.DATABASE_URL) {
  throw new Error("An isolated verification database is required");
}
const db = new PrismaClient({ datasources: { db: { url: secureMysqlUrl(url) } } });
afterAll(() => db.$disconnect());

// Check the deployed keys, not optimizer choices which depend on row counts and statistics.
it.each([
  ["historical_document_lines", "hist_lines_source_code_doc_idx", ["source_code", "document_id"]],
  ["historical_documents", "hist_docs_date_number_id_idx", ["document_date", "number", "id"]],
  ["audit_logs", "audit_logs_time_id_idx", ["occurred_at", "id"]],
  ["requests", "requests_status_updated_id_idx", ["status", "updated_at", "id"]],
] as const)("DB-002: %s has the ordered, non-unique key %s", async (table, index, columns) => {
  const rows = await db.$queryRaw<{ field_name: string }[]>`
    SELECT COLUMN_NAME AS field_name FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table} AND INDEX_NAME = ${index}
      AND NON_UNIQUE = 1 AND SUB_PART IS NULL AND IS_VISIBLE = 'YES'
    ORDER BY SEQ_IN_INDEX`;
  expect(rows.map(row => row.field_name)).toEqual(columns);
});
