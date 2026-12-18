import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { CART_UPDATED } from "./cart-storage";
import { CHANGED } from "./workspace-store";
import { collectPending, decryptBackup, deriveSecret, encryptBackup, restorePending, type Owner } from "./pending-backup";
import { canManage, chooseFolder, configured, grantFolder, refreshFolder, setFolder, type Setting } from "./backup-folder";

type Props = Owner & { open: boolean; show: (value:boolean) => void; live:boolean };
export function BackupDialog({actor, branch, cart, scope, open, show, live}:Props) {
  const {t} = useTranslation();
  const owner = useMemo(() => ({actor,branch,cart,scope}), [actor,branch,cart,scope]);
  const [enabled,enable] = useState(() => configured(scope));
  const [setting,configure] = useState<Setting>();
  const [warning,warn] = useState("");
  const [password,pass] = useState("");
  const [repeat,confirm] = useState("");
  const [status,message] = useState("");
  const [busy,working] = useState(false);
  const [count,total] = useState(0);
  const [refresh,tick] = useState(0);
  const [preview,review] = useState<Awaited<ReturnType<typeof decryptBackup>>>();
  const active = useRef(false);
  const valid = password.trim().length >= 12;
  const ready = valid && password === repeat;
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, [owner]);

  useEffect(() => {
    if (!open && !enabled) return;
    let cancelled = false, running = false, again = false;
    const check = async () => {
      if (running) { again = true; return; }
      running = true;
      try {
        const automatic = configured(scope);
        if (automatic !== enabled) { enable(automatic); return; }
        if (automatic) {
          const result = await refreshFolder(owner, () => !cancelled && active.current);
          if (cancelled) return;
          configure(result.setting);
          warn(result.denied ? "backupPermission" : "");
        }
        if (open) {
          const data = await collectPending(owner);
          if (!cancelled) total(data.count);
        }
      } catch { if (!cancelled) warn("backupFailed"); }
      finally {
        running = false;
        if (again && !cancelled) { again = false; void check(); }
      }
    };
    void check();
    const events = [CART_UPDATED, CHANGED, "storage", "focus", "pageshow"];
    for (const event of events) window.addEventListener(event,check);
    const timer = window.setInterval(check,30000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      for (const event of events) window.removeEventListener(event,check);
    };
  }, [owner,open,enabled,scope,refresh]);

  const clear = () => { pass(""); confirm(""); review(undefined); message(""); };
  const close = () => { if (!busy) { clear(); show(false); } };
  const run = async (fn: () => Promise<void>) => {
    working(true);
    message("");
    try { await fn(); }
    catch (error) { if ((error as Error).name !== "AbortError") message("backupFailed"); }
    finally { working(false); }
  };
  const setup = () => run(async () => {
    const dir = await chooseFolder();
    const secret = await deriveSecret(password);
    if (!active.current) return;
    const entry = {dir, secret, name: "ROM-" + crypto.randomUUID() + ".romq"};
    await setFolder(scope,entry);
    configure(entry);
    enable(true);
    clear();
  });
  const manual = () => run(async () => {
    const secret = await deriveSecret(password);
    const data = await collectPending(owner);
    if (!data.count) { message("backupEmpty"); return; }
    const blob = await encryptBackup(data, secret);
    if (!active.current) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "ROM-manual-" + Date.now() + ".romq";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    clear();
    message("backupCheck");
  });
  const restore = () => run(async () => {
    if (!live || !preview) return;
    await restorePending(preview.data,owner,() => active.current);
    window.location.reload();
  });

  return <>
    {warning && !open && <Alert severity="warning" action={<Button onClick={() => show(true)}>{t("backupTitle")}</Button>}>{t(warning)}</Alert>}
    <Dialog open={open} onClose={close} maxWidth="sm" fullWidth>
      <DialogTitle>{t("backupTitle")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography>{t("backupCount")} · {count}</Typography>
          {warning && <Alert severity="warning">{t(warning)}</Alert>}
          {enabled && setting && <>
            <Typography variant="body2" dir="auto">{setting.dir.name} / {setting.name}</Typography>
            {setting.saved && <Typography>{t("backupSaved")} · {new Date(setting.saved).toLocaleString()}</Typography>}
            {warning === "backupPermission" && <Button disabled={busy} onClick={() => run(async () => {
              await grantFolder(setting); tick(n => n+1);
            })}>{t("backupGrant")}</Button>}
          </>}
          {enabled && <Button disabled={busy} onClick={() => run(async () => {
            await setFolder(scope,null);
            warn(""); enable(false); configure(undefined); clear();
          })}>{t("backupStop")}</Button>}
          {!preview ? <>
            <Typography variant="body2">{t("backupHint")}</Typography>
            <TextField disabled={busy} label={t("backupPhrase")} type="password" autoComplete="new-password" value={password}
              onChange={e => pass(e.target.value)} />
            <TextField disabled={busy} label={t("backupRepeat")} type="password" autoComplete="new-password" value={repeat}
              error={!!repeat && password !== repeat} onChange={e => confirm(e.target.value)} />
            {canManage() && !enabled && <Button disabled={busy || !ready} variant="contained" onClick={setup}>{t("backupAuto")}</Button>}
            <Alert severity="info">{t("backupManualHint")}</Alert>
            <Button variant="outlined" disabled={busy || !ready || !count} onClick={manual}>{t("backupManual")}</Button>
            <Typography variant="body2">{t("backupRestoreHint")}</Typography>
            <Button component="label" disabled={busy || !valid || !!count || !live}>{t("backupOpen")}
              <input hidden type="file" disabled={busy || !valid || !!count || !live}
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void run(async () => {
                    const result = await decryptBackup(file,password,owner);
                    clear();
                    review(result);
                  });
                }} />
            </Button>
          </> : <>
            <Alert severity="warning">{t("backupReview")} · {preview.data.count} · {new Date(preview.saved).toLocaleString()}</Alert>
            {preview.data.work.map(row => <Typography key={row.key}>{row.label}</Typography>)}
            {preview.data.carts.map(cart => <Typography key={cart.branch.id}>{String(JSON.parse(cart.raw).branch.code)}</Typography>)}
            <Button disabled={busy || !!count || !live} variant="contained" onClick={restore}>{t("backupRestore")}</Button>
            <Button disabled={busy} onClick={clear}>{t("cancel")}</Button>
          </>}
          {status && <Alert severity={status === "backupFailed" ? "error" : "info"}>{t(status)}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions><Button disabled={busy} onClick={close}>{t("close")}</Button></DialogActions>
    </Dialog>
  </>;
}
