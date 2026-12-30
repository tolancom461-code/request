import "../purchasing-translations";
import { workspaceFetch, Queued, withQueue } from "../workspace-store";
import { branchName, type BranchNames } from "../branch-name";
import { PosSettingsDialog } from "./pos";
import { wireBody } from "../sync-contract";
import { useLookup, usePageData, usePage, useSearchTerm, PAGE_SIZE, PageProgress, PageNav, invalidatePages } from "../data-pages";
import { DataGrid } from "./data-grid";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyApiAccess } from "../session-events";
import { DocumentNumberingPage } from "./document-numbering";
import { HistoricalRecordsPage } from "./historical";
import { Alert, Autocomplete, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, FormControlLabel, FormGroup, InputLabel, MenuItem, Paper, Select, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import LockResetOutlinedIcon from "@mui/icons-material/LockResetOutlined";
import { BusyButton, EmptyState, ErrorState, PageHeader, SectionCard } from "./foundation";

// Phase 10 navigation boundary: #/admin/branches #/admin/suppliers #/admin/units #/admin/categories #/admin/users #/admin/roles

type Status = "active" | "inactive";
type ApiError = Error & { status?: number };
type PageResult<T> = { items: T[]; page: number; pageSize: number; total: number; totalPages: number };
type Item = Record<string, unknown> & { id: string; status?: Status };
type Field = { key: string; label: string; required?: boolean; type?: "text" | "email" | "password" };
type ModuleSpec = { key: "branches" | "suppliers" | "units" | "categories"; title: string; fields: Field[]; columns: string[] };

const moduleSpecs: ModuleSpec[] = [
  { key: "branches", title: "branches", fields: [{ key: "code", label: "code", required: true }, { key: "nameAr", label: "nameAr", required: true }, { key: "nameEn", label: "nameEn", required: true }, { key: "nameUr", label: "nameUr" }], columns: ["code", "nameAr", "nameEn", "nameUr", "status"] },
  { key: "suppliers", title: "suppliers", fields: [{ key: "supplierCode", label: "supplierCode", required: true }, { key: "supplierName", label: "supplierName", required: true }, { key: "taxNumber", label: "taxNumber" }], columns: ["supplierCode", "supplierName", "taxNumber", "status"] },
  { key: "units", title: "units", fields: [{ key: "code", label: "code", required: true }, { key: "nameAr", label: "nameAr", required: true }, { key: "nameEn", label: "nameEn" }], columns: ["code", "nameAr", "nameEn", "status"] },
  { key: "categories", title: "categories", fields: [{ key: "code", label: "code", required: true }, { key: "nameAr", label: "nameAr", required: true }, { key: "nameEn", label: "nameEn" }, { key: "nameUr", label: "nameUr" }], columns: ["code", "nameAr", "nameEn", "nameUr", "status"] },
];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await workspaceFetch(path, { credentials: "same-origin", ...init });
  const body = await response.json().catch(() => null) as { message?: string } | T | null;
  notifyApiAccess(response.status, body, init?.method);
  if (!response.ok) {
    const error = new Error(typeof body === "object" && body && "message" in body ? String(body.message) : `HTTP ${response.status}`) as ApiError;
    error.status = response.status;
    throw error;
  }
  return body as T;
}

async function mutation<T>(path: string, method: "POST" | "PATCH", body: unknown): Promise<T> {
  const csrf = await api<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store" });
  const headers = new Headers({ "X-CSRF-Token": csrf.csrfToken });
  return api<T>(path, { method, headers, body: wireBody(path, body, headers) });
}

function statusChip(t: (key: string) => string, status?: Status) {
  return <Chip color={status === "active" ? "success" : "default"} label={status === "active" ? t("active") : t("inactive")} size="small" />;
}

function fieldValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function MasterDataPage({ spec, online, live = online }: { spec: ModuleSpec; online: boolean; live?: boolean }) {
  const { t, i18n } = useTranslation();
  const [posBranch, setPosBranch] = useState<Item | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | Status>("all");
  const term = useSearchTerm(search);
  const [page, setPage] = usePage(JSON.stringify([term, status, spec.key]));
  const [dialog, setDialog] = useState<{ item: Item | null } | null>(null);
  const [confirm, setConfirm] = useState<Item | null>(null);

  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sortBy: spec.columns[0] ?? "code", sortDir: "asc" });
  if (term) query.set("search", term);
  if (status !== "all") query.set("status", status);
  const area = spec.key === "units" || spec.key === "categories" ? "reference" : "master";
  const listing = usePageData<PageResult<Item>>(area, online ? `/api/v1/admin/${spec.key}?${query}` : null);
  const { data: result, loading } = listing;
  const error = actionError || listing.error;
  const load = async () => { setError(null); await listing.refresh(); };

  const changeStatus = async () => {
    if (!confirm || !live) return;
    try { await mutation(`/api/v1/admin/${spec.key}/${confirm.id}/status`, "POST", { status: confirm.status === "active" ? "inactive" : "active" }); setConfirm(null); await invalidatePages("master","reference","catalog"); } catch (caught) { setError(errorMessage(caught, t("saveFailed"))); setConfirm(null); }
  };

  return (
    <Box>
      <PageHeader title={t(spec.title)} actions={<Button disabled={!online} onClick={() => setDialog({ item: null })} startIcon={<AddOutlinedIcon />} variant="contained">{t("create")}</Button>} />
      <SectionCard>
        <Box sx={{ display: "flex", flexDirection: { xs: "column", md: "row" }, gap: 1.5, mb: 2 }}>
          <TextField fullWidth label={t("search")} onChange={(event) => { setSearch(event.target.value); }} value={search} />
          <FormControl sx={{ minWidth: 180 }}><InputLabel id={`${spec.key}-status`}>{t("status")}</InputLabel><Select label={t("status")} labelId={`${spec.key}-status`} onChange={(event) => { setPage(1); setStatus(event.target.value as "all" | Status); }} value={status}><MenuItem value="all">{t("allStatuses")}</MenuItem><MenuItem value="active">{t("active")}</MenuItem><MenuItem value="inactive">{t("inactive")}</MenuItem></Select></FormControl>
          <Button onClick={() => void load()} variant="outlined">{t("apply")}</Button>
        </Box>
        {!online && <Alert severity="warning" sx={{ mb: 2 }}>{t("adminOffline")}</Alert>}
        {loading ? <PageProgress /> : error ? <ErrorState action={<Button onClick={() => void load()} variant="outlined">{t("retry")}</Button>} message={error} title={t("loadFailed")} /> : !result?.items.length ? <EmptyState title={t("emptyTitle")} message={t("emptyDescription")} /> : (
          <>
            <DataGrid component={Paper} variant="outlined"><Table aria-label={t(spec.title)} size="small"><TableHead><TableRow>{spec.columns.map((column) => <TableCell key={column}>{t(column)}</TableCell>)}<TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{result.items.map((item) => <TableRow key={item.id} hover><>{spec.columns.map((column) => <TableCell key={column}>{column === "status" ? statusChip(t, item.status as Status) : fieldValue(item[column])}</TableCell>)}</><TableCell align="right">{spec.key === "branches" && <Button size="small" disabled={!online} onClick={() => setPosBranch(item)}>{t("posSettings")}</Button>}<Button onClick={() => setDialog({ item })} size="small" startIcon={<EditOutlinedIcon />}>{t("manage")}</Button><Button disabled={!live} color={item.status === "active" ? "warning" : "success"} onClick={() => setConfirm(item)} size="small">{item.status === "active" ? t("deactivate") : t("activate")}</Button></TableCell></TableRow>)}</TableBody></Table></DataGrid>
            <PageNav total={result.total} page={page} onChange={setPage} />
          </>
        )}
      </SectionCard>
      {posBranch && <PosSettingsDialog branchId={posBranch.id} name={branchName({ nameAr: String(posBranch.nameAr), nameEn: String(posBranch.nameEn ?? ""), nameUr: String(posBranch.nameUr ?? "") }, i18n.language)} online={online}
        close={() => setPosBranch(null)} save={async body => {
          const url = "/api/v1/admin/branches/" + posBranch.id + "/pos";
          try { await withQueue(url, "PATCH", body, String(posBranch.nameAr) + " · " + t("posSettings"), () => mutation(url, "PATCH", body)); }
          catch (error) { if (!(error instanceof Queued)) throw error; }
          setPosBranch(null);
          await invalidatePages("master", "catalog");
        }} />}
      {dialog && <MasterDataDialog item={dialog.item} online={online} live={live} onClose={() => setDialog(null)} onSaved={async () => { setDialog(null); await invalidatePages("master","reference","catalog"); }} spec={spec} />}
      <Dialog fullWidth maxWidth="xs" onClose={() => setConfirm(null)} open={Boolean(confirm)}><DialogTitle>{confirm?.status === "active" ? t("confirmDeactivate") : t("confirmActivate")}</DialogTitle><DialogContent><Typography>{t("statusChangeDescription")}</Typography></DialogContent><DialogActions><Button onClick={() => setConfirm(null)}>{t("cancel")}</Button><Button color={confirm?.status === "active" ? "warning" : "success"} onClick={() => void changeStatus()} variant="contained">{t("confirm")}</Button></DialogActions></Dialog>
    </Box>
  );
}

