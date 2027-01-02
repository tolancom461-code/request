import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { draftSchema, ruleKey, type Draft } from "./invoice-engine.js";
import { rejectBuyerAsSeller } from "./invoice-buyer.js";
import type { InvoiceService } from "./invoice.service.js";

type Line = Draft["items"][number] & {
  memorySuggestion?: {itemId:string; unit:string; factor:string; baseUnitId:string};
  memoryDecision?: { state: string };
  alternatives?: { id: string }[];
  unitSuggestion?: { itemId: string; unit: string; factor: string };
};
const stateOf = (l: Line) => l.memoryDecision?.state ?? "pending";
const open = (l: Line) => !l.itemId || !l.factor || !l.confirmed || !l.unit?.trim();
const grouping = (supplier: string | null, l: Line) =>
  JSON.stringify([supplier,ruleKey(l),l.additionalBarcodes ?? [],l.itemId,l.factor,stateOf(l),l.memorySuggestion?.itemId,l.memorySuggestion?.unit,l.memorySuggestion?.factor]);
const target = z.object({ invoiceId:z.string().uuid(), version:z.number().int().positive(), position:z.number().int().min(1).max(200) });
export const mapping = z.object({
  itemId:z.string().uuid(), unit:z.string().trim().min(1).max(100),
  factor:z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/).refine(v=>new Prisma.Decimal(v).gt(0)),
});
const decision = z.object({
  targets:z.array(target).min(1).max(200),
  state:z.enum(["approved","rejected","deferred","missing"]), mapping:mapping.optional(),
}).strict();
const allowed = {status:{in:["attention","draft"]},versions:{none:{kind:"sample"}}};
type Ref = z.infer<typeof target> & {number:string; date:string|null; quantity:string|null; price:string|null};

const states = ["pending", "deferred", "missing", "rejected"] as const;
const unresolved = Prisma.sql`(l.item_id IS NULL OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.detail,'$.confirmed')),'false') <> 'true'
    OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.detail,'$.factor')),'null') IN ('','null')
    OR COALESCE(TRIM(JSON_UNQUOTE(JSON_EXTRACT(l.detail,'$.unit'))),'null') IN ('','null'))`;
const source = Prisma.sql`FROM invoices i JOIN invoice_lines l ON l.invoice_id=i.id
  LEFT JOIN suppliers s ON s.id=i.supplier_id
  WHERE i.status IN ('attention','draft')
    AND NOT EXISTS (SELECT 1 FROM invoice_revisions v WHERE v.invoice_id=i.id AND v.kind='sample')`;
const workflow = Prisma.sql`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.detail,'$.memoryDecision.state')),'pending')`;
const imported = Prisma.sql`JSON_EXTRACT(l.detail,'$.memorySuggestion.itemId') IS NOT NULL`;

export async function memoryStats(db:PrismaClient) {
  const [counts,items,sellers] = await Promise.all([
    db.$queryRaw<{supplierId:string|null; supplier:string|null; bucket:string; n:bigint; suggestions:bigint}[]>`
      SELECT i.supplier_id supplierId, s.supplier_name supplier,
        CASE WHEN ${unresolved} THEN ${workflow} ELSE 'matched' END bucket, COUNT(*) n,
        SUM(CASE WHEN ${imported} AND ${unresolved} AND ${workflow}='pending' THEN 1 ELSE 0 END) suggestions
      ${source} GROUP BY i.supplier_id, s.supplier_name, bucket`,
    db.invoiceRule.count({where:{status:"pending"}}),
    db.invoiceSupplierRule.count({where:{status:"pending"}})
  ]);
  const empty = () => ({total:0,matched:0,pending:0,deferred:0,missing:0,rejected:0,imported:0});
  const totals=empty();
  const suppliers = new Map<string,ReturnType<typeof empty> & {id:string;name:string}>();
  for(const r of counts){
    const id=r.supplierId??"unknown";
    const entry=suppliers.get(id)??{...empty(),id,name:r.supplier??""};
    const bucket=r.bucket as "matched"|typeof states[number];
    if(bucket!=="matched"&&!states.includes(bucket))continue;
    for(const obj of [totals,entry]){
      obj[bucket]+=Number(r.n);
      obj.total+=Number(r.n);
      obj.imported+=Number(r.suggestions);
    }
    suppliers.set(id,entry);
  }
  return {totals, proposals:items+sellers, suppliers:[...suppliers.values()].sort((a,b)=>b.pending-a.pending||a.name.localeCompare(b.name,"ar"))};
}

