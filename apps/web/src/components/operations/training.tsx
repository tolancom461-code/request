import {useEffect,useRef,useState} from "react";
import {post,read,root} from "./core";
import {useTrainingLabels} from "./training-labels";
import {Observer} from "./training-observer";
import "./training.css";

const path=root+"training";
type Step={source:string;target:string;second:number;via:string};
type Input={source:string;steps:Step[]};
type Lesson={id:string;version:number;steps:Input;author:{username:string};status:string;own:boolean;
  rehearsal:null|{cursor:number;state:string;scenario:string;passed:string[];check?:{source:string;target:string;expected:string;actual:string;ok:boolean}}};
type System={id:string;name:string;company:string;profile:Record<string,string>;revision:number;enabled:boolean;lessons:Lesson[]};
type Library={admin:boolean;fields:string[];scenarios:string[];sample:Record<string,string>;systems:System[]};
type Send=(action:string,params?:Record<string,unknown>)=>void;
type Context={data:Library;system:System;send:Send;lesson?:Lesson};
type Page="new"|"edit"|"library";
const choices=["browser","api","hybrid"];

function SystemForm({send,cancel}:{send:Send;cancel:()=>void}){
  const {labels:l,t}=useTrainingLabels();
  return <form className="lab-block" onSubmit={e=>{
    e.preventDefault();
    const profile=Object.fromEntries(new FormData(e.currentTarget));
    if(!profile.origin)delete profile.origin;
    send("create",{profile});
  }}>
    <h2>{t("تعريف بيئة اختبار","Define test environment","آزمائشی ماحول")}</h2>
    <p>{t("تُحفظ إعدادات التخطيط فقط. لا تدخل بيانات دخول أو روابط تحتوي على مفاتيح.","Planning only. Do not enter credentials or links containing keys.","صرف منصوبہ بندی۔ اسناد یا خفیہ روابط درج نہ کریں۔")}</p>
    <div className="lab-grid">
      {["name","company","branch","warehouse"].map(k=><label key={k}>{l[k]}
        <input required name={k} maxLength={80} autoComplete="off" placeholder={k==="name"?t("مثال ديجيتيرا","e.g. Digitera","مثلاً Digitera"):undefined}/></label>)}
      <label>{l.mode}<select name="mode">{choices.map(k=><option key={k} value={k}>{l[k]}</option>)}</select></label>
      <label>{l.language}<select name="language"><option value="ar">العربية</option><option value="en">English</option><option value="ur">اردو</option></select></label>
      <label>{l.origin}<input name="origin" type="url" dir="ltr" placeholder="https://test.example" autoComplete="off" maxLength={240}/></label>
    </div>
    <div className="lab-row"><button className="btn main">{t("حفظ البيئة","Save environment","محفوظ کریں")}</button>
      <button className="btn" type="button" onClick={cancel}>{t("إلغاء","Cancel","منسوخ")}</button></div>
  </form>;
}

