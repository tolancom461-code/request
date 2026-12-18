import { current, Queued, withQueue } from "../workspace-store";
import { imageTypes } from "../sync-contract";
import { branchName, type BranchNames } from "../branch-name";
import { useLookup, PAGE_SIZE, PageNav, PageProgress, invalidatePages, usePage, usePageData, useSearchTerm } from "../data-pages";
import { IconButton, Tooltip } from "@mui/material";
import EditIcon from "@mui/icons-material/EditOutlined";
import HistoryIcon from "@mui/icons-material/History";
import LinkIcon from "@mui/icons-material/Link";
import WarningIcon from "@mui/icons-material/WarningAmber";
import { DataGrid } from "./data-grid";
import { HelpButton } from "./foundation";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Step,
  StepButton,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import { ItemPurchaseHistory } from "./item-setup-purchase-history";
import { api, mutate } from "./item-setup-api";
import { BusyButton, EmptyState, PageHeader, SectionCard } from "./foundation";

type Status = "active" | "inactive";
type Named = BranchNames & {
  id: string;
  code: string;
  status: Status;
};
type Supplier = {
  id: string;
  supplierCode: string;
  supplierName: string;
  status: Status;
  deletedAt?: string | null;
};
type ItemUnit = {
  id: string;
  unitId: string;
  isBaseUnit: boolean;
  status: Status;
  conversionFactorToBase: string | number;
  unit: Named;
};
type Item = {
  id: string;
  sku: string;
  barcode: string | null;
  categoryId: string;
  nameAr: string;
  nameEn: string | null;
  nameUr: string | null;
  status: Status;
  deletedAt?: string | null;
  imageObjectKey: string | null;
  defaultSupplierId: string | null;
  defaultSupplier: Supplier | null;
  supplierLinks: Array<{ supplierId: string; supplier: Supplier }>;
  category: Named;
  itemUnits: ItemUnit[];

};
function ReferenceField({ kind, value, onChange, label, disabled, initial, exclude = [], required }: {
  kind: "categories" | "units" | "branches"; value: string; onChange: (id: string, row?: Named) => void;
  label: string; disabled: boolean; initial?: Named; exclude?: string[]; required?: boolean;
}) {
  const [choice, setChoice] = useState(initial);
  const [open, setOpen] = useState(false);
  const { i18n } = useTranslation();
  const lookup = useLookup<Named>("/api/v1/admin/" + kind, open && !disabled, kind === "branches" ? "master" : "reference");
  return <Autocomplete {...lookup.props} openOnFocus disabled={disabled} sx={{minWidth: 180}}
    onOpen={() => setOpen(true)} onClose={() => setOpen(false)}
    options={lookup.rows} getOptionDisabled={row => exclude.includes(row.id)}
    loading={lookup.loading} getOptionKey={row => row.id}
    getOptionLabel={row => kind === "branches" ? row.code + " · " + branchName(row, i18n.language) : row.nameAr}
    isOptionEqualToValue={(a,b) => a.id === b.id}
    value={value && choice?.id === value ? choice : null}
    onChange={(_, row) => { setChoice(row ?? undefined); onChange(row?.id ?? "", row ?? undefined); }}
    renderInput={params => <TextField {...params} required={required} label={label} error={!!lookup.error} helperText={lookup.error?.message} />}
  />;
}

type ItemFields = {
  sku: string;
  barcode: string;
  categoryId: string;
  nameAr: string;
  nameEn: string;
  nameUr: string;
  baseUnitId: string;
  status: Status;
};
const baseUnit = (item: Item) =>
  item.itemUnits.find(unit => unit.isBaseUnit && unit.status === "active");
const activeSupplier = (supplier: Supplier) =>
  supplier.status === "active" && !supplier.deletedAt;
const ready = (item: Item) =>
  item.status === "active" &&
  !item.deletedAt &&
  item.category.status === "active" &&
  Boolean(
    baseUnit(item)?.unit.status === "active" &&
      item.defaultSupplier?.status === "active" &&
      !item.defaultSupplier.deletedAt
  );

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "HTTP error";