export async function memoryQueue(db:PrismaClient, q:unknown) {
  const {state,term,page,supplier,focus,position} = z.object({
    state:z.enum([...states,"imported"]).default("pending"),
    supplier:z.union([z.literal("unknown"),z.string().uuid()]).optional(),
    focus:z.string().uuid().optional(),position:z.coerce.number().int().positive().optional(),
    term:z.string().trim().max(150).default(""),page:z.coerce.number().int().positive().max(100000).default(1)}).parse(q);
  const groups = new Map<string,{key:string; supplier:string; supplierId:string|null; name:string|null;
    imported:boolean; code:string|null; unit:string|null; pack:string|null; brand:string|null; barcode:string|null; refs:Ref[]}>();
  // Read only unresolved rows of open documents. Never list held-out samples or the archive.
  const rows = await db.$queryRaw<{invoiceId:string; position:number; version:number; number:string;
    supplierId:string|null; supplier:string|null; issuedOn:Date|null; detail:Prisma.JsonValue}[]>`
    SELECT l.invoice_id invoiceId, l.position, i.version, i.number, i.supplier_id supplierId,
      COALESCE(s.supplier_name,i.supplier_name) supplier, i.issued_on issuedOn,
      JSON_OBJECT(
        'name', JSON_EXTRACT(l.detail,'$.name'),
        'code', JSON_EXTRACT(l.detail,'$.code'),
        'barcode', JSON_EXTRACT(l.detail,'$.barcode'),
        'additionalBarcodes', JSON_EXTRACT(l.detail,'$.additionalBarcodes'),
        'brand', JSON_EXTRACT(l.detail,'$.brand'),
        'pack', JSON_EXTRACT(l.detail,'$.pack'),
        'unit', JSON_EXTRACT(l.detail,'$.unit'),
        'quantity', JSON_EXTRACT(l.detail,'$.quantity'),
        'price', JSON_EXTRACT(l.detail,'$.price'),
        'confirmed', JSON_EXTRACT(l.detail,'$.confirmed'),
        'itemId', JSON_EXTRACT(l.detail,'$.itemId'),
        'factor', JSON_EXTRACT(l.detail,'$.factor'),
        'memoryDecision', JSON_EXTRACT(l.detail,'$.memoryDecision'),
        'memorySuggestion', JSON_EXTRACT(l.detail,'$.memorySuggestion')
      ) detail
    ${source} AND ${unresolved} AND ${workflow} = ${state==="imported"?"pending":state}
    ${state==="imported"?Prisma.sql`AND ${imported}`:Prisma.empty}
    ${supplier==="unknown"?Prisma.sql`AND i.supplier_id IS NULL`:supplier?Prisma.sql`AND i.supplier_id=${supplier}`:Prisma.empty}
    ORDER BY i.issued_on, i.number, l.position`;
  for(const r of rows){
    const l=(typeof r.detail==="string"?JSON.parse(r.detail):r.detail) as Line;
    if(!open(l)||stateOf(l)!==(state==="imported"?"pending":state))continue;
    const identity=grouping(r.supplierId,l)+(r.supplierId&&r.issuedOn?"":r.invoiceId);
    // Each visible batch must fit the decision schema, including unusually frequent lines.
    let key=identity;
    for(let part=2; (groups.get(key)?.refs.length??0)>=200; part++) key=identity+":"+part;
    let group=groups.get(key);
    if(!group){
      group={key,imported:!!l.memorySuggestion,supplier:r.supplier??"",supplierId:r.supplierId,name:l.name,code:l.code,unit:l.unit,
        barcode:l.barcode,brand:l.brand,pack:l.pack,refs:[]};
      groups.set(key,group);
    }
    group.refs.push({invoiceId:r.invoiceId,position:Number(r.position),version:Number(r.version),number:r.number,
      date:r.issuedOn?.toISOString().slice(0,10)??null,quantity:l.quantity,price:l.price});
  }
  const needle=term.toLowerCase();
  const data=[...groups.values()].filter(g=>[g.name,g.code,g.barcode,g.supplier,...g.refs.map(r=>r.number)]
    .some(x=>x?.toLowerCase().includes(needle))).sort((a,b)=>b.refs.length-a.refs.length);
  const index=focus?data.findIndex(g=>g.refs.some(r=>r.invoiceId===focus&&r.position===position)):-1;
  const current=index<0?Math.min(page,Math.max(1,Math.ceil(data.length/15))):Math.floor(index/15)+1;
  return {count:data.reduce((n,g)=>n+g.refs.length,0),groups:data.length,page:current,
    rows:data.slice((current-1)*15,current*15)};
}

