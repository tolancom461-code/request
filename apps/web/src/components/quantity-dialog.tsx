import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Select, Typography } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import DialpadIcon from "@mui/icons-material/Dialpad";
import RemoveIcon from "@mui/icons-material/Remove";
import BackspaceOutlinedIcon from "@mui/icons-material/BackspaceOutlined";
import AddShoppingCartOutlinedIcon from "@mui/icons-material/AddShoppingCartOutlined";
import { branchName as localized } from "../branch-name";
import type { CatalogItem, ItemUnit } from "./cart-commands";
import { CatalogImage } from "./catalog-image";
import { BusyButton } from "./foundation";

export function validQuantity(value: string) {
  return /^\d{1,12}(\.\d{1,6})?$/.test(value) && Number(value) > 0;
}

// Step only the whole part so even the sixth decimal place survives at large quantities.
function step(value: string, delta: number) {
  const [whole, fraction] = value.split(".");
  return String(Number(whole) + delta) + (fraction ? "." + fraction : "");
}

type Props = {
  title: string;
  name: string;
  item?: CatalogItem;
  editing?: boolean;
  syncError: ReactNode;
  error: string | null;
  busy: boolean;
  units: ItemUnit[];
  unitId: string;
  setUnitId: (id: string) => void;
  quantity: string;
  setQuantity: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
};

const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "Backspace"];

export function QuantityDialog({ title, name, item, editing, syncError, error, busy, units, unitId,
  setUnitId, quantity, setQuantity, onClose, onSave }: Props) {
  const { t, i18n } = useTranslation();
  const quantityButton = useRef<HTMLButtonElement>(null);
  const [padOpen, setPadOpen] = useState(false);
  const [replace, setReplace] = useState(true);
  const invalid = !validQuantity(quantity);
  const less = step(quantity, -1);
  const more = step(quantity, 1);

  function enter(key: string) {
    if (busy) return;
    if (key === "+" || key === "-") {
      const next = key === "+" ? more : less;
      if (validQuantity(next)) {
        setQuantity(next);
        setReplace(true);
      }
      return;
    }
    const current = replace ? "" : quantity;
    if (key === "Backspace") setQuantity(quantity.slice(0, -1));
    else if (key === ".") {
      if (!current.includes(".")) setQuantity((current || "0") + ".");
    } else if (current.length < 20) setQuantity((current === "0" ? "" : current) + key);
    setReplace(false);
  }

  function handleKey(event: KeyboardEvent) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const key = [",", "٫"].includes(event.key) ? "."
      : /^[٠-٩۰-۹]$/.test(event.key) ? String(event.key.charCodeAt(0) & 15) : event.key;
    if (keys.includes(key) || key === "+" || key === "-") {
      event.preventDefault();
      // A step button can become disabled mid-entry at either numeric limit.
      // Keep subsequent digits directed to the quantity control.
      quantityButton.current?.focus({ preventScroll: true });
      if (!event.repeat) enter(key);
    } else if (event.repeat && (key === "Enter" || key === " ")) event.preventDefault();
  }

  return (
    <Dialog open fullWidth maxWidth="xs" transitionDuration={0} onClose={onClose}
      sx={{
        "& .MuiDialog-container": { alignItems: "flex-start", justifyContent: "center" },
        "& .MuiDialog-paper": {
          mt: "max(12px, env(safe-area-inset-top))", mx: 1.5, mb: 1.5, width: "calc(100% - 24px)",
          maxHeight: "calc(100dvh - max(12px, env(safe-area-inset-top)) - max(12px, env(safe-area-inset-bottom)))",
        },
        "& button": { touchAction: "manipulation", minHeight: 44 },
      }}>
      <DialogTitle sx={{ textAlign: "center", py: 1, fontSize: "1rem" }}>{title}</DialogTitle>
      <DialogContent sx={{ px: 2, pb: 1 }}>
        {syncError}
        {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
        <Box sx={{ display: "grid", gap: 1, textAlign: "center", gridTemplateColumns: "minmax(0,1fr)" }}>
          {item && (item.imageUrl || item.localImage) && (
            <Box sx={{ height: padOpen ? "clamp(64px, 12dvh, 120px)" : "clamp(130px, 30dvh, 260px)" }}>
              <CatalogImage item={item} key={item.imageUrl} alt={name} />
            </Box>
          )}
          <Typography sx={{ fontWeight: 800, fontSize: "1.15rem", overflowWrap: "anywhere" }}>{name}</Typography>
          <Box dir="ltr" onKeyDown={handleKey}>
            <Box sx={{ display: "grid", gridTemplateColumns: "52px minmax(0,1fr) 52px", gap: 1,
              "& button": { minWidth: 0, height: 52, px: 0.5 } }}>
              <Button variant="outlined" aria-label={t("qtyMinus")} disabled={busy || !validQuantity(less)} onClick={() => enter("-")}>
                <RemoveIcon />
              </Button>
              <Button ref={quantityButton} autoFocus variant="outlined" aria-expanded={padOpen} aria-invalid={invalid} aria-label={t("quantity")}
                disabled={busy} onClick={() => { setPadOpen(!padOpen); setReplace(true); }}
                startIcon={quantity.length < 10 ? <DialpadIcon /> : undefined}
                sx={{ fontSize: quantity.length > 10 ? "1rem" : "1.5rem", fontVariantNumeric: "tabular-nums", lineHeight: 1.1, overflowWrap: "anywhere" }}>
                <span aria-live="polite" dir="ltr">{quantity || "—"}</span>
              </Button>
              <Button variant="contained" aria-label={t("qtyPlus")} disabled={busy || !validQuantity(more)} onClick={() => enter("+")}>
                <AddIcon />
              </Button>
            </Box>
            {padOpen && <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 0.5, mt: 1 }}>
              {keys.map(key => (
                <Button key={key} variant="outlined" disabled={busy} onClick={() => enter(key)}
                  aria-label={key === "Backspace" ? t("qtyBackspace") : key} sx={{ fontSize: "1.1rem", py: 0.5, minWidth: 0 }}>
                  {key === "Backspace" ? <BackspaceOutlinedIcon /> : key}
                </Button>
              ))}
            </Box>}
          </Box>
          {invalid && <Typography role="alert" color="error" variant="body2">{t("invalidRequestQuantity")}</Typography>}
          {units.length === 1 && units[0]?.id === unitId
            ? <Typography>{t("unit")} · {localized(units[0], i18n.language)}</Typography>
            : <FormControl size="small" sx={{ mt: 0.5 }}>
                <InputLabel id="request-unit">{t("unit")}</InputLabel>
                <Select label={t("unit")} labelId="request-unit" onChange={event => setUnitId(event.target.value)} value={unitId}>
                  {units.map(unit => <MenuItem key={unit.id} value={unit.id}>{unit.code} · {localized(unit, i18n.language)}</MenuItem>)}
                </Select>
              </FormControl>}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 2, pb: 1.5 }}>
        <Button onClick={onClose}>{t("cancel")}</Button>
        <BusyButton busy={busy} disabled={!unitId || invalid} onClick={onSave} sx={{ flex: 1 }}
          startIcon={editing ? undefined : <AddShoppingCartOutlinedIcon />} variant="contained">
          {editing ? t("save") : t("addToCart")}
        </BusyButton>
      </DialogActions>
    </Dialog>
  );
}
