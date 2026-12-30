import { Fragment, type ChangeEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, Button, Chip, Paper, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import RefreshOutlinedIcon from "@mui/icons-material/RefreshOutlined";
import { usePageData, usePage, useSearchTerm, PAGE_SIZE, PageNav } from "../data-pages";
import { DataGrid } from "./data-grid";
import { EmptyState, ErrorState, LoadingState, OfflineNotice, PageHeader, SectionCard } from "./foundation";
import { safeDate, type Page } from "./notifications-audit";

type AuditRow = { id: string; actorType: string; actorUserId: string | null; actorUser: { id: string; username: string; email: string } | null; entityType: string; entityId: string; action: string; beforeData: unknown; afterData: unknown; occurredAt: string };

function JsonBlock({ value }: { value: unknown }) { return <Paper component="pre" variant="outlined" sx={{ bgcolor: "background.default", fontFamily: "monospace", fontSize: 12, maxHeight: 220, overflow: "auto", p: 1.25, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{value == null ? "—" : JSON.stringify(value, null, 2)}</Paper>; }

function AuditTable({ data, locale, t }: { data: Page<AuditRow> | null; locale: string; t: (key: string, options?: any) => string }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!data?.items.length) return <EmptyState message={t("auditEmptyDescription")} title={t("auditEmpty")} />;
  return <DataGrid><Table size="small"><TableHead><TableRow><TableCell>{t("occurredAt")}</TableCell><TableCell>{t("actor")}</TableCell><TableCell>{t("action")}</TableCell><TableCell>{t("entityType")}</TableCell><TableCell>{t("actions")}</TableCell></TableRow></TableHead><TableBody>{data.items.map((row) => <Fragment key={row.id}><TableRow hover><TableCell>{safeDate(row.occurredAt, locale)}</TableCell><TableCell>{row.actorUser?.username ?? t("managerSystemActor")}</TableCell><TableCell><Chip label={row.action} size="small" /></TableCell><TableCell>{row.entityType}</TableCell><TableCell><Button onClick={() => setExpanded(expanded === row.id ? null : row.id)} size="small">{t("auditDetail")}</Button></TableCell></TableRow>{expanded === row.id && <TableRow><TableCell colSpan={5}><Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" } }}><Box><Typography sx={{ fontWeight: 800 }} variant="body2">{t("before")}</Typography><JsonBlock value={row.beforeData} /></Box><Box><Typography sx={{ fontWeight: 800 }} variant="body2">{t("after")}</Typography><JsonBlock value={row.afterData} /></Box></Box></TableCell></TableRow>}</Fragment>)}</TableBody></Table></DataGrid>;
}

export function AuditActivityWorkspace({ online, path }: { online: boolean; path: string }) {
  const { i18n, t } = useTranslation();

  const [draftUserId, setActivityUserId] = useState("");
  const [filters, setFilters] = useState({ action: "", entityType: "", search: "" });
  const isActivity = path.startsWith("#/admin/user-activity");
  const term = useSearchTerm(filters.search);
  const action = useSearchTerm(filters.action);
  const entityType = useSearchTerm(filters.entityType);
  const activityUserId = useSearchTerm(draftUserId);
  const validUser = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(activityUserId);
  const [page,setPage] = usePage(JSON.stringify([path,activityUserId,term,action,entityType]));
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort: "occurredAt", direction: "desc",
    ...(action && {action}), ...(entityType && {entityType}), ...(term && {search:term}) });
  const endpoint = isActivity ? `/admin/users/${activityUserId}/activity` : "/admin/audit-logs";
  const { data, loading, error, refresh: load } = usePageData<Page<AuditRow>>("access", online && (!isActivity || validUser) ? "/api/v1"+endpoint+"?"+query : null);
  const update = (field: keyof typeof filters) => (event: ChangeEvent<HTMLInputElement>) => setFilters((current) => ({ ...current, [field]: event.target.value }));
  return <Box><PageHeader actions={<Chip size="small" label={t("auditReadOnly")} />} title={isActivity ? t("userActivity") : t("auditLog")} />
    {!online && <OfflineNotice message={t("auditOffline")} />}
    <SectionCard title={t("auditFilters")}><Box sx={{ display: "flex", flexDirection: { xs: "column", md: "row" }, gap: 1.25 }}><TextField label={t("action")} onChange={update("action")} size="small" value={filters.action} /><TextField label={t("entityType")} onChange={update("entityType")} size="small" value={filters.entityType} /><TextField label={t("search")} onChange={update("search")} size="small" value={filters.search} />{isActivity && <TextField label={t("userActivityUserId")} onChange={(event) => setActivityUserId(event.target.value)} placeholder="UUID" size="small" value={draftUserId} />}<Button disabled={!online || loading || (isActivity && !validUser)} onClick={() => void load()} startIcon={<RefreshOutlinedIcon />} variant="outlined">{t("apply")}</Button></Box></SectionCard>
    <Box sx={{ mt: 2 }}><SectionCard title={isActivity ? t("userActivity") : t("auditLog")}>{loading ? <LoadingState message={t("auditLoading")} title={isActivity ? t("userActivity") : t("auditLog")} /> : error ? <ErrorState action={<Button onClick={() => void load()} variant="outlined">{t("retry")}</Button>} message={t("auditLoadFailed")} title={isActivity ? t("userActivity") : t("auditLog")} /> : <AuditTable data={data ?? null} locale={i18n.language} t={t} />}{data && <Box sx={{ display: "flex", justifyContent: "center", mt: 2 }}><PageNav total={data.total} page={page} onChange={setPage} /></Box>}</SectionCard></Box>
  </Box>;
}
