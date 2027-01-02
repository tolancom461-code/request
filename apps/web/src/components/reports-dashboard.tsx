import "../report-translations";
import { current, workspaceFetch } from "../workspace-store";
import { endSession, notifyApiAccess } from "../session-events";
import { supplierDisplayCode } from "../request-display";
import { branchName, type BranchNames } from "../branch-name";
import { usePageData, usePage, useSearchTerm, PAGE_SIZE, PageProgress, PageNav, normalizeSearch } from "../data-pages";
import { DataGrid } from "./data-grid";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { reportTabs, reportTabPath, type ReportTab } from "../workspace-access";
import {
  Alert, Box, Button, Card, CardContent, Checkbox, Chip, Divider, FormControl, FormControlLabel, InputLabel, MenuItem,
  Select, Table, TableBody, TableCell, TableHead, TableRow, Tab, Tabs, TextField, Typography,
} from "@mui/material";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import RefreshOutlinedIcon from "@mui/icons-material/RefreshOutlined";
import { EmptyState, ErrorState, OfflineNotice, PageHeader, SectionCard } from "./foundation";

type Branch = BranchNames & { id: string; code: string };
type FilterOptions = { branches: Branch[]; statuses: string[] };
type Dashboard = { kpis: { submittedRequests: number; currentStatusCounts: Record<string, number>; totalActiveRequestedBaseQuantity: string; completionRate: number; returnRate: number; rejectionRate: number; averageApprovalCycleMinutes: number | null; averageWarehouseProcessingMinutes: number | null; averageEndToEndCompletionMinutes: number | null }; metricDefinitions: Record<string, string> };
type List = { data: Array<Record<string, unknown>>; total?: number };
type ReportResponse = Dashboard | List | Record<string, unknown>;
type TabKey = ReportTab;
const movements = ["requested", "approved", "issued", "received", "opening", "imported", "transfer"];
const asString = (value: unknown) => value === null || value === undefined ? "—" : String(value);
const isoDay = (value: string, end = false) => new Date(`${value}T${end ? "23:59:59.999" : "00:00:00.000"}`).toISOString();
const daysAgo = (days: number) => { const date = new Date(); date.setDate(date.getDate() - days); return date.toISOString().slice(0, 10); };

function labelFor(t: (key: string, options?: Record<string, unknown>) => string, key: string) { return t(`report.${key}`); }
function number(locale: string, value: unknown) { return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(value ?? 0)); }
function dateTime(locale: string, value: unknown) { return value ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(String(value))) : "—"; }

