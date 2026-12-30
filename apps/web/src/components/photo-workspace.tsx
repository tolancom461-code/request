import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Box, Button, Card, CardActionArea, Dialog, DialogActions, DialogContent,
  DialogTitle, LinearProgress, MenuItem, TextField, Typography, useMediaQuery } from "@mui/material";
import PhotoCameraOutlined from "@mui/icons-material/PhotoCameraOutlined";
import { branchName, type BranchNames } from "../branch-name";
import { warmPhotos } from "../branch-cache";
import { prioritizePhotos, workspacePhoto } from "../photo-cache";
import { normalizeSearch, PageNav, usePage, usePageData } from "../data-pages";
import { current, Queued, withQueue, type Work } from "../workspace-store";
import { PosCategories, type PosCategory } from "./pos";
import { CatalogImage } from "./catalog-image";
import { encodePhoto, PhotoPicker } from "./photo-picker";

type Branch = BranchNames & {id:string; code:string};
type Item = BranchNames & {id:string; sku:string; barcode:string|null; categoryId:string;
  imageObjectKey:string|null; imageUrl:string|null; localImage?:string};
type Catalog = {categories:PosCategory[]; items:Item[]};
const path = "/api/v1/item-photos/branches";
const pageSize = 18;

export default function PhotoWorkspace({online, pending}:{online:boolean; pending:Work[]}) {
  const {t,i18n} = useTranslation();
  const [branch,setBranch] = useState("");
  const branches = usePageData<Branch[]>("master", path);
  const selected = branches.data?.find(b => b.id === branch);
  if (branches.error) return <Alert severity="warning" action={<Button onClick={()=>void branches.refresh()}>{t("retry")}</Button>}>
    {t(online ? "loadFailed" : "offlineMissing")}</Alert>;
  if (!branches.data) return <LinearProgress />;
  if (!branches.data.length) return <Alert severity="info">{t("photoNoBranches")}</Alert>;
  return <Box>
    <TextField select fullWidth label={t("selectBranch")} value={selected?.id ?? ""}
      onChange={event => setBranch(event.target.value)} sx={{mb:2, bgcolor:"background.paper"}}>
      {branches.data.map(b => <MenuItem key={b.id} value={b.id}>{branchName(b,i18n.language)} · {b.code}</MenuItem>)}
    </TextField>
    {selected && <BranchPhotos key={branch} branch={branch} online={online} pending={pending} />}
  </Box>;
}

