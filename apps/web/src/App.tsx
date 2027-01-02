import { lazy, Suspense, useLayoutEffect, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, Button, Typography } from "@mui/material";
import { ErrorState, LoadingState, SectionCard } from "./components/foundation";
import { stopBackground } from "./background-client";
import { watchAppUpdates } from "./app-updates";
import { clearPages, PageProgress } from "./data-pages";
import { accountDisabled, endSession, PAGE_PERMISSION_DENIED_EVENT, SESSION_EXPIRED_EVENT, watchSession } from "./session-events";
import { getJson, type SessionUser } from "./session-api";
import { landingScreen } from "./workspace-screens";
import { revokeWorkspace, storedGrant } from "./workspace-store";
import { branchAccess, forgetAccess } from "./branch-cache";

const LoginScreen = lazy(async () => ({ default: (await import("./login-screen")).LoginScreen }));
const ApplicationShell = lazy(() => import("./application-shell"));

type AuthState = "checking" | "anonymous" | "authenticated" | "error" | "signingOut" | "logoutFailed";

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

export function App() {
  const { t } = useTranslation();
  const [state, setState] = useState<AuthState>("checking");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loginError, setLoginError] = useState<"invalidCredentials" | "loginThrottled" | "unavailable" | "sessionExpired" | "accountDisabled" | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (state !== "authenticated" || !user) return;
    const load = landingScreen(window.location.hash, user.permissions, user.roles);
    if (load) void load().catch(() => undefined);
  }, [state, user?.id, user?.workspaceScope, user?.permissions, user?.roles]);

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
        setUser({ id: cached.actor, username: cached.username, email: null, offlineBoot: true, posBranchId: cached.branchId, workspaceScope: cached.workspaceScope,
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
    const resumingBranch = !!(user?.offlineBoot && user.posBranchId);
    let retry: number | undefined;
    const refreshAccess = async (event?: Event) => {
      if (event?.type === PAGE_PERMISSION_DENIED_EVENT) clearPages();
      if (pending) return;
      window.clearTimeout(retry);
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await fetch("/api/v1/auth/me", { cache: "no-store", credentials: "same-origin",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          const error = await response.json().catch(() => null);
          if (!controller.signal.aborted) endSession(accountDisabled(error));
        } else if (response.ok) {
          const { user: updatedUser } = await response.json() as { user: SessionUser | null };
          if (!controller.signal.aborted) {
            if (!updatedUser || updatedUser.id !== user?.id) return endSession();
            if (resumingBranch && (updatedUser.posBranchId !== user.posBranchId ||
              updatedUser.roles?.length !== 1 || updatedUser.roles[0] !== "branch_employee" ||
              !updatedUser.permissions?.includes("branch.read") || !updatedUser.permissions.includes("request.submit") ||
              !updatedUser.workspaceScope)) return endSession();
            // Older POS snapshots lack the scope hash. Accept it once, only for
            // the same server-confirmed employee and branch. All later checks are strict.
            const legacyBranch = resumingBranch && user.workspaceScope === undefined;
            if (!legacyBranch && updatedUser.workspaceScope !== user.workspaceScope) return endSession();
            setUser(updatedUser);
          }
        } else if (resumingBranch) throw new Error("Session unavailable");
      } catch {
        if (resumingBranch && !controller.signal.aborted && navigator.onLine)
          retry = window.setTimeout(refreshAccess, 5000);
      } finally {
        pending = null;
      }
    };
    window.addEventListener(PAGE_PERMISSION_DENIED_EVENT, refreshAccess);
    const stopWatching = watchSession(refreshAccess);
    // A failed startup request may leave navigator.onLine true without an online event.
    if (resumingBranch && navigator.onLine) retry = window.setTimeout(refreshAccess, 5000);
    return () => {
      window.clearTimeout(retry);
      stopWatching();
      window.removeEventListener(PAGE_PERMISSION_DENIED_EVENT, refreshAccess);
      pending?.abort();
    };
  }, [state, user?.id, user?.offlineBoot, user?.posBranchId, user?.workspaceScope]);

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
  if (state === "anonymous") return <Suspense fallback={<PageProgress />}><LoginScreen busy={submitting} error={loginError ? t(loginError) : null} onSubmit={submitLogin} /></Suspense>;
  if (state === "authenticated" && user) return <Suspense fallback={<PageProgress />}><ApplicationShell key={user.posBranchId ? user.id : user.workspaceScope ?? user.id} onLogout={logout} user={user} /></Suspense>;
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