function MetricCard({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return <Card variant="outlined" sx={{ minWidth: 0 }}><CardContent sx={{ p: 2.1, "&:last-child": { pb: 2.1 } }}><Typography color="text.secondary" variant="body2">{label}</Typography><Typography component="p" sx={{ color: "primary.dark", fontSize: "1.7rem", fontWeight: 800, mt: 0.6 }}>{value}</Typography>{note && <Typography color="text.secondary" variant="caption">{note}</Typography>}</CardContent></Card>;
}

function reportQuery(from: string, to: string, branchId = "", statuses: string[] = [], search = "") {
  const params = new URLSearchParams({ from: isoDay(from), to: isoDay(to, true), page: "1", pageSize: String(PAGE_SIZE), sort: "submittedAt", direction: "desc" });
  if (branchId) params.set("branchId", branchId);
  if (statuses.length) params.set("status", statuses.join(","));
  if (search.trim()) params.set("search", normalizeSearch(search));
  return params;
}

export function ReportsDashboardPage({ online, path, canExport }: { online: boolean; path: string; canExport: boolean }) {
  const { i18n, t } = useTranslation();
  const locale = i18n.language.startsWith("ur") ? "ur-PK" : i18n.language.startsWith("en") ? "en-GB" : "ar-SA";
  const tab = reportTabs.find((entry) => path === reportTabPath(entry)) ?? "dashboard";
  const [from, setFrom] = useState(() => daysAgo(30));
  const [to, setTo] = useState(() => daysAgo(0));
  const [branchId, setBranchId] = useState("");
  const [statuses, setStatuses] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState(() => reportQuery(from, to));
  const [movement, setMovement] = useState("");
  const [byDocument, setByDocument] = useState(false);
  const term = useSearchTerm(search);
  useEffect(() => {
    if (term !== normalizeSearch(search) || term === (query.get("search") ?? "")) return;
    const next = new URLSearchParams(query);
    if (term) next.set("search", term);
    else next.delete("search");
    setQuery(next);
  }, [term, search, query]);
  const applied = new URLSearchParams(query);
  if (tab === "quantities") {
    if (movement) applied.set("movement", movement);
    if (byDocument) applied.set("byDocument", "1");
    // The reporting day for source documents is the Riyadh day, including on devices abroad.
    for (const key of ["from", "to"]) {
      const instant = new Date(query.get(key)!);
      const localDay = new Date(instant.getTime() - instant.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      const time = key === "from" ? "00:00:00.000" : "23:59:59.999";
      applied.set(key, new Date(localDay + "T" + time + "+03:00").toISOString());
    }
  }
  const [page, setPage] = usePage(tab + "?" + applied);
  const params = new URLSearchParams(applied);
  params.set("page", String(page));
  const reportPath = `/api/v1/reports/${tab}?${params}`;
  const filters = usePageData<FilterOptions>("reports", online ? "/api/v1/reports/filters" : null);
  const options = filters.data;
  const optionsError = filters.error;
  const report = usePageData<ReportResponse>("reports", online ? reportPath : null);
  const { data, loading } = report;
  const error = report.error ? "reportLoadFailed" : null;
  const refresh = () => { void report.refresh(); void filters.refresh(); };
  const updateTab = (_: unknown, next: TabKey) => { window.location.hash = reportTabPath(next); };
  const download = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  useEffect(() => {
    setExportError(null);
    setExporting(false);
    return () => {
      download.current?.abort();
      download.current = null;
    };
  }, [tab, query, movement, byDocument, canExport, online]);
  const exportCurrent = async () => {
    if (!canExport || !online || tab === "dashboard" || download.current) return;
    const params = new URLSearchParams(applied);
    params.set("report", tab);
    const scope = current.scope;
    const controller = new AbortController();
    download.current = controller;
    setExporting(true);
    setExportError(null);
    try {
      const response = await workspaceFetch(`/api/v1/reports/export?${params}`, {
        credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
      });
      if (controller.signal.aborted || current.scope !== scope) return;
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        if (controller.signal.aborted || current.scope !== scope) return;
        if (response.status === 403 && error?.code === "WORKSPACE_CHANGED") return endSession();
        notifyApiAccess(response.status, error);
        setExportError(response.status === 403 ? "report.exportDenied" : "report.exportFailed");
        return;
      }
      if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/csv") {
        throw new Error("Unexpected export format");
      }
      const file = await response.blob();
      if (controller.signal.aborted || current.scope !== scope) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      try {
        const name = response.headers.get("content-disposition")?.match(/filename="?([a-zA-Z0-9_-]+\.csv)"?/i)?.[1];
        link.download = name ?? `restaurant-reports-${tab}.csv`;
        link.href = url;
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        window.setTimeout(URL.revokeObjectURL.bind(URL, url), 1000);
      }
    } catch {
      if (!controller.signal.aborted && current.scope === scope) setExportError("report.exportFailed");
    } finally {
      if (download.current === controller) {
        download.current = null;
        setExporting(false);
      }
    }
  };
  const dashboard = tab === "dashboard" ? data as Dashboard | null : null;
  const list = tab === "dashboard" ? null : data as ReportResponse | null;
  const reportRows = list && typeof list === "object" && "data" in list && Array.isArray((list as List).data)
    ? (list as List).data
    : list ? [list as Record<string, unknown>] : [];
  const statusRows = dashboard ? Object.entries(dashboard.kpis.currentStatusCounts) : [];

  return <Box>
    <PageHeader
      title={t("report.title")}
      help={tab === "quantities" ? t("report.quantityHelp") : t("report.metricNote")}
      actions={<Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}><Button disabled={loading || !online} onClick={refresh} startIcon={<RefreshOutlinedIcon />} variant="outlined">{t("report.refresh")}</Button>{tab !== "dashboard" && <Button disabled={!canExport || !online || exporting} onClick={exportCurrent} startIcon={<DownloadOutlinedIcon />} variant="contained">{t(exporting ? "report.exporting" : "report.exportCsv")}</Button>}</Box>}
    />
    {exportError && <Alert severity="error" onClose={() => setExportError(null)}>{t(exportError)}</Alert>}
    {!online && <OfflineNotice message={t("report.offline")} />}
    <Box sx={{ mt: 2 }}><SectionCard title={t("report.filters")}>
      <Box component="form" onSubmit={(event) => { event.preventDefault(); if (from && to) setQuery(reportQuery(from, to, branchId, statuses, search)); }} sx={{ display: "grid", gap: 1.25, gridTemplateColumns: { xs: "1fr", sm: "repeat(2, 1fr)", lg: "repeat(5, minmax(0, 1fr))" } }}>
        <TextField label={t("report.from")} onChange={(event) => setFrom(event.target.value)} required slotProps={{ inputLabel: { shrink: true } }} type="date" value={from} />
        <TextField label={t("report.to")} onChange={(event) => setTo(event.target.value)} required slotProps={{ inputLabel: { shrink: true } }} type="date" value={to} />
        <FormControl><InputLabel id="report-branch-label">{t("branch")}</InputLabel><Select label={t("branch")} labelId="report-branch-label" onChange={(event) => setBranchId(String(event.target.value))} value={branchId}><MenuItem value="">{t("report.allAuthorizedBranches")}</MenuItem>{options?.branches.map((branch) => <MenuItem key={branch.id} value={branch.id}>{branch.code} · {branchName(branch, i18n.language)}</MenuItem>)}</Select></FormControl>
        <FormControl><InputLabel id="report-status-label">{t("status")}</InputLabel><Select label={t("status")} labelId="report-status-label" multiple onChange={(event) => setStatuses((event.target.value as string[]))} renderValue={(selected) => (selected as string[]).map((value) => t(value)).join("، ")} value={statuses}>{options?.statuses.map((status) => <MenuItem key={status} value={status}>{t(status)}</MenuItem>)}</Select></FormControl>
        <TextField label={t(tab === "quantities" ? "report.quantitySearch" : "report.search")} onChange={(event) => setSearch(event.target.value)} value={search} />
        <Box sx={{ alignItems: "center", display: "flex", gap: 1, gridColumn: { lg: "span 5" } }}><Button disabled={!online} type="submit" variant="contained">{t("apply")}</Button><Button onClick={() => { const nextFrom = daysAgo(30), nextTo = daysAgo(0); setFrom(nextFrom); setTo(nextTo); setBranchId(""); setStatuses([]); setSearch(""); setMovement(""); setByDocument(false); setQuery(reportQuery(nextFrom, nextTo)); }} variant="text">{t("report.reset")}</Button></Box>
      </Box>
    </SectionCard></Box>
    <Box sx={{ mt: 2 }}><SectionCard>
      <Tabs aria-label={t("report.tabs")} onChange={updateTab} scrollButtons="auto" value={tab} variant="scrollable">{reportTabs.map((entry) => <Tab key={entry} label={labelFor(t, entry)} value={entry} />)}</Tabs>
      <Divider sx={{ mt: 1 }} />
      {tab === "quantities" && <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 2, pt: 2 }}>
        <FormControl size="small" sx={{ minWidth: 215 }}>
          <InputLabel id="movement-filter">{t("report.quantityColumns.movement")}</InputLabel>
          <Select labelId="movement-filter" label={t("report.quantityColumns.movement")} value={movement}
            onChange={e => setMovement(e.target.value)}>
            <MenuItem value="">{t("report.allMovements")}</MenuItem>
            {movements.map(key => <MenuItem key={key} value={key}>{t("report.movement." + key)}</MenuItem>)}
          </Select>
        </FormControl>
        <FormControlLabel label={t("report.byDocument")} control={<Checkbox checked={byDocument}
          onChange={e => setByDocument(e.target.checked)} />} />
        {list && "total" in list && Number(list.total) > 5000 &&
          <Alert severity="info">{t("report.quantityLimit")}</Alert>}
      </Box>}
      {loading ? <Box sx={{ p: 3 }}><PageProgress /></Box> : error || optionsError ? <Box sx={{ p: 3 }}><ErrorState action={<Button onClick={refresh} variant="outlined">{t("retry")}</Button>} message={t(error ?? "reportLoadFailed")} title={labelFor(t, tab)} /></Box> : !online ? <Box sx={{ p: 3 }}><Alert severity="warning">{t("report.offline")}</Alert></Box> : dashboard ? <DashboardView dashboard={dashboard} locale={locale} t={t} statusRows={statusRows} /> : <ReportTable tab={tab} data={reportRows} locale={locale} t={t} />}
      {list && "data" in list && <PageNav page={page} onChange={setPage} total={(list as List).total ?? reportRows.length} />}
    </SectionCard></Box>
  </Box>;
}

