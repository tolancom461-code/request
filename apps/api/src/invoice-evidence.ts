import {ConflictException,NotFoundException} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {D, keyOf, lineTarget, plans, type Allocation} from "./purchase-variance.js";
import {lockRun} from "./purchase-events.js";
import {currentEvent} from "./purchase-events.js";

type Tx=Prisma.TransactionClient;
export const extraPrefix="extra:";
export const sheetFields={id:true,runId:true,supplierId:true,number:true,snapshot:true} as const;

export async function purchaseOptions(tx:Tx,invoiceId:string,term:string,page:number){
  const invoice=await tx.invoice.findUnique({where:{id:invoiceId},select:{version:true,status:true,
    purchaseDraft:{select:{snapshot:true}},invoiceCosts:{where:{reversedVersion:null},
      select:{shares:{select:{sheetId:true,lineKey:true,quantity:true}},position:true,outsideReason:true}}}});
  if(!invoice?.purchaseDraft||invoice.status!=="reviewed")throw new NotFoundException();
  const draft=invoice.purchaseDraft.snapshot as Prisma.JsonObject;
  const items=new Set((draft.lines as Prisma.JsonObject[]).map(l=>l.itemId+":"+l.baseId));
  const sheets=await tx.warehouseSheet.findMany({where:{run:{issuedAt:{not:null}},...(term?{number:{contains:term}}:{})},
    select:{...sheetFields,invoiceShares:{where:{cost:{reversedVersion:null,invoiceId:{not:invoiceId}}},select:{lineKey:true,quantity:true}}},
    orderBy:[{run:{issuedAt:"desc"}},{id:"asc"}],take:26,skip:(page-1)*25});
  const options=sheets.slice(0,25).flatMap(s=>{
    const totals=new Map<string,Prisma.Decimal>();
    for(const p of s.invoiceShares)totals.set(p.lineKey,(totals.get(p.lineKey)??new D(0)).plus(p.quantity));
    return plans(s).filter(p=>items.has(p.itemId+":"+p.unitId)).map(p=>({...p,received:totals.get(p.sheetLineId)?.toFixed()??"0"}));
  });
  return {version:invoice.version,options,more:sheets.length>25,
    previous:invoice.invoiceCosts.flatMap(c=>c.shares.map(s=>({...s,position:c.position,quantity:s.quantity.toFixed()})))};
}

// Serialize posting, reversal, agent events and management decisions for every affected run.
export async function lockEvidence(tx:Tx,invoiceId:string,parts:Allocation[]){
  const old=await tx.invoicePurchaseShare.findMany({where:{cost:{invoiceId,reversedVersion:null}},select:{sheetId:true,lineKey:true}});
  const ids=[...new Set([...old,...parts].map(x=>x.sheetId))];
  if(!ids.length)return [];
  const sheets=await tx.warehouseSheet.findMany({where:{id:{in:ids}},select:sheetFields});
  if(sheets.length!==ids.length)throw new ConflictException();
  for(const runId of [...new Set(sheets.map(s=>s.runId))].sort())await lockRun(tx,runId);
  return sheets.flatMap(plans);
}

// Late invoices can cover a remainder while a supplementary purchase is still open.
export async function reduceOutstanding(tx:Tx,lines:ReturnType<typeof plans>,parts:Allocation[]){
  const keys=new Set(parts.map(keyOf));
  const mapped=new Map(lines.filter(l=>keys.has(lineTarget(l))).map(l=>[lineTarget(l),l]));
  if(!mapped.size)return;
  const sheetId={in:[...new Set(parts.map(p=>p.sheetId))]};
  const tasks=await tx.purchaseAssignment.findMany({where:{sheetId,quantity:{gt:0},lineKey:{startsWith:extraPrefix}},
    include:{events:{where:{conflict:false},orderBy:{assignmentVersion:"desc"},take:1},sheet:{select:{runId:true}}}});
  if(!tasks.length)return;
  const shares=await tx.invoicePurchaseShare.findMany({where:{sheetId,cost:{reversedVersion:null}},select:{lineKey:true,sheetId:true,quantity:true}});
  const totals=new Map<string,Prisma.Decimal>();
  for(const p of shares)totals.set(keyOf(p),(totals.get(keyOf(p))??new D(0)).add(p.quantity));
  const runs=new Set<string>();
  for(const task of tasks){
    const target=task.sheetId+":"+task.lineKey.slice(extraPrefix.length);
    const line=mapped.get(target);
    if(!line||currentEvent(task.events,task.version)?.status==="purchased")continue;
    const remaining=D.max(0,new D(line.quantity).minus(totals.get(target)??0));
    if(remaining.gte(task.quantity))continue;
    await tx.purchaseAssignment.update({where:{id:task.id},data:{quantity:remaining,version:{increment:1}}});
    runs.add(task.sheet.runId);
  }
  if(runs.size)await tx.warehouseRun.updateMany({where:{id:{in:[...runs]}},data:{assignmentRevision:{increment:1}}});
}
