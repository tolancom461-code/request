import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export type PosInput = { revision: number; categoryOrder: string[]; logoDataUrl: string | null };

export const requestableItem = {
  status: "active", deletedAt: null,
  category: { status: "active", deletedAt: null },
  defaultSupplier: { status: "active", deletedAt: null },
  itemUnits: { some: { status: "active" } },
} satisfies Prisma.ItemWhereInput;

export function visibleLinks(branchId: string): Prisma.BranchItemWhereInput {
  return { branchId, status: "active", deletedAt: null, branch: { status: "active" } };
}

export async function readBranchPos(tx: Tx, branchId: string) {
  const where = { ...requestableItem, branchItems: { some: visibleLinks(branchId) } };
  const [settings, rows] = await Promise.all([
    tx.branchPosSettings.findUnique({ where: { branchId } }),
    tx.category.findMany({
      where: { items: { some: where } },
      select: { id: true, code: true, nameAr: true, nameEn: true, nameUr: true,
        _count: { select: { items: { where } } } },
      orderBy: [{ code: "asc" }, { id: "asc" }],
    }),
  ]);
  const order = settings?.categoryOrder;
  const ranks = new Map(Array.isArray(order) ? order.map((id, index) => [id, index]) : []);
  const rank = (id: string) => ranks.get(id) ?? ranks.size;
  const categories = rows.sort((a, b) => rank(a.id) - rank(b.id))
    .map(({ _count, ...row }) => ({ ...row, nameEn: row.nameEn || row.nameAr, itemCount: _count.items }));
  return { revision: settings?.revision ?? 0, logoDataUrl: settings?.logoDataUrl ?? null, categories };
}

// Count a product once per approved request even when it appears in several units.
export async function popularLinks(tx: Tx, branchId: string) {
  const since = new Date(Date.now() - 90 * 86400000);
  const ranked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT l.branch_item_id_snapshot AS id
    FROM request_items l INNER JOIN requests r ON r.id = l.request_id
    WHERE r.branch_id = ${branchId} AND r.submitted_at >= ${since}
      AND r.status IN ('approved','sent_to_warehouse','preparing','ready','dispatched','completed')
      AND l.line_status = 'active'
    GROUP BY l.branch_item_id_snapshot
    ORDER BY COUNT(DISTINCT l.request_id) DESC, MAX(r.submitted_at) DESC, l.branch_item_id_snapshot ASC`;
  if (!ranked.length) return [];
  const visible = await tx.branchItem.findMany({
    where: { ...visibleLinks(branchId), item: requestableItem, id: { in: ranked.map(row => row.id) } },
    select: { id: true },
  });
  const allowed = new Set(visible.map(row => row.id));
  return ranked.map(row => row.id).filter(id => allowed.has(id)).slice(0, 15);
}

export function validateLogo(url: string | null) {
  if (url === null) return;
  // Some browsers encode the resized canvas as PNG instead of WebP.
  const png = url.startsWith("data:image/png;base64,");
  const prefix = png ? "data:image/png;base64," : "data:image/webp;base64,";
  const image = Buffer.from(url.slice(prefix.length), "base64");
  const valid = image.length >= 30 && image.length <= 256 * 1024 &&
    url.startsWith(prefix) && image.toString("base64") === url.slice(prefix.length) &&
    (png ? image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
      image.toString("latin1", 12, 16) === "IHDR" && image.readUInt32BE(16) <= 640 &&
      image.readUInt32BE(20) <= 320 && image.toString("latin1", image.length - 8, image.length - 4) === "IEND"
      : image.toString("latin1", 0, 4) === "RIFF" && image.readUInt32LE(4) === image.length - 8 &&
        image.toString("latin1", 8, 12) === "WEBP" &&
        ["VP8 ", "VP8L", "VP8X"].includes(image.toString("latin1", 12, 16)));
  if (!valid) throw new BadRequestException("Invalid restaurant logo.");
}
