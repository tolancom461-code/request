import { BadRequestException, ConflictException, Controller, ForbiddenException, Get, Inject, Post, Body, Query, Req } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { createHash } from "node:crypto";
import { Permissions, type AuthenticatedRequest } from "./security.js";
import { PrismaService } from "./prisma.service.js";
import { NotificationService } from "./notification.service.js";
import { activeAgent } from "./assignments.js";
import { currentEvent, lockRun } from "./purchase-events.js";
import { extraPrefix, sheetFields } from "./invoice-evidence.js";
import { D,id,lineTarget,plans,variance } from "./purchase-variance.js";

type Tx=Prisma.TransactionClient;
type Request=AuthenticatedRequest;
const conflict=()=>new ConflictException("Reload the current evidence and decision.");
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const paged=z.object({page:z.coerce.number().int().min(1).max(100000).default(1),term:z.string().trim().max(80).default("")});
const target=z.object({sheetId:id.optional(),lineKey:id});
const decision=target.extend({operationId:id,action:z.enum(["wait","request_invoice","close","defer","stock","return","distribute","link","emergency","accept","reassign","change_supplier"]),
  note:z.string().trim().min(1).max(500),fingerprint:z.string().regex(/^[0-9a-f]{64}$/),agentId:id.optional()}).strict();
const percent=z.string().regex(/^\d{1,6}(?:\.\d{1,6})?$/);
const policy=z.object({kind:z.enum(["item","category"]),id,revision:z.number().int().nonnegative(),
  shortage:percent,surplus:percent,ceiling:z.string().regex(/^\d{1,18}(?:\.\d{1,6})?$/).nullable()}).strict();

function access(req:Request){
  const {roles,branchIds}=req.restaurantAccess;
  const admin=roles.includes("system_admin");
  if(!admin&&(!roles.includes("warehouse_manager")||!branchIds.length))throw new ForbiddenException();
  const run:Prisma.WarehouseRunWhereInput={issuedAt:{not:null},requests:{some:{},...(!admin?{every:{branchId:{in:branchIds}}}:{})}};
  return {admin,run};
}
const summary={id:true,number:true,supplier:{select:{supplierName:true}}} as const;
const costInfo={id:true,invoiceReference:true,version:true,position:true,supplierId:true,
  invoice:{select:{number:true}},supplier:{select:{supplierName:true}}} as const;
const ruleView=(v?:{shortage:Prisma.Decimal;surplus:Prisma.Decimal;ceiling:Prisma.Decimal|null;revision:number})=>
  v?{shortage:v.shortage.toFixed(),surplus:v.surplus.toFixed(),ceiling:v.ceiling?.toFixed()??null,revision:v.revision}:undefined;

function group<T>(rows:T[],key:(v:T)=>string){
  const result=new Map<string,T[]>();
  for(const row of rows){
    const id=key(row);
    const list=result.get(id);
    if(list)list.push(row);
    else result.set(id,[row]);
  }
  return result;
}

