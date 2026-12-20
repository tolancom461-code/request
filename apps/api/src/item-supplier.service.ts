import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";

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
    type Link = { itemId: string; supplierId: string; supplier: { supplierCode: string; supplierName: string } };
    const links = new Map<string, Link>();
    const units = new Map<string, { itemId: string; conversionFactorToBase: Prisma.Decimal }>();
    if (!ids.length) return { links, units };
    const rows = await tx.$queryRaw<Array<{
      linkId: string; itemId: string; supplierId: string; supplierCode: string; supplierName: string;
      itemUnitId: string | null; factor: Prisma.Decimal | null;
    }>>`
      SELECT bi.id AS linkId, i.id AS itemId, s.id AS supplierId,
             s.supplier_code AS supplierCode, s.supplier_name AS supplierName,
             iu.id AS itemUnitId, iu.conversion_factor_to_base AS factor
      FROM branch_items bi
      JOIN branches b ON b.id = bi.branch_id AND b.status = 'active'
      JOIN items i ON i.id = bi.item_id AND i.status = 'active' AND i.deleted_at IS NULL
      JOIN categories c ON c.id = i.category_id AND c.status = 'active' AND c.deleted_at IS NULL
      JOIN suppliers s ON s.id = i.default_supplier_id AND s.status = 'active' AND s.deleted_at IS NULL
      LEFT JOIN item_units iu ON iu.item_id = i.id AND iu.status = 'active'
        AND ${unitIds.length ? Prisma.sql`iu.id IN (${Prisma.join(unitIds)})` : Prisma.sql`1 = 0`}
      WHERE bi.id IN (${Prisma.join(ids)}) AND bi.status = 'active' AND bi.deleted_at IS NULL
        ${branchId === undefined ? Prisma.empty : Prisma.sql`AND bi.branch_id = ${branchId}`}`;
    for (const { linkId, itemId, supplierId, supplierCode, supplierName, itemUnitId, factor } of rows) {
      links.set(linkId, { itemId, supplierId, supplier: { supplierCode, supplierName } });
      if (itemUnitId && factor) units.set(itemUnitId, { itemId, conversionFactorToBase: factor });
    }
    return { links, units };
  }
}
