import "../historical-translations";
import { useEffect } from "react";
import { useSearchTerm, PAGE_SIZE, normalizeSearch } from "../data-pages";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress,
  Stack, Tab, Tabs, TableCell, TableRow, TextField, Typography,
} from "@mui/material";
import Inventory2OutlinedIcon from "@mui/icons-material/Inventory2Outlined";
import LocalShippingOutlinedIcon from "@mui/icons-material/LocalShippingOutlined";
import StorefrontOutlinedIcon from "@mui/icons-material/StorefrontOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import SwapHorizOutlinedIcon from "@mui/icons-material/SwapHorizOutlined";
import UploadFileOutlinedIcon from "@mui/icons-material/UploadFileOutlined";
import ArrowBackOutlinedIcon from "@mui/icons-material/ArrowBackOutlined";
import { PageHeader, SectionCard } from "./foundation";
import { HistoricalImportPanel } from "./historical-imports";
import {
  apiRoot, useHistoryQuery, value, historicalSourceLink, validHistoryRange, HistoryTable, HistoryPagination,
  type DocumentKind, type DocumentDetail, type EntityLine, type HistoricalDocument, type Page,
  type HistoricalRelationship, type RelationshipKind, type RelationshipsResult, type RelationshipLine, type Summary,
} from "./historical-shared";

export { historicalSourceLink } from "./historical-shared";

type RecordKind = "item" | "supplier" | "branch";
type WorkspaceTab = RecordKind | DocumentKind;
type CatalogRecord = {
  id: string; kind: RecordKind; name: string; sourceCode: string | null;
  lineCount: number; documentCount: number; firstDate: string | null; lastDate: string | null;
};
type Filters = { search: string; from: string; to: string };
const emptyFilters: Filters = { search: "", from: "", to: "" };
const date = (input: string | null) => value(input?.slice(0, 10));

function queryParams(filters: Filters, page: number) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (filters.search) params.set("search", filters.search);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  return params;
}