export async function memoryDetail(db:PrismaClient,q:unknown){
  const {invoiceId,position,version,term,proposal}=z.object({invoiceId:z.string().uuid(),position:z.coerce.number().int().positive(),
    version:z.coerce.number().int().positive(),term:z.string().trim().max(150).default(""),proposal:z.string().uuid().optional()}).parse(q);
  const rule=proposal?await db.invoiceRule.findFirst({where:{id:proposal,invoiceId,position,version,status:{in:["pending","deferred"]}}}):null;
  if(proposal&&!rule)throw new ConflictException();
  const doc=await db.invoice.findFirst({where:{id:invoiceId,...allowed,...(rule?{status:{in:["attention","draft","reviewed"]}}:{version})},
    select:{supplierId:true,files:{orderBy:{position:"asc"},select:{id:true,name:true,pages:true,mime:true}},
      lines:{where:{position},select:{detail:true}}}});
  if(!doc||!doc.lines.length)throw new ConflictException();
  const l=doc.lines[0].detail as unknown as Line;
  if(!rule&&!open(l))throw new ConflictException();
  if(rule&&(rule.supplierId!==doc.supplierId||rule.matchKey!==ruleKey(l)||rule.itemId!==l.itemId))throw new ConflictException();
  const ids=[...new Set([l.itemId,l.memorySuggestion?.itemId,l.unitSuggestion?.itemId,...(l.alternatives??[]).map(a=>a.id)].filter((x):x is string=>!!x))];
  const items=await db.item.findMany({where:{deletedAt:null,status:"active",...(term?{OR:[{sku:{contains:term}},
    {barcode:term},{nameAr:{contains:term}},{nameEn:{contains:term}},{nameUr:{contains:term}}]}:{id:{in:ids}})},
    select:{id:true,sku:true,nameAr:true,imageObjectKey:true,itemUnits:{where:{status:"active",unit:{status:"active"}},
      select:{unitId:true,unit:{select:{nameAr:true}},isBaseUnit:true,conversionFactorToBase:true}}},take:15,orderBy:{sku:"asc"}});
  const revision=await db.purchasePriceState.findUnique({where:{id:1}});
  const prices=doc.supplierId&&revision?await db.purchasePriceSummary.findMany({where:{itemId:{in:items.map(i=>i.id)},
    supplierId:doc.supplierId,historyRevision:revision.revision,purchaseCount:{gt:0}},
    select:{itemId:true,baseUnitId:true,lastCost:true,lastPurchasedOn:true}}):[];
  if(!term)items.sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id));
  const suggested=l.memorySuggestion;
  const suggestion=suggested&&items.some(i=>i.id===suggested.itemId&&i.itemUnits.some(u=>u.isBaseUnit&&u.unitId===suggested.baseUnitId))
    ? {itemId:suggested.itemId,unit:suggested.unit,factor:suggested.factor}:null;
  return {files:doc.files,suggestion,line:{name:l.name,code:l.code,unit:l.unit,pack:l.pack,brand:l.brand,barcode:l.barcode,page:l.page,
    box:l.box,quantity:l.quantity,price:l.price,itemId:l.itemId,factor:l.factor,hint:l.unitSuggestion},
    items:items.map(({imageObjectKey,...i})=>{
      const base=i.itemUnits.find(u=>u.isBaseUnit);
      const price=prices.find(p=>p.itemId===i.id&&p.baseUnitId===base?.unitId);
      return {...i,base:base?.unit.nameAr,photo:imageObjectKey?.split("/").pop()??null,
        last:price?.lastCost?.toFixed(),date:price?.lastPurchasedOn?.toISOString().slice(0,10)};
    })};
}

