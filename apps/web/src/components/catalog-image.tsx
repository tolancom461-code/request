import { PHOTO_UPDATE, librarySource } from "../photo-library";
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Box } from "@mui/material";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import { evictPhoto, photoIdentity, requestPhoto, retryAfter, savedPhoto, workspacePhoto, type Result } from "../photo-cache";
import { current } from "../workspace-store";

type Props = {src:string; className?:string; local?:string; alt?:string; loading?:"eager"|"lazy"; style?:CSSProperties};
const brand = "/al-malqa.webp";

export function ProductPhoto(props:Props) {
  const local = props.local ?? (props.src.startsWith("/_rom_photo/") ? props.src : workspacePhoto(current.scope,props.src));
  if (!local) return <img className={props.className} alt={props.alt ?? ""} loading={props.loading ?? "lazy"} style={props.style}
    key={props.src} src={props.src} onError={e=>{
      const img=e.currentTarget;
      if(img.getAttribute("src")!==brand) img.src=brand;
      else img.hidden=true;
    }}/>;
  return <StoredPhoto {...props} local={local} key={photoIdentity(local)} />;
}

function StoredPhoto({src,local,className,alt="",loading="lazy",style}:Props & {local:string}) {
  const ref = useRef<HTMLImageElement>(null);
  const [visible,show] = useState(loading==="eager" || typeof IntersectionObserver==="undefined");
  const [copy,setCopy] = useState<{url:string;key?:string}>();
  const [retry,refresh] = useState(0);
  const remote = src.startsWith("/_rom_photo/") ? undefined : src;
  const tried = useRef("");
  useEffect(()=>{
    if (visible || !ref.current) return;
    const observer = new IntersectionObserver(entries=>{
      if (entries.some(entry=>entry.isIntersecting)) show(true);
    },{rootMargin:"200px"});
    observer.observe(ref.current);
    return ()=>observer.disconnect();
  },[visible]);
  useEffect(()=>{
    const url = copy?.url;
    return ()=>{ if (url?.startsWith("blob:")) URL.revokeObjectURL(url); };
  },[copy]);
  useEffect(()=>{
    const controller = new AbortController();
    const signal = controller.signal;
    let attempt = 0;
    const display = (result:Result) => {
      if (signal.aborted) return;
      if (result.direct) {
        if (result.direct === tried.current) return;
        tried.current = result.direct;
        // Keep a valid local rendition rather than replacing it with a remote fallback.
        setCopy(old=>old ?? {url:result.direct!});
      } else {
        const url = result.blob ? URL.createObjectURL(result.blob) : result.key;
        setCopy({url,key:result.key});
      }
    };
    const update = async () => {
      if (!remote || signal.aborted) return;
      try {
        const result = await requestPhoto(local,remote,signal,true);
        display(result);
        if (result.direct && !result.volatile) retryAfter(attempt++,signal,update);
      } catch { retryAfter(attempt++,signal,update); }
    };
    if (!visible) return;
    void savedPhoto(local).catch(()=>undefined).then(saved=>{
      if (signal.aborted) return;
      if (saved) display(saved);
      if (saved?.key !== local) void update();
    });
    return ()=>controller.abort();
  },[local,remote,visible,retry]);
  return <img className={className} ref={ref} alt={alt} loading={loading} decoding="async" style={style} src={copy?.url ?? brand}
    onError={()=>{
      if (!copy) return;
      setCopy(undefined);
      if (copy.key) void evictPhoto(copy.key).catch(()=>undefined).then(()=>{
        if (retry < 2) refresh(n=>n+1);
      });
    }}/>;
}

function subscribe(refresh:()=>void) {
  window.addEventListener(PHOTO_UPDATE,refresh);
  return ()=>window.removeEventListener(PHOTO_UPDATE,refresh);
}
export function LibraryPhoto({id}:{id?:string}) {
  const src=useSyncExternalStore(subscribe,()=>id ? librarySource(current.scope,id) : undefined);
  return src ? <ProductPhoto src={src} style={{width:42,height:42,objectFit:"contain",verticalAlign:"middle",marginInlineEnd:8}} /> : null;
}

export function CatalogImage({ item, alt = "", loading }: {
  alt?: string;
  loading?: "eager" | "lazy";
  item: {localImage?:string; imageUrl:string|null};
}) {
  const src = item.imageUrl ?? item.localImage;
  if (!src) return (
    <Box sx={{ alignItems:"center", bgcolor:"action.hover", display:"flex", height:"100%", justifyContent:"center", width:"100%" }}>
      <CategoryOutlinedIcon color="disabled" sx={{fontSize:64}} />
    </Box>
  );
  return <ProductPhoto src={src} local={item.localImage} alt={alt} loading={loading ?? (alt ? "eager" : "lazy")}
    style={{display:"block",height:"100%",objectFit:"contain",width:"100%"}}/>;
}
