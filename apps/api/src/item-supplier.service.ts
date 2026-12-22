import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type RequestItem } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";

type CurrentSelection = {
  linkId: string; itemId: string; supplierId: string; supplierCode: string; supplierName: string;
  itemUnitId: string | null; factor: Prisma.Decimal | null;
};
type SavedLine = Pick<RequestItem, "id" | "requestedQuantity" | "branchItemIdSnapshot" | "itemIdSnapshot"
  | "itemUnitIdSnapshot" | "supplierIdSnapshot" | "supplierCodeSnapshot" | "supplierNameSnapshot"
  | "conversionFactorSnapshot" | "baseQuantitySnapshot">;
type SubmissionRow = SavedLine & (CurrentSelection | { [K in keyof CurrentSelection]: null });

const selectionColumns = Prisma.sql`
  bi.id AS linkId, i.id AS itemId, s.id AS supplierId,
  s.supplier_code AS supplierCode, s.supplier_name AS supplierName,
  iu.id AS itemUnitId, iu.conversion_factor_to_base AS factor`;
const activeCatalogue = Prisma.sql`
  branch_items bi
  JOIN branches b ON b.id = bi.branch_id AND b.status = 'active'
  JOIN items i ON i.id = bi.item_id AND i.status = 'active' AND i.deleted_at IS NULL
  JOIN categories c ON c.id = i.category_id AND c.status = 'active' AND c.deleted_at IS NULL
  JOIN suppliers s ON s.id = i.default_supplier_id AND s.status = 'active' AND s.deleted_at IS NULL`;
const activeLink = Prisma.sql`bi.status = 'active' AND bi.deleted_at IS NULL`;

function cartInputs(rows: (CurrentSelection | SubmissionRow)[]) {
  type Link = { itemId: string; supplierId: string; supplier: { supplierCode: string; supplierName: string } };
  const links = new Map<string, Link>();
  const units = new Map<string, { itemId: string; conversionFactorToBase: Prisma.Decimal }>();
  for (const row of rows) {
    if (row.linkId === null) continue;
    const { linkId, itemId, supplierId, supplierCode, supplierName, itemUnitId, factor } = row;
    links.set(linkId, { itemId, supplierId, supplier: { supplierCode, supplierName } });
    if (itemUnitId && factor) units.set(itemUnitId, { itemId, conversionFactorToBase: factor });
  }
  return { links, units };
}

@Injectable()
export class ItemSupplierService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async resolveForBranchItem(
    tx: Prisma.TransactionClient,
    branchItemId: string,
    branchId?: string,
  ) {
    return (await this.resolveCartInputs(tx, [branchItemId], [], branchId)).links.get(branchItemId) ?? null;
  }

  // Read the current branch links, suppliers and selected units in one trip.
  // Keep a valid link even if its requested unit is invalid, for a precise error.
  async resolveCartInputs(tx: Prisma.TransactionClient, ids: string[], unitIds: string[], branchId?: string) {
    if (!ids.length) return cartInputs([]);
    const rows = await tx.$queryRaw<CurrentSelection[]>`
      SELECT ${selectionColumns} FROM ${activeCatalogue}
      LEFT JOIN item_units iu ON iu.item_id = i.id AND iu.status = 'active'
        AND ${unitIds.length ? Prisma.sql`iu.id IN (${Prisma.join(unitIds)})` : Prisma.sql`1 = 0`}
      WHERE bi.id IN (${Prisma.join(ids)}) AND ${activeLink}
        ${branchId === undefined ? Prisma.empty : Prisma.sql`AND bi.branch_id = ${branchId}`}`;
    return cartInputs(rows);
  }

  async submissionInputs(tx: Prisma.TransactionClient, requestId: string, branchId: string) {
    // Start with every active line. A stale catalogue link must fail validation,
    // never disappear from a partially valid cart through an inner join.
    const lines = await tx.$queryRaw<SubmissionRow[]>`
      SELECT l.id, l.requested_quantity AS requestedQuantity,
             l.branch_item_id_snapshot AS branchItemIdSnapshot, l.item_id_snapshot AS itemIdSnapshot,
             l.item_unit_id_snapshot AS itemUnitIdSnapshot, l.supplier_id_snapshot AS supplierIdSnapshot,
             l.supplier_code_snapshot AS supplierCodeSnapshot, l.supplier_name_snapshot AS supplierNameSnapshot,
             l.conversion_factor_snapshot AS conversionFactorSnapshot, l.base_quantity_snapshot AS baseQuantitySnapshot,
             ${selectionColumns}
      FROM request_items l
      LEFT JOIN (${activeCatalogue}) ON bi.id = l.branch_item_id_snapshot
        AND bi.branch_id = ${branchId} AND ${activeLink}
      LEFT JOIN item_units iu ON iu.id = l.item_unit_id_snapshot AND iu.item_id = i.id AND iu.status = 'active'
      WHERE l.request_id = ${requestId} AND l.line_status = 'active'
      ORDER BY l.id`;
    return { lines, ...cartInputs(lines) };
  }
}
