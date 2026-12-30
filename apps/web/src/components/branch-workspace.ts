import { posProgressEvent } from "../photo-library";
import { renewBackground } from "../background-client";
import { useEffect, useState } from "react";
import { ACCESS_KEY, branchAccess, warmPhotos, missingPhotos, forgetAccess, offlineWindow, photoKey, readSnapshot,
  saveSnapshot, scopeKey, mergeCatalog, usableBaseline, type CatalogDelta, type Snapshot } from "../branch-cache";
import { CATALOG_CHANGED, endSession } from "../session-events";
import { normalizeSearch } from "../data-pages";
import type { CatalogPage } from "./cart-sync";

type Workspace = { delta?: CatalogDelta; actor: string; catalog: Snapshot | null; username: string };
type Loaded = { data: Workspace; verified: boolean; expires: number };

export function useBranchWorkspace(actor: string | undefined, online: boolean, expectedBranch?: string, workspaceScope?: string) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [warning, setWarning] = useState<"cacheStorage" | "cachePhotos" | null>(null);
  const [photoProgress, setPhotoProgress] = useState<{done:number;total:number} | null>(null);
  const active = loaded?.data.actor === actor ? loaded : undefined;
  const branchId = active?.data.catalog?.branch.id;
  useEffect(() => {
    if (!actor || !online) return;
    const reload = () => setRetry(n => n + 1);
    window.addEventListener(CATALOG_CHANGED,reload);
    return () => window.removeEventListener(CATALOG_CHANGED,reload);
  },[actor,online]);
  useEffect(() => {
    if (!actor) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: number;
    let photos: AbortController | undefined;
    let scope = expectedBranch ?? branchId;
    let baseline: Snapshot | undefined;
    const restore = async () => {
      const access = branchAccess();
      if (!access || access.actor !== actor || (scope && access.branchId !== scope)) return;
      const catalog = await readSnapshot(access);
      if (!catalog || signal.aborted || branchAccess()?.expires !== access.expires) return;
      if (scope && access.branchId !== scope) return;
      scope = access.branchId;
      baseline = catalog;
      setLoaded(old => old?.data.actor === actor ? old : {
        data: { actor, catalog, username: access.username }, verified: false, expires: access.expires,
      });
      if (!online) {
        const total = catalog.items.filter(item => item.imageAvailable).length;
        const missing = await missingPhotos(catalog.items).catch(() => total);
        if (signal.aborted || branchAccess()?.expires !== access.expires) return;
        setPhotoProgress(total ? {done:total-missing,total} : null);
        setWarning(missing ? "cachePhotos" : null);
      }
    };
    const refresh = async () => {
      try {
        const base = await usableBaseline(baseline).catch(() => undefined);
        if (signal.aborted) return;
        const response = await fetch("/api/v1/requisition/offline", {
          headers: base?.cursor ? {"X-ROM-Catalog": base.cursor} : undefined,
          cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        });
        if (signal.aborted) return;
        if ([400, 401, 403].includes(response.status)) {
          const error = await response.json().catch(() => null);
          if (!signal.aborted) endSession(error?.code === "ACCOUNT_DISABLED");
          return;
        }
        if (!response.ok) throw new Error("Catalog unavailable");
        const data = await response.json() as Workspace;
        if (signal.aborted) return;
        if (data.actor !== actor || (scope && data.catalog?.branch.id !== scope)) return endSession();
        if (data.catalog === undefined) throw new Error("Invalid catalog");
        let catalog = data.catalog;
        const expires = Date.now() + offlineWindow;
        if (!catalog) {
          forgetAccess();
          setLoaded({ data, verified: true, expires });
          return;
        }
        scope = catalog.branch.id;
        renewBackground(actor, scope);
        const key = scopeKey(actor, scope);
        for (const item of catalog.items) {
          if (item.imageUrl) item.localImage = photoKey(key, item.imageUrl);
        }
        if (data.delta) {
          baseline = undefined;
          data.catalog = catalog = mergeCatalog(base, catalog, data.delta);
        }
        baseline = catalog;
        setLoaded({ data, verified: true, expires });
        setFailed(false);
        setWarning(null);
        const total = catalog.items.filter(item => item.imageAvailable).length;
        setPhotoProgress(total ? {done:0,total} : null);
        timer = window.setTimeout(refresh, Math.min(4 * 60000, offlineWindow / 2));
        try {
          await saveSnapshot(actor, catalog);
          if (signal.aborted) return;
          localStorage.setItem(ACCESS_KEY, JSON.stringify({ actor, username: data.username, branchId: scope, expires, workspaceScope }));
        } catch {
          if (!signal.aborted) { forgetAccess(); setWarning("cacheStorage"); posProgressEvent(key,0,total,false,true); }
          return;
        }
        photos?.abort();
        photos = new AbortController();
        const download = photos.signal;
        warmPhotos(key, catalog.items, download, (done, count) => {
          if (!download.aborted && (done % 5 === 0 || done === count)) {
            setPhotoProgress({done,total:count});
            posProgressEvent(key,done,count,true);
          }
        }, missing => {
          posProgressEvent(key,total-missing,total,false);
          if (!total) return;
          setPhotoProgress({done: total - missing, total});
          setWarning(missing ? "cachePhotos" : null);
        });
      } catch {
        if (signal.aborted) return;
        if (scope) posProgressEvent(scopeKey(actor,scope),0,0,false,true);
        setLoaded(old => old && { ...old, verified: false });
        setFailed(true);
        timer = window.setTimeout(refresh, 5000);
        if (!expectedBranch) await restore().catch(() => undefined);
      }
    };
    if (online) {
      // Only pre-load after the authenticated session confirms this exact scope.
      if (expectedBranch) void restore().catch(() => undefined).then(refresh);
      else void refresh();
    } else {
      setLoaded(old => old && { ...old, verified: false });
      void restore().catch(() => undefined).finally(() => { if (!signal.aborted) setFailed(true); });
    }
    return () => { controller.abort(); photos?.abort(); window.clearTimeout(timer); };
  }, [actor, online, retry, expectedBranch, workspaceScope]);

  useEffect(() => {
    if (!actor || !active?.data.catalog) return;
    const check = () => { if (Date.now() >= active.expires) endSession(); };
    const timer = window.setTimeout(check, Math.max(0, active.expires - Date.now()));
    const storage = (event: StorageEvent) => {
      if (event.key !== ACCESS_KEY && event.key !== null) return;
      const access = branchAccess();
      if (access?.actor !== actor || access.branchId !== branchId) endSession();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("storage", storage);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("storage", storage);
    };
  }, [active, actor, branchId]);
  return { workspace: active?.data, photoProgress, verified: !!active?.verified && online, failed, warning,
    refresh: () => { setFailed(false); setRetry(x => x + 1); } };
}