const entry = mapping.extend({
  invoiceId:z.string().uuid(),number:z.string().min(1).max(40),
  date:z.string().date(),supplierId:z.string().uuid(),position:target.shape.position,
  sku:z.string().min(1).max(150),baseUnitId:z.string().uuid(),
  sourceKey:z.string().regex(/^[a-f0-9]{64}$/),
  quantity:z.string().nullable(),price:z.string().nullable()
}).strict();

// A handoff annotates a draft. It must never select the item, complete a
// review or feed the matcher until a warehouse reviewer makes a decision.
export async function importMemory(db:PrismaClient,actorId:string,input:unknown) {
  const {entries}=z.object({format:z.literal("rom-memory-v1"),entries:z.array(entry).min(1).max(200)}).strict().parse(input);
  const ids=[...new Set(entries.map(e=>e.invoiceId))].sort();
  if(new Set(entries.map(e=>e.invoiceId+":"+e.position)).size!==entries.length)throw new BadRequestException();
  return db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM invoices WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    const docs=await tx.invoice.findMany({where:{...allowed,id:{in:ids},supplier:{status:"active",deletedAt:null}},
      select:{id:true,number:true,supplierId:true,version:true,versions:{orderBy:{version:"desc"},take:1}}});
    const items=await tx.item.findMany({where:{id:{in:entries.map(e=>e.itemId)},status:"active",deletedAt:null},
      select:{id:true,sku:true,itemUnits:{where:{isBaseUnit:true,status:"active",unit:{status:"active"}},select:{unitId:true}}}});
    const skipped:{number:string;position:number}[]=[];
    let added=0,existing=0;
    for(const id of ids){
      const doc=docs.find(d=>d.id===id),v=doc?.versions[0];
      const draft=v?.payload as unknown as Draft & {items:Line[]};
      let changed=false;
      for(const e of entries.filter(e=>e.invoiceId===id)){
        const item=items.find(i=>i.id===e.itemId);
        const line:Line|undefined=draft?.items?.[e.position-1];
        if(!doc||!v||doc.version!==v.version||!["processed_json","draft"].includes(v.kind)||
          doc.number!==e.number||doc.supplierId!==e.supplierId||draft.supplierId!==doc.supplierId||draft.date!==e.date||
          !item||item.sku!==e.sku||item.itemUnits[0]?.unitId!==e.baseUnitId||
          !line||!open(line)||line.memoryDecision||line.confirmed||line.propose||
          (line.itemId&&line.itemId!==e.itemId)||(line.factor&&!new Prisma.Decimal(line.factor).eq(e.factor))||
          (line.unit&&line.unit!==e.unit)||ruleKey(line)!==e.sourceKey||
          line.quantity!==e.quantity||line.price!==e.price){
          skipped.push({number:e.number,position:e.position});continue;
        }
        if(line.memorySuggestion){
          const prior=line.memorySuggestion;
          if(prior.itemId===e.itemId&&prior.baseUnitId===e.baseUnitId&&prior.unit===e.unit&&prior.factor===e.factor)existing++;
          else skipped.push({number:e.number,position:e.position});
          continue;
        }
        line.memorySuggestion={itemId:e.itemId,baseUnitId:e.baseUnitId,unit:e.unit,factor:e.factor};
        await tx.invoiceLine.update({where:{invoiceId_position:{invoiceId:id,position:e.position}},
          data:{detail:line as unknown as Prisma.InputJsonObject}});
        changed=true;added++;
      }
      if(changed&&doc&&v){
        const version=doc.version+1;
        await tx.invoiceRevision.create({data:{invoiceId:id,version,actorId,kind:"draft",
          payload:draft as unknown as Prisma.InputJsonObject}});
        await tx.invoice.update({where:{id,version:doc.version},data:{version}});
        await tx.invoiceMatchTarget.updateMany({where:{invoiceId:id},data:{version}});
      }
    }
    return {added,existing,skipped};
  },{timeout:30000});
}