function Editor({data,system,send,lesson,cancel}:Context&{cancel:()=>void}){
  const {labels:l,t}=useTrainingLabels();
  const mode=system.profile.mode;
  const video=useRef<HTMLVideoElement>(null);
  const [media,load]=useState(""),[safe,allow]=useState(false);
  const [locked,lock]=useState(false),[loaded,ready]=useState(false);
  const [source,setSource]=useState(lesson?.steps.source??"demo");
  const [steps,setSteps]=useState<Step[]>(lesson?.steps.steps??[]);
  useEffect(()=>()=>{if(media)URL.revokeObjectURL(media)},[media]);
  const next=data.fields[steps.length];
  const startTime=useRef(Date.now());
  const second=()=>source==="video"?Math.floor(video.current?.currentTime??0):
    (steps.at(-1)?.second??0)+Math.floor((Date.now()-startTime.current)/1000);
  const record=(field:string)=>{
    const step=make(next,second());
    setSteps([...steps,{...step,target:field}]);
    startTime.current=Date.now();
  };
  const make=(field:string,time:number)=>({source:field,target:field,second:time,via:mode==="hybrid"?"browser":mode});
  const patch=(i:number,v:Partial<Step>)=>setSteps(steps.map((s,n)=>n===i?{...s,...v}:s));
  const valid=steps.every((s,i)=>Number.isInteger(s.second)&&s.second>=0&&s.second<=(source==="watch"?600:86400)&&(!i||s.second>=steps[i-1].second));
  return <div className="lab-block">
    <h2>{t("تعليم إعداد طلب عرض سعر","Teach RFQ preparation","درخواست کی تربیت")}</h2>
    <div className="lab-row">{["demo","guide","video","watch"].map(k=><button key={k} className="btn" aria-pressed={source===k}
      onClick={()=>{if(source===k)return;load("");ready(false);allow(false);setSource(k);startTime.current=Date.now();setSteps(k==="guide"?data.fields.map(s=>make(s,0)):[])}}>{l[k]}</button>)}</div>
    {source==="video"&&<>
      <p>{t("اختر فيديو منقّحًا. حدّد الخطوات يدويًا أو حلّل حتى 30 دقيقة محليًا دون رفع الفيديو أو تحليل الصوت.","Use a redacted video. Mark steps or analyze up to 30 minutes locally, without uploads or audio analysis.","صاف مقامی ویڈیو میں اوقات منتخب کریں۔ ویڈیو اپ لوڈ یا خودکار ترمیم نہیں ہوتی۔")}</p>
      <label><input type="checkbox" checked={safe} onChange={e=>{allow(e.target.checked);load("");ready(false)}}/> {t("أخفيت بيانات الدخول والمعلومات الخاصة في الصورة والصوت","I removed private information from video and audio","ویڈیو اور آواز سے نجی معلومات نکال دی ہیں")}</label>
      {safe&&<input type="file" accept="video/mp4,video/webm" onChange={e=>{
        const f=e.target.files?.[0];ready(false);load(f&&["video/mp4","video/webm"].includes(f.type)?URL.createObjectURL(f):"");
      }}/>}
      {safe&&media&&<video key={media} ref={video} onLoadedMetadata={()=>ready(true)} src={media} controls muted playsInline preload="metadata"/>}
    </>}
    {source==="watch"&&<>
      <p>{t("شارك تبويب اختبار واحدًا دون صوت لمدة أقصاها عشر دقائق. انتظر إشارة البدء ثم اعرض كل خطوة لعدة ثوانٍ. أوقف المشاركة قبل الدخول أو إدخال أي بيانات خاصة.",
        "Share a single test tab without audio for up to ten minutes. Wait until ready, then hold each step for several seconds. Stop before sign-in or private data.",
        "صرف آزمائشی ٹیب دس منٹ تک بغیر آواز دکھائیں۔ آغاز کے بعد ہر مرحلہ چند سیکنڈ دکھائیں۔ نجی ڈیٹا سے پہلے رکیں۔")}</p>
      <label><input type="checkbox" checked={safe} onChange={e=>allow(e.target.checked)}/> {t("سأعرض بيانات تدريب وهمية فقط","I will show only dummy data","صرف فرضی ڈیٹا دکھاؤں گا")}</label>
    </>}
    {safe&&(source==="watch"||(source==="video"&&loaded&&media))&&<Observer key={source+media}
      fields={data.fields} file={media} video={video.current} lock={lock}
      apply={seconds=>setSteps(data.fields.map((field,i)=>{
        const existing=steps.find(s=>s.source===field);
        return existing?{...existing,second:seconds[i]}:make(field,seconds[i]);
      }))}/>}
    {source==="demo"&&next&&<div className="lab-readout">
      <strong>{t("اختر الحقل المقابل في النموذج التجريبي","Select a field in the training form","فارم میں خانہ منتخب کریں")} · {steps.length+1}/{data.fields.length}</strong>
      <h2>{l[next]}</h2>
      <div className="lab-row">{data.fields.map(field=><button key={field} className="btn" onClick={()=>record(field)}>
        {l[field]}
      </button>)}</div>
    </div>}
    {!locked&&source!=="watch"&&source!=="demo"&&next&&<div className="lab-row">
      <button className="btn main" disabled={source==="video"&&!media} onClick={()=>record(next)}>
        + {steps.length+1} · {l[next]} {source==="video"?t("عند هذا التوقيت","at current time","اس وقت"):null}
      </button>
      <small>{steps.length} / {data.fields.length}</small>
    </div>}
    {!locked&&<div className="lab-steps">{steps.map((s,i)=><div key={s.source} className="lab-row">
      <strong>{i+1} · {l[s.source]}</strong>
      <label>{t("الحقل المقابل","Target","منزل")}<select value={s.target} onChange={e=>patch(i,{target:e.target.value})}>
        {data.fields.map(k=><option key={k} value={k}>{l[k]}</option>)}</select></label>
      {mode==="hybrid"?<label>{l.mode}<select value={s.via} onChange={e=>patch(i,{via:e.target.value})}>
        {choices.slice(0,2).map(k=><option key={k} value={k}>{l[k]}</option>)}</select></label>:<span>{l[s.via]}</span>}
      {(source==="video"||source==="watch")&&<label>{t("الثانية","Second","سیکنڈ")}<input type="number" min={0} max={source==="watch"?600:86400} value={Number.isFinite(s.second)?s.second:""} onChange={e=>patch(i,{second:e.target.valueAsNumber})}/></label>}
    </div>)}</div>}
    {!valid&&<p role="alert">{t("راجع ترتيب التوقيتات","Check timestamps","وقت دیکھیں")}</p>}
    <div className="lab-row">
      <button className="btn main" disabled={locked||!steps.length||!valid} onClick={()=>send("draft",{lesson:{steps,source}})}>{t("حفظ إصدار جديد","Save version","نیا ورژن محفوظ کریں")}</button>
      {source!=="watch"&&<button className="btn" disabled={locked||!steps.length} onClick={()=>setSteps(steps.slice(0,-1))}>{t("تراجع عن آخر خطوة","Undo last step","آخری قدم واپس")}</button>}
      <button className="btn" onClick={cancel}>{t("إلغاء","Cancel","منسوخ")}</button>
    </div>
  </div>;
}