type SupplierAlias = { id: string; name: string; ruleId: string | null };

function SupplierAliases({ item, enabled }: { item: Item; enabled: boolean }) {
  const { t } = useTranslation();
  const [aliases, setAliases] = useState((item.aliases ?? []) as SupplierAlias[]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [remove, setRemove] = useState("");
  const change = async (body: { name: string } | { remove: string }) => {
    if (!enabled || busy) return;
    setBusy(true);
    setError(false);
    try {
      const result = await mutation<SupplierAlias[]>("/api/v1/admin/suppliers/" + item.id + "/aliases", "POST", body);
      setAliases(result);
      setName("");
      setRemove("");
      await invalidatePages("master");
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  return <Box sx={{ display: "grid", gap: 1 }}>
    <Typography component="h3" variant="subtitle1">{t("supplierAliases")}</Typography>
    {aliases.map(a => <Box key={a.id} sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
      <Typography dir="auto" sx={{ flex: 1, overflowWrap: "anywhere" }}>{a.name}</Typography>
      {a.ruleId ? <Chip size="small" label={t("learnedAlias")} /> :
        remove === a.id ? <>
          <Button type="button" disabled={!enabled || busy} color="error" onClick={() => void change({ remove: a.id })}>{t("confirm")}</Button>
          <Button type="button" disabled={busy} onClick={() => setRemove("")}>{t("cancel")}</Button>
        </> : <Button type="button" disabled={!enabled || busy} color="warning" onClick={() => setRemove(a.id)}>{t("removeAlias")}</Button>}
    </Box>)}
    <TextField label={t("newAlias")} value={name} disabled={!enabled || busy}
      slotProps={{ htmlInput: { maxLength: 250, dir: "auto" } }}
      onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
      onChange={e => setName(e.target.value)} />
    <Button type="button" variant="outlined" disabled={!enabled || busy || !name.trim()}
      onClick={() => void change({ name: name.trim() })}>{t("saveAlias")}</Button>
    {error && <Alert severity="error">{t("aliasFailure")}</Alert>}
  </Box>;
}

function MasterDataDialog({ spec, item, online, live, onClose, onSaved }: { live: boolean; spec: ModuleSpec; item: Item | null; online: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(spec.fields.map((field) => [field.key, item?.[field.key] ? String(item[field.key]) : ""])));
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!online) return; setBusy(true); setError(null);
    try {
      const body = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === "" && !spec.fields.find((field) => field.key === key)?.required ? null : value]));
      const url = "/api/v1/admin/" + spec.key + (item ? "/" + item.id : "");
      const method = item ? "PATCH" : "POST";
      const changes = item ? { ...body, offlineBefore: { status: item.status,
        ...Object.fromEntries(spec.fields.map(field => [field.key, item[field.key] ?? null])) } } : body;
      try {
        await withQueue(url, method, changes, t(spec.title) + " · " + (values.nameAr ?? values.supplierName),
          () => mutation(url, method, changes));
      } catch (error) {
        if (error instanceof Queued) { onClose(); return; }
        throw error;
      }
      await onSaved();
    } catch (caught) { setError(errorMessage(caught, t("saveFailed"))); } finally { setBusy(false); }
  };
  return <Dialog fullWidth maxWidth="sm" onClose={onClose} open><Box component="form" onSubmit={save}><DialogTitle>{item ? t("editRecord", { name: t(spec.title) }) : t("createRecord", { name: t(spec.title) })}</DialogTitle><DialogContent><Box sx={{ display: "grid", gap: 2, pt: 1 }}>{error && <Alert severity="error">{error}</Alert>}{spec.fields.map((field) => <TextField disabled={busy || !online} key={field.key} label={t(field.label)} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} required={field.required} type={field.type ?? "text"} value={values[field.key] ?? ""} />)}
    {item && spec.key === "suppliers" && <SupplierAliases item={item} enabled={live && !busy && item.status === "active"} />}
    </Box></DialogContent><DialogActions><Button disabled={busy} onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={!online} type="submit" variant="contained">{t("save")}</BusyButton></DialogActions></Box></Dialog>;
}

