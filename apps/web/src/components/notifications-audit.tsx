import { current, workspaceFetch } from "../workspace-store";
import { usePageData, usePage, PAGE_SIZE, PageNav, invalidatePages } from "../data-pages";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyApiAccess } from "../session-events";
import { Alert, Badge, Box, Button, Chip, CircularProgress, Divider, IconButton, List, ListItemButton, ListItemText, Menu, MenuItem, Select, Typography } from "@mui/material";
import NotificationsOutlinedIcon from "@mui/icons-material/NotificationsOutlined";
import DoneAllOutlinedIcon from "@mui/icons-material/DoneAllOutlined";
import RefreshOutlinedIcon from "@mui/icons-material/RefreshOutlined";
import { EmptyState, OfflineNotice } from "./foundation";

type Notice = { id: string; type: string; payload: { requestId?: string; requestNumber?: string; branch?: { code?: string; nameAr?: string; nameEn?: string }; route?: string; reason?: string; occurredAt?: string }; readAt: string | null; createdAt: string };
export type Page<T> = { items: T[]; page: number; pageSize: number; total: number; totalPages: number };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await workspaceFetch(`/api/v1${path}`, { cache: "no-store", credentials: "same-origin", ...init });
  const body = await response.json().catch(() => null) as T | null;
  notifyApiAccess(response.status, body, init?.method);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body as T;
}

async function csrf() { return api<{ csrfToken: string }>("/auth/csrf"); }

const eventKey: Record<string, string> = {
  "chef.checking":"chef_checking", "chef.planning":"chef_planning", "chef.shopping":"chef_shopping", "chef.transfer":"chef_transfer", "chef.correction":"chef_correction", "chef.receipt":"chef_receipt", "chef.review":"chef_review", "chef.approved":"chef_approvalNotice", "chef.revise":"chef_revise", "chef.rejected":"chef_rejected", "chef.testing":"chef_testing",
  "chef.sent":"chef_sent", "chef.buying":"chef_buying", "chef.purchased":"chef_purchased",
  "request.pending_approval": "notificationPending", "request.returned": "notificationReturned", "request.rejected": "notificationRejected", "request.approved": "notificationApproved",
  "warehouse.adjusted": "warehouseAdjusted", "warehouse.request_available": "notificationWarehouseAvailable", "warehouse.ready": "notificationReady", "warehouse.dispatched": "notificationDispatched", "warehouse.completed": "notificationCompleted",
};

