import { BadRequestException } from "@nestjs/common";
import { excludedChefBranches } from "./security.js";
import { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export type PosInput = { revision: number; categoryOrder: string[]; logoDataUrl: string | null; keepLogo?: boolean };

export const requestableItem = {
  status: "active", deletedAt: null,
  category: { status: "active", deletedAt: null },
  defaultSupplier: { status: "active", deletedAt: null },
  itemUnits: { some: { status: "active" } },
} satisfies Prisma.ItemWhereInput;

// An old disabled link cannot make a grocery/Janor-only product visible again.
// Preserve reactivation elsewhere and first assignment of new master cards.
export function chefItems(user: {id:string; roles:string[]; branchIds:string[]}): Prisma.ItemWhereInput {
  if (user.roles.includes("system_admin")) return {};
  if (!user.branchIds.length) return {id:{in:[]}};
  const own:Prisma.BranchItemWhereInput={branchId:{in:user.branchIds},branch:{status:"active",scopes:{some:{userId:user.id}}}};
  return { OR: [
    {branchItems:{none:{}}},
    {branchItems:{some:{...own,status:"active",deletedAt:null}}},
    {branchItems:{some:own,none:{status:"active",deletedAt:null,branch:{code:{in:excludedChefBranches}}}}},
  ] };
}

export function visibleLinks(branchId: string): Prisma.BranchItemWhereInput {
  return { branchId, status: "active", deletedAt: null, branch: { status: "active" } };
}

export async function readBranchPos(tx: Tx, branchId: string) {
  const where = { ...requestableItem, branchItems: { some: visibleLinks(branchId) } };
  const [settings, rows] = await Promise.all([
    tx.branchPosSettings.findUnique({ where: { branchId }, select: { categoryOrder:true, revision:true, logoDataUrl:true } }),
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

// Order before LIMIT so a category continues across pages. Only page IDs are
// fetched here. RequisitionService hydrates those links with its normal scope.
export async function catalogPageIds(tx: Tx, branchId: string, categoryId: string | undefined,
  locale: "ar" | "en" | "ur", offset: number, limit: number) {
  const order = categoryId ? [] : (await tx.branchPosSettings.findUnique({
    where: { branchId }, select: { categoryOrder: true },
  }))?.categoryOrder;
  const ids = Array.isArray(order) ? order.filter((id): id is string => typeof id === "string") : [];
  const priority = ids.length ? Prisma.sql`CASE c.id
    ${Prisma.join(ids.map((id, rank) => Prisma.sql`WHEN ${id} THEN ${rank}`), " ")}
    ELSE ${ids.length} END,` : Prisma.empty;
  const name = locale === "en" ? Prisma.sql`COALESCE(i.name_en, i.name_ar)`
    : locale === "ur" ? Prisma.sql`COALESCE(i.name_ur, i.name_ar)` : Prisma.sql`i.name_ar`;
  // Mirror visibleLinks and requestableItem. EXISTS avoids counting multiple units twice.
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT bi.id FROM branch_items bi
    JOIN branches b ON b.id = bi.branch_id AND b.status = 'active'
    JOIN items i ON i.id = bi.item_id AND i.status = 'active' AND i.deleted_at IS NULL
    JOIN categories c ON c.id = i.category_id AND c.status = 'active' AND c.deleted_at IS NULL
    JOIN suppliers s ON s.id = i.default_supplier_id AND s.status = 'active' AND s.deleted_at IS NULL
    WHERE bi.branch_id = ${branchId} AND bi.status = 'active' AND bi.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM item_units u WHERE u.item_id = i.id AND u.status = 'active')
      ${categoryId ? Prisma.sql`AND c.id = ${categoryId}` : Prisma.empty}
    ORDER BY ${priority} c.code, c.id, ${name}, i.sku, bi.id
    LIMIT ${limit} OFFSET ${offset}`;
  return rows.map(row => row.id);
}

// Count a product once per approved request even when it appears in several units.
export async function popularLinks(tx: Tx, branchId: string, cachedLinks?: ReadonlyMap<string,string>) {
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
  if (cachedLinks) {
    const allowed = new Set(cachedLinks.values());
    return ranked.map(row=>row.id).filter(id=>allowed.has(id)).slice(0,15);
  }
  const visible = await tx.branchItem.findMany({
    where: { ...visibleLinks(branchId), item: requestableItem, id: { in: ranked.map(row => row.id) } },
    select: { id: true },
  });
  const allowed = new Set(visible.map(row => row.id));
  return ranked.map(row => row.id).filter(id => allowed.has(id)).slice(0, 15);
}

export function validateLogo(url: string | null) {
  if (url === null) return;
  if (url.startsWith("data:image/jpeg;base64,")) {
    const data = url.slice("data:image/jpeg;base64,".length);
    const image = Buffer.from(data,"base64");
    if (image.length > 256*1024 || image.length < 30 || image.toString("base64") !== data ||
        image.readUInt16BE() !== 0xffd8 || image.readUInt16BE(image.length-2) !== 0xffd9)
      throw new BadRequestException("Invalid restaurant logo.");
    return;
  }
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
