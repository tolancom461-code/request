import { useState, type ReactNode } from "react";
import {
  Hint,
  Modal,
  Pic,
  Pill,
  base,
  date,
  qty,
  useText,
  valid,
  type Item,
  type Batch,
  type Offer,
  type Group,
} from "./core";
import { Icon } from "./icons";

export const money = (x: number | null) =>
  x == null ? "—" : x.toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: x > 0 && x < 0.0001 ? 6 : 4,
  });
export const recent = (offers: Offer[]) =>
  offers.filter(o => o.last !== null).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0];
export function Price({ offer: o, unit, factor = "1" }: { offer?: Offer; unit: string; factor?: string }) {
  const { t } = useText();
  if (o?.last == null) return <>—</>;
  // Older offline responses only contain the base price.
  const converted = o.lastByFactor?.[factor];
  const price = converted == null ? qty(+o.last * Number(factor)) : Number(converted);
  return (
    <Hint
      title={[
        o.name,
        t("تاريخ الشراء", "Purchase date", "تاریخ") + " " + (o.date ? date(o.date) : "—"),
        t("سعر الوحدة", "Unit price", "قیمت") + " " + price + " " + t("ريال", "SAR", "ریال"),
        t("الكمية المشتراة", "Purchased", "خریدی مقدار") +
          " " +
          (o.quantity ? qty(+o.quantity / Number(factor)) : "—") +
          " / " +
          unit,
      ].join("\n")}
    >
      <bdi>{money(price)}</bdi>
    </Hint>
  );
}
function MissingPrice({ excluded }: { excluded: NonNullable<Offer["excluded"]> }) {
  const { t } = useText();
  const reasons = [
    excluded.unit > 0 && t("راجع تحويل الوحدة", "Check unit conversion", "اکائی کی تبدیلی دیکھیں"),
    excluded.tax > 0 && t("راجع نوع الضريبة", "Check tax treatment", "ٹیکس کی قسم دیکھیں"),
    excluded.invalid > 0 && t("راجع التاريخ والكمية والسعر", "Check date, quantity and price", "تاریخ، مقدار اور قیمت دیکھیں"),
  ].filter(Boolean);
  return <small>{reasons.join(" · ") || t("لا توجد عملية شراء مطابقة", "No matching purchase", "کوئی مماثل خریداری نہیں")}</small>;
}
type Props = {
  item: Item;
  g: Group;
  b: Batch;
  offers: Offer[];
  request: string;
  busy: boolean;
  notice: ReactNode;
  close: () => void;
  save: (op: { action: string; [k: string]: unknown }) => void;
};
export function Comparison(p: Props) {
  const [scope, set] = useState(p.request);
  return <Distribution {...p} key={scope} scope={scope} setScope={set} />;
}
function Distribution({
  item,
  g,
  b,
  offers,
  scope,
  setScope,
  busy,
  notice,
  close,
  save,
}: Props & { scope: string; setScope: (s: string) => void }) {
  const { t, name } = useText(),
    unit = name(base(item));
  const parts = g.parts.filter(x => !scope || scope === x.requestId);
  const total = qty(parts.reduce((n, x) => n + Number(x.buy), 0));
  const existing = parts.map(x => b.state.allocation[x.lineId]).filter(Boolean);
  const [basis, setBasis] = useState<"last" | "average">(existing[0]?.basis ?? "last");
  const sorted = offers.slice().sort((a, c) => Number(a[basis] ?? Infinity) - Number(c[basis] ?? Infinity));
  const cheapest = sorted.find(o => o[basis] !== null);
  const fallback = cheapest ?? offers.find(o => o.id === item.defaultSupplierId) ?? offers[0];
  type Amounts = Record<string, number>;
  const [values, put] = useState<Amounts>(() => {
    const amounts: Amounts = {};
    for (const part of parts) {
      const plan = b.state.allocation[part.lineId];
      if (plan)
        for (const s of plan.shares)
          amounts[s.supplierId] = qty((amounts[s.supplierId] ?? 0) + Number(s.quantity));
      else if (fallback) amounts[fallback.id] = qty((amounts[fallback.id] ?? 0) + Number(part.buy));
    }
    return amounts;
  });
  const [undo, stack] = useState<Amounts[]>([]),
    [source, from] = useState(""),
    [target, to] = useState(""),
    [amount, set] = useState("");
  function cancel() {
    from("");
    to("");
    set("");
  }
  function update(v: Amounts) {
    stack([...undo, values]);
    put(v);
    cancel();
  }
  function transfer(id: string, dest: string) {
    from(id);
    to(dest);
    set(String(values[id]));
    requestAnimationFrame(() => document.getElementById("amt")?.scrollIntoView({ block: "nearest" }));
  }
  const chosen = offers.filter(o => values[o.id] > 0);
  const cost = chosen.some(o => o[basis] == null && o.reference == null)
    ? null
    : chosen.reduce((n, o) => n + values[o.id] * Number(o[basis] ?? o.reference), 0);
  const canApply =
    !busy && !source && total > 0 && !b.issuedAt && qty(chosen.reduce((n, o) => n + values[o.id], 0)) === total;
  const max = values[source],
    label = (id: string) => offers.find(o => o.id === id)?.name;
  const adjust = (n: number) => set(String(qty(Math.max(0, Math.min(max, n)))));
  const move = () =>
    update({
      ...values,
      [source]: qty(max - Number(amount)),
      [target]: qty((values[target] ?? 0) + Number(amount)),
    });
  const apply = () =>
    save({
      action: "assign",
      itemId: item.id,
      requestId: scope || null,
      basis,
      shares: chosen.map(o => ({ supplierId: o.id, quantity: String(values[o.id]) })),
    });
  return (
    <Modal
      title={t("مقارنة الأسعار", "Compare prices", "قیمت کا موازنہ")}
      close={close}
      foot={
        <>
          <button className="btn" onClick={close}>
            {t("رجوع", "Back", "واپس")}
          </button>
          <div className="row">
            {!!undo.length && (
              <button
                className="btn"
                onClick={() => {
                  put(undo[undo.length - 1]);
                  stack(undo.slice(0, -1));
                  cancel();
                }}
              >
                <Icon name="undo" />
                {t("تراجع", "Undo", "واپس")}
              </button>
            )}
            <button className="btn main" disabled={!canApply} onClick={apply}>
              <Icon name="check" />
              {chosen.length > 1
                ? t("اعتماد التوزيع", "Confirm split", "تقسیم منظور")
                : t("اعتماد المورد", "Confirm supplier", "سپلائر منظور")}
            </button>
          </div>
        </>
      }
    >
      {notice}
      <div className="between wrap">
        <Pic item={item} />
        <select
          id="scope"
          aria-label={t("تطبيق على", "Apply to", "منتخب کریں")}
          value={scope}
          onChange={e => setScope(e.target.value)}
        >
          <option value="">
            {t("جميع المطاعم", "All restaurants", "تمام ریستوران")} · {g.buy ?? "—"} {unit}
          </option>
          {b.orders
            .filter(o => g.parts.some(x => x.requestId === o.id))
            .map(o => (
              <option key={o.id} value={o.id}>
                {name(o.branch)} · {o.number} ·{" "}
                {g.buy === null
                  ? "—"
                  : qty(g.parts.filter(x => x.requestId === o.id).reduce((n, x) => n + Number(x.buy), 0))}{" "}
                {unit}
              </option>
            ))}
        </select>
      </div>
      {total > 0 && chosen.length ? (
        <div className="selectedVendor between wrap">
          <div>
            <small>
              {chosen.length > 1
                ? t("توزيع الكمية", "Distribution", "تقسیم")
                : t("المورد المختار", "Selected supplier", "منتخب سپلائر")}
            </small>
            <h3>{chosen.map(o => o.name + " × " + values[o.id]).join("، ")}</h3>
            {total} {unit}
          </div>
          <div>
            <small>{t("إجمالي الشراء التقديري", "Estimate", "تخمینہ")}</small>
            <strong>
              {money(cost)} {t("ريال", "SAR", "ریال")}
            </strong>
          </div>
        </div>
      ) : (
        <div className="notice">
          {!offers.length
            ? t("لا يوجد مورد متاح", "No supplier available", "سپلائر نہیں")
            : g.buy === null
              ? t("لم تُحدّد كمية الشراء بعد", "Quantity pending", "مقدار باقی ہے")
              : t("لا يلزم شراء", "No purchase needed", "خرید ضروری نہیں")}
        </div>
      )}
      <div className="between wrap">
        <select
          aria-label={t("أساس المقارنة", "Compare by", "موازنہ")}
          value={basis}
          onChange={e => setBasis(e.target.value === "last" ? "last" : "average")}
        >
          <option value="last">{t("آخر سعر شراء", "Last price", "آخری قیمت")}</option>
          <option value="average">{t("متوسط الشراء", "Weighted average", "اوسط")}</option>
        </select>
        {total > 0 && offers.length > 1 && (
          <small>
            {t(
              "اسحب الكمية الخضراء إلى مورد آخر أو اضغط عليها لنقل جزء منها.",
              "Drag or tap the green quantity to split.",
              "تقسیم کے لیے سبز مقدار کھینچیں یا دبائیں۔"
            )}
          </small>
        )}
      </div>
      {sorted.map(o => (
        <div key={o.id} data-supplier={o.id} className={"supplier " + (source === o.id ? "source" : "")}>
          <label className="who">
            <input
              type="radio"
              name="vendor"
              checked={chosen.length === 1 && !!values[o.id]}
              disabled={!total || !!b.issuedAt}
              onChange={() => update({ [o.id]: total })}
            />
            <b>{o.name}</b>
            {cheapest && o[basis] != null && Number(cheapest[basis]) === Number(o[basis]) && (
              <Pill s={2}>{t("الأقل", "Best", "کم ترین")}</Pill>
            )}
            <small>
              {o.date ? date(o.date) : ""}{" "}
              {o.id === item.defaultSupplierId ? t("· المورد الافتراضي", "· Default", "· طے شدہ") : ""}
            </small>
            {o.last === null && o.excluded && <MissingPrice excluded={o.excluded} />}
          </label>
          <div>
            {o[basis] === null && o.reference !== null ? (
              <>
                {money(+o.reference)} <small>{t("مرجعي", "Reference", "حوالہ")}</small>
              </>
            ) : basis === "last" ? (
              <Price offer={o} unit={unit} />
            ) : (
              money(o.average === null ? null : +o.average)
            )}
            <small>/ {unit}</small>
          </div>
          {source && o.id !== source ? (
            <button className="btn soft" onClick={() => transfer(source, o.id)}>
              {t("نقل إلى هنا", "Move here", "یہاں منتقل کریں")}
            </button>
          ) : values[o.id] && offers.length > 1 && !b.issuedAt ? (
            <button
              className="qty"
              aria-label={t("نقل من ", "Move from ", "منتقل کریں ") + o.name}
              onPointerDown={e => {
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerUp={e => {
                const dest = document
                  .elementFromPoint(e.clientX, e.clientY)
                  ?.closest<HTMLElement>("[data-supplier]")?.dataset.supplier;
                if (dest && dest !== o.id) transfer(o.id, dest);
              }}
              onClick={() => {
                if (!target) from(source ? "" : o.id);
              }}
            >
              <Icon name="grip" />
              {values[o.id]}
            </button>
          ) : (
            <b className="center">{values[o.id] ?? 0}</b>
          )}
        </div>
      ))}
      {target && (
        <div className="transfer">
          <div className="between wrap">
            <b>
              {label(source)} ← {label(target)}
            </b>
            <button className="btn" onClick={cancel}>
              {t("إلغاء النقل", "Cancel", "منسوخ")}
            </button>
          </div>
          <div className="between wrap space">
            <div dir="ltr" className="row">
              <button onClick={() => adjust(+amount - 1)}>−</button>
              <input
                type="number"
                id="amt"
                min="0"
                max={max}
                step="any"
                aria-label={t("كمية النقل", "Move quantity", "مقدار")}
                value={amount}
                onChange={e => set(e.target.value)}
              />
              <button onClick={() => adjust(+amount + 1)}>+</button>
            </div>
            <div className="row">
              {[25, 50, 75, 100].map(n => (
                <button key={n} className="btn" onClick={() => adjust((max * n) / 100)}>
                  {n}%
                </button>
              ))}
            </div>
          </div>
          <input
            type="range"
            min="0"
            max={max}
            step="any"
            value={Number(amount)}
            onChange={e => adjust(+e.target.value)}
            aria-label={unit}
          />
          <button className="btn main" disabled={!valid(amount) || +amount <= 0 || +amount > max} onClick={move}>
            {t("نقل الكمية", "Move", "منتقل")}
          </button>
        </div>
      )}
    </Modal>
  );
}