type Role = { id: string; code: string; name: string; description?: string | null; _count?: { userRoles: number; permissions: number } };
type BranchOption = BranchNames & { id: string; code: string; status: Status };
type UserDetail = Item & { username: string; email: string | null; roles: { role: Role }[]; branchScopes: { branch: BranchOption }[] };

export function UsersPage({ online, readable = online }: { online: boolean; readable?: boolean }) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<{ user: UserDetail | null } | null>(null);
  const [search, setSearch] = useState("");
  const [actionError, setError] = useState<string | null>(null);
  const term = useSearchTerm(search);
  const [page, setPage] = usePage(term);
  const users = usePageData<PageResult<Item>>("access", readable ? `/api/v1/admin/users?page=${page}&pageSize=${PAGE_SIZE}&sortBy=username&sortDir=asc${term ? "&search="+encodeURIComponent(term) : ""}` : null);
  const { data: result, loading } = users;
  const error = actionError || users.error;
  const load = async () => { setError(null); await invalidatePages("access"); };
  const openUser = async (id: string) => { try { setDialog({ user: await api<UserDetail>(`/api/v1/admin/users/${id}`) }); } catch (caught) { setError(errorMessage(caught, "Administrative data could not be loaded.")); } };
  return <Box><PageHeader title={t("users")} actions={<Button disabled={!online} onClick={() => setDialog({ user: null })} startIcon={<AddOutlinedIcon />} variant="contained">{t("create")}</Button>} /><SectionCard><Box sx={{ display: "flex", flexDirection: { xs: "column", md: "row" }, gap: 1.5, mb: 2 }}><TextField fullWidth label={t("search")} onChange={(event) => setSearch(event.target.value)} value={search} /><Button onClick={() => void load()} variant="outlined">{t("apply")}</Button></Box>{loading ? <PageProgress /> : error ? <ErrorState action={<Button onClick={() => void load()} variant="outlined">{t("retry")}</Button>} message={error} title={t("loadFailed")} /> : !result?.items.length ? <EmptyState title={t("emptyTitle")} message={t("emptyDescription")} /> : <DataGrid component={Paper} variant="outlined"><Table aria-label={t("users")} size="small"><TableHead><TableRow><TableCell>{t("username")}</TableCell><TableCell>{t("email")}</TableCell><TableCell>{t("roles")}</TableCell><TableCell>{t("status")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{result.items.map((user) => <TableRow hover key={user.id}><TableCell>{fieldValue(user.username)}</TableCell><TableCell>{fieldValue(user.email)}</TableCell><TableCell>{Array.isArray(user.roles) ? (user.roles as { code: string }[]).map((role) => role.code).join(", ") : "—"}</TableCell><TableCell>{statusChip(t, user.status as Status)}</TableCell><TableCell align="right"><Button disabled={!online} onClick={() => void openUser(user.id)} size="small" startIcon={<EditOutlinedIcon />}>{t("manage")}</Button></TableCell></TableRow>)}</TableBody></Table></DataGrid>}<PageNav page={page} total={result?.total ?? 0} onChange={setPage} /></SectionCard>{dialog && <UserDialog onClose={() => setDialog(null)} onSaved={async () => { setDialog(null); await load(); }} online={online} user={dialog.user} />}</Box>;
}

