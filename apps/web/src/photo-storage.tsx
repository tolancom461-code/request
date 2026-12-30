import {useEffect,useState} from "react";
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,LinearProgress,Typography} from "@mui/material";
import {useTranslation} from "react-i18next";
import {activateLibrary,inventory,posProgress,savedCount,storedBytes,syncLibrary} from "./photo-library";
import {CATALOG_CHANGED,WORKFLOW_CHANGED} from "./session-events";
import {SYNCED} from "./workspace-store";
import {localCatalog} from "./offline-db";

type Props={actor:string;scope:string;branch?:string;online:boolean;open:boolean;close:()=>void};
type Count={done:number;total:number};
async function localKeys(scope:string,branch?:string) {
  if (!branch) return (await inventory.get(scope))?.keys;
  const catalog=await localCatalog(scope);
  if (catalog?.branch.id!==branch) return;
  return catalog.items.flatMap(item=>item.localImage?[item.localImage]:[]);
}

export function PhotoStorage({actor,scope,branch,online,open,close}:Props) {
  const {i18n,t}=useTranslation();
  const tr=(ar:string,en:string,ur:string)=>i18n.language.startsWith("ar")?ar:i18n.language.startsWith("ur")?ur:en;
  const [counts,count]=useState<Count>();
  const [busy,setBusy]=useState(false);
  const [failed,fail]=useState(false);
  const [size,setSize]=useState<{bytes:number;unknown:boolean}>();
  const [tick,refresh]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    const signal=c.signal;
    let timer:number,attempt=0,again=false,running=false;
    const report=(done:number,total:number)=>{
      if(!signal.aborted && (done%5===0 || done===total)) count({done,total});
    };
    const pos=(event:Event)=>{
      const detail=(event as CustomEvent).detail;
      if (detail.scope!==scope) return;
      setBusy(detail.busy);
      fail(!!detail.failed);
      if(!detail.failed) count({done:detail.done,total:detail.total});
    };
    const run=async()=>{
      if (signal.aborted || !online || branch || document.visibilityState==="hidden") return;
      if (running) {again=true;return;}
      running=true;
      setBusy(true);
      fail(false);
      let delay=240000;
      try {
        const download=()=>syncLibrary(actor,scope,signal,report);
        const {missing,full}=navigator.locks
          ? await navigator.locks.request("rom-photos:"+scope,{signal},download)
          : await download();
        if(signal.aborted) return;
        if(missing) {
          if (!full && attempt<3) delay=2000*2**attempt++;
          else fail(true);
        } else attempt=0;
      } catch {
        if (!signal.aborted) {fail(true);delay=30000;}
      } finally {
        running=false;
        if(!signal.aborted) {
          setBusy(false);
          window.clearTimeout(timer);
          timer=window.setTimeout(run,again?1000:delay);
          again=false;
        }
      }
    };
    const wake=()=>{
      window.clearTimeout(timer);
      if(document.visibilityState!=="hidden") timer=window.setTimeout(run,800);
    };
    const start=async()=>{
      setBusy(!!tick && online && !branch);
      try {
        const keys=branch && online ? undefined : await localKeys(scope,branch);
        if (signal.aborted) return;
        if(keys) {
          if(!branch) activateLibrary(scope,keys);
          const done=await savedCount(keys);
          if(!signal.aborted && (!branch || !online)) count({done,total:keys.length});
        }
      } catch { if(!signal.aborted) fail(true); }
      if(!signal.aborted && online && !branch) {
        window.clearTimeout(timer);
        timer=window.setTimeout(run,tick?0:900);
      }
    };
    void start();
    if (branch) window.addEventListener(posProgress,pos);
    else {
      for (const event of [CATALOG_CHANGED,WORKFLOW_CHANGED,SYNCED]) window.addEventListener(event,wake);
      document.addEventListener("visibilitychange",wake);
    }
    return ()=>{
      c.abort();
      window.clearTimeout(timer);
      window.removeEventListener(posProgress,pos);
      for(const event of [CATALOG_CHANGED,WORKFLOW_CHANGED,SYNCED]) window.removeEventListener(event,wake);
      document.removeEventListener("visibilitychange",wake);
      if(!branch) activateLibrary("",[]);
    };
  },[scope,actor,branch,online,tick]);

  useEffect(()=>{
    if(!open || busy) return;
    const c=new AbortController();
    setSize(undefined);
    void (async()=>{
      const keys=await localKeys(scope,branch);
      if (!keys || c.signal.aborted) return;
      const done=await savedCount(keys);
      if (!c.signal.aborted) count({done,total:keys.length});
      const bytes=await storedBytes(keys,c.signal);
      if (!c.signal.aborted) setSize(bytes);
    })().catch(()=>{if (!c.signal.aborted) fail(true);});
    return ()=>c.abort();
  },[open,busy,scope,branch]);

  if(!open) return null;
  const sync=()=>{
    setBusy(true);fail(false);
    if (branch) window.dispatchEvent(new Event(CATALOG_CHANGED));
    else refresh(n=>n+1);
  };
  const complete=counts && counts.done===counts.total;
  const format=new Intl.NumberFormat(i18n.language,{maximumFractionDigits:2});
  const rows=[
    [tr("الصور المصرح بها","Authorized photos","اجازت یافتہ تصاویر"),counts?.total],
    [tr("المحفوظة على الجهاز","Saved on device","محفوظ تصاویر"),counts?.done],
    [tr("المتبقية","Remaining","باقی"),counts && counts.total-counts.done],
    [tr("حجم الصور المحفوظة","Saved image size","محفوظ تصاویر کا حجم"),
      size && !size.unknown ? format.format(size.bytes/1048576)+" MiB" : size?tr("غير متاح","Unavailable","دستیاب نہیں"):undefined]
  ];
  return <Dialog open onClose={close} fullWidth maxWidth="xs" aria-labelledby="photo-storage-title">
    <DialogTitle id="photo-storage-title">{t("localStorageTitle")}</DialogTitle>
    <DialogContent>
      <Alert severity={!online?"info":failed?"warning":complete&&!busy?"success":"info"}>
        {!online ? tr("دون اتصال · آخر جرد محلي","Offline · last local inventory","آف لائن · آخری مقامی فہرست") :
          failed ? tr("تعذّرت المزامنة. تحقق من الاتصال والمساحة.","Check your connection and free space.","کنکشن اور خالی جگہ چیک کریں۔") :
          busy || !counts ? tr("جارٍ التحقق والمزامنة…","Checking and syncing…","ہم آہنگی جاری ہے…") :
          complete ? tr("مزامنة الصور مكتملة","Photos synced","تصاویر محفوظ ہو گئیں") :
          tr("المزامنة غير مكتملة","Sync incomplete","ہم آہنگی نامکمل")}
      </Alert>
      <LinearProgress sx={{my:2}} variant={counts?"determinate":"indeterminate"}
        value={counts?.total ? 100*counts.done/counts.total : 0}/>
      {rows.map(([label,value])=><Box key={label} sx={{display:"flex",justifyContent:"space-between",mb:1}}>
        <Typography>{label}</Typography><strong dir="ltr">{value??"—"}</strong>
      </Box>)}
      <Typography variant="caption">{tr("يشمل صور العمل فقط. قد يؤدي مسح بيانات المتصفح إلى إزالتها.",
        "Work photos only. Clearing site data removes local copies.","صرف کام کی تصاویر۔ براؤزر کا ڈیٹا صاف کرنے سے مقامی نقول حذف ہو سکتی ہیں۔")}</Typography>
    </DialogContent>
    <DialogActions><Button onClick={close}>{tr("إغلاق","Close","بند کریں")}</Button>
      <Button variant="contained" onClick={sync} disabled={!online || busy}>
        {tr("مزامنة الصور الآن","Sync photos now","ابھی تصاویر محفوظ کریں")}
      </Button></DialogActions>
  </Dialog>;
}
