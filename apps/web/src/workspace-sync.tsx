import { renewBackground } from "./background-client";
import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { imagePath } from "./sync-contract";
import { Alert, Box, Button, LinearProgress, Snackbar, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { CATALOG_CHANGED, WORKFLOW_CHANGED, endSession } from "./session-events";
import { clearPages, invalidatePages, pageClient } from "./data-pages";
import { CHANGED, GRANT, SYNCED, current, discardWork, listWork, prunePages, rememberWorkspace,
  storedGrant, syncWork, type WorkspaceUser, type Work } from "./workspace-store";

export function useWorkspaceSync(user: WorkspaceUser & { offlineBoot?: boolean }, dedicated: boolean, online: boolean) {
  const scope = dedicated ? undefined : user.workspaceScope;
  const freshLogin = useRef(!user.offlineBoot);
  const [installed, setInstalled] = useState("");
  const [connected, setConnected] = useState(false);
  const result = useLiveQuery(async () => {
    if (!scope) return;
    try { return { scope, rows: await listWork(scope) }; }
    catch { return { scope, rows: [] as Work[], unavailable: true }; }
  }, [scope]);
  const rows = result && result.scope === scope ? result.rows : [];
  useEffect(() => {
    if (scope && result?.scope === scope && result.unavailable) {
      current.storageError = true;
      render(n => n + 1);
    }
  }, [scope, result]);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [, render] = useState(0);

  useLayoutEffect(() => {
    if (!scope) return;
    current.scope = scope;
    current.storageError = false;
    current.stale = false;
    if (!user.offlineBoot) rememberWorkspace(user);
    setInstalled(scope);
    const storage = (event: StorageEvent) => {
      if ((event.key === GRANT || event.key === null) && storedGrant()?.user.workspaceScope !== scope) endSession();
    };
    const synced = () => {
      void pageClient.invalidateQueries();
      setRevision(n => n + 1);
    };
    const update = () => render(n => n + 1);
    const catalogChanged = () => {
      if (current.connected) void invalidatePages("catalog","master","reference");
    };
    const workflowChanged = () => {
      if (current.connected) void invalidatePages("queue","reports","requests","purchases");
    };
    window.addEventListener(CATALOG_CHANGED,catalogChanged);
    window.addEventListener(WORKFLOW_CHANGED,workflowChanged);
    window.addEventListener("storage", storage);
    window.addEventListener(SYNCED, synced);
    window.addEventListener(CHANGED, update);
    update();
    void prunePages().catch(() => undefined);
    return () => {
      current.scope = "";
      current.connected = false;
      clearPages();
      window.removeEventListener(CATALOG_CHANGED,catalogChanged);
      window.removeEventListener(WORKFLOW_CHANGED,workflowChanged);
      window.removeEventListener("storage", storage);
      window.removeEventListener(SYNCED, synced);
      window.removeEventListener(CHANGED, update);
    };
  }, [scope]);

  useLayoutEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    const setLive = (value: boolean) => {
      current.connected = value;
      setConnected(value);
    };
    const verify = async () => {
      try {
        const res = await fetch("/api/v1/auth/me", { credentials: "same-origin", cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
        if (signal.aborted) return;
        if ([401,403].includes(res.status)) return endSession();
        if (!res.ok) throw new Error();
        const { user: next } = await res.json();
        if (signal.aborted) return;
        if (next?.id !== user.id || next?.workspaceScope !== scope) return endSession();
        rememberWorkspace(next);
        renewBackground(user.id, undefined, scope);
        const resumed = !current.connected || current.stale;
        current.stale = false;
        setLive(true);
        if (resumed) {
          void pageClient.invalidateQueries();
          setRevision(n => n + 1);
        }
        timer = window.setTimeout(verify, 240000);
      } catch {
        if (signal.aborted) return;
        setLive(false);
        timer = window.setTimeout(verify, 5000);
      }
    };
    if (online && freshLogin.current) {
      setLive(true);
      timer = window.setTimeout(verify, 240000);
    } else {
      setLive(false);
      if (online) void verify();
    }
    freshLogin.current = false;
    const check = () => {
      if (!current.connected && storedGrant()?.user.workspaceScope !== scope) endSession();
    };
    const expiry = window.setInterval(check, 10000);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearInterval(expiry);
      document.removeEventListener("visibilitychange", check);
      current.connected = false;
    };
  }, [scope, online, retry]);

  const head = rows.find(row => !row.problem)?.key;
  useEffect(() => {
    if (!head || !scope || !connected || !online) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let attempts = 0;
    const flush = async () => {
      setBusy(true);
      setFailed(false);
      try {
        const run = () => syncWork(scope, signal);
        if (navigator.locks) await navigator.locks.request("rom-sync:" + scope, { signal }, run);
        else await run();

      } catch {
        if (!signal.aborted) {
          setFailed(true);
          timer = window.setTimeout(flush, Math.min(60000, 2000 * 2 ** Math.min(attempts++, 5)));
        }
      } finally { if (!signal.aborted) setBusy(false); }
    };
    void flush();
    return () => { controller.abort(); window.clearTimeout(timer); setBusy(false); };
  }, [head, connected, online, scope, retry]);

  const enabled = !!scope && scope === installed;
  return {
    enabled, ready: !scope || enabled, live: scope ? enabled && online && connected : online,
    rows: enabled ? rows : [], busy, revision, failed, retry: () => setRetry(n => n + 1),
  };
}

