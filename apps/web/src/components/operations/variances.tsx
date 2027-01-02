import {useEffect,useState} from "react";
import {post,read,root,useText} from "./core";
import type {MapRow} from "./invoice-api";
import "./variance.css";

const endpoint=root+"variances";
const money=(s:unknown)=>s==null?"—":Number(s).toLocaleString("en-US",{maximumFractionDigits:6});
const states=["matched","shortage","surplus","missing","waiting","outside"];
function useLabels(){
  const {t}=useText();
  const labels:Record<string,string>={
    matched:t("مطابق كميًا","Quantity matched","مقدار برابر"),shortage:t("نقص","Short","کمی"),surplus:t("زيادة","Excess","زائد"),
    waiting:t("بانتظار فاتورة","Awaiting invoice","انوائس کا انتظار"),missing:t("غير مثبت","No evidence","ثبوت نہیں"),
    outside:t("خارج القائمة","Off list","فہرست سے باہر"),all:t("جميع البنود","All lines","تمام اشیا"),pending:t("قيد المتابعة","Pending","زیر غور"),
    priceChanged:t("اختلاف السعر","Price change","قیمت میں فرق"),supplierChanged:t("مورد مختلف","Supplier change","مختلف سپلائر"),
    unmarked:t("إثبات دون تأشير","No purchase mark","تصدیق نہیں"),within:t("ضمن حد الكمية والقيمة","Within tolerance","حد کے اندر"),
    purchased:t("تم الشراء","Purchased","خرید لیا"),unavailable:t("متعذر","Unavailable","دستیاب نہیں"),deferred:t("مؤجل","Deferred","ملتوی"),
    wait:t("تعليق للمراجعة","Hold","روکیں"),request_invoice:t("انتظار مستند","Await document","دستاویز کا انتظار"),
    close:t("إغلاق مسبب","Close with reason","وجہ سے بند کریں"),accept:t("قبول الفرق","Accept variance","فرق منظور"),
    stock:t("تسجيل قرار تغطية أو تخصيص للمخزون","Record stock decision","اسٹاک کا فیصلہ"),defer:t("ترحيل للطلب القادم","Defer to next order","اگلے آرڈر تک ملتوی"),
    return:t("متابعة إرجاع للمورد","Follow up return","واپسی کی پیروی"),link:t("توثيق طلب قائم","Record existing request","موجودہ آرڈر درج کریں"),
    distribute:t("تسجيل قرار توزيع للفروع","Record distribution decision","تقسیم کا فیصلہ"),
    emergency:t("إثبات شراء طارئ","Emergency purchase","ہنگامی خریداری"),reassign:t("تكليف مندوب بالمتبقي","Assign remainder","باقی تفویض کریں"),
    change_supplier:t("متابعة تغيير المورد","Review supplier change","سپلائر تبدیل کرنے کا جائزہ"),
  };
  return labels;
}
type Save=(path:string,body:MapRow)=>void;
function Policy({row,save,busy}:{row:MapRow;save:Save;busy:boolean}){
  const {t}=useText();
  const [kind,select]=useState("item");
  const v=row[kind+"Policy"];
  return <details><summary>{t("ضبط حدود السماح","Set tolerances","حدود مقرر کریں")}</summary>
    <select value={kind} onChange={e=>select(e.target.value)}>
      <option value="item">{row.name}</option><option value="category">{row.category}</option>
    </select>
    <form key={kind} className="pv-bar" onSubmit={e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      save("policy",{kind,id:row[kind+"Id"],revision:v?.revision??0,shortage:f.get("shortage"),surplus:f.get("surplus"),ceiling:f.get("ceiling")||null});
    }}>
      {["shortage","surplus","ceiling"].map((k,i)=><label key={k}>{[t("نقص %","Shortage %","کمی %"),t("زيادة %","Excess %","زائد %"),t("سقف القيمة بالريال","Cap SAR","ریال کی حد")][i]}
        <input name={k} type="number" step="0.000001" min="0" required={i!==2} defaultValue={v?.[k]??""}/></label>)}
      <button className="btn" disabled={busy}>{t("حفظ الحدود","Save limits","محفوظ کریں")}</button>
    </form></details>;
}