async function rowsForSheet(tx:Tx,req:Request,sheetId:string){
  const {run}=access(req);
  const sheet=await tx.warehouseSheet.findFirst({where:{id:sheetId,run},select:{...sheetFields,
    invoiceShares:{where:{cost:{reversedVersion:null}},select:{lineKey:true,quantity:true,net:true,cost:{select:costInfo}},orderBy:{costId:"asc"}},
    purchaseAssignments:{where:{quantity:{gt:0}},orderBy:{id:"asc"},select:{id:true,lineKey:true,version:true,quantity:true,
      agent:{select:{username:true}},events:{where:{conflict:false},orderBy:{assignmentVersion:"desc"},take:1}}}
  }});
  if(!sheet)throw new ForbiddenException();
  const lines=plans(sheet);
  const cards=await tx.item.findMany({where:{id:{in:lines.map(l=>l.itemId)}},select:{id:true,categoryId:true,category:{select:{nameAr:true}}}});
  const policies=await tx.purchaseVariancePolicy.findMany({where:{scope:{in:cards.flatMap(c=>["item:"+c.id,"category:"+c.categoryId])}}});
  const rules=new Map(policies.map(p=>[p.scope,ruleView(p)]));
  const items=new Map(cards.map(c=>[c.id,c]));
  const tasks=group(sheet.purchaseAssignments,a=>a.lineKey.replace(/^extra:/,""));
  const evidence=group(sheet.invoiceShares,s=>s.lineKey);
  return {sheet,skipped:(Array.isArray(sheet.snapshot)?sheet.snapshot.length:1)-lines.length,rows:lines.map(l=>{
    const card=items.get(l.itemId);
    if(!card)throw conflict();
    const itemPolicy=rules.get("item:"+l.itemId),categoryPolicy=rules.get("category:"+card.categoryId);
    const marks=(tasks.get(l.sheetLineId)??[])
      .map(a=>({id:a.id,version:a.version,extra:a.lineKey!==l.sheetLineId,agent:a.agent.username,quantity:a.quantity.toFixed(),event:currentEvent(a.events,a.version)}));
    const proofs=(evidence.get(l.sheetLineId)??[])
      .map(s=>({id:s.cost.id,number:s.cost.invoice.number,reference:s.cost.invoiceReference,version:s.cost.version,position:s.cost.position,
        supplier:s.cost.supplier.supplierName,supplierId:s.cost.supplierId,quantity:s.quantity.toFixed(),net:s.net.toFixed()}));
    const result=variance(l.quantity,l.cost??null,l.supplierId,proofs,marks.map(m=>m.event?.status??""),itemPolicy??categoryPolicy);
    return {...l,target:lineTarget(l),categoryId:card.categoryId,category:card.category.nameAr,itemPolicy,categoryPolicy,marks,proofs,...result};
  })};
}
type Row=Awaited<ReturnType<typeof rowsForSheet>>["rows"][number];
const outsideWhere=(req:Request):Prisma.InvoiceCostLineWhereInput=>({
  reversedVersion:null,outsideReason:{not:null},shares:{every:{sheet:{run:access(req).run}}}
});
async function directRows(tx:Tx,req:Request,where:Prisma.InvoiceCostLineWhereInput,page=1){
  const costs=await tx.invoiceCostLine.findMany({where:{AND:[outsideWhere(req),where]},skip:(page-1)*50,take:51,
    orderBy:[{createdAt:"desc"},{id:"desc"}],select:{...costInfo,baseQuantity:true,netAmount:true,outsideReason:true,
      shares:{select:{quantity:true,net:true}},item:{select:{nameAr:true,sku:true}},baseUnit:{select:{nameAr:true}}}});
  return {more:costs.length>50,rows:costs.slice(0,50).map(c=>{
    const quantity=c.shares.reduce((v,s)=>v.minus(s.quantity),new D(c.baseQuantity)).toFixed();
    const net=c.shares.reduce((v,s)=>v.minus(s.net),new D(c.netAmount)).toFixed();
    const proofs=[{id:c.id,number:c.invoice.number,reference:c.invoiceReference,version:c.version,position:c.position,
      supplier:c.supplier.supplierName,supplierId:c.supplierId,quantity,net}];
    return {target:"direct:"+c.id,sheetLineId:c.id,name:c.item.nameAr,sku:c.item.sku,unit:c.baseUnit.nameAr,
      quantity:"0",outsideReason:c.outsideReason,marks:[],proofs,...variance("0",null,c.supplierId,proofs,[])};
  })};
}
type Direct=Awaited<ReturnType<typeof directRows>>["rows"][number];

