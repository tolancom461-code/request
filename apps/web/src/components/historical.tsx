import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress,
  MenuItem, Pagination, Stack, Tab, Tabs, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TextField, Typography,
} from "@mui/material";
import { notifyApiAccess } from "../session-events";
import { BusyButton, PageHeader, SectionCard } from "./foundation";

type DocumentKind = "purchase" | "transfer";
type EntityKind = "item" | "supplier" | "branch" | "warehouse" | "unit";
type RowStatus = "pending" | "imported" | "duplicate" | "conflict" | "invalid";
type Counts = Record<RowStatus, number>;
type Entity = { id: string; kind: EntityKind; sourceCode: string | null; name: string };
type Page<T> = { data: T[]; total: number; page: number; pageSize: number };
type Batch = { id: string; kind: DocumentKind; fileName: string; rowCount: number; createdAt: string };
type PreviewRow = {
  id: string; sourceRow: number; status: RowStatus; issues: string[]; number: string;
  date: string | null; itemCode: string | null; itemName: string; partyName: string;
  unit: string; quantity: string | null; unitCost: string | null; totalCost: string | null;
};
type BatchPreview = Page<PreviewRow> & { batch: Batch; counts: Counts };
type HistoricalDocument = {
  id: string; kind: DocumentKind; number: string; sourceUrl: string | null;
  documentDate: string | null; sourceStatus: string | null;
  supplier: Entity | null; branch: Entity | null; warehouse: Entity | null; _count?: { lines: number };
};
type DocumentLine = {
  id: string; position: number; sourceRow: number; sourceCode: string | null; sourceName: string;
  sourceUnit: string; quantity: string | null; unitCost: string | null; totalCost: string | null;
  taxLabel: string | null; reference: string | null; issues: string[]; sourceData: unknown;
};
type DocumentDetail = HistoricalDocument & {
  lines: DocumentLine[];
  importRows?: Array<{ sourceRow: number; sheetName: string; batch: { id: string; fileName: string } }>;
};
type EntityLine = DocumentLine & { document: HistoricalDocument };
type Summary = { documents: number; lines: number; batches: number; entities: Record<EntityKind, number> };
type RelationshipKind = "supplier" | "branch";
type HistoricalRelationship = {
  id: string; kind: RelationshipKind; itemCode: string | null; itemName: string;
  partyName: string; partyNames: string[]; lineCount: number; documentCount: number;
  firstDate: string | null; lastDate: string | null;
  units: Array<{ name: string; quantity: string; lineCount: number }>;
};
type RelationshipsResult = Page<HistoricalRelationship> & {
  summary: { links: number; items: number; parties: number; lines: number; documents: number };
};
type RelationshipLine = Pick<DocumentLine, "id" | "sourceRow" | "sourceCode" | "sourceName" | "sourceUnit" | "quantity" | "unitCost" | "totalCost"> & {
  document: Pick<HistoricalDocument, "id" | "kind" | "number" | "documentDate" | "sourceUrl" | "sourceStatus">;
};
const apiRoot = "/api/v1/admin/history";
const statuses: RowStatus[] = ["pending", "imported", "duplicate", "conflict", "invalid"];
const entityKinds: EntityKind[] = ["item", "supplier", "branch", "warehouse", "unit"];

async function historyApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
  const body: unknown = await response.json().catch(() => null);
  notifyApiAccess(response.status, body, init?.method);
  if (!response.ok) {
    const message = body && typeof body === "object" && "message" in body ? String(body.message) : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

async function postHistory<T>(path: string, form?: FormData): Promise<T> {
  const csrf = await historyApi<{ csrfToken: string }>("/api/v1/auth/csrf");
  return historyApi<T>(path, { method: "POST", headers: { "X-CSRF-Token": csrf.csrfToken }, body: form });
}

function useHistoryQuery<T>(path: string | null, revision: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setData(null);
    setError(null);
    if (!path) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    void historyApi<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setData(data);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "HTTP error");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, revision]);
  return { data, error, loading };
}

function value(input: unknown) {
  return input === null || input === undefined || input === "" ? "—" : String(input);
}

