import { imageUploadFile } from "./upload-file";
import { logoFallback, retryImage } from "./image-fallback";
import { encodePhoto } from "./photo-picker";
import { maxLogoBytes } from "../sync-contract";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Typography } from "@mui/material";
import ArrowUpward from "@mui/icons-material/ArrowUpward";
import ArrowDownward from "@mui/icons-material/ArrowDownward";
import DragIndicator from "@mui/icons-material/DragIndicator";
import ExpandMore from "@mui/icons-material/ExpandMore";
import ExpandLess from "@mui/icons-material/ExpandLess";
import KeyboardDoubleArrowLeft from "@mui/icons-material/KeyboardDoubleArrowLeft";
import KeyboardDoubleArrowRight from "@mui/icons-material/KeyboardDoubleArrowRight";
import { PageProgress, usePageData } from "../data-pages";
import "./pos.css";

export type PosCategory = { id: string; code: string; nameAr: string; nameEn: string; nameUr?: string | null; itemCount: number };
export type BranchPos = { categories: PosCategory[]; logoDataUrl: string | null; revision: number; popularCount?: number };
type PosInput = Pick<BranchPos, "revision" | "logoDataUrl"> & { categoryOrder: string[]; logoUpload?: string; keepLogo?: boolean };
const icons = ["🥩","🥛","🥬","🥤","📦","🥫","🍟","❄️","🥒","🧂","🍝","🥖","☕","🧋","🫙","🍰","🥜","🍿","🧤","🪵","🧸","🎧"];

function icon(code: string) {
  const match = /^CAT-(\d{2})$/.exec(code);
  return match ? icons[Number(match[1]) - 1] ?? "🏷️" : "🏷️";
}

function categoryName(c: PosCategory, lang: string) {
  return lang.startsWith("ar") ? c.nameAr : (lang.startsWith("ur") && c.nameUr) || c.nameEn || c.nameAr;
}

export function PosBanner({ name, logo, branchId }: { name: string; logo?: string | null; branchId?:string }) {
  return <div className="pos-banner">
    <div><img src="/al-malqa.webp" onError={e=>retryImage(e.currentTarget,"/al-malqa.jpg")} alt="مؤسسة الملقا لتقديم الوجبات · Al Malqa Fast Food Est." /></div>
    {name && <div className="pos-branch">
      {logo && <img key={logo} src={logo} alt="" onError={e=>retryImage(e.currentTarget,branchId?logoFallback(branchId):undefined)} />}
      <strong dir="auto">{name}</strong>
    </div>}
  </div>;
}

