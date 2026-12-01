import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Box,
  Button,
  LinearProgress,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import { SectionCard } from "./foundation";
import { api } from "./item-setup-api";
import { OpeningPurchasesDialog, type OpeningPurchaseSupplier, type OpeningPurchaseUnit } from "./item-setup-opening-purchases";

const HistoricalDocumentDialog = lazy(() => import("./historical").then(module => ({ default: module.HistoricalDocumentDialog })));

type HistoricalPrice = {
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  unitCode: string;
  taxLabel: string | null;
  lastCost: string | null;
  averageCost: string | null;
  lastPurchasedAt: string | null;
  purchaseCount: number;
  pricedCount?: number;
};

type PurchaseHistory = {
  comparisonScope?: "all-time-operational";
  unitCode: string;
  suppliers: Array<{
    id: string;
    code: string;
    name: string;
    lastCost: string | null;
    averageCost: string | null;
    lastPurchasedAt: string | null;
  }>;
  purchases: Array<{
    id: string;
    supplierId: string;
    supplierCode: string;
    supplierName: string;
    quantity: string | null;
    unitCode: string;
    unitCost: string | null;
    purchasedOn: string | null;
    invoiceReference: string | null;
    source: "opening" | "warehouse" | "historical";
    documentId?: string | null;
    documentNumber?: string | null;
    sourceUrl?: string | null;
    sourceRow?: number | null;
    taxLabel?: string | null;
  }>;
  historicalPrices?: HistoricalPrice[];
  openingSuppliers: OpeningPurchaseSupplier[];
  units: OpeningPurchaseUnit[];
  page: number;
  pageSize: number;
  total: number;
};

