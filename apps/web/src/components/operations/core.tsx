import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "@mui/material";
import { workspaceFetch, Queued, withQueue } from "../../workspace-store";
import { invalidatePages } from "../../data-pages";
import { notifyApiAccess } from "../../session-events";
import { Icon } from "./icons";
import warehouse from "./warehouse.svg";
import "./operations.css";

export type Named = { nameAr: string; nameEn?: string | null; nameUr?: string | null };
export type Unit = Named & { id: string; factor: string; base: boolean; code: string };
export type Item = Named & {
  id: string;
  sku: string;
  units: Unit[];
  image: string | null;
  defaultSupplierId?: string;
};
export type Line = { id: string; itemId: string; unitId: string; quantity: string; factor: string; unit: Named };
export type Kind = "daily" | "monthly";
export type Order = {
  id: string;
  version: number;
  number: string;
  branch: Named & { id: string; code: string };
  kind: Kind;
  status: string;
  created: string;
  approved: string;
  lines: Line[];
};
export type Items = Record<string, Item>;
export type Offer = {
  id: string;
  name: string;
  last: string | null;
  average: string | null;
  lastByFactor?: Record<string, string>;
  excluded?: { unit: number; tax: number; invalid: number };
  reference: string | null;
  date: string | null;
  quantity: string | null;
};
export type Prices = Record<string, Offer[]>;
export type Part = { lineId: string; requestId: string; buy: string; demand: string };
export type Group = {
  itemId: string;
  available: string | null;
  stock?: { quantity: string; factor: string; unitId: string };
  demand: string;
  suggested: string | null;
  buy: string | null;
  parts: Part[];
};
export type Share = { supplierId: string; quantity: string };
export type SheetRow = {
  itemId: string;
  name: string;
  unit: string;
  sku: string;
  quantity: string;
  branch: string;
  request: string;
  cost: string | null;
  supplier: string;
};
export type Batch = {
  kind: Kind;
  id: string | null;
  revision: number;
  issuedAt: string | null;
  sheets: { id: string; number: string; snapshot: SheetRow[] }[];
  orders: Order[];
  groups: Group[];
  state: {
    edits: Record<string, { unitId: string; quantity: string; factor: string }>;
    purchase: Record<string, string>;
    allocation: Record<string, { shares: Share[]; basis: "last" | "average" }>;
  };
};
export type Board = { items: Items; batches: Batch[] };
export type Props = {
  user: string;
  scope: string;
  refresh: number;
  live: boolean;
  permissions: readonly string[];
  pending: string[];
};
export function useText() {
  const { i18n } = useTranslation();
  const lang = i18n.language.slice(0, 2);
  const t = (ar: string, en: string, ur: string) => (lang === "ar" ? ar : lang === "ur" ? ur : en);
  const name = (x?: Named) => (x ? t(x.nameAr, x.nameEn || x.nameAr, x.nameUr || x.nameEn || x.nameAr) : "—");
  const kind = (k: Kind) => (k === "daily" ? t("يومية", "Daily", "روزانہ") : t("شهرية", "Monthly", "ماہانہ"));
  return { t, name, kind };
}
export const date = (s: string, time = false) =>
  new Date(s).toLocaleString("en-GB", {
    timeZone: "Asia/Riyadh",
    ...(time ? { hour: "2-digit", minute: "2-digit" } : { dateStyle: "short" }),
  });
