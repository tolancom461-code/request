import { Prisma } from "@prisma/client";
import type { BranchScope } from "./security.js";
import type { ReportInput } from "./reports.service.js";
import type { QuantityKind } from "./quantity-summaries.js";

type Total = {
  movement: QuantityKind; branchLabel: string | null; sku: string | null;
  itemName: string; supplierName: string | null; unit: string; quantity: Prisma.Decimal;
  documents: bigint; documentNumber: string | null;
};

export async function quantityReport(tx: Prisma.TransactionClient, scope: BranchScope, input: ReportInput) {
  const where: Prisma.Sql[] = [Prisma.sql`q.occurred_at BETWEEN ${input.from} AND ${input.to}`];
  // The controller validates selected branches. Keep the account boundary here as well.
  if (!scope.isSystemAdmin) {
    if (!scope.branchIds.length) return { total: 0, data: [], page: input.page, pageSize: input.pageSize };
    where.push(Prisma.sql`q.branch_id IN (${Prisma.join(scope.branchIds)})`);
  }
  if (input.branchId) where.push(Prisma.sql`q.branch_id = ${input.branchId}`);
  if (input.movement) where.push(Prisma.sql`q.kind = ${input.movement}`);
  if (input.statuses?.length) where.push(Prisma.sql`r.status IN (${Prisma.join(input.statuses)})`);
  if (input.search) {
    const term = input.search;
    where.push(Prisma.sql`(LOCATE(${term}, q.sku) OR LOCATE(${term}, q.name) OR LOCATE(${term}, q.supplier)
      OR LOCATE(${term}, q.number) OR LOCATE(${term}, r.request_number) OR LOCATE(${term}, q.source_branch)
      OR LOCATE(${term}, b.code) OR LOCATE(${term}, b.name_ar) OR LOCATE(${term}, b.name_en) OR LOCATE(${term}, b.name_ur))`);
  }
  const split = input.byDocument ? Prisma.sql`, q.document_id` : Prisma.empty;
  const grouped = Prisma.sql`
    SELECT q.kind AS movement, COALESCE(CONCAT(b.code, ' · ', b.name_ar), q.source_branch) AS branchLabel,
      q.sku, q.name AS itemName, q.supplier AS supplierName, q.unit, SUM(q.quantity) AS quantity,
      COUNT(DISTINCT q.document_id) AS documents,
      CASE WHEN COUNT(DISTINCT q.document_id)=1 THEN NULLIF(MAX(q.number),'') END AS documentNumber,
      q.branch_id, q.item_id, q.supplier_id, MAX(q.occurred_at) AS latest, MIN(q.document_id) AS firstId
    FROM report_quantity_summaries q
    LEFT JOIN branches b ON b.id=q.branch_id
    LEFT JOIN requests r ON r.id=q.request_id
    WHERE ${Prisma.join(where," AND ")}
    GROUP BY q.kind, q.branch_id, b.code, b.name_ar, q.source_branch, q.item_id, q.sku, q.name,
             q.supplier_id, q.supplier, q.unit, BINARY q.unit, BINARY q.name, BINARY q.sku ${split}`;
  const rows = await tx.$queryRaw<(Total & { total: bigint; latest: Date })[]>`
    SELECT movement, branchLabel, sku, itemName, supplierName, unit, quantity, documents, documentNumber,
      latest, COUNT(*) OVER () AS total FROM (${grouped}) g
    ORDER BY latest DESC, movement, branchLabel, itemName, sku, supplierName, unit, branch_id, item_id,
      supplier_id, firstId, BINARY unit, BINARY itemName, BINARY sku
    LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}`;
  const total = rows.length ? Number(rows[0].total) : input.page === 1 ? 0 :
    Number((await tx.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM (${grouped}) g`)[0].n);
  return { page: input.page, pageSize: input.pageSize, total,
    data: rows.map(({ total: _, quantity, documents, latest, ...row }) => ({
      ...row, quantity: quantity.toFixed(), documents: Number(documents),
      ...(input.byDocument && { movementDate: new Date(latest.getTime() + 3 * 3600_000).toISOString().slice(0, 10) }),
    })) };
}
