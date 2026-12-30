import {it,expect,vi} from "vitest";
import {randomUUID} from "node:crypto";
import {AccessService,workspaceScope,type UserAccess} from "../apps/api/src/security";
import {photoFilter,photoManifest} from "../apps/api/src/photo-manifest";
import {notificationScope} from "../apps/api/src/notification.service";
import {chefItems} from "../apps/api/src/branch-pos";
const actor=(...permissions:string[]):UserAccess=>({id:"user",email:null,username:"test",status:"active",
  roles:[],permissions,branchIds:["assigned"]});
it("removes GRO12 and JAN4 from effective chef scope even with stale grants, and preserves admin access",async()=>{
  const grant={id:"user",username:"test",roleCode:"branch_manager",permissionCode:"chef.manage"};
  const rows=[grant,...["GRO12","JAN4","OTHER"].map(branchCode=>({branchCode,branchId:branchCode}))];
  const db={$queryRaw:vi.fn().mockResolvedValue(rows)};
  const service=new AccessService(db as never);
  const chef=await service.forUser(grant.id);
  expect(chef.branchIds).toEqual(["OTHER"]);
  expect(chefItems(chef).OR![1]).toMatchObject({branchItems:{some:{branchId:{in:["OTHER"]},status:"active",deletedAt:null}}});
  expect(chefItems(chef).OR![2]).toMatchObject({branchItems:{none:{branch:{code:{in:["GRO12","JAN4"]}}}}});
  expect(notificationScope(chef)).toEqual({recipientUserId:"user",OR:[{payload:{path:"$.branch.id",equals:"OTHER"}}]});
  expect(workspaceScope(chef)).not.toEqual(workspaceScope({...chef,branchIds:["OTHER","GRO12"]}));
  rows.push({...grant,roleCode:"system_admin"});
  const admin=await service.forUser(grant.id);
  expect(admin.branchIds).toHaveLength(3);
  expect(chefItems(admin)).toEqual({});
});
it("uses the worker's open daily inspections and the agent's own issued positive assignments",()=>{
  expect(photoFilter(actor("warehouse.inspect"))).toMatchObject({OR:[{snapshots:{some:{lineStatus:"active",request:{
    branch:{id:{in:["assigned"]},scopes:{some:{userId:"user"}}},warehouseRunId:null,fulfillmentKind:"daily"
  }}}}]});
  expect(photoFilter(actor("purchase.tasks"))).toMatchObject({OR:[{snapshots:{some:{purchaseAssignments:{some:{
    agentId:"user",quantity:{gt:0},sheet:{run:{issuedAt:{not:null}}}
  }}}}}]});
  expect(photoFilter(actor("profile.read"))).toEqual({OR:[]});
});
it("keeps mixed photo assistant accounts branch bound and does not give them chef or admin assets",()=>{
  const a=actor("item.photos.manage","chef.manage","admin.manage","invoice.workspace");
  a.roles=["restaurant_assistant","system_admin"];
  const f=photoFilter(a);
  expect(f.OR).toHaveLength(1);
  expect(f.OR![0]).toMatchObject({branchItems:{some:{branch:{id:{in:["assigned"]},status:"active"}}}});
});
it("signs only unique WebP thumbnails, skips originals, invoices and unchanged listings",async()=>{
  const key="items/"+randomUUID()+"/webp-v1/abc.webp";
  const db={item:{findMany:async()=>[key,key,"invoices/test.webp","items/x/upload-v1/a.png"].map(imageObjectKey=>({imageObjectKey}))},
    chefRecipe:{findMany:async()=>[]},chefPhoto:{findMany:vi.fn().mockResolvedValue([{objectKey:key}])}};
  const a=actor("chef.manage");
  const storage={signedItemImageUrl:vi.fn(async k=>"https://store.test/"+k)};
  const first=await photoManifest(db as never,storage as never,a);
  expect(first.urls).toEqual(["https://store.test/"+key.replace(".webp","-pos.webp")]);
  expect(db.chefPhoto.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({branch:expect.objectContaining({id:{in:a.branchIds}})})}));
  expect((await photoManifest(db as never,storage as never,a,first.version)).unchanged).toBe(true);
  expect(storage.signedItemImageUrl).toHaveBeenCalledTimes(1);
  expect((await photoManifest(db as never,storage as never,{...a,id:"different"},first.version)).unchanged).toBeUndefined();
});
it("limits the data entry manifest to current invoice matches and candidates",async()=>{
  const findMany=vi.fn().mockResolvedValue([]);
  const db={$queryRaw:vi.fn().mockResolvedValue([{ids:'["candidate"]'}]),item:{findMany}};
  await photoManifest(db as never,{} as never,actor("invoice.workspace"));
  expect(findMany.mock.calls[0]![0].where.OR[0].OR).toEqual([{id:{in:["candidate"]}},
    {invoiceLines:{some:{invoice:{status:{in:["attention","draft"]}}}}}]);
});

it("keeps test shopping photos limited to outstanding purchases assigned to that agent",async()=>{
  const a=actor("purchase.tasks","purchase.confirm");
  const key=(n:number)=>"items/"+n+"/webp-v1/abc.webp";
  const pending=vi.fn().mockResolvedValue([{state:"shopping",lines:[{buy:1,key:key(1)},{buy:0,key:key(2)},{buy:3,key:key(3),result:"bought"}]}]);
  const result=await photoManifest({item:{findMany:async()=>[]},chefPurchase:{findMany:pending}} as never,
    {signedItemImageUrl:async(k:string)=>k} as never,a);
  expect(pending.mock.calls[0][0].where.OR).toMatchObject([{agentId:a.id,state:"shopping"}]);
  expect(result.urls).toEqual([key(1).replace(".webp","-pos.webp")]);
});