export const qty = (n: number) => Number(n.toFixed(6));
export const valid = (v: string) => /^\d{1,12}(\.\d{1,6})?$/.test(v);
export const base = (i: Item) => i.units.find(u => u.base);
export const keyOf = (b: Batch) => b.id ?? b.kind;
export const version = (b: Batch) => ({
  runId: b.id,
  kind: b.kind,
  revision: b.revision,
  requests: b.orders.map(o => ({ id: o.id, version: o.version })),
});
export const root = "/api/v1/operations/";
export async function read<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await workspaceFetch(path, { credentials: "same-origin", ...init });
  const body = await r.json().catch(() => null);
  notifyApiAccess(r.status, body, init?.method);
  if (!r.ok || !body) throw new Error(String(r.status));
  return body;
}
export async function post(path: string, body: unknown, label?: string) {
  async function send() {
    const { csrfToken } = await read<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store" });
    const data = await read<{ runId?: string; batch?: Batch }>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify(body),
    });
    void invalidatePages("queue", "requests", "reports");
    return data;
  }
  return label ? withQueue(path, "POST", body, label, send) : send();
}
export function useWork(refreshAfterSave = true) {
  const { t } = useText();
  const [busy, setBusy] = useState(false),
    [msg, set] = useState(""),
    [err, error] = useState(""),
    [revision, reload] = useState(0);
  const lock = useRef(false);
  async function run(fn: () => Promise<unknown>, success = "", queued?: () => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    error("");
    set("");
    try {
      await fn();
      set(success);
      if (refreshAfterSave) reload(x => x + 1);
    } catch (e) {
      if (e instanceof Queued) {
        set(e.message);
        queued?.();
      } else
        error(
          (e as Error).message === "409"
            ? t(
                "تغيّرت البيانات. حدّث الصفحة وراجع الكميات.",
                "Data changed. Reload and review quantities.",
                "ڈیٹا تبدیل ہوا۔ دوبارہ لوڈ کریں۔"
              )
            : t(
                "تعذر الحفظ. راجع الاتصال والكميات والصلاحيات.",
                "Save failed. Check connection, quantities and access.",
                "محفوظ نہیں ہوا۔ رابطہ، مقدار اور اجازت دیکھیں۔"
              )
        );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    revision,
    refresh: () => reload(x => x + 1),
    err,
    msg,
    notice:
      err || msg ? (
        <button
          className={err ? "notice warn" : "notice"}
          onClick={() => {
            set("");
            error("");
          }}
          role="status"
        >
          {err || msg} ×
        </button>
      ) : null,
  };
}
export function useRead<T>(path: string, revision: number, keepOnError = false) {
  const [state, update] = useState<{ path: string; value?: T; failed?: boolean }>({ path: "" });
  useEffect(() => {
    let live = true;
    read<T>(path)
      .then(value => {
        if (live) update({ path, value });
      })
      .catch(() => {
        if (live) update(previous => keepOnError && previous.path === path && previous.value !== undefined
          ? { ...previous, failed: true } : { path, failed: true });
      });
    return () => {
      live = false;
    };
  }, [path, revision, keepOnError]);
  return state.path === path ? state : { path };
}
export function Loading({ failed, retry }: { failed?: boolean; retry: () => void }) {
  const { t } = useText();
  return (
    <div className="empty">
      {failed ? (
        <button onClick={retry}>
          {t("تعذّر التحميل · إعادة المحاولة", "Load failed · Retry", "دوبارہ کوشش کریں")}
        </button>
      ) : (
        t("جارٍ التحميل…", "Loading…", "لوڈ ہو رہا ہے…")
      )}
    </div>
  );
}
export function Banner({
  title,
  metrics,
  reload,
}: {
  title: string;
  metrics: [ReactNode, string][];
  reload: () => void;
}) {
  const { t } = useText();
  return (
    <div className="hero cover">
      <div className="intro">
        <div className="date">
          <Icon name="date" />
          {new Date().toLocaleDateString(document.documentElement.lang || "ar", {
            dateStyle: "long",
            timeZone: "Asia/Riyadh",
            calendar: "gregory",
            numberingSystem: "latn",
          })}
          <button title={t("تحديث", "Refresh", "تازہ کریں")} onClick={reload}>
            <Icon name="reset" />
          </button>
        </div>
        <h1>{title}</h1>
      </div>
      <div className="counts">
        {metrics.map(([n, label]) => (
          <div key={label}>
            <bdi>{n}</bdi>
            {label}
          </div>
        ))}
      </div>
      <img className="scene" src={warehouse} alt="" />
    </div>
  );
}
export function Seg({
  items,
  value,
  set,
  disabled,
}: {
  disabled?: boolean[];
  items: string[];
  value: number;
  set: (v: number) => void;
}) {
  return (
    <div className="seg">
      {items.map((x, i) => (
        <button
          disabled={disabled?.[i]}
          key={x}
          aria-pressed={value === i}
          className={value === i ? "on" : ""}
          onClick={() => set(i)}
        >
          {x}
        </button>
      ))}
    </div>
  );
}
export function Search({ value, set, hint }: { value: string; set: (s: string) => void; hint: string }) {
  return (
    <div className="searchbox">
      <Icon name="search" />
      <input
        type="search"
        id="search"
        aria-label={hint}
        placeholder={hint}
        maxLength={160}
        value={value}
        onChange={e => set(e.target.value)}
      />
    </div>
  );
}
export function Pic({ item }: { item: Item }) {
  const { name } = useText();
  return (
    <div className="product">
      {item.image ? (
        <img src={item.image} alt="" loading="lazy" onError={e => (e.currentTarget.hidden = true)} />
      ) : (
        <Icon name="box" />
      )}
      <div>
        <b>{name(item)}</b>
        <small>{item.sku}</small>
      </div>
    </div>
  );
}
export function Pill({ children, s = 4 }: { children: ReactNode; s?: number }) {
  return (
    <span className={"pill s" + s}>
      <i className="dot" />
      {children}
    </span>
  );
}
export function Hint({ children, title }: { children: ReactNode; title: ReactNode }) {
  const [open, set] = useState(false);
  return (
    <Tooltip
      title={<div style={{ whiteSpace: "pre-line" }}>{title}</div>}
      slotProps={{ popper: { disablePortal: true } }}
      open={open}
      enterDelay={300}
      onOpen={() => set(true)}
      onClose={() => set(false)}
    >
      <button type="button" className="hint" onClick={() => set(true)} onBlur={() => set(false)}>
        {children}
      </button>
    </Tooltip>
  );
}
export function Grid({ h, rows, cls = "" }: { h: string[]; rows: ReactNode[][]; cls?: string }) {
  const { t } = useText();
  return rows.length ? (
    <table className={"listing " + cls}>
      <thead>
        <tr>
          {h.map((x, i) => (
            <th key={i}>{x}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((x, j) => (
              <td data-label={h[j]} key={j}>
                {x}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ) : (
    <div className="empty">{t("لا توجد بيانات للعرض", "No results", "کوئی نتیجہ نہیں")}</div>
  );
}
export function Pages({ page, total, set }: { page: number; total: number; set: (n: number) => void }) {
  const { t } = useText();
  return (
    <div className="row pages">
      <button className="btn" disabled={page <= 1} onClick={() => set(page - 1)}>
        {t("السابق", "Previous", "پچھلا")}
      </button>
      <bdi>
        {page} / {Math.max(1, Math.ceil(total / 15))}
      </bdi>
      <button className="btn" disabled={page * 15 >= total} onClick={() => set(page + 1)}>
        {t("التالي", "Next", "اگلا")}
      </button>
    </div>
  );
}
export function Modal({
  children,
  foot,
  title,
  close,
  wide = false,
}: {
  children: ReactNode;
  foot?: ReactNode;
  title: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    { t } = useText();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "wide" : ""}
      onCancel={e => {
        e.preventDefault();
        close();
      }}
    >
      <div className="dhead between">
        <h2>{title}</h2>
        <button aria-label={t("إغلاق", "Close", "بند")} onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <div className="dbody">{children}</div>
      {foot && <div className="dfoot between">{foot}</div>}
    </dialog>
  );
}
export function UnitPick({
  item,
  value,
  set,
  disabled,
}: {
  item: Item;
  value: string;
  set: (v: string) => void;
  disabled?: boolean;
}) {
  const { name, t } = useText();
  return (
    <select
      aria-label={t("وحدة", "Unit", "اکائی") + " " + name(item)}
      className="unit"
      disabled={disabled}
      value={value}
      onChange={e => set(e.target.value)}
    >
      {!item.units.some(u => u.id === value) && (
        <option value={value} disabled>
          —
        </option>
      )}
      {item.units.map(u => (
        <option value={u.id} key={u.id}>
          {name(u)}
          {u.base ? "" : " × " + u.factor}
        </option>
      ))}
    </select>
  );
}