function Player({data,lesson,send,edit}:Context&{lesson:Lesson;edit:()=>void}){
  const {labels:l,t,cases}=useTrainingLabels();
  const run=lesson.rehearsal;
  const active=!!run&&["running","manual","paused"].includes(run.state);
  const next=lesson.steps.steps[run?.cursor??0];
  const button=(a:string,primary=false)=><button className={"btn"+(primary?" main":"")} onClick={()=>send(a)}>{l[a]}</button>;
  const complete=lesson.steps.steps.length===data.fields.length;
  return <div className="lab-block">
    <div className="lab-row"><h2>{t("طلب عرض سعر","Request for quotation","درخواست")} · V{lesson.version}</h2>
      <span className="lab-badge">{l[lesson.status]}</span><span>{lesson.author.username} · {l[lesson.steps.source]}</span>
      {!active&&<button className="btn" onClick={edit}>{t("تعديل بإصدار جديد","Revise","نیا ورژن")}</button>}
    </div>
    <details key={lesson.id+lesson.status} open={lesson.status==="draft"}>
      <summary>{t("مراجعة الحقول وشروط النجاح","Review mappings and checks","نقشہ اور شرائط")} · {lesson.steps.steps.length}/{data.fields.length}</summary>
      <small>{t("شرط النجاح في كل خطوة مطابقة الحقل والقيمة المتوقعة في العينة. القيم أدناه للتوضيح.","Every mapped field and value must match the test sample.","ہر خانہ اور قدر نمونے سے ملنی چاہیے۔")}</small>
      <div className="lab-steps">{lesson.steps.steps.map((s,i)=><div key={s.source} className="lab-row">
        <strong>{i+1} · {l[s.source]}</strong><span>{l[s.target]}</span><bdi>{data.sample[s.source]}</bdi><span>{l[s.via]}</span>
        {lesson.steps.source!=="guide"&&<span>{s.second}s</span>}
      </div>)}</div>
    </details>
    {lesson.status==="draft"&&(complete?button("review",true):<p>{t("أكمل الخطوات في إصدار جديد قبل المراجعة","Complete the steps in a new version","نئے ورژن میں مراحل مکمل کریں")}</p>)}
    {lesson.status==="reviewed"&&<>
      <h3>{t("اختبارات العينة المعزولة","Isolated tests","الگ تجربات")} · {run?.passed.length??0}/{data.scenarios.length}</h3>
      <div className="lab-row">{data.scenarios.map(s=><button key={s} disabled={active} className="btn" aria-pressed={run?.scenario===s}
        onClick={()=>send("start",{scenario:s})}>{run?.passed.includes(s)?"✓ ":""}{cases[s]}</button>)}</div>
    </>}
    {run&&<div className="lab-readout" role="status">
      <div className="lab-row"><strong>{cases[run.scenario]} · {l[run.state]}</strong><span>{run.cursor} / {data.fields.length}</span></div>
      <progress value={run.cursor} max={data.fields.length}/>
      {run.check&&<p>{l[run.check.source]} · {t("المتوقع","Expected","متوقع")} <bdi>{run.check.expected}</bdi> · {t("الفعلي","Observed","اصل")} <bdi>{run.check.actual}</bdi> {run.check.ok?"✓":"⚠"}</p>}
      {active&&next&&<p>{t("الخطوة التالية","Next","اگلا قدم")} · {l[next.source]} · {l[next.via]}</p>}
      {active&&<div className="lab-row">
        {lesson.own&&run.state!=="paused"&&button("step",true)}
        {lesson.own&&run.state==="running"&&<>{button("finish")}{button("pause")}</>}
        {run.state!=="manual"&&button("take")}
        {lesson.own&&run.state!=="running"&&button("resume")}
        {button("stop")}
      </div>}
    </div>}
    {lesson.status==="reviewed"&&run&&["passed","blocked"].includes(run.state)&&run.passed.length===data.scenarios.length&&button("approve",true)}
    {lesson.status==="approved"&&button("suspend")}
    {lesson.status==="suspended"&&button("restore")}
  </div>;
}

