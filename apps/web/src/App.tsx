import { stopBackground, watchBackground } from "./background-client";
import { CartSignOutDialog } from "./cart-sign-out";
import { pendingCartState } from "./cart-storage";
import { BackupDialog } from "./backup-dialog";
import { clearPages, PageProgress } from "./data-pages";
import { lazy, Suspense, useLayoutEffect, type FormEvent, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { watchAppUpdates } from "./app-updates";
// Phase 10 lazy workspace boundary retains AdministrationWorkspace routing without eager bundle loading.
import {
  Alert,
  AppBar,
  Avatar,
  Box,
  Breadcrumbs,
  Button,
  Card,
  CardContent,
  Chip,
  Container,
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
  TextField,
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
  BusyButton,
  ErrorState,
  LoadingState,
  OfflineNotice,
  PageContainer,
  PageHeader,
  SectionCard,
  StatusChip,
} from "./components/foundation";
import { resolveLocale } from "./theme";
import { accountDisabled, endSession, notifySessionExpired, PAGE_PERMISSION_DENIED_EVENT, SESSION_EXPIRED_EVENT, watchSession } from "./session-events";
import { brand } from "./brand";
import { SyncNotice, useWorkspaceSync } from "./workspace-sync";
import { OperationTimings } from "./components/operation-timings";
import { revokeWorkspace, storedGrant } from "./workspace-store";
import { branchAccess, forgetAccess } from "./branch-cache";
import { resolveWorkspaceAccess } from "./workspace-access";
import { AuditActivityWorkspace, Phase8NotificationButton } from "./components/notifications-audit";

const AdministrationWorkspace = lazy(async () => ({ default: (await import("./components/admin")).AdministrationWorkspace }));
const PhotoWorkspace = lazy(() => import("./components/photo-workspace"));
const ItemsPage = lazy(async () => ({ default: (await import("./components/items")).ItemsPage }));
const RequisitionPage = lazy(async () => ({ default: (await import("./components/requisition")).RequisitionPage }));
const ChefPage = lazy(() => import("./components/chef/chef"));
const InboxPage = lazy(async () => ({ default: (await import("./components/operations/inbox")).InboxPage }));
const InspectionPage = lazy(async () => ({ default: (await import("./components/operations/inspection")).InspectionPage }));
const InvoicePage = lazy(async () => ({ default: (await import("./components/operations/invoices")).InvoicePage }));
const PurchasingPage = lazy(async () => ({ default: (await import("./components/operations/assignments")).PurchasingPage }));
const WarehousePage = lazy(async () => ({ default: (await import("./components/operations/warehouse")).WarehousePage }));
const ManagerApprovalPage = lazy(async () => ({ default: (await import("./components/manager-approval")).ManagerApprovalPage }));

const ReportsDashboardPage = lazy(async () => ({ default: (await import("./components/reports-dashboard")).ReportsDashboardPage }));

function RouteLoading() {
  return <PageProgress />;
}

type ApiState = "checking" | "ready" | "unavailable";
type AuthState = "checking" | "anonymous" | "authenticated" | "error" | "signingOut" | "logoutFailed";
type SessionUser = { workspaceScope?: string; posBranchId?: string; offlineBoot?: boolean; id: string; username: string; email: string | null; permissions?: string[]; roles?: string[] };

const workspaceIcons = {
  dashboard: DashboardOutlinedIcon,
  requisitions: ShoppingCartOutlinedIcon,
  chef: AssignmentTurnedInOutlinedIcon,
  manager: AssignmentTurnedInOutlinedIcon,
  tasks: AssignmentTurnedInOutlinedIcon,
  invoices: AssessmentOutlinedIcon,
  inspect: WarehouseOutlinedIcon,
  warehouse: WarehouseOutlinedIcon,
  reports: AssessmentOutlinedIcon,
  photos: PhotoCameraOutlinedIcon,
  items: SettingsOutlinedIcon,
  audit: HistoryOutlinedIcon,
  admin: SettingsOutlinedIcon,
};

// Keep a failed sign-out closed across reloads even if the session cookie is still valid.
const signOutKey = "rom.signout.pending";
function pendingSignOut() {
  try { return localStorage.getItem(signOutKey) === "1"; } catch { return false; }
}
function markSignOut(pending: boolean) {
  try {
    if (pending) localStorage.setItem(signOutKey, "1");
    else localStorage.removeItem(signOutKey);
  } catch { /* No persistent offline storage in this browser. */ }
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  const data = (await response.json().catch(() => null)) as T | null;
  notifySessionExpired(response.status, data);
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return data as T;
}

function LanguageMenu({ anchor, onClose }: { anchor: HTMLElement | null; onClose: () => void }) {
  const { i18n, t } = useTranslation();
  const active = resolveLocale(i18n.language);
  return (
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={onClose}>
      {(["ar", "en", "ur"] as const).map((locale) => (
        <MenuItem key={locale} selected={locale === active} onClick={() => { void i18n.changeLanguage(locale); onClose(); }}>
          {locale.toUpperCase()}
        </MenuItem>
      ))}
    </Menu>
  );
}

export function LoginScreen({ error, busy, onSubmit }: { error: string | null; busy: boolean; onSubmit: (username: string, password: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [languageAnchor, setLanguageAnchor] = useState<HTMLElement | null>(null);
  const [validationError, setValidationError] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const username = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");
    if (!username || !password) {
      setValidationError(true);
      return;
    }
    setValidationError(false);
    void onSubmit(username, password);
  };

  return (
    <Box component="main" sx={{ alignItems: "center", background: "linear-gradient(135deg, #EAF6F0 0%, #F7FAF8 58%, #FFF8E5 100%)", display: "flex", justifyContent: "center", maxWidth: "100%", minHeight: "calc(100vh - var(--install-height, 0px))", overflowX: "hidden", p: { xs: 2, sm: 3 } }}>
      <Container maxWidth="lg" sx={{ p: "0 !important" }}>
      <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { lg: "minmax(0, 1.1fr) minmax(380px, .9fr)" }, minWidth: 0, width: "100%" }}>
        <Box sx={{ alignSelf: "center", p: { xs: 1, md: 4 } }}>
          <Chip color="secondary" label={t("brandShortName")} sx={{ fontWeight: 800 }} />
          <Typography component="h1" variant="h2" sx={{ color: "primary.dark", maxWidth: "100%", mt: 2, overflowWrap: "anywhere" }}>{t("title")}</Typography>
        </Box>
        <Card component="section" sx={{ alignSelf: "center" }}>
          <CardContent sx={{ p: { xs: 3, sm: 4 } }}>
            <Box sx={{ alignItems: "center", display: "flex", justifyContent: "space-between", mb: 3 }}>
              <Box>
                <Typography component="h2" variant="h5">{t("loginTitle")}</Typography>
              </Box>
              <IconButton aria-label={t("language")} color="primary" onClick={(event) => setLanguageAnchor(event.currentTarget)}><LanguageOutlinedIcon /></IconButton>
            </Box>
            {(validationError || error) && <Alert severity="error" role="alert" sx={{ mb: 2 }}>{validationError ? t("loginRequiredFields") : error}</Alert>}
            <Box component="form" noValidate onSubmit={submit} sx={{ display: "grid", gap: 2 }}>
              <TextField autoComplete="username" autoFocus disabled={busy} id="login-username" label={t("username")} name="username" required />
              <TextField autoComplete="current-password" disabled={busy} id="login-password" label={t("password")} name="password" required type="password" />
              <BusyButton busy={busy} fullWidth type="submit" variant="contained">{busy ? t("signingIn") : t("signIn")}</BusyButton>
            </Box>
          </CardContent>
        </Card>
      </Box>
      </Container>
      <LanguageMenu anchor={languageAnchor} onClose={() => setLanguageAnchor(null)} />
    </Box>
  );
}