const decisionNames:Record<z.infer<typeof decision>["action"],string>={
  wait:"انتظار",request_invoice:"طلب فاتورة",close:"إغلاق",defer:"تأجيل",stock:"مخزون",return:"إرجاع",
  distribute:"توزيع",link:"ربط",emergency:"طارئ",accept:"قبول الفرق",reassign:"تكليف بالمتبقي",change_supplier:"تغيير المورد"
};
const openActions=new Set(["wait","request_invoice","return","reassign","change_supplier"]);
function actions(row:Row|Direct){
  if(row.status==="outside")return ["emergency","wait","close"];
  const activeExtra=row.marks.some(m=>m.extra&&(!m.event||m.event.status==="pending"));
  if(activeExtra)return ["wait","request_invoice"];
  const choices=["wait","close"];
  if(row.status==="waiting")choices.push("request_invoice");
  if(["missing","shortage","waiting"].includes(row.status)){
    choices.push("defer","stock","change_supplier");
    if(row.status!=="waiting" && !row.marks.some(m=>m.extra || m.event?.status==="pending" || !m.event))choices.push("reassign");
  }
  if(row.status==="surplus")choices.push("stock","distribute","link","return");
  if((row.status==="matched"||row.within)&&(row.priceChanged||row.supplierChanged||row.unmarked))choices.push("accept");
  return choices;
}

async function decorate(tx:Tx,rows:(Row|Direct)[]){
  const decisions=await tx.purchaseVarianceDecision.findMany({where:{target:{in:rows.map(x=>x.target)}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],select:{id:true,target:true,createdAt:true,actor:{select:{username:true}},
      action:true,note:true,quantity:true,evidence:true}});
  const histories=group(decisions,d=>d.target);
  return rows.map(row=>{
    const history=histories.get(row.target)??[];
    const evidenceKey=hash(row);
    const latest=history[0];
    const valid=latest&&(latest.evidence as Prisma.JsonObject).key===evidenceKey;
    const pending=valid?openActions.has(latest.action):row.needsDecision;
    const options=actions(row);
    return {...row,pending,options,changed:!!latest&&!valid,fingerprint:hash([evidenceKey,latest?.id??null]),
      history:history.map(({evidence,...d})=>({...d,quantity:d.quantity.toFixed()}))};
  });
}

@Controller("operations/variances")
@Permissions("warehouse.process","purchase.assign")
export class PurchaseVarianceController{
  constructor(@Inject(PrismaService) private db:PrismaService,@Inject(NotificationService) private notices:NotificationService){}
  @Get()
  async list(@Req() req:Request,@Query() query:unknown){
    const {run,admin}=access(req),{term,page}=paged.parse(query);
    const sheets=await this.db.warehouseSheet.findMany({where:{run,number:{contains:term}},select:summary,
      orderBy:[{run:{issuedAt:"desc"}},{id:"asc"}],skip:(page-1)*30,take:31});
    const agents=await this.db.user.findMany({where:activeAgent,select:{id:true,username:true},orderBy:{username:"asc"}});
    return {sheets:sheets.slice(0,30),more:sheets.length>30,agents,admin};
  }
  @Get("sheet")
  async sheet(@Req() req:Request,@Query("id") raw:unknown){
    const {sheet,skipped,rows}=await rowsForSheet(this.db,req,id.parse(raw));
    return {number:sheet.number,skipped,rows:await decorate(this.db,rows)};
  }
  @Get("outside")
  async outside(@Req() req:Request,@Query() raw:unknown){
    const {page,term}=paged.parse(raw);
    const {rows,more}=await directRows(this.db,req,term?{OR:[{invoiceReference:{contains:term}},{invoice:{number:{contains:term}}}]}:{},page);
    return {more,rows:await decorate(this.db,rows)};
  }
  @Post("policy")
  async policy(@Req() req:Request,@Body() body:unknown){
    if(!access(req).admin)throw new ForbiddenException();
    const {id,kind,revision,...values}=policy.parse(body);
    const scope=kind+":"+id;
    return this.db.$transaction(async tx=>{
      const card=kind==="item"?await tx.item.findUnique({where:{id}}):await tx.category.findUnique({where:{id}});
      if(!card)throw new BadRequestException();
      if(revision===0){
        const written=await tx.purchaseVariancePolicy.createMany({data:[{scope,...values}],skipDuplicates:true});
        if(!written.count)throw conflict();
      }else if(!(await tx.purchaseVariancePolicy.updateMany({where:{scope,revision},data:{...values,revision:{increment:1}}})).count)throw conflict();
      await tx.auditLog.create({data:{actorType:"user",actorUserId:req.restaurantSession.userId,entityType:"variance_policy",entityId:id,
        action:"purchase.policy",afterData:{scope,revision:revision+1,...values}}});
      return {revision:revision+1};
    });
  }

