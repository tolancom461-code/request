import { PhotoStorage } from "./photo-storage";
import { watchBackground } from "./background-client";
import { CartSignOutDialog } from "./cart-sign-out";
import { pendingCartState } from "./cart-storage";
import { BackupDialog } from "./backup-dialog";
import { PageProgress } from "./data-pages";
import { lazy, Suspense, useLayoutEffect, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LanguageMenu } from "./language-menu";
import { getJson, type SessionUser } from "./session-api";
import {
  AppBar,
  Avatar,
  Box,
  Breadcrumbs,
  Button,
  Chip,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableRow,
  Toolbar,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import LanguageOutlinedIcon from "@mui/icons-material/LanguageOutlined";
import LogoutOutlinedIcon from "@mui/icons-material/LogoutOutlined";
import MenuIcon from "@mui/icons-material/Menu";
import RefreshOutlinedIcon from "@mui/icons-material/RefreshOutlined";
import PhotoCameraOutlinedIcon from "@mui/icons-material/PhotoCameraOutlined";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import ShoppingCartOutlinedIcon from "@mui/icons-material/ShoppingCartOutlined";
import AssignmentTurnedInOutlinedIcon from "@mui/icons-material/AssignmentTurnedInOutlined";
import WarehouseOutlinedIcon from "@mui/icons-material/WarehouseOutlined";
import HistoryOutlinedIcon from "@mui/icons-material/HistoryOutlined";
import AssessmentOutlinedIcon from "@mui/icons-material/AssessmentOutlined";
import {
  ErrorState,
  OfflineNotice,
  PageContainer,
  PageHeader,
  SectionCard,
  StatusChip,
} from "./components/foundation";
import { resolveLocale } from "./theme";
import { brand } from "./brand";
import { SyncNotice, useWorkspaceSync } from "./workspace-sync";
import { revokeWorkspace } from "./workspace-store";
import { branchAccess, forgetAccess } from "./branch-cache";
import { resolveWorkspaceAccess } from "./workspace-access";
import { Phase8NotificationButton } from "./components/notifications-audit";

import { screens } from "./workspace-screens";

const AuditActivityWorkspace = lazy(screens.audit);
const OperationTimings = lazy(async () => ({ default: (await import("./components/operation-timings")).OperationTimings }));
const AdministrationWorkspace = lazy(screens.admin);
const PhotoWorkspace = lazy(screens.photos);
const ItemsPage = lazy(screens.items);
const RequisitionPage = lazy(screens.requisitions);
const ChefPage = lazy(screens.chef);
const InboxPage = lazy(screens.manager);
const InspectionPage = lazy(screens.inspect);
const InvoicePage = lazy(screens.invoices);
const TrainingPage = lazy(screens.training);
const LearningMemory = lazy(screens.memory);
const PurchasingPage = lazy(screens.tasks);
const WarehousePage = lazy(screens.warehouse);
const ManagerApprovalPage = lazy(screens.managerDetail);
const ReportsDashboardPage = lazy(screens.reports);

function RouteLoading() {
  return <PageProgress />;
}

type ApiState = "checking" | "ready" | "unavailable";

const workspaceIcons = {
  dashboard: DashboardOutlinedIcon,
  requisitions: ShoppingCartOutlinedIcon,
  chef: AssignmentTurnedInOutlinedIcon,
  manager: AssignmentTurnedInOutlinedIcon,
  tasks: AssignmentTurnedInOutlinedIcon,
  invoices: AssessmentOutlinedIcon,
  training: AssignmentTurnedInOutlinedIcon,
  memory: AssessmentOutlinedIcon,
  inspect: WarehouseOutlinedIcon,
  warehouse: WarehouseOutlinedIcon,
  reports: AssessmentOutlinedIcon,
  photos: PhotoCameraOutlinedIcon,
  items: SettingsOutlinedIcon,
  audit: HistoryOutlinedIcon,
  admin: SettingsOutlinedIcon,
};

export default function ApplicationShell({ user, onLogout }: { user: SessionUser; onLogout: () => Promise<void> }) {
  const { i18n, t } = useTranslation();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down("lg"), { noSsr: true });
  const [branchSlot, setBranchSlot] = useState<HTMLDivElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [languageAnchor, setLanguageAnchor] = useState<HTMLElement | null>(null);
  const [storageOpen, showStorage] = useState(false);
  const [backupOpen, showBackup] = useState(false);
  const [confirmSignOut, askSignOut] = useState(false);
  const [accountAnchor, setAccountAnchor] = useState<HTMLElement | null>(null);
  const [requestedPath, setRequestedPath] = useState(() => window.location.hash);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [apiState, setApiState] = useState<ApiState>(user.offlineBoot ? "unavailable" : "checking");
  const [lastChecked, setLastChecked] = useState("");
  const locale = resolveLocale(i18n.language);
  const permissions = user.permissions ?? [];
  const { allowedRoutes, activeRoute, path } = resolveWorkspaceAccess(requestedPath, permissions, user.roles);
  const branchOnly = user.roles?.includes("branch_employee") && allowedRoutes.length === 1 && activeRoute?.view === "requisitions";
  const dedicated = !!branchOnly && user.roles?.length === 1 && !!user.posBranchId;
  useLayoutEffect(() => {
    if (dedicated || !user.workspaceScope) revokeWorkspace();
    const cached = branchAccess();
    if (!dedicated || (cached && (cached.actor !== user.id || cached.branchId !== user.posBranchId))) forgetAccess();
  }, [dedicated, user.id, user.posBranchId]);
  useLayoutEffect(() => watchBackground(user), [user]);
  const sidebarTools = branchOnly && !compact;
  const drawerWidth = sidebarTools ? 228 : 292;
  const title = t(activeRoute?.key ?? "workspace");
  const serviceOnline = online && apiState !== "unavailable" && !(dedicated && user.offlineBoot);
  const workspace = useWorkspaceSync(user, dedicated, serviceOnline);
  const available = workspace.live || workspace.enabled;
  const backupScope = dedicated ? "pos:" + user.id + ":" + user.posBranchId : user.workspaceScope;
  const pendingRequest = workspace.rows.some(row => path.split("/").includes(row.resource));

  function requestSignOut() {
    setAccountAnchor(null);
    if (pendingCartState(user.id)) askSignOut(true);
    else void onLogout();
  }

  useEffect(() => {
    const syncPath = () => setRequestedPath(window.location.hash);
    window.addEventListener("hashchange", syncPath);
    return () => window.removeEventListener("hashchange", syncPath);
  }, []);

  useLayoutEffect(() => {
    if (!path || requestedPath === path || window.location.hash !== requestedPath) return;
    window.history.replaceState(window.history.state, "", path);
    setRequestedPath(path);
  }, [path, requestedPath]);

  const checkApi = useCallback(async () => {
    if (!navigator.onLine) { setApiState("unavailable"); return; }
    try {
      await getJson<{ status: string }>("/api/v1/health/live", { cache: "no-store", signal: AbortSignal.timeout(5000) });
      setApiState("ready");
      setLastChecked(new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date()));
    } catch {
      setApiState("unavailable");
    }
  }, [locale]);

  useEffect(() => {
    const onOnline = () => { setOnline(true); void checkApi(); };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, [checkApi]);

  const renderNavigation = (administration: boolean) => allowedRoutes
    .filter(route => Boolean(route.administration) === administration)
    .map(route => {
      const Icon = workspaceIcons[route.view];
      return (
        <ListItemButton
          component="a"
          href={route.path}
          key={route.path}
          selected={activeRoute === route}
          onClick={() => setDrawerOpen(false)}
          sx={{ borderRadius: 2, minHeight: 48 }}
        >
          <ListItemIcon><Icon color="primary" /></ListItemIcon>
          <ListItemText primary={t(route.key)} />
        </ListItemButton>
      );
    });

  useEffect(() => {
    void checkApi();
  }, [checkApi]);
  useEffect(() => {
    const timer = window.setInterval(() => void checkApi(), apiState === "unavailable" ? 5000 : 30000);
    return () => window.clearInterval(timer);
  }, [checkApi, dedicated, apiState]);

  const accountTools = <>
    {!user.roles?.includes("restaurant_assistant") && <Phase8NotificationButton key={user.id} online={workspace.live} memory={allowedRoutes.some(r=>r.view==="memory")} />}
    {!sidebarTools && <IconButton aria-label={t("language")} color="primary" onClick={(event) => setLanguageAnchor(event.currentTarget)}><LanguageOutlinedIcon /></IconButton>}
    <IconButton aria-label={t("account")} onClick={(event) => setAccountAnchor(event.currentTarget)}><Avatar sx={{ bgcolor: "primary.dark", height: 34, width: 34, fontSize: sidebarTools ? 14 : undefined }}>{user.username.slice(0, sidebarTools ? 3 : 1).toUpperCase()}</Avatar></IconButton>
  </>;
  const connection = <StatusChip online={serviceOnline} label={serviceOnline ? t("onlineStatus") : t("offlineStatus")} />;
  const drawer = (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Toolbar sx={{ gap: 1.25, ...(sidebarTools && { px: { lg: 1.75 }, py: 1.5 }) }}>
        <Avatar sx={{ bgcolor: "primary.main", fontSize: 12, fontWeight: 800, flexShrink: 0 }}>{brand.englishShortName}</Avatar>
        <Box sx={{ minWidth: 0, py: 1 }}><Typography component="p" sx={{ fontWeight: 800 }}>{t("brandShortName")}</Typography><Typography color="text.secondary" variant="caption" sx={{ display: "block", lineHeight: 1.6 }}>{t("title")}</Typography></Box>
      </Toolbar>
      <Divider />
      {branchOnly && <>
        <div ref={setBranchSlot} />
        <Box sx={{ display: "grid", justifyItems: "center", gap: 1, py: 1.5 }}>
          {connection}
        </Box>
        <Divider />
      </>}
      <List component="nav" aria-label={t("navigation")} sx={{ px: 1, py: 1.5 }}>
        {renderNavigation(false)}
        {allowedRoutes.some(route => route.administration) && <>
          <Typography color="text.secondary" sx={{ px: 2, pt: 2 }} variant="overline">{t("administration")}</Typography>
          {renderNavigation(true)}
        </>}
      </List>
      {sidebarTools && <Box sx={{ mt: "auto", p: 2 }}>
        <Divider />
        <Box role="group" aria-label={t("language")} sx={{ display: "flex", my: 1.5, p: .5, bgcolor: "background.default", borderRadius: 2 }}>
          {(["ar", "en", "ur"] as const).map(code => (
            <Button key={code} lang={code} aria-pressed={locale === code}
              sx={{ flex: 1, minWidth: 0, fontSize: 12, px: .5, bgcolor: locale === code ? "background.paper" : undefined }}
              onClick={() => void i18n.changeLanguage(code)}>
              {{ ar: "العربية", en: "EN", ur: "اردو" }[code]}
            </Button>
          ))}
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>{accountTools}</Box>
      </Box>}
    </Box>
  );

  const serviceMessage = apiState === "checking" ? t("apiChecking") : apiState === "ready" ? t("apiReady") : t("apiUnavailable");
  // Anchor the fixed bar opposite the permanent drawer in either direction.
  const appBarOffset = { insetInlineStart: "auto", insetInlineEnd: 0 };

  return (
    <Box sx={{ backgroundColor: "background.default", display: "flex", minHeight: "calc(100vh - var(--install-height, 0px))" }}>
      {!sidebarTools && <AppBar color="inherit" elevation={0} position="fixed" sx={{ ...appBarOffset, top: "var(--install-height, 0px)", borderBottom: 1, borderColor: "divider", width: { lg: `calc(100% - ${drawerWidth}px)` } }}>
        <Toolbar sx={{ gap: { xs: 0.25, sm: 1 } }}>
          {compact && <IconButton aria-label={t("navigation")} color="primary" onClick={() => setDrawerOpen(true)}><MenuIcon /></IconButton>}
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography component="p" color="text.secondary" variant="caption" sx={{ display: { xs: "none", sm: "block" } }}>{t("workspace")}</Typography>
            <Typography component="h1" noWrap variant="h6" sx={{ fontWeight: 800, fontSize: { xs: "0.94rem", sm: "1.25rem" } }}>{title}</Typography>
          </Box>
          <Box sx={{ display: { xs: "none", sm: "block" } }}>
            {connection}
          </Box>
          <Box role="status" aria-label={t(serviceOnline ? "onlineStatus" : "offlineStatus")}
            sx={{ display: { xs: "block", sm: "none" }, width: 10, height: 10, flexShrink: 0, borderRadius: "50%", bgcolor: serviceOnline ? "success.main" : "warning.main" }} />
          {accountTools}
        </Toolbar>
      </AppBar>}
      <Drawer anchor="left" ModalProps={{ keepMounted: true }} onClose={() => setDrawerOpen(false)}
        open={compact ? drawerOpen : true} variant={compact ? "temporary" : "permanent"}
        sx={{
          // The temporary branch menu should cover the install strip while open.
          ...(compact && branchOnly && { zIndex: theme.zIndex.modal }),
          "& .MuiDrawer-paper": {
            boxSizing: "border-box", width: drawerWidth,
            ...(!compact && { top: "var(--install-height, 0px)", height: "calc(100% - var(--install-height, 0px))" }),
          },
        }}>{drawer}</Drawer>
      <Box sx={{ flexGrow: 1, marginLeft: { lg: `${drawerWidth}px` }, minWidth: 0 }}>
      <PageContainer>
        {!sidebarTools && <Toolbar />}
        <Box id="dashboard" sx={{ maxWidth: activeRoute?.view === "requisitions" ? "none" : 1220, mx: "auto" }}>
          {activeRoute && !["requisitions","manager","inspect","warehouse","chef"].includes(activeRoute.view) && <Breadcrumbs aria-label="breadcrumb" sx={{ mb: 2 }}><Typography color="text.secondary" variant="body2">{t("workspace")}</Typography><Typography color="text.primary" variant="body2">{title}</Typography></Breadcrumbs>}
          {backupScope && <BackupDialog key={backupScope} scope={backupScope} actor={user.id}
            branch={dedicated ? user.posBranchId : undefined} cart={permissions.includes("request.submit")}
            open={backupOpen} show={showBackup} live={workspace.live} />}
          <SyncNotice state={workspace} />
          {(dedicated || user.workspaceScope) && new URLSearchParams(window.location.search).get("romTiming") === "1" &&
            <Suspense fallback={null}><OperationTimings key={user.id + ":" + (user.workspaceScope ?? user.posBranchId)}
              scope={dedicated ? "" : user.workspaceScope!} /></Suspense>}
          {!online && !dedicated && !workspace.enabled && <OfflineNotice message={t("offlineBanner")} />}
          <Suspense fallback={<RouteLoading />}>
          {workspace.ready && renderWorkspace()}
          </Suspense>
        </Box>
      </PageContainer>
      </Box>
      {backupScope && <PhotoStorage key={backupScope} actor={user.id} branch={dedicated?user.posBranchId:undefined}
        scope={dedicated?user.id+":"+user.posBranchId:user.workspaceScope!} online={workspace.live}
        open={storageOpen} close={()=>showStorage(false)} />}
      <LanguageMenu anchor={languageAnchor} onClose={() => setLanguageAnchor(null)} />
      <Menu anchorEl={accountAnchor} open={Boolean(accountAnchor)} onClose={() => setAccountAnchor(null)}><MenuItem disabled>{user.email}</MenuItem>
        {backupScope && <MenuItem onClick={()=>{setAccountAnchor(null);showStorage(true);}}>{t("localStorageTitle")}</MenuItem>}
        {backupScope && <MenuItem onClick={() => { setAccountAnchor(null); showBackup(true); }}>{t("backupTitle")}</MenuItem>}
        <MenuItem onClick={requestSignOut}><ListItemIcon><LogoutOutlinedIcon fontSize="small" /></ListItemIcon>{t("signOut")}</MenuItem></Menu>
      {confirmSignOut && <CartSignOutDialog actor={user.id} online={serviceOnline}
        canOpenCart={allowedRoutes.some(route => route.view === "requisitions")}
        onClose={() => askSignOut(false)} onSignOut={onLogout} />}
    </Box>
  );

  function renderWorkspace() {
    if (!activeRoute || !path) return <SectionCard><ErrorState message={t("noWorkspaceAccessDescription")} title={t("noWorkspaceAccess")} /></SectionCard>;
    const navigate = (next: string) => { window.location.hash = next; };
    const ops = { user: user.id, scope: user.workspaceScope ?? "", permissions, refresh: workspace.revision, live: workspace.live, pending: workspace.rows.map(row => row.resource) };
    switch (activeRoute.view) {
      case "tasks": return <PurchasingPage {...ops} work={workspace.rows} key={ops.scope + path} />;
      case "training": return <TrainingPage live={ops.live} key={user.id+ops.scope+path} />;
      case "memory": return <LearningMemory key={user.id+ops.scope+path} live={ops.live} scope={user.id+"."+ops.scope} admin={!!user.roles?.includes("system_admin")&&permissions.includes("admin.manage")} />;
      case "invoices": return <InvoicePage key={ops.scope + path} live={ops.live} />;
      case "inspect": return <InspectionPage {...ops} key={ops.scope} />;
      case "requisitions": return <RequisitionPage key={user.id + ":" + (user.posBranchId ?? "")} branchMode={dedicated} expectedBranch={user.posBranchId} workspaceScope={user.workspaceScope} actor={user.id} online={workspace.live} cached={workspace.enabled} sidebarTarget={branchOnly ? branchSlot : undefined} />;
      case "chef": return <ChefPage key={ops.scope + path} live={workspace.live} section={path.split("/")[2]} />;
      case "manager": return path === "#/manager/requisitions" ? <InboxPage {...ops} key={ops.scope} /> : <ManagerApprovalPage key={path} pendingRequest={pendingRequest} refresh={workspace.revision} online={available} onNavigate={navigate} path={path} permissions={permissions} />;
      case "warehouse": return <WarehousePage {...ops} key={ops.scope + path} detail={path.split("/")[3]} />;
      case "reports": return <ReportsDashboardPage canExport={workspace.live && permissions.includes("reports.export")} online={available} path={path} />;
      case "photos": return <PhotoWorkspace key={user.workspaceScope} online={workspace.live} pending={workspace.rows} />;
      case "items": return <ItemsPage cached={workspace.enabled} online={workspace.live} />;
      case "audit": return <AuditActivityWorkspace online={available} path={path} />;
      case "admin": return <AdministrationWorkspace online={available} live={workspace.live} path={path} />;
      case "dashboard": return (
            <>
              <PageHeader title={t("welcome", { name: user.username })} />
              <SectionCard title={t("connectivity")} action={<Button disabled={apiState === "checking"} onClick={() => void checkApi()} startIcon={<RefreshOutlinedIcon />}>{t("refresh")}</Button>}>
                <TableContainer>
                  <Table size="small" aria-label={t("connectivity")}>
                    <TableBody>
                      <TableRow><TableCell>{t("connectionLabel")}</TableCell><TableCell><StatusChip online={online} label={t(online ? "onlineStatus" : "offlineStatus")} /></TableCell></TableRow>
                      <TableRow><TableCell>{t("serviceLabel")}</TableCell><TableCell aria-live="polite">{serviceMessage}{lastChecked ? ` · ${lastChecked}` : ""}</TableCell></TableRow>
                    </TableBody>
                  </Table>
                </TableContainer>
              </SectionCard>
            </>
      );
    }
  }
}
