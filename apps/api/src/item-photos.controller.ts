import { BadRequestException, Controller, ForbiddenException, Get, Inject, Param, Post, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { readBranchPos } from "./branch-pos.js";
import { imageSizeError, itemUploadOptions, maxImageBytes, posKey } from "./item-images.js";
import { ItemsService, photoItemFilter } from "./items.service.js";
import { PrismaService } from "./prisma.service.js";
import { Permissions, type AuthenticatedRequest } from "./security.js";
import { StorageService } from "./storage.service.js";

const id = z.string().uuid();
// Mixed legacy assistant accounts must remain scoped even if they once held another role.
function managesAllBranches({ restaurantAccess: access }: AuthenticatedRequest) {
  return access.roles.includes("system_admin") && access.permissions.includes("admin.manage")
    && !access.roles.includes("restaurant_assistant");
}
export async function readImageUpload(request: FastifyRequest) {
  const file = await request.file(itemUploadOptions);
  if (!file) throw new BadRequestException("An image file is required.");
  const bytes = await file.toBuffer();
  if (file.file.truncated || bytes.byteLength > maxImageBytes) throw new BadRequestException(imageSizeError);
  const operation = request.headers["x-rom-image-operation"];
  const base = request.headers["x-rom-image-base"];
  const data = { bytes, mime: file.mimetype };
  if (operation === undefined && base === undefined) return { ...data, operation: undefined };
  const expected = z.string().max(6000).parse(base);
  let previous: string | null;
  try { previous = expected === "-" ? null : decodeURIComponent(expected); }
  catch { throw new BadRequestException("Invalid previous image."); }
  return { ...data, operation: {id: id.parse(operation), previous} };
}

@Controller("item-photos")
@Permissions("item.photos.manage")
export class ItemPhotosController {
  constructor(@Inject(PrismaService) private readonly db: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ItemsService) private readonly items: ItemsService) {}

  @Get("branches")
  branches(@Req() request: AuthenticatedRequest) {
    return this.db.branch.findMany({
      where: {status:"active", ...(managesAllBranches(request) ? {} : { id:{in:request.restaurantAccess.branchIds} })},
      select: {id:true, code:true, nameAr:true, nameEn:true, nameUr:true},
      orderBy: {code:"asc"},
    });
  }

  private async branch(request: AuthenticatedRequest, raw: string) {
    const branchId = id.parse(raw);
    const actor = request.restaurantAccess;
    const all = managesAllBranches(request);
    if ((!all && !actor.branchIds.includes(branchId)) || !await this.db.branch.findFirst({
      where:{id:branchId, status:"active", ...(all ? {} : { scopes:{some:{userId:actor.id}} })}, select:{id:true},
    })) throw new ForbiddenException("Branch not assigned.");
    return branchId;
  }

  @Get("branches/:branchId")
  async catalog(@Req() request: AuthenticatedRequest, @Param("branchId") raw: string) {
    const branchId = await this.branch(request, raw);
    const [pos, rows] = await Promise.all([
      readBranchPos(this.db, branchId),
      this.db.item.findMany({
        where:photoItemFilter(branchId, request.restaurantAccess.id, managesAllBranches(request)),
        select:{id:true, nameAr:true, nameEn:true, nameUr:true, sku:true, barcode:true, categoryId:true, imageObjectKey:true},
        orderBy:{sku:"asc"},
      }),
    ]);
    const items = await Promise.all(rows.map(async item => ({
      ...item, imageUrl: item.imageObjectKey ? await this.storage.signedItemImageUrl(posKey(item.imageObjectKey)) : null,
    })));
    return {categories:pos.categories, items};
  }

  @Post("branches/:branchId/items/:id/image")
  async upload(@Req() request: AuthenticatedRequest, @Param("branchId") raw: string, @Param("id") item: string) {
    const branchId = await this.branch(request, raw);
    const { bytes, mime, operation } = await readImageUpload(request);
    if (!operation) throw new BadRequestException("Image version is required.");
    return this.items.replaceImage(id.parse(item), bytes, mime, bytes.length, request.restaurantAccess.id, operation, branchId, managesAllBranches(request));
  }
}