export function localPage(catalog: Snapshot, category: string, search: string, locale: string,
  page: number, pageSize: number): CatalogPage {
  const normalize = (text: string) => normalizeSearch(text).toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, "");
  const term = normalize(search);
  const order = new Map(catalog.pos.categories.map((entry, i) => [entry.id, i]));
  const popular = new Map(catalog.popular.map((id, i) => [id, i]));
  const results = catalog.items.filter(item => {
    if (term) return [item.sku, item.barcode, item.nameAr, item.nameEn, item.nameUr]
      .some(value => value && normalize(value).includes(term));
    return category === "all" || (category === "popular" ? popular.has(item.branchItemId) : item.categoryId === category);
  });
  const key = locale === "ur" ? "nameUr" : locale === "en" ? "nameEn" : "nameAr";
  const collator = new Intl.Collator(locale);
  results.sort((a, b) => {
    if (term) return collator.compare(a.sku, b.sku);
    if (category === "popular") return popular.get(a.branchItemId)! - popular.get(b.branchItemId)!;
    return (order.get(a.categoryId) ?? order.size) - (order.get(b.categoryId) ?? order.size)
      || collator.compare(a[key], b[key]) || collator.compare(a.sku, b.sku) || a.branchItemId.localeCompare(b.branchItemId);
  });
  return { page, pageSize, total: results.length, data: results.slice((page - 1) * pageSize, page * pageSize) };
}
