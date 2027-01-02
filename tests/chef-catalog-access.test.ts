import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AccessGuard, AccessService, workspaceScope, type UserAccess, type AuthenticatedRequest } from "../apps/api/src/security";
import { ChefController } from "../apps/api/src/chef.controller";
import { ReportsController } from "../apps/api/src/reports.controller";
import { ManagerApprovalController } from "../apps/api/src/manager-approval.controller";
import { requireLane } from "../apps/api/src/meal-workflow";
import { notificationScope } from "../apps/api/src/notification.service";
import { NotificationController } from "../apps/api/src/notification.controller";
import { photoManifest } from "../apps/api/src/photo-manifest";

const branch = randomUUID();
const grants = ["profile.read","branch.read","request.manager.review","request.review","request.approve",
  "request.reject","request.return","chef.manage","reports.view","reports.export"];
async function access(username = "SAN1", roleCode = "branch_manager", list = grants) {
  const rows = list.map(permissionCode => ({id:"actor", username, roleCode, permissionCode, branchId:branch,branchCode:"OTHER"}));
  return new AccessService({$queryRaw:async()=>rows} as never).forUser("actor");
}
function authorize(user:UserAccess, controller:typeof ChefController | typeof ReportsController | typeof ManagerApprovalController, method:string) {
  const guard=new AccessGuard({requestSessionId:()=>"session",get:async()=>({userId:user.id}),setCookie:vi.fn()} as never,
    {forUser:async()=>user} as never);
  const handler = Reflect.get(controller.prototype,method);
  if(!handler) throw Error(method);
  return guard.canActivate({getClass:()=>controller,getHandler:()=>handler,
    switchToHttp:()=>({getRequest:()=>({method:"GET",headers:{}}),getResponse:()=>({})})} as never);
}
it("restricts only the named chef account and changes its offline scope without widening missing grants",async()=>{
  const limited=await access("san1"), full=await access("another");
  expect(limited.permissions).toEqual([...grants.slice(0,7),"chef.catalog"]);
  expect(full.permissions).toEqual(grants);
  expect(workspaceScope(limited)).not.toBe(workspaceScope(full));
  expect((await access("SAN1","system_admin")).permissions).toEqual(grants);
  expect((await access("SAN1","branch_manager",["request.review"])).permissions).toEqual(["request.review"]);
  expect((await access("SAN1","warehouse_manager",["reports.view"])).permissions).toEqual(["reports.view"]);
  expect(()=>requireLane(limited,"chef")).toThrow();
  expect(()=>requireLane(full,"chef")).not.toThrow();
});
it("allows catalog management and request decisions but blocks meal and report endpoints",async()=>{
  const limited=await access(), full=await access("another");
  for(const name of ["branches","catalog","work","photo","replace","link","promote"]) {
    for (const u of [limited,full]) expect(await authorize(u,ChefController,name)).toBe(true);
  }
  for(const name of ["save","taste","order","editTrial","addTrial","purchases"]) {
    await expect(authorize(limited,ChefController,name)).rejects.toMatchObject({status:403});
    expect(await authorize(full,ChefController,name)).toBe(true);
  }
  for(const name of ["dashboard","filters","requests","export"]) {
    await expect(authorize(limited,ReportsController,name)).rejects.toMatchObject({status:403});
    expect(await authorize(full,ReportsController,name)).toBe(true);
  }
  for(const name of ["updateLine","excludeLine","approve","reject","returnRequest"])
    expect(await authorize(limited,ManagerApprovalController,name)).toBe(true);
});
it("blocks recipe reads and trial promotion through shared catalog endpoints and limits cached photos",async()=>{
  const user=await access();
  const req={restaurantAccess:user} as AuthenticatedRequest;
  const db={branch:{findFirst:async()=>({id:branch})},unit:{findMany:async()=>[{id:"u"}]},category:{findMany:async()=>[]},
    item:{findMany:async()=>[]},$queryRaw:async()=>[]};
  const controller=new ChefController(db as never,{} as never,{} as never,{} as never);
  await expect(controller.work(req,branch,"catalog")).resolves.toMatchObject({units:[{id:"u"}],recipes:[],trials:[],photos:[]});
  await expect(controller.work(req,branch)).rejects.toMatchObject({status:403});
  await expect(controller.meals(req,"chef")).rejects.toMatchObject({status:403});
  await expect(controller.promote(req,branch,{trial:{id:randomUUID(),revision:1},itemId:randomUUID()})).rejects.toMatchObject({status:403});
  await expect(photoManifest(db as never,{} as never,user)).resolves.toBeDefined();
});
it("filters meal notices from the scoped inbox and unread count while preserving branch filters",async()=>{
  const user=await access(), request={restaurantSession:{userId:user.id},restaurantAccess:user} as never;
  const unreadCount=vi.fn(),list=vi.fn();
  const controller=new NotificationController({unreadCount,list} as never);
  controller.unreadCount(request);
  controller.list(request,{});
  for(const mock of [unreadCount,list])expect(notificationScope(mock.mock.calls[0][0])).toEqual({
    recipientUserId:user.id, NOT:{type:{startsWith:"chef."}}, OR:[{payload:{path:"$.branch.id",equals:branch}}]
  });
});
