import { useState, useEffect } from "react";
import { get, type MapRow } from "./invoice-api";
import { useText } from "./core";
import "./variance.css";

type Part={position:number;sheetId:string;lineKey:string;quantity:string};
export type Distribution={parts:Part[];outsideReason?:string};
type Option={sheetId:string;sheetLineId:string;number:string;request:string;branch:string;supplier:string;supplierId:string;
  itemId:string;unitId:string;quantity:string;received:string;cost?:string|null};
const key=(p:Option)=>p.sheetId+":"+p.sheetLineId;
const parse=(v:string)=>{
  if(!/^\d{1,28}(?:\.\d{1,12})?$/.test(v))return null;
  const [a,b=""]=v.split(".");
  return BigInt(a+b.padEnd(12,"0"));
};
const display=(v:bigint):string=>{
  if(v<0n)return "−"+display(-v);
  const s=v.toString().padStart(13,"0");
  return (s.slice(0,-12)+"."+s.slice(-12)).replace(/0+$/,"").replace(/\.$/,"");
};

export function InvoiceSplit({doc,disabled,confirm,submit}:{doc:MapRow;disabled:boolean;confirm:string;submit:(d:Distribution)=>void}){
  const {t}=useText(),draft=doc.purchaseDraft.snapshot;
  const [term,search]=useState(""),[query,find]=useState({text:"",page:1}),[busy,load]=useState(true),[error,fail]=useState(false);
  const [seen,put]=useState<Record<string,Option>>({}),[options,list]=useState<Option[]>([]),[more,next]=useState(false);
  const [parts,edit]=useState<Part[]>([]),[prior,previous]=useState<Part[]>([]),[reason,setReason]=useState<string>(draft.reason??"");
  useEffect(()=>{
    let current=true;load(true);fail(false);
    get("/"+doc.id+"/purchase-options?"+new URLSearchParams({term:query.text,page:String(query.page)}))
      .then(data=>{
        if(!current)return;
        if(data.version!==doc.version||!Array.isArray(data.options))throw Error();
        list(data.options);previous(data.previous??[]);next(!!data.more);
        put(old=>({...old,...Object.fromEntries(data.options.map((o:Option)=>[key(o),o]))}));
      }).catch(()=>{if(current)fail(true)}).finally(()=>{if(current)load(false)});
    return ()=>{current=false};
  },[doc.id,doc.version,query]);
  let invalid=false,outside=false;
  const preview=(draft.lines as MapRow[]).map(line=>{
    const total=parse(line.baseQuantity)??0n;
    const picks=parts.filter(p=>p.position===line.position);
    const left=picks.reduce((r,p)=>r-(parse(p.quantity)??0n),total);
    if(total<=0n||left<0n||picks.some(p=>(parse(p.quantity)??0n)<=0n))invalid=true;
    if(left>0n)outside=true;
    const eligible=options.filter(o=>o.itemId===line.itemId&&o.unitId===line.baseId&&!picks.some(p=>p.lineKey===o.sheetLineId&&p.sheetId===o.sheetId));
    const label=(o:Option)=>[o.number,o.request,o.branch,o.supplier].join(" · ");
    return <div key={line.position} className="pv-line">
      <strong>{line.position}. {line.name} · {line.baseQuantity} {line.base}</strong>
      <span className={left<0n?"pv-bad":""}>{left<0n?t("تجاوز الكمية","Overallocated","مقدار زیادہ"):t("خارج القوائم","Outside lists","فہرست سے باہر")} {display(left)}</span>
      {picks.map(p=>{
        const o=seen[p.sheetId+":"+p.lineKey];
        const all=parts.filter(a=>a.lineKey===p.lineKey&&a.sheetId===p.sheetId).reduce((a,b)=>a+(parse(b.quantity)??0n),0n);
        const balance=(parse(o.quantity)??0n)-(parse(o.received)??0n)-all;
        return <div className="pv-share" key={key(o)}>
          <div><b>{label(o)}</b><small>{t("المطلوب","Ordered","مطلوب")} {o.quantity} · {t("مثبت سابقًا","Already invoiced","سابقہ")} {o.received} · {balance<0n?t("زيادة","Excess","زائد"):t("المتبقي","Remaining","باقی")} {display(balance<0n?-balance:balance)}</small>
          <small>{t("سعر القائمة","List price","فہرست کی قیمت")} {o.cost??"—"} · {t("الفاتورة","Invoice","انوائس")} {line.unitCost}
          {draft.supplierId!==o.supplierId&&<b className="pv-bad"> · {t("مورد مختلف","Different supplier","مختلف سپلائر")}</b>}</small></div>
          <label>{t("الحصة","Share","حصہ")} ({line.base})<input inputMode="decimal" value={p.quantity} disabled={disabled}
            onChange={e=>edit(parts.map(a=>a===p?{...a,quantity:e.target.value}:a))}/></label>
          <button disabled={disabled} onClick={()=>edit(parts.filter(a=>a!==p))}>{t("إزالة","Remove","ہٹائیں")}</button>
        </div>;
      })}
      <select value="" aria-label={t("قائمة الشراء","Purchase list","خریداری فہرست")+" "+line.position} disabled={disabled||busy||error||!eligible.length}
        onChange={e=>{
          const o=seen[e.target.value];if(!o)return;
          const occupied=parts.filter(a=>a.lineKey===o.sheetLineId&&a.sheetId===o.sheetId).reduce((a,b)=>a+(parse(b.quantity)??0n),0n);
          const remaining=(parse(o.quantity)??0n)-(parse(o.received)??0n)-occupied;
          edit([...parts,{position:line.position,sheetId:o.sheetId,lineKey:o.sheetLineId,quantity:left>0n?display(remaining>0n&&remaining<left?remaining:left):""}]);
        }}>
        <option value="">{eligible.length?t("+ ربط بقائمة شراء","+ Allocate to list","فہرست سے جوڑیں"):t("لا توجد قائمة أخرى مطابقة في هذه الصفحة","No other matching list on this page","اس صفحے پر فہرست نہیں")}</option>
        {eligible.map(o=><option key={key(o)} value={key(o)}>{label(o)} · {o.quantity} {line.base}</option>)}
      </select>
    </div>;
  });
  return <div className="pv">
    <h3>{t("توزيع بنود الفاتورة","Allocate invoice lines","انوائس کی تقسیم")}</h3>
    {prior.length>0&&<p className="pv-bad">{t("تصحيح فاتورة مرتبطة. أعد توزيع الحصص قبل الاعتماد.","Correction: allocate previous shares again.","حصے دوبارہ تقسیم کریں۔")}</p>}
    <div className="pv-bar"><input placeholder={t("رقم قائمة الشراء","List number","فہرست نمبر")} value={term} maxLength={80} onChange={e=>search(e.target.value)}/>
      <button disabled={busy||disabled} onClick={()=>find({page:1,text:term})}>{t("بحث","Search","تلاش")}</button>
      <button disabled={disabled||busy||query.page===1} onClick={()=>find({...query,page:query.page-1})}>−</button>{query.page}
      <button disabled={disabled||busy||!more} onClick={()=>find({...query,page:query.page+1})}>+</button></div>
    {busy?<p role="status">…</p>:error?<p role="alert">{t("تعذّر تحميل القوائم. أعد البحث أو حدّث الفاتورة.","Reload the invoice or search again.","دوبارہ تلاش کریں۔")}</p>:preview}
    {outside&&<label>{t("سبب الشراء خارج القوائم","Reason for unallocated quantities","فہرست سے باہر خریداری کی وجہ")}
      <input required maxLength={500} disabled={disabled} value={reason} onChange={e=>setReason(e.target.value)}/></label>}
    <button className="primary" disabled={busy||error||disabled||invalid||(outside&&!reason.trim())}
      onClick={()=>submit({parts,...(outside?{outsideReason:reason.trim()}:{})})}>{confirm}</button>
  </div>;
}