function BranchPhotos({branch,online,pending}:{branch:string; online:boolean; pending:Work[]}) {
  const {t,i18n} = useTranslation();
  const catalog = usePageData<Catalog>("catalog", path + "/" + branch);
  const [search,setSearch] = useState("");
  const [category,setCategory] = useState("all");
  const [filter,setFilter] = useState("all");
  const [editing,setEditing] = useState<Item>();
  const [saved,setSaved] = useState(0);
  const mobile = useMediaQuery("(max-width:760px)", {noSsr:true});
  const scope = "workspace:" + current.scope;
  const categories = catalog.data?.categories ?? [];
  const items = useMemo(() => {
    const ranks = new Map(catalog.data?.categories.map((c,i)=>[c.id,i]));
    return (catalog.data?.items ?? []).map(item => ({
      ...item, imageAvailable:!!item.imageObjectKey,
      localImage:item.imageUrl?.startsWith("/_rom_photo/") ? item.imageUrl : workspacePhoto(current.scope,item.imageUrl ?? ""),
    })).sort((a,b)=>(ranks.get(a.categoryId) ?? ranks.size) - (ranks.get(b.categoryId) ?? ranks.size)
      || branchName(a,i18n.language).localeCompare(branchName(b,i18n.language),i18n.language));
  },[catalog.data,scope,i18n.language]);
  useEffect(()=>{
    if (!catalog.data) return;
    const controller = new AbortController();
    setSaved(0);
    if (online) warmPhotos(scope,items,controller.signal,setSaved,undefined,false);
    return ()=>controller.abort();
  },[items,scope,catalog.data,online]);
  const selected = categories.some(c=>c.id === category) ? category : "all";
  const query = normalizeSearch(search).toLowerCase();
  const matching = items.filter(item => (selected === "all" || item.categoryId === selected)
    && (!query || [item.sku,item.barcode,item.nameAr,item.nameEn,item.nameUr].some(v=>v && normalizeSearch(v).toLowerCase().includes(query))));
  const count = matching.filter(i=>i.imageAvailable).length;
  const total = items.filter(i=>i.imageAvailable).length;
  const visible = matching.filter(i=>filter === "all" || i.imageAvailable === (filter === "with"));
  const [page,setPage] = usePage(JSON.stringify([selected,query,filter,visible.length]));
  useEffect(()=>prioritizePhotos(visible.slice((page-1)*pageSize,(page+1)*pageSize)),[visible,page]);
  const pendingItems = new Set(pending.map(row=>row.resource));
  const filters = <PosCategories mobile={mobile} value={selected} categories={categories} onSelect={setCategory} popularCount={0}/>;
  if (catalog.error) return <Alert severity="warning" action={<Button onClick={()=>void catalog.refresh()}>{t("retry")}</Button>}>
    {t(online ? "itemsLoadFailed" : "offlineMissing")}</Alert>;
  if (!catalog.data) return <LinearProgress/>;
  return <div className="pos-layout">
    {!mobile && filters}
    <div className="pos-content">
      <TextField fullWidth type="search" size="small" label={t("searchItems")} value={search}
        onChange={e=>setSearch(e.target.value)} />
      <Box sx={{display:"flex",gap:1,flexWrap:"wrap",my:1.5}}>
        {([["all","photoAll",matching.length],["with","photoWith",count],["without","photoWithout",matching.length-count]] as const)
          .map(([key,label,n])=><Button key={key} size="small" aria-pressed={key===filter}
            variant={key===filter?"contained":"outlined"} onClick={()=>setFilter(key)}>{t(label)} · {n}</Button>)}
      </Box>
      {mobile && filters}
      <Typography variant="caption" component="div" sx={{my:1}} role="status">
        {total>0 && (saved===total ? t("posPhotosReady",{total}) : t("posPhotosSaved",{done:saved,total}))}
      </Typography>
      {!visible.length && <Alert severity="info">{t("itemsEmpty")}</Alert>}
      <div className="pos-grid">
        {visible.slice((page-1)*pageSize,page*pageSize).map(item=>{
          const waiting = pendingItems.has("item-photo:" + item.id);
          return <Card className="pos-card" variant="outlined" key={item.id}>
            <CardActionArea className="pos-product" disabled={waiting} onClick={()=>setEditing(item)}>
              <div className="pos-photo"><CatalogImage item={item}/></div>
              <strong dir="auto">{branchName(item,i18n.language)}</strong>
              <span className="pos-sku" dir="ltr">{item.sku}</span>
              <span className="pos-unit">{t(waiting ? "photoPending" : item.imageAvailable ? "replaceImage" : "uploadImage")}<PhotoCameraOutlined/></span>
            </CardActionArea>
          </Card>;
        })}
      </div>
      <PageNav total={visible.length} size={pageSize} page={page} onChange={setPage}/>
      {editing && <PhotoDialog item={editing} branch={branch} onClose={()=>setEditing(undefined)} />}
    </div>
  </div>;
}

function PhotoDialog({item,branch,onClose}:{item:Item;branch:string;onClose:()=>void}) {
  const {t,i18n} = useTranslation();
  const [file,setFile] = useState<File>();
  const [preview,setPreview] = useState<string>();
  const [error,setError] = useState<string|null>(null);
  const [busy,setBusy] = useState(false);
  const scope = current.scope;
  useEffect(()=>{
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  const save = async () => {
    if (!file || busy) return;
    setBusy(true);
    try {
      const base64 = await encodePhoto(file);
      if (!scope || scope!==current.scope) throw new Error();
      await withQueue(path + "/" + branch + "/items/" + item.id + "/image", "POST",
        {base64, mime:file.type, previous:item.imageObjectKey, operationId:crypto.randomUUID()},
        t("itemImage") + " · " + item.sku, async ()=>{throw new Error();});
    } catch (e) {
      if (e instanceof Queued) return onClose();
      setError(e instanceof Error && e.message === t("alreadyQueued") ? e.message : t("imageUploadFailed"));
      setBusy(false);
    }
  };
  return <Dialog open fullWidth maxWidth="xs" onClose={busy ? undefined : onClose}>
    <DialogTitle>{branchName(item,i18n.language)} · <bdi>{item.sku}</bdi></DialogTitle>
    <DialogContent>
      <Box sx={{height:200,mb:2}}>
        {preview ? <Box component="img" alt={t("itemImagePreview")} src={preview} sx={{width:"100%",height:"100%",objectFit:"contain"}}/>
          : <CatalogImage item={item}/>}
      </Box>
      <PhotoPicker disabled={busy} setError={setError} onSelect={setFile}/>
      <Typography variant="caption">{t("imageRules")}</Typography>
      <Alert severity="info" sx={{mt:1}}>{t("photoShared")}</Alert>
      {error && <Alert severity="error">{error}</Alert>}
      {busy && <LinearProgress aria-label={t("photoPreparing")}/>}
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={onClose}>{t("cancel")}</Button>
      <Button disabled={busy || !file || !!error} variant="contained" onClick={()=>void save()}>{t("save")}</Button>
    </DialogActions>
  </Dialog>;
}
