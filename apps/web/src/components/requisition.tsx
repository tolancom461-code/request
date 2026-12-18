import { workspaceFetch } from "../workspace-store";
import { localPage, useBranchWorkspace } from "./branch-workspace";
import { localPhotoBlob, type Snapshot } from "../branch-cache";
import { branchName } from "../branch-name";
import { PosBanner, PosCategories, type BranchPos } from "./pos";
import SearchIcon from "@mui/icons-material/Search";
import AddIcon from "@mui/icons-material/Add";
import { PAGE_SIZE, PageNav, PageProgress, invalidatePages, normalizeSearch, useSearchTerm, usePage, usePageData } from "../data-pages";
import { DataGrid } from "./data-grid";
import { useEffect, useMemo, useRef, useState } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { createPortal } from "react-dom";
import { resolveLocale } from "../theme";
import { useTranslation } from "react-i18next";
import { endSession, notifyApiAccess } from "../session-events";
import { Alert, Badge, Box, Button, Card, CardActionArea, InputAdornment, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Paper, Select, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import AddShoppingCartOutlinedIcon from "@mui/icons-material/AddShoppingCartOutlined";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import ShoppingCartOutlinedIcon from "@mui/icons-material/ShoppingCartOutlined";
import { BusyButton, EmptyState, LoadingState, SectionCard } from "./foundation";

import { useCartSync, type Branch, type CatalogItem, type CatalogPage, type ItemUnit, type RequestLine, type RequestDetail, type ApiError } from "./cart-sync";
const POS_PAGE_SIZE = 18;
type RequestList = { page: number; pageSize: number; total: number; data: Array<{ id: string; requestNumber: string; branch: Branch; status: RequestDetail["status"]; submittedAt: string | null; activeLineCount: number; rowVersion: number }> };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await workspaceFetch(path, { credentials: "same-origin", ...init });
  const payload = await response.json().catch(() => null) as { message?: string } | T | null;
  notifyApiAccess(response.status, payload, init?.method);
  if (!response.ok) { const error = new Error(typeof payload === "object" && payload && "message" in payload ? String(payload.message) : `HTTP ${response.status}`) as ApiError; error.status = response.status; throw error; }
  if (init?.method && init.method !== "GET") void invalidatePages("requests", ...(/\/(?:submit|resubmit)$/.test(path) ? ["queue", "reports"] as const : []));
  return payload as T;
}
async function csrf() { return api<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store", signal: AbortSignal.timeout(15000) }); }
function isEditable(request: RequestDetail) {
  return request.status === "draft" || request.status === "returned";
}
const message = (caught: unknown, fallback: string) => caught instanceof Error ? caught.message : fallback;

function localized(value: { nameAr: string; nameEn: string; nameUr?: string | null }, language: string) {
  return language.startsWith("ur") ? value.nameUr || value.nameEn || value.nameAr : language.startsWith("en") ? value.nameEn || value.nameAr : value.nameAr;
}

type PageProps = { cached?: boolean; actor?: string; online: boolean; sidebarTarget?: HTMLElement | null; branchMode?: boolean; expectedBranch?: string };

export function RequisitionPage(props: PageProps) {
  const { t } = useTranslation();
  const local = useBranchWorkspace(props.branchMode ? props.actor : undefined, props.online, props.expectedBranch);
  if (!props.branchMode) return <CatalogWorkspace {...props} />;
  if (!local.workspace) return local.failed
    ? <Alert severity="warning" action={<Button onClick={local.refresh}>{t("retry")}</Button>}>{t("catalogNotReady")}</Alert>
    : <PageProgress />;
  const snapshot = local.workspace.catalog;
  return <>
    {local.warning && <Alert severity="warning" action={props.online && local.warning === "cachePhotos" ?
      <Button onClick={local.refresh}>{t("retry")}</Button> : undefined}>{t(local.warning)}</Alert>}
    {local.photoProgress && <Typography role="status" variant="caption" sx={{display:"block",mb:0.5}}>
      {t(local.photoProgress.done === local.photoProgress.total ? "posPhotosReady" : "posPhotosSaved", {...local.photoProgress})}
    </Typography>}
    <CatalogWorkspace {...props} key={snapshot?.branch.id} snapshot={snapshot} online={local.verified} />
  </>;
}

function CatalogWorkspace({ online, cached, sidebarTarget, actor, snapshot }: PageProps & { snapshot?: Snapshot | null }) {
  const { i18n, t } = useTranslation();
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("all");
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<RequestDetail | null>(null);
  const [activeTab, setActiveTab] = useState<"catalog" | "history">("catalog"); const [selection, setSelection] = useState<CatalogItem | null>(null); const [units, setUnits] = useState<ItemUnit[]>([]); const [unitId, setUnitId] = useState(""); const [quantity, setQuantity] = useState("1"); const [cartOpen, setCartOpen] = useState(false); const [confirmOpen, setConfirmOpen] = useState(false); const [editingLine, setEditingLine] = useState<RequestLine | null>(null); const [editUnits, setEditUnits] = useState<ItemUnit[]>([]); const [editUnitId, setEditUnitId] = useState(""); const [editQuantity, setEditQuantity] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);

  const token = useRef<string | null>(null);
  const mutation = async <T,>(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown, key?: string): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      token.current ??= (await csrf()).csrfToken;
      const headers: Record<string,string> = { "X-CSRF-Token": token.current };
      if (actor && key) {
        headers["X-Cart-Actor"] = actor;
        headers["X-Cart-Operation"] = key;
      }
      if (body !== undefined) headers["Content-Type"] = "application/json";
      try {
        return await api<T>(path, { method, headers, signal: AbortSignal.timeout(75000),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      } catch (error) {
        if (snapshot && (error as ApiError).status === 403) endSession();
        if (attempt || (error as ApiError).status !== 401 || (error as Error).message !== "CSRF validation failed.") throw error;
        token.current = null;
      }
    }
  };
  const localCart = !!snapshot || !!cached;
  const readable = online || !!cached;
  const sync = useCartSync(actor, online, mutation, localCart);
  useEffect(() => {
    if (sync.submitted) {
      setPreview(sync.submitted);
      setCartOpen(true);
    }
  }, [sync.submitted]);
  const { request, failure, pending } = sync;
  const compact = useMediaQuery("(max-width:1199.95px)", { noSsr: true });
  const [correcting, setCorrecting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const branchList = usePageData<Branch[]>("master", snapshot ? null : "/api/v1/requisition/branches", 0, readable);
  const branches = snapshot ? [snapshot.branch] : branchList.data ?? [];
  useEffect(() => {
    const data = snapshot ? [snapshot.branch] : branchList.data;
    if (!data || pending || data.some(branch => branch.id === branchId)) return;
    const next = data.length === 1 ? data[0]! : null;
    setBranchId(next?.id ?? "");
    sync.restore(next, snapshot?.draft ?? null);
  }, [branchList.data, branchId, pending, snapshot]);
  const categoryList = usePageData<BranchPos>("catalog", !snapshot && branchId
    ? `/api/v1/requisition/branches/${branchId}/categories?view=pos` : null, 0, readable);
  const pos = snapshot?.pos ?? categoryList.data;
  const categories = pos?.categories ?? [];
  const popularCount = pos?.popularCount ?? 0;
  useEffect(() => {
    if (!pos || categoryId === "all" || (categoryId === "popular" && popularCount)) return;
    if (!pos.categories?.some(row => row.id === categoryId)) setCategoryId("all");
  }, [pos, categoryId, popularCount]);

  const delayed = useSearchTerm(snapshot ? "" : search);
  const term = snapshot ? normalizeSearch(search) : delayed;
  const locale = resolveLocale(i18n.language);
  const params = new URLSearchParams({ pageSize: String(POS_PAGE_SIZE), locale });
  if (term) params.set("search", term);
  if (categoryId === "popular") params.set("popular", "1");
  const categoryPath = categoryId === "all" || categoryId === "popular" ? "" : "/categories/" + categoryId;
  const [catalogPage, setCatalogPage] = usePage(JSON.stringify([branchId, categoryId, term, locale, pos?.revision]));
  params.set("page", String(catalogPage));
  const catalog = usePageData<CatalogPage>("catalog", !snapshot && branchId && pos && activeTab === "catalog"
    ? "/api/v1/requisition/branches/" + branchId + categoryPath + "/items?" + params : null, pos?.revision, readable);
  const items = useMemo(() => snapshot ? localPage(snapshot, categoryId, term, locale, catalogPage, POS_PAGE_SIZE)
    : catalog.data, [snapshot, categoryId, term, locale, catalogPage, catalog.data]);
  useEffect(() => {
    if (snapshot && !online) setActiveTab("catalog");
  }, [snapshot, online]);
  useEffect(() => {
    if (items && catalogPage > 1 && !items.data.length) {
      setCatalogPage(Math.max(1, Math.ceil(items.total / POS_PAGE_SIZE)));
    }
  }, [items, catalogPage]);

  const changeBranch = (next: string) => {
    setBranchId(next);
    setCategoryId("all");
    sync.restore(branches.find(b => b.id === next) ?? null);
    setSearch("");
  };
  const [historySearch, setHistorySearch] = useState("");
  const historyTerm = useSearchTerm(historySearch);
  const [historyPage, setHistoryPage] = usePage(historyTerm);
  const historyList = usePageData<RequestList>("requests", readable && activeTab === "history"
    ? `/api/v1/requisitions?page=${historyPage}&pageSize=${PAGE_SIZE}${historyTerm ? "&search="+encodeURIComponent(historyTerm) : ""}` : null);
  const history = historyList.data ?? null;
  const openHistory = async (id: string) => {
    if (busy || !readable) return;
    setBusy(true);
    setError(null);
    try {
      const detail = await api<RequestDetail>(`/api/v1/requisitions/${id}`);
      if (isEditable(detail)) {
        if (detail.branch.id !== branchId) changeBranch(detail.branch.id);
        sync.restore(detail.branch, detail);
      } else {
        setPreview(detail);
        if (request?.id === detail.id) sync.restore(detail.branch);
      }
      setCartOpen(true);
    } catch (caught) {
      setError(message(caught, t("requisitionLoadFailed")));
    } finally {
      setBusy(false);
    }
  };
  const unitsFor = (id: string) => api<ItemUnit[]>("/api/v1/requisition/branch-items/" + id + "/units");
  const choose = async (item: CatalogItem) => {
    if (!branchId || busy || hardFailure || (!online && !item.units)) return;
    setError(null);
    try {
      // Fallback for catalog responses from a previous server release.
      if (!item.units) setBusy(true);
      const available = item.units ?? await unitsFor(item.branchItemId);
      const unit = available.find(entry => entry.isBaseUnit) ?? available[0];
      if (!unit) { setError(t("requisitionLoadFailed")); return; }
      setSelection(item);
      setUnits(available);
      setUnitId(unit.id);
      setQuantity("1");
    } catch (caught) {
      setError(message(caught, t("requisitionLoadFailed")));
    } finally { setBusy(false); }
  };
  const addLine = () => {
    const unit = units.find(u => u.id === unitId);
    if (!selection || !selectedBranch || !unit || busy || !validQuantity(quantity)) return;
    const { branchItemId, nameAr, nameEn, nameUr, sku } = selection;
    const line: RequestLine = { id: crypto.randomUUID(), branchItemId, itemId: "", sku,
      item: { nameAr, nameEn, nameUr }, unit, units, itemUnitId: unit.id,
      requestedQuantity: quantity, lineStatus: "active", addedAfterFirstSubmission: false };
    if (sync.enqueue(selectedBranch, "add", line)) {
      setSelection(null);
      setError(null);
    }
  };
  const removeLine = (line: RequestLine) => {
    if (request && !busy) sync.enqueue(request.branch, "remove", line);
  };
  const beginEditLine = async (line: RequestLine) => {
    if (!request || busy || hardFailure) return;
    setError(null);
    try {
      const local = line.units ?? (snapshot?.items ?? items?.data)?.find(i => i.branchItemId === line.branchItemId)?.units;
      if (!local) setBusy(true);
      setEditUnits(local ?? await unitsFor(line.branchItemId));
      setEditUnitId(line.itemUnitId);
      setEditQuantity(line.requestedQuantity);
      setEditingLine(line);
    } catch (caught) { setError(message(caught, t("requisitionLoadFailed"))); }
    finally { setBusy(false); }
  };
  const saveLineEdit = () => {
    const unit = editUnits.find(u => u.id === editUnitId);
    if (!request || !editingLine || !unit || busy || !validQuantity(editQuantity)) return;
    if (correcting) {
      sync.correct(editQuantity, unit);
      setCorrecting(false);
      setEditingLine(null);
      return;
    }
    if (sync.enqueue(request.branch, "edit", { ...editingLine, unit, units: editUnits,
      itemUnitId: unit.id, requestedQuantity: editQuantity })) setEditingLine(null);
  };
  const submit = async () => {
    if (!request || !isEditable(request) || busy || hardFailure) return;
    if (localCart) {
      const saved = sync.queueSubmit();
      if (saved && (!online || sync.transient)) {
        setCartOpen(false);
        setError(null);
      }
      setConfirmOpen(false);
      return;
    }
    if (!online || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const endpoint = request.status === "returned" ? "resubmit" : "submit";
      const submitted = await mutation<RequestDetail>(`/api/v1/requisitions/${request.id}/${endpoint}`, "POST", { expectedRowVersion: request.rowVersion });
      setPreview(submitted);
      sync.restore(request.branch);
    } catch (caught) {
      setError(message(caught, t("requisitionSubmitFailed")));
    } finally {
      setConfirmOpen(false);
      setBusy(false);
    }
  };
  const displayedRequest = preview ?? request;
  const activeLines = request?.items.filter((line) => line.lineStatus === "active") ?? [];
  const cartIds = new Set(request && isEditable(request) && request.branch.id === branchId ? activeLines.map(line => line.branchItemId) : []);
  const singleBranch = branches.length === 1;
  const selectedBranch = branches.find((branch) => branch.id === branchId) ?? null;
  const banner = <PosBanner name={selectedBranch ? branchName(selectedBranch, i18n.language) : ""} logo={pos?.logoDataUrl} />;
  const hardFailure = sync.submitting || (!!failure && !sync.transient);
  const blocked = !!pending || !!failure;
  const waitingToSubmit = sync.submitting && (!online || sync.transient) && (!failure || sync.transient);
  const status = waitingToSubmit ? "submitWaiting" : localCart ? (failure && !sync.transient ? "cartSyncFailed" : !pending ? "cartSynced"
    : !online || sync.transient ? "cartLocal" : "cartSaving") : failure ? "cartSyncFailed" : pending ? online ? "cartSaving" : "cartWaiting" : "cartSaved";
  const indicator = (snapshot || request || failure) && <Chip size="small" role="status" variant="outlined"
    color={status === "cartSyncFailed" ? "error" : pending ? "warning" : "success"} label={t(status)} />;
  const queued = sync.submitting && (!failure || sync.transient) && (
    <Alert severity="info">{t(waitingToSubmit ? "submitSavedLocally" : "queuedSubmit")}</Alert>
  );
  const syncError = failure && <Alert severity="error" sx={{ mb: 1 }}>
    {sync.failedLine && <strong>{localized(sync.failedLine.item, i18n.language)} · {sync.failedLine.requestedQuantity} </strong>}
    {failure.status === 409 ? t("cartConflict") : failure.status === -1 ? t("cartStorage") :
      failure.status === -2 ? t("cartOtherTab") : sync.transient ? t("cartNetwork") : failure.message}
    <Box>
      {failure.status < 0 ? <Button onClick={() => window.location.reload()}>{t("refresh")}</Button> :
        <Button disabled={!online || busy} onClick={sync.retryNow}>{t("cartRetry")}</Button>}
      {sync.canCorrect && sync.failedLine?.units && <Button disabled={!online || busy} onClick={() => {
        const line = sync.failedLine!;
        setCorrecting(true);
        setEditQuantity(line.requestedQuantity);
        setEditUnitId(line.itemUnitId);
        setEditUnits(line.units!);
        setEditingLine(line);
      }}>{t("editRecord", { name: localized(sync.failedLine.item, i18n.language) })}</Button>}
      {[400,409,404,422].includes(failure.status) && <Button disabled={!online || busy} onClick={() => setDiscardOpen(true)}>{t("cartRevert")}</Button>}
    </Box>
  </Alert>;
  const discard = async () => {
    setBusy(true);
    try {
      await sync.discard(id => api<RequestDetail>("/api/v1/requisitions/" + id));
      setCartOpen(false);
      setSelection(null);
      setEditingLine(null);
      setError(null);
    } catch (caught) { setError(message(caught, t("requisitionLoadFailed"))); }
    finally { setDiscardOpen(false); setBusy(false); }
  };
  const mobile = useMediaQuery("(max-width:760px)", { noSsr: true });
  const laptop = useMediaQuery("(min-width:1200px) and (max-height:940px)", { noSsr: true });
  const content = useRef<HTMLDivElement>(null);
  const scrollToCatalog = () => content.current?.scrollIntoView?.({ block: "start" });
  const filters = activeTab === "catalog" && branchId && pos && (
    <PosCategories key={branchId} mobile={mobile} categories={categories} popularCount={popularCount}
      value={categoryId} onSelect={id => {
        setSearch("");
        setCategoryId(id);
        setCatalogPage(1);
        scrollToCatalog();
      }} />
  );
  const categoryNames = new Map(categories.map(c => [c.id, localized(c, i18n.language)]));
  const groups = categoryId === "all" && !term
    ? [...new Set(items?.data.map(item => item.categoryId))].filter(id => categoryNames.has(id))
    : [];

  return (
    <Box className={sidebarTarget !== undefined ? "pos-branch-workspace" : undefined}>
      {sidebarTarget === undefined ? activeTab === "catalog" && banner :
        sidebarTarget && createPortal(<div className="pos-sidebar-brand">{banner}{snapshot && indicator}</div>, sidebarTarget)}
      <div className="pos-layout">
        {!mobile && filters}
        <div className="pos-content" ref={content}>
          <div className="pos-tools">
            <Typography component="h1" sx={{ fontWeight: 900 }} variant="h6">{t("requisitions")}</Typography>
            <Button variant="outlined" disabled={busy || blocked || (!!snapshot && !online)} onClick={() => setActiveTab(activeTab === "catalog" ? "history" : "catalog")} startIcon={<ReceiptLongOutlinedIcon />}>
              {activeTab === "catalog" ? t("myRequests") : t("catalog")}
            </Button>
            {!cartOpen && (!snapshot || compact || !sidebarTarget) && indicator}
            <Badge badgeContent={activeLines.length} color="secondary">
              <Button disabled={!request || busy} onClick={() => setCartOpen(true)} startIcon={<ShoppingCartOutlinedIcon />} variant="contained">{t("cart")}</Button>
            </Badge>
          </div>
          {!cartOpen && !selection && !editingLine && syncError}
          {!cartOpen && queued}
          {sync.storageWarning && <Alert severity="warning">{t("cartStorage")}</Alert>}
          {!online && !cached && !waitingToSubmit && <Alert severity="warning" sx={{ mb: 2 }}>{t(snapshot ? "localMode" : "requisitionOffline")}</Alert>}
          {error && !cartOpen && !selection && <Alert onClose={() => setError(null)} severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          {(historyList.error || catalog.error || branchList.error || categoryList.error) && <Alert severity="error">{t("requisitionLoadFailed")}</Alert>}
          {activeTab === "history" ? <>
            <TextField fullWidth sx={{mt:1,mb:2}} label={t("search")} value={historySearch} onChange={e=>setHistorySearch(e.target.value)} />
            <RequestHistory history={history} language={i18n.language} loading={historyList.loading} onOpen={openHistory} t={t} /><PageNav total={history?.total ?? 0} page={historyPage} onChange={setHistoryPage} /></> : <>
            <Box sx={{ display: "grid", gap: 1.5, pt: 1, gridTemplateColumns: { sm: singleBranch ? "1fr" : "minmax(0, 2fr) minmax(0, 3fr)" } }}>
                {!singleBranch && (
                  <FormControl size={laptop ? "small" : "medium"}>
                    <InputLabel id="requisition-branch">{t("branch")}</InputLabel>
                    <Select
                      label={t("branch")}
                      labelId="requisition-branch"
                      disabled={busy || !readable || blocked}
                      onChange={(event) => changeBranch(event.target.value)}
                      value={branchId}
                    >
                      <MenuItem value="">{t("selectBranch")}</MenuItem>
                      {branches.map((branch) => (
                        <MenuItem key={branch.id} value={branch.id}>
                          {branch.code} · {branchName(branch, i18n.language)}
                        </MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                )}
                <TextField size={laptop ? "small" : "medium"}
                  disabled={!branchId || (!localCart && !online)} label={t("searchCatalog")} type="text"
                  slotProps={{ input: { endAdornment: <InputAdornment position="end"><SearchIcon /></InputAdornment> }, htmlInput: { maxLength: 160 } }}
                  onChange={event => { setCategoryId("all"); setSearch(event.target.value); }}
                  value={search}
                />
            </Box>
            {branchList.loading ? <PageProgress /> : !branchId ? (
              <SectionCard><EmptyState title={t("selectBranch")} message={t("selectBranchHint")} /></SectionCard>
            ) : <>
              {categoryList.loading ? <PageProgress /> : mobile && filters}
              <div className="pos-results">
                <div className="pos-headings">
                  <Typography component="h2" sx={{ fontWeight: 800 }} className={groups.length ? "pos-sr-only" : undefined}>
                    {term ? t("posMatches") : categoryId === "popular" ? t("posPopular") :
                      categoryId === "all" ? t("items") : categoryNames.get(categoryId)}
                  </Typography>
                  {groups.map(id => <h3 key={id} className="pos-group-title">{categoryNames.get(id)}</h3>)}
                </div>
                {items && <Typography color="text.secondary" variant="body2">{t("records", { count: items.total })}</Typography>}
              </div>
              {!pos ? null : catalog.loading ? <PageProgress /> : !items?.data.length ? (
                !catalog.error && (online || snapshot) && <SectionCard><EmptyState title={t("catalogEmpty")} message={t("catalogEmptyHint")} /></SectionCard>
              ) : <>
                <div className="pos-grid">
                  {items.data.map(item => {
                    const inCart = cartIds.has(item.branchItemId);
                    return <Card key={item.branchItemId} variant="outlined" className="pos-card" data-selected={inCart}>
                      <CardActionArea disabled={(!online && !item.units) || busy || hardFailure} onClick={() => void choose(item)} className="pos-product">
                        <div className="pos-photo">
                          <CatalogImage item={item} key={item.imageUrl} />
                          {inCart && <span>{t("posInCart")}</span>}
                        </div>
                        {groups.length > 1 && <span className="pos-item-category">{categoryNames.get(item.categoryId)}</span>}
                        <strong>{localized(item, i18n.language)}</strong>
                        <span className="pos-sku" dir="ltr">{item.sku}</span>
                        <span className="pos-unit">
                          <span>{item.baseUnit && localized(item.baseUnit, i18n.language)}</span>
                          <AddIcon aria-hidden="true" />
                        </span>
                      </CardActionArea>
                    </Card>;
                  })}
                </div>
                <PageNav total={items.total} size={POS_PAGE_SIZE} page={catalogPage}
                  onChange={next => { setCatalogPage(next); scrollToCatalog(); }} />
              </>}
            </>}
          </>}
        </div>
      </div>
      {selection && <QuantityDialog error={error} syncError={syncError} busy={busy || hardFailure} item={selection} language={i18n.language} onClose={() => { setError(null); setSelection(null); }} onSave={() => void addLine()} quantity={quantity} setQuantity={setQuantity} setUnitId={setUnitId} t={t} unitId={unitId} units={units} />}
      {cartOpen && displayedRequest && <CartDialog submissionQueued={sync.submitting} error={error} local={localCart} blocked={localCart ? hardFailure : blocked} syncNotice={<>{indicator}{queued}{syncError}</>} busy={busy || hardFailure} language={i18n.language} online={online} onClose={() => { setError(null); setCartOpen(false); setPreview(null); }} onEdit={(line) => void beginEditLine(line)} onRemove={(line) => void removeLine(line)} onSubmit={() => setConfirmOpen(true)} request={snapshot ? { ...displayedRequest, items: displayedRequest.items.map(line => ({ ...line,
        units: line.units ?? snapshot.items.find(item => item.branchItemId === line.branchItemId)?.units })) } : displayedRequest} t={t} />}
      {editingLine && <CartLineEditDialog error={correcting ? failure?.message ?? null : error} syncError={!correcting && syncError} busy={busy || (hardFailure && !correcting)} language={i18n.language} line={editingLine} onClose={() => { setError(null); setCorrecting(false); setEditingLine(null); }} onSave={() => void saveLineEdit()} quantity={editQuantity} setQuantity={setEditQuantity} setUnitId={setEditUnitId} t={t} unitId={editUnitId} units={editUnits} />}
      {discardOpen && <Dialog open onClose={busy ? undefined : () => setDiscardOpen(false)}>
        <DialogTitle>{t("cartRevert")}</DialogTitle>
        <DialogContent>{t("cartRevertNotice", { count: pending })}</DialogContent>
        <DialogActions><Button disabled={busy} onClick={() => setDiscardOpen(false)}>{t("cancel")}</Button>
          <Button color="warning" disabled={busy} onClick={() => void discard()}>{t("cartRevert")}</Button></DialogActions>
      </Dialog>}
      {confirmOpen && <Dialog fullWidth maxWidth="xs" onClose={busy ? undefined : () => setConfirmOpen(false)} open>
        <DialogTitle>{t(request?.status === "returned" ? "confirmResubmit" : "confirmSubmit")}</DialogTitle>
        <DialogContent><Typography>{t(localCart && (!online || pending) ? "queuedNotice" : "submitNotice")}</Typography></DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => setConfirmOpen(false)}>{t("cancel")}</Button>
          <BusyButton busy={busy} onClick={() => void submit()} variant="contained">
            {t(request?.status === "returned" ? "resubmit" : "submit")}
          </BusyButton>
        </DialogActions>
      </Dialog>}
    </Box>
  );
}

function CatalogImage({ item }: { item: CatalogItem }) {
  const [workerFailed, setWorkerFailed] = useState(false);
  const [remoteFailed, setRemoteFailed] = useState(false);
  const [blobFailed, setBlobFailed] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string>();
  const local = item.localImage;
  const remote = item.imageUrl !== local ? item.imageUrl : null;
  const controlled = !!navigator.serviceWorker?.controller;
  const direct = !!local && (!controlled || workerFailed) && !blobFailed;
  useEffect(() => {
    if (!local || !direct) return;
    let disposed = false;
    let url: string | undefined;
    void localPhotoBlob(local).then(blob => {
      if (!disposed && blob) {
        url = URL.createObjectURL(blob);
        setBlobUrl(url);
      }
    }).catch(() => undefined);
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [local, direct]);
  const src = controlled && local && !workerFailed ? local :
    direct && blobUrl ? blobUrl : remoteFailed ? null : remote;
  if (!src) {
    return (
      <Box sx={{ alignItems: "center", bgcolor: "action.hover", display: "flex", height: "100%", justifyContent: "center", width: "100%" }}>
        <CategoryOutlinedIcon color="disabled" sx={{ fontSize: 64 }} />
      </Box>
    );
  }
  return (
    <Box
      alt=""
      component="img"
      loading="lazy"
      onError={() => {
        if (src === local) setWorkerFailed(true);
        else if (src === blobUrl) setBlobFailed(true);
        else setRemoteFailed(true);
      }}
      src={src}
      sx={{ display: "block", height: "100%", objectFit: "contain", width: "100%" }}
    />
  );
}

function validQuantity(value: string) {
  return /^\d+(\.\d{1,6})?$/.test(value) && Number(value) > 0 && Number(value) < 1e12;
}

function QuantityDialog({ syncError, error, item, units, unitId, setUnitId, quantity, setQuantity, busy, language, onClose, onSave, t }: { syncError: React.ReactNode; error: string | null; item: CatalogItem; units: ItemUnit[]; unitId: string; setUnitId: (value: string) => void; quantity: string; setQuantity: (value: string) => void; busy: boolean; language: string; onClose: () => void; onSave: () => void; t: (key: string, values?: Record<string, unknown>) => string }) {
  const invalid = !validQuantity(quantity);
  return <Dialog transitionDuration={0} fullWidth maxWidth="xs" onClose={onClose} open><DialogTitle>{t("chooseQuantityUnit")}</DialogTitle><DialogContent>{syncError}{error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}<Box sx={{ display: "grid", gap: 2, pt: 1 }}><Typography sx={{ fontWeight: 800 }}>{localized(item, language)}</Typography><TextField autoFocus onFocus={e => e.target.select()} slotProps={{ htmlInput: { inputMode: "decimal" } }} label={t("quantity")} onChange={(event) => setQuantity(event.target.value)} required type="number" value={quantity} error={invalid} helperText={invalid ? t("invalidRequestQuantity") : undefined} />{units.length === 1 && units[0]?.id === unitId ? <Typography>{t("unit")} · {localized(units[0], language)}</Typography> : <FormControl><InputLabel id="request-unit">{t("unit")}</InputLabel><Select label={t("unit")} labelId="request-unit" onChange={(event) => setUnitId(event.target.value)} value={unitId}>{units.map((unit) => <MenuItem key={unit.id} value={unit.id}>{unit.code} · {localized({ nameAr: unit.nameAr, nameEn: unit.nameEn }, language)}</MenuItem>)}</Select></FormControl>}</Box></DialogContent><DialogActions><Button onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={!unitId || invalid} onClick={onSave} startIcon={<AddShoppingCartOutlinedIcon />} variant="contained">{t("addToCart")}</BusyButton></DialogActions></Dialog>;
}

function CartLineEditDialog({ syncError, error, line, units, unitId, setUnitId, quantity, setQuantity, busy, language, onClose, onSave, t }: { syncError: React.ReactNode; error: string | null; line: RequestLine; units: ItemUnit[]; unitId: string; setUnitId: (value: string) => void; quantity: string; setQuantity: (value: string) => void; busy: boolean; language: string; onClose: () => void; onSave: () => void; t: (key: string, values?: Record<string, unknown>) => string }) {
  const invalid = !validQuantity(quantity);
  return <Dialog transitionDuration={0} fullWidth maxWidth="xs" onClose={onClose} open><DialogTitle>{t("editRecord", { name: localized(line.item, language) })}</DialogTitle><DialogContent>{syncError}{error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}<Box sx={{ display: "grid", gap: 2, pt: 1 }}><Typography sx={{ fontWeight: 800 }}>{localized(line.item, language)}</Typography><TextField autoFocus onFocus={e => e.target.select()} slotProps={{ htmlInput: { inputMode: "decimal" } }} label={t("quantity")} onChange={(event) => setQuantity(event.target.value)} required type="number" value={quantity} error={invalid} helperText={invalid ? t("invalidRequestQuantity") : undefined} />{units.length === 1 && units[0]?.id === unitId ? <Typography>{t("unit")} · {localized(units[0], language)}</Typography> : <FormControl><InputLabel id="cart-edit-unit">{t("unit")}</InputLabel><Select label={t("unit")} labelId="cart-edit-unit" onChange={(event) => setUnitId(event.target.value)} value={unitId}>{units.map((unit) => <MenuItem key={unit.id} value={unit.id}>{unit.code} · {localized({ nameAr: unit.nameAr, nameEn: unit.nameEn }, language)}</MenuItem>)}</Select></FormControl>}</Box></DialogContent><DialogActions><Button onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={!unitId || invalid} onClick={onSave} variant="contained">{t("save")}</BusyButton></DialogActions></Dialog>;
}

function CartDialog({ submissionQueued, local, blocked, syncNotice, error, request, busy, online, onClose, onEdit, onRemove, onSubmit, language, t }: { submissionQueued: boolean; local: boolean; blocked: boolean; syncNotice: React.ReactNode; error: string | null; request: RequestDetail; busy: boolean; online: boolean; onClose: () => void; onEdit: (line: RequestLine) => void; onRemove: (line: RequestLine) => void; onSubmit: () => void; language: string; t: (key: string, values?: Record<string, unknown>) => string }) {
  const active = request.items.filter((line) => line.lineStatus === "active"); const editable = isEditable(request) && !submissionQueued; const statusKey = request.status === "ready" ? "request_ready" : request.status;
  return <Dialog fullScreen={false} fullWidth maxWidth="md" onClose={onClose} open><DialogTitle>{t(editable ? "cartReview" : "requestNumber")}{request.requestNumber && " · " + request.requestNumber}</DialogTitle><DialogContent>
    {isEditable(request) && syncNotice}
    {request.decisionReason && (request.status === "returned" || request.status === "rejected") && (
      <Alert severity={request.status === "returned" ? "warning" : "error"} sx={{ mb: 2, overflowWrap: "anywhere" }}>
        <strong>{t(request.status === "returned" ? "returnReason" : "rejectionReason")}</strong>
        <div dir="auto">{request.decisionReason}</div>
      </Alert>
    )}
    {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}{!online && !submissionQueued && <Alert severity="warning" sx={{ mb: 2 }}>{t(local ? "localMode" : "requisitionOffline")}</Alert>}{!active.length ? <EmptyState title={t("cartEmpty")} message={t("cartEmptyHint")} /> : <DataGrid component={Paper} variant="outlined"><Table size="small"><TableHead><TableRow><TableCell>{t("item")}</TableCell><TableCell>{t("unit")}</TableCell><TableCell>{t("quantity")}</TableCell><TableCell>{t("status")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{active.map((line) => <TableRow key={line.id}><TableCell>{localized(line.item, language)}<Typography color="text.secondary" variant="caption" sx={{ display: "block" }}>{line.sku}</Typography></TableCell><TableCell>{localized({ nameAr: line.unit.nameAr, nameEn: line.unit.nameEn }, language)}</TableCell><TableCell>{line.requestedQuantity}</TableCell><TableCell><Chip label={t(statusKey)} size="small" /></TableCell><TableCell align="right">{editable && <Box sx={{ display: "inline-flex", flexWrap: "wrap", gap: 0.5, justifyContent: "flex-end" }}><Button disabled={busy || (!online && !line.units)} onClick={() => onEdit(line)} size="small">{t("editRecord", { name: localized(line.item, language) })}</Button><Button color="warning" disabled={busy} onClick={() => onRemove(line)} size="small">{t("remove")}</Button></Box>}</TableCell></TableRow>)}</TableBody></Table></DataGrid>}</DialogContent><DialogActions><Button onClick={onClose}>{t("close")}</Button>{editable && <BusyButton busy={busy && !blocked} disabled={blocked || !active.length || (!local && !online)} onClick={onSubmit} variant="contained">{t(request.status === "returned" ? "resubmit" : "submit")}</BusyButton>}</DialogActions></Dialog>;
}

function RequestHistory({ history, loading, onOpen, language, t }: { history: RequestList | null; loading: boolean; onOpen: (id: string) => void; language: string; t: (key: string, values?: Record<string, unknown>) => string }) {
  if (loading && !history) return <LoadingState title={t("loadingTitle")} message={t("requisitionLoading")} />;
  if (!history?.data.length) return <SectionCard><EmptyState title={t("requestsEmpty")} message={t("requestsEmptyHint")} /></SectionCard>;
  return <SectionCard title={t("myRequests")}><DataGrid component={Paper} variant="outlined"><Table size="small"><TableHead><TableRow><TableCell>{t("requestNumber")}</TableCell><TableCell>{t("branch")}</TableCell><TableCell>{t("status")}</TableCell><TableCell>{t("cart")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{history.data.map((entry) => <TableRow key={entry.id}><TableCell>{entry.requestNumber}</TableCell><TableCell>{branchName(entry.branch, language)}</TableCell><TableCell><Chip label={t(entry.status === "ready" ? "request_ready" : entry.status)} size="small" /></TableCell><TableCell>{entry.activeLineCount}</TableCell><TableCell align="right"><Button onClick={() => onOpen(entry.id)} size="small">{t("open")}</Button></TableCell></TableRow>)}</TableBody></Table></DataGrid></SectionCard>;
}