function validRange(from: string, to: string) {
  const valid = (input: string) => {
    if (!input) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return false;
    const date = new Date(`${input}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input;
  };
  return valid(from) && valid(to) && (!from || !to || from <= to);
}

function sourceLink(input: string | null | undefined) {
  if (!input) return null;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && url.hostname === "tolan.dgtera.com" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

const supplierLabel = (code: string, name: string) => code.startsWith("HIST-SUP-") || !code ? name : `${code} · ${name}`;

export function ItemPurchaseHistory({
  itemId,
  itemLabel,
  online,
  version,
}: {
  itemId: string;
  itemLabel: string;
  online: boolean;
  version: number;
}) {
  const { t } = useTranslation();
  const [supplierId, setSupplierId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [period, setPeriod] = useState({ from: "", to: "" });
  const [page, setPage] = useState(1);
  const [response, setResponse] = useState<{
    itemId: string;
    queryKey: string;
    history: PurchaseHistory;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [opening, setOpening] = useState(false);
  const [openingSaved, setOpeningSaved] = useState(false);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const queryKey = JSON.stringify([itemId, supplierId, period.from, period.to, page]);

  useEffect(() => {
    if (!online) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page) });
    if (supplierId) query.set("supplierId", supplierId);
    if (period.from) query.set("from", period.from);
    if (period.to) query.set("to", period.to);
    setLoading(true);
    setFailed(false);
    void api<PurchaseHistory>(
      `/api/v1/admin/item-setup/items/${itemId}/purchase-history?${query}`,
      { signal: controller.signal }
    )
      .then(result => {
        if (controller.signal.aborted) return;
        setResponse({ itemId, queryKey, history: result });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [itemId, online, page, retry, supplierId, version, period.from, period.to, queryKey]);

  const history = response?.queryKey === queryKey ? response.history : undefined;
  const suppliers = response?.itemId === itemId ? response.history.suppliers : [];
  if (!online && !history) return null;
  const matchingPage = response?.queryKey === queryKey && history?.page === page;
  const totalPages = matchingPage ? Math.ceil(history.total / history.pageSize) : 0;
  const canEnterOpening = Boolean(history?.openingSuppliers?.length && history.units?.length);
  const rangeValid = validRange(from, to);
  return (
    <Box sx={{ mt: 2 }}>
      <SectionCard title={t("setup.purchaseHistory")} action={canEnterOpening && (
        <Button variant="outlined" disabled={!online || loading} onClick={() => { setOpeningSaved(false); setOpening(true); }}>
          {t("setup.openingPurchases")}
        </Button>
      )}>
        <Box component="form" onSubmit={event => {
          event.preventDefault();
          if (!online || loading || !rangeValid) return;
          setPeriod({ from, to });
          setPage(1);
        }} sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2, mb: 2 }}>
          <TextField
            select
            label={t("setup.historySupplier")}
            value={supplierId}
            disabled={!online || loading}
            onChange={event => { setSupplierId(event.target.value); setPage(1); }}
            sx={{ width: "min(100%, 320px)" }}
          >
            <MenuItem value="">{t("setup.allHistorySuppliers")}</MenuItem>
            {suppliers.map(supplier => <MenuItem key={supplier.id} value={supplier.id}>
              {supplierLabel(supplier.code, supplier.name)}
            </MenuItem>)}
            {supplierId && !suppliers.some(supplier => supplier.id === supplierId) && (
              <MenuItem value={supplierId}>{t("setup.selectedHistorySupplier")}</MenuItem>
            )}
          </TextField>
          <TextField type="date" label={t("setup.historyFrom")} value={from} disabled={!online}
            onChange={event => setFrom(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
          <TextField type="date" label={t("setup.historyTo")} value={to} disabled={!online}
            onChange={event => setTo(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
          <Button type="submit" variant="outlined" disabled={!online || loading || !rangeValid}>{t("apply")}</Button>
        </Box>
        {!rangeValid && <Alert severity="warning" sx={{ mb: 2 }}>{t("setup.historyInvalidRange")}</Alert>}
        {loading && <LinearProgress aria-label={t("loadingTitle")} />}
        {failed && (
          <Alert
            severity="error"
            action={
              <Button disabled={!online} onClick={() => setRetry(value => value + 1)}>
                {t("retry")}
              </Button>
            }
          >
            {t("setup.purchaseHistoryFailed")}
          </Alert>
        )}
        {openingSaved && <Alert severity="success" sx={{ mb: 2 }}>{t("setup.openingSaved")}</Alert>}
        {history && (
          <Box sx={{ display: "grid", minWidth: 0, gap: 2 }}>
            {!loading && !failed && matchingPage && (
              history.purchases.length > 0 ? (
                <TableContainer>
                  <Table size="small" aria-label={t("setup.purchaseHistory")}>
                    <TableHead>
                      <TableRow>
                        <TableCell>{t("setup.purchaseDate")}</TableCell>
                        <TableCell>{t("supplier")}</TableCell>
                        <TableCell>{t("quantity")}</TableCell>
                        <TableCell>{t("unit")}</TableCell>
                        <TableCell>{t("setup.actualUnitCost")}</TableCell>
                        <TableCell>{t("setup.historyDocumentNumber")}</TableCell>
                        <TableCell>{t("setup.historyTax")}</TableCell>
                        <TableCell>{t("setup.purchaseSource")}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {history.purchases.map(purchase => (
                        <TableRow key={`${purchase.source}:${purchase.id}`}>
                          <TableCell>{purchase.purchasedOn?.slice(0, 10) ?? "—"}</TableCell>
                          <TableCell>{supplierLabel(purchase.supplierCode, purchase.supplierName)}</TableCell>
                          <TableCell>{purchase.quantity ?? "—"}</TableCell>
                          <TableCell>{purchase.unitCode}</TableCell>
                          <TableCell>{purchase.unitCost ?? "—"}</TableCell>
                          <TableCell>
                            {purchase.source === "historical" && purchase.documentId ? (
                              <Button size="small" onClick={() => setDocumentId(purchase.documentId!)}>{purchase.documentNumber ?? purchase.invoiceReference ?? t("setup.historyOpenDocument")}</Button>
                            ) : purchase.source === "historical" && sourceLink(purchase.sourceUrl) ? (
                              <Button size="small" component="a" href={sourceLink(purchase.sourceUrl)!} target="_blank" rel="noopener noreferrer">{purchase.documentNumber ?? purchase.invoiceReference ?? t("setup.historyOpenDocument")}</Button>
                            ) : purchase.documentNumber ?? purchase.invoiceReference ?? "—"}
                            {purchase.documentNumber && purchase.invoiceReference && purchase.invoiceReference !== purchase.documentNumber && (
                              <Typography variant="caption" sx={{ display: "block" }}>{t("setup.historyReference", { reference: purchase.invoiceReference })}</Typography>
                            )}
                            {purchase.source === "historical" && purchase.sourceRow != null && (
                              <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>{t("setup.historySourceRow", { row: purchase.sourceRow })}</Typography>
                            )}
                          </TableCell>
                          <TableCell>{purchase.source === "historical" ? purchase.taxLabel ?? t("setup.historyTaxMissing") : "—"}</TableCell>
                          <TableCell>{t(purchase.source === "opening" ? "setup.sourceOpening" : purchase.source === "historical" ? "setup.sourceHistorical" : "setup.sourceWarehouse")}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              ) : (
                <Typography color="text.secondary">{t("setup.noPurchaseHistory")}</Typography>
              )
            )}
            {totalPages > 1 && (
              <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
                <Button disabled={!online || loading || page <= 1} onClick={() => setPage(page - 1)}>
                  {t("previous")}
                </Button>
                <Typography variant="body2">{page} / {totalPages}</Typography>
                <Button disabled={!online || loading || page >= totalPages} onClick={() => setPage(page + 1)}>
                  {t("next")}
                </Button>
              </Box>
            )}
            {Boolean(history.unitCode) && history.suppliers.some(supplier => supplier.lastCost != null || supplier.averageCost != null) && (
              <>
                {history.comparisonScope === "all-time-operational" && <Typography variant="subtitle2">{t("setup.operationalPriceSummary")}</Typography>}
                {history.unitCode && (
                  <Typography variant="body2" color="text.secondary">
                    {t("setup.costPerBaseUnit", { unit: history.unitCode })}
                  </Typography>
                )}
                <TableContainer>
                  <Table size="small" aria-label={t("setup.purchaseCostComparison")}>
                    <TableHead>
                      <TableRow>
                        <TableCell>{t("supplier")}</TableCell>
                        <TableCell>{t("setup.lastPurchaseCost")}</TableCell>
                        <TableCell>{t("setup.averagePurchaseCost")}</TableCell>
                        <TableCell>{t("setup.purchaseDate")}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {history.suppliers.map(supplier => (
                        <TableRow key={supplier.id}>
                          <TableCell>{supplierLabel(supplier.code, supplier.name)}</TableCell>
                          <TableCell>{supplier.lastCost ?? "—"}</TableCell>
                          <TableCell>{supplier.averageCost ?? "—"}</TableCell>
                          <TableCell>{supplier.lastPurchasedAt?.slice(0, 10) ?? "—"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              </>
            )}
            {Boolean(history.historicalPrices?.length) && (
              <Box component="details">
                <Box component="summary" sx={{ cursor: "pointer", color: "primary.main", fontWeight: 600 }}>
                  {t("setup.historicalPriceSummary")}
                </Box>
                <Typography variant="body2" color="text.secondary" sx={{ my: 1 }}>{t("setup.historicalPriceBasis")}</Typography>
                <TableContainer>
                  <Table size="small" aria-label={t("setup.historicalPriceSummary")}>
                    <TableHead><TableRow>
                      <TableCell>{t("supplier")}</TableCell><TableCell>{t("unit")}</TableCell><TableCell>{t("setup.historyTax")}</TableCell>
                      <TableCell>{t("setup.lastPurchaseCost")}</TableCell><TableCell>{t("setup.averagePurchaseCost")}</TableCell>
                      <TableCell>{t("setup.purchaseDate")}</TableCell><TableCell>{t("setup.historyPurchaseCount")}</TableCell>
                    </TableRow></TableHead>
                    <TableBody>{history.historicalPrices!.map((price, index) => <TableRow key={`${price.supplierId}:${price.unitCode}:${price.taxLabel}:${index}`}>
                      <TableCell>{supplierLabel(price.supplierCode, price.supplierName)}</TableCell><TableCell>{price.unitCode}</TableCell>
                      <TableCell>{price.taxLabel ?? t("setup.historyTaxMissing")}</TableCell><TableCell>{price.lastCost ?? "—"}</TableCell>
                      <TableCell>{price.averageCost ?? "—"}</TableCell><TableCell>{price.lastPurchasedAt?.slice(0, 10) ?? "—"}</TableCell><TableCell>{price.purchaseCount}
                        {price.pricedCount != null && price.pricedCount !== price.purchaseCount && <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>{t("setup.historyPricedCount", { count: price.pricedCount })}</Typography>}
                      </TableCell>
                    </TableRow>)}</TableBody>
                  </Table>
                </TableContainer>
              </Box>
            )}
          </Box>
        )}
      </SectionCard>
      {documentId && <Suspense fallback={<LinearProgress aria-label={t("loadingTitle")} />}>
        <HistoricalDocumentDialog id={documentId} online={online} onClose={() => setDocumentId(null)} />
      </Suspense>}
      {opening && canEnterOpening && history && (
        <OpeningPurchasesDialog
          itemId={itemId} itemLabel={itemLabel} online={online} suppliers={history.openingSuppliers} units={history.units} baseUnitCode={history.unitCode}
          onClose={() => setOpening(false)}
          onSaved={() => {
            setOpening(false);
            setOpeningSaved(true);
            setSupplierId("");
            setPage(1);
            setRetry(value => value + 1);
          }}
        />
      )}
    </Box>
  );
}
