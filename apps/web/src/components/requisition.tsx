import { useRef } from "react";
import { useCatalog, PAGE_SIZE, PageNav, PageProgress, invalidatePages, useSearchTerm, usePage, usePageData } from "../data-pages";
import { DataGrid } from "./data-grid";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyApiAccess } from "../session-events";
import { Alert, Badge, Box, Button, Card, CardActionArea, CardContent, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Paper, Select, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import AddShoppingCartOutlinedIcon from "@mui/icons-material/AddShoppingCartOutlined";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import ShoppingCartOutlinedIcon from "@mui/icons-material/ShoppingCartOutlined";
import { BusyButton, EmptyState, LoadingState, PageHeader, SectionCard } from "./foundation";

type ApiError = Error & { status?: number };
type Branch = { id: string; code: string; nameAr: string; nameEn: string | null };
type Category = { id: string; code: string; nameAr: string; nameEn: string };
type CatalogItem = { branchItemId: string; sku: string; barcode: string | null; imageAvailable: boolean; imageUrl: string | null; categoryId: string; nameAr: string; nameEn: string; nameUr: string; baseUnit: { code: string; nameAr: string; nameEn: string } | null };
type CatalogPage = { page: number; pageSize: number; total: number; data: CatalogItem[] };
type ItemUnit = { id: string; code: string; nameAr: string; nameEn: string; isBaseUnit: boolean };
type RequestLine = { id: string; branchItemId: string; itemId: string; itemUnitId: string; item: { nameAr: string; nameEn: string; nameUr: string }; sku: string; unit: { code: string; nameAr: string; nameEn: string }; requestedQuantity: string; lineStatus: "active" | "excluded"; addedAfterFirstSubmission: boolean };
type RequestDetail = { id: string; decisionReason?: string | null; requestNumber: string; branch: Branch; status: "draft" | "returned" | "pending_approval" | "ready" | "approved" | "rejected" | "cancelled"; rowVersion: number; submittedAt: string | null; items: RequestLine[] };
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
  const [request, setRequest] = useState<RequestDetail | null>(null);  const [activeTab, setActiveTab] = useState<"catalog" | "history">("catalog"); const [selection, setSelection] = useState<CatalogItem | null>(null); const [units, setUnits] = useState<ItemUnit[]>([]); const [unitId, setUnitId] = useState(""); const [quantity, setQuantity] = useState("1"); const [cartOpen, setCartOpen] = useState(false); const [confirmOpen, setConfirmOpen] = useState(false); const [editingLine, setEditingLine] = useState<RequestLine | null>(null); const [editUnits, setEditUnits] = useState<ItemUnit[]>([]); const [editUnitId, setEditUnitId] = useState(""); const [editQuantity, setEditQuantity] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);

  const branchList = usePageData<Branch[]>("master", online ? "/api/v1/requisition/branches" : null);
  const branches = branchList.data ?? [];
  useEffect(() => {
    const data = branchList.data;
    if (!data) return;
    setBranchId(current => data.some(branch => branch.id === current) ? current : (data.length === 1 ? data[0]!.id : ""));
  }, [branchList.data]);
  const categoryList = usePageData<Category[]>("catalog", branchId && online
    ? `/api/v1/requisition/branches/${branchId}/categories` : null);
  const categories = categoryList.data ?? [];
  const loading = categoryList.loading || branchList.loading;
  useEffect(() => {
    if (categoryList.data && !categoryList.data.some(row => row.id === categoryId)) setCategoryId("all");
  }, [categoryList.data, categoryId]);

  const term = useSearchTerm(search);
  const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
  if (term) params.set("search", term);
  const categoryPath = categoryId === "all" ? "" : "/categories/" + categoryId;
  const catalog = useCatalog<CatalogPage>(online && branchId && activeTab === "catalog"
    ? "/api/v1/requisition/branches/" + branchId + categoryPath + "/items?" + params : null);
  const items = catalog.data && { total: catalog.data.pages[0]?.total ?? 0, data: catalog.data.pages.flatMap(row => row.data) };
  const nextButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!nextButton.current || !catalog.hasNextPage || catalog.isFetching || catalog.error || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0]?.isIntersecting) void catalog.fetchNextPage({ cancelRefetch: false });
    });
    observer.observe(nextButton.current);
    return () => observer.disconnect();
  }, [catalog.hasNextPage, catalog.isFetching, catalog.error, catalog.fetchNextPage, items?.data.length]);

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
    try {
      const detail = await api<RequestDetail>(`/api/v1/requisitions/${id}`);
      if (isEditable(detail) && detail.branch.id !== branchId) changeBranch(detail.branch.id);
      setRequest(detail);
      setCartOpen(true);
    } catch (caught) {
      setError(message(caught, t("requisitionLoadFailed")));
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
  const submit = async () => { if (!request || !online) return; setBusy(true); setError(null); try { const endpoint = request.status === "returned" ? "resubmit" : "submit"; setRequest(await mutation<RequestDetail>(`/api/v1/requisitions/${request.id}/${endpoint}`, "POST", { expectedRowVersion: request.rowVersion })); setConfirmOpen(false);  } catch (caught) { setError(message(caught, t("requisitionSubmitFailed"))); setConfirmOpen(false); } finally { setBusy(false); } };
  const activeLines = request?.items.filter((line) => line.lineStatus === "active") ?? [];
  const singleBranch = branches.length === 1;
  const selectedBranch = branches.find((branch) => branch.id === branchId) ?? null;

  return (
    <Box>
      <PageHeader title={t("requisitions")} actions={<Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}><Badge badgeContent={activeLines.length} color="secondary"><Button disabled={!request || busy} onClick={() => setCartOpen(true)} startIcon={<ShoppingCartOutlinedIcon />} variant="outlined">{t("cart")}</Button></Badge><Button disabled={busy} onClick={() => setActiveTab(activeTab === "catalog" ? "history" : "catalog")} startIcon={<ReceiptLongOutlinedIcon />} variant="text">{activeTab === "catalog" ? t("myRequests") : t("catalog")}</Button></Box>} />
      {!online && <Alert severity="warning" sx={{ mb: 2 }}>{t("requisitionOffline")}</Alert>}
      {error && !cartOpen && !selection && <Alert onClose={() => setError(null)} severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {(historyList.error || catalog.error || branchList.error || categoryList.error) && <Alert severity="error">{t("requisitionLoadFailed")}</Alert>}
      {activeTab === "history" ? <>
        <TextField fullWidth sx={{mb:2}} label={t("search")} value={historySearch} onChange={e=>setHistorySearch(e.target.value)} />
        <RequestHistory history={history} language={i18n.language} loading={historyList.loading} onOpen={openHistory} t={t} /><PageNav total={history?.total ?? 0} page={historyPage} onChange={setHistoryPage} /></> : <>
        <SectionCard title={t("selectBranchAndCategory")}>
          <Box sx={{ display: "grid", gap: 1.5 }}>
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
                      {branch.code} · {localized({ nameAr: branch.nameAr, nameEn: branch.nameEn ?? branch.nameAr }, i18n.language)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
            {singleBranch && selectedBranch && (
              <Alert icon={false} severity="info" sx={{ fontWeight: 800 }}>
                {t("assignedBranch")}: {localized({ nameAr: selectedBranch.nameAr, nameEn: selectedBranch.nameEn ?? selectedBranch.nameAr }, i18n.language)}
              </Alert>
            )}
            <TextField
              disabled={!branchId}
              label={t("searchCatalog")}
              onChange={(event) => { setSearch(event.target.value); }}
              value={search}
            />
          </Box>
        </SectionCard>
        {branchList.loading ? <PageProgress /> : !branchId ? (
          <Box sx={{ mt: 2 }}>
            <SectionCard><EmptyState title={t("selectBranch")} message={t("selectBranchHint")} /></SectionCard>
          </Box>
        ) : loading && !categories.length ? (
          <LoadingState title={t("loadingTitle")} message={t("catalogLoading")} />
        ) : <>
          <Typography component="h2" sx={{ fontWeight: 800, mt: 3, mb: 1.5 }} variant="h6">{t("categories")}</Typography>
          <Box sx={{ display: "grid", gap: 1.25, gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", sm: "repeat(3, minmax(0, 1fr))", lg: "repeat(6, minmax(0, 1fr))" } }}>
            <Card variant={categoryId === "all" ? "elevation" : "outlined"} sx={{ borderColor: categoryId === "all" ? "primary.main" : undefined }}>
              <CardActionArea onClick={() => { setCategoryId("all"); }} sx={{ minHeight: 112 }}>
                <CardContent sx={{ textAlign: "center" }}>
                  <CategoryOutlinedIcon color="primary" fontSize="large" />
                  <Typography sx={{ fontWeight: 900, mt: 1 }}>{t("allCategories")}</Typography>
                </CardContent>
              </CardActionArea>
            </Card>
            {categories.map((category) => (
              <Card key={category.id} variant={categoryId === category.id ? "elevation" : "outlined"} sx={{ borderColor: categoryId === category.id ? "primary.main" : undefined }}>
                <CardActionArea onClick={() => { setCategoryId(category.id); }} sx={{ minHeight: 112 }}>
                  <CardContent sx={{ textAlign: "center" }}>
                    <CategoryOutlinedIcon color="primary" fontSize="large" />
                    <Typography sx={{ fontWeight: 900, mt: 1 }}>{localized(category, i18n.language)}</Typography>
                    <Typography color="text.secondary" variant="caption">{category.code}</Typography>
                  </CardContent>
                </CardActionArea>
              </Card>
            ))}
          </Box>

          <Box sx={{ alignItems: { xs: "stretch", sm: "center" }, display: "flex", flexDirection: { xs: "column", sm: "row" }, gap: 1, justifyContent: "space-between", mt: 3, mb: 1.5 }}>
            <Box>
              <Typography component="h2" sx={{ fontWeight: 800 }} variant="h6">{t("items")}</Typography>
              <Typography color="text.secondary" variant="body2">{t("records", { count: items?.total ?? 0 })}</Typography>
            </Box>
          </Box>
          {catalog.isLoading ? (
            <PageProgress />
          ) : !items?.data.length ? (
            <SectionCard><EmptyState title={t("catalogEmpty")} message={t("catalogEmptyHint")} /></SectionCard>
          ) : <>
            <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", md: "repeat(3, minmax(0, 1fr))", xl: "repeat(5, minmax(0, 1fr))" } }}>
              {items.data.map((item) => (
                <Card key={item.branchItemId} variant="outlined" sx={{ overflow: "hidden" }}>
                  <CardActionArea
                    disabled={!online || busy}
                    onClick={() => void choose(item)}
                    sx={{ height: "100%", minHeight: 250, display: "flex", flexDirection: "column", alignItems: "stretch" }}
                  >
                    <CatalogImage item={item} />
                    <CardContent sx={{ display: "grid", gap: 0.75, width: "100%" }}>
                      <Typography sx={{ fontSize: { xs: "0.95rem", md: "1.05rem" }, fontWeight: 900, lineHeight: 1.45 }}>
                        {localized(item, i18n.language)}
                      </Typography>
                      <Typography color="text.secondary" variant="caption">{item.sku}</Typography>
                      {item.baseUnit && (
                        <Chip
                          color="primary"
                          label={`${t("baseUnit")}: ${localized({ nameAr: item.baseUnit.nameAr, nameEn: item.baseUnit.nameEn }, i18n.language)}`}
                          size="small"
                          variant="outlined"
                        />
                      )}
                    </CardContent>
                  </CardActionArea>
                </Card>
              ))}
            </Box>
            {catalog.isFetchingNextPage && <PageProgress />}
            {catalog.hasNextPage && <Button fullWidth ref={nextButton} disabled={catalog.isFetching} onClick={() => void catalog.fetchNextPage()}>{t("next")}</Button>}
          </>}
        </>}
      </>}
      {selection && <QuantityDialog error={error} busy={busy} item={selection} language={i18n.language} onClose={() => { setError(null); setSelection(null); }} onSave={() => void addLine()} quantity={quantity} setQuantity={setQuantity} setUnitId={setUnitId} t={t} unitId={unitId} units={units} />}
      {cartOpen && request && <CartDialog error={error} busy={busy} language={i18n.language} online={online} onClose={() => { setError(null); setCartOpen(false); }} onEdit={(line) => void beginEditLine(line)} onRemove={(line) => void removeLine(line)} onSubmit={() => setConfirmOpen(true)} request={request} t={t} />}
      {editingLine && <CartLineEditDialog error={error} busy={busy} language={i18n.language} line={editingLine} onClose={() => { setError(null); setEditingLine(null); }} onSave={() => void saveLineEdit()} quantity={editQuantity} setQuantity={setEditQuantity} setUnitId={setEditUnitId} t={t} unitId={editUnitId} units={editUnits} />}
      {confirmOpen && <Dialog fullWidth maxWidth="xs" onClose={() => setConfirmOpen(false)} open><DialogTitle>{t(request?.status === "returned" ? "confirmResubmit" : "confirmSubmit")}</DialogTitle><DialogContent><Typography>{t("submitNotice")}</Typography></DialogContent><DialogActions><Button onClick={() => setConfirmOpen(false)}>{t("cancel")}</Button><BusyButton busy={busy} onClick={() => void submit()} variant="contained">{t(request?.status === "returned" ? "resubmit" : "submit")}</BusyButton></DialogActions></Dialog>}
    </Box>
  );
}

function CatalogImage({ item }: { item: CatalogItem }) {
  const [failed, setFailed] = useState(false);
  if (!item.imageUrl || failed) {
    return (
      <Box sx={{ alignItems: "center", bgcolor: "action.hover", display: "flex", height: 150, justifyContent: "center", width: "100%" }}>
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
      sx={{ display: "block", height: 150, objectFit: "contain", width: "100%" }}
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
  return <Dialog fullScreen={false} fullWidth maxWidth="md" onClose={onClose} open><DialogTitle>{t("cartReview")} · {request.requestNumber}</DialogTitle><DialogContent>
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
  return <SectionCard title={t("myRequests")}><DataGrid component={Paper} variant="outlined"><Table size="small"><TableHead><TableRow><TableCell>{t("requestNumber")}</TableCell><TableCell>{t("branch")}</TableCell><TableCell>{t("status")}</TableCell><TableCell>{t("cart")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{history.data.map((entry) => <TableRow key={entry.id}><TableCell>{entry.requestNumber}</TableCell><TableCell>{localized({ nameAr: entry.branch.nameAr, nameEn: entry.branch.nameEn ?? entry.branch.nameAr }, language)}</TableCell><TableCell><Chip label={t(entry.status === "ready" ? "request_ready" : entry.status)} size="small" /></TableCell><TableCell>{entry.activeLineCount}</TableCell><TableCell align="right"><Button onClick={() => onOpen(entry.id)} size="small">{t("open")}</Button></TableCell></TableRow>)}</TableBody></Table></DataGrid></SectionCard>;
}
