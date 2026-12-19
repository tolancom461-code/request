import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Dialog, DialogContent, DialogTitle, Stack, Typography } from "@mui/material";
import SyncOutlinedIcon from "@mui/icons-material/SyncOutlined";
import { CART_RETRY, CART_UPDATED, pendingCartState } from "./cart-storage";

function subscribe(refresh: () => void) {
  window.addEventListener(CART_UPDATED, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(CART_UPDATED, refresh);
    window.removeEventListener("storage", refresh);
  };
}

type Props = {
  actor: string;
  online: boolean;
  canOpenCart: boolean;
  onClose: () => void;
  onSignOut: () => Promise<void>;
};

export function CartSignOutDialog({ actor, online, canOpenCart, onClose, onSignOut }: Props) {
  const { t } = useTranslation();
  const pending = useSyncExternalStore(subscribe, () => pendingCartState(actor));
  const submitting = pending === "submission";

  function sync() {
    onClose();
    // Let POS show the actual server response, or any conflict requiring review.
    // If POS is not mounted, its normal startup restores the saved queue.
    if (window.location.hash !== "#/requisitions") window.location.hash = "#/requisitions";
    window.dispatchEvent(new CustomEvent(CART_RETRY, { detail: actor }));
  }

  return (
    <Dialog open fullWidth maxWidth="xs" onClose={onClose}
      aria-labelledby="cart-exit-title" aria-describedby="cart-exit-description">
      <DialogTitle id="cart-exit-title">{t(pending ? "exitPendingTitle" : "exitClearTitle")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Alert severity={pending ? "warning" : "success"} id="cart-exit-description">
            {t(!pending ? "exitClear" : pending === "unknown" ? "exitUnknown" :
              submitting ? "exitSubmission" : "exitEdits")}
          </Alert>
          {pending && pending !== "unknown" && <>
            <Typography variant="body2">{t("exitSyncPaused")}</Typography>
            {canOpenCart && <>
              {!online && <Typography role="status" color="text.secondary" variant="body2">
                {t("exitOffline")}
              </Typography>}
              <Button variant="contained" startIcon={<SyncOutlinedIcon />} disabled={!online} onClick={sync}>
                {t(submitting ? "exitSyncOrders" : "exitSyncCart")}
              </Button>
            </>}
          </>}
          <Button variant="outlined" autoFocus onClick={onClose}>{t("exitReturn")}</Button>
          <Button color={pending ? "error" : "primary"} onClick={() => {
            onClose();
            void onSignOut();
          }}>{t(pending ? "exitAnyway" : "signOut")}</Button>
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
