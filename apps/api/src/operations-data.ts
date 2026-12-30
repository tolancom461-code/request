import { logoPath } from "./photo-manifest.js";
import { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export const orderFields = {
  id: true, requestNumber: true, createdByUserId: true, branchId: true,
  createdAt: true, approvedAt: true, rowVersion: true, status: true, fulfillmentKind: true, warehouseRunId: true,
} satisfies Prisma.RequestRecordSelect;
export const orderHeader = {
  ...orderFields,
  branch: { select: { id: true, code: true, nameAr: true, nameEn: true, nameUr: true } },
} satisfies Prisma.RequestRecordSelect;
type Header = Prisma.RequestRecordGetPayload<{ select: typeof orderHeader }>;

// Only fetch branches on this scoped page. A large logo crosses the connection once
// even when all 15 orders come from the same branch.
export async function inboxBranches(tx: Tx, orders: Omit<Header, "branch">[]) {
  const logos: Record<string, string | null> = {};
  if (!orders.length) return { headers: [], logos };
  const ids = [...new Set(orders.map(r => r.branchId))];
  const rows = await tx.$queryRaw<(Header["branch"] & { settingsId: string | null; logo: string | null })[]>`
    SELECT b.id, b.code, b.name_ar AS nameAr, b.name_en AS nameEn, b.name_ur AS nameUr,
           s.branch_id AS settingsId,
           CASE WHEN s.logo_data_url LIKE 'data:image/webp;%' THEN SHA2(s.logo_data_url,256)
                ELSE s.logo_data_url END AS logo
    FROM branches b LEFT JOIN branch_pos_settings s ON s.branch_id = b.id
    WHERE b.id IN (${Prisma.join(ids)})`;
  const branches = new Map(rows.map(({ settingsId, logo, ...branch }) => {
    if (settingsId) logos[settingsId] = logo && /^[a-f0-9]{64}$/.test(logo) ? logoPath(settingsId,logo) : logo;
    return [branch.id, branch] as const;
  }));
  const headers = orders.map(order => {
    const branch = branches.get(order.branchId);
    if (!branch) throw new Error("Missing branch for a scoped request.");
    return { ...order, branch };
  });
  return { headers, logos };
}

type Detail = {
  requestId: string; id: string; requestedQuantity: Prisma.Decimal; conversionFactorSnapshot: Prisma.Decimal;
  itemUnitIdSnapshot: string; unitAr: string; unitEn: string | null;
  itemId: string; sku: string; barcode: string | null; nameAr: string; nameEn: string | null;
  nameUr: string | null; imageObjectKey: string | null; defaultSupplierId: string | null;
};
function line(row: Detail) {
  const { requestId, id, requestedQuantity, conversionFactorSnapshot, itemUnitIdSnapshot,
    unitAr, unitEn, itemId, ...item } = row;
  return {
    id, requestedQuantity, conversionFactorSnapshot, itemUnitIdSnapshot,
    itemUnitSnapshot: { unit: { nameAr: unitAr, nameEn: unitEn } },
    itemSnapshot: { id: itemId, ...item },
  };
}
export type OrderRow = Header & { items: ReturnType<typeof line>[] };

// Headers come only from the scoped request query in the same transaction.
// Preserve empty orders (validation must reject them) and the stable line order.
export async function withLines(tx: Tx, headers: Header[]): Promise<OrderRow[]> {
  if (!headers.length) return [];
  const rows = await tx.$queryRaw<Detail[]>`
    SELECT l.request_id AS requestId, l.id, l.requested_quantity AS requestedQuantity,
           l.conversion_factor_snapshot AS conversionFactorSnapshot, l.item_unit_id_snapshot AS itemUnitIdSnapshot,
           u.name_ar AS unitAr, u.name_en AS unitEn, i.id AS itemId, i.sku, i.barcode,
           i.name_ar AS nameAr, i.name_en AS nameEn, i.name_ur AS nameUr,
           i.image_object_key AS imageObjectKey, i.default_supplier_id AS defaultSupplierId
    FROM request_items l JOIN items i ON i.id = l.item_id_snapshot
    JOIN item_units iu ON iu.id = l.item_unit_id_snapshot JOIN units u ON u.id = iu.unit_id
    WHERE l.line_status = 'active' AND l.request_id IN (${Prisma.join(headers.map(h => h.id))})
    ORDER BY l.request_id, l.id`;
  const byRequest = new Map(headers.map(h => [h.id, [] as OrderRow["items"]]));
  for (const r of rows) byRequest.get(r.requestId)!.push(line(r));
  return headers.map(h => ({ ...h, items: byRequest.get(h.id)! }));
}

export async function activeItemUnits(tx: Tx, ids: string[]) {
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<Array<{
    id: string; itemId: string; unitId: string; activeBaseItemId: string | null;
    conversionFactorToBase: Prisma.Decimal; isBaseUnit: number | boolean;
    code: string; nameAr: string; nameEn: string | null;
  }>>`
    SELECT iu.id, iu.item_id AS itemId, iu.unit_id AS unitId, iu.active_base_item_id AS activeBaseItemId,
           iu.conversion_factor_to_base AS conversionFactorToBase, iu.is_base_unit AS isBaseUnit,
           u.code, u.name_ar AS nameAr, u.name_en AS nameEn
    FROM item_units iu JOIN units u ON u.id = iu.unit_id
    WHERE iu.item_id IN (${Prisma.join(ids)}) AND iu.status = 'active' AND u.status = 'active'
    ORDER BY iu.is_base_unit DESC, iu.id`;
  return rows.map(({ code, nameAr, nameEn, isBaseUnit, ...row }) =>
    ({ ...row, isBaseUnit: Boolean(isBaseUnit), unit: { code, nameAr, nameEn } }));
}