function ApplicationShell({ user, onLogout }: { user: SessionUser; onLogout: () => Promise<void> }) {
  const { i18n, t } = useTranslation();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down("lg"), { noSsr: true });
  const [branchSlot, setBranchSlot] = useState<HTMLDivElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [languageAnchor, setLanguageAnchor] = useState<HTMLElement | null>(null);
  const [backupOpen, showBackup] = useState(false);
  const [confirmSignOut, askSignOut] = useState(false);
  const [accountAnchor, setAccountAnchor] = useState<HTMLElement | null>(null);
  const [requestedPath, setRequestedPath] = useState(() => window.location.hash);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [apiState, setApiState] = useState<ApiState>(user.offlineBoot ? "unavailable" : "checking");
  const [lastChecked, setLastChecked] = useState("");
  const locale = resolveLocale(i18n.language);
  const permissions = user.permissions ?? [];
  const { allowedRoutes, activeRoute, path } = resolveWorkspaceAccess(requestedPath, permissions);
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
  const serviceOnline = online && apiState !== "unavailable";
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
    {!user.roles?.includes("restaurant_assistant") && <Phase8NotificationButton online={workspace.live} />}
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
            <OperationTimings key={user.id + ":" + (user.workspaceScope ?? user.posBranchId)}
              scope={dedicated ? "" : user.workspaceScope!} />}
          {!online && !dedicated && !workspace.enabled && <OfflineNotice message={t("offlineBanner")} />}
          <Suspense fallback={<RouteLoading />}>
          {workspace.ready && renderWorkspace()}
          </Suspense>
        </Box>
      </PageContainer>
      </Box>
      <LanguageMenu anchor={languageAnchor} onClose={() => setLanguageAnchor(null)} />
      <Menu anchorEl={accountAnchor} open={Boolean(accountAnchor)} onClose={() => setAccountAnchor(null)}><MenuItem disabled>{user.email}</MenuItem>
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
      case "invoices": return <InvoicePage key={ops.scope + path} live={ops.live} />;
      case "inspect": return <InspectionPage {...ops} key={ops.scope} />;
      case "requisitions": return <RequisitionPage key={user.id + ":" + (user.posBranchId ?? "")} branchMode={dedicated} expectedBranch={user.posBranchId} actor={user.id} online={workspace.live} cached={workspace.enabled} sidebarTarget={branchOnly ? branchSlot : undefined} />;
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

