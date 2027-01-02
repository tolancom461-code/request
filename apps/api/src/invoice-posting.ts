import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { digest, draftSchema, norm, processInvoice } from "./invoice-engine.js";
import { refreshInvoicePrices } from "./purchase-price-summaries.js";
import { NUMBERING_TIME_ZONE } from "./document-numbering.service.js";
import { randomUUID } from "node:crypto";
import { allocationSchema, splitCosts } from "./purchase-variance.js";
import { lockEvidence, reduceOutstanding } from "./invoice-evidence.js";

const purchaseDay = new Intl.DateTimeFormat("sv-SE", { timeZone: NUMBERING_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

const reason = z.string().trim().min(1).max(500);
const version = z.number().int().positive();
const command = z.discriminatedUnion("action", [
  z.object({ action:z.literal("approve"), version, parts:z.array(allocationSchema).max(5000).default([]), outsideReason:reason.optional() }).strict(),
  z.object({ action:z.literal("cancel"), version, reason }).strict(),
  z.object({ action:z.literal("correct"), version, reason }).strict(),
]);
type Action = z.infer<typeof command>;
type Tx = Prisma.TransactionClient;
const kinds = {approve:"posted", cancel:"cancelled", correct:"draft"} as const;
const statuses = {approve:"approved",cancel:"cancelled",correct:"draft"} as const;
const conflict = () => new ConflictException("Stale invoice or existing purchase");
const invalid = () => new BadRequestException("Review invoice, totals and current units");
const asJson = (value:unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;

// Read the saved review, never accept money or item choices in a posting request.
async function transition(tx: Tx, invoiceId:string, actorId:string, input:Action) {
  const [locked] = await tx.$queryRaw<{version:number;supplier:string|null}[]>`SELECT version,supplier_id supplier FROM invoices WHERE id=${invoiceId} FOR UPDATE`;
  if (!locked) throw new NotFoundException();
  const next = input.version+1;
  const kind = kinds[input.action], status = statuses[input.action];
  const note = input.action === "approve" ? null : input.reason;
  const parts=input.action==="approve"?input.parts:[];
  const outsideReason=input.action==="approve"?input.outsideReason:undefined;
  const distribution=digest(JSON.stringify([parts,outsideReason??null]));
  // A transaction retry is a receipt lookup, even if another version now exists.
  if (Number(locked.version) !== input.version) {
    const saved=await tx.invoiceRevision.findUnique({where:{invoiceId_version:{invoiceId,version:next}}});
    const receipt=(saved?.payload as Prisma.JsonObject | undefined)?.posting as Prisma.JsonObject | undefined;
    if (saved?.kind===kind && saved.actorId===actorId && receipt?.action===input.action && receipt.reason===note &&
        (input.action!=="approve" || receipt.distribution===distribution))
      return {id:invoiceId,version:next,status,repeated:true};
    throw conflict();
  }
  // Acquire item and supplier locks before the first consistent read. This includes
  // items removed by a correction, which also need their summaries rebuilt.
  const supplierId=locked.supplier;
  if (!supplierId) throw conflict();
  const targets=input.action==="correct"?[]:await lockEvidence(tx,invoiceId,parts);
  await tx.$queryRaw`SELECT id FROM suppliers WHERE id=${supplierId} FOR UPDATE`;
  const previous=await tx.$queryRaw<{item:string;v:number}[]>`SELECT item_id item, version v FROM invoice_cost_lines
    WHERE invoice_id=${invoiceId} AND reversed_version IS NULL FOR UPDATE`;
  const current=await tx.$queryRaw<{item:string|null}[]>`SELECT item_id item FROM invoice_lines WHERE invoice_id=${invoiceId} FOR UPDATE`;
  const ids=[...new Set([...previous,...current].map(l=>l.item).filter((v):v is string=>!!v))].sort();
  if (ids.length) await tx.$queryRaw`SELECT id FROM items WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const doc=await tx.invoice.findUniqueOrThrow({where:{id:invoiceId},include:{
    purchaseDraft:true,versions:{where:{OR:[{version:input.version},{kind:"sample"}]}},
    files:{select:{pages:true}},lines:{select:{position:true,itemId:true},orderBy:{position:"asc"}}
  }});
  const revision=doc.versions.find(r=>r.version===doc.version);
  if(!revision || !doc.purchaseDraft || doc.historicalId || doc.versions.some(v=>v.kind==="sample") ||
     !doc.reference || !doc.issuedOn || !doc.reviewKey || doc.version!==input.version) throw conflict();
  if(input.action==="approve" && (doc.status!=="reviewed" || revision.kind!=="reviewed_json" ||
    doc.purchaseDraft.version!==doc.version)) throw conflict();
  if(input.action==="cancel" && (doc.status!=="approved" || !previous.length)) throw conflict();
  if(input.action==="correct" && !["reviewed","approved","cancelled"].includes(doc.status)) throw conflict();
  const original=revision.payload as Prisma.JsonObject;
  const posting={action:input.action,reason:note,distribution,reviewVersion:doc.purchaseDraft.version,
    previousApproval:previous.length?Number(previous[0].v):null};
  const data:(Prisma.InvoiceCostLineCreateManyInput & {id:string;netAmount:string;baseQuantity:string})[]=[];
  if(input.action==="approve"){
    const draft=draftSchema.parse(original);
    const checked=await processInvoice(tx,draft,true,doc.files.reduce((n,f)=>n+f.pages,0));
    const snapshot=doc.purchaseDraft.snapshot as Prisma.JsonObject;
    const lines=snapshot.lines as Prisma.JsonObject[];
    const totals=snapshot.totals as Prisma.JsonObject;
    if(!checked.valid || checked.history || !checked.items.length || checked.items.length!==doc.lines.length ||
      checked.supplierId!==supplierId || checked.date!==doc.issuedOn.toISOString().slice(0,10) ||
      checked.reference!==doc.reference || checked.currency!=="SAR" || checked.date>purchaseDay.format(new Date()) ||
      doc.reviewKey!==digest(JSON.stringify([supplierId,norm(doc.reference)])) ||
      !checked.totals.total || !doc.grandTotal?.eq(checked.totals.total) ||
      snapshot.supplierId!==supplierId || snapshot.date!==checked.date || snapshot.reference!==doc.reference ||
      snapshot.currency!=="SAR" || !Array.isArray(lines) || lines.length!==checked.items.length ||
      Object.entries(checked.totals).some(([key,value])=>totals?.[key]!==value)) throw invalid();
    const same={supplierId,invoiceReference:doc.reference.trim()};
    if(await tx.purchaseReceipt.findFirst({where:same,select:{id:true}}) ||
       await tx.openingPurchase.findFirst({where:same,select:{id:true}})) throw conflict();
    for(const [i,line] of checked.items.entries()){
      const saved=lines[i], calc=line.calc;
      if(!line.confirmed || !line.itemId || !line.baseId || !line.unit?.trim() || !line.factor ||
        !calc.net || !calc.price || !new Prisma.Decimal(calc.quantity).gt(0) ||
        doc.lines[i].position!==i+1 || doc.lines[i].itemId!==line.itemId ||
        saved?.position!==i+1 || saved.itemId!==line.itemId || saved.baseId!==line.baseId ||
        saved.unit!==line.unit || saved.factor!==line.factor || saved.quantity!==line.quantity ||
        saved.price!==line.price || saved.baseQuantity!==calc.quantity || saved.unitCost!==calc.price ||
        saved.net!==calc.net || saved.tax!==calc.tax || saved.total!==calc.total) throw invalid();
      data.push({id:randomUUID(),invoiceId,version:next,position:i+1,activeKey:invoiceId+":"+(i+1),supplierId,
        itemId:line.itemId,baseUnitId:line.baseId,baseQuantity:calc.quantity,netAmount:calc.net,
        unitCost:calc.price,purchasedOn:doc.issuedOn,invoiceReference:doc.reference});
    }
  }
  const payload={...original,posting};
  await tx.invoiceRevision.create({data:{invoiceId,version:next,kind,actorId,payload:asJson(payload)}});
  if(input.action==="correct"){
    // The review is immutable in invoice_revisions. Only the queue pointer is freed.
    await tx.invoicePurchaseDraft.delete({where:{invoiceId}});
  } else {
    if(previous.length)await tx.invoiceCostLine.updateMany({where:{invoiceId,reversedVersion:null},
      data:{activeKey:null,reversedVersion:next}});
    if(data.length){
      const {result,outside}=splitCosts(data,targets,parts,outsideReason);
      await tx.invoiceCostLine.createMany({data:data.map(row=>({...row,outsideReason:outside.has(row.id)?outsideReason:null}))});
      if(result.length)await tx.invoicePurchaseShare.createMany({data:result});
      await reduceOutstanding(tx,targets,parts);
    }
    await refreshInvoicePrices(tx,ids,supplierId,input.action==="approve"?invoiceId:undefined);
  }
  await tx.invoice.update({where:{id:invoiceId,version:input.version},data:{status,version:next}});
  return {id:invoiceId,status,version:next,repeated:false};
}

export async function postInvoice(db:PrismaClient,invoiceId:string,actorId:string,body:unknown){
  const input=command.parse(body);
  try{
    return await db.$transaction(tx=>transition(tx,invoiceId,actorId,input),{timeout:60000,maxWait:10000,isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
  }catch(error){
    if(error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2025","P2034"].includes(error.code))
      throw conflict();
    throw error;
  }
}