export function historicalSourceLink(input: string | null) {
  if (!input) return null;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && url.hostname === "tolan.dgtera.com" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function HistoryTable({ headers, children, label }: { headers: string[]; children: ReactNode; label?: string }) {
  return <TableContainer><Table size="small" aria-label={label}><TableHead><TableRow>{headers.map(header => <TableCell key={header} sx={{ whiteSpace: "nowrap" }}>{header}</TableCell>)}</TableRow></TableHead><TableBody>{children}</TableBody></Table></TableContainer>;
}

function HistoryPagination({ total, page, size = 20, onChange }: { total: number; page: number; size?: number; onChange: (page: number) => void }) {
  return total > size ? <Pagination count={Math.ceil(total / size)} page={page} onChange={(_, next) => onChange(next)} sx={{ mt: 2 }} /> : null;
}

export function HistoricalDocumentDialog({ id, onClose, online }: { id: string; onClose: () => void; online: boolean }) {
  const { t } = useTranslation();
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [rawLine, setRawLine] = useState<string | null>(null);
  const query = useHistoryQuery<DocumentDetail>(online ? `${apiRoot}/documents/${id}` : null, revision);
  const document = query.data;
  const source = historicalSourceLink(document?.sourceUrl ?? null);
  return <Dialog open fullWidth maxWidth="xl" onClose={onClose}>
    <DialogTitle>{t("h.detail")} {document?.number}</DialogTitle>
    <DialogContent>
      {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
      {query.loading && <LinearProgress />}
      {query.error && <Alert severity="error" action={<Button onClick={() => setRevision(n => n + 1)}>{t("h.retry")}</Button>}>{query.error}</Alert>}
      {document && <Stack spacing={2}>
        <Typography>{[document.documentDate, document.supplier?.name, document.branch?.name, document.warehouse?.name, document.sourceStatus].filter(Boolean).join(" · ")}</Typography>
        {source && <Button component="a" href={source} target="_blank" rel="noopener noreferrer">{t("h.sourceLink")}</Button>}
        <HistoryTable headers={[t("h.sourceRow"), t("h.code"), t("h.name"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.totalCost"), t("h.tax"), t("h.issues"), t("h.source")]}>
          {document.lines.slice((page - 1) * 20, page * 20).map(line => <TableRow key={line.id}>
            <TableCell>{line.sourceRow}</TableCell><TableCell>{value(line.sourceCode)}</TableCell><TableCell>{line.sourceName}</TableCell>
            <TableCell>{value(line.quantity)}</TableCell><TableCell>{line.sourceUnit}</TableCell><TableCell>{value(line.unitCost)}</TableCell><TableCell>{value(line.totalCost)}</TableCell>
            <TableCell>{value(line.taxLabel)}</TableCell><TableCell>{line.issues.join("، ")}</TableCell>
            <TableCell><Button size="small" onClick={() => setRawLine(rawLine === line.id ? null : line.id)}>{t("h.raw")}</Button>{rawLine === line.id && <Box component="pre" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: 450 }}>{JSON.stringify(line.sourceData, null, 2)}</Box>}</TableCell>
          </TableRow>)}
        </HistoryTable>
        <HistoryPagination total={document.lines.length} page={page} onChange={setPage} />
        {document.importRows && document.importRows.length > 0 && <Box>
          <Typography variant="h6">{t("h.sourceRows")}</Typography>
          <Typography variant="body2">{document.importRows.map(row => `${row.batch.fileName} · ${row.sheetName} · ${row.sourceRow}`).join(" / ")}</Typography>
        </Box>}
      </Stack>}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>{t("h.close")}</Button></DialogActions>
  </Dialog>;
}

function validHistoryRange(from: string, to: string) {
  const validDate = (input: string) => {
    if (!input) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return false;
    const date = new Date(`${input}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input;
  };
  return validDate(from) && validDate(to) && (!from || !to || from <= to);
}

function HistoricalRelationships({ online, revision, onDocument }: { online: boolean; revision: number; onDocument: (id: string) => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<RelationshipKind>("supplier");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<HistoricalRelationship | null>(null);
  const [evidencePage, setEvidencePage] = useState(1);
  useEffect(() => {
    const next = searchInput.trim();
    if (next === search) return;
    const timer = window.setTimeout(() => { setSearch(next); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);
  const validRange = validHistoryRange(from, to);
  const params = new URLSearchParams({ kind, page: String(page), pageSize: "20" });
  if (search) params.set("search", search);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const relationships = useHistoryQuery<RelationshipsResult>(online && validRange ? `${apiRoot}/relationships?${params}` : null, revision + retry);
  const evidenceParams = new URLSearchParams({ kind, relationshipId: selected?.id ?? "", page: String(evidencePage), pageSize: "20" });
  if (from) evidenceParams.set("from", from);
  if (to) evidenceParams.set("to", to);
  const evidence = useHistoryQuery<Page<RelationshipLine>>(online && validRange && selected ? `${apiRoot}/relationships/lines?${evidenceParams}` : null, revision + retry);
  const date = (input: string | null) => value(input?.slice(0, 10));
  return <>
    <SectionCard>
      <Typography color="text.secondary" sx={{ mb: 2 }}>{t("h.relationshipHelp")}</Typography>
      <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 2 }}>
        <TextField select label={t("h.relationshipKind")} value={kind} disabled={!online} onChange={event => { setKind(event.target.value as RelationshipKind); setPage(1); setSelected(null); }} sx={{ minWidth: 180 }}>
          <MenuItem value="supplier">{t("h.supplier")}</MenuItem><MenuItem value="branch">{t("h.branch")}</MenuItem>
        </TextField>
        <TextField label={t("h.relationshipSearch")} value={searchInput} disabled={!online} onChange={event => setSearchInput(event.target.value)} sx={{ flexGrow: 1, minWidth: 220 }} />
        <TextField type="date" label={t("h.from")} value={from} disabled={!online} onChange={event => { setFrom(event.target.value); setPage(1); setSelected(null); }} slotProps={{ inputLabel: { shrink: true } }} />
        <TextField type="date" label={t("h.to")} value={to} disabled={!online} onChange={event => { setTo(event.target.value); setPage(1); setSelected(null); }} slotProps={{ inputLabel: { shrink: true } }} />
      </Stack>
      {!validRange && <Alert severity="warning" sx={{ mb: 2 }}>{t("h.relationshipInvalidRange")}</Alert>}
      {relationships.error && <Alert severity="error" sx={{ mb: 2 }} action={<Button onClick={() => setRetry(n => n + 1)}>{t("h.retry")}</Button>}>{relationships.error}</Alert>}
      {relationships.loading && <LinearProgress />}
      {relationships.data && <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap", my: 2 }}>
        <Chip label={t("h.relationshipLinkCount", { count: relationships.data.summary.links })} />
        <Chip label={t("h.relationshipItemCount", { count: relationships.data.summary.items })} />
        <Chip label={t(kind === "supplier" ? "h.relationshipSupplierCount" : "h.relationshipBranchCount", { count: relationships.data.summary.parties })} />
      </Stack>}
      <HistoryTable label={t("h.relationships")} headers={[t(`h.${kind}`), t("h.code"), t("h.name"), t("h.relationshipActivity"), t("h.relationshipUnits"), t("h.documents")]}>
        {relationships.data?.data.map(row => <TableRow key={row.id}>
          <TableCell>{row.partyName}</TableCell><TableCell><Box component="span" dir="ltr">{value(row.itemCode)}</Box></TableCell><TableCell>{row.itemName}</TableCell>
          <TableCell><Typography variant="body2">{t("h.relationshipCounts", { lines: row.lineCount, documents: row.documentCount })}</Typography><Typography variant="caption" color="text.secondary">{date(row.firstDate)} — {date(row.lastDate)}</Typography></TableCell>
          <TableCell>{row.units.map(unit => <Typography variant="body2" key={unit.name}>{unit.quantity} {unit.name}</Typography>)}</TableCell>
          <TableCell><Button onClick={() => { setSelected(row); setEvidencePage(1); }}>{t("h.relationshipEvidence")}</Button></TableCell>
        </TableRow>)}
      </HistoryTable>
      {relationships.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={relationships.data?.total ?? 0} page={page} onChange={setPage} />
    </SectionCard>
    {selected && <Dialog open fullWidth maxWidth="xl" onClose={() => setSelected(null)}>
      <DialogTitle>{selected.itemName} · {selected.partyName}</DialogTitle>
      <DialogContent>
        {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
        {evidence.loading && <LinearProgress />}
        {evidence.error && <Alert severity="error" action={<Button onClick={() => setRetry(n => n + 1)}>{t("h.retry")}</Button>}>{evidence.error}</Alert>}
        <HistoryTable label={t("h.relationshipEvidence")} headers={[t("h.number"), t("h.date"), t("h.sourceRow"), t("h.code"), t("h.name"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.totalCost")]}>
          {evidence.data?.data.map(line => <TableRow key={line.id}>
            <TableCell><Button onClick={() => onDocument(line.document.id)}>{line.document.number}</Button></TableCell><TableCell>{date(line.document.documentDate)}</TableCell><TableCell>{line.sourceRow}</TableCell>
            <TableCell><Box component="span" dir="ltr">{value(line.sourceCode)}</Box></TableCell><TableCell>{line.sourceName}</TableCell><TableCell>{value(line.quantity)}</TableCell><TableCell>{line.sourceUnit}</TableCell><TableCell>{value(line.unitCost)}</TableCell><TableCell>{value(line.totalCost)}</TableCell>
          </TableRow>)}
        </HistoryTable>
        {evidence.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
        <HistoryPagination total={evidence.data?.total ?? 0} page={evidencePage} onChange={setEvidencePage} />
      </DialogContent>
      <DialogActions><Button onClick={() => setSelected(null)}>{t("h.close")}</Button></DialogActions>
    </Dialog>}
  </>;
}

export function HistoricalRecordsPage({ online }: { online: boolean }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState("documents");
  const [revision, setRevision] = useState(0);
  const [kind, setKind] = useState<DocumentKind>("purchase");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [running, setRunning] = useState(false);
  const [processed, setProcessed] = useState(0);
  const [liveCounts, setLiveCounts] = useState<Counts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [batchPage, setBatchPage] = useState(1);
  const [batchListPage, setBatchListPage] = useState(1);
  const [status, setStatus] = useState("");
  const [entityKind, setEntityKind] = useState<EntityKind>("item");
  const [entitySearch, setEntitySearch] = useState("");
  const [entityPage, setEntityPage] = useState(1);
  const [entity, setEntity] = useState<Entity | null>(null);
  const [documentKind, setDocumentKind] = useState("");
  const [documentSearch, setDocumentSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [documentPage, setDocumentPage] = useState(1);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const mounted = useRef(true);
  const stop = useRef(false);
  const runningRef = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; stop.current = true; }; }, []);
  useEffect(() => { if (!online) stop.current = true; }, [online]);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const summary = useHistoryQuery<Summary>(online ? `${apiRoot}/summary` : null, revision);
  const batches = useHistoryQuery<Page<Batch>>(online && tab === "imports" ? `${apiRoot}/imports?page=${batchListPage}&pageSize=10` : null, revision);
  const previewStatus = status ? `&status=${status}` : "";
  const preview = useHistoryQuery<BatchPreview>(online && tab === "imports" && batchId ? `${apiRoot}/imports/${batchId}?page=${batchPage}&pageSize=20${previewStatus}` : null, revision);
  const entities = useHistoryQuery<Page<Entity>>(online && tab === "records" ? `${apiRoot}/entities?kind=${entityKind}&search=${encodeURIComponent(entitySearch)}&page=${entityPage}&pageSize=20` : null, revision);
  const documentParams = new URLSearchParams({ page: String(documentPage), pageSize: "20", search: documentSearch });
  if (entity) documentParams.set("entityId", entity.id);
  if (documentKind) documentParams.set("kind", documentKind);
  if (from) documentParams.set("from", from);
  if (to) documentParams.set("to", to);
  const documents = useHistoryQuery<Page<HistoricalDocument>>(online && tab === "documents" && !entity ? `${apiRoot}/documents?${documentParams}` : null, revision);
  const entityLines = useHistoryQuery<Page<EntityLine>>(online && tab === "documents" && entity ? `${apiRoot}/lines?${documentParams}` : null, revision);
  const counts = liveCounts ?? preview.data?.counts;
  const busy = uploading || running;
  const queryError = summary.error || batches.error || preview.error || entities.error || documents.error || entityLines.error;
  const loading = summary.loading || batches.loading || preview.loading || entities.loading || documents.loading || entityLines.loading;

  function selectBatch(id: string) {
    setBatchId(id); setBatchPage(1); setStatus(""); setLiveCounts(null); setNotice(null); setError(null);
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (busy || !online) return;
    if (!file || !file.name.toLowerCase().endsWith(".xlsx") || file.size > 25 * 1024 * 1024) { setError(t("h.fileRequired")); return; }
    setUploading(true); setError(null); setNotice(null);
    try {
      const form = new FormData(); form.append("kind", kind); form.append("file", file);
      const result = await postHistory<{ id: string }>(`${apiRoot}/imports`, form);
      if (!mounted.current) return;
      selectBatch(result.id); refresh();
    } catch (caught) { if (mounted.current) setError(caught instanceof Error ? caught.message : t("h.failed")); }
    finally { if (mounted.current) setUploading(false); }
  }

  async function commit() {
    if (!batchId || !online || runningRef.current) return;
    runningRef.current = true; stop.current = false;
    setRunning(true); setProcessed(0); setError(null); setNotice(null);
    try {
      let remaining = counts?.pending;
      while (!stop.current && mounted.current) {
        const result = await postHistory<{ processedDocuments: number; remaining: number; counts: Counts; done: boolean }>(`${apiRoot}/imports/${batchId}/commit`);
        if (!mounted.current) break;
        setLiveCounts(result.counts); setProcessed(n => n + result.processedDocuments);
        if (result.done || result.remaining === 0) { setNotice(t("h.batchFinished")); break; }
        if (remaining !== undefined && result.remaining >= remaining) throw new Error(t("h.noProgress"));
        remaining = result.remaining;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    } catch (caught) { if (mounted.current) setError(caught instanceof Error ? caught.message : t("h.failed")); }
    finally {
      runningRef.current = false;
      if (mounted.current) { setRunning(false); setLiveCounts(null); refresh(); }
    }
  }

  const rowHeaders = [t("h.sourceRow"), t("h.number"), t("h.code"), t("h.name"), t("h.party"), t("h.date"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.state"), t("h.issues")];
  return <Stack spacing={2}>
    <PageHeader title={t("historicalRecords")} actions={<Button disabled={!online || busy} onClick={refresh}>{t("h.refresh")}</Button>} />
    {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
    {(error || queryError) && <Alert severity="error" action={<Button disabled={!online || busy} onClick={refresh}>{t("h.retry")}</Button>}>{error || queryError}</Alert>}
    {notice && <Alert severity="success">{notice}</Alert>}
    {loading && <LinearProgress />}
    {summary.data && <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
      <Chip label={t("h.documentCount", { count: summary.data.documents })} /><Chip label={t("h.lineCount", { count: summary.data.lines })} /><Chip label={t("h.batchCount", { count: summary.data.batches })} />
    </Stack>}
    <Tabs value={tab} onChange={(_, next: string) => setTab(next)} variant="scrollable" aria-label={t("historicalRecords")}>
      {["documents", "records", "relationships", "imports"].map(key => <Tab disabled={busy} key={key} value={key} label={t(`h.${key}`)} />)}
    </Tabs>
    {tab === "relationships" && <HistoricalRelationships online={online} revision={revision} onDocument={setDocumentId} />}
    {tab === "imports" && <>
      <SectionCard>
        <Box component="form" onSubmit={event => void upload(event)} sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
          <TextField select label={t("h.kind")} value={kind} disabled={busy} onChange={event => setKind(event.target.value as DocumentKind)} sx={{ minWidth: 190 }}>
            <MenuItem value="purchase">{t("h.purchase")}</MenuItem><MenuItem value="transfer">{t("h.transfer")}</MenuItem>
          </TextField>
          <Box><Typography component="label" htmlFor="history-workbook" sx={{ display: "block" }}>{t("h.file")}</Typography><input id="history-workbook" type="file" accept=".xlsx" disabled={busy || !online} onChange={event => setFile(event.target.files?.[0] ?? null)} /></Box>
          <BusyButton type="submit" busy={uploading} disabled={!online || busy || !file} variant="contained">{t("h.preview")}</BusyButton>
        </Box><Typography color="text.secondary" sx={{ mt: 2 }}>{t("h.uploadHelp")}</Typography>
      </SectionCard>
      {preview.data && <SectionCard title={preview.data.batch.fileName}>
        <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap", mb: 2 }}>{statuses.map(key => <Chip key={key} color={key === "conflict" || key === "invalid" ? "warning" : "default"} label={`${t(`h.${key}`)} ${counts?.[key] ?? 0}`} />)}</Stack>
        <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 2 }}>
          <BusyButton busy={running} disabled={!online || busy || !counts?.pending} onClick={() => void commit()} variant="contained">{t(counts?.imported ? "h.resume" : "h.importBatch")}</BusyButton>
          {running && <Button onClick={() => { stop.current = true; }}>{t("h.pause")}</Button>}
          <TextField select value={status} label={t("h.state")} disabled={busy} onChange={event => { setStatus(event.target.value); setBatchPage(1); }} sx={{ minWidth: 180 }}>
            <MenuItem value="">{t("h.all")}</MenuItem>{statuses.map(key => <MenuItem key={key} value={key}>{t(`h.${key}`)}</MenuItem>)}
          </TextField>
        </Stack>
        {running && <Box aria-live="polite" sx={{ mb: 2 }}><LinearProgress /><Typography>{t("h.processed", { count: processed })} · {t("h.remaining", { count: counts?.pending ?? 0 })}</Typography></Box>}
        <HistoryTable headers={rowHeaders}>{preview.data.data.map(row => <TableRow key={row.id}>
          <TableCell>{row.sourceRow}</TableCell><TableCell>{row.number || t("h.noNumber")}</TableCell><TableCell>{value(row.itemCode)}</TableCell><TableCell>{row.itemName}</TableCell><TableCell>{row.partyName}</TableCell><TableCell>{value(row.date)}</TableCell><TableCell>{value(row.quantity)}</TableCell><TableCell>{row.unit}</TableCell><TableCell>{value(row.unitCost)}</TableCell><TableCell>{t(`h.${row.status}`)}</TableCell><TableCell>{row.issues.join("، ")}</TableCell>
        </TableRow>)}</HistoryTable>
        {!preview.data.total && <Typography>{t("h.noData")}</Typography>}
        <HistoryPagination total={preview.data.total} page={batchPage} onChange={setBatchPage} />
      </SectionCard>}
      <SectionCard title={t("h.batches")}>
        <HistoryTable headers={[t("h.file"), t("h.kind"), t("h.rows"), t("h.created"), t("h.selectBatch")]}>{batches.data?.data.map(batch => <TableRow key={batch.id}>
          <TableCell>{batch.fileName}</TableCell><TableCell>{t(`h.${batch.kind}`)}</TableCell><TableCell>{batch.rowCount}</TableCell><TableCell>{batch.createdAt.slice(0, 10)}</TableCell><TableCell><Button disabled={busy} onClick={() => selectBatch(batch.id)}>{t("h.selectBatch")}</Button></TableCell>
        </TableRow>)}</HistoryTable>
        {batches.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
        <HistoryPagination total={batches.data?.total ?? 0} size={10} page={batchListPage} onChange={setBatchListPage} />
      </SectionCard>
    </>}
    {tab === "records" && <SectionCard>
      <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 2 }}>
        <TextField select label={t("h.entityKind")} value={entityKind} onChange={event => { setEntityKind(event.target.value as EntityKind); setEntityPage(1); setEntity(null); }} sx={{ minWidth: 180 }}>{entityKinds.map(key => <MenuItem value={key} key={key}>{t(`h.${key}`)}</MenuItem>)}</TextField>
        <TextField label={t("h.search")} value={entitySearch} onChange={event => { setEntitySearch(event.target.value); setEntityPage(1); }} />
      </Stack>
      <HistoryTable headers={[t("h.code"), t("h.name"), t("h.documents")]}>{entities.data?.data.map(row => <TableRow key={row.id}>
        <TableCell>{value(row.sourceCode)}</TableCell><TableCell>{row.name}</TableCell><TableCell><Button onClick={() => { setEntity(row); setDocumentPage(1); setDocumentKind(""); setDocumentSearch(""); setFrom(""); setTo(""); setTab("documents"); }}>{t("h.open")}</Button></TableCell>
      </TableRow>)}</HistoryTable>
      {entities.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={entities.data?.total ?? 0} page={entityPage} onChange={setEntityPage} />
    </SectionCard>}
    {tab === "documents" && <SectionCard title={entity?.name} action={entity ? <Button onClick={() => { setEntity(null); setDocumentPage(1); }}>{t("h.clearEntity")}</Button> : undefined}>
      <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 2 }}>
        <TextField select label={t("h.kind")} value={documentKind} onChange={event => { setDocumentKind(event.target.value); setDocumentPage(1); }} sx={{ minWidth: 180 }}><MenuItem value="">{t("h.all")}</MenuItem><MenuItem value="purchase">{t("h.purchase")}</MenuItem><MenuItem value="transfer">{t("h.transfer")}</MenuItem></TextField>
        <TextField label={t("h.searchDocuments")} value={documentSearch} onChange={event => { setDocumentSearch(event.target.value); setDocumentPage(1); }} />
        <TextField type="date" label={t("h.from")} value={from} onChange={event => { setFrom(event.target.value); setDocumentPage(1); }} slotProps={{ inputLabel: { shrink: true } }} />
        <TextField type="date" label={t("h.to")} value={to} onChange={event => { setTo(event.target.value); setDocumentPage(1); }} slotProps={{ inputLabel: { shrink: true } }} />
      </Stack>
      {entity ? <>
        <HistoryTable headers={[t("h.number"), t("h.kind"), t("h.date"), t("h.code"), t("h.name"), t("h.party"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.totalCost"), t("h.issues")]}>{entityLines.data?.data.map(line => <TableRow key={line.id}>
          <TableCell><Button onClick={() => setDocumentId(line.document.id)}>{line.document.number}</Button></TableCell>
          <TableCell>{t(`h.${line.document.kind}`)}</TableCell><TableCell>{value(line.document.documentDate)}</TableCell>
          <TableCell>{value(line.sourceCode)}</TableCell><TableCell>{line.sourceName}</TableCell>
          <TableCell>{line.document.supplier?.name ?? line.document.branch?.name ?? "—"}</TableCell>
          <TableCell>{value(line.quantity)}</TableCell><TableCell>{line.sourceUnit}</TableCell><TableCell>{value(line.unitCost)}</TableCell><TableCell>{value(line.totalCost)}</TableCell><TableCell>{line.issues.join("، ")}</TableCell>
        </TableRow>)}</HistoryTable>
        {entityLines.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
        <HistoryPagination total={entityLines.data?.total ?? 0} page={documentPage} onChange={setDocumentPage} />
      </> : <>
      <HistoryTable headers={[t("h.number"), t("h.kind"), t("h.date"), t("h.party"), t("h.warehouse"), t("h.rows"), t("h.sourceState")]}>{documents.data?.data.map(row => <TableRow key={row.id}>
        <TableCell><Button onClick={() => setDocumentId(row.id)}>{row.number}</Button></TableCell><TableCell>{t(`h.${row.kind}`)}</TableCell><TableCell>{value(row.documentDate)}</TableCell><TableCell>{row.supplier?.name ?? row.branch?.name ?? "—"}</TableCell><TableCell>{value(row.warehouse?.name)}</TableCell><TableCell>{value(row._count?.lines)}</TableCell><TableCell>{value(row.sourceStatus)}</TableCell>
      </TableRow>)}</HistoryTable>
      {documents.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={documents.data?.total ?? 0} page={documentPage} onChange={setDocumentPage} />
      </>}
    </SectionCard>}
    {documentId && <HistoricalDocumentDialog key={documentId} id={documentId} online={online} onClose={() => setDocumentId(null)} />}
  </Stack>;
}