export async function decideMemory(service:InvoiceService,actorId:string,input:unknown) {
  const {targets,state,mapping:choice}=decision.parse(input);
  if((state==="approved")!==!!choice) throw new BadRequestException();
  const ids=[...new Set(targets.map(t=>t.invoiceId))].sort();
  if(new Set(targets.map(t=>t.invoiceId+":"+t.position)).size!==targets.length)throw new BadRequestException();
  return service.db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM invoices WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    const supplier=await tx.$queryRaw<{id:string}[]>`SELECT s.id FROM suppliers s JOIN invoices i ON s.id=i.supplier_id WHERE i.id=${ids[0]} FOR UPDATE`;
    const docs=await tx.invoice.findMany({where:{...allowed,id:{in:ids}},orderBy:[{issuedOn:"asc"},{id:"asc"}],
      select:{id:true,version:true,supplierId:true,versions:{orderBy:{version:"desc"},take:1}}});
    if(docs.length!==ids.length)throw new ConflictException();
    let group:string|undefined;
    for(const doc of docs){
      const v=doc.versions[0],refs=targets.filter(t=>t.invoiceId===doc.id);
      if(!v||v.version!==doc.version||!["draft","processed_json"].includes(v.kind)||refs.some(r=>r.version!==v.version))
        throw new ConflictException("Refresh the draft");
      const source=v.payload as unknown as {items:Line[]};
      const d=draftSchema.parse(v.payload);
      if(choice&&(!d.supplier?.trim()||!d.date||!d.supplierId||d.supplierId!==supplier[0]?.id||d.supplierId!==doc.supplierId))
        throw new ConflictException("Check supplier and date");
      if(choice)await rejectBuyerAsSeller(tx,d.taxNumber);
      for(const ref of refs){
        const old=source.items[ref.position-1];
        if(!old||!open(old))throw new ConflictException("Already matched");
        const key=grouping(doc.supplierId,old)+(doc.supplierId&&d.date?"":doc.id);
        if(group!==undefined&&group!==key)throw new ConflictException("Different identities");
        group=key;
        if(choice){
          if(!old.name?.trim()|| (targets.length>1&&old.itemId&&old.itemId!==choice.itemId))
            throw new ConflictException("Check previous selection");
          Object.assign(d.items[ref.position-1],choice,{confirmed:true,propose:false});
        }
      }
      // A deferred/rejected line is a workflow decision only. Re-running the
      // matcher would silently accept other rows if new rules have appeared.
      if(!choice){
        const version=v.version+1;
        for(const {position} of refs){
          const line=source.items[position-1];
          Object.assign(line,{memoryDecision:{state,actorId,version}});
          await tx.invoiceLine.update({where:{invoiceId_position:{invoiceId:doc.id,position}},
            data:{detail:line as unknown as Prisma.InputJsonObject}});
        }
        await tx.invoiceRevision.create({data:{invoiceId:doc.id,version,actorId,kind:"draft",
          payload:source as unknown as Prisma.InputJsonObject}});
        await tx.invoice.update({where:{id:doc.id,version:v.version},data:{version}});
        await tx.invoiceMatchTarget.updateMany({where:{invoiceId:doc.id},data:{version}});
        continue;
      }
      const saved=await service.save(doc.id,v.version,actorId,draftSchema.parse(d),"draft",undefined,
        {tx,positions:refs.map(r=>r.position),state: "approved"});
      const position=refs[0].position;
      const line=d.items[position-1],matchKey=ruleKey(line),effective=new Date(d.date!);
      const base=await tx.itemUnit.findFirstOrThrow({where:{itemId:choice.itemId,isBaseUnit:true,status:"active",unit:{status:"active"}}});
      const prior=await tx.invoiceRule.findMany({where:{supplierId:d.supplierId!,matchKey,effective:{lte:effective},
        status:{in:["approved","pending","deferred"]}},orderBy:{effective:"desc"}});
      if(prior.some(p=>p.status!=="approved")||prior.filter(p=>+p.effective===+prior[0].effective)
        .some(p=>p.itemId!==choice.itemId||!p.factor.eq(choice.factor)||p.baseUnitId!==base.unitId))
        throw new ConflictException("Existing rule differs");
      if(!prior.length)await tx.invoiceRule.create({data:{invoiceId:doc.id,version:saved.version,position,
        supplierId:d.supplierId!,itemId:choice.itemId,baseUnitId:base.unitId,factor:choice.factor,effective,matchKey,
        status:"approved",decidedBy:actorId,decidedAt:new Date(),source:{name:line.name,code:line.code,unit:line.unit,
          brand:line.brand,barcode:line.barcode,pack:line.pack,originalUnit:source.items[position-1].unit,fromWorkspace:true}}});
    }
    return {lines:targets.length,documents:docs.length};
  },{timeout:30000});
}
