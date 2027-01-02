import {samples,transitions,type Observation} from "./training-extract";

type Mark={field:string;second:number};
export type Progress={frames:number;skipped:number;marks:Mark[];total:number};
export const empty:Progress={frames:0,skipped:0,marks:[],total:0};

function wait<T>(signal:AbortSignal,bind:(resolve:(value:T)=>void,reject:()=>void)=>()=>void,ms=30000){
  return new Promise<T>((resolve,reject)=>{
    signal.throwIfAborted();
    const fail=()=>{clear();reject(new Error("interrupted"))};
    const timer=setTimeout(fail,ms);
    const clear=()=>{
      clearTimeout(timer);
      signal.removeEventListener("abort",fail);
      dispose();
    };
    signal.addEventListener("abort",fail,{once:true});
    const dispose=bind(value=>{clear();resolve(value)},fail);
  });
}
function receive(signal:AbortSignal,reader:Worker){
  return wait<Observation&{ready?:boolean}>(signal,(ok,fail)=>{
    reader.onmessage=e=>e.data.error?fail():ok(e.data);
    reader.onerror=fail;
    return ()=>{reader.onmessage=null;reader.onerror=null};
  },60000);
}
function frameReady(signal:AbortSignal,video:HTMLVideoElement,event:string){
  return wait<void>(signal,(ok,fail)=>{
    const done=()=>ok();
    video.addEventListener(event,done);
    video.addEventListener("error",fail);
    return ()=>{video.removeEventListener(event,done);video.removeEventListener("error",fail)};
  });
}
export function stopTracks(stream:MediaStream){
  for(const track of stream.getTracks())track.stop();
}

// A fresh click is required for each session. Never capture a desktop, window or audio.
export async function observe(file:string,signal:AbortSignal,progress:(value:Progress)=>void){
  const video=document.createElement("video");
  video.muted=true;
  video.playsInline=true;
  const canvas=document.createElement("canvas");
  const ctx=canvas.getContext("2d");
  if(!ctx)throw new Error("canvas");
  let stream:MediaStream|undefined,reader:Worker|undefined,timer:number|undefined;
  const session=new AbortController();
  const cancel=()=>session.abort();
  signal.addEventListener("abort",cancel,{once:true});
  const local=session.signal;
  const release=()=>{
    if(stream)stopTracks(stream);
    reader?.terminate();
    canvas.width=0;
    video.srcObject=null;
    video.removeAttribute("src");
    video.load();
  };
  local.addEventListener("abort",release,{once:true});
  try{
    let times:number[]=[];
    if(file){
      video.src=file;
      await frameReady(local,video,"loadeddata");
      times=samples(video.duration);
    }else{
      stream=await navigator.mediaDevices.getDisplayMedia({
        video:{displaySurface:"browser"},audio:false,
        selfBrowserSurface:"exclude",surfaceSwitching:"exclude",monitorTypeSurfaces:"exclude"
      } as DisplayMediaStreamOptions);
      if(local.aborted){stopTracks(stream);local.throwIfAborted()}
      const track=stream.getVideoTracks()[0];
      if(track?.getSettings().displaySurface!=="browser"||track.readyState!=="live"||stream.getAudioTracks().length)
        throw new Error("tab");
      track.addEventListener("ended",cancel,{once:true});
      timer=window.setTimeout(cancel,600000);
      video.srcObject=stream;
      await wait<void>(local,(ok,fail)=>{void video.play().then(ok,fail);return ()=>{}});
    }
    local.throwIfAborted();
    reader=new Worker(new URL("./training-reader.worker.ts",import.meta.url),{type:"module"});
    if(!(await receive(local,reader)).ready)throw new Error("reader");
    const started=performance.now(),suggest=transitions();
    const state:Progress={...empty,total:times.length,marks:[]};
    progress({...state});
    for(let i=0;i<(file?times.length:300);i++){
      if(file){
        const ready=frameReady(local,video,"seeked");
        video.currentTime=times[i];
        await ready;
      }else if(i){
        await wait<void>(local,ok=>{const t=setTimeout(ok,1800);return ()=>clearTimeout(t)});
      }
      local.throwIfAborted();
      if(stream){
        const track=stream.getVideoTracks()[0];
        if(track?.getSettings().displaySurface!=="browser"||track.readyState!=="live")throw new Error("tab");
        if(track.muted)continue;
      }
      const second=Math.floor(file?video.currentTime:(performance.now()-started)/1000);
      const scale=Math.min(1,1440/video.videoWidth,1000/video.videoHeight);
      canvas.width=Math.round(video.videoWidth*scale);
      canvas.height=Math.round(video.videoHeight*scale);
      ctx.drawImage(video,0,0,canvas.width,canvas.height);
      const blob=await wait<Blob>(local,(ok,fail)=>{
        canvas.toBlob(data=>data?ok(data):fail());
        return ()=>{};
      });
      ctx.clearRect(0,0,canvas.width,canvas.height);
      local.throwIfAborted();
      local.throwIfAborted();
      const pending=receive(local,reader);
      reader.postMessage(blob);
      const frame=await pending;
      const field=suggest(frame);
      if(field)state.marks=[...state.marks,{field,second}];
      state.frames++;
      if(frame.blocked)state.skipped++;
      progress({...state});
    }
  }catch(err){
    if(!local.aborted)throw err;
  }finally{
    clearTimeout(timer);
    signal.removeEventListener("abort",cancel);
    cancel();
  }
}