export function PosCategories({ categories, popularCount, value, onSelect, mobile }: {
  mobile: boolean;
  categories: PosCategory[]; popularCount: number; value: string; onSelect: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(!mobile);
  const gridId = useId();
  const entries = [
    { id: "all", name: t("allCategories"), icon: "▦", count: categories.reduce((sum, c) => sum + c.itemCount, 0) },
    ...(popularCount ? [{ id: "popular", name: t("posPopular"), icon: "⭐", count: popularCount }] : []),
    ...categories.map(c => ({ id: c.id, name: categoryName(c, i18n.language), icon: icon(c.code), count: c.itemCount })),
  ];
  const selected = entries.find(entry => entry.id === value) ?? entries[0]!;
  const toggle = t(expanded ? "posCollapse" : "posExpand");
  return <nav className="pos-filters" aria-label={t("categories")} data-slim={!mobile && !expanded}>
    {mobile ? <button className="pos-category-header" type="button" aria-controls={gridId}
      aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
      <span aria-hidden="true">{selected.icon}</span>
      <bdi>{selected.name}</bdi>
      <span className="pos-category-count">{selected.count}</span>
      {expanded ? <ExpandLess /> : <ExpandMore />}
    </button> : <div className="pos-category-header">
      {expanded && <strong>{t("categories")}</strong>}
      <IconButton size="small" aria-controls={gridId} aria-expanded={expanded} title={toggle}
        aria-label={toggle} onClick={() => setExpanded(open => !open)}>
        {expanded ? <KeyboardDoubleArrowLeft /> : <KeyboardDoubleArrowRight />}
      </IconButton>
    </div>}
    <div id={gridId} className="pos-category-grid" hidden={mobile && !expanded}>
      {entries.map(entry => <button key={entry.id} type="button" aria-pressed={value === entry.id}
        aria-label={entry.name + " " + entry.count} title={entry.name + " · " + entry.count}
        onClick={() => { if (mobile) setExpanded(false); onSelect(entry.id); }}>
        <span className="pos-category-icon" aria-hidden="true">{entry.icon}</span>
        <bdi>{entry.name}</bdi>
        <span className="pos-category-count">{entry.count}</span>
      </button>)}
    </div>
  </nav>;
}

async function prepareLogo(file: File) {
  if (!file.size || file.size > maxLogoBytes) throw Error();
  const logo = await imageUploadFile(file);
  if (!["image/jpeg", "image/png", "image/webp"].includes(logo.type)) throw Error();
  const base64 = await encodePhoto(logo);
  const url = "data:" + logo.type + ";base64," + base64;
  const image = new Image();
  image.src = url;
  await image.decode();
  return url;
}

export function PosSettingsDialog({ branchId, name, online, save, close }: {
  branchId: string; name: string; online: boolean; save: (body: PosInput) => Promise<void>; close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const source = usePageData<BranchPos>("master", "/api/v1/admin/branches/" + branchId + "/pos");
  const [draft, setDraft] = useState<BranchPos>();
  const [newLogo, setNewLogo] = useState(false);
  const view = draft ?? source.data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const drag = useRef<number | null>(null);
  const disabled = busy || !online;
  function move(from: number, to: number) {
    if (!view || disabled || from === to || to < 0 || to >= view.categories.length) return;
    const categories = [...view.categories];
    const [row] = categories.splice(from, 1);
    if (!row) return;
    categories.splice(to, 0, row);
    setDraft({ ...view, categories });
  }
  async function upload(file: File) {
    if (!view) return;
    setError("");
    setBusy(true);
    try { setDraft({ ...view, logoDataUrl: await prepareLogo(file) }); setNewLogo(true); }
    catch { setError(t("posInvalidLogo")); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!draft || disabled) return;
    setBusy(true);
    try {
      const logo = newLogo && draft.logoDataUrl
        ? {logoUpload: draft.logoDataUrl.split(",")[1], logoDataUrl:null}
        : draft.logoDataUrl ? {logoDataUrl:null, keepLogo:true} : {logoDataUrl:null};
      await save({ revision: draft.revision, categoryOrder: draft.categories.map(c => c.id), ...logo });
    }
    catch (e) {
      if ((e as {status?: number}).status === 409) {
        setError(t("posChanged"));
        setDraft(undefined);
        setNewLogo(false);
        await source.refresh();
      } else setError(t("saveFailed"));
    } finally { setBusy(false); }
  }
  return <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : close}>
    <DialogTitle>{t("posSettings")} · {name}</DialogTitle>
    <DialogContent dividers>
      {source.loading && <PageProgress />}
      {(source.error || error) && <Alert severity="error">{error || t("loadFailed")}</Alert>}
      {view && <>
        <PosBanner name={name} logo={view.logoDataUrl} branchId={newLogo?undefined:branchId} />
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, my: 2 }}>
          <Button component="label" variant="outlined" disabled={disabled}>{t("posUpload")}
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={disabled}
              onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void upload(file); }} />
          </Button>
          {view.logoDataUrl && <Button disabled={disabled} color="error" onClick={() => setDraft({ ...view, logoDataUrl: null })}>{t("posRemove")}</Button>}
        </Box>
        <Typography component="h3" sx={{ fontWeight: 800 }}>{t("posOrder")}</Typography>
        <ol className="pos-order">
          {view.categories.map((c, index) => <li key={c.id} draggable={!disabled}
            onDragStart={e => { drag.current = index; e.dataTransfer.setData("text/plain", c.id); }}
            onDragEnd={() => { drag.current = null; }} onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); if (drag.current !== null) move(drag.current, index); drag.current = null; }}>
            <DragIndicator color="disabled" /><span>{icon(c.code)}</span>
            <span>{categoryName(c, i18n.language)} ({c.itemCount})</span>
            <IconButton disabled={disabled || !index} aria-label={t("posUp") + " " + categoryName(c, i18n.language)}
              onClick={() => move(index, index - 1)}><ArrowUpward /></IconButton>
            <IconButton disabled={disabled || index === view.categories.length - 1} aria-label={t("posDown") + " " + categoryName(c, i18n.language)}
              onClick={() => move(index, index + 1)}><ArrowDownward /></IconButton>
          </li>)}
        </ol>
        {!view.categories.length && <Typography>{t("catalogEmpty")}</Typography>}
      </>}
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={close}>{t("cancel")}</Button>
      <Button variant="contained" disabled={!draft || disabled} onClick={() => void submit()}>{t("save")}</Button>
    </DialogActions>
  </Dialog>;
}