export function SyncNotice({ state }: {state: ReturnType<typeof useWorkspaceSync>}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState("");
  const { rows, live, busy, failed } = state;
  const problem = rows.some(row => row.problem);
  if (!state.enabled || (live && !rows.length && !current.storageError && !current.stale)) return null;
  const head = rows.find(row => !row.problem);
  const photo = rows.find(row => !row.problem && imagePath.test(row.path));
  const uploading = photo && photo === head && live && !failed;
  const rejected = rows.find(row => row.problem && imagePath.test(row.path));
  return <>
    {uploading && <Snackbar open anchorOrigin={{vertical: "bottom", horizontal: "center"}}>
      <Box role="status" sx={{ bgcolor: "background.paper", color: "text.primary", borderRadius: 2, p: 2, boxShadow: 5,
        width: 360, maxWidth: "100%", overflowWrap: "anywhere" }}>
        <Typography variant="body2">{t("photoUploading")} <bdi>{photo.label}</bdi></Typography>
        <LinearProgress aria-label={t("photoUploading")} sx={{mt:1}} />
      </Box>
    </Snackbar>}
    <Alert sx={{mb: 1}} severity={problem || failed || current.storageError ? "warning" : "info"}>
    {rejected && <div>{t("photoRejected")} <bdi>{rejected.label}</bdi></div>}
    {photo && !uploading && <div>{t("photoWaiting")} · <bdi>{photo.label}</bdi></div>}
    {current.storageError && <div>{t("cartStorage")}</div>}
    {(!live || current.stale) && <div>{t("offlineWorkspace")}</div>}
    {rows.length > 0 && <>
      <strong>{t(problem ? "reviewPending" : failed ? "cartNetwork" : busy ? "cartSaving" : "cartLocal")} ({rows.length})</strong>
      <Button onClick={() => setOpen(!open)}>{t(open ? "close" : "pendingList")}</Button>
      {open && rows.map(row => <Box key={row.key} sx={{mt:1}}>
        <Typography variant="body2" dir="auto">{row.label} · {new Date(row.created).toLocaleString()}</Typography>
        {typeof row.body.reason === "string" && <Typography variant="body2" dir="auto">{row.body.reason}</Typography>}
        {(row.body.requestedQuantity != null || row.body.quantity != null) &&
          <Typography variant="body2">{t("quantity")} {String(row.body.requestedQuantity ?? row.body.quantity)}
            {row.body.unitCost != null && <> × {String(row.body.unitCost)} · {String(row.body.purchasedOn ?? "")} {String(row.body.invoiceReference ?? "")}</>}
          </Typography>}
        {row.problem && <>
          <Typography variant="body2">{t("offlineConflict")} ({row.problem})</Typography>
          <Button color="warning" onClick={() => {
            if (confirm !== row.key) return setConfirm(row.key);
            void discardWork(row.key).catch(() => { current.storageError = true; });
            setConfirm("");
          }}>{t(confirm === row.key ? "confirmDiscard" : "discardLocal")}</Button>
        </>}
      </Box>)}
    </>}
    {!busy && (!live || failed || current.stale) && <Button onClick={state.retry}>{t("retry")}</Button>}
    </Alert>
  </>;
}
