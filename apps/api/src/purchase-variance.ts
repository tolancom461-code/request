import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";

export const D = Prisma.Decimal.clone({ precision: 80 });
export const id = z.string().uuid().toLowerCase();
const quantity = z.string().regex(/^\d{1,28}(?:\.\d{1,12})?$/);
export const allocationSchema = z.object({
  position:z.number().int().positive(), sheetId:id, lineKey:id, quantity:quantity.refine(x=>new D(x).gt(0))
}).strict();
export type Allocation = z.infer<typeof allocationSchema>;
const lineSchema = z.object({
  sheetLineId:id,requestId:id,requestItemId:id,branchId:id,itemId:id,supplierId:id,unitId:id,
  request:z.string(),branch:z.string(),name:z.string(),sku:z.string(),unit:z.string(),supplier:z.string(),
  quantity:quantity.refine(x=>new D(x).gt(0)),factor:z.literal("1"),cost:quantity.nullish(),
});
export type Plan = z.infer<typeof lineSchema> & {sheetId:string;number:string};
export const keyOf = (p:Pick<Allocation,"sheetId"|"lineKey">)=>p.sheetId+":"+p.lineKey;
export const lineTarget = (p:Plan)=>p.sheetId+":"+p.sheetLineId;

export function plans(sheet:{id:string;number:string;supplierId:string;snapshot:Prisma.JsonValue}) {
  const result:Plan[]=[];
  const seen = new Set<string>();
  if(!Array.isArray(sheet.snapshot))return result;
  for(const raw of sheet.snapshot){
    const parsed=lineSchema.safeParse(raw);
    if(!parsed.success || parsed.data.supplierId!==sheet.supplierId)continue;
    if(seen.has(parsed.data.sheetLineId))throw new ConflictException();
    seen.add(parsed.data.sheetLineId);
    result.push({...parsed.data,sheetId:sheet.id,number:sheet.number});
  }
  return result;
}

type Cost = {id:string;position:number;itemId:string;baseUnitId:string;baseQuantity:string;netAmount:string};
const invalid=()=>new BadRequestException("Check list, base unit, allocations and direct purchase reason.");

// Split the net by cumulative quantity. Rounding each share independently can invent a residual.
export function splitCosts(costs:Cost[],lines:Plan[],input:Allocation[],outsideReason?:string){
  const targets=new Map(lines.map(l=>[lineTarget(l),l]));
  const byPosition=new Map(costs.map(c=>[c.position,c]));
  const result:Prisma.InvoicePurchaseShareCreateManyInput[]=[];
  const outside=new Set<string>();
  const grouped=new Map<number,Allocation[]>();
  for(const row of input){
    const cost=byPosition.get(row.position), plan=targets.get(keyOf(row));
    if(!cost || !plan || plan.itemId!==cost.itemId || plan.unitId!==cost.baseUnitId)throw invalid();
    const parts=grouped.get(row.position)??[];
    if(parts.some(p=>keyOf(p)===keyOf(row)))throw invalid();
    parts.push(row);grouped.set(row.position,parts);
  }
  for(const cost of costs){
    const total=new D(cost.baseQuantity);
    let used=new D(0), assigned=new D(0);
    for(const part of grouped.get(cost.position)??[]){
      used=used.add(part.quantity);
      if(used.gt(total))throw invalid();
      const amount=used.mul(cost.netAmount).div(total).toDecimalPlaces(12);
      result.push({costId:cost.id,sheetId:part.sheetId,lineKey:part.lineKey,quantity:part.quantity,net:amount.minus(assigned)});
      assigned=amount;
    }
    if(used.lt(total)){
      if(!outsideReason?.trim())throw invalid();
      outside.add(cost.id);
    }
  }
  return {result,outside};
}

export type Limit={shortage:string;surplus:string;ceiling:string|null};
type Proof={quantity:string;net:string;supplierId:string};
export function variance(planned:string,price:string|null,supplier:string,proofs:Proof[],marks:string[],limit?:Limit){
  const expected=new D(planned), actual=proofs.reduce((v,p)=>v.add(p.quantity),new D(0));
  const amount=proofs.reduce((v,p)=>v.add(p.net),new D(0));
  const known=price===null?null:new D(price);
  const diff=actual.minus(expected);
  const bought=marks.includes("purchased");
  const status=expected.isZero()?"outside":actual.isZero()?(bought?"waiting":"missing"):
    diff.lt(0)?"shortage":diff.gt(0)?"surplus":"matched";
  const unmarked=actual.gt(0)&&!bought&&expected.gt(0);
  const supplierChanged=proofs.some(p=>p.supplierId!==supplier);
  const percent=expected.gt(0)?diff.abs().mul(100).div(expected):null;
  const effective=actual.gt(0)?amount.div(actual):null;
  const unitDelta=effective&&known?effective.minus(known):null;
  const priceEffect=known&&effective?amount.minus(known.mul(actual)):null;
  const priceChanged=!!known&&proofs.some(p=>!new D(p.net).div(p.quantity).toDecimalPlaces(6).eq(known.toDecimalPlaces(6)));
  const varianceValue=status==="surplus"?effective?.mul(diff):known?.mul(diff.abs());
  const within=!!limit && !!percent && (status==="shortage"||status==="surplus") &&
    percent.lte(limit[status]) && (limit.ceiling===null || !!varianceValue&&varianceValue.lte(limit.ceiling));
  const fmt=(n:Prisma.Decimal|null|undefined)=>n?.toDecimalPlaces(6).toFixed()??null;
  return {status,actual:actual.toFixed(),amount:amount.toFixed(),diff:diff.toFixed(),percent:fmt(percent),
    estimated:fmt(known?.mul(expected)),actualPrice:fmt(effective),unitDelta:fmt(unitDelta),
    quantityEffect:fmt(known?.mul(diff)),priceEffect:fmt(priceEffect),value:fmt(varianceValue),
    unmarked,supplierChanged,priceChanged,within,
    needsDecision:(status!=="matched"&&!within)||supplierChanged||priceChanged||unmarked};
}