function DashboardView({ dashboard, locale, t, statusRows }: { dashboard: Dashboard; locale: string; t: (key: string, options?: Record<string, unknown>) => string; statusRows: [string, number][] }) {
  const kpis = dashboard.kpis;
  return <Box sx={{ pt: 2 }}>
    <Box sx={{ display: "grid", gap: 1.25, gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", md: "repeat(4, minmax(0, 1fr))" } }}>
      <MetricCard label={t("report.submittedRequests")} value={number(locale, kpis.submittedRequests)} />
      <MetricCard label={t("report.activeBaseQuantity")} value={number(locale, kpis.totalActiveRequestedBaseQuantity)} note={t("report.workflowQuantity")} />
      <MetricCard label={t("report.completionRate")} value={`${number(locale, kpis.completionRate)}%`} />
      <MetricCard label={t("report.returnRate")} value={`${number(locale, kpis.returnRate)}%`} />
      <MetricCard label={t("report.rejectionRate")} value={`${number(locale, kpis.rejectionRate)}%`} />
      <MetricCard label={t("report.avgApproval")} value={kpis.averageApprovalCycleMinutes === null ? "N/A" : number(locale, kpis.averageApprovalCycleMinutes)} note={t("report.minutes")} />
      <MetricCard label={t("report.avgWarehouse")} value={kpis.averageWarehouseProcessingMinutes === null ? "N/A" : number(locale, kpis.averageWarehouseProcessingMinutes)} note={t("report.minutes")} />
      <MetricCard label={t("report.avgEndToEnd")} value={kpis.averageEndToEndCompletionMinutes === null ? "N/A" : number(locale, kpis.averageEndToEndCompletionMinutes)} note={t("report.minutes")} />
    </Box>
    <Box sx={{ mt: 2 }}><Typography component="h2" variant="h6">{t("report.currentStatus")}</Typography><DataGrid sx={{ mt: 1 }}><Table size="small"><TableHead><TableRow><TableCell>{t("status")}</TableCell><TableCell align="right">{t("report.count")}</TableCell></TableRow></TableHead><TableBody>{statusRows.map(([status, count]) => <TableRow key={status}><TableCell><Chip label={t(status)} size="small" /></TableCell><TableCell align="right">{number(locale, count)}</TableCell></TableRow>)}</TableBody></Table></DataGrid></Box>
  </Box>;
}

type SupplierTotals = {
  supplierId?: string; name?: string; code?: string; requestedBaseQuantity?: string;
  purchasedBaseQuantity?: string; snapshot?: string; totalBaseQuantity?: string;
};

function WarehouseSuppliers({ rows }: { rows: SupplierTotals[] }) {
  const { t } = useTranslation();
  const [page, setPage] = usePage(JSON.stringify(rows.map(row => row.supplierId ?? row.snapshot)));
  if (!rows.length) return null;
  return <Box sx={{ mt: 2 }}>
    <Typography component="h3" variant="subtitle1">{t("report.column.suppliers")}</Typography>
    <DataGrid><Table aria-label={t("report.column.suppliers")} size="small">
      <TableHead><TableRow>
        <TableCell>{t("supplier")}</TableCell>
        <TableCell>{t("report.requestedBase")}</TableCell>
        <TableCell>{t("report.purchasedBase")}</TableCell>
      </TableRow></TableHead>
      <TableBody>{rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(row =>
        <TableRow key={row.supplierId ?? row.snapshot}>
          <TableCell>{row.name ?? row.snapshot}
            {row.code && <Typography component="div" variant="caption" title={row.code}>
              <bdi>{supplierDisplayCode(row.code)}</bdi>
            </Typography>}
          </TableCell>
          <TableCell>{row.requestedBaseQuantity ?? row.totalBaseQuantity ?? "—"}</TableCell>
          <TableCell>{row.purchasedBaseQuantity ?? "—"}</TableCell>
        </TableRow>
      )}</TableBody>
    </Table></DataGrid>
    <PageNav page={page} total={rows.length} onChange={setPage} />
  </Box>;
}

function ReportTable({ tab, data, locale, t }: { tab: TabKey; data: Array<Record<string, unknown>>; locale: string; t: (key: string, options?: Record<string, unknown>) => string }) {
  if (!data.length) return <Box sx={{ p: 3 }}><EmptyState message={t("report.emptyDescription")} title={t("report.empty")} /></Box>;
  const columns: Record<Exclude<TabKey, "dashboard">, string[]> = {
    quantities: ["movement", "branchLabel", "sku", "itemName", "quantity", "unit", "supplierName",
      "movementDate" in data[0] ? "movementDate" : "documents", "documentNumber"],
    requests: ["requestNumber", "branch", "creator", "currentStatus", "submittedAt", "approvedAt", "warehouseAvailableAt", "completedAt", "activeLineCount", "excludedLineCount", "activeBaseQuantity"],
    branches: ["branch", "requestCount", "completedCount", "pendingCount", "returnedCount", "rejectedCount", "completionRate", "totalActiveBaseQuantity", "averageEndToEndCompletionMinutes"],
    items: ["item", "requestCount", "activeLineCount", "requestedQuantityByUnit", "totalBaseQuantity", "branches"],
    suppliers: ["supplierSnapshot", "associatedRequestCount", "activeLineCount", "totalBaseQuantity", "currentStatusDistribution", "branches"],
    "status-lifecycle": ["currentStatusDistribution", "transitionEventCounts", "approvalCycleEventCount", "averageApprovalCycleMinutes", "averageWarehouseProcessingMinutes", "funnel"],
    approvals: ["decisionCounts", "byManager", "byBranch"],
    warehouse: ["counts", "averageWarehouseCycleMinutes", "branches", "items"],
  };
  const rows = tab === "requests" || tab === "branches" || tab === "items" || tab === "suppliers" || tab === "quantities" ? data : [Array.isArray(data) ? (data[0] ?? {}) : data];
  const headings = columns[tab as Exclude<TabKey, "dashboard">];
  const render = (key: string, value: unknown) => {
    if (key === "movement") return t("report.movement." + asString(value));
    if (key === "quantity") return <bdi>{asString(value)}</bdi>;
    if (key === "branch" && value && typeof value === "object") return `${(value as Branch).code} · ${branchName(value as Branch, locale)}`;
    if (key === "item" && value && typeof value === "object") return `${(value as { sku: string }).sku} · ${(value as { nameAr: string }).nameAr}`;
    if (key === "supplierSnapshot" && value && typeof value === "object") return `${(value as { code: string }).code} · ${(value as { name: string }).name}`;
    if (key === "creator" && value && typeof value === "object") return (value as { username?: string }).username ?? "—";
    if (key === "requestedQuantityByUnit" && Array.isArray(value)) return value.map((entry) => `${asString((entry as { unitCode?: unknown }).unitCode)} × ${asString((entry as { quantity?: unknown }).quantity)}`).join(" · ");
    if (key === "branches" && Array.isArray(value)) return value.map((entry) => {
      const row = entry as { code?: unknown; totalBaseQuantity?: unknown; requestCount?: unknown };
      const detail = row.totalBaseQuantity ?? row.requestCount;
      return `${asString(row.code)} · ${asString(detail)}`;
    }).join(" · ");
    if (key === "items" && Array.isArray(value)) return value.map((entry) => `${asString((entry as { sku?: unknown }).sku)} · ${asString((entry as { totalBaseQuantity?: unknown }).totalBaseQuantity)}`).join(" · ");
    if (key === "byManager" && Array.isArray(value)) return value.map((entry) => {
      const row = entry as { actor?: { username?: string }; approved?: unknown; returned?: unknown; rejected?: unknown; averageApprovalCycleMinutes?: unknown };
      return `${row.actor?.username ?? t("report.unavailable")}: ${t("approved")} ${asString(row.approved)} · ${t("returned")} ${asString(row.returned)} · ${t("rejected")} ${asString(row.rejected)} · ${t("report.column.averageApprovalCycleMinutes")} ${asString(row.averageApprovalCycleMinutes)}`;
    }).join(" · ");
    if (key === "byBranch" && Array.isArray(value)) return value.map((entry) => {
      const row = entry as { branch?: { code?: string }; approved?: unknown; returned?: unknown; rejected?: unknown };
      return `${row.branch?.code ?? t("report.unavailable")}: ${t("approved")} ${asString(row.approved)} · ${t("returned")} ${asString(row.returned)} · ${t("rejected")} ${asString(row.rejected)}`;
    }).join(" · ");
    if (["currentStatusDistribution", "transitionEventCounts", "decisionCounts", "counts", "funnel"].includes(key) && value && typeof value === "object") return Object.entries(value as Record<string, unknown>).map(([label, count]) => {
      const metricLabel = key === "funnel" ? t(`report.funnel.${label}`, { defaultValue: t(label) }) : key === "decisionCounts" ? t(`report.decision.${label}`, { defaultValue: t(label) }) : key === "counts" ? t(`report.warehouseMetrics.${label}`, { defaultValue: t(label) }) : t(label);
      return `${metricLabel}: ${asString(count)}`;
    }).join(" · ");
    if (key.endsWith("At")) return dateTime(locale, value);
    if (typeof value === "object" && value !== null) return <Typography color="text.secondary" variant="body2">{t("report.unavailable")}</Typography>;
    if (key === "currentStatus") return <Chip label={t(asString(value))} size="small" />;
    return asString(value);
  };
  return <><DataGrid sx={{ maxHeight: 620, pt: 2 }}><Table aria-label={t(`report.${tab}`)} size="small" stickyHeader><TableHead><TableRow>{headings.map((heading) => <TableCell key={heading}>{t(`report.${tab === "quantities" ? "quantityColumns" : "column"}.${heading}`, { defaultValue: heading })}</TableCell>)}</TableRow></TableHead><TableBody>{rows.map((row, index) => <TableRow hover key={String(row.id ?? row.requestNumber ?? index)}>{headings.map((heading) => <TableCell key={heading} sx={{ maxWidth: 280, verticalAlign: "top" }}>{render(heading, row[heading])}</TableCell>)}</TableRow>)}</TableBody></Table></DataGrid>
    {tab === "warehouse" && Array.isArray(rows[0]?.suppliers) && <WarehouseSuppliers rows={rows[0].suppliers} />}
  </>;
}