function UserDialog({ user, online, onClose, onSaved }: { user: UserDetail | null; online: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const [username, setUsername] = useState(user?.username ?? ""); const [email, setEmail] = useState(user?.email ?? ""); const [password, setPassword] = useState(""); const [status, setStatus] = useState<Status>(user?.status as Status ?? "active");
  const [roles, setRoles] = useState<Role[]>(() => user?.roles.map(entry => entry.role) ?? []);
  const [branches, setBranches] = useState<BranchOption[]>(() => user?.branchScopes.map(entry => entry.branch) ?? []);
  const roleIds = roles.map(role => role.id);
  const excluded = (branch:BranchOption) => roles.some(r=>r.code==="branch_manager") && !roles.some(r=>r.code==="system_admin")
    && ["GRO12","JAN4"].includes(branch.code.toUpperCase());
  const branchIds = branches.map(branch => branch.id);
  const assistant = roles.some(role => role.code === "restaurant_assistant");
  const missingBranch = branches.some(excluded) || (!user || status === "active") && (assistant || roles.some(role => ["senior_management","branch_employee"].includes(role.code)))
    && !roles.some(role => role.code === "system_admin") && !branches.some(branch => branch.status === "active");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const roleList = useLookup<Role>("/api/v1/admin/roles/page", online, "access");
  const branchList = useLookup<BranchOption>("/api/v1/admin/branches", online, "access");
  const save = async (event: FormEvent) => { event.preventDefault(); if (!online || missingBranch || !roleIds.length) return; setBusy(true); setError(null); try {
    const profile = { username, email: email.trim() || null, status };
    if (!user) await mutation("/api/v1/admin/users", "POST", { ...profile, roleIds, branchIds, password });
    else {
      const rolesChanged = user.roles.length !== roleIds.length || user.roles.some(entry => !roleIds.includes(entry.role.id));
      const branchesChanged = user.branchScopes.length !== branchIds.length || user.branchScopes.some(entry => !branchIds.includes(entry.branch.id));
      await mutation(`/api/v1/admin/users/${user.id}`, "PATCH", {
        ...profile, ...(rolesChanged ? { roleIds } : {}), ...(branchesChanged ? { branchIds } : {}),
        ...(password ? { password } : {}),
      });
    }
    await onSaved();
  } catch (caught) { setError(errorMessage(caught, t("saveFailed"))); } finally { setBusy(false); } };
  return <Dialog fullWidth maxWidth="md" onClose={onClose} open><Box component="form" onSubmit={save}><DialogTitle>{user ? t("manageUser") : t("createUser")}</DialogTitle><DialogContent><Box sx={{ display: "grid", gap: 2, pt: 1 }}>{error && <Alert severity="error">{error}</Alert>}<Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" } }}><TextField disabled={busy || !online} label={t("username")} onChange={(event) => setUsername(event.target.value)} required value={username} /><TextField disabled={busy || !online} label={t("email")} onChange={(event) => setEmail(event.target.value)} type="email" value={email} /><TextField disabled={busy || !online} helperText={user ? t("passwordOptional") : t("passwordMinimum")} label={user ? t("resetPassword") : t("password")} onChange={(event) => setPassword(event.target.value)} required={!user} type="password" value={password} /><FormControl><InputLabel id="user-status">{t("status")}</InputLabel><Select label={t("status")} labelId="user-status" onChange={(event) => setStatus(event.target.value as Status)} value={status}><MenuItem value="active">{t("active")}</MenuItem><MenuItem value="inactive">{t("inactive")}</MenuItem></Select></FormControl></Box>
    <Autocomplete multiple disableCloseOnSelect openOnFocus {...roleList.props} options={roleList.rows}
      getOptionDisabled={role => roles.length > 0 && !roleIds.includes(role.id) && (assistant || roles.some(r => ["purchase_agent","data_entry","senior_management"].includes(r.code)) || ["restaurant_assistant","purchase_agent","data_entry","senior_management"].includes(role.code))}
      loading={roleList.loading} value={roles} onChange={(_, next) => setRoles(next)} disabled={busy || !online}
      isOptionEqualToValue={(a,b) => a.id === b.id} getOptionLabel={role => role.name + " (" + role.code + ")"}
      renderInput={params => <TextField {...params} label={t("roles")} error={!!roleList.error} helperText={roleList.error?.message} />} />
    <Autocomplete multiple disableCloseOnSelect openOnFocus {...branchList.props} options={branchList.rows} getOptionDisabled={branch => branch.status !== "active" || (excluded(branch) && !branchIds.includes(branch.id))}
      loading={branchList.loading} value={branches} onChange={(_, next) => setBranches(next)} disabled={busy || !online}
      isOptionEqualToValue={(a,b) => a.id === b.id} getOptionLabel={branch => branch.code + " · " + branchName(branch, i18n.language)}
      renderInput={params => <TextField {...params} label={t("branchScopes")} error={missingBranch || !!branchList.error} helperText={branches.some(excluded) ? t("chefBranchConflict") : assistant ? t("photoScope") : missingBranch ? t("employeeBranchRequired") : branchList.error?.message} />} />
  </Box></DialogContent><DialogActions><Button disabled={busy} onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={!online || roleIds.length === 0 || missingBranch} type="submit" variant="contained">{t("save")}</BusyButton></DialogActions></Box></Dialog>;
}

export function RolesPage({ online, readable = online }: { online: boolean; readable?: boolean }) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<Role | null | undefined>(undefined);
  const [search, setSearch] = useState("");
  const term = useSearchTerm(search);
  const [page, setPage] = usePage(term);
  const result = usePageData<PageResult<Role>>("access", readable ? `/api/v1/admin/roles/page?page=${page}&pageSize=${PAGE_SIZE}${term ? "&search="+encodeURIComponent(term) : ""}` : null);
  const grants = usePageData<{ id: string; code: string; name: string }[]>("access", online && dialog !== undefined ? "/api/v1/admin/permissions" : null);
  const roles = result.data?.items ?? [];
  const permissions = grants.data;
  const loading = result.loading || grants.loading;
  const error = result.error || grants.error;
  const load = () => invalidatePages("access");
  return <Box><PageHeader title={t("rolesPermissions")} help={t("permissionsHelp")} actions={<Button disabled={!online} onClick={() => setDialog(null)} startIcon={<AddOutlinedIcon />} variant="contained">{t("createRole")}</Button>} /><SectionCard><TextField fullWidth sx={{ mb: 2 }} label={t("search")} value={search} onChange={event => setSearch(event.target.value)} />{loading ? <PageProgress /> : error ? <ErrorState action={<Button onClick={() => void load()} variant="outlined">{t("retry")}</Button>} message={error} title={t("loadFailed")} /> : <DataGrid component={Paper} variant="outlined"><Table aria-label={t("rolesPermissions")} size="small"><TableHead><TableRow><TableCell>{t("code")}</TableCell><TableCell>{t("name")}</TableCell><TableCell>{t("assignedUsersColumn")}</TableCell><TableCell>{t("permissions")}</TableCell><TableCell align="right">{t("actions")}</TableCell></TableRow></TableHead><TableBody>{roles.map((role) => <TableRow hover key={role.id}><TableCell>{role.code}</TableCell><TableCell>{role.name}</TableCell><TableCell>{role._count?.userRoles ?? 0}</TableCell><TableCell>{role._count?.permissions ?? 0}</TableCell><TableCell align="right"><Button disabled={!online} onClick={() => setDialog(role)} size="small" startIcon={<EditOutlinedIcon />}>{t("manage")}</Button></TableCell></TableRow>)}</TableBody></Table></DataGrid>}<PageNav page={page} total={result.data?.total ?? 0} onChange={setPage} /></SectionCard>{dialog !== undefined && permissions && <RoleDialog role={dialog} permissions={permissions} online={online} onClose={() => setDialog(undefined)} onSaved={async () => { setDialog(undefined); await load(); }} />}</Box>;
}