  @Post("decision")
  async decide(@Req() req:Request,@Body() body:unknown){
    const {run}=access(req),input=decision.parse(body),actorId=req.restaurantSession.userId;
    const {sheetId,lineKey,operationId,action,agentId,note,fingerprint}=input;
    return this.db.$transaction(async tx=>{
      let row:Row|Direct|undefined;
      if(sheetId){
        const sheet=await tx.warehouseSheet.findFirst({where:{id:sheetId,run},select:{runId:true}});
        if(!sheet)throw new ForbiddenException();
        await lockRun(tx,sheet.runId);
        row=(await rowsForSheet(tx,req,sheetId)).rows.find(l=>l.sheetLineId===lineKey);
      }else{
        await tx.$queryRaw`SELECT id FROM invoice_cost_lines WHERE id=${lineKey} FOR UPDATE`;
        row=(await directRows(tx,req,{id:lineKey})).rows[0];
      }
      if(!row)throw conflict();
      const prior=await tx.purchaseVarianceDecision.findUnique({where:{id:operationId}});
      if(prior){
        if(prior.actorId!==actorId||prior.target!==row.target||prior.fingerprint!==fingerprint||
          prior.action!==action||prior.note!==note||(prior.evidence as Prisma.JsonObject).agentId!==(agentId??null))throw conflict();
        return {repeated:true};
      }
      const [view]=await decorate(tx,[row]);
      if(fingerprint!==view.fingerprint)throw conflict();
      if(!view.options.includes(action)||(!view.pending&&row.status==="matched")||(!view.pending&&view.history.length&&!view.changed))
        throw new BadRequestException("Unavailable decision");
      const quantity=new D(row.diff).abs();
      let key=hash(row);
      if(sheetId&&"requestId" in row){
        if(action==="reassign"){
          if(!agentId||!quantity.gt(0)||quantity.decimalPlaces()>6||!await tx.user.findFirst({where:{...activeAgent,id:agentId}}))throw new BadRequestException();
          const taskKey={sheetId,lineKey:extraPrefix+lineKey,agentId};
          // A late invoice can zero the task. Reuse its identity after reversal and invalidate old offline events.
          const newTask=await tx.purchaseAssignment.upsert({
            where:{sheetId_lineKey_agentId:taskKey},
            create:{...taskKey,requestItemId:row.requestItemId,quantity},
            update:{quantity,version:{increment:1}}
          });
          const request=await tx.requestRecord.findUniqueOrThrow({where:{id:row.requestId},select:{warehouseRunId:true}});
          await tx.warehouseRun.update({where:{id:request.warehouseRunId!},data:{assignmentRevision:{increment:1}}});
          const updated=(await rowsForSheet(tx,req,sheetId)).rows.find(l=>l.sheetLineId===lineKey);
          if(!updated||!updated.marks.some(m=>m.id===newTask.id))throw conflict();
          key=hash(updated);
        }
        const request=await tx.requestRecord.findFirst({where:{id:row.requestId,branchId:row.branchId,warehouseRun:{sheets:{some:{id:sheetId}}}},
          select:{id:true,requestNumber:true,branchId:true,createdByUserId:true,branch:true}});
        if(!request)throw conflict();
        await this.notices.operationsChanges(tx,[{request,reason:[row.number,row.name,row.diff,row.unit,decisionNames[action],note].join(" · ").slice(0,500)}]);
      }
      const last=view.history[0];
      const createdAt=new Date(Math.max(Date.now(),last?last.createdAt.getTime()+1:0));
      await tx.purchaseVarianceDecision.create({data:{id:operationId,actorId,action,target:row.target,fingerprint,quantity,note,
        createdAt,evidence:json({key,agentId:agentId??null,row})}});
      return {repeated:false};
    },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,timeout:30000});
  }
}