function Evidence({row,agents,admin,busy,save}:{row:MapRow;agents:MapRow[];admin:boolean;busy:boolean;save:Save}){
  const {t}=useText(),l=useLabels();
  const [action,choose]=useState(""),[note,set]=useState(""),[agent,assign]=useState("");
  const rule=row.itemPolicy??row.categoryPolicy;
  return <div className="pv-detail">
    <div className="pv-bar">
      <strong>{row.number} · {row.request} {row.branch}</strong><span>{row.supplier}</span>
      {row.outsideReason&&<span>{row.outsideReason}</span>}
      {row.marks.map((m:MapRow)=><span className="pv-tag" key={m.id}>{m.agent} · {m.quantity} · {l[m.event?.status]??"—"} {m.event?.note}</span>)}
    </div>
    {row.proofs.map((p:MapRow)=><p key={p.id}><bdi>{p.number} · {p.reference} · v{p.version} / {p.position}</bdi> · {p.supplier} · {p.quantity} {row.unit} · {money(p.net)} SAR</p>)}
    {row.sheetId&&<div className="pv-bar">
      <span>{t("فرق الوحدة","Unit delta","فی یونٹ فرق")} <bdi>{money(row.unitDelta)}</bdi></span>
      <span>{t("أثر السعر","Price effect","قیمت کا اثر")} <bdi>{money(row.priceEffect)}</bdi></span>
      <span>{t("أثر الكمية","Quantity effect","مقدار کا اثر")} <bdi>{money(row.quantityEffect)}</bdi></span>
      <span>{t("نسبة الفرق","Variance","فرق")} {row.percent??"—"}%</span>
      {rule&&<span>{row.itemPolicy?row.name:row.category} · −{rule.shortage}% / +{rule.surplus}% · {rule.ceiling??"—"} SAR</span>}
    </div>}
    {row.history.map((d:MapRow)=><p key={d.id}>{l[d.action]} · {d.quantity} {row.unit} · {d.actor.username} · {new Date(d.createdAt).toLocaleString()} · {d.note}</p>)}
    {row.changed&&<strong>{t("تغيرت بيانات المقارنة منذ القرار السابق","Evidence changed since the decision","ثبوت بدل گئے")}</strong>}
    {row.pending&&<form onSubmit={e=>{e.preventDefault();save("decision",{operationId:crypto.randomUUID(),sheetId:row.sheetId,lineKey:row.sheetLineId,
      fingerprint:row.fingerprint,note,action,...(action==="reassign"?{agentId:agent}:{})})}}>
      <div className="pv-bar">
        <select aria-label={t("القرار","Decision","فیصلہ")} required value={action} onChange={e=>choose(e.target.value)}>
          <option value="">{t("اختر القرار","Select decision","فیصلہ منتخب کریں")}</option>
          {row.options.map((a:string)=><option key={a} value={a}>{l[a]}</option>)}
        </select>
        {action==="reassign"&&<select required value={agent} onChange={e=>assign(e.target.value)}>
          <option value="">{t("اختر المندوب","Select buyer","نمائندہ چنیں")}</option>
          {agents.map(a=><option key={a.id} value={a.id}>{a.username}</option>)}
        </select>}
        <input placeholder={t("السبب والتفاصيل","Reason and details","وجہ اور تفصیلات")} required maxLength={500} value={note} onChange={e=>set(e.target.value)}/>
        <button className="btn main" disabled={busy||!action||!note.trim()||(action==="reassign"&&!agent)}>{action==="reassign"?l.reassign+" · "+money(Math.abs(Number(row.diff))):t("حفظ القرار","Save decision","فیصلہ محفوظ کریں")}</button>
      </div>
      <small>{t("التكليف يرسل المتبقي للمندوب. بقية القرارات للتوثيق والمتابعة ولا تُغيّر الفاتورة أو المخزون.","Only assignment sends work. Other decisions record follow-up without changing stock or invoices.","تفویض کے سوا فیصلے ریکارڈ ہوتے ہیں۔ اسٹاک تبدیل نہیں ہوتا۔")}</small>
    </form>}
    {admin&&row.sheetId&&<Policy {...{row,save,busy}}/>}
  </div>;
}

