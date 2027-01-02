import { useEffect, useRef, useState } from "react";
import { useText } from "./core";
import { get, send, type MapRow } from "./invoice-api";
import { Original } from "./invoices";
import { RuleInbox } from "./invoice-rules";
import "./invoices.css";

export function MemoryEditor({ row, proposal, onClose, onPosition }: {
  row:MapRow; proposal?:string; onClose:(changed:boolean,next?:boolean,remaining?:MapRow)=>void; onPosition?:(ref:MapRow)=>void;
}) {
  const {t}=useText();
  const [index,pick]=useState(row.offset??0),[term,search]=useState(""),[query,setQuery]=useState("");
  const [data,set]=useState<MapRow>(),[item,select]=useState<MapRow>();
  const [unit,setUnit]=useState(""),[factor,setFactor]=useState(""),[all,batch]=useState(false);
  const [busy,lock]=useState(false),[error,fail]=useState(false);
  const ref=row.refs[index];
  const lookup=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let active=true;
    set(undefined);fail(false);
    const params=new URLSearchParams({invoiceId:ref.invoiceId,position:String(ref.position),version:String(ref.version),term:query});
    if(proposal)params.set("proposal",proposal);
    get("/memory/detail?"+params).then(res=>{
      if(!active)return;
      set(res);
      if(!query){
        const l=res.line,s=res.suggestion;
        select(res.items.find((i:MapRow)=>i.id===(l.itemId||s?.itemId||l.hint?.itemId)));
        setUnit(l.unit||s?.unit||l.hint?.unit||"");setFactor(l.factor||s?.factor||l.hint?.factor||"");
      }
    }).catch(()=>active&&fail(true));
    return ()=>{active=false};
  },[ref,proposal,query]);
  async function decide(state:string,next=false){
    if(busy)return;
    lock(true);fail(false);
    const mapping={itemId:item?.id,unit:unit.trim(),factor:factor.trim()};
    const targets=(all?row.refs:[ref]).map(({invoiceId,position,version}:MapRow)=>({invoiceId,position,version}));
    try {
      if(proposal)await send("/rules/"+proposal,{kind:"item",status:state,...(state==="approved"?{correction:mapping}:{})});
      else await send("/memory/decide",{targets,state,...(state==="approved"?{mapping}:{})});
      window.dispatchEvent(new Event("rom-memory-refresh"));
      onClose(true,next,all?undefined:row.refs.find((v:MapRow)=>v!==ref));
    }catch{fail(true)}finally{lock(false)}
  }
  const canSave=data&&item?.base&&unit.trim()&&Number(factor)>0&&ref.date&&row.supplierId;
  return <section className="iv iv-card lm-editor">
    <div className="iv-flex"><button disabled={busy} onClick={()=>onClose(false)}>{t("رجوع","Back","واپس")}</button>
      <strong>{row.supplier} · {row.name}</strong>
      <select aria-label={t("المستند","Document","سند")} value={index} disabled={busy}
        onChange={e=>{pick(Number(e.target.value));onPosition?.(row.refs[Number(e.target.value)]);setQuery("");search("");batch(false);select(undefined)}}>
        {row.refs.map((r:MapRow,i:number)=><option key={i} value={i}>{r.number} · #{r.position} · {r.date||"—"}</option>)}
      </select></div>
    {error&&<p role="alert">{t("تعذّر التنفيذ. راجع النسخة الحالية والربط والقواعد القائمة ثم حدّث القائمة.","Check the revision, mapping and existing rules, then refresh.","ربط اور موجودہ قواعد دیکھیں اور فہرست دوبارہ کھولیں۔")}</p>}
    {!data&&!error&&<progress/>}
    <div className="lm-grid">
      <div>{data?.files.length?<Original key={ref.invoiceId} files={data.files} line={data.line} filePath="/memory/file/"/>:
        <p>{t("لا توجد معاينة","Preview unavailable","تصویر نہیں")}</p>}</div>
      <div className="iv">
        {data&&<div><b>{[data.line.name,data.line.code,data.line.barcode,data.line.brand,data.line.pack].filter(Boolean).join(" · ")}</b>
          <p>{data.line.quantity} {data.line.unit||t("وحدة مفقودة","Missing unit","اکائی نہیں")} × {data.line.price}</p></div>}
        {(!ref.date||!row.supplierId)&&<p role="alert">{t("يلزم استكمال المورد والتاريخ في المسودة أولًا.","Complete supplier and date in the draft first.","پہلے سپلائر اور تاریخ درج کریں")}</p>}
        {data?.suggestion&&<p className="lm-notice">{t("اقتراح مستورد ينتظر قرارك. تحقّق من العبوة والمعامل.","Imported suggestion. Verify the pack and factor.","درآمد شدہ تجویز۔ پیک اور مقدار چیک کریں۔")}</p>}
        <form className="iv-flex" onSubmit={e=>{e.preventDefault();setQuery(term.trim())}}>
          <input ref={lookup} placeholder={t("اسم الصنف أو الرمز أو الباركود","Name, SKU or barcode","نام یا کوڈ")} value={term}
            onChange={e=>search(e.target.value)} maxLength={150} disabled={busy}/>
          <button disabled={busy}>{t("بحث","Search","تلاش")}</button>
          {query&&<button type="button" onClick={()=>{search("");setQuery("")}}>{t("البدائل","Suggestions","تجاویز")}</button>}
        </form>
        <div className="lm-items">
          {data?.items.map((i:MapRow)=><button key={i.id} disabled={busy||!i.base} aria-pressed={item?.id===i.id}
            onClick={()=>{select(i);if(i.id!==item?.id)setFactor("")}}>
            {i.photo&&<img alt="" loading="lazy" src={"/api/v1/display/item/"+i.id+"/"+encodeURIComponent(i.photo)}
              onError={e=>{e.currentTarget.hidden=true}}/>}
            <span>{i.nameAr} · <bdi>{i.sku}</bdi><small>{t("آخر شراء من المورد","Last supplier price","آخری قیمت")} · {i.last??"—"} {i.last&&("/ "+i.base+" · "+i.date)}</small></span>
          </button>)}
          {data&&!data.items.length&&<small>{t("لا توجد نتائج. ابحث بالاسم أو الرمز.","No results. Try another name or SKU.","کوئی نتیجہ نہیں")}</small>}
        </div>
        <button disabled={busy} onClick={()=>{select(undefined);setFactor("");lookup.current?.focus();lookup.current?.select()}}>{t("اختيار صنف آخر","Choose another item","دوسری شے منتخب کریں")}</button>
        {item&&<><strong>{item.nameAr} · {item.sku}</strong><div className="iv-flex">
          {item.itemUnits.map((u:MapRow)=><button disabled={busy} key={u.unitId} onClick={()=>{
            if(!unit.trim())setUnit(u.unit.nameAr);setFactor(String(u.conversionFactorToBase))
          }}>{u.unit.nameAr} × {u.conversionFactorToBase}</button>)}</div></>}
        <div className="iv-flex">
          <label>{t("وحدة الفاتورة","Invoice unit","انوائس اکائی")}<input value={unit} disabled={busy} maxLength={100} onChange={e=>{setUnit(e.target.value);setFactor("")}}/></label>
          <label>{t("معامل التحويل","Factor","تبدیلی عامل")} {item?.base}<input inputMode="decimal" value={factor} disabled={busy} onChange={e=>setFactor(e.target.value)}/></label>
        </div>
        {item&&<small>{t("كل وحدة فاتورة تساوي","Each billed unit equals","ہر اکائی کے برابر")} {factor||"—"} {item.base}</small>}
        {row.refs.length>1&&<label><input type="checkbox" disabled={busy} checked={all} onChange={e=>batch(e.target.checked)}/>
          {t("تطبيق القرار على كل البنود المطابقة","Apply to all identical lines","تمام مماثل سطروں پر لاگو کریں")} ({row.refs.length})</label>}
        {proposal&&<small>{t("التصحيح يخص القاعدة للمستقبل ويحفظ المطابقة الأصلية في السجل.","Corrections change the rule and preserve the invoice.","درستگی صرف قاعدے پر لاگو ہوگی")}</small>}
        <div className="iv-flex">
        {!proposal&&<button className="lm-primary" disabled={busy||!canSave} onClick={()=>decide("approved",true)}>{t("اعتماد والتالي","Approve and next","منظور اور اگلا")}</button>}
        <button disabled={busy||!canSave} onClick={()=>decide("approved")}>{t("اعتماد المطابقة","Approve match","منظور کریں")}</button>
        {row.state!=="deferred"&&<button disabled={busy||!data} onClick={()=>decide("deferred")}>{t("تأجيل","Defer","ملتوی")}</button>}
        {!proposal&&row.state!=="missing"&&<button disabled={busy||!data} onClick={()=>decide("missing")}>{t("صنف غير موجود","Item not found","شے موجود نہیں")}</button>}
        {row.state!=="rejected"&&<button disabled={busy||!data} onClick={()=>decide("rejected")}>{t("رفض المطابقة","Reject match","رد کریں")}</button>}</div>
      </div>
    </div>
  </section>
}

type Bookmark = {supplier:string; state:string; invoiceId:string; position:number};
const readPoint=(key:string): Bookmark|undefined=>{
  try {
    const point=JSON.parse(localStorage.getItem(key)||"null");
    if(point&&typeof point.supplier==="string"&&typeof point.invoiceId==="string"&&
       Number.isInteger(point.position)&&["pending","deferred","rejected","missing","imported"].includes(point.state))return point;
  } catch { /* Browser storage can be disabled. Decisions remain on the server. */ }
};

function Handoff({done}:{done:()=>void}){
  const {t}=useText();
  const [file,choose]=useState<File>(),[busy,lock]=useState(false),[result,set]=useState<MapRow>();
  async function upload(){
    if(!file||busy)return;
    lock(true);set(undefined);
    try{
      if(file.size>512000)throw Error();
      const body=JSON.parse(await file.text());
      if(body?.format!=="rom-memory-v1"||!Array.isArray(body.entries))throw Error();
      set(await send("/memory/import",body));done();
    }catch{set({error:true})}finally{lock(false)}
  }
  return <details className="iv-card">
    <summary>{t("استيراد مقترحات التدريب","Import suggestions","تجاویز درآمد کریں")}</summary>
    <p>{t("ملف JSON لمراجعة المدير فقط. تُتخطى البنود التي تغيّرت أو حُسمت.","JSON for review only. Changed or resolved lines are skipped.","صرف جائزے کے لیے۔ تبدیل شدہ یا مکمل سطریں چھوڑ دی جائیں گی۔")}</p>
    <div className="iv-flex">
      <input aria-label={t("ملف المقترحات","Suggestions file","تجویز فائل")} disabled={busy} type="file" accept=".json,application/json"
        onChange={e=>{choose(e.target.files?.[0]);set(undefined)}}/>
      <button disabled={busy||!file} onClick={upload}>{t("إرسال للمراجعة","Send for review","جائزے کے لیے بھیجیں")}</button>
    </div>
    {busy&&<progress/>}
    {result?.error?<p role="alert">{t("تعذّر الاستيراد. تحقّق من الملف والاتصال.","Check the file and connection.","فائل اور رابطہ چیک کریں۔")}</p>:result&&
      <div role="status">{t("أُضيف","Added","شامل")} {result.added} · {t("موجود مسبقًا","Existing","موجود")} {result.existing} · {t("تُخطّي","Skipped","چھوڑ دیا")} {result.skipped.length}
      {result.skipped.map((r:MapRow)=><div key={r.number+":"+r.position}><bdi>{r.number} / {r.position}</bdi></div>)}</div>}
  </details>
}

export default function LearningMemory({live,scope="",admin=false}:{live:boolean;scope?:string;admin?:boolean}){
  const {t}=useText();
  const storageKey="rom.memory.cursor."+scope;
  const [cursor,bookmark]=useState<Bookmark|undefined>(()=>scope?readPoint(storageKey):undefined);
  const [page,go]=useState(1),[term,search]=useState(""),[query,filter]=useState("");
  const [supplier,choose]=useState(""),[stats,summary]=useState<MapRow>();
  const [state,status]=useState("pending"),[refresh,reload]=useState(0);
  const [rows,set]=useState<MapRow>(),[selected,select]=useState<MapRow>(),[failed,fail]=useState(false),[saved,notice]=useState(false);
  const pendingOpen=useRef<"first"|"last"|Bookmark|undefined>(undefined),[finished,end]=useState(false);
  function remember(point?:Bookmark){
    bookmark(point);
    if(!scope)return;
    try{
      if(point)localStorage.setItem(storageKey,JSON.stringify(point));
      else localStorage.removeItem(storageKey);
    }catch{ /* Saving a mapping must work without local storage. */ }
  }
  function mark(r:MapRow,ref:MapRow){
    remember({supplier:r.supplierId||"unknown",state,invoiceId:ref.invoiceId,position:ref.position});
  }
  function openRow(r:MapRow,offset=0){
    mark(r,r.refs[offset]);select({...r,offset,state});notice(false);end(false);
  }
  function reset(next:string,view:string,start?:"first"|Bookmark){
    choose(next);status(view);go(1);search("");filter("");notice(false);end(false);pendingOpen.current=start;reload(n=>n+1);
  }
  useEffect(()=>{
    if(!live){summary(undefined);return}
    let active=true;
    get("/memory/stats").then(res=>{if(active)summary(res)}).catch(()=>{if(active)summary(undefined)});
    return ()=>{active=false}
  },[live,refresh]);
  useEffect(()=>{
    if(!live){select(undefined);set(undefined);pendingOpen.current=undefined;return}
    let active=true;
    set(undefined);fail(false);
    const auto=pendingOpen.current;
    const params=new URLSearchParams({page:String(page),state,term:query});
    if(supplier)params.set("supplier",supplier);
    if(typeof auto==="object"){
      params.set("focus",auto.invoiceId);params.set("position",String(auto.position));
    }
    get("/memory/queue?"+params).then(r=>{
      if(!active)return;
      if(r.page&&page!==r.page)go(r.page);
      set(r);
      if(auto){
        const matching=typeof auto!=="object"?undefined:r.rows.find((g:MapRow)=>g.refs.some((v:MapRow)=>v.invoiceId===auto.invoiceId&&v.position===auto.position));
        const row=matching||(auto==="last"?r.rows[r.rows.length-1]:r.rows[0]);
        if(row)openRow(row,matching&&typeof auto==="object"?row.refs.findIndex((v:MapRow)=>v.invoiceId===auto.invoiceId&&v.position===auto.position):0);
        else {remember();end(true)}
        pendingOpen.current=undefined;
      }
    }).catch(()=>{if(active){fail(true);pendingOpen.current=undefined}});
    return ()=>{active=false}
  },[page,state,query,supplier,live,refresh]);
  function changed(){
    window.dispatchEvent(new Event("rom-memory-refresh"));
    reload(n=>n+1);
  }
  if(!live)return <p>{t("اتصل بالإنترنت لمراجعة الذاكرة.","Connect to review learning.","انٹرنیٹ سے جڑیں")}</p>;
  if(selected)return <MemoryEditor row={selected} onPosition={ref=>mark(selected,ref)} onClose={(ok,next,remaining)=>{
    select(undefined);notice(ok);
    if(!ok)return;
    const position=rows?.rows.findIndex((r:MapRow)=>r.key===selected.key);
    const following=remaining?selected:rows?.rows[position+1];
    const ref=remaining??following?.refs[0];
    const point=ref?{supplier:following.supplierId||"unknown",state,invoiceId:ref.invoiceId,position:ref.position}:undefined;
    remember(point);
    if(next){
      pendingOpen.current=point??"first";
      // The next group moves into the vacated last slot after the decision.
      if(!point&&rows&&rows.groups>page*15)pendingOpen.current="last";
    }
    reload(n=>n+1)
  }}/>;
  const labels:Record<string,string>={
    pending:t("بانتظار القرار","Pending","انتظار"),imported:t("مقترحات مستوردة","Imported suggestions","درآمد شدہ تجاویز"),
    deferred:t("مؤجلة","Deferred","ملتوی"),missing:t("صنف غير موجود","Item not found","شے موجود نہیں"),rejected:t("مرفوضة","Rejected","مسترد")
  };
  const totals=stats?.totals;
  const suppliers:MapRow[]=stats?.suppliers||[];
  const name=(s:MapRow)=>s.name||t("مورد غير محدد","Unassigned supplier","نامعلوم سپلائر");
  const ratio=totals?.total?Math.round(totals.matched*1000/totals.total)/10:0;
  return <div className="iv lm-desk">
    <section className="iv-card">
      <div className="iv-flex lm-heading">
        <strong>{t("تدريب بنود المسودات","Train draft lines","مسودوں کی تربیت")}</strong>
        {cursor&&<button className="lm-primary" onClick={()=>reset(cursor.supplier,cursor.state,cursor)}>{t("استكمال التدريب","Resume training","تربیت جاری رکھیں")}</button>}
        <RuleInbox memory onChanged={()=>reload(n=>n+1)}/>
        {!!stats?.proposals&&<small>{t("مقترحات القواعد","Rule proposals","تجاویز")} · {stats.proposals}</small>}
      </div>
      {totals&&<>
        <div className="lm-metrics">
          <div><small>{t("مرتبطة من إجمالي البنود","Matched / total","منسلک / کل")}</small><strong><bdi>{totals.matched} / {totals.total}</bdi></strong>
          <progress max={100} value={ratio} aria-label={t("نسبة الإنجاز","Progress","پیش رفت")}/> <bdi>{ratio}%</bdi></div>
          {Object.entries(labels).map(([key,label])=><button key={key} aria-pressed={!supplier&&state===key} onClick={()=>reset("",key)}>
            <small>{label}</small><strong>{totals[key]}</strong></button>)}
        </div>
        <small>{t("المستورد جزء من بنود انتظار القرار. المؤجل والمرفوض وغير الموجود خارج نسبة المطابقة.","Imported suggestions are included in pending. Only matched lines count as complete.","درآمد شدہ تجاویز زیر التوا میں شامل ہیں۔ صرف منسلک سطریں مکمل ہیں۔")}</small>
      </>}
    </section>
    {admin&&<Handoff done={()=>{reset("","imported");window.dispatchEvent(new Event("rom-memory-refresh"))}}/>}
    <section className="iv-card">
      <div className="iv-flex lm-training">
        <select aria-label={t("المورد","Supplier","سپلائر")} value={supplier} onChange={e=>reset(e.target.value,state)}>
          <option value="">{t("جميع الموردين","All suppliers","تمام سپلائرز")}</option>
          {suppliers.map(s=><option value={s.id} key={s.id}>{name(s)} ({s[state]})</option>)}
        </select>
        <select aria-label={t("حالة البنود","Line status","حالت")} value={state} onChange={e=>reset(supplier,e.target.value)}>
          {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
        <button className="lm-primary" disabled={!rows?.count} onClick={()=>openRow(rows!.rows[0])}>{t("بدء التدريب","Start training","تربیت شروع کریں")}</button>
      </div>
      <form className="iv-flex" onSubmit={e=>{e.preventDefault();filter(term.trim());go(1);changed();notice(false);end(false)}}>
        <input maxLength={150} value={term} placeholder={t("المورد أو الصنف أو رقم الفاتورة","Supplier, item or invoice","سپلائر یا انوائس")} onChange={e=>search(e.target.value)}/>
        <button>{t("بحث وتحديث","Search and refresh","تلاش")}</button>
      </form>
      {!supplier&&!query&&!!suppliers.length&&<details>
        <summary>{t("التدريب حسب المورد","Training by supplier","سپلائر کے لحاظ سے تربیت")}</summary>
        {suppliers.filter(s=>s[state]).map(s=><button className="lm-seller" key={s.id} onClick={()=>reset(s.id,state,"first")}>
          <span>{name(s)}</span><b>{s[state]}</b><span>{t("بدء التدريب","Start training","تربیت شروع کریں")}</span></button>)}
      </details>}
      <small>{t("بنود المسودات","Draft lines","مسودہ اشیاء")} · {rows?.count??"—"}　{t("مجموعات","Groups","گروہ")} · {rows?.groups??"—"}</small>
    </section>
    {saved&&<p role="status">{t("حُفظ القرار","Decision saved","محفوظ ہوگیا")}</p>}
    {failed?<p role="alert">{t("تعذّر تحميل البنود","Cannot load lines","خرابی")}</p>:!rows?<progress/>:!rows.count?<p>{finished?t("انتهت البنود في هذا الاختيار","Selection completed","انتخاب مکمل"):t("لا توجد بنود هنا","No lines","خالی")}</p>:null}
    {rows?.rows.map((r:MapRow)=><button className="lm-row" key={r.key} onClick={()=>openRow(r)}>
      <span><b>{r.name}</b><small>{[r.code,r.barcode,r.brand,r.pack].filter(Boolean).join(" · ")}</small></span>
      <span>{r.supplier}<small>{r.refs[0].number} · {r.refs[0].date||"—"}</small></span>
      <span>{r.unit||t("وحدة مفقودة","Missing unit","اکائی نہیں")}</span>
      <strong>{r.imported?t("مقترح مستورد","Imported suggestion","درآمد شدہ تجویز"):t("مراجعة","Review","جائزہ")} ({r.refs.length})</strong></button>)}
    <div className="iv-flex"><button disabled={page===1} onClick={()=>go(page-1)}>{t("السابق","Previous","پچھلا")}</button>
    {page}<button disabled={!rows||page*15>=rows.groups} onClick={()=>go(page+1)}>{t("التالي","Next","اگلا")}</button></div>
  </div>
}
