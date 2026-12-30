import "../historical-translations";
import { PAGE_SIZE } from "../data-pages";
import { HelpButton } from "./foundation";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Box, Button, Chip, LinearProgress, MenuItem, Stack, TableCell, TableRow, TextField, Typography } from "@mui/material";
import { BusyButton, SectionCard } from "./foundation";
import { apiRoot, HistoryPagination, HistoryTable, postHistory, useHistoryQuery, value, type DocumentKind, type Page } from "./historical-shared";

type RowStatus = "pending" | "imported" | "duplicate" | "conflict" | "invalid";
type Counts = Record<RowStatus, number>;
type Batch = { id: string; kind: DocumentKind; fileName: string; rowCount: number; createdAt: string };
type PreviewRow = {
  id: string; sourceRow: number; status: RowStatus; issues: string[]; number: string;
  date: string | null; itemCode: string | null; itemName: string; partyName: string;
  unit: string; quantity: string | null; unitCost: string | null; totalCost: string | null;
};
type BatchPreview = Page<PreviewRow> & { batch: Batch; counts: Counts };
const statuses: RowStatus[] = ["pending", "imported", "duplicate", "conflict", "invalid"];

export function HistoricalImportPanel({ online, onChanged, onBusyChange }: {
  online: boolean; onChanged: () => void; onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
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
  const mounted = useRef(true);
  const stop = useRef(false);
  const runningRef = useRef(false);
  const changedCallback = useRef(onChanged);
  const busyCallback = useRef(onBusyChange);
  changedCallback.current = onChanged;
  busyCallback.current = onBusyChange;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stop.current = true; busyCallback.current?.(false); };
  }, []);
  useEffect(() => { if (!online) stop.current = true; }, [online]);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const busy = uploading || running;
  useEffect(() => { busyCallback.current?.(busy); }, [busy]);
  const batches = useHistoryQuery<Page<Batch>>(online ? `${apiRoot}/imports?page=${batchListPage}&pageSize=${PAGE_SIZE}` : null, revision);
  const previewStatus = status ? `&status=${status}` : "";
  const preview = useHistoryQuery<BatchPreview>(online && batchId ? `${apiRoot}/imports/${batchId}?page=${batchPage}&pageSize=${PAGE_SIZE}${previewStatus}` : null, revision);
  const counts = liveCounts ?? preview.data?.counts;
  const queryError = batches.error || preview.error;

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
      selectBatch(result.id); refresh(); changedCallback.current();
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
      if (mounted.current) { setRunning(false); setLiveCounts(null); refresh(); changedCallback.current(); }
    }
  }

  const rowHeaders = [t("h.sourceRow"), t("h.number"), t("h.code"), t("h.name"), t("h.party"), t("h.date"), t("h.quantity"), t("h.sourceUnit"), t("h.unitCost"), t("h.state"), t("h.issues")];
  return <Stack spacing={2}>
    {!online && <Alert severity="warning">{t("h.offline")}</Alert>}
    {(error || queryError) && <Alert severity="error" action={<Button disabled={!online || busy} onClick={refresh}>{t("h.retry")}</Button>}>{error || queryError}</Alert>}
    {notice && <Alert severity="success">{notice}</Alert>}
    {(batches.loading || preview.loading) && <LinearProgress />}
    <SectionCard>
      <Box component="form" onSubmit={event => void upload(event)} sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
        <TextField select label={t("h.kind")} value={kind} disabled={busy || !online} onChange={event => setKind(event.target.value as DocumentKind)} sx={{ minWidth: 190 }}>
          <MenuItem value="purchase">{t("h.purchase")}</MenuItem><MenuItem value="transfer">{t("h.transfer")}</MenuItem>
        </TextField>
        <Box><Typography component="label" htmlFor="history-workbook" sx={{ display: "block" }}>{t("h.file")}</Typography><input id="history-workbook" type="file" accept=".xlsx" disabled={busy || !online} onChange={event => setFile(event.target.files?.[0] ?? null)} /></Box>
        <BusyButton type="submit" busy={uploading} disabled={!online || busy || !file} variant="contained">{t("h.preview")}</BusyButton>
        <HelpButton title={t("h.file")} text={t("h.uploadHelp")} />
      </Box>
    </SectionCard>
    {preview.data && <SectionCard title={preview.data.batch.fileName}>
      <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap", mb: 2 }}>{statuses.map(key => <Chip key={key} color={key === "conflict" || key === "invalid" ? "warning" : "default"} label={`${t(`h.${key}`)} ${counts?.[key] ?? 0}`} />)}</Stack>
      <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 2 }}>
        <BusyButton busy={running} disabled={!online || busy || !counts?.pending} onClick={() => void commit()} variant="contained">{t(counts?.imported ? "h.resume" : "h.importBatch")}</BusyButton>
        {running && <Button onClick={() => { stop.current = true; }}>{t("h.pause")}</Button>}
        <TextField select value={status} label={t("h.state")} disabled={busy || !online} onChange={event => { setStatus(event.target.value); setBatchPage(1); }} sx={{ minWidth: 180 }}>
          <MenuItem value="">{t("h.all")}</MenuItem>{statuses.map(key => <MenuItem key={key} value={key}>{t(`h.${key}`)}</MenuItem>)}
        </TextField>
      </Stack>
      {running && <Box aria-live="polite" sx={{ mb: 2 }}><LinearProgress /><Typography>{t("h.processed", { count: processed })} · {t("h.remaining", { count: counts?.pending ?? 0 })}</Typography></Box>}
      <HistoryTable headers={rowHeaders}>{preview.data.data.map(row => <TableRow key={row.id}>
        <TableCell>{row.sourceRow}</TableCell><TableCell>{row.number || t("h.noNumber")}</TableCell><TableCell><Box component="span" dir="ltr">{value(row.itemCode)}</Box></TableCell><TableCell>{row.itemName}</TableCell><TableCell>{row.partyName}</TableCell><TableCell>{value(row.date)}</TableCell><TableCell>{value(row.quantity)}</TableCell><TableCell>{row.unit}</TableCell><TableCell>{value(row.unitCost)}</TableCell><TableCell>{t(`h.${row.status}`)}</TableCell><TableCell>{row.issues.join("، ")}</TableCell>
      </TableRow>)}</HistoryTable>
      {!preview.data.total && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={preview.data.total} page={batchPage} onChange={setBatchPage} />
    </SectionCard>}
    <SectionCard title={t("h.batches")} action={<Button disabled={!online || busy} onClick={refresh}>{t("h.refresh")}</Button>}>
      <HistoryTable headers={[t("h.file"), t("h.kind"), t("h.rows"), t("h.created"), t("h.selectBatch")]}>{batches.data?.data.map(batch => <TableRow key={batch.id}>
        <TableCell>{batch.fileName}</TableCell><TableCell>{t(`h.${batch.kind}`)}</TableCell><TableCell>{batch.rowCount}</TableCell><TableCell>{batch.createdAt.slice(0, 10)}</TableCell><TableCell><Button disabled={busy || !online} onClick={() => selectBatch(batch.id)}>{t("h.selectBatch")}</Button></TableCell>
      </TableRow>)}</HistoryTable>
      {batches.data?.total === 0 && <Typography>{t("h.noData")}</Typography>}
      <HistoryPagination total={batches.data?.total ?? 0} page={batchListPage} onChange={setBatchListPage} />
    </SectionCard>
  </Stack>;
}
