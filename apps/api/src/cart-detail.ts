import { NotFoundException } from "@nestjs/common";
import type { Prisma, RequestLineStatus, RequestStatus } from "@prisma/client";

type CartRow = {
  id: string; requestNumber: string; status: RequestStatus; rowVersion: number; submittedAt: Date | null;
  branchId: string; code: string; branchAr: string; branchEn: string; branchUr: string | null;
  lineId: string | null; branchItemId: string; itemId: string; itemUnitId: string; sku: string;
  nameAr: string; nameEn: string | null; nameUr: string | null; unitCode: string; unitAr: string; unitEn: string | null;
  quantity: Prisma.Decimal; lineStatus: RequestLineStatus; added: boolean | number;
};

// One statement gives a single post-commit snapshot, including empty drafts.
// Do not hydrate product metadata or use a second interactive transaction.
export async function cartDetail(db: Prisma.TransactionClient, requestId: string, actor: string) {
  const rows = await db.$queryRaw<CartRow[]>`
    SELECT r.id, r.request_number AS requestNumber, r.status, r.row_version AS rowVersion,
           r.submitted_at AS submittedAt, b.id AS branchId, b.code,
           b.name_ar AS branchAr, b.name_en AS branchEn, b.name_ur AS branchUr,
           l.id AS lineId, l.branch_item_id_snapshot AS branchItemId,
           l.item_id_snapshot AS itemId, l.item_unit_id_snapshot AS itemUnitId,
           l.requested_quantity AS quantity, l.line_status AS lineStatus,
           l.added_after_first_submission AS added, i.sku,
           i.name_ar AS nameAr, i.name_en AS nameEn, i.name_ur AS nameUr,
           u.code AS unitCode, u.name_ar AS unitAr, u.name_en AS unitEn
    FROM requests r JOIN branches b ON b.id = r.branch_id
    LEFT JOIN request_items l ON l.request_id = r.id
    LEFT JOIN items i ON i.id = l.item_id_snapshot
    LEFT JOIN item_units iu ON iu.id = l.item_unit_id_snapshot
    LEFT JOIN units u ON u.id = iu.unit_id
    WHERE r.id = ${requestId} AND r.created_by_user_id = ${actor}
    ORDER BY l.id`;
  const head = rows[0];
  if (!head) throw new NotFoundException("Request was not found.");
  const decision = head.status === "returned" || head.status === "rejected"
    ? await db.requestApproval.findFirst({
        where: { requestId, decision: head.status }, select: { comment: true },
        orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
      }) : null;
  return {
    id: head.id, requestNumber: head.requestNumber, status: head.status, rowVersion: Number(head.rowVersion),
    submittedAt: head.submittedAt, decisionReason: decision?.comment ?? null,
    branch: { id: head.branchId, code: head.code, nameAr: head.branchAr, nameEn: head.branchEn, nameUr: head.branchUr },
    items: rows.flatMap(l => l.lineId ? [{
      id: l.lineId, branchItemId: l.branchItemId, itemId: l.itemId, itemUnitId: l.itemUnitId,
      sku: l.sku, item: { nameAr: l.nameAr, nameEn: l.nameEn ?? l.nameAr, nameUr: l.nameUr ?? l.nameAr },
      unit: { code: l.unitCode, nameAr: l.unitAr, nameEn: l.unitEn ?? l.unitAr },
      requestedQuantity: l.quantity.toString(), lineStatus: l.lineStatus, addedAfterFirstSubmission: Boolean(l.added),
    }] : []),
  };
}