export function safeDate(value: string | null | undefined, locale: string) { return value ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—"; }

function NotificationCenter({ online, memory }: { online: boolean; memory?:boolean }) {
  const [training,setTraining]=useState(0);
  useEffect(()=>{
    if(!online||!memory){setTraining(0);return}
    let active=true,sequence=0;
    const sync=async()=>{
      if(document.hidden)return;
      const id=++sequence;
      try{
        const data=await api<{totals:{pending:number};proposals:number}>("/invoices/memory/stats");
        if(active&&sequence===id)setTraining(data.totals.pending+data.proposals);
      }catch{if(active&&sequence===id)setTraining(0)}
    };
    void sync();
    const timer=window.setInterval(sync,60000);
    document.addEventListener("visibilitychange",sync);
    window.addEventListener("rom-memory-refresh",sync);
    return ()=>{active=false;window.clearInterval(timer);document.removeEventListener("visibilitychange",sync);
      window.removeEventListener("rom-memory-refresh",sync)};
  },[online,memory]);
  const { i18n, t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [count, setCount] = useState(0);
  const [state, setState] = useState<"all" | "unread" | "read">("all");
  const [error, setError] = useState(false);
  const [noticePage, setNoticePage] = usePage(state);
  const loadCount = useCallback(async () => { if (!online) return; try { const {unreadCount}=await api<{ unreadCount: number }>("/notifications/unread-count"); if(Number.isFinite(unreadCount))setCount(unreadCount); } catch { /* compact indicator remains last known state */ } }, [online]);
  const query = new URLSearchParams({ page: String(noticePage), pageSize: String(PAGE_SIZE), state, direction: "desc" });
  const notices = usePageData<Page<Notice>>("requests", (online || current.scope) && anchor ? "/api/v1/notifications?" + query : null);
  const { data, loading } = notices;
  const load = async () => { setError(false); await Promise.all([notices.refresh(), loadCount()]); };
  useEffect(() => { void loadCount(); const timer = window.setInterval(() => void loadCount(), 30_000); return () => window.clearInterval(timer); }, [loadCount]);
  useEffect(() => { if (anchor) void loadCount(); }, [anchor, loadCount]);

  const markOne = async (notice: Notice) => {
    if (!online || notice.readAt) { if (notice.payload.route) window.location.hash = notice.payload.route; return; }
    try {
      const token = await csrf(); await api(`/notifications/${notice.id}/read`, { method: "POST", headers: { "X-CSRF-Token": token.csrfToken } });
      void invalidatePages("requests");
      setCount((current) => Math.max(0, current - 1));
      if (notice.payload.route) window.location.hash = notice.payload.route;
    } catch { setError(true); }
  };
  const markAll = async () => {
    if (!online) return;
    try { const token = await csrf(); await api("/notifications/read-all", { method: "POST", headers: { "X-CSRF-Token": token.csrfToken } }); void invalidatePages("requests"); setCount(0); }
    catch { setError(true); }
  };
  return <>
    <IconButton aria-label={t("notifications")} color="primary" onClick={(event) => setAnchor(event.currentTarget)}><Badge badgeContent={count+(memory&&online&&training?1:0)} color="secondary" max={99}><NotificationsOutlinedIcon /></Badge></IconButton>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ paper: { sx: { maxWidth: 440, width: "min(440px, calc(100vw - 24px))" } } }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, justifyContent: "space-between", px: 2, py: 1.5 }}><Box><Typography sx={{ fontWeight: 800 }}>{t("notificationCenter")}</Typography><Typography color="text.secondary" variant="caption">{t("notificationUnread", { count })}</Typography></Box><Button disabled={!online || !count} onClick={() => void markAll()} size="small" startIcon={<DoneAllOutlinedIcon />}>{t("markAllRead")}</Button></Box>
      {memory&&online&&training>0&&<MenuItem onClick={()=>{setAnchor(null);window.location.hash="#/warehouse/memory"}}>
        <ListItemText primary={t("learningMemory")} secondary={t("pendingTraining",{total:training})}/>
      </MenuItem>}
      <Divider />
      <Box sx={{ display: "flex", gap: 1, px: 2, py: 1 }}><Select aria-label={t("notificationFilter")} onChange={(event) => setState(event.target.value as typeof state)} size="small" value={state} sx={{ minWidth: 142 }}><MenuItem value="all">{t("notificationAll")}</MenuItem><MenuItem value="unread">{t("notificationUnreadOnly")}</MenuItem><MenuItem value="read">{t("notificationReadOnly")}</MenuItem></Select><IconButton aria-label={t("refresh")} disabled={!online || loading} onClick={() => void load()} size="small"><RefreshOutlinedIcon fontSize="small" /></IconButton></Box>
      {!online && <Box sx={{ px: 2, pb: 1 }}><OfflineNotice message={t("notificationOffline")} /></Box>}
      {(error || notices.error) && <Box sx={{ px: 2, pb: 1 }}><Alert severity="error">{t("notificationLoadFailed")}</Alert></Box>}
      {loading ? <Box sx={{ p: 3, textAlign: "center" }}><CircularProgress size={24} /></Box> : !data?.items.length ? <Box sx={{ p: 2 }}><EmptyState message={t("notificationEmptyDescription")} title={t("notificationEmpty")} /></Box> : <List disablePadding sx={{ maxHeight: "min(62vh, 540px)", overflowY: "auto" }}>{data.items.map((notice) => <ListItemButton key={notice.id} onClick={() => void markOne(notice)} sx={{ alignItems: "flex-start", bgcolor: notice.readAt ? "transparent" : "secondary.light", borderBottom: 1, borderColor: "divider", gap: 1, px: 2, py: 1.5 }}><ListItemText primary={<Typography sx={{ fontWeight: notice.readAt ? 600 : 800 }}>{t(eventKey[notice.type] ?? "notifications")}</Typography>} secondary={<><span style={{ display: "block" }}>{notice.payload.requestNumber ?? "—"}{notice.payload.branch?.code ? ` · ${notice.payload.branch.code}` : ""}</span>{notice.payload.reason && <span style={{ display: "block" }}>{notice.payload.reason}</span>}<span style={{ display: "block" }}>{safeDate(notice.payload.occurredAt ?? notice.createdAt, i18n.language)}</span></>} /><Chip color={notice.readAt ? "default" : "secondary"} label={notice.readAt ? t("notificationRead") : t("notificationUnreadLabel")} size="small" /></ListItemButton>)}</List>}
      <PageNav total={data?.total ?? 0} page={noticePage} onChange={setNoticePage} />
    </Menu>
  </>;
}

export function Phase8NotificationButton(props: { online: boolean; memory?:boolean }) { return <NotificationCenter {...props} />; }