export default function Training({live}:{live:boolean}){
  const {labels:l,t}=useTrainingLabels();
  const [data,set]=useState<Library>(),[busy,working]=useState(false),[error,fail]=useState("");
  const [page,show]=useState<Page>("library"),[id,select]=useState(""),[key,choose]=useState("");
  const request=useRef(0);
  const system=data?.systems.find(s=>s.id===id)??data?.systems[0];
  const lesson=system?.lessons.find(s=>s.id===key)??system?.lessons[0];
  const load=async()=>{
    const token=++request.current;
    working(true);fail("");
    try{
      const lib=await read<Library>(path,{cache:"no-store"});
      if(request.current===token)set(lib);
    }catch{if(request.current===token)fail(t("تعذر تحميل التدريب","Unable to load training","تربیت نہیں ملی"))}
    finally{if(request.current===token)working(false)}
  };
  useEffect(()=>{
    if(live)void load();
    else {set(undefined);show("library")}
    return ()=>{request.current++};
  },[live]);
  const send:Send=async(action,params={})=>{
    if(!live||busy)return;
    working(true);fail("");
    const token=++request.current;
    try{
      const result=await post(path,{...(action==="create"?{}:{systemId:system?.id,revision:system?.revision,
        ...(action==="toggle"||action==="draft"?{}:{lessonId:lesson?.id})}),command:{action,...params}}) as {systemId:string;lessonId?:string};
      if(request.current!==token)return;
      select(result.systemId);choose(result.lessonId??"");show("library");await load();
    }catch(e){
      if(request.current!==token)return;
      working(false);
      fail(String(e).includes("400")?t("راجع الحقول وترتيب الخطوات وعنوان الموقع","Review fields, step order and origin","خانے اور ترتیب دیکھیں"):
        t("تعذر تأكيد العملية. حدّث البيانات قبل المتابعة.","Refresh and check the current version before continuing.","تازہ کریں اور دوبارہ دیکھیں"));
    }
  };
  if(!live)return <p role="status">{t("يتطلب مركز التدريب اتصالًا بروم","Training requires a connection","رابطہ ضروری ہے")}</p>;
  return <section className="rom-ops area lab">
    <div className="card lab-block">
      <div className="lab-row">
        <h2>{t("مركز التدريب","Training center","تربیتی مرکز")}</h2>
        <span className="lab-badge">{t("محاكاة فقط · لا اتصال خارجي","Lab only · no external connection","صرف مشق · بیرونی رابطہ نہیں")}</span>
        {page==="library"&&<button className="btn" disabled={busy} onClick={()=>void load()}>{t("تحديث","Refresh","تازہ کریں")}</button>}
        {page==="library"&&data?.admin&&<button className="btn" disabled={busy} onClick={()=>show("new")}>+ {t("نظام اختبار","Test system","آزمائشی نظام")}</button>}
      </div>
      {error&&<p role="alert">{error}</p>}
      {busy&&<progress/>}
      {data&&<fieldset disabled={busy}>
        {page==="new"?<SystemForm send={send} cancel={()=>show("library")}/>:!system?
          <p>{t("ابدأ بتعريف نظام اختبار من حساب الأدمن.","An administrator can add a test system.","منتظم آزمائشی نظام درج کرے۔")}</p>:<>
          <div className="lab-row">
            <label>{t("بيئة التدريب","Environment","ماحول")}
              <select value={system.id} disabled={page==="edit"} onChange={e=>{select(e.target.value);choose("")}}>
                {data.systems.map(s=><option value={s.id} key={s.id}>{s.name} · {s.company}</option>)}
              </select></label>
            <span>{system.profile.branch} · {system.profile.warehouse} · {l[system.profile.mode]} · {system.profile.language}</span>
            <bdi>{system.profile.origin}</bdi>
            {page==="library"&&data.admin&&<button className="btn" onClick={()=>{
              if(!system.enabled||window.confirm(t("سيُعلّق الإصدار المعتمد وتُعاد الاختبارات المفتوحة للمراجعة. إيقاف البيئة؟","Suspend approved versions and reset open tests?","ٹیسٹ روکیں اور منظوری معطل کریں؟")))send("toggle",{enabled:!system.enabled})
            }}>{system.enabled?t("إيقاف البيئة","Disable lab","ماحول بند کریں"):t("إعادة تفعيل البيئة","Enable lab","ماحول فعال کریں")}</button>}
          </div>
          {!system.enabled?<p>{l.suspended}</p>:page==="edit"?
            <Editor data={data} system={system} lesson={key?lesson:undefined} send={send} cancel={()=>{fail("");show("library")}}/>:<>
            <div className="lab-row">
              <button className="btn main" onClick={()=>{choose("");show("edit")}}>+ {t("درس جديد","New lesson","نیا سبق")}</button>
              {lesson&&<select aria-label={t("الإصدار","Version","ورژن")} value={lesson.id} onChange={e=>choose(e.target.value)}>
                {system.lessons.map(v=><option key={v.id} value={v.id}>V{v.version} · {l[v.status]}</option>)}
              </select>}
            </div>
            {lesson&&<Player data={data} system={system} lesson={lesson} send={send} edit={()=>{choose(lesson.id);show("edit")}}/>}
          </>}
        </>}
      </fieldset>}
    </div>
  </section>;
}
