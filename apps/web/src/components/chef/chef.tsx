import { current as workspace } from "../../workspace-store";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ProductPhoto } from "../catalog-image";
import { Loading, Pages, read, useRead, useText, type Named } from "../operations/core";
import { useSearchTerm } from "../../data-pages";
import { imageUploadFile } from "../upload-file";
import "./chef.css";

const root = "/api/v1/chef/";
type Option = Named & { id: string };
type Photo = { id: string; url: string };
type Card = { name: string; photoId: string; unitId: string; image?: string };
type Trial = Card & { id: string; revision: number; itemId: string | null };
type Product = Option & {
  sku: string;
  image: string | null;
  active: boolean;
  unit?: string;
  imageObjectKey: string | null;
};
type Line = {
  id: string;
  name: string;
  market: string;
  qty: number;
  unit: string;
  image?: string | null;
  fresh?: Card;
  experimental?: boolean;
};
type Order = {
  chefId?: string;
  workflow?: Transfer;
  id: string;
  number: string;
  state: "sent" | "buying" | "purchased";
  lines: Line[];
  notes: string;
  createdAt: string;
};
type Warehouse = Order & { recipe: { name: string; version: number; branch: Option } };
type Recipe = {
  id: string;
  family: string;
  version: number;
  revision: number;
  name: string;
  servings: number;
  notes: string;
  lines: Line[];
  photos: string[];
  tasting: string;
  canReceive?: boolean;
  state:
    | "checking"
    | "planning"
    | "transfer"
    | "shopping"
    | "correction"
    | "receipt"
    | "review"
    | "ready"
    | "testing"
    | "approved"
    | "revise"
    | "rejected";
  purchase?: Order;
  createdAt: string;
};
type Work = { units: Option[]; categories: Option[]; trials: Trial[]; recipes: Recipe[]; photos: Photo[] };
type Action = (job: () => Promise<void>, msg?: string, invalid?: string) => Promise<void>;
type Context = { base: string; data: Work; act: Action; busy: boolean; reload: () => void };
const status = {
  checking: "بانتظار الفحص",
  planning: "قرار المستودع",
  shopping: "قيد الشراء",
  transfer: "بانتظار التحويل",
  receipt: "بانتظار الاستلام",
  correction: "اختلاف في التحويل",
  review: "بانتظار الإدارة العليا",
  ready: "إصدار سابق",
  testing: "قيد التجربة",
  revise: "يحتاج تعديل",
  approved: "معتمد",
  rejected: "مرفوض",
};
const states = [...new Set(Object.values(status))];
const approvedTab = states.indexOf("معتمد") + 1;
const stages = { sent: "أُرسل للمستودع", buying: "قيد الشراء", purchased: "تم الشراء" };
const time = (v: string) =>
  new Date(v).toLocaleString("ar-SA-u-ca-gregory", { dateStyle: "medium", timeStyle: "short" });
const unitNames = (data: Pick<Work, "units">) =>
  Array.from(
    new Set([
      ...data.units.map(u => u.nameAr),
      "جرام",
      "كيلوجرام",
      "ملليلتر",
      "لتر",
      "حبة",
      "شريحة",
      "عبوة",
      "باكت",
      "كرتون",
    ])
  );
