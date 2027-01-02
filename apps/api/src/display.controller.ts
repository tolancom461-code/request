import { createHash } from "node:crypto";
import { photoManifest, photoRights } from "./photo-manifest.js";
import { Controller, Get, Header, Inject, NotFoundException, Param, Req, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { Permissions, type AuthenticatedRequest } from "./security.js";
import { StorageService } from "./storage.service.js";
import { PrismaService } from "./prisma.service.js";
import { inspectUpload, isPair, posKey, sourceKey } from "./item-images.js";
import { chefItems, requestableItem } from "./branch-pos.js";

// The client can identify a failed rendition, never supply an arbitrary storage key.
@Controller("display")
@Permissions()
export class DisplayController {
  constructor(@Inject(PrismaService) private db:PrismaService, @Inject(StorageService) private storage:StorageService) {}

  @Get("photos")
  @Header("Cache-Control","private, no-store")
  photos(@Req() request:AuthenticatedRequest) {
    const previous=request.headers["x-rom-photos"];
    return photoManifest(this.db,this.storage,request.restaurantAccess,typeof previous==="string"?previous:undefined);
  }

  @Get("brand/:branch/:hash")
  async brand(@Param("branch") raw:string,@Param("hash") hash:string,@Req() request:AuthenticatedRequest,@Res() reply:FastifyReply) {
    const {admin,branch,has}=photoRights(request.restaurantAccess);
    if (!admin && !has("request.review")) throw new NotFoundException();
    const row=await this.db.branchPosSettings.findFirst({
      where:{branchId:z.string().uuid().parse(raw),branch},select:{logoDataUrl:true}
    });
    if (!row?.logoDataUrl?.startsWith("data:image/webp;base64,") ||
      createHash("sha256").update(row.logoDataUrl).digest("hex")!==hash) throw new NotFoundException();
    return reply.header("Cache-Control","private, no-store").header("X-Content-Type-Options","nosniff")
      .type("image/webp").send(Buffer.from(row.logoDataUrl.split(",")[1]!,"base64"));
  }

  @Get("logo/:branch")
  async logo(@Param("branch") raw:string,@Req() request:AuthenticatedRequest,@Res() reply:FastifyReply) {
    const branchId=z.string().uuid().parse(raw);
    const {permissions,roles,branchIds}=request.restaurantAccess;
    const admin=roles.includes("system_admin") && permissions.includes("admin.manage");
    if (!admin && (!branchIds.includes(branchId) ||
      !permissions.some(p=>["request.submit","request.review"].includes(p)))) throw new NotFoundException();
    const row=await this.db.branchPosSettings.findFirst({
      where:{branchId,branch:{status:"active",...(admin?{}:{scopes:{some:{userId:request.restaurantAccess.id}}})}},select:{logoOriginal:true}
    });
    if (!row?.logoOriginal) throw new NotFoundException();
    const {mime}=await inspectUpload(row.logoOriginal,"logo");
    return reply.header("Cache-Control","private, no-store").header("X-Content-Type-Options","nosniff")
      .type(mime).send(Buffer.from(row.logoOriginal));
  }

  @Get("item/:id/:rendition")
  async item(@Param("id") raw:string,@Param("rendition") name:string,@Req() request:AuthenticatedRequest,@Res() reply:FastifyReply) {
    const id=z.string().uuid().parse(raw);
    const {permissions,roles,branchIds}=request.restaurantAccess;
    const has=(p:string)=>permissions.includes(p);
    const admin=roles.includes("system_admin") && has("admin.manage") && !roles.includes("restaurant_assistant");
    const chef=has("chef.manage") && branchIds.length>0 && !roles.includes("restaurant_assistant");
    const catalog=chef || (has("chef.catalog") && branchIds.length>0 && !roles.includes("restaurant_assistant"));
    const purchasing=has("warehouse.process") && has("purchase.prepare");
    if (!admin && !catalog && !["request.submit","request.review","warehouse.inspect","warehouse.process","item.photos.manage"].some(has))
      throw new NotFoundException();
    const item=await this.db.item.findFirst({
      where:{id,...(admin ? {deletedAt:null} : catalog ? {...requestableItem,AND:chefItems(request.restaurantAccess)} : {
        ...requestableItem,branchItems:{some:{branchId:{in:branchIds},status:"active",deletedAt:null,
          branch:{status:"active",scopes:{some:{userId:request.restaurantAccess.id}}}}}
      })},select:{imageObjectKey:true}
    });
    let key=item?.imageObjectKey;
    if (!key && (admin || chef || purchasing)) {
      const photo=await this.db.chefPhoto.findFirst({
        where:{id,...(admin?{}:{branchId:{in:branchIds},branch:{
          status:"active",scopes:{some:{userId:request.restaurantAccess.id}}
        }})},select:{objectKey:true,branchId:true}
      });
      // A warehouse user may open only a component already included in a purchase,
      // never an unrelated meal photo. The snapshot may predate WebP conversion.
      if (photo && !admin && !chef) {
        const allowed=await this.db.chefPurchase.findFirst({
          where:{recipe:{branchId:photo.branchId}, OR:[photo.objectKey,sourceKey(photo.objectKey)!]
            .map(key=>({lines:{array_contains:[{key}]}}))},select:{id:true}
        });
        if (!allowed) throw new NotFoundException();
      }
      key=photo?.objectKey;
    }
    if (!key || !key.startsWith("items/"+id+"/") || !isPair(key)) throw new NotFoundException();
    const small=posKey(key);
    if (![key,small].some(k=>k.split("/").pop()===name)) throw new NotFoundException();
    const source=sourceKey(key);
    const original=source===key ? await this.storage.legacyOriginal(key).catch(()=>null) : source;
    const alternate=original || (small.endsWith("/"+name) ? key : small);
    return reply.header("Cache-Control","private, no-store").redirect(await this.storage.signedItemImageUrl(alternate));
  }
}
