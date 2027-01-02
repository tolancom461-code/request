import {useEffect,useRef,useState} from "react";
import {empty,observe,type Progress} from "./training-observe";
import {useTrainingLabels} from "./training-labels";

type Props={
  file:string;fields:string[];video:HTMLVideoElement|null;
  lock:(value:boolean)=>void;apply:(seconds:number[])=>void;
};

export function Observer({file,fields,video,lock,apply}:Props){
  const {labels:l,t}=useTrainingLabels();
  const current=useRef<AbortController|null>(null);
  const [running,setRunning]=useState(false),[failed,fail]=useState(false);
  const [stats,update]=useState<Progress|null>(null);
  const [draft,edit]=useState<Record<string,number>>({});
  const supported=!!file||!!navigator.mediaDevices?.getDisplayMedia;
  const stop=()=>{current.current?.abort()};
  const clear=()=>{
    stop();
    current.current=null;
    setRunning(false);update(null);edit({});fail(false);lock(false);
  };
  useEffect(()=>{
    window.addEventListener("pagehide",stop);
    window.addEventListener("offline",stop);
    return ()=>{
      window.removeEventListener("pagehide",stop);
      window.removeEventListener("offline",stop);
      current.current?.abort();current.current=null;
      lock(false);
    };
  },[lock]);
  async function start(){
    if(current.current)return;
    const session=new AbortController();
    current.current=session;
    lock(true);setRunning(true);fail(false);update(null);
    video?.pause();
    let result=empty;
    try{
      await observe(file,session.signal,value=>{
        if(current.current!==session)return;
        result=value;update(value);
      });
      if(current.current!==session)return;
      if(!result.frames){clear();return}
      edit(Object.fromEntries(result.marks.map(m=>[m.field,m.second])));
    }catch{
      if(current.current!==session)return;
      clear();fail(true);
    }finally{
      if(current.current===session){current.current=null;setRunning(false)}
    }
  }
  const max=file?Math.floor(video?.duration??NaN):600;
  const complete=fields.every(f=>Number.isInteger(draft[f])&&draft[f]>=0&&draft[f]<=max);
  const ordered=fields.every((f,i)=>!i||draft[f]>=draft[fields[i-1]]);
  const set=(key:string,time:number)=>edit({...draft,[key]:time});
  return <section className="lab-readout">
    {!running&&!stats&&<>
      <p>{t("يقرأ روم العناوين العربية والإنجليزية على جهازك فقط. قد يفوّت خطوات أو بيانات حساسة. استخدم بيانات وهمية بعد تسجيل الدخول.",
        "Local Arabic and English label detection may miss steps or private data. Use dummy data after signing in.",
        "عربی اور انگریزی عنوانات مقامی طور پر پڑھے جاتے ہیں۔ لاگ ان کے بعد فرضی ڈیٹا استعمال کریں۔")}</p>
      {supported?<button className="btn main" onClick={()=>void start()}>{file?
        t("استخراج خطوات الفيديو","Extract video steps","ویڈیو سے مراحل نکالیں"):
        t("اختيار تبويب التدريب","Choose training tab","تربیتی ٹیب منتخب کریں")}</button>:
        <p>{t("مشاركة التبويب غير متاحة هنا. استخدم فيديو محليًا.","Tab sharing unavailable. Use a local video.","مقامی ویڈیو استعمال کریں۔")}</p>}
      {failed&&<p role="alert">{file?t("تعذر التحليل. اختر فيديو صالحًا حتى 30 دقيقة أو حدّد التوقيت يدويًا.","Analysis failed. Use a video up to 30 minutes or mark times manually.","۳۰ منٹ تک ویڈیو منتخب کریں یا وقت خود درج کریں۔"):
        t("تعذرت المشاهدة. اختر تبويبًا واحدًا فقط أو استخدم فيديو محليًا.","Select one supported tab or use a local video.","ایک ٹیب یا مقامی ویڈیو منتخب کریں۔")}</p>}
    </>}
    {running&&<div className="lab-row">
      <strong role="status">{!stats?t("جارٍ تجهيز القارئ المحلي","Preparing reader","تیاری جاری ہے"):file?
        t("جارٍ تحليل الفيديو","Reading video","ویڈیو پڑھی جا رہی ہے"):
        t("المشاهدة نشطة الآن · ابدأ العرض","Watching now · start demonstration","اب مظاہرہ شروع کریں")}</strong>
      {!file&&<button className="btn main" onClick={stop}>{t("إيقاف ومراجعة","Stop and review","روکیں اور جائزہ لیں")}</button>}
      <button className="btn" onClick={clear}>{t("إلغاء التحليل","Cancel analysis","تجزیہ منسوخ کریں")}</button>
      {!!stats?.total&&<progress max={stats.total} value={stats.frames}/>}
    </div>}
    {stats&&<div className="lab-row">
      <span>{t("لقطات","Frames","مناظر")} {stats.frames}</span>
      <span>{t("مستبعدة للخصوصية","Filtered for privacy","نجی مناظر")} {stats.skipped}</span>
      <strong>{t("خطوات مقترحة","Suggested steps","تجویز کردہ مراحل")} {stats.marks.length} / {fields.length}</strong>
    </div>}
    {stats&&!running&&<>
      <p>{t("راجع الثواني المقترحة وأكمل الحقول الفارغة. تطبيق النتيجة يستبدل خطوات المحرر دون حفظ الإصدار.",
        "Check seconds and fill gaps. Applying replaces editor steps without saving a version.",
        "اوقات دیکھیں اور خالی خانے بھریں۔ اطلاق سے مراحل بدلیں گے مگر محفوظ نہیں ہوں گے۔")}</p>
      <div className="lab-steps">{fields.map((field,i)=><div className="lab-row" key={field}>
        <strong>{i+1} · {l[field]}</strong>
        <small>{stats.marks.find(m=>m.field===field)?.second??t("يدوي","Manual","دستی")}</small>
        <label>{t("الثانية","Second","سیکنڈ")}<input type="number" aria-label={l[field]} min={0} max={Number.isFinite(max)?max:undefined}
          value={Number.isFinite(draft[field])?draft[field]:""} onChange={e=>set(field,e.target.valueAsNumber)}/></label>
        {file&&video&&<>
          <button className="btn" disabled={!(draft[field]>=0&&draft[field]<=max)} onClick={()=>{video.pause();video.currentTime=draft[field]}}>{t("عرض اللقطة","Seek","دیکھیں")}</button>
          <button className="btn" onClick={()=>set(field,Math.floor(video.currentTime))}>{t("استخدم الوقت الحالي","Use playhead","موجودہ وقت")}</button>
        </>}
      </div>)}</div>
      {!complete||!ordered?<p role="alert">{t("أكمل التوقيتات بثوانٍ صحيحة ومرتبة ضمن مدة العرض.","Enter ordered whole seconds within the duration.","درست ترتیب میں سیکنڈ درج کریں۔")}</p>:null}
      <div className="lab-row">
        <button className="btn main" disabled={!complete||!ordered} onClick={()=>{apply(fields.map(f=>draft[f]));clear()}}>
          {t("تطبيق الخطوات بعد المراجعة","Apply reviewed steps","جائزے کے بعد لاگو کریں")}</button>
        <button className="btn" onClick={clear}>{t("تجاهل الاقتراحات","Discard suggestions","تجاویز مسترد کریں")}</button>
      </div>
    </>}
  </section>;
}