const source = (v: { id: string; revision: number }) => ({ id: v.id, revision: v.revision });
const clean = ({ name, photoId, unitId }: Card) => ({ name, photoId, unitId });
const valid = (x: number) => x > 0 && x <= 999999 && Number(x.toFixed(6)) === x;
async function send<T = unknown>(path: string, body: unknown, extra: Record<string, string> = {}) {
  const { csrfToken } = await read<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store" });
  const form = body instanceof FormData;
  return read<T>(path, {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken, ...extra, ...(form ? {} : { "Content-Type": "application/json" }) },
    body: form ? body : JSON.stringify(body),
  });
}
function useAction() {
  const [message, set] = useState(""),
    [busy, lock] = useState(false),
    pending = useRef(false);
  const success = useRef(false);
  useEffect(() => {
    if (!message || !success.current) return;
    const timer = window.setTimeout(() => set(""), 4500);
    return () => window.clearTimeout(timer);
  }, [message]);
  const act: Action = async (job, msg = "تم الحفظ", invalid) => {
    if (pending.current) return;
    pending.current = true;
    lock(true);
    set("");
    try {
      await job();
      success.current = true;
      set(msg);
    } catch (err) {
      success.current = false;
      const code = (err as Error).message;
      set(
        code === "409"
          ? "تغيّر السجل أو تكرر الاسم. حدّث البيانات قبل المحاولة."
          : code === "403"
            ? "لا تملك صلاحية هذا الإجراء."
            : code === "400"
              ? (invalid ?? "تعذر الحفظ. راجع الحقول والصورة والوحدة والمورد الداخلي.")
              : "تعذر تأكيد الحفظ. تحقّق من الاتصال وحدّث الصفحة."
      );
    } finally {
      lock(false);
      pending.current = false;
    }
  };
  return {
    act,
    busy,
    notice:
      busy || message ? (
        <div role="status" className="ch-alert">
          {busy ? "جارٍ الحفظ…" : message}
          {!busy && <button onClick={() => set("")}>×</button>}
        </div>
      ) : null,
  };
}
function Img({ url }: { url?: string | null }) {
  return url ? <ProductPhoto src={url} /> : null;
}
function Selector({
  rows,
  value,
  set,
  label,
}: {
  rows: Option[];
  value: string;
  set: (v: string) => void;
  label: string;
}) {
  const { name } = useText();
  return (
    <label>
      {label}
      <select value={value} onChange={e => set(e.target.value)}>
        <option disabled value="">
          اختر
        </option>
        {rows.map(x => (
          <option key={x.id} value={x.id}>
            {name(x)}
          </option>
        ))}
      </select>
    </label>
  );
}
function Qty({ line, change, units }: { line: Line; change: (l: Line) => void; units: string[] }) {
  return (
    <div className="ch-fields">
      <label>
        الكمية
        <input
          type="number"
          min=".000001"
          step="any"
          inputMode="decimal"
          value={line.qty || ""}
          onChange={e => change({ ...line, qty: +e.target.value })}
        />
      </label>
      <label>
        الوحدة
        <select value={line.unit} onChange={e => change({ ...line, unit: e.target.value })}>
          {Array.from(new Set([line.unit, ...units])).map(u => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </label>
    </div>
  );
}
function Upload({
  ctx,
  done,
  multiple = false,
  item,
}: {
  ctx: Context;
  done: (pics: Photo[]) => void;
  multiple?: boolean;
  item?: Product;
}) {
  const take = (list: FileList | null) => {
    if (!list?.length) return;
    const files = Array.from(list);
    if (files.some(f => f.size > 10485760) || files.length > 30) {
      window.alert("حتى 10 ميجابايت للصورة و30 صورة للتجربة");
      return;
    }
    void ctx.act(
      async () => {
        const pics: Photo[] = [];
        for (const file of files) {
          const data = new FormData();
          data.append("file", await imageUploadFile(file));
          if (item)
            await send(ctx.base + "/items/" + item.id + "/photo", data, {
              "X-ROM-Image-Operation": crypto.randomUUID(),
              "X-ROM-Image-Base": encodeURIComponent(item.imageObjectKey ?? "-"),
            });
          else pics.push(await send<Photo>(ctx.base + "/photo", data));
        }
        done(pics);
      },
      item ? "تم تحديث الصورة لجميع المطاعم" : "تم حفظ الصورة",
      "تعذّر رفع الصورة. اختر صورة ثابتة وسليمة بحجم لا يتجاوز 10 ميجابايت، مثل JPG أو PNG أو WebP."
    );
  };
  return (
    <div className="ch-row">
      {["تصوير", "رفع " + (multiple ? "صور" : "صورة")].map((t, i) => (
        <label className="ch-upload" key={t}>
          {t}
          <input
            type="file"
            accept="image/*"
            multiple={multiple && !!i}
            capture={i ? undefined : "environment"}
            onChange={e => {
              take(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      ))}
    </div>
  );
}
function List({ children }: { children: ReactNode[] }) {
  const [n, page] = useState(1),
    current = Math.min(n, Math.max(1, Math.ceil(children.length / 15)));
  return (
    <>
      {children.length ? children.slice((current - 1) * 15, current * 15) : <p>لا توجد نتائج</p>}
      {children.length > 15 && <Pages page={current} total={children.length} set={page} />}
    </>
  );
}
function Summary({ lines }: { lines: Line[] }) {
  return (
    <>
      {lines.map(l => (
        <div className="ch-row ch-line" key={l.id}>
          <Img url={l.image} />
          <div className="ch-grow">
            <b>{l.name}</b>
            <small>{l.market}</small>
          </div>
          <b>
            {l.qty} {l.unit}
          </b>
        </div>
      ))}
    </>
  );
}
function OrderCard({ o, update }: { o: Order; update?: (state: string) => void }) {
  return (
    <article>
      <div className="ch-row">
        <bdi>{o.number}</bdi>
        <span className="ch-tag">{stages[o.state]}</span>
        <small>{time(o.createdAt)}</small>
      </div>
      <Summary lines={o.lines} />
      <p>{o.notes}</p>
      {update && o.state !== "purchased" && (
        <button className="ch-main" onClick={() => update(o.state === "sent" ? "buying" : "purchased")}>
          {o.state === "sent" ? "بدء الشراء" : "تم الشراء"}
        </button>
      )}
    </article>
  );
}
function Orders({ warehouse }: { warehouse: boolean }) {
  const { name } = useText(),
    { act, busy, notice } = useAction();
  const [tick, set] = useState(0),
    [q, search] = useState("");
  const reload = () => set(x => x + 1);
  const { value, failed } = useRead<Warehouse[]>(root + (warehouse ? "warehouse" : "purchases"), tick);
  if (!value) return <Loading failed={failed} retry={reload} />;
  return (
    <fieldset disabled={busy}>
      {notice}
      <div className="ch-row">
        <input
          type="search"
          placeholder="رقم الطلب أو الوجبة أو المطعم"
          value={q}
          onChange={e => search(e.target.value)}
        />
        <button onClick={reload}>تحديث</button>
      </div>
      <List>
        {value
          .filter(o =>
            [o.number, o.recipe.name, name(o.recipe.branch)]
              .join(" ")
              .toLowerCase()
              .includes(q.trim().toLowerCase())
          )
          .map(o => (
            <section key={o.id}>
              <h3>
                {name(o.recipe.branch)} · {o.recipe.name} · V{o.recipe.version}
              </h3>
              <OrderCard
                o={o}
                update={
                  warehouse
                    ? state =>
                        void act(async () => {
                          await send(root + "warehouse/" + o.id + "/status", { state });
                          reload();
                        })
                    : undefined
                }
              />
            </section>
          ))}
      </List>
    </fieldset>
  );
}
export default function ChefPage({ section, live }: { section: string; live: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="rom-ops">
      <div className="ch">
        <h1>{t("chef_" + section)}</h1>
        {!live ? (
          <p role="alert">{t("liveRequired")}</p>
        ) : ["warehouse", "worker", "agent", "management", "purchases"].includes(section) ? (
          <MealInbox lane={section === "purchases" ? "chef" : section} />
        ) : (
          <Branches section={section} />
        )}
      </div>
    </div>
  );
}
function Branches({ section, start }: { section: string; start?: { branch: string; id: string } }) {
  const [b, set] = useState(start?.branch ?? ""),
    [tick, refresh] = useState(0);
  const { value, failed } = useRead<Option[]>(root + "branches", tick);
  const dirty = useRef(false);
  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (dirty.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  if (!value) return <Loading failed={failed} retry={() => refresh(tick + 1)} />;
  if (!value.length) return <p>لا توجد مطاعم مسندة لهذا الحساب</p>;
  const branch = b || value[0].id;
  return (
    <>
      <div className="ch-branch">
        <Selector
          label="المطعم"
          rows={value}
          value={branch}
          set={v => {
            if (!dirty.current || confirm("مغادرة التعديل دون حفظ؟")) {
              dirty.current = false;
              set(v);
            }
          }}
        />
      </div>
      <Kitchen
        initialId={start?.branch === branch ? start.id : ""}
        key={branch}
        branch={branch}
        section={section}
        dirty={dirty}
      />
    </>
  );
}
function Kitchen({
  branch,
  section,
  dirty,
  initialId,
}: {
  initialId: string;
  branch: string;
  section: string;
  dirty: { current: boolean };
}) {
  const base = root + branch,
    [tick, set] = useState(0),
    [tab, select] = useState(section === "approved" ? approvedTab : 0),
    [id, open] = useState(initialId),
    [q, search] = useState("");
  const { value: data, failed } = useRead<Work>(
    base + (section === "catalog" ? "/work?view=catalog" : "/work"),
    tick
  );
  const { act, busy, notice } = useAction();
  const reload = () => set(n => n + 1);
  if (!data) return <Loading failed={failed} retry={reload} />;
  const ctx = { data, base, act, busy, reload };
  const latest = new Map<string, Recipe>();
  for (const v of data.recipes) if ((latest.get(v.family)?.version ?? 0) < v.version) latest.set(v.family, v);
  const recipes = [...latest.values()];
  const order = recipes.find(v => v.id === id),
    v = data.recipes.find(x => x.id === id);
  const counts = states.map(t => recipes.filter(x => status[x.state] === t).length);
  const close = (n: number) => {
    dirty.current = false;
    open("");
    select(n);
    search("");
    reload();
  };
  const show = (key: string) => {
    dirty.current = false;
    open(key);
    reload();
    window.scrollTo(0, 0);
  };
  const change = (i: number) => {
    if (i !== tab && (!dirty.current || confirm("مغادرة الرسبي دون حفظ؟"))) close(i);
  };
  const eligible = (t: Trial) =>
    recipes.some(
      r => !r.purchase?.chefId && r.state === "approved" && r.lines.some(l => l.id === t.id && l.experimental)
    );
  return (
    <fieldset disabled={busy}>
      {notice}
      {section === "catalog" ? (
        <Catalog ctx={ctx} tick={tick} />
      ) : section === "trials" ? (
        <Trials ctx={ctx} eligible={eligible} />
      ) : section === "metrics" ? (
        <section>
          {states.map((s, i) => (
            <div className="ch-row ch-line" key={s}>
              <b className="ch-grow">{s}</b>
              {counts[i]}
            </div>
          ))}
          <p>إجمالي التستات · {recipes.length}</p>
          <p>طلبات الشراء · {data.recipes.filter(x => x.purchase).length}</p>
        </section>
      ) : id ? (
        !v ? (
          <Loading failed={failed} retry={reload} />
        ) : (
          <Flow
            key={id}
            ctx={ctx}
            current={!!order}
            v={v}
            show={show}
            close={() => close(section === "approved" ? approvedTab : states.indexOf(status[v.state]) + 1)}
            dirty={dirty}
          />
        )
      ) : (
        <>
          {section !== "approved" && (
            <div className="ch-tabs ch-stepsTabs">
              {["إنشاء", ...states].map((s, i) => (
                <button
                  hidden={!counts[i - 1] && i !== 0 && (i !== tab || s === "إصدار سابق")}
                  key={s}
                  aria-pressed={tab === i}
                  onClick={() => change(i)}
                >
                  {s} <span>{i ? counts[i - 1] : "+"}</span>
                </button>
              ))}
              <button aria-pressed={tab === -1} onClick={() => change(-1)}>
                أصناف تستات جديدة <span>{data.trials.filter(t => !t.itemId).length}</span>
              </button>
            </div>
          )}
          {tab === -1 ? (
            <Trials ctx={ctx} eligible={eligible} />
          ) : tab === 0 ? (
            <Editor ctx={ctx} show={show} dirty={dirty} cancel={() => close(1)} />
          ) : (
            <>
              <input
                type="search"
                placeholder="ابحث باسم الوجبة أو المكوّن"
                value={q}
                onChange={e => search(e.target.value)}
              />
              <div className="ch-grid">
                <List>
                  {recipes
                    .filter(
                      r =>
                        status[r.state] === states[tab - 1] &&
                        [r.name, ...r.lines.flatMap(l => [l.name, l.market])].join(" ").includes(q.trim())
                    )
                    .map(r => (
                      <button className="ch-card" key={r.id} onClick={() => show(r.id)}>
                        {r.photos.length > 0 && <Img url={data.photos.find(p => p.id === r.photos[0])?.url} />}
                        <strong>{r.name}</strong>
                        <small>
                          V{r.version} · {r.lines.length} مكونات
                        </small>
                        {["approved", "rejected"].includes(r.state) ? "عرض النتيجة" : "متابعة التست"}
                      </button>
                    ))}
                </List>
              </div>
            </>
          )}
        </>
      )}
    </fieldset>
  );
}

function Picker({ ctx, tick = 0, pick }: { ctx: Context; tick?: number; pick?: (x: Product) => void }) {
  const { name } = useText(),
    [mode, filter] = useState(pick ? "all" : "active"),
    [q, search] = useState(""),
    [page, go] = useState(1),
    [photo, change] = useState("");
  const term = useSearchTerm(q);
  const { value, failed } = useRead<{ total: number; rows: Product[] }>(
    ctx.base + "/catalog?mode=" + mode + "&page=" + page + "&q=" + encodeURIComponent(term),
    tick
  );
  return (
    <div>
      {!pick && (
        <div className="ch-tabs">
          {["active", "inactive", "all"].map((m, i) => (
            <button
              key={m}
              aria-pressed={mode === m}
              onClick={() => {
                filter(m);
                go(1);
              }}
            >
              {["متاح للطلب", "معطّل", "كل أصناف المؤسسة"][i]}
            </button>
          ))}
        </div>
      )}
      <input
        type="search"
        placeholder="اسم الصنف أو الكود أو الباركود"
        value={q}
        onChange={e => {
          search(e.target.value);
          go(1);
        }}
      />
      {!value ? (
        <Loading failed={failed} retry={ctx.reload} />
      ) : (
        <>
          {value.rows.map(x => (
            <div className="ch-row ch-line" key={x.id}>
              <Img url={x.image} />
              <div className="ch-grow">
                <b>{name(x)}</b>
                <small>
                  {x.sku} · {x.unit}
                </small>
              </div>
              {pick ? (
                <button onClick={() => pick(x)}>اختيار</button>
              ) : (
                <>
                  {x.active && <button onClick={() => change(photo === x.id ? "" : x.id)}>الصورة</button>}
                  <button
                    role="switch"
                    aria-checked={x.active}
                    onClick={() => {
                      if (x.active && !confirm("تعطيل " + x.nameAr + " في هذا المطعم فقط؟")) return;
                      void ctx.act(async () => {
                        await send(ctx.base + "/items/" + x.id + "/link", { active: !x.active });
                        go(1);
                        ctx.reload();
                      });
                    }}
                  >
                    {x.active ? "تعطيل" : "تفعيل"}
                  </button>
                  {photo === x.id && x.active && (
                    <div>
                      <p>تتغير الصورة في جميع المطاعم التي تستخدم هذا الصنف.</p>
                      <Upload
                        ctx={ctx}
                        item={x}
                        done={() => {
                          change("");
                          ctx.reload();
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
          {!value.total && <p>لا توجد نتائج</p>}
          {value.total > 15 && <Pages page={page} set={go} total={value.total} />}
        </>
      )}
    </div>
  );
}
function CardFields({ ctx, card, set }: { ctx: Context; card: Card; set: (x: Card) => void }) {
  return (
    <>
      <div className="ch-fields">
        <label>
          اسم الصنف في السوق
          <input maxLength={200} value={card.name} onChange={e => set({ ...card, name: e.target.value })} />
        </label>
        <Selector
          label="وحدة الشراء"
          rows={ctx.data.units}
          value={card.unitId}
          set={unitId => set({ ...card, unitId })}
        />
      </div>
      <div className="ch-row">
        <b>صورة العبوة</b>
        <Img url={card.image} />
        <Upload ctx={ctx} done={([p]) => set({ ...card, photoId: p.id, image: p.url })} />
      </div>
    </>
  );
}
const blank = { name: "", unitId: "", photoId: "" };
const complete = (c: Card) => !!(c.name.trim() && c.unitId && c.photoId);
function ProductForm({
  ctx,
  trial,
  edit = false,
  end,
}: {
  ctx: Context;
  trial?: Trial;
  edit?: boolean;
  end: () => void;
}) {
  const [create, setMode] = useState(!!trial),
    [card, set] = useState<Card>(trial ?? blank),
    [categoryId, cat] = useState("");
  function submit(itemId?: string) {
    void ctx.act(async () => {
      if (edit && trial)
        await send(ctx.base + "/trials/" + trial.id, { ...clean(card), revision: trial.revision });
      else if (trial || create)
        await send(ctx.base + "/products", {
          trial: trial && source(trial),
          ...(create ? { create: { ...clean(card), categoryId } } : { itemId }),
        });
      else await send(ctx.base + "/items/" + itemId + "/link", { active: true });
      end();
      ctx.reload();
    });
  }
  return (
    <section>
      <h3>{edit ? "تعديل الصنف التجريبي" : trial ? "تحويل إلى صنف فعلي" : "إضافة صنف للمطعم"}</h3>
      {!edit && (
        <div className="ch-tabs">
          <button aria-pressed={!create} onClick={() => setMode(false)}>
            اختيار صنف موجود
          </button>
          <button aria-pressed={create} onClick={() => setMode(true)}>
            إنشاء صنف جديد
          </button>
        </div>
      )}
      {create ? (
        <>
          <CardFields ctx={ctx} card={card} set={set} />
          {!edit && (
            <>
              <Selector label="الفئة" rows={ctx.data.categories} value={categoryId} set={cat} />
              <p>سيُضاف الصنف للقائمة العامة ويُتاح لهذا المطعم مع مورد داخلي.</p>
            </>
          )}
          <button
            className="ch-main"
            disabled={!complete(card) || (!edit && !categoryId)}
            onClick={() => submit()}
          >
            {edit ? "حفظ" : "حفظ وإضافة للمطعم"}
          </button>
        </>
      ) : (
        <Picker
          ctx={ctx}
          pick={x => {
            if (confirm("تأكيد اختيار " + x.nameAr + " لهذا المطعم؟")) submit(x.id);
          }}
        />
      )}
      <button onClick={end}>إلغاء</button>
    </section>
  );
}
function Catalog({ ctx, tick }: { ctx: Context; tick: number }) {
  const [adding, set] = useState(false);
  return adding ? (
    <ProductForm ctx={ctx} end={() => set(false)} />
  ) : (
    <section>
      <button className="ch-main" onClick={() => set(true)}>
        + إضافة صنف للمطعم
      </button>
      <Picker ctx={ctx} tick={tick} />
    </section>
  );
}
function Trials({ ctx, eligible }: { ctx: Context; eligible: (t: Trial) => boolean }) {
  const [target, set] = useState<Trial>(),
    [edit, mode] = useState(false),
    [q, search] = useState("");
  if (target) return <ProductForm ctx={ctx} trial={target} edit={edit} end={() => set(undefined)} />;
  return (
    <section>
      <input type="search" placeholder="اسم الصنف التجريبي" value={q} onChange={e => search(e.target.value)} />
      <List>
        {ctx.data.trials
          .filter(t => t.name.includes(q.trim()))
          .map(t => (
            <div key={t.id} className="ch-row ch-line">
              <Img url={t.image} />
              <div className="ch-grow">
                <b>
                  {t.name} · {ctx.data.units.find(u => u.id === t.unitId)?.nameAr}
                </b>
                <small>
                  {Array.from(
                    new Set(ctx.data.recipes.filter(v => v.lines.some(l => l.id === t.id)).map(v => v.name))
                  ).join("، ")}
                </small>
              </div>
              {t.itemId ? (
                "تم التحويل"
              ) : ctx.data.recipes.some(
                  v =>
                    v.purchase?.chefId &&
                    !["approved", "revise", "rejected"].includes(v.state) &&
                    v.lines.some(l => l.id === t.id)
                ) ? (
                "ضمن تست جارٍ"
              ) : (
                <>
                  <button
                    onClick={() => {
                      set(t);
                      mode(true);
                    }}
                  >
                    تعديل
                  </button>
                  {eligible(t) ? (
                    <button
                      onClick={() => {
                        set(t);
                        mode(false);
                      }}
                    >
                      تحويل إلى صنف فعلي
                    </button>
                  ) : (
                    "بانتظار الاعتماد"
                  )}
                </>
              )}
            </div>
          ))}
      </List>
    </section>
  );
}
function Steps({ step, children }: { step: number; children: ReactNode }) {
  return (
    <section>
      <ol>
        {["الرسبي", "توفر المكونات", "التجربة والقرار"].map((s, i) => (
          <li key={s} aria-current={step === i ? "step" : undefined}>
            {i < step ? "✓" : i + 1} · {s}
          </li>
        ))}
      </ol>
      {children}
    </section>
  );
}
function Ingredient({
  ctx,
  initial,
  create,
  done,
  cancel,
}: {
  ctx: Context;
  initial?: Line;
  create: boolean;
  done: (line: Line) => void;
  cancel: () => void;
}) {
  const [line, set] = useState<Line>(
    initial ?? { id: "", name: "", market: "", unit: ctx.data.units[0]?.nameAr || "حبة", qty: 1 }
  );
  const [pic, photo] = useState<Photo>();
  const trials = ctx.data.trials.filter(t => !t.itemId);
  const unit = ctx.data.units.find(u => u.nameAr === line.unit);
  function choose(id: string, name: string, unit: string, image?: string | null, experimental = false) {
    set({ ...line, id, name, market: name, unit, image, experimental });
  }
  function save() {
    if (!create) return done(line);
    if (!pic || !unit) return;
    const id = crypto.randomUUID(),
      name = line.name.trim();
    void ctx.act(
      async () => {
        await send(ctx.base + "/trials", { id, name, photoId: pic.id, unitId: unit.id });
        done({ ...line, id, name, market: name, image: pic.url, experimental: true });
        ctx.reload();
      },
      "حُفظ الصنف التجريبي وأُضيف للمكونات",
      "راجع الاسم والوحدة وصورة العبوة."
    );
  }
  return (
    <div>
      <h3>{create ? "صنف تجريبي جديد" : initial ? "تعديل المكوّن" : "إضافة صنف متوفر"}</h3>
      {!create && !line.id ? (
        <>
          {trials.length > 0 && (
            <label>
              اختيار صنف تجريبي سابق
              <select
                value=""
                onChange={e => {
                  const t = trials.find(t => t.id === e.target.value);
                  if (t)
                    choose(
                      t.id,
                      t.name,
                      ctx.data.units.find(u => u.id === t.unitId)?.nameAr || "حبة",
                      t.image,
                      true
                    );
                }}
              >
                <option disabled value="">
                  اختر
                </option>
                {trials.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Picker ctx={ctx} pick={p => choose(p.id, p.nameAr, p.unit || "حبة", p.image)} />
        </>
      ) : (
        <>
          {!create && (
            <div className="ch-row">
              <Img url={line.image} />
              <b>{line.market}</b>
              <button onClick={() => set({ ...line, id: "" })}>تغيير</button>
            </div>
          )}
          <label>
            {create ? "الاسم التجاري للصنف" : "اسم المكوّن في الرسبي"}
            <input value={line.name} maxLength={200} onChange={e => set({ ...line, name: e.target.value })} />
          </label>
          <Qty
            line={line}
            change={set}
            units={create ? ctx.data.units.map(u => u.nameAr) : unitNames(ctx.data)}
          />
          {create && (
            <div className="ch-row">
              <b>صورة العبوة</b>
              <Img url={pic?.url} />
              <Upload ctx={ctx} done={([p]) => photo(p)} />
            </div>
          )}
          <button
            className="ch-main"
            disabled={!valid(line.qty) || !line.name.trim() || (create && (!pic || !unit))}
            onClick={save}
          >
            حفظ المكوّن
          </button>
        </>
      )}
      <button onClick={cancel}>إلغاء</button>
    </div>
  );
}
type DraftProps = { ctx: Context; show: (id: string) => void; dirty: { current: boolean } };
function Editor({ ctx, v, show, cancel, dirty }: DraftProps & { v?: Recipe; cancel: () => void }) {
  const [id] = useState(() => crypto.randomUUID()),
    [name, setName] = useState(v?.name ?? ""),
    [servings, count] = useState(v?.servings ?? 1),
    [notes, note] = useState(v?.notes ?? ""),
    [creating, create] = useState(false),
    [index, edit] = useState(-1);
  const [lines, set] = useState<Line[]>(
    () =>
      v?.lines.map(l => {
        const t = ctx.data.trials.find(t => t.id === l.id);
        return t ? { ...l, market: t.name, image: t.image } : l;
      }) ?? []
  );
  function save() {
    void ctx.act(async () => {
      await send(ctx.base + "/recipes", {
        id,
        previous: v && source(v),
        name,
        servings,
        notes,
        lines: lines.map(l => ({
          id: l.id,
          name: l.name,
          unit: l.unit,
          qty: l.qty,
          fresh: l.fresh && clean(l.fresh),
        })),
      });
      show(id);
    });
  }
  return (
    <Steps step={0}>
      <div
        onInput={() => {
          dirty.current = true;
        }}
      >
        {index >= 0 ? (
          <Ingredient
            ctx={ctx}
            create={creating}
            initial={lines[index]}
            cancel={() => edit(-1)}
            done={l => {
              if (
                lines.some(
                  (old, i) => i !== index && (l.id === old.id || old.market.trim() === l.market.trim())
                )
              ) {
                alert("المكوّن مضاف بالفعل");
                return;
              }
              const next = [...lines];
              next[index] = l;
              dirty.current = true;
              set(next);
              edit(-1);
            }}
          />
        ) : (
          <>
            <div className="ch-fields">
              <label>
                اسم الوجبة
                <input
                  placeholder="مثال برجر الدجاج"
                  value={name}
                  maxLength={120}
                  onChange={e => setName(e.target.value)}
                />
              </label>
              <label>
                عدد الوجبات
                <input type="number" min={1} value={servings || ""} onChange={e => count(+e.target.value)} />
              </label>
            </div>
            <div className="ch-row">
              <h3 className="ch-grow">المكونات ({lines.length})</h3>
              <button
                disabled={!name.trim()}
                onClick={() => {
                  create(false);
                  edit(lines.length);
                }}
              >
                + أصناف متوفرة
              </button>
              <button
                disabled={!name.trim()}
                onClick={() => {
                  create(true);
                  edit(lines.length);
                }}
              >
                + أصناف جديدة
              </button>
            </div>
            {lines.map((l, i) => (
              <div className="ch-row ch-line" key={l.id}>
                <Img url={l.image} />
                <div className="ch-grow">
                  <b>{l.name}</b>
                  <small>{l.market}</small>
                </div>
                {l.qty} {l.unit}
                <span className="ch-tag">{l.experimental ? "تجريبي" : "متوفر"}</span>
                <button
                  onClick={() => {
                    create(false);
                    edit(i);
                  }}
                >
                  تعديل
                </button>
                <button
                  onClick={() => {
                    dirty.current = true;
                    set(lines.filter(x => x !== l));
                  }}
                >
                  إزالة
                </button>
              </div>
            ))}
            <label>
              ملاحظات التحضير
              <textarea maxLength={1000} value={notes} onChange={e => note(e.target.value)} />
            </label>
            <button
              className="ch-main"
              disabled={
                !lines.length || !name.trim() || !Number.isInteger(servings) || servings < 1 || servings > 9999
              }
              onClick={save}
            >
              حفظ الوجبة وإرسالها للمستودع
            </button>
            <button
              onClick={() => {
                if (!dirty.current || confirm("مغادرة دون حفظ؟")) cancel();
              }}
            >
              إلغاء
            </button>
          </>
        )}
      </div>
    </Steps>
  );
}

function Flow({
  ctx,
  v,
  show,
  close,
  current,
  dirty,
}: DraftProps & { v: Recipe; close: () => void; current: boolean }) {
  const [edit, set] = useState(false),
    [promote, pick] = useState<Trial>();
  const versions = ctx.data.recipes.filter(r => r.family === v.family).sort((a, b) => b.version - a.version);
  const done = !current || v.state !== "testing" || !v.canReceive;
  if (edit)
    return (
      <Editor
        ctx={ctx}
        v={v}
        show={show}
        dirty={dirty}
        cancel={() => {
          dirty.current = false;
          set(false);
        }}
      />
    );
  if (promote) return <ProductForm trial={promote} ctx={ctx} end={() => pick(undefined)} />;
  return (
    <>
      <div className="ch-row">
        <h2 className="ch-grow">
          {v.name} · V{v.version}
        </h2>
        <span>{status[v.state]}</span>
        <button
          onClick={() => {
            if (!dirty.current || confirm("مغادرة دون حفظ؟")) close();
          }}
        >
          التستات
        </button>
      </div>
      <Steps step={["testing", "review", "approved", "rejected", "revise"].includes(v.state) ? 2 : 1}>
        {current && (
          <button onClick={ctx.reload} disabled={dirty.current}>
            تحديث الحالة
          </button>
        )}
        {v.purchase?.chefId && (
          <>
            <bdi>{v.purchase.number}</bdi>
            <Shipment flow={v.purchase.workflow} lines={v.purchase.lines} />
            {current && v.state === "receipt" && v.canReceive && (
              <Receipt
                lines={v.lines}
                commit={(action, fields) =>
                  void ctx.act(async () => {
                    await send(root + "meals/" + v.purchase!.id + "/advance", {
                      revision: v.revision,
                      action,
                      ...fields,
                    });
                    ctx.reload();
                  })
                }
              />
            )}
          </>
        )}
        {done ? (
          <>
            <div className="ch-grid">
              {v.photos.map((id, i) => (
                <div key={id}>
                  <Img url={ctx.data.photos.find(p => p.id === id)?.url} />
                  {!i && <small>الرئيسية</small>}
                </div>
              ))}
            </div>
            <p>{v.tasting}</p>
            {current && (!v.purchase?.chefId || ["revise", "approved", "rejected"].includes(v.state)) && (
              <button onClick={() => set(true)}>
                {!v.purchase?.chefId ? "إنشاء إصدار بالمسار الجديد" : "تعديل الرسبي"}
              </button>
            )}
            {current &&
              !v.purchase?.chefId &&
              v.state === "approved" &&
              ctx.data.trials
                .filter(t => !t.itemId && v.lines.some(l => l.experimental && l.id === t.id))
                .map(t => (
                  <div className="ch-row" key={t.id}>
                    {t.name}
                    <button onClick={() => pick(t)}>تحويل إلى صنف فعلي</button>
                  </div>
                ))}
          </>
        ) : (
          <Taste ctx={ctx} v={v} dirty={dirty} />
        )}
        <details open={done}>
          <summary>الرسبي · عدد الوجبات {v.servings}</summary>
          <Summary lines={v.lines} />
          <p>{v.notes}</p>
        </details>
        {v.purchase && !v.purchase.chefId && (
          <details>
            <summary>طلب شراء التست</summary>
            <OrderCard o={v.purchase} />
          </details>
        )}
        {versions.length > 1 && (
          <details>
            <summary>سجل الإصدارات ({versions.length})</summary>
            {versions.map(r => (
              <div className="ch-row ch-line" key={r.id}>
                <bdi>V{r.version}</bdi>
                {status[r.state]} · {time(r.createdAt)}
                <button
                  disabled={r.id === v.id}
                  onClick={() => {
                    if (!dirty.current || confirm("مغادرة دون حفظ؟")) show(r.id);
                  }}
                >
                  عرض
                </button>
              </div>
            ))}
          </details>
        )}
      </Steps>
    </>
  );
}
function Taste({ ctx, v, dirty }: { ctx: Context; v: Recipe; dirty: { current: boolean } }) {
  const [notes, note] = useState(v.tasting),
    [photos, set] = useState(v.photos),
    [extra, add] = useState<Photo[]>([]),
    [zoom, expand] = useState("");
  const [sync, mark] = useState(""),
    revision = useRef(v.revision),
    queue = useRef(Promise.resolve()),
    timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const endpoint = ctx.base + "/recipes/" + v.id + "/taste";
  function storeNext(tasting: string, ids: string[], state: string) {
    const task = queue.current.then(async () => {
      const result = await send<{ revision: number }>(endpoint, {
        revision: revision.current,
        state,
        photos: ids,
        tasting,
      });
      revision.current = result.revision;
    });
    queue.current = task.catch(() => {});
    return task;
  }
  const sequence = useRef(0);
  function change(tasting: string, ids: string[], delay = 0) {
    dirty.current = true;
    note(tasting);
    set(ids);
    mark("جارٍ الحفظ…");
    const token = ++sequence.current;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void storeNext(tasting, ids, "testing").then(
        () => {
          if (token === sequence.current) {
            mark("تم الحفظ");
            dirty.current = false;
          }
        },
        () => {
          if (token === sequence.current) mark("تعذر الحفظ. راجع الاتصال وأعد المحاولة.");
        }
      );
    }, delay);
  }
  const readyForReview = !!notes.trim() && photos.length > 0;
  function decide(state: string) {
    clearTimeout(timer.current);
    sequence.current++;
    void ctx.act(async () => {
      await storeNext(notes, photos, state);
      dirty.current = false;
      ctx.reload();
    }, "أُرسلت النتيجة للإدارة العليا");
  }
  return (
    <>
      <div className="ch-row">
        <h3 className="ch-grow">صورة الوجبة</h3>
        <Upload
          ctx={ctx}
          multiple
          done={pics => {
            if (photos.length + pics.length > 30) {
              alert("الحد الأقصى 30 صورة");
              return;
            }
            add([...extra, ...pics]);
            change(notes, photos.concat(pics.map(p => p.id)));
          }}
        />
      </div>
      {zoom && (
        <button className="ch-zoom" onClick={() => expand("")}>
          <Img url={zoom} /> إغلاق
        </button>
      )}
      <div className="ch-grid">
        {photos.map((id, i) => {
          const url = [...extra, ...ctx.data.photos].find(p => p.id === id)?.url;
          return (
            <article key={id}>
              <button onClick={() => expand(url || "")}>
                <Img url={url} />
              </button>
              <div className="ch-row">
                {i ? (
                  <button onClick={() => change(notes, [id, ...photos.filter(x => x !== id)])}>
                    تعيين رئيسية
                  </button>
                ) : (
                  <b>الرئيسية</b>
                )}
                <button
                  onClick={() =>
                    change(
                      notes,
                      photos.filter(x => x !== id)
                    )
                  }
                >
                  إزالة
                </button>
              </div>
            </article>
          );
        })}
      </div>
      <label>
        ملاحظات التجربة
        <textarea rows={3} maxLength={1000} value={notes} onChange={e => change(e.target.value, photos, 650)} />
      </label>
      <small role="status">{sync}</small>
      <button className="ch-main" disabled={!readyForReview} onClick={() => decide("review")}>
        حفظ النتيجة وإرسالها للإدارة العليا
      </button>
      {!readyForReview && <small>أضف نتائج التجربة وصورة للوجبة قبل الإرسال.</small>}
    </>
  );
}

type Transfer = {
  transfer?: { number: string; at: string };
  issue?: { id: string; reason: string };
  reason?: string;
  received?: { at: string };
};
type MealLine = Line & {
  stock?: number;
  stockUnit?: string;
  draw?: number;
  buy?: number;
  buyUnit?: string;
  result?: string;
  reason?: string;
  supplierId?: string;
  unitId?: string;
  categoryId?: string;
};
type MealOrder = {
  id: string;
  recipeId: string;
  number: string;
  state: Recipe["state"];
  lines: MealLine[];
  workflow?: Transfer;
  chef?: { username: string };
  canReceive: boolean;
  recipe: Pick<Recipe, "name" | "version" | "revision" | "tasting" | "notes" | "servings"> & {
    branch: Option;
    images: string[];
  };
};
type QueueData = {
  rows: MealOrder[];
  units: Option[];
  categories: Option[];
  agents: Option[];
  suppliers: Option[];
};
type Commit = (action: string, fields?: object) => void;
function Shipment({ flow, lines }: { flow?: Transfer; lines: MealLine[] }) {
  if (!flow) return null;
  return (
    <>
      {flow.transfer && (
        <p>
          تحويل <bdi>{flow.transfer.number}</bdi> · {time(flow.transfer.at)}
        </p>
      )}
      {flow.received && <p>تم الاستلام · {time(flow.received.at)}</p>}
      {flow.reason && <p className="ch-alert">{flow.reason}</p>}
      {flow.issue && (
        <p role="alert" className="ch-alert">
          اختلاف في {lines.find(p => p.id === flow.issue?.id)?.market} · {flow.issue.reason}
        </p>
      )}
      {lines
        .filter(p => p.draw || p.buy)
        .map(p => (
          <div className="ch-line ch-row" key={p.id}>
            <Img url={p.image} />
            <b className="ch-grow">{p.market}</b>
            {!!p.draw && (
              <span>
                سحب {p.draw} {p.stockUnit}
              </span>
            )}
            {!!p.buy && (
              <span>
                شراء {p.buy} {p.buyUnit}{" "}
                {p.result === "bought" ? "✓" : p.result === "unavailable" ? "· تعذّر الشراء" : ""}
              </span>
            )}
          </div>
        ))}
    </>
  );
}
function Receipt({ lines, commit }: { lines: Line[]; commit: Commit }) {
  const [issue, set] = useState(false),
    [lineId, pick] = useState(""),
    [reason, note] = useState("");
  return issue ? (
    <section>
      <Selector
        rows={lines.map(p => ({ id: p.id, nameAr: p.market }))}
        value={lineId}
        set={pick}
        label="المكوّن المختلف"
      />
      <label>
        وصف النقص أو الاختلاف
        <textarea maxLength={500} value={reason} onChange={e => note(e.target.value)} />
      </label>
      <button disabled={!lineId || !reason.trim()} onClick={() => commit("issue", { lineId, reason })}>
        إرسال البلاغ لعامل المستودع
      </button>
      <button onClick={() => set(false)}>إلغاء</button>
    </section>
  ) : (
    <div className="ch-row">
      <button className="ch-main" onClick={() => commit("receive")}>
        تم استلام المكونات — بدء التجربة
      </button>
      <button className="ch-danger" onClick={() => set(true)}>
        الإبلاغ عن نقص أو اختلاف
      </button>
    </div>
  );
}
function MealInbox({ lane }: { lane: string }) {
  const [tick, refresh] = useState(0),
    [q, search] = useState(""),
    [open, select] = useState(""),
    [legacy, archive] = useState(false);
  const [start, begin] = useState<{ branch: string; id: string }>();
  // Keep the just-saved revision out of the queue while the refreshed list is in flight.
  const [completed, setCompleted] = useState<Record<string, number>>({});
  const { value, failed } = useRead<QueueData>(root + "meals/" + lane, tick);
  const { act, busy, notice } = useAction();
  const reload = () => refresh(t => t + 1);
  if (!value) return <Loading failed={failed} retry={reload} />;
  if (start) return <Branches section="recipes" start={start} />;
  const active = value.rows.find(o => o.id === open);
  const commit: Commit = (action, fields) => {
    if (active)
      void act(
        async () => {
          await send(root + "meals/" + active.id + "/advance", {
            ...fields,
            action,
            revision: active.recipe.revision,
          });
          setCompleted(previous => ({ ...previous, [active.id]: active.recipe.revision }));
          if (action === "inspect")
            try {
              sessionStorage.removeItem(draftKey(active));
            } catch {}
          if (action === "receive") begin({ branch: active.recipe.branch.id, id: active.recipeId });
          select("");
          reload();
        },
        action === "receive" ? "تم الاستلام. افتح التست من تبويب قيد التجربة." : "تم الحفظ",
        "راجع الكميات والوحدات وبيانات الأصناف والمندوب."
      );
  };
  return (
    <fieldset disabled={busy}>
      {notice}
      {active ? (
        <section>
          <div className="ch-row">
            <b className="ch-grow">
              {active.recipe.branch.nameAr} · {active.recipe.name} · V{active.recipe.version}
            </b>
            <button onClick={() => select("")}>رجوع</button>
          </div>
          <bdi>{active.number}</bdi> · {status[active.state]}{" "}
          {active.chef && " · الشيف " + active.chef.username}
          {lane === "chef" && active.state === "testing" && active.canReceive && (
            <button
              className="ch-main"
              onClick={() => begin({ id: active.recipeId, branch: active.recipe.branch.id })}
            >
              تسجيل نتائج التجربة
            </button>
          )}
          <MealTask
            key={active.id + "-" + active.recipe.revision}
            o={active}
            data={value}
            lane={lane}
            commit={commit}
          />
        </section>
      ) : (
        <>
          <div className="ch-row">
            <input
              type="search"
              placeholder="رقم التست أو الوجبة أو المطعم"
              value={q}
              onChange={e => search(e.target.value)}
            />
            <button onClick={reload}>تحديث</button>
          </div>
          <List>
            {value.rows
              .filter(o => !(completed[o.id] >= o.recipe.revision))
              .filter(o =>
                [o.number, o.recipe.name, o.recipe.branch.nameAr]
                  .join(" ")
                  .toLowerCase()
                  .includes(q.trim().toLowerCase())
              )
              .map(o => (
                <button className="ch-task" key={o.id} onClick={() => select(o.id)}>
                  <bdi>{o.number}</bdi>
                  <strong>
                    {o.recipe.branch.nameAr} · {o.recipe.name}
                  </strong>
                  <small>عدد المكونات {o.lines.length}</small>
                  <span className="ch-tag">{status[o.state]}</span>
                </button>
              ))}
          </List>
          {["chef", "warehouse"].includes(lane) && (
            <>
              <button onClick={() => archive(!legacy)}>طلبات المسار السابق</button>
              {legacy && <Orders warehouse={lane === "warehouse"} />}
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
const draftKey = (o: MealOrder) => ["meal-inspection", workspace.scope, o.id, o.recipe.revision].join("/");
function MealTask({ o, data, lane, commit }: { o: MealOrder; data: QueueData; lane: string; commit: Commit }) {
  const [reason, note] = useState(""),
    [agentId, assign] = useState(""),
    [attempt, validate] = useState(false);
  const [subset, filter] = useState<string[]>();
  const [lines, set] = useState<MealLine[]>(() => {
    if (o.state === "checking")
      try {
        const draft = JSON.parse(sessionStorage.getItem(draftKey(o)) || "{}");
        return o.lines.map(p => ({
          ...p,
          stock: draft[p.id]?.stock,
          stockUnit: draft[p.id]?.stockUnit || p.unit,
        }));
      } catch {}
    return o.lines.map(p => {
      const same = p.stockUnit === p.unit;
      const draw = same ? Math.min(p.qty, p.stock ?? 0) : 0;
      return {
        ...p,
        stockUnit: p.stockUnit || p.unit,
        draw: p.draw ?? draw,
        buy: p.buy ?? +(p.qty - draw).toFixed(6),
        buyUnit: p.buyUnit || p.unit,
      };
    });
  });
  const [draftError, warn] = useState(false);
  function patch(p: MealLine, change: Partial<MealLine>) {
    const next = lines.map(l => (l.id === p.id ? { ...l, ...change } : l));
    set(next);
    if (o.state === "checking")
      try {
        sessionStorage.setItem(
          draftKey(o),
          JSON.stringify(Object.fromEntries(next.map(l => [l.id, { stock: l.stock, stockUnit: l.stockUnit }])))
        );
        warn(false);
      } catch {
        warn(true);
      }
  }
  const measured = (n?: number) => n === 0 || valid(n ?? NaN);
  const missing = lines.filter(l => !measured(l.stock));
  const shop = lines.some(p => p.buy && p.result !== "bought");
  const units = unitNames(data);
  function field(p: MealLine, key: "stock" | "draw" | "buy", label: string, disabled = false) {
    return (
      <label>
        {label}
        <input
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={p[key] ?? ""}
          disabled={disabled}
          onChange={e => patch(p, { [key]: e.target.value === "" ? undefined : +e.target.value })}
        />
      </label>
    );
  }
  function choose(p: MealLine, key: "stockUnit" | "buyUnit", label: string) {
    return (
      <label>
        {label}
        <select value={p[key]} onChange={e => patch(p, { [key]: e.target.value })}>
          {Array.from(new Set([p.unit, ...units])).map(u => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </label>
    );
  }
  if (lane === "chef")
    return (
      <>
        <Shipment flow={o.workflow} lines={lines} />
        {o.state === "receipt" && o.canReceive && <Receipt lines={lines} commit={commit} />}
        <details open={!o.workflow?.transfer}>
          <summary>المكونات المطلوبة</summary>
          <Summary lines={lines} />
        </details>
      </>
    );
  if (lane === "management")
    return (
      <>
        <p>
          عدد الوجبات {o.recipe.servings}{o.recipe.notes && ` · ${o.recipe.notes}`}
        </p>
        <Summary lines={lines} />
        <h3>نتائج التجربة</h3>
        <p>{o.recipe.tasting}</p>
        <div className="ch-grid">
          {o.recipe.images.map(url => (
            <div key={url}>
              <Img url={url} />
            </div>
          ))}
        </div>
        <p>الاعتماد النهائي يضيف المكونات الجديدة إلى دليل الأصناف ويربطها بهذا المطعم.</p>
        <button
          className="ch-main"
          onClick={() => {
            if (confirm("اعتماد الوجبة نهائيًا وتفعيل أصنافها الجديدة للمطعم؟")) commit("approve");
          }}
        >
          اعتماد نهائي
        </button>
        <label>
          سبب التعديل أو الرفض
          <textarea maxLength={500} value={reason} onChange={e => note(e.target.value)} />
        </label>
        <button disabled={!reason.trim()} onClick={() => commit("revise", { reason })}>
          إعادة للتعديل
        </button>
        <button className="ch-danger" disabled={!reason.trim()} onClick={() => commit("reject", { reason })}>
          رفض الوجبة
        </button>
      </>
    );
  if (lane === "worker" && o.state !== "checking")
    return (
      <>
        <Shipment flow={o.workflow} lines={lines} />
        <p>
          تأكد من توفر جميع المكونات فعليًا قبل تحويلها إلى {o.recipe.branch.nameAr} باسم {o.chef?.username}.
        </p>
        <button className="ch-main" onClick={() => commit("dispatch")}>
          {o.state === "correction" ? "تم تصحيح الاختلاف وإعادة التحويل" : "تأكيد تحويل المكونات إلى الفرع"}
        </button>
      </>
    );
  const invalid = (p: MealLine) =>
    lane === "worker"
      ? !measured(p.stock)
      : lane === "agent"
        ? !p.result || (p.result === "unavailable" && !p.reason?.trim())
        : !measured(p.draw) ||
          !measured(p.buy) ||
          (!p.draw && !p.buy) ||
          p.draw! > p.stock! ||
          ((!p.draw || p.stockUnit === p.unit) &&
            (!p.buy || p.buyUnit === p.unit) &&
            +(p.draw! + p.buy!).toFixed(6) < p.qty) ||
          (p.experimental && (!p.categoryId || !p.unitId || !p.supplierId));
  const incomplete = lines.some(invalid) || (lane === "warehouse" && shop && !agentId);
  return (
    <>
      {lane === "worker" && (
        <div className="ch-row ch-counter">
          <b>
            تم فحص {lines.length - missing.length} من {lines.length}
          </b>
          <button aria-pressed={!!subset} onClick={() => filter(subset ? undefined : missing.map(p => p.id))}>
            غير المفحوصة فقط
          </button>
          {draftError && <small role="alert">تعذر حفظ المسودة على الجهاز</small>}
        </div>
      )}
      {lines.map(p =>
        subset && !subset.includes(p.id) ? null : (
          <div className="ch-line" key={p.id} aria-invalid={!!(attempt && invalid(p))}>
            <div className="ch-row">
              <Img url={p.image} />
              <b className="ch-grow">{p.market}</b>
              {p.experimental && <small className="ch-tag">تجريبي</small>}
              {lane === "agent" ? (
                <>
                  <span>
                    {p.buy} {p.buyUnit}
                  </span>
                  <b>{data.suppliers.find(s => s.id === p.supplierId)?.nameAr}</b>
                </>
              ) : (
                <span>
                  المطلوب {p.qty} {p.unit}
                </span>
              )}
            </div>
            {lane === "worker" ? (
              <div className="ch-fields">
                {field(p, "stock", "المتوفر بالمستودع")}
                {choose(p, "stockUnit", "الوحدة")}
              </div>
            ) : lane === "agent" ? (
              <>
                <button
                  aria-pressed={p.result === "bought"}
                  onClick={() => patch(p, { result: "bought", reason: undefined })}
                >
                  تم الشراء
                </button>
                <button
                  aria-pressed={p.result === "unavailable"}
                  onClick={() => patch(p, { result: "unavailable" })}
                >
                  تعذّر الشراء
                </button>
                {p.result === "unavailable" && (
                  <label>
                    السبب
                    <input
                      maxLength={500}
                      value={p.reason || ""}
                      onChange={e => patch(p, { reason: e.target.value })}
                    />
                  </label>
                )}
              </>
            ) : (
              <>
                <p>
                  المتوفر {p.stock} {p.stockUnit} ·{" "}
                  {p.result === "bought"
                    ? "تم الشراء"
                    : p.reason || (p.draw && p.buy ? "سحب وشراء" : p.draw ? "سحب" : "شراء")}
                </p>
                <div className="ch-fields">
                  {field(p, "draw", "سحب (" + p.stockUnit + ")")}
                  {field(p, "buy", "شراء", p.result === "bought")}
                  {p.result === "bought" ? (
                    <span>{p.buyUnit}</span>
                  ) : p.experimental ? (
                    <Selector
                      label="وحدة الشراء"
                      rows={data.units}
                      value={p.unitId || ""}
                      set={unitId =>
                        patch(p, { unitId, buyUnit: data.units.find(u => u.id === unitId)!.nameAr })
                      }
                    />
                  ) : (
                    choose(p, "buyUnit", "وحدة الشراء")
                  )}
                </div>
                <div className="ch-fields">
                  {p.experimental && (
                    <Selector
                      label="الفئة"
                      rows={data.categories}
                      value={p.categoryId || ""}
                      set={categoryId => patch(p, { categoryId })}
                    />
                  )}
                  {(p.experimental || !!p.buy) && p.result !== "bought" && (
                    <Selector
                      rows={data.suppliers}
                      label={p.experimental ? "المورد" : "المورد (اختياري)"}
                      value={p.supplierId || ""}
                      set={supplierId => patch(p, { supplierId })}
                    />
                  )}
                </div>
                {(p.draw && p.stockUnit !== p.unit) || (p.buy && p.buyUnit !== p.unit) ? (
                  <small>الوحدات مختلفة. تحقق من كفاية الكمية يدويًا.</small>
                ) : null}
              </>
            )}
          </div>
        )
      )}
      {lane === "warehouse" && shop && (
        <Selector rows={data.agents} label="مندوب المشتريات" value={agentId} set={assign} />
      )}
      {attempt && incomplete && (
        <p className="ch-alert" role="alert">
          {lane === "worker"
            ? "أدخل الكمية لكل مكوّن حتى لو كانت صفرًا."
            : "أكمل الحقول المحددة وراجع الكميات والإسناد."}
        </p>
      )}
      <button
        className="ch-main"
        onClick={() => {
          if (incomplete) {
            validate(true);
            filter(undefined);
            return;
          }
          const body = lines.map(
            ({ id, stock, stockUnit, buy, buyUnit, draw, categoryId, unitId, supplierId, result, reason }) =>
              lane === "worker"
                ? { id, stock, stockUnit }
                : lane === "agent"
                  ? { id, result, reason }
                  : { id, draw, buy, buyUnit, unitId, supplierId, categoryId }
          );
          commit(lane === "worker" ? "inspect" : lane === "agent" ? "shop" : "plan", {
            lines: body,
            agentId: agentId || undefined,
          });
        }}
      >
        {lane === "worker"
          ? "حفظ وإرسال لمدير المستودع"
          : lane === "agent"
            ? "حفظ نتيجة الشراء"
            : shop
              ? "اعتماد التوفير وإرسال الشراء"
              : "اعتماد السحب والتحويل للعامل"}
      </button>
    </>
  );
}