export function ItemSetupWorkspace({ online, cached }: { online: boolean; cached?: boolean }) {
  const readable = online || cached;
  const { t, i18n } = useTranslation();
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editing, setEditing] = useState<Item | null | undefined>();
  const [supplierItemId, setSupplierItemId] = useState("");
  const [selectedSuppliers, setSelectedSuppliers] = useState<Supplier[]>([]);
  const supplierIds = selectedSuppliers.map(value => value.id);
  const [defaultSupplierId, setDefaultSupplierId] = useState("");
  const [supplierHistoryVersion, setSupplierHistoryVersion] = useState(0);
  const [historyItem, setHistoryItem] = useState<Item | null>(null);
  const [branchId, setBranchId] = useState("");
  const [restaurant, setRestaurant] = useState<Named>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expectedIds, setExpectedIds] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [busy, setBusy] = useState(false);
  const name = (value: {
    nameAr: string;
    nameEn?: string | null;
    nameUr?: string | null;
  }) =>
    i18n.language.startsWith("ur")
      ? value.nameUr || value.nameEn || value.nameAr
      : i18n.language.startsWith("en")
        ? value.nameEn || value.nameAr
        : value.nameAr;
  const term = useSearchTerm(search);
  const [page, setPage] = usePage(JSON.stringify([step, branchId, categoryId, term]));
  const root = "/api/v1/admin/item-setup";
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (term) params.set("search", term);
  if (step === 2 && categoryId) params.set("categoryId", categoryId);
  if (step === 2 && branchId) params.set("branchId", branchId);
  type Result = { data: Item[]; total: number };
  const list = usePageData<Result>(step === 2 ? "catalog" : "master",
    readable && (step === 0 || (step === 2 && branchId)) ? root + "/items?" + params : null);
  const selected = usePageData<Result>("master", online && step === 1 && supplierItemId
    ? root + "/items?itemId=" + encodeURIComponent(supplierItemId) : null);
  const selection = usePageData<string[]>("catalog", online && branchId && step === 2
    ? root + "/restaurants/" + branchId + "/selection" : null);
  const loading = list.loading || selected.loading || selection.loading;
  const failed = error || list.error || selected.error || selection.error;
  const filteredItems = list.data?.data ?? [];
  const itemDirectory = useLookup<Item>(root + "/items", online && step === 1);
  const [supplierSnapshot, setSupplierSnapshot] = useState<Item>();
  const supplierItem = supplierSnapshot?.id === supplierItemId ? supplierSnapshot : undefined;
  const [initializedBranch, setInitializedBranch] = useState("");
  useEffect(() => {
    if (selection.data && branchId && branchId !== initializedBranch) {
      setExpectedIds(selection.data);
      setSelectedIds(selection.data);
      setInitializedBranch(branchId);
    }
  }, [branchId, selection.data, initializedBranch]);
  const load = async () => {
    await invalidatePages("master", "catalog");
    setSupplierSnapshot(undefined);
  };
  const supplierDirectory = useLookup<Supplier>("/api/v1/admin/suppliers", online && step === 1 && !!supplierItemId);
  useEffect(() => {
    const current = selected.data?.data[0];
    if (!current || supplierSnapshot?.id === current.id) return;
    setSupplierSnapshot(current);
    setSelectedSuppliers(current.supplierLinks.map(link => link.supplier));
    setDefaultSupplierId(current.defaultSupplierId ?? "");
  }, [selected.data, supplierSnapshot]);
  const defaultOptions = selectedSuppliers.filter(activeSupplier);
  const validDefault = defaultOptions.some(
    supplier => supplier.id === defaultSupplierId
  );
  const expectedSupplierIds =
    supplierItem?.supplierLinks.map(link => link.supplierId) ?? [];
  const expectedDefaultSupplierId = supplierItem?.defaultSupplierId ?? null;
  const supplierDirty =
    (defaultSupplierId || null) !== expectedDefaultSupplierId ||
    supplierIds.length !== expectedSupplierIds.length ||
    supplierIds.some(id => !expectedSupplierIds.includes(id));
  const supplierEditDisabled =
    !online || busy || loading || !supplierItem || Boolean(supplierItem.deletedAt);
  const chooseRestaurant = (id: string) => {
    setBranchId(id);
    setSelectedIds([]);
    setExpectedIds([]);
    setInitializedBranch("");
    setSuccess(null);
    setSearch("");
    setCategoryId("");
  };
  const changeStep = (next: number) => {
    setStep(next);
    setSearch("");
    setCategoryId("");
    setSuccess(null);
  };
  const reload = async () => {
    setError(null);
    await load();
    setInitializedBranch("");
  };
  const restaurantItems = filteredItems;
  const toggle = (id: string) =>
    setSelectedIds(current =>
      current.includes(id)
        ? current.filter(entry => entry !== id)
        : [...current, id]
    );
  const selectVisible = (checked: boolean) =>
    setSelectedIds(current =>
      checked
        ? [...new Set([...current, ...restaurantItems.map(item => item.id)])]
        : current.filter(id => !restaurantItems.some(item => item.id === id))
    );
  const dirty =
    [...selectedIds].sort().join(",") !== [...expectedIds].sort().join(",");
  const saveSupplier = async () => {
    if (supplierEditDisabled || !supplierItem || !validDefault || !supplierDirty)
      return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await mutate(
        `/api/v1/admin/item-setup/items/${supplierItem.id}/suppliers`,
        {
          supplierIds,
          defaultSupplierId,
          expectedSupplierIds,
          expectedDefaultSupplierId,
        }
      );
      setSupplierHistoryVersion(version => version + 1);
      await load();
      setSuccess(t("setup.supplierSaved"));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  const saveRestaurant = async () => {
    if (!online || !branchId || initializedBranch !== branchId || !selection.data) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await mutate(`/api/v1/admin/item-setup/restaurants/${branchId}/items`, {
        itemIds: selectedIds,
        expectedItemIds: expectedIds,
      });
      setExpectedIds([...selectedIds]);
      await invalidatePages("catalog");
      setSuccess(t("setup.restaurantSaved"));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box>
      <PageHeader
        title={t("setup.title")}
      />
      <SectionCard>
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
          {(
            [
              ["branches", "setup.restaurants"],
              ["suppliers", "suppliers"],
              ["categories", "categories"],
              ["units", "units"],
            ] as const
          ).map(([route, label]) => (
            <Button
              key={route}
              component="a"
              href={`#/admin/${route}`}
              variant="outlined"
            >
              {t(label)}
            </Button>
          ))}
        </Box>
      </SectionCard>
      <Stepper activeStep={step} nonLinear sx={{ my: 3 }} alternativeLabel>
        {[
          "setup.itemDetails",
          "setup.itemSupplier",
          "setup.restaurantItems",
        ].map((label, index) => (
          <Step key={label}>
            <StepButton disabled={busy} onClick={() => changeStep(index)}>
              {t(label)}
            </StepButton>
          </Step>
        ))}
      </Stepper>
      {!online && !cached && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {t("itemsOffline")}
        </Alert>
      )}
      {failed && (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          action={
            <Button disabled={!online || busy} onClick={() => void reload()}>
              {t("retry")}
            </Button>
          }
        >
          {failed}
        </Alert>
      )}
      {success && (
        <Alert severity="success" sx={{ mb: 2 }}>
          {success}
        </Alert>
      )}
      {(list.fetching || selection.fetching || selected.fetching) && <PageProgress />}
          {step === 0 && (
            <SectionCard
              title={t("setup.itemDetails")}
              action={
                <Button
                  disabled={!online || busy || loading}
                  onClick={() => setEditing(null)}
                  variant="contained"
                >
                  {t("createItem")}
                </Button>
              }
            >
              <TextField
                fullWidth
                label={t("searchItems")}
                value={search}
                onChange={event => setSearch(event.target.value)}
                sx={{ mb: 2 }}
              />
              {list.loading ? null : !filteredItems.length ? (
                <EmptyState title={t("emptyTitle")} message={t("itemsEmpty")} />
              ) : (
                <DataGrid>
                  <Table className="item-list" size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>{t("sku")}</TableCell>
                        <TableCell>{t("item")}</TableCell>
                        <TableCell>{t("category")}</TableCell>
                        <TableCell>{t("unit")}</TableCell>
                        <TableCell>{t("setup.defaultSupplier")}</TableCell>
                        <TableCell>{t("status")}</TableCell>
                        <TableCell>{t("actions")}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {filteredItems.map(item => (
                        <TableRow key={item.id}>
                          <TableCell>{item.sku}</TableCell>
                          <TableCell>{name(item)}</TableCell>
                          <TableCell>{name(item.category)}</TableCell>
                          <TableCell>
                            {baseUnit(item)
                              ? name(baseUnit(item)!.unit)
                              : <Tooltip title={t("baseUnitMissing")}><WarningIcon color="warning" tabIndex={0} aria-label={t("baseUnitMissing")} /></Tooltip>}
                          </TableCell>
                          <TableCell>
                            {item.defaultSupplier?.supplierName ??
                              t("setup.supplierNeeded")}
                          </TableCell>
                          <TableCell>
                            <Chip
                              size="small"
                              label={t(item.status)}
                              color={
                                item.status === "active" ? "success" : "default"
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <Tooltip title={t("manage")}><span><IconButton color="primary" aria-label={t("manage")} disabled={!online || busy || loading} onClick={() => setEditing(item)}><EditIcon /></IconButton></span></Tooltip>
                            <Tooltip title={t("setup.purchaseHistory")}><span><IconButton color="primary" aria-label={t("setup.purchaseHistory")} disabled={!readable || busy || loading} onClick={() => setHistoryItem(item)}><HistoryIcon /></IconButton></span></Tooltip>
                            <Tooltip title={t("setup.linkSupplier")}><span><IconButton color="primary" aria-label={t("setup.linkSupplier")} disabled={!online || busy || loading} onClick={() => {
                              setSupplierItemId(item.id);
                              changeStep(1);
                            }}><LinkIcon /></IconButton></span></Tooltip>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </DataGrid>
              )}
              <PageNav total={list.data?.total ?? 0} page={page} onChange={setPage} />
              <Box sx={{ mt: 2 }}>
                <Button onClick={() => changeStep(1)}>
                  {t("setup.nextSupplier")}
                </Button>
              </Box>
            </SectionCard>
          )}
          {step === 1 && (
            <SectionCard title={t("setup.itemSupplier")} action={<HelpButton title={t("setup.itemSupplier")} text={t("setup.supplierNotice")} />}>
              <Box sx={{ display: "grid", gap: 2, maxWidth: 650 }}>
                <Autocomplete
                  openOnFocus
                  {...itemDirectory.props}
                  options={itemDirectory.rows}
                  value={supplierItem ?? null}
                  disabled={!online || busy}
                  loading={itemDirectory.loading}
                  isOptionEqualToValue={(a,b) => a.id === b.id}
                  getOptionLabel={item => item.sku + " · " + name(item) + (item.status === "inactive" ? " · " + t("inactive") : "")}
                  onChange={(_, item) => { setSupplierItemId(item?.id ?? ""); setSuccess(null); setSearch(""); }}
                  renderInput={params => <TextField {...params} label={t("item")} />}
                />
                {itemDirectory.error && <Alert severity="error">{itemDirectory.error.message}</Alert>}
                <Autocomplete
                  multiple
                  disableCloseOnSelect
                  openOnFocus
                  {...supplierDirectory.props}
                  options={supplierDirectory.rows}
                  loading={supplierDirectory.loading}
                  value={selectedSuppliers}
                  disabled={supplierEditDisabled}
                  getOptionKey={supplier => supplier.id}
                  getOptionLabel={supplier =>
                    `${supplier.supplierCode} · ${supplier.supplierName}${
                      activeSupplier(supplier) ? "" : ` · ${t("inactive")}`
                    }`
                  }
                  isOptionEqualToValue={(option, value) => option.id === value.id}
                  onChange={(_event, suppliers) => {
                    setSelectedSuppliers(suppliers);
                    const activeIds = suppliers
                      .filter(activeSupplier)
                      .map(supplier => supplier.id);
                    if (!activeIds.includes(defaultSupplierId))
                      setDefaultSupplierId(
                        activeIds.length === 1 ? activeIds[0] : ""
                      );
                  }}
                  renderInput={params => (
                    <TextField {...params} label={t("setup.linkedSuppliers")} />
                  )}
                />
                {supplierDirectory.error && <Alert severity="error">{supplierDirectory.error.message}</Alert>}
                <FormControl fullWidth>
                  <InputLabel id="setup-supplier">
                    {t("setup.defaultSupplier")}
                  </InputLabel>
                  <Select
                    labelId="setup-supplier"
                    label={t("setup.defaultSupplier")}
                    value={validDefault ? defaultSupplierId : ""}
                    disabled={supplierEditDisabled || !defaultOptions.length}
                    onChange={event => setDefaultSupplierId(event.target.value)}
                  >
                    <MenuItem value="">{t("selectSupplier")}</MenuItem>
                    {defaultOptions.map(supplier => (
                      <MenuItem key={supplier.id} value={supplier.id}>
                        {supplier.supplierCode} · {supplier.supplierName}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
                <BusyButton
                  busy={busy}
                  disabled={supplierEditDisabled || !validDefault || !supplierDirty}
                  onClick={() => void saveSupplier()}
                  variant="contained"
                >
                  {t("setup.saveSupplier")}
                </BusyButton>
                <Button onClick={() => changeStep(2)}>
                  {t("setup.nextRestaurants")}
                </Button>
              </Box>
            </SectionCard>
          )}
          {step === 1 && supplierItem && (
            <ItemPurchaseHistory
              key={supplierItem.id}
              itemId={supplierItem.id}
              itemLabel={name(supplierItem)}
              online={online}
              version={supplierHistoryVersion}
            />
          )}
          {step === 2 && (
            <SectionCard title={t("setup.restaurantItems")}>
              <Box sx={{ display: "grid", gap: 2 }}>
                <ReferenceField kind="branches" label={t("setup.restaurant")} disabled={!online || busy}
                  value={branchId} initial={restaurant} onChange={(id,row) => { setRestaurant(row); chooseRestaurant(id); }} />
                {branchId && (
                  <>
                    <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
                      <TextField
                        label={t("searchItems")}
                        value={search}
                        onChange={event => setSearch(event.target.value)}
                      />
                      <ReferenceField kind="categories" label={t("category")} disabled={!online || busy}
                        value={categoryId} onChange={setCategoryId} />
                    </Box>
                    <Typography>
                      {t("setup.selectedCount", { count: selectedIds.length })}
                      {dirty ? ` · ${t("setup.unsaved")}` : ""}
                    </Typography>
                    {loading || initializedBranch !== branchId ? null : !restaurantItems.length ? (
                      <EmptyState
                        title={t("emptyTitle")}
                        message={t("setup.noReadyItems")}
                      />
                    ) : (
                      <DataGrid component={Paper} variant="outlined">
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell padding="checkbox">
                                <Checkbox
                                  slotProps={{
                                    input: {
                                      "aria-label": t("setup.selectVisible"),
                                    },
                                  }}
                                  disabled={!online || busy || loading}
                                  checked={restaurantItems.every(item =>
                                    selectedIds.includes(item.id)
                                  )}
                                  indeterminate={
                                    restaurantItems.some(item =>
                                      selectedIds.includes(item.id)
                                    ) &&
                                    !restaurantItems.every(item =>
                                      selectedIds.includes(item.id)
                                    )
                                  }
                                  onChange={event =>
                                    selectVisible(event.target.checked)
                                  }
                                />
                              </TableCell>
                              <TableCell>{t("item")}</TableCell>
                              <TableCell>{t("category")}</TableCell>
                              <TableCell>{t("unit")}</TableCell>
                              <TableCell>{t("setup.defaultSupplier")}</TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {restaurantItems.map(item => (
                              <TableRow key={item.id}>
                                <TableCell padding="checkbox">
                                  <Checkbox
                                    slotProps={{
                                      input: { "aria-label": name(item) },
                                    }}
                                    disabled={!online || busy || loading}
                                    checked={selectedIds.includes(item.id)}
                                    onChange={() => toggle(item.id)}
                                  />
                                </TableCell>
                                <TableCell>
                                  {name(item)}
                                  <Typography
                                    variant="caption"
                                    sx={{ display: "block" }}
                                  >
                                    {item.sku}
                                  </Typography>
                                  {!ready(item) && (
                                    <Chip
                                      size="small"
                                      label={t("setup.existingItemNotice")}
                                    />
                                  )}
                                </TableCell>
                                <TableCell>{name(item.category)}</TableCell>
                                <TableCell>
                                  {baseUnit(item)
                                    ? name(baseUnit(item)!.unit)
                                    : "—"}
                                </TableCell>
                                <TableCell>
                                  {item.defaultSupplier?.supplierName ??
                                    t("setup.supplierNeeded")}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </DataGrid>
                    )}
                    <PageNav total={list.data?.total ?? 0} page={page} onChange={setPage} />
                    <BusyButton
                      busy={busy}
                      disabled={!online || loading || !dirty || initializedBranch !== branchId || !selection.data}
                      onClick={() => void saveRestaurant()}
                      variant="contained"
                    >
                      {t("setup.saveRestaurant")}
                    </BusyButton>
                  </>
                )}
              </Box>
            </SectionCard>
          )}
          {historyItem && (
            <Dialog open fullWidth maxWidth="xl" onClose={() => setHistoryItem(null)}>
              <DialogTitle>{t("setup.purchaseHistory")} · {name(historyItem)}</DialogTitle>
              <DialogContent>
                <ItemPurchaseHistory
                  key={historyItem.id}
                  itemId={historyItem.id}
                  itemLabel={name(historyItem)}
                  online={!!readable}
                  version={supplierHistoryVersion}
                />
              </DialogContent>
              <DialogActions><Button onClick={() => setHistoryItem(null)}>{t("close")}</Button></DialogActions>
            </Dialog>
          )}
          {editing !== undefined && (
            <ItemEditor
              item={editing}
              online={online}
              onClose={() => setEditing(undefined)}
              onSaved={async (id, photoFailed) => {
                setEditing(undefined);
                await load();
                setSupplierItemId(id);
                if (photoFailed) setError(t("photoQueueFailed"));
                else setSuccess(t("setup.itemSaved"));
              }}
            />
          )}
    </Box>
  );
}

function ItemEditor({
  item,
  online,
  onClose,
  onSaved,
}: {
  item: Item | null;
  online: boolean;
  onClose: () => void;
  onSaved: (id: string, photoFailed?: boolean) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [fields, setFields] = useState<ItemFields>(() => ({
    sku: item?.sku ?? "",
    barcode: item?.barcode ?? "",
    categoryId: item?.categoryId ?? "",
    nameAr: item?.nameAr ?? "",
    nameEn: item?.nameEn ?? "",
    nameUr: item?.nameUr ?? "",
    baseUnitId: item ? (baseUnit(item)?.unitId ?? "") : "",
    status: item?.status ?? "active",
  }));
  const [image, setImage] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (key: keyof ItemFields, value: string) =>
    setFields(current => ({ ...current, [key]: value }));
  useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  useEffect(() => {
    if (!item?.imageObjectKey || image || removeImage) return;
    let cancelled = false;
    void api<{ url: string | null }>(`/api/v1/admin/items/${item.id}/image`)
      .then(result => {
        if (!cancelled) setPreview(result.url);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [item, image, removeImage]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!online) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("data", JSON.stringify({ ...fields, removeImage }));
      const scope = current.scope;
      const upload = image && scope ? await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error(t("imageRules")));
        reader.onload = () => resolve(String(reader.result).split(",")[1]!);
        reader.readAsDataURL(image);
      }) : null;
      if (scope !== current.scope) throw new Error(t("sessionExpired"));
      if (image && !scope) form.append("image", image);
      const result = await mutate<{ id: string; imageObjectKey: string | null }>(
        `/api/v1/admin/item-setup/items${item ? `/${item.id}` : ""}`,
        form,
        item ? "PATCH" : "POST"
      );
      let photoFailed = false;
      if (image && upload) {
        try {
          if (!scope || scope !== current.scope) throw new Error("Session changed");
          await withQueue("/api/v1/admin/items/" + result.id + "/image", "POST", {
            base64: upload, mime: image.type, previous: result.imageObjectKey ?? null, operationId: crypto.randomUUID(),
          }, t("itemImage") + " · " + fields.sku, async () => { throw new Error("Invalid image operation"); });
        } catch (error) { photoFailed = !(error instanceof Queued); }
      }
      await onSaved(result.id, photoFailed);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  const valid = [
    fields.sku,
    fields.nameAr,
    fields.nameEn,
    fields.nameUr,
    fields.categoryId,
    fields.baseUnitId,
  ].every(value => value.trim());
  return (
    <Dialog fullWidth maxWidth="md" open onClose={busy ? undefined : onClose}>
      <Box component="form" onSubmit={event => void save(event)}>
        <DialogTitle>{t(item ? "manageItem" : "createItem")}</DialogTitle>
        <DialogContent>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          <Box
            sx={{
              display: "grid",
              gap: 2,
              pt: 1,
              gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
            }}
          >
            {(
              [
                ["sku", "sku"],
                ["barcode", "barcode"],
                ["nameAr", "nameAr"],
                ["nameEn", "nameEn"],
                ["nameUr", "nameUr"],
              ] as const
            ).map(([key, label]) => (
              <TextField
                key={key}
                label={t(label)}
                value={fields[key]}
                required={key !== "barcode"}
                disabled={!online || busy}
                onChange={event => field(key, event.target.value)}
              />
            ))}
            <ReferenceField kind="categories" required label={t("category")} disabled={!online || busy}
              value={fields.categoryId} initial={item?.category} onChange={value => field("categoryId", value)} />
            <ReferenceField kind="units" required label={t("unit")} disabled={!online || busy}
              value={fields.baseUnitId} initial={item ? baseUnit(item)?.unit : undefined} onChange={value => field("baseUnitId", value)} />
            <FormControl disabled={!online || busy}>
              <InputLabel id="setup-editor-status">{t("status")}</InputLabel>
              <Select
                labelId="setup-editor-status"
                label={t("status")}
                value={fields.status}
                onChange={event => field("status", event.target.value)}
              >
                <MenuItem value="active">{t("active")}</MenuItem>
                <MenuItem value="inactive">{t("inactive")}</MenuItem>
              </Select>
            </FormControl>
            <Box>
              <Button
                component="label"
                variant="outlined"
                disabled={!online || busy}
              >
                {t("uploadImage")}
                <input
                  aria-label={t("itemImage")}
                  accept={imageTypes.join(",")}
                  type="file"
                  hidden
                  onChange={event => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    if (
                      !imageTypes.includes(file.type) ||
                      file.size <= 0 ||
                      file.size > 5 * 1024 * 1024
                    ) {
                      setImage(null);
                      setError(t("imageRules"));
                      event.target.value = "";
                      return;
                    }
                    setImage(file);
                    setRemoveImage(false);
                    setError(null);
                  }}
                />
              </Button>
              {item?.imageObjectKey && !removeImage && (
                <Button
                  color="warning"
                  disabled={!online || busy}
                  onClick={() => {
                    setRemoveImage(true);
                    setImage(null);
                    setPreview(null);
                  }}
                >
                  {t("removeImage")}
                </Button>
              )}
              <Typography variant="caption" sx={{ display: "block" }}>
                {image?.name ?? t("imageRules")}
              </Typography>
              {preview && (
                <Box
                  component="img"
                  alt={t("itemImagePreview")}
                  src={preview}
                  sx={{
                    display: "block",
                    maxHeight: 160,
                    maxWidth: "100%",
                    mt: 1,
                  }}
                />
              )}
            </Box>
          </Box>
          {item && (
            <ExtraUnits
              item={item}
              online={online && !busy}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={onClose}>
            {t("cancel")}
          </Button>
          <BusyButton
            busy={busy}
            disabled={!online || !valid}
            type="submit"
            variant="contained"
          >
            {t("setup.saveItem")}
          </BusyButton>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function ExtraUnits({
  item,
  online,
}: {
  item: Item;
  online: boolean;
}) {
  const { t } = useTranslation();
  const [units, setUnits] = useState(item.itemUnits);
  const [unitId, setUnitId] = useState("");
  const [factor, setFactor] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await mutate(`/api/v1/admin/items/${item.id}/units`, {
        unitId,
        conversionFactorToBase: factor,
        isBaseUnit: false,
        status: "active",
      });
      await invalidatePages("master","catalog");
      setUnits(await api<ItemUnit[]>(`/api/v1/admin/items/${item.id}/units`));
      setUnitId("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box component="details" sx={{ mt: 2 }}>
      <Typography component="summary" sx={{ cursor: "pointer" }}>
        {t("setup.extraUnits")}
      </Typography>
      <HelpButton title={t("setup.extraUnits")} text={t("conversionHelp")} />
      {error && <Alert severity="error">{error}</Alert>}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 2 }}>
        <ReferenceField kind="units" label={t("unit")} disabled={!online || busy}
          value={unitId} onChange={setUnitId} exclude={units.map(entry => entry.unitId)} />
        <TextField
          label={t("conversionFactor")}
          value={factor}
          type="number"
          onChange={event => setFactor(event.target.value)}
        />
        <BusyButton
          busy={busy}
          disabled={!online || !unitId || Number(factor) <= 0}
          onClick={() => void add()}
        >
          {t("add")}
        </BusyButton>
      </Box>
      {units.map(unit => (
        <Typography key={unit.id} variant="body2">
          {unit.unit.nameAr} · {String(unit.conversionFactorToBase)}
          {unit.isBaseUnit ? ` · ${t("baseUnit")}` : ""}
        </Typography>
      ))}
    </Box>
  );
}