export function App() {
  const { t } = useTranslation();
  const [state, setState] = useState<AuthState>("checking");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loginError, setLoginError] = useState<"invalidCredentials" | "loginThrottled" | "unavailable" | "sessionExpired" | "accountDisabled" | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // A successful login starts a fresh, untouched workspace. Route changes do not.
  useLayoutEffect(() => {
    if (import.meta.env.PROD && (state === "authenticated" || state === "anonymous" || state === "error")) {
      return watchAppUpdates(user?.id);
    }
  }, [state, user?.id]);

  const loadSession = useCallback(async () => {
    clearPages();
    setState("checking");
    let unreachable = true;
    try {
      if (!navigator.onLine && (storedGrant() || branchAccess())) throw new TypeError("offline");
      const response = await fetch("/api/v1/auth/me", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) });
      unreachable = response.status >= 500;
      if (response.status === 401 || response.status === 403) {
        stopBackground();
        forgetAccess();
        revokeWorkspace();
        if (accountDisabled(await response.json().catch(() => null))) setLoginError("accountDisabled");
        setUser(null);
        setState("anonymous");
        return;
      }
      if (!response.ok) throw new Error("session unavailable");
      const result = (await response.json()) as { user: SessionUser | null };
      if (!result.user) { stopBackground(); forgetAccess(); revokeWorkspace(); setUser(null); setState("anonymous"); return; }
      setUser(result.user);
      setState("authenticated");
    } catch {
      const access = unreachable && storedGrant();
      if (access) {
        setUser({ ...access.user, email: null, offlineBoot: true });
        setState("authenticated");
        return;
      }
      const cached = unreachable && branchAccess();
      if (cached) {
        // A local workspace never inherits any additional privileges.
        setUser({ id: cached.actor, username: cached.username, email: null, offlineBoot: true, posBranchId: cached.branchId,
          permissions: ["branch.read", "request.submit"], roles: ["branch_employee"] });
        setState("authenticated");
        return;
      }
      setState("error");
    }
  }, []);


  // Once the shell unmounts, remove any queries recreated by its last render.
  useEffect(() => {
    if (state === "anonymous") clearPages();
  }, [state]);

  useEffect(() => {
    const expired = (event: Event) => {
      if (state === "signingOut") markSignOut(false);
      if (user) stopBackground(user.id);
      if (storedGrant()?.user.id === user?.id) revokeWorkspace();
      if (branchAccess()?.actor === user?.id) forgetAccess();
      clearPages();
      setUser(null);
      const disabled = (event as CustomEvent).detail?.disabled;
      setLoginError(previous => disabled || previous === "accountDisabled" ? "accountDisabled" : "sessionExpired");
      setState("anonymous");
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
  }, [user?.id, state]);

  useLayoutEffect(() => {
    if (state !== "authenticated") return;
    let pending: AbortController | null = null;
    const refreshAccess = async (event?: Event) => {
      if (event?.type === PAGE_PERMISSION_DENIED_EVENT) clearPages();
      if (pending) return;
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await fetch("/api/v1/auth/me", { cache: "no-store", credentials: "same-origin", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          const error = await response.json().catch(() => null);
          if (!controller.signal.aborted) endSession(accountDisabled(error));
        } else if (response.ok) {
          const { user: updatedUser } = await response.json() as { user: SessionUser | null };
          if (!controller.signal.aborted) {
            if (!updatedUser || updatedUser.id !== user?.id) return endSession();
            if (updatedUser.workspaceScope !== user.workspaceScope) return endSession();
            setUser(updatedUser);
          }
        }
      } catch {
        // The page continues to show its own error if the refresh fails.
      } finally {
        pending = null;
      }
    };
    window.addEventListener(PAGE_PERMISSION_DENIED_EVENT, refreshAccess);
    const stopWatching = watchSession(refreshAccess);
    return () => {
      stopWatching();
      window.removeEventListener(PAGE_PERMISSION_DENIED_EVENT, refreshAccess);
      pending?.abort();
    };
  }, [state, user?.id]);

  const submitLogin = async (username: string, password: string) => {
    stopBackground();
    forgetAccess();
    revokeWorkspace();
    setSubmitting(true);
    setLoginError(null);
    try {
      const result = await getJson<{ user: SessionUser }>("/api/v1/auth/login", { body: JSON.stringify({ username, password }), headers: { "Content-Type": "application/json" }, method: "POST" });
      markSignOut(false);
      if (Array.isArray(result?.user?.permissions)) {
        setUser(result.user);
        clearPages();
        setState("authenticated");
      } else {
        await loadSession();
      }
    } catch (error) {
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      setLoginError(status === 401 ? "invalidCredentials" : status === 429 ? "loginThrottled" : "unavailable");
    } finally {
      setSubmitting(false);
    }
  };

  const logout = useCallback(async () => {
    markSignOut(true);
    stopBackground();
    forgetAccess();
    revokeWorkspace();
    setState("signingOut");
    setUser(null);
    clearPages();
    try {
      const csrf = await getJson<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!csrf?.csrfToken) throw new Error("Missing CSRF token");
      const result = await getJson<{ success: true }>("/api/v1/auth/logout", { signal: AbortSignal.timeout(8000), headers: { "x-csrf-token": csrf.csrfToken }, method: "POST" });
      if (result?.success !== true) throw new Error("Unconfirmed logout");
      markSignOut(false);
      setState("anonymous");
    } catch {
      // An authentication failure may already have ended the session.
      setState(current => current === "signingOut" ? "logoutFailed" : current);
    }
  }, []);

  useEffect(() => {
    if (pendingSignOut()) void logout();
    else void loadSession();
  }, [loadSession, logout]);

  useEffect(() => {
    if (state !== "logoutFailed") return;
    const retry = () => {
      if (pendingSignOut()) void logout();
      else setState("anonymous");
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state, logout]);

  if (state === "checking") return <Box component="main" sx={{ alignItems: "center", display: "flex", justifyContent: "center", minHeight: "calc(100vh - var(--install-height, 0px))", p: 2 }}><Box sx={{ maxWidth: 520, width: "100%" }}><LoadingState message={t("loadingDescription")} title={t("loadingTitle")} /></Box></Box>;
  if (state === "anonymous") return <LoginScreen busy={submitting} error={loginError ? t(loginError) : null} onSubmit={submitLogin} />;
  if (state === "authenticated" && user) return <ApplicationShell key={user.workspaceScope ?? user.id} onLogout={logout} user={user} />;
  const failedLogout = state === "logoutFailed";
  return (
    <Box component="main" sx={{ alignItems: "center", display: "flex", justifyContent: "center", minHeight: "calc(100vh - var(--install-height, 0px))", p: 2 }}>
      <Box sx={{ maxWidth: 520, width: "100%" }}>
        {state === "signingOut" ? <Typography role="status">{t("signingOut")}</Typography> :
          <SectionCard>
            <ErrorState
              title={t(failedLogout ? "logoutFailed" : "sessionError")}
              message={t(failedLogout ? "logoutRetryHint" : "sessionRetryHint")}
              action={<Button onClick={() => void (failedLogout ? logout() : loadSession())} variant="contained">{t("retry")}</Button>}
            />
          </SectionCard>}
      </Box>
    </Box>
  );
}
