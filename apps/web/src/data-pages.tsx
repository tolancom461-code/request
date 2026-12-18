import { useEffect, useState, useContext } from "react";
import { QueryClient, QueryClientContext, useQuery, useInfiniteQuery } from "@tanstack/react-query";
import { Box, LinearProgress, Pagination, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { useLiveQuery } from "dexie-react-hooks";
import { cachedPage, current, workspaceFetch } from "./workspace-store";
import { notifyApiAccess } from "./session-events";

export const PAGE_SIZE = 15;
const seconds = {
  master: [600,1800], reference: [1800,3600], catalog: [300,1800],
  history: [900,1800], purchases: [300,900], requests: [15,300],
  queue: [10,300], reports: [60,600], access: [30,300],
} as const;
type Area = keyof typeof seconds;
export const pageClient = new QueryClient();
export function clearPages() { pageClient.clear(); }
export function invalidatePages(...areas: Area[]) {
  return pageClient.invalidateQueries({ predicate: q => areas.includes(q.queryKey[0] as Area) });
}
export function normalizeSearch(value: string) {
  return value.trim().replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15));
}
export function useSearchTerm(value: string) {
  const [term, setTerm] = useState(() => normalizeSearch(value));
  useEffect(() => {
    const timer = setTimeout(() => setTerm(normalizeSearch(value)), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return value.trim() ? term : "";
}

// Associate the page number with its filters so a new term never requests the old page.
export function usePage(filters: string) {
  const [cursor, set] = useState({ filters, page: 1 });
  if (cursor.filters !== filters) set({ filters, page: 1 });
  return [cursor.filters === filters ? cursor.page : 1, (page: number) => set({ filters, page })] as const;
}

function usePageClient(key: string | null) {
  const local = useContext(QueryClientContext) ?? pageClient;
  useEffect(() => {
    const inactive = local.getQueryCache().findAll({ type: "inactive", fetchStatus: "idle", predicate: q => q.getObserversCount() === 0 })
      .sort((a,b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
    for (const q of inactive.slice(80)) local.getQueryCache().remove(q);
  }, [local, key]);
  return local;
}

export function usePageData<T>(area: Area, path: string | null, revision = 0, enabled = true) {
  const local = usePageClient(path);
  const [fresh, retain] = seconds[area];
  // Paint previously opened pages while TanStack refreshes them. Never show a
  // previous URL's data (or a cached page following a server-side denial).
  const scope = current.scope;
  const saved = useLiveQuery(async () => {
    if (!scope || !path || !enabled || !current.connected) return;
    const page = await cachedPage(scope,path);
    if (!page) return;
    try { return {scope,path,data:JSON.parse(page.json) as T}; } catch { return; }
  },[scope,path,enabled]);
  const preview = saved && saved.scope === scope && saved.path === path ? saved.data : undefined;
  const result = useQuery<T>({
    queryKey: [area, path, revision], enabled: enabled && !!path, retry: false, networkMode: "always",
    staleTime: fresh * 1000, gcTime: retain * 1000,
    queryFn: async ({ signal }) => {
      const res = await workspaceFetch(path!, { signal, cache: "no-store", credentials: "same-origin" });
      const body = await res.json().catch(() => null);
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      notifyApiAccess(res.status, body);
      if (!res.ok) throw new Error(body?.message || "HTTP " + res.status);
      return body;
    },
  }, local);
  return { data: path && !result.error ? result.data ?? preview : undefined, error: result.error?.message,
    loading: result.isLoading && preview === undefined, fetching: result.isFetching, refresh: result.refetch };
}

export function PageNav({ page, total, onChange, size = PAGE_SIZE }: {
  page: number; total: number; onChange: (p: number) => void; size?: number;
}) {
  const count = Math.max(1, Math.ceil(total / size));
  const { i18n } = useTranslation();
  if (!total && page === 1) return null;
  return <Box sx={{ mt: 2, display:"flex", gap:1, alignItems:"center", justifyContent:"space-between", flexWrap:"wrap" }}>
    <Typography variant="body2" color="text.secondary">
      <bdi>{Math.min(total,(page-1)*size+1)}–{Math.min(total,page*size)}</bdi>
      {" "}{i18n.language.startsWith("ar") ? "من" : i18n.language.startsWith("ur") ? "از" : "of"} {total}
    </Typography>
    {count > 1 && <Pagination count={count} page={page} size="small" siblingCount={0} onChange={(_,n)=>onChange(n)} />}
  </Box>;
}

export function PageProgress() { return <LinearProgress sx={{ my: 1 }} />; }

export function useCatalog<T extends { data: unknown[]; total: number }>(url: string | null, area: Area = "catalog") {
  const local = usePageClient(url);
  return useInfiniteQuery({
    queryKey: [area, url, "scroll"],
    initialPageParam: 1, enabled: Boolean(url), retry: false, networkMode: "always",
    staleTime: seconds[area][0] * 1000, gcTime: seconds[area][1] * 1000,
    queryFn: async ({ pageParam, signal }): Promise<T> => {
      const res = await workspaceFetch(url + "&page=" + pageParam, { signal, cache: "no-store", credentials: "same-origin" });
      const body = await res.json();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      notifyApiAccess(res.status, body);
      if (!res.ok) throw new Error(body?.message || "HTTP " + res.status);
      return body.items ? { ...body, data: body.items } : body;
    },
    getNextPageParam: (last, pages) => last.data.length && pages.length * PAGE_SIZE < last.total ? pages.length + 1 : undefined,
  }, local);
}

export function useLookup<T>(endpoint: string, enabled: boolean, area: Area = "master") {
  const [text, setText] = useState("");
  const term = useSearchTerm(text);
  const query = new URLSearchParams({ pageSize: String(PAGE_SIZE), status: "active", sortDir: "asc" });
  if (term) query.set("search", term);
  const result = useCatalog<{ data: T[]; total: number }>(enabled ? endpoint + "?" + query : null, area);
  const rows = result.data?.pages.flatMap(x => x.data) ?? [];
  const onScroll = (event: React.UIEvent<HTMLElement>) => {
    const node = event.currentTarget;
    if (node.scrollHeight - node.clientHeight - node.scrollTop < 60 && result.hasNextPage && !result.isFetching)
      void result.fetchNextPage({ cancelRefetch: false });
  };
  return {
    rows, error: result.error, loading: result.isFetching,
    props: {
      filterOptions: (options: T[]) => options,
      onInputChange: (_: unknown, value: string, reason: string) => setText(reason === "input" ? value : ""),
      slotProps: { listbox: { onScroll } },
    },
  };
}
