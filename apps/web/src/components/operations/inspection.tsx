import { INSPECTION_PREFIX } from "../../cart-storage";
import { useState } from "react";
import {
  Banner,
  Grid,
  Hint,
  Loading,
  Pages,
  Pic,
  Pill,
  Search,
  Seg,
  UnitPick,
  base,
  post,
  root,
  useRead,
  useText,
  useWork,
  valid,
  version,
  type Props,
  type Batch,
  type Board,
  type Items,
} from "./core";
import { Icon } from "./icons";

type Counts = Record<string, { quantity: string; unitId: string; factor: string }>;
export function InspectionPage(p: Props) {
  const w = useWork(),
    { t } = useText();
  const { value, failed } = useRead<Board>(root + "inspection", p.refresh + w.revision);
  const run = value?.batches[0];
  const scope = INSPECTION_PREFIX + p.user + ":" + p.scope;
  return (
    <div className="rom-ops area">
      {w.notice}
      {!value ? (
        <Loading failed={failed} retry={w.refresh} />
      ) : !run ? (
        <>
          <Banner
            title={t("فحص مخزون اليوم", "Stock inspection", "اسٹاک کی جانچ")}
            metrics={[]}
            reload={w.refresh}
          />
          <div className="card empty">
            {t(
              "لا توجد طلبات يومية بانتظار الفحص",
              "No daily requests awaiting inspection",
              "کوئی درخواست باقی نہیں"
            )}
          </div>
        </>
      ) : (
        <CountTable
          key={scope + JSON.stringify(version(run))}
          scope={scope}
          w={w}
          run={run}
          items={value.items}
          pending={p.pending.some(x => x.startsWith("inspection:"))}
        />
      )}
    </div>
  );
}
function CountTable({
  run,
  items,
  w,
  scope,
  pending,
}: {
  run: Batch;
  items: Items;
  w: ReturnType<typeof useWork>;
  scope: string;
  pending: boolean;
}) {
  const { name, t } = useText();
  const [counts, update] = useState<Counts>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(scope) || "null");
      if (saved?.requests?.every((id: string) => run.orders.some(x => x.id === id))) return saved.values;
    } catch {}
    return {};
  });
  const [storageError, warn] = useState(false),
    [page, go] = useState(1),
    [q, search] = useState(""),
    [missing, filter] = useState(0),
    [errors, check] = useState(false);
  const { groups } = run,
    locked = w.busy || pending;
  const unit = (id: string) => items[id].units.find(x => (counts[id] ? x.id === counts[id].unitId : x.base));
  const ok = (id: string) =>
    valid(counts[id]?.quantity ?? "") && !!unit(id) && unit(id)?.factor === counts[id].factor;
  const left = groups.filter(g => !ok(g.itemId));
  const [hidden, hide] = useState<string[]>([]);
  const visible = groups.filter(
    g =>
      (!missing || !hidden.includes(g.itemId) || !ok(g.itemId)) &&
      [name(items[g.itemId]), items[g.itemId].sku].join(" ").toLowerCase().includes(q.toLowerCase())
  );
  const active = Math.min(page, Math.max(1, Math.ceil(visible.length / 15)));
  function change(id: string, quantity: string, unitId?: string) {
    const u = items[id].units.find(x => x.id === unitId) ?? unit(id);
    const next = { ...counts, [id]: { quantity, unitId: u?.id ?? "", factor: u?.factor ?? "" } };
    update(next);
    try {
      localStorage.setItem(scope, JSON.stringify({ requests: run.orders.map(o => o.id), values: next }));
      warn(false);
    } catch {
      warn(true);
    }
  }
  function submit() {
    if (left.length) {
      const id = left[0].itemId;
      check(true);
      search("");
      filter(0);
      go(Math.floor(groups.indexOf(left[0]) / 15) + 1);
      requestAnimationFrame(() => {
        const field = document.getElementById("stock-" + id);
        field?.focus();
        field?.scrollIntoView({ block: "center" });
      });
      return;
    }
    const body = {
      ...version(run),
      operationId: crypto.randomUUID(),
      counts: groups.map(({ itemId }) => ({ itemId, ...counts[itemId] })),
    };
    const label = t("اعتماد الفحص", "Submit counts", "جانچ کی تصدیق");
    void w.run(async () => {
      await post(root + "inspection", body, label);
      try {
        localStorage.removeItem(scope);
      } catch {}
    }, label);
  }
  return (
    <>
      <Banner
        title={t("فحص مخزون اليوم", "Stock inspection", "اسٹاک کی جانچ")}
        metrics={[
          [String(groups.length - left.length) + " / " + groups.length, t("تم فحصها", "Checked", "جانچ مکمل")],
          [left.length, t("متبقية", "Remaining", "باقی")],
        ]}
        reload={w.refresh}
      />
      <div className="card worker">
        <div className="between toolbar wrap">
          <Search
            value={q}
            set={s => {
              search(s);
              go(1);
            }}
            hint={t("الصنف أو الكود", "Item or code", "آئٹم یا کوڈ")}
          />
          <Seg
            value={missing}
            set={v => {
              filter(v);
              hide(groups.filter(g => ok(g.itemId)).map(g => g.itemId));
              go(1);
            }}
            items={[
              t("جميع الأصناف", "All items", "تمام اشیا"),
              t("غير المفحوصة فقط", "Unchecked only", "باقی اشیا"),
            ]}
          />
          <div id="autosave">
            <Icon name="save" />
            {storageError
              ? t("تعذّر حفظ المسودة", "Draft not saved", "مسودہ محفوظ نہیں ہوا")
              : t("حفظ تلقائي محلي", "Local autosave", "مقامی خودکار محفوظ")}
          </div>
        </div>
        <div id="progress">
          <i style={{ width: ((groups.length - left.length) * 100) / groups.length + "%" }} />
        </div>
        <div className="scroll" key={active}>
          <Grid
            cls="stocktable"
            h={[
              t("الصنف", "Item", "آئٹم"),
              t("المطلوب", "Demand", "درکار"),
              t("المتوفر فعليًا", "On hand", "موجود"),
              t("وحدة الفحص", "Count unit", "اکائی"),
              t("الحالة", "Status", "حالت"),
            ]}
            rows={visible.slice((active - 1) * 15, active * 15).map(g => {
              const id = g.itemId,
                item = items[id],
                v = counts[id]?.quantity ?? "",
                bad = !ok(id) && (errors || v !== "");
              return [
                <Pic item={item} />,
                <Hint
                  title={g.parts
                    .map(x => name(run.orders.find(o => o.id === x.requestId)?.branch) + " · " + x.demand)
                    .join("\n")}
                >
                  <bdi>{g.demand}</bdi> {name(base(item))}
                </Hint>,
                <input
                  key={id}
                  type="number"
                  min="0"
                  step="any"
                  disabled={locked}
                  className={"edit stock " + (bad ? "bad" : "")}
                  id={"stock-" + id}
                  aria-invalid={bad}
                  aria-label={name(item)}
                  value={v}
                  inputMode="decimal"
                  placeholder={t("أدخل الكمية", "Quantity", "مقدار")}
                  onChange={e => change(id, e.target.value)}
                />,
                <UnitPick item={item} disabled={locked} value={unit(id)?.id ?? ""} set={x => change(id, v, x)} />,
                ok(id) ? (
                  <Pill s={+v ? 2 : 4}>
                    {+v ? t("تم الفحص", "Checked", "مکمل") : t("غير متوفر", "Out of stock", "غیر دستیاب")}
                  </Pill>
                ) : (
                  <Pill s={bad ? 1 : 4}>{t("لم يُفحص", "Unchecked", "باقی")}</Pill>
                ),
              ];
            })}
          />
        </div>
        <div className="bottom between wrap">
          <Pages page={active} total={visible.length} set={go} />
          {errors && !!left.length && (
            <span id="warning" role="alert">
              {t(
                "أدخل كمية أو صفرًا لكل صنف متبقٍ",
                "Enter quantity or zero for remaining items",
                "باقی مقدار یا صفر درج کریں"
              )}{" "}
              ({left.length})
            </span>
          )}
          <button disabled={locked} className="btn main" onClick={submit}>
            <Icon name="check" />
            {pending
              ? t("بانتظار المزامنة", "Pending sync", "ہم وقت سازی کا انتظار")
              : t("حفظ واعتماد الفحص", "Confirm inspection", "جانچ کی تصدیق")}
          </button>
        </div>
      </div>
    </>
  );
}
