import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { DisplayController } from "../apps/api/src/display.controller";
import { StorageService } from "../apps/api/src/storage.service";
import { posKey, readyKey } from "../apps/api/src/item-images";

const sharp=createRequire(new URL("../apps/api/package.json",import.meta.url))("sharp");
const id=randomUUID(), branch=randomUUID();
const legacy="items/"+id+"/webp-v1/"+randomUUID()+".webp";
const filename=(k:string)=>k.split("/").pop()!;
function setup(key=legacy) {
  const findFirst=vi.fn().mockResolvedValue({imageObjectKey:key});
  const logo=vi.fn();
  const signedItemImageUrl=vi.fn(async (key:string)=>"signed/"+key);
  const legacyOriginal=vi.fn().mockResolvedValue("items/"+id+"/source.png");
  const controller=new DisplayController({item:{findFirst},branchPosSettings:{findFirst:logo}} as never,
    {signedItemImageUrl,legacyOriginal} as never);
  const request={restaurantAccess:{id:randomUUID(),permissions:["request.submit"],roles:["branch_employee"],branchIds:[branch]}};
  const reply={header:vi.fn().mockReturnThis(),redirect:vi.fn(),type:vi.fn().mockReturnThis(),send:vi.fn()};
  return {controller,findFirst,logo,signedItemImageUrl,legacyOriginal,request,reply,
    resolve:(name:string)=>controller.item(id,name,request as never,reply as never),
    banner:(b:string)=>controller.logo(b,request as never,reply as never)};
}
it("matches the exact image in the assigned branch before signing the recorded source",async()=>{
  const {resolve,findFirst,signedItemImageUrl,request}=setup();
  await resolve(filename(posKey(legacy)));
  expect(findFirst.mock.calls[0]![0].where.branchItems.some).toMatchObject({
    branchId:{in:[branch]},status:"active",branch:{scopes:{some:{userId:request.restaurantAccess.id}}}
  });
  expect(signedItemImageUrl).toHaveBeenCalledWith("items/"+id+"/source.png");
  await expect(resolve("other.webp")).rejects.toThrow();
  findFirst.mockResolvedValue(null);
  await expect(resolve(filename(legacy))).rejects.toThrow();
  expect(signedItemImageUrl).toHaveBeenCalledTimes(1);
});
it("uses another rendition for an unmapped old image and the original upload for new ones",async()=>{
  const old=setup();
  old.legacyOriginal.mockResolvedValue(null);
  await old.resolve(filename(posKey(legacy)));
  expect(old.signedItemImageUrl).toHaveBeenCalledWith(legacy);
  const source="items/"+id+"/upload-v1/"+randomUUID()+".jpeg";
  const current=setup(readyKey(source));
  await current.resolve(filename(readyKey(source)));
  expect(current.signedItemImageUrl).toHaveBeenCalledWith(source);
  expect(current.legacyOriginal).not.toHaveBeenCalled();
});
it("does not sign a key from an unauthorized role or another owner's folder",async()=>{
  const other=setup(legacy.replace(id,randomUUID()));
  await expect(other.resolve(filename(legacy))).rejects.toThrow();
  const scoped=setup();
  scoped.request.restaurantAccess.permissions=["profile.read"];
  await expect(scoped.resolve(filename(legacy))).rejects.toThrow();
  expect(scoped.findFirst).not.toHaveBeenCalled();
});
it("does not expose another branch's logo and returns exact original bytes",async()=>{
  const {banner,logo,reply}=setup();
  await expect(banner(randomUUID())).rejects.toThrow();
  expect(logo).not.toHaveBeenCalled();
  const bytes=await sharp({create:{width:32,height:32,channels:3,background:"red"}}).png().toBuffer();
  logo.mockResolvedValue({logoOriginal:bytes});
  await banner(branch);
  expect(reply.type).toHaveBeenCalledWith("image/png");
  expect(reply.send).toHaveBeenCalledWith(bytes);
});
it("rejects a legacy mapping to another card",async()=>{
  const storage=new StorageService();
  vi.spyOn(storage,"client").mockReturnValue({send:async()=>({
    ContentLength:200,Body:{transformToString:async()=>JSON.stringify({[legacy]:"items/"+randomUUID()+"/source.png"})}
  })} as never);
  expect(await storage.legacyOriginal(legacy)).toBeNull();
});
it("requires a scoped component purchase to recover a chef image for the warehouse",async()=>{
  const source="items/"+id+"/upload-v1/"+randomUUID()+".jpeg";
  const key=readyKey(source);
  const purchase=vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({id:"p"});
  const sign=vi.fn();
  const controller=new DisplayController({
    item:{findFirst:async()=>null},chefPhoto:{findFirst:async()=>({branchId:branch,objectKey:key})},
    chefPurchase:{findFirst:purchase}
  } as never,{signedItemImageUrl:sign} as never);
  const {request,reply}=setup();
  request.restaurantAccess.permissions=["warehouse.process","purchase.prepare"];
  const load=()=>controller.item(id,filename(key),request as never,reply as never);
  await expect(load()).rejects.toThrow();
  expect(sign).not.toHaveBeenCalled();
  await load();
  expect(purchase.mock.calls[0]![0].where.recipe).toEqual({branchId:branch});
  expect(sign).toHaveBeenCalledWith(source);
});