function RoleDialog({ role, permissions, online, onClose, onSaved }: { role: Role | null; permissions: { id: string; code: string; name: string }[]; online: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation(); const [detail, setDetail] = useState<{ id: string; code: string; name: string; description?: string | null; permissions: { id: string }[] } | null>(null); const [code, setCode] = useState(role?.code ?? ""); const [name, setName] = useState(role?.name ?? ""); const [description, setDescription] = useState(role?.description ?? ""); const [permissionIds, setPermissionIds] = useState<string[]>([]); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!role) return; void api<typeof detail>(`/api/v1/admin/roles/${role.id}`).then((data) => { setDetail(data); setName(data?.name ?? ""); setDescription(data?.description ?? ""); setPermissionIds(data?.permissions.map((permission) => permission.id) ?? []); }).catch((caught) => setError(errorMessage(caught, "Administrative data could not be loaded."))); }, [role]);
  const toggle = (id: string) => setPermissionIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  const save = async (event: FormEvent) => { event.preventDefault(); if (!online) return; setBusy(true); setError(null); try { if (!role) { await mutation("/api/v1/admin/roles", "POST", { code, name, description: description || null }); } else if (role.code.startsWith("system_") || ["branch_employee", "branch_manager", "warehouse_manager", "warehouse_worker"].includes(role.code)) { await mutation(`/api/v1/admin/roles/${role.id}/permissions`, "POST", { ids: permissionIds }); } else { await mutation(`/api/v1/admin/roles/${role.id}`, "PATCH", { name, description: description || null }); await mutation(`/api/v1/admin/roles/${role.id}/permissions`, "POST", { ids: permissionIds }); } await onSaved(); } catch (caught) { setError(errorMessage(caught, t("saveFailed"))); } finally { setBusy(false); } };
  const fixed = !!role && ["restaurant_assistant","purchase_agent","data_entry","senior_management"].includes(role.code);
  const builtIn = fixed || Boolean(role && ["system_admin", "branch_employee", "branch_manager", "warehouse_manager", "warehouse_worker"].includes(role.code));
  return <Dialog fullWidth maxWidth="md" onClose={onClose} open><Box component="form" onSubmit={save}><DialogTitle>{role ? t("manageRole") : t("createRole")}</DialogTitle><DialogContent><Box sx={{ display: "grid", gap: 2, pt: 1 }}>{error && <Alert severity="error">{error}</Alert>}<Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" } }}><TextField disabled={busy || !online || Boolean(role)} label={t("code")} onChange={(event) => setCode(event.target.value)} required value={code} /><TextField disabled={busy || !online || builtIn} label={t("name")} onChange={(event) => setName(event.target.value)} required value={name} /></Box><TextField disabled={busy || !online || builtIn} label={t("descriptionField")} multiline onChange={(event) => setDescription(event.target.value)} rows={2} value={description} /><Typography component="h3" variant="subtitle1">{t("permissions")}</Typography>{builtIn && <Alert severity="info">{t(role?.code==="senior_management" ? "mealRoleScope" : fixed ? "photoScope" : "builtInRoleNotice")}</Alert>}<FormGroup row>{permissions.map((permission) => <FormControlLabel control={<Checkbox disabled={fixed || permission.code==="meal.approve"} checked={permissionIds.includes(permission.id)} onChange={() => toggle(permission.id)} />} key={permission.id} label={`${t(`permission_${permission.code.replace(/\./g, "_")}`, { defaultValue: permission.name })} (${permission.code})`} />)}</FormGroup>{detail && <Typography color="text.secondary" variant="body2">{t("assignedUsers", { count: (detail as unknown as { users?: unknown[] }).users?.length ?? 0 })}</Typography>}</Box></DialogContent><DialogActions><Button disabled={busy} onClick={onClose}>{t("cancel")}</Button><BusyButton busy={busy} disabled={fixed || !online || (!role && !code)} type="submit" variant="contained">{t("save")}</BusyButton></DialogActions></Box></Dialog>;
}

export function AdministrationWorkspace({ path, online, live = online }: { path: string; online: boolean; live?: boolean }) {
  const spec = useMemo(() => moduleSpecs.find((candidate) => path.endsWith(candidate.key)), [path]);
  if (path === "#/admin/document-numbering") return <DocumentNumberingPage online={online} />;
  if (path === "#/admin/history") return <HistoricalRecordsPage online={online} live={live} />;
  if (spec) return <MasterDataPage key={spec.key} live={live} online={online} spec={spec} />;
  if (path.endsWith("users")) return <UsersPage readable={online} online={live} />;
  return <RolesPage readable={online} online={live} />;
}
