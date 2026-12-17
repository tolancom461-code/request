import { branchName, type BranchNames } from "../branch-name";
import { PosBanner, PosCategories, type BranchPos } from "./pos";
import SearchIcon from "@mui/icons-material/Search";
import AddIcon from "@mui/icons-material/Add";
import { PAGE_SIZE, PageNav, PageProgress, invalidatePages, useSearchTerm, usePage, usePageData } from "../data-pages";
import { DataGrid } from "./data-grid";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyApiAccess } from "../session-events";
import { Alert, Badge, Box, Button, Card, CardActionArea, InputAdornment, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Paper, Select, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import AddShoppingCartOutlinedIcon from "@mui/icons-material/AddShoppingCartOutlined";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import ShoppingCartOutlinedIcon from "@mui/icons-material/ShoppingCartOutlined";
import { BusyButton, EmptyState, LoadingState, SectionCard } from "./foundation";

type ApiError = Error & { status?: number };
type Branch = BranchNames & { id: string; code: string };
type CatalogItem = { branchItemId: string; sku: string; barcode: string | null; imageAvailable: boolean; imageUrl: string | null; categoryId: string; nameAr: string; nameEn: string; nameUr: string; baseUnit: { code: string; nameAr: string; nameEn: string } | null };
type CatalogPage = { page: number; pageSize: number; total: number; data: CatalogItem[] };
type ItemUnit = { id: string; code: string; nameAr: string; nameEn: string; isBaseUnit: boolean };
type RequestLine = { id: string; branchItemId: string; itemId: string; itemUnitId: string; item: { nameAr: string; nameEn: string; nameUr: string }; sku: string; unit: { code: string; nameAr: string; nameEn: string }; requestedQuantity: string; lineStatus: "active" | "excluded"; addedAfterFirstSubmission: boolean };
type RequestDetail = { id: string; decisionReason?: string | null; requestNumber: string; branch: Branch; status: "draft" | "returned" | "pending_approval" | "ready" | "approved" | "rejected" | "cancelled" | "sent_to_warehouse" | "preparing" | "dispatched" | "completed"; rowVersion: number; submittedAt: string | null; items: RequestLine[] };
type RequestList = { page: number; pageSize: number; total: number; data: Array<{ id: string; requestNumber: string; branch: Branch; status: RequestDetail["status"]; submittedAt: string | null; activeLineCount: number; rowVersion: number }> };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  const payload = await response.json().catch(() => null) as { message?: string } | T | null;
  notifyApiAccess(response.status, payload, init?.method);
  if (!response.ok) { const error = new Error(typeof payload === "object" && payload && "message" in payload ? String(payload.message) : `HTTP ${response.status}`) as ApiError; error.status = response.status; throw error; }
  if (init?.method && init.method !== "GET") void invalidatePages("requests", "queue", "reports");
  return payload as T;
}
async function csrf() { return api<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store" }); }
async function mutation<T>(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<T> {
  const token = await csrf();
  const headers: Record<string, string> = { "X-CSRF-Token": token.csrfToken };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return api<T>(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function isEditable(request: RequestDetail) {
  return request.status === "draft" || request.status === "returned";
}
const message = (caught: unknown, fallback: string) => caught instanceof Error ? caught.message : fallback;

function localized(value: { nameAr: string; nameEn: string; nameUr?: string | null }, language: string) {
  return language.startsWith("ur") ? value.nameUr || value.nameEn || value.nameAr : language.startsWith("en") ? value.nameEn || value.nameAr : value.nameAr;
}

export function RequisitionPage({ online }: { online: boolean }) {
  const { i18n, t } = useTranslation();
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("all");
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<RequestDetail | null>(null);
  const [request, setRequest] = useState<RequestDetail | null>(null);  const [activeTab, setActiveTab] = useState<"catalog" | "history">("catalog"); const [selection, setSelection] = useState<CatalogItem | null>(null); const [units, setUnits] = useState<ItemUnit[]>([]); const [unitId, setUnitId] = useState(""); const [quantity, setQuantity] = useState("1"); const [cartOpen, setCartOpen] = useState(false); const [confirmOpen, setConfirmOpen] = useState(false); const [editingLine, setEditingLine] = useState<RequestLine | null>(null); const [editUnits, setEditUnits] = useState<ItemUnit[]>([]); const [editUnitId, setEditUnitId] = useState(""); const [editQuantity, setEditQuantity] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);

  const branchList = usePageData<Branch[]>("master", online ? "/api/v1/requisition/branches" : null);
  const branches = branchList.data ?? [];
  useEffect(() => {
    const data = branchList.data;
    if (!data) return;
    setBranchId(current => data.some(branch => branch.id === current) ? current : (data.length === 1 ? data[0]!.id : ""));
  }, [branchList.data]);
  const categoryList = usePageData<BranchPos>("catalog", branchId && online
    ? `/api/v1/requisition/branches/${branchId}/categories?view=pos` : null);
  const pos = categoryList.data;
  const categories = pos?.categories ?? [];
  const popularCount = pos?.popularCount ?? 0;
  useEffect(() => {
    if (!pos || categoryId === "all" || (categoryId === "popular" && popularCount)) return;
    if (!pos.categories?.some(row => row.id === categoryId)) setCategoryId("all");
  }, [pos, categoryId, popularCount]);

  const term = useSearchTerm(search);
  const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
  if (term) params.set("search", term);
  if (categoryId === "popular") params.set("popular", "1");
  const categoryPath = categoryId === "all" || categoryId === "popular" ? "" : "/categories/" + categoryId;
  const [catalogPage, setCatalogPage] = usePage(JSON.stringify([branchId, categoryId, term]));
  params.set("page", String(catalogPage));
  const catalog = usePageData<CatalogPage>("catalog", online && branchId && activeTab === "catalog"
    ? "/api/v1/requisition/branches/" + branchId + categoryPath + "/items?" + params : null);
  const items = catalog.data;
  useEffect(() => {
    if (items && catalogPage > 1 && !items.data.length) {
      setCatalogPage(Math.max(1, Math.ceil(items.total / PAGE_SIZE)));
    }
  }, [items, catalogPage]);

  const changeBranch = (next: string) => {
    setBranchId(next);
    setCategoryId("all");
    setRequest(null);
    setSearch("");
  };
  const [historySearch, setHistorySearch] = useState("");
  const historyTerm = useSearchTerm(historySearch);
  const [historyPage, setHistoryPage] = usePage(historyTerm);
  const historyList = usePageData<RequestList>("requests", online && activeTab === "history"
    ? `/api/v1/requisitions?page=${historyPage}&pageSize=${PAGE_SIZE}${historyTerm ? "&search="+encodeURIComponent(historyTerm) : ""}` : null);
  const history = historyList.data ?? null;
  const openHistory = async (id: string) => {
    if (busy || !online) return;
    setBusy(true);
    setError(null);
    try {
      const detail = await api<RequestDetail>(`/api/v1/requisitions/${id}`);
      if (isEditable(detail)) {
        if (detail.branch.id !== branchId) changeBranch(detail.branch.id);
        setRequest(detail);
      } else {
        setPreview(detail);
        if (request?.id === detail.id) setRequest(null);
      }
      setCartOpen(true);
    } catch (caught) {
      setError(message(caught, t("requisitionLoadFailed")));
    } finally {
      setBusy(false);
    }
  };
  const choose = async (item: CatalogItem) => {
    if (!online || !branchId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const available = await api<ItemUnit[]>(`/api/v1/requisition/branch-items/${item.branchItemId}/units`);
      const unit = available.find(entry => entry.isBaseUnit) ?? available[0];
      if (!unit) { setError(t("requisitionLoadFailed")); return; }
      setSelection(item);
      setUnits(available);
      setUnitId(unit.id);
      setQuantity("1");
    } catch (caught) {
      setError(message(caught, t("requisitionLoadFailed")));
    } finally {
      setBusy(false);
    }
  };
  const addLine = async () => {
    if (!selection || !branchId || !unitId || !online || busy || !validQuantity(quantity)) return;
    const line = { branchItemId: selection.branchItemId, itemUnitId: unitId, requestedQuantity: quantity };
    setBusy(true);
    setError(null);
    try {
      let draft = request;
      if (!draft || !isEditable(draft) || draft.branch.id !== branchId) {
        const result = await mutation<RequestDetail & { firstLineSaved?: boolean }>(
          "/api/v1/requisitions", "POST", { branchId, firstLine: line },
        );
        setRequest(result);
        if (result.firstLineSaved) {
          setSelection(null);
          return;
        }
        draft = result;
      }
      const endpoint = draft.status === "returned" ? "returned-items" : "items";
      const saved = await mutation<RequestDetail>(`/api/v1/requisitions/${draft.id}/${endpoint}`, "POST", {
        ...line, expectedRowVersion: draft.rowVersion,
      });
      setRequest(saved);
      setSelection(null);
    } catch (caught) {
      setError(message(caught, t("requisitionSaveFailed")));
    } finally {
      setBusy(false);
    }
  };
  const removeLine = async (line: RequestLine) => { if (!request || !online) return; setBusy(true); setError(null); try { setRequest(await mutation<RequestDetail>(`/api/v1/requisitions/${request.id}/items/${line.id}?expectedRowVersion=${request.rowVersion}`, "DELETE")); } catch (caught) { setError(message(caught, t("requisitionSaveFailed"))); } finally { setBusy(false); } };
  const beginEditLine = async (line: RequestLine) => { if (!request || !online) return; setBusy(true); setError(null); try { const available = await api<ItemUnit[]>(`/api/v1/requisition/branch-items/${line.branchItemId}/units`); setEditUnits(available); setEditUnitId(line.itemUnitId); setEditQuantity(line.requestedQuantity); setEditingLine(line); } catch (caught) { setError(message(caught, t("requisitionLoadFailed"))); } finally { setBusy(false); } };
  const saveLineEdit = async () => { if (!request || !editingLine || !editUnitId || !online) return; setBusy(true); setError(null); try { const result = await mutation<RequestDetail>(`/api/v1/requisitions/${request.id}/items/${editingLine.id}`, "PATCH", { branchItemId: editingLine.branchItemId, itemUnitId: editUnitId, requestedQuantity: editQuantity, expectedRowVersion: request.rowVersion }); setRequest(result); setEditingLine(null); } catch (caught) { setError(message(caught, t("requisitionSaveFailed"))); } finally { setBusy(false); } };
  const submit = async () => {
    if (!request || !isEditable(request) || !online || busy) return;
    setBusy(true);
    setError(null);
    try {
      const endpoint = request.status === "returned" ? "resubmit" : "submit";
      const submitted = await mutation<RequestDetail>(`/api/v1/requisitions/${request.id}/${endpoint}`, "POST", { expectedRowVersion: request.rowVersion });
      setPreview(submitted);
      setRequest(null);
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

  return (
    <Box>
      {activeTab === "catalog" && <PosBanner name={selectedBranch ? branchName(selectedBranch, i18n.language) : ""} logo={pos?.logoDataUrl} />}
      <div className="pos-tools">
        <Typography component="h1" sx={{ fontWeight: 900 }} variant="h6">{t("requisitions")}</Typography>
        <Button disabled={busy} onClick={() => setActiveTab(activeTab === "catalog" ? "history" : "catalog")} startIcon={<ReceiptLongOutlinedIcon />}>
          {activeTab === "catalog" ? t("myRequests") : t("catalog")}
        </Button>
        <Badge badgeContent={activeLines.length} color="secondary">
          <Button disabled={!request || busy} onClick={() => setCartOpen(true)} startIcon={<ShoppingCartOutlinedIcon />} variant="contained">{t("cart")}</Button>
        </Badge>
      </div>
      {!online && <Alert severity="warning" sx={{ mb: 2 }}>{t("requisitionOffline")}</Alert>}
      {error && !cartOpen && !selection && <Alert onClose={() => setError(null)} severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {(historyList.error || catalog.error || branchList.error || categoryList.error) && <Alert severity="error">{t("requisitionLoadFailed")}</Alert>}
      {activeTab === "history" ? <>
        <TextField fullWidth sx={{mt:1,mb:2}} label={t("search")} value={historySearch} onChange={e=>setHistorySearch(e.target.value)} />
        <RequestHistory history={history} language={i18n.language} loading={historyList.loading} onOpen={openHistory} t={t} /><PageNav total={history?.total ?? 0} page={historyPage} onChange={setHistoryPage} /></> : <>
        <Box sx={{ display: "grid", gap: 1.5, pt: 1, gridTemplateColumns: { sm: singleBranch ? "1fr" : "minmax(0, 2fr) minmax(0, 3fr)" } }}>
            {!singleBranch && (
              <FormControl>
                <InputLabel id="requisition-branch">{t("branch")}</InputLabel>
                <Select
                  label={t("branch")}
                  labelId="requisition-branch"
                  disabled={busy || !online}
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
            <TextField
              disabled={!branchId || !online} label={t("searchCatalog")} type="text"
              slotProps={{ input: { endAdornment: <InputAdornment position="end"><SearchIcon /></InputAdornment> }, htmlInput: { maxLength: 160 } }}
              onChange={event => { setCategoryId("all"); setSearch(event.target.value); }}
              value={search}
            />
        </Box>
        {branchList.loading ? <PageProgress /> : !branchId ? (
          <SectionCard><EmptyState title={t("selectBranch")} message={t("selectBranchHint")} /></SectionCard>
        ) : <>
          {categoryList.loading ? <PageProgress /> : pos && <PosCategories key={branchId}
            categories={categories} popularCount={popularCount} value={categoryId}
            onSelect={id => { setSearch(""); setCategoryId(id); }} />}
          <div className="pos-results">
            <Typography component="h2" sx={{ fontWeight: 800 }}>
              {term ? t("posMatches") : categoryId === "popular" ? t("posPopular") :
                categoryId === "all" ? t("items") : categories.filter(c => c.id === categoryId).map(c => localized(c, i18n.language))}
            </Typography>
            {items && <Typography color="text.secondary" variant="body2">{t("records", { count: items.total })}</Typography>}
          </div>
          {catalog.loading ? <PageProgress /> : !items?.data.length ? (
            !catalog.error && online && <SectionCard><EmptyState title={t("catalogEmpty")} message={t("catalogEmptyHint")} /></SectionCard>
          ) : <>
            <div className="pos-grid">
              {items.data.map(item => {
                const inCart = cartIds.has(item.branchItemId);
                return <Card key={item.branchItemId} variant="outlined" className="pos-card" data-selected={inCart}>
                  <CardActionArea disabled={!online || busy} onClick={() => void choose(item)} className="pos-product">
                    <div className="pos-photo">
                      <CatalogImage item={item} key={item.imageUrl} />
                      {inCart && <span>{t("posInCart")}</span>}
                    </div>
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
            <PageNav total={items.total} page={catalogPage} onChange={setCatalogPage} />
          </>}
        </>}
      </>}
      {selection && <QuantityDialog error={error} busy={busy} item={selection} language={i18n.language} onClose={() => { setError(null); setSelection(null); }} onSave={() => void addLine()} quantity={quantity} setQuantity={setQuantity} setUnitId={setUnitId} t={t} unitId={unitId} units={units} />}
      {cartOpen && displayedRequest && <CartDialog error={error} busy={busy} language={i18n.language} online={online} onClose={() => { setError(null); setCartOpen(false); setPreview(null); }} onEdit={(line) => void beginEditLine(line)} onRemove={(line) => void removeLine(line)} onSubmit={() => setConfirmOpen(true)} request={displayedRequest} t={t} />}
      {editingLine && <CartLineEditDialog error={error} busy={busy} language={i18n.language} line={editingLine} onClose={() => { setError(null); setEditingLine(null); }} onSave={() => void saveLineEdit()} quantity={editQuantity} setQuantity={setEditQuantity} setUnitId={setEditUnitId} t={t} unitId={editUnitId} units={editUnits} />}
      {confirmOpen && <Dialog fullWidth maxWidth="xs" onClose={busy ? undefined : () => setConfirmOpen(false)} open>
        <DialogTitle>{t(request?.status === "returned" ? "confirmResubmit" : "confirmSubmit")}</DialogTitle>
        <DialogContent><Typography>{t("submitNotice")}</Typography></DialogContent>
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
  const [failed, setFailed] = useState(false);
  if (!item.imageUrl || failed) {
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
      onError={() => setFailed(true)}
      src={item.imageUrl}
      sx={{ display: "block", height: "100%", objectFit: "contain", width: "100%" }}
    />
  );
}

function validQuantity(value: string) {
  return /^\d+(\.\d{1,6})?$/.test(value) && Number(value) > 0 && Number(value) < 1e12;
}

function QuantityDialog({ error, item, units, unitId, setUnitId, quantity, setQuantity, busy, language, onClose, onSave, t }: { error: string | null; item: CatalogItem; units: ItemUnit[]; unitId: string; setUnitId: (value: string) => void; quantity: string; setQuantity: (value: string) => void; busy: boolean; language: string; onClose: () => void; onSave: () => void; t: (key: string, values?: Record<string, unknown>) => string }) {
  const invalid = !validQuantity(quantity);
  return <Dialog fullWidth maxWidth="xs" onClose={onClose} open><DialogTitle>{t("chooseQuantityUnit")}</DialogTitle><DialogContent>{error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}<Box sx={{ display: "grid", gap: 2, pt: 1 }}><Typography sx={{ fontWeight: 800 }}>{localized(item, language)}</Typography><TextField label={t("quantity")} onChange={(event) => setQuantity(event.target.value)} required type="number" value={quantity} error={invalid} helperText={invalid ? t("invalidRequestQuantity") : undefined} /><FormControl><InputLabel id="request-unit">{t("unit")}</InputLabel><Select label={t("unit")} labelId="request-unit" onChange={(event) => setUnitId(event.target.value)} value={unitId}>{units.map((unit) => <MenuItem key={unit.id} value={unit.id}>{unit.code} · {localized({ nameAr: unit.nameAr, nameEn: unit.nameEn }, language)}</MenuItem>)}</Select></FormControl></Box></DialogContent><DialogActions><Button onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={!unitId || invalid} onClick={onSave} startIcon={<AddShoppingCartOutlinedIcon />} variant="contained">{t("addToCart")}</BusyButton></DialogActions></Dialog>;
}

function CartLineEditDialog({ error, line, units, unitId, setUnitId, quantity, setQuantity, busy, language, onClose, onSave, t }: { error: string | null; line: RequestLine; units: ItemUnit[]; unitId: string; setUnitId: (value: string) => void; quantity: string; setQuantity: (value: string) => void; busy: boolean; language: string; onClose: () => void; onSave: () => void; t: (key: string, values?: Record<string, unknown>) => string }) {
  const invalid = !validQuantity(quantity);
  return <Dialog fullWidth maxWidth="xs" onClose={onClose} open><DialogTitle>{t("editRecord", { name: localized(line.item, language) })}</DialogTitle><DialogContent>{error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}<Box sx={{ display: "grid", gap: 2, pt: 1 }}><Typography sx={{ fontWeight: 800 }}>{localized(line.item, language)}</Typography><TextField label={t("quantity")} onChange={(event) => setQuantity(event.target.value)} required type="number" value={quantity} error={invalid} helperText={invalid ? t("invalidRequestQuantity") : undefined} /><FormControl><InputLabel id="cart-edit-unit">{t("unit")}</InputLabel><Select label={t("unit")} labelId="cart-edit-unit" onChange={(event) => setUnitId(event.target.value)} value={unitId}>{units.map((unit) => <MenuItem key={unit.id} value={unit.id}>{unit.code} · {localized({ nameAr: unit.nameAr, nameEn: unit.nameEn }, language)}</MenuItem>)}</Select></FormControl></Box></DialogContent><DialogActions><Button onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={!unitId || invalid} onClick={onSave} variant="contained">{t("save")}</BusyButton></DialogActions></Dialog>;
}

function CartDialog({ error, request, busy, online, onClose, onEdit, onRemove, onSubmit, language, t }: { error: string | null; request: RequestDetail; busy: boolean; online: boolean; onClose: () => void; onEdit: (line: RequestLine) => void; onRemove: (line: RequestLine) => void; onSubmit: () => void; language: string; t: (key: string, values?: Record<string, unknown>) => string }) {
  const active = request.items.filter((line) => line.lineStatus === "active"); const editable = isEditable(request); const statusKey = request.status === "ready" ? "request_ready" : request.status;
  return <Dialog fullScreen={false} fullWidth maxWidth="md" onClose={onClose} open><DialogTitle>{t(editable ? "cartReview" : "requestNumber")} · {request.requestNumber}</DialogTitle><DialogContent>
    {request.decisionReason && (request.status === "returned" || request.status === "rejected") && (
      <Alert severity={request.status === "returned" ? "warning" : "error"} sx={{ mb: 2, overflowWrap: "anywhere" }}>
        <strong>{t(request.status === "returned" ? "returnReason" : "rejectionReason")}</strong>
        <div dir="auto">{request.decisionReason}</div>
      </Alert>
    )}
    {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}{!online && <Alert severity="warning" sx={{ mb: 2 }}>{t("requisitionOffline")}</Alert>}{!active.length ? <EmptyState title={t("cartEmpty")} message={t("cartEmptyHint")} /> : <DataGrid component={Paper} variant="outlined"><Table size="small"><TableHead><TableRow><TableCell>{t("item")}</TableCell><TableCell>{t("unit")}</TableCell><TableCell>{t("quantity")}</TableCell><TableCell>{t("status")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{active.map((line) => <TableRow key={line.id}><TableCell>{localized(line.item, language)}<Typography color="text.secondary" variant="caption" sx={{ display: "block" }}>{line.sku}</Typography></TableCell><TableCell>{localized({ nameAr: line.unit.nameAr, nameEn: line.unit.nameEn }, language)}</TableCell><TableCell>{line.requestedQuantity}</TableCell><TableCell><Chip label={t(statusKey)} size="small" /></TableCell><TableCell align="right">{editable && <Box sx={{ display: "inline-flex", flexWrap: "wrap", gap: 0.5, justifyContent: "flex-end" }}><Button disabled={busy || !online} onClick={() => onEdit(line)} size="small">{t("editRecord", { name: localized(line.item, language) })}</Button><Button color="warning" disabled={busy || !online} onClick={() => onRemove(line)} size="small">{t("remove")}</Button></Box>}</TableCell></TableRow>)}</TableBody></Table></DataGrid>}</DialogContent><DialogActions><Button onClick={onClose}>{t("close")}</Button>{editable && <BusyButton busy={busy} disabled={!active.length || !online} onClick={onSubmit} variant="contained">{t(request.status === "returned" ? "resubmit" : "submit")}</BusyButton>}</DialogActions></Dialog>;
}

function RequestHistory({ history, loading, onOpen, language, t }: { history: RequestList | null; loading: boolean; onOpen: (id: string) => void; language: string; t: (key: string, values?: Record<string, unknown>) => string }) {
  if (loading && !history) return <LoadingState title={t("loadingTitle")} message={t("requisitionLoading")} />;
  if (!history?.data.length) return <SectionCard><EmptyState title={t("requestsEmpty")} message={t("requestsEmptyHint")} /></SectionCard>;
  return <SectionCard title={t("myRequests")}><DataGrid component={Paper} variant="outlined"><Table size="small"><TableHead><TableRow><TableCell>{t("requestNumber")}</TableCell><TableCell>{t("branch")}</TableCell><TableCell>{t("status")}</TableCell><TableCell>{t("cart")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{history.data.map((entry) => <TableRow key={entry.id}><TableCell>{entry.requestNumber}</TableCell><TableCell>{branchName(entry.branch, language)}</TableCell><TableCell><Chip label={t(entry.status === "ready" ? "request_ready" : entry.status)} size="small" /></TableCell><TableCell>{entry.activeLineCount}</TableCell><TableCell align="right"><Button onClick={() => onOpen(entry.id)} size="small">{t("open")}</Button></TableCell></TableRow>)}</TableBody></Table></DataGrid></SectionCard>;
}