export function Variances({back}:{back:()=>void}){
  const {t}=useText(),l=useLabels();
  const [index,put]=useState<MapRow>(),[data,set]=useState<MapRow>(),[term,type]=useState(""),[filter,select]=useState("all");
  const [query,search]=useState({page:1,term:"",direct:false,sheet:""}),[open,expand]=useState(""),[rev,refresh]=useState(0);
  const [busy,save]=useState(false),[problem,fail]=useState(""),[ready,succeed]=useState(false);
  const reload=()=>{expand("");select("all");refresh(v=>v+1)};
  useEffect(()=>{
    let active=true;fail("");set(undefined);put(undefined);
    async function load(){
      const params="?"+new URLSearchParams({page:String(query.page),term:query.term});
      const ix=await read<MapRow>(endpoint+(query.direct?"":params),{cache:"no-store"});
      if(!active)return;
      put(ix);
      const id=query.sheet||ix.sheets[0]?.id;
      const info=!query.direct&&!id?{rows:[]}:await read<MapRow>(endpoint+(query.direct?"/outside"+params:"/sheet?id="+id),{cache:"no-store"});
      if(active)set({...info,id});
    }
    load().catch(()=>{if(active)fail(t("تعذّر تحميل الفروقات","Could not fetch variances","فرق دستیاب نہیں"))});
    return ()=>{active=false};
  },[query,rev]);
  const change=(delta:Partial<typeof query>)=>{set(undefined);expand("");select("all");succeed(false);search({...query,sheet:"",...delta})};
  async function write(path:string,body:MapRow){
    if(busy)return;
    save(true);succeed(false);
    try{await post(endpoint+"/"+path,body);succeed(true);reload()}
    catch{fail(t("تعذّر تأكيد الحفظ. حدّث البيانات وراجع الحصص قبل تكرار القرار.","Reload and verify before retrying.","دوبارہ لوڈ کریں۔"))}
    finally{save(false)}
  }
  const rows:MapRow[]=data?.rows??[],match=(r:MapRow,k:string)=>k==="all"||r.status===k||r[k]===true;
  const more=query.direct?data?.more:index?.more;
  return <section className="rom-ops area pv"><div className="card pv-panel">
    <div className="between wrap"><h2>{t("فروقات المشتريات","Purchase variances","خریداری کے فرق")}</h2>
      <button className="btn" onClick={back} disabled={busy}>{t("العودة للمستودع","Back to warehouse","گودام واپس")}</button></div>
    <div className="pv-bar">
      <button className="btn" aria-pressed={!query.direct} onClick={()=>{type("");change({direct:false,term:"",page:1})}}>{t("قوائم الشراء","Purchase lists","خریداری فہرستیں")}</button>
      <button className="btn" aria-pressed={query.direct} onClick={()=>{type("");change({direct:true,term:"",page:1})}}>{l.outside}</button>
      <form className="pv-bar" onSubmit={e=>{e.preventDefault();change({page:1,term})}}>
        <input maxLength={80} placeholder={query.direct?t("رقم الفاتورة","Invoice number","انوائس نمبر"):t("رقم القائمة","List number","فہرست نمبر")} value={term} onChange={e=>type(e.target.value)}/>
        <button className="btn">{t("بحث","Find","تلاش")}</button>
      </form>
      <button className="btn" disabled={query.page<=1} onClick={()=>change({page:query.page-1})}>−</button>{query.page}
      <button className="btn" disabled={!more} onClick={()=>change({page:query.page+1})}>+</button>
      <button className="btn" disabled={busy} onClick={()=>{succeed(false);reload()}}>{t("تحديث","Refresh","تازہ کریں")}</button>
    </div>
    {!query.direct&&index&&index.sheets.length>0&&<select aria-label={t("قائمة الشراء","Purchase list","خریداری فہرست")} value={query.sheet||index.sheets[0].id} onChange={e=>change({sheet:e.target.value})}>
      {index.sheets.map((s:MapRow)=><option key={s.id} value={s.id}>{s.number} · {s.supplier.supplierName}</option>)}
    </select>}
    {problem?<p role="alert">{problem}</p>:!data?<p role="status">…</p>:<>
      {ready&&<p role="status">{t("تم الحفظ","Saved","محفوظ")}</p>}
      {!query.direct&&!data.skipped&&rows.length>0&&!rows.some(r=>r.pending)&&
        <strong>{t("اكتملت مراجعة فروقات القائمة","List review complete","فہرست کا جائزہ مکمل")}</strong>}
      {!!data.skipped&&<p role="alert">{t("بنود قديمة دون معرّف موثوق","Unidentified legacy rows","قدیم غیر شناخت شدہ اشیا")} · {data.skipped}</p>}
      <small>{query.direct?t("الأعداد لهذه الصفحة","Counts for this page","اس صفحے کی تعداد"):t("الأعداد للقائمة المختارة · صافي الريال قبل الضريبة","Selected list · SAR before VAT","منتخب فہرست · ٹیکس سے پہلے")}</small>
      <div className="pv-bar">{["all","pending",...(query.direct?["outside"]:states.slice(0,-1).concat(["priceChanged","supplierChanged","unmarked"]))].map(k=>
        <button className="btn" key={k} aria-pressed={k===filter} onClick={()=>select(k)}>{l[k]} · {rows.filter(r=>match(r,k)).length}</button>)}</div>
      {rows.length===0?<p>{t("لا توجد بنود","No lines","کوئی اشیا نہیں")}</p>:<div className="pv-scroll"><table><thead><tr>
        {[t("الصنف والفرع","Item / branch","شے / شاخ"),t("المطلوب","Ordered","مطلوب"),t("المندوب","Buyer","نمائندہ"),t("المثبت","Invoiced","ثابت"),
          t("الفرق","Delta","فرق"),t("سعر القائمة / الفعلي","Plan / actual price","قیمتیں"),t("المقدّر / الفعلي","Estimate / actual","رقم"),t("الحالة","Status","حالت")].map(k=><th key={k}>{k}</th>)}
      </tr></thead>{rows.filter(row=>match(row,filter)).map(row=><tbody key={row.target}><tr>
        <td><button className="link" aria-expanded={row.target===open} onClick={()=>expand(open===row.target?"":row.target)}>{row.name} · {row.unit}</button><small>{row.branch} {row.request}</small></td>
        <td>{row.quantity}</td><td>{row.marks.map((m:MapRow)=>m.agent+" · "+(l[m.event?.status]??"—")).join("، ")||"—"}</td>
        <td>{row.actual}</td><td><bdi>{row.diff}</bdi></td><td><bdi>{money(row.cost)} / {money(row.actualPrice)}</bdi></td>
        <td><bdi>{money(row.estimated)} / {money(row.amount)}</bdi></td>
        <td><button className="btn" onClick={()=>expand(open===row.target?"":row.target)}>{l[row.status]} {row.pending?"◷":"✓"}</button>
          {["supplierChanged","priceChanged","unmarked","within"].filter(k=>row[k]).map(k=><small key={k}>{l[k]}</small>)}</td>
      </tr>{row.target===open&&<tr><td colSpan={8}><Evidence row={row} agents={index?.agents??[]} admin={index?.admin} busy={busy} save={write}/></td></tr>}</tbody>)}</table></div>}
    </>}
  </div></section>;
}