function HistoryFilters({ searchLabel, online, onApply, initialFilters = emptyFilters }: {
  searchLabel: string; online: boolean; onApply: (filters: Filters) => void; initialFilters?: Filters;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Filters>(initialFilters);
  const valid = validHistoryRange(draft.from, draft.to);
  const term = useSearchTerm(draft.search);
  const [lastApplied, setLastApplied] = useState(term);
  useEffect(() => {
    if (valid && online && lastApplied !== term && term === normalizeSearch(draft.search)) {
      setLastApplied(term);
      onApply({ ...draft, search: term });
    }
  }, [term, valid, online, lastApplied, draft, onApply]);
  return <Box component="form" onSubmit={event => {
    event.preventDefault();
    if (valid && online) { const search = normalizeSearch(draft.search); setLastApplied(search); onApply({ ...draft, search }); }
  }} sx={{ mb: 2 }}>
    <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", alignItems: "center" }}>
      <TextField label={searchLabel} value={draft.search} disabled={!online} slotProps={{ htmlInput: { maxLength: 200 } }}
        onChange={event => setDraft(current => ({ ...current, search: event.target.value }))} sx={{ flex: "1 1 240px" }} />
      <TextField type="date" label={t("h.from")} value={draft.from} disabled={!online}
        onChange={event => setDraft(current => ({ ...current, from: event.target.value }))}
        slotProps={{ inputLabel: { shrink: true } }} sx={{ flex: "1 1 160px" }} />
      <TextField type="date" label={t("h.to")} value={draft.to} disabled={!online}
        onChange={event => setDraft(current => ({ ...current, to: event.target.value }))}
        slotProps={{ inputLabel: { shrink: true } }} sx={{ flex: "1 1 160px" }} />
      <Button type="submit" variant="contained" disabled={!online || !valid}>{t("h.apply")}</Button>
      <Button type="button" disabled={!online} onClick={() => { setDraft(emptyFilters); setLastApplied(""); onApply(emptyFilters); }}>{t("h.clearFilters")}</Button>
    </Stack>
    {!valid && <Alert severity="warning" sx={{ mt: 2 }}>{t("h.relationshipInvalidRange")}</Alert>}
  </Box>;
}

function QueryState({ loading, error, retry }: { loading: boolean; error: string | null; retry: () => void }) {
  const { t } = useTranslation();
  return <>
    {error && <Alert severity="error" sx={{ my: 2 }} action={<Button onClick={retry}>{t("h.retry")}</Button>}>{error}</Alert>}
    {loading && <LinearProgress aria-label={t("historicalRecords")} sx={{ my: 2 }} />}
  </>;
}

function ResultCount({ total }: { total: number }) {
  const { t } = useTranslation();
  return <Typography color="text.secondary" variant="body2" aria-live="polite" sx={{ mb: 1.5 }}>{t("h.results", { count: total })}</Typography>;
}

export function HistoricalDocumentDialog({ id, onClose, online }: { id: string; onClose: () => void; online: boolean }) {
  const { t } = useTranslation();
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [rawLine, setRawLine] = useState<string | null>(null);
  const query = useHistoryQuery<DocumentDetail>(online ? `${apiRoot}/documents/${id}` : null, revision);
  const document = query.data;
  const source = historicalSourceLink(document?.sourceUrl ?? null);
  const visibleLines = document?.lines.slice((page - 1) * 20, page * 20) ?? [];
  return <Dialog open fullWidth maxWidth="xl" onClose={onClose}>
    <DialogTitle>{t("h.detail")} {document?.number}</DialogTitle>
    <DialogContent>
      {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
      <QueryState loading={query.loading} error={query.error} retry={() => setRevision(n => n + 1)} />
      {document && <Stack spacing={2}>
        <Typography>{[date(document.documentDate), document.supplier?.name, document.branch?.name, document.warehouse?.name, document.sourceStatus].filter(Boolean).join(" · ")}</Typography>
        {source && <Button component="a" href={source} target="_blank" rel="noopener noreferrer" sx={{ alignSelf: "flex-start" }}>{t("h.sourceLink")}</Button>}
        <HistoryTable label={t("h.detail")} headers={[t("h.code"), t("h.name"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.totalCost"), t("h.tax")]}>
          {visibleLines.map(line => <TableRow key={line.id}>
            <TableCell><Box component="span" dir="ltr">{value(line.sourceCode)}</Box></TableCell><TableCell>{line.sourceName}</TableCell>
            <TableCell>{value(line.quantity)}</TableCell><TableCell>{line.sourceUnit}</TableCell><TableCell>{value(line.unitCost)}</TableCell>
            <TableCell>{value(line.totalCost)}</TableCell><TableCell>{value(line.taxLabel)}</TableCell>
          </TableRow>)}
        </HistoryTable>
        <HistoryPagination total={document.lines.length} page={page} onChange={setPage} />
        <Box component="details" sx={{ borderTop: 1, borderColor: "divider", pt: 2 }}>
          <Typography component="summary" sx={{ cursor: "pointer", fontWeight: 700 }}>{t("h.sourceDetails")}</Typography>
          {document.importRows?.map(row => <Typography variant="body2" key={`${row.batch.id}-${row.sheetName}-${row.sourceRow}`}>{row.batch.fileName} · {row.sheetName} · {row.sourceRow}</Typography>)}
          <HistoryTable headers={[t("h.sourceRow"), t("h.name"), t("h.issues"), t("h.reference"), t("h.source")]}>
            {visibleLines.map(line => <TableRow key={line.id}>
              <TableCell>{line.sourceRow}</TableCell><TableCell>{line.sourceName}</TableCell>
              <TableCell>{line.issues?.join("، ") || "—"}</TableCell><TableCell>{value(line.reference)}</TableCell>
              <TableCell><Button size="small" onClick={() => setRawLine(rawLine === line.id ? null : line.id)}>{t("h.raw")}</Button>
                {rawLine === line.id && <Box component="pre" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: 450 }}>{JSON.stringify(line.sourceData, null, 2)}</Box>}
              </TableCell>
            </TableRow>)}
          </HistoryTable>
        </Box>
      </Stack>}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>{t("h.close")}</Button></DialogActions>
  </Dialog>;
}

function MovementTable({ lines, kind, onDocument }: { lines: EntityLine[]; kind: DocumentKind; onDocument: (id: string) => void }) {
  const { t } = useTranslation();
  return <HistoryTable label={t(kind === "purchase" ? "h.purchaseHistory" : "h.transferHistory")}
    headers={[t("h.date"), t("h.number"), t("h.code"), t("h.name"), t(kind === "purchase" ? "h.supplier" : "h.branch"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.totalCost"), t("h.sourceState")]}>
    {lines.map(line => <TableRow key={line.id}>
      <TableCell sx={{ whiteSpace: "nowrap" }}>{date(line.document.documentDate)}</TableCell>
      <TableCell><Button onClick={() => onDocument(line.document.id)}>{line.document.number}</Button></TableCell>
      <TableCell><Box component="span" dir="ltr">{value(line.sourceCode)}</Box></TableCell><TableCell>{line.sourceName}</TableCell>
      <TableCell>{(kind === "purchase" ? line.document.supplier : line.document.branch)?.name ?? "—"}</TableCell>
      <TableCell>{value(line.quantity)}</TableCell><TableCell>{line.sourceUnit}</TableCell><TableCell>{value(line.unitCost)}</TableCell>
      <TableCell>{value(line.totalCost)}</TableCell><TableCell>{value(line.document.sourceStatus)}</TableCell>
    </TableRow>)}
  </HistoryTable>;
}

function RelationshipEvidence({ selected, kind, filters, online, revision, onClose, onDocument }: {
  selected: HistoricalRelationship; kind: RelationshipKind; filters: Filters; online: boolean; revision: number;
  onClose: () => void; onDocument: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const params = queryParams({ ...filters, search: "" }, page);
  params.set("kind", kind); params.set("relationshipId", selected.id);
  const query = useHistoryQuery<Page<RelationshipLine>>(online ? `${apiRoot}/relationships/lines?${params}` : null, revision + retry);
  return <Dialog open fullWidth maxWidth="xl" onClose={onClose}>
    <DialogTitle>{selected.itemName} · {selected.partyName}</DialogTitle>
    <DialogContent>
      {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
      <QueryState loading={query.loading} error={query.error} retry={() => setRetry(n => n + 1)} />
      {query.data && <>
        <ResultCount total={query.data.total} />
        <HistoryTable label={t("h.relationshipEvidence")} headers={[t("h.date"), t("h.number"), t("h.code"), t("h.name"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.totalCost")]}>
          {query.data.data.map(line => <TableRow key={line.id}>
            <TableCell>{date(line.document.documentDate)}</TableCell><TableCell><Button onClick={() => onDocument(line.document.id)}>{line.document.number}</Button></TableCell>
            <TableCell><Box component="span" dir="ltr">{value(line.sourceCode)}</Box></TableCell><TableCell>{line.sourceName}</TableCell>
            <TableCell>{value(line.quantity)}</TableCell><TableCell>{line.sourceUnit}</TableCell><TableCell>{value(line.unitCost)}</TableCell><TableCell>{value(line.totalCost)}</TableCell>
          </TableRow>)}
        </HistoryTable>
        {!query.data.total && <Typography>{t("h.noData")}</Typography>}
        <HistoryPagination total={query.data.total} page={page} onChange={setPage} />
      </>}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>{t("h.close")}</Button></DialogActions>
  </Dialog>;
}

function RecordDetail({ record, online, revision, active, onBack, onDocument }: {
  record: CatalogRecord; online: boolean; revision: number; active: boolean; onBack: () => void; onDocument: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState(record.kind === "branch" ? "transfer" : "purchase");
  const [viewStates, setViewStates] = useState<Record<string, { filters: Filters; page: number }>>({});
  const { filters, page } = viewStates[view] ?? { filters: emptyFilters, page: 1 };
  const updateView = (changes: Partial<{ filters: Filters; page: number }>) => setViewStates(current => ({
    ...current, [view]: { filters, page, ...changes },
  }));
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<HistoricalRelationship | null>(null);
  const isLinks = view === "supplierLinks" || view === "branchLinks";
  const relationKind: RelationshipKind = view === "branchLinks" || record.kind === "branch" ? "branch" : "supplier";
  const movementKind: DocumentKind = view === "transfer" ? "transfer" : "purchase";
  const params = queryParams(filters, page);
  params.set("recordKind", record.kind); params.set("recordId", record.id);
  params.set("kind", isLinks ? relationKind : movementKind);
  const lines = useHistoryQuery<Page<EntityLine>>(online && active && !isLinks ? `${apiRoot}/catalog/lines?${params}` : null, revision + retry);
  const links = useHistoryQuery<RelationshipsResult>(online && active && isLinks ? `${apiRoot}/catalog/relationships?${params}` : null, revision + retry);
  const views = record.kind === "item"
    ? [["purchase", "purchaseHistory"], ["transfer", "transferHistory"], ["supplierLinks", "supplierLinks"], ["branchLinks", "branchLinks"]]
    : record.kind === "supplier" ? [["purchase", "supplierPurchaseHistory"], ["supplierLinks", "supplierItems"]]
      : [["transfer", "branchTransferHistory"], ["branchLinks", "branchItems"]];
  const viewLabel = views.find(([key]) => key === view)?.[1] ?? "relationships";
  return <SectionCard>
    <Stack direction="row" sx={{ flexWrap: "wrap", gap: 2, alignItems: "center", mb: 2 }}>
      <Button startIcon={<ArrowBackOutlinedIcon sx={{ transform: "scaleX(var(--history-back-direction, 1))" }} />} onClick={onBack}>{t("h.backToList")}</Button>
      <Box sx={{ flexGrow: 1 }}><Typography component="h2" variant="h6">{t("h.registerTitle", { name: record.name })}</Typography>
        {record.sourceCode && <Typography variant="body2" color="text.secondary">{t("h.recordCode")}: <Box component="span" dir="ltr">{record.sourceCode}</Box></Typography>}
      </Box>
    </Stack>
    <Tabs value={view} onChange={(_, next: string) => { setView(next); setSelected(null); }} variant="scrollable" scrollButtons="auto" aria-label={t("h.registerTitle", { name: record.name })} sx={{ mb: 2 }}>
      {views.map(([key, label]) => <Tab key={key} value={key} label={t(`h.${label}`)} />)}
    </Tabs>
    <HistoryFilters key={view} initialFilters={filters} searchLabel={isLinks ? t(record.kind === "item" ? relationKind === "supplier" ? "h.searchSupplier" : "h.searchBranch" : "h.searchItem") : t("h.searchDocuments")}
      online={online} onApply={next => { updateView({ filters: next, page: 1 }); setSelected(null); }} />
    <QueryState loading={lines.loading || links.loading} error={lines.error || links.error} retry={() => setRetry(n => n + 1)} />
    {lines.data && <>
      <ResultCount total={lines.data.total} />
      <MovementTable lines={lines.data.data} kind={movementKind} onDocument={onDocument} />
      {!lines.data.total && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={lines.data.total} page={page} onChange={next => updateView({ page: next })} />
    </>}
    {links.data && <>
      <ResultCount total={links.data.total} />
      <HistoryTable label={t(`h.${viewLabel}`)}
        headers={[...(record.kind === "item" ? [t(`h.${relationKind}`)] : [t("h.code"), t("h.name")]), t("h.movementCount"), t("h.firstMovement"), t("h.lastMovement"), t("h.relationshipUnits"), t("h.documents")]}>
        {links.data.data.map(row => <TableRow key={row.id}>
          {record.kind === "item" ? <TableCell>{row.partyName}</TableCell> : <><TableCell><Box component="span" dir="ltr">{value(row.itemCode)}</Box></TableCell><TableCell>{row.itemName}</TableCell></>}
          <TableCell>{t("h.relationshipCounts", { lines: row.lineCount, documents: row.documentCount })}</TableCell>
          <TableCell>{date(row.firstDate)}</TableCell><TableCell>{date(row.lastDate)}</TableCell>
          <TableCell>{row.units.map(unit => <Typography variant="body2" key={unit.name}>{unit.quantity} {unit.name}</Typography>)}</TableCell>
          <TableCell><Button onClick={() => setSelected(row)}>{t("h.viewMovements")}</Button></TableCell>
        </TableRow>)}
      </HistoryTable>
      {!links.data.total && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={links.data.total} page={page} onChange={next => updateView({ page: next })} />
    </>}
    {active && selected && <RelationshipEvidence key={selected.id} selected={selected} kind={relationKind} filters={filters} online={online} revision={revision}
      onClose={() => setSelected(null)} onDocument={onDocument} />}
  </SectionCard>;
}

function DirectoryWorkspace({ kind, online, active, revision, onDocument }: {
  kind: RecordKind; online: boolean; active: boolean; revision: number; onDocument: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [record, setRecord] = useState<CatalogRecord | null>(null);
  const params = queryParams(filters, page); params.set("kind", kind);
  const query = useHistoryQuery<Page<CatalogRecord>>(online && active && !record ? `${apiRoot}/catalog?${params}` : null, revision + retry);
  const suffix = kind === "item" ? "Item" : kind === "supplier" ? "Supplier" : "Branch";
  return <>
    <Box hidden={Boolean(record)}>
      <SectionCard title={t(`h.${kind}`)}>
        <HistoryFilters searchLabel={t(`h.search${suffix}`)} online={online} onApply={next => { setFilters(next); setPage(1); }} />
        <QueryState loading={query.loading} error={query.error} retry={() => setRetry(n => n + 1)} />
        {query.data && <>
          <ResultCount total={query.data.total} />
          <HistoryTable label={t(`h.${kind}`)} headers={[...(kind === "item" ? [t("h.code")] : []), t("h.name"), t("h.movementCount"), t("h.documents"), t("h.firstMovement"), t("h.lastMovement"), t("h.viewRecord")]}>
            {query.data.data.map(row => <TableRow key={row.id}>
              {kind === "item" && <TableCell><Box component="span" dir="ltr">{value(row.sourceCode)}</Box></TableCell>}
              <TableCell><Button onClick={() => setRecord(row)} sx={{ textAlign: "start" }}>{row.name}</Button></TableCell>
              <TableCell>{row.lineCount}</TableCell><TableCell>{row.documentCount}</TableCell>
              <TableCell>{date(row.firstDate)}</TableCell><TableCell>{date(row.lastDate)}</TableCell>
              <TableCell><Button variant="outlined" size="small" onClick={() => setRecord(row)}>{t("h.viewRecord")}</Button></TableCell>
            </TableRow>)}
          </HistoryTable>
          {!query.data.total && <Typography>{t("h.noData")}</Typography>}
          <HistoryPagination total={query.data.total} page={page} onChange={setPage} />
        </>}
      </SectionCard>
    </Box>
    {record && <RecordDetail key={record.id} record={record} online={online} active={active} revision={revision} onBack={() => setRecord(null)} onDocument={onDocument} />}
  </>;
}

function DocumentWorkspace({ kind, online, active, revision, onDocument }: {
  kind: DocumentKind; online: boolean; active: boolean; revision: number; onDocument: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const params = queryParams(filters, page); params.set("kind", kind);
  const query = useHistoryQuery<Page<HistoricalDocument>>(online && active ? `${apiRoot}/documents?${params}` : null, revision + retry);
  return <SectionCard title={t(`h.${kind}`)}>
    <HistoryFilters searchLabel={t(kind === "purchase" ? "h.searchPurchaseDocuments" : "h.searchTransferDocuments")} online={online} onApply={next => { setFilters(next); setPage(1); }} />
    <QueryState loading={query.loading} error={query.error} retry={() => setRetry(n => n + 1)} />
    {query.data && <>
      <ResultCount total={query.data.total} />
      <HistoryTable label={t(`h.${kind}`)} headers={[t("h.number"), t("h.date"), t(kind === "purchase" ? "h.supplier" : "h.branch"), ...(kind === "transfer" ? [t("h.warehouse")] : []), t("h.rows"), t("h.sourceState")]}>
        {query.data.data.map(row => <TableRow key={row.id}>
          <TableCell><Button onClick={() => onDocument(row.id)}>{row.number}</Button></TableCell><TableCell>{date(row.documentDate)}</TableCell>
          <TableCell>{(kind === "purchase" ? row.supplier : row.branch)?.name ?? "—"}</TableCell>
          {kind === "transfer" && <TableCell>{value(row.warehouse?.name)}</TableCell>}
          <TableCell>{value(row._count?.lines)}</TableCell><TableCell>{value(row.sourceStatus)}</TableCell>
        </TableRow>)}
      </HistoryTable>
      {!query.data.total && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={query.data.total} page={page} onChange={setPage} />
    </>}
  </SectionCard>;
}

export function HistoricalRecordsPage({ online, live = online }: { online: boolean; live?: boolean }) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<WorkspaceTab>("item");
  const [revision, setRevision] = useState(0);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [importsOpen, setImportsOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const summary = useHistoryQuery<Summary>(online ? `${apiRoot}/summary` : null, revision);
  const tabs = [
    { key: "item", icon: <Inventory2OutlinedIcon /> }, { key: "supplier", icon: <LocalShippingOutlinedIcon /> },
    { key: "branch", icon: <StorefrontOutlinedIcon /> }, { key: "purchase", icon: <ReceiptLongOutlinedIcon /> },
    { key: "transfer", icon: <SwapHorizOutlinedIcon /> },
  ] as const;
  return <Stack spacing={2} sx={{ "--history-back-direction": i18n.dir() === "rtl" ? -1 : 1 }}>
    <PageHeader title={t("historicalRecords")} actions={<Stack direction="row" spacing={1}>
      <Button startIcon={<UploadFileOutlinedIcon />} variant="outlined" onClick={() => setImportsOpen(true)} disabled={!live}>{t("h.importManagement")}</Button>
      <Button disabled={!online} onClick={refresh}>{t("h.refresh")}</Button>
    </Stack>} />
    {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
    {summary.error && <Alert severity="error" action={<Button disabled={!online} onClick={refresh}>{t("h.retry")}</Button>}>{summary.error}</Alert>}
    {summary.data && <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
      <Chip size="small" label={t("h.documentCount", { count: summary.data.documents })} />
      <Chip size="small" label={t("h.lineCount", { count: summary.data.lines })} />
    </Stack>}
    <Tabs value={tab} onChange={(_, next: WorkspaceTab) => setTab(next)} variant="fullWidth" aria-label={t("historicalRecords")}
      sx={{ bgcolor: "background.paper", borderRadius: 3, p: 1, "& .MuiTabs-list": { flexWrap: { xs: "wrap", md: "nowrap" }, gap: 1 },
        "& .MuiTabs-indicator": { display: "none" }, "& .MuiTab-root": { minHeight: 66, minWidth: 0, flexBasis: { xs: "42%", sm: "27%", md: 0 }, borderRadius: 2, border: "1px solid", borderColor: "divider" },
        "& .Mui-selected": { bgcolor: "action.selected", borderColor: "primary.main" } }}>
      {tabs.map(entry => <Tab key={entry.key} id={`history-tab-${entry.key}`} value={entry.key} icon={entry.icon} iconPosition="start" label={t(`h.${entry.key}`)} aria-controls={`history-panel-${entry.key}`} />)}
    </Tabs>
    {(["item", "supplier", "branch"] as const).map(kind => <Box key={kind} role="tabpanel" hidden={tab !== kind} id={`history-panel-${kind}`} aria-labelledby={`history-tab-${kind}`}>
      <DirectoryWorkspace kind={kind} active={tab === kind} online={online} revision={revision} onDocument={setDocumentId} />
    </Box>)}
    {(["purchase", "transfer"] as const).map(kind => <Box key={kind} role="tabpanel" hidden={tab !== kind} id={`history-panel-${kind}`} aria-labelledby={`history-tab-${kind}`}>
      <DocumentWorkspace kind={kind} active={tab === kind} online={online} revision={revision} onDocument={setDocumentId} />
    </Box>)}
    {importsOpen && <Dialog open fullWidth maxWidth="xl" onClose={() => { if (!importBusy) setImportsOpen(false); }}>
      <DialogTitle>{t("h.importManagement")}</DialogTitle>
      <DialogContent><HistoricalImportPanel online={live} onChanged={refresh} onBusyChange={setImportBusy} /></DialogContent>
      <DialogActions><Button disabled={importBusy} onClick={() => setImportsOpen(false)}>{t("h.close")}</Button></DialogActions>
    </Dialog>}
    {documentId && <HistoricalDocumentDialog key={documentId} id={documentId} online={online} onClose={() => setDocumentId(null)} />}
  </Stack>;
}
