import { RuleInbox } from "./invoice-rules";
import { lazy, Suspense, useState, useEffect, useRef } from "react";
import {
  Banner,
  Grid,
  Hint,
  Loading,
  Modal,
  Pages,
  Pic,
  Pill,
  Search,
  Seg,
  UnitPick,
  base,
  date,
  keyOf,
  post,
  read,
  root,
  useRead,
  useText,
  useWork,
  valid,
  version,
  type Props,
  type Board,
  type Order,
  type Batch,
  type Group,
  type Prices,
} from "./core";
import { Comparison, Price, money, recent } from "./comparison";
import { estimate, Sheet, supplierLists, usePrint, type List } from "./sheets";
import { Icon } from "./icons";

const Variances = lazy(async () => ({default:(await import("./variances")).Variances}));
const Dispatch = lazy(async () => ({ default: (await import("./assignments")).Dispatch }));

function Adjustments({ close }: { close: () => void }) {
  const [page, go] = useState(1),
    [n, reload] = useState(0);
  const { t } = useText();
  const { value, failed } = useRead<{ total: number; rows: { at: string; actor: string; changes: string[] }[] }>(
    root + "adjustments?page=" + page,
    n
  );
  return (
    <Modal
      title={t("سجل التعديلات", "Adjustments", "تبدیلیاں")}
      close={close}
      foot={<Pages page={page} total={value?.total ?? 0} set={go} />}
    >
      {!value ? (
        <Loading failed={failed} retry={() => reload(n + 1)} />
      ) : (
        <Grid
          h={[t("التاريخ", "Date", "تاریخ"), t("المستخدم", "User", "صارف"), t("التعديل", "Change", "تبدیلی")]}
          rows={value.rows.map(r => [
            <bdi>
              {date(r.at)} {date(r.at, true)}
            </bdi>,
            r.actor,
            r.changes.map((s, i) => <div key={i}>{s}</div>),
          ])}
        />
      )}
    </Modal>
  );
}
const ready = (b: Batch) => !!b.id || b.kind === "monthly";
const done = (b: Batch, g: Group) =>
  g.buy !== null && g.parts.every(p => !Number(p.buy) || b.state.allocation[p.lineId]);
function Quantity({
  v,
  save,
  label,
  disabled,
  positive = false,
  changed = false,
}: {
  v: string | null;
  save: (s: string) => void;
  label: string;
  disabled: boolean;
  positive?: boolean;
  changed?: boolean;
}) {
  const [s, set] = useState(v ?? "");
  const bad = !valid(s) || (positive && +s <= 0);
  return (
    <input
      type="number"
      className={"edit " + (bad && s !== "" ? "bad" : changed ? "edited" : "")}
      min={positive ? 0.000001 : 0}
      step="any"
      inputMode="decimal"
      aria-label={label}
      placeholder="—"
      disabled={disabled}
      value={s}
      onChange={e => set(e.target.value)}
      onKeyDown={e => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onBlur={() => {
        if (bad) set(v ?? "");
        else if (v === null || +s !== +v) save(s);
      }}
    />
  );
}
export function WarehousePage(p: Props & { detail?: string }) {
  const { t, kind, name } = useText(),
    w = useWork(false),
    { portal, print } = usePrint();
  const generation = useRef(0);
  const [board, load] = useState<{ endpoint: string; data?: Board; failed?: boolean; partial?: boolean }>(),
    [quote, price] = useState<{ ids: string; values: Prices }>(),
    [priceError, problem] = useState(false);
  const [variance,viewVariance]=useState(false);
  const [tab, choose] = useState(0),
    [archive, history] = useState(false),
    [filter, select] = useState(0),
    [page, go] = useState(1),
    [q, search] = useState("");
  const [view, show] = useState(p.detail ? "detail" : ""),
    [order, pick] = useState(p.detail ?? ""),
    [key, activate] = useState(""),
    [sheet, open] = useState<List>();
  const [comparison, compare] = useState(""),
    [confirm, ask] = useState(false),
    [saving, block] = useState(false);
  const [log, logs] = useState(false);
  const [dispatch, selectRun] = useState("");
  const path = root + "warehouse";
  const endpoint = path + "?view=" + (p.detail ? "all" : archive ? "issued" : "open");
  // A successful issue changes the view before its first response arrives.
  const { data, failed, partial } = board?.endpoint === endpoint ? board : {};
  useEffect(() => {
    const request = ++generation.current;
    read<Board>(endpoint)
      .then(r => {
        if (generation.current === request) {
          load({ endpoint, data: r });
          block(false);
        }
      })
      .catch(() => {
        if (generation.current === request) {
          load(previous => previous?.endpoint === endpoint
            ? { ...previous, failed: true }
            : { endpoint, failed: true });
          block(false);
        }
      });
    return () => {
      generation.current++;
    };
  }, [p.refresh, w.revision, endpoint]);
  const all = data?.batches ?? [],
    items = data?.items ?? {};
  const active = all.filter(b => !b.issuedAt);
  const batches = all.filter(
    b => Boolean(b.issuedAt) === archive && (!filter || b.kind === (filter === 1 ? "daily" : "monthly"))
  );
  const current = all.find(b => b.orders.some(o => o.id === order));
  const b = view === "detail" ? current : (current ?? all.find(x => keyOf(x) === key));
  const o = current?.orders.find(x => x.id === order);
  const ids = (view && b ? [b] : tab === 2 && !archive ? batches : [])
    .flatMap(x => x.orders.map(o => o.id))
    .join(",");
  const prices: Prices = quote?.ids === ids ? quote.values : {};
  useEffect(() => {
    problem(false);
    if (!ids) return;
    let live = true;
    const fetchPrices = async () => {
      const tokens = ids.split(","),
        result: Prices = {};
      for (let i = 0; i < tokens.length && live; i += 80)
        Object.assign(result, await read<Prices>(root + "prices?ids=" + tokens.slice(i, i + 80).join(",")));
      if (live) price({ ids, values: result });
    };
    void fetchPrices().catch(() => {
      if (live) {
        price(undefined);
        problem(true);
      }
    });
    return () => {
      live = false;
    };
  }, [ids, w.revision, p.refresh]);
  if (!data)
    return (
      <div className="rom-ops area">
        {w.notice}
        <Loading failed={failed} retry={w.refresh} />
      </div>
    );
  if (p.detail && !current) return (
    <div className="rom-ops area">
      <p role="status">{t("الطلب غير متاح", "Request unavailable", "درخواست دستیاب نہیں ہے")}</p>
      <a className="link" href="#/warehouse/requests">
        {t("العودة للطلبات المفتوحة", "Open requests", "کھلی درخواستیں")}
      </a>
    </div>
  );
  const busy = w.busy || saving;
  const noPurchase = !!b?.groups.length && b.groups.every(g => g.buy !== null && Number(g.buy) === 0);
  const close = () => {
    if (busy) return;
    compare("");
    ask(false);
    show("");
    pick("");
    activate("");
    if (p.detail) location.hash = "#/warehouse/requests";
  };
  const run = (x: Batch) => {
    activate(keyOf(x));
    pick(x.orders[0].id);
    ask(false);
    show("group");
  };
  function write(op: { action: string; [k: string]: unknown }) {
    if (!b || !data || busy || b.issuedAt) return;
    const issuing = op.action === "issue";
    void w.run(
      async () => {
        const result = await post(root + (issuing ? "issue" : "warehouse"), { ...version(b), ...op });
        const saved = result?.batch;
        // A refresh started before the write may finish after it. Never let
        // that older board replace the confirmed revision or enable a replay.
        generation.current++;
        const expectedIds = new Set(b.orders.map(o => o.id));
        if (saved && saved.id === result.runId && saved.revision === b.revision + 1 &&
            Boolean(saved.issuedAt) === issuing && saved.kind === b.kind &&
            saved.orders.length === expectedIds.size && saved.orders.every(o => expectedIds.delete(o.id))) {
          if (issuing) {
            load({
              endpoint: path + "?view=" + (p.detail ? "all" : "issued"), partial: true,
              data: { items: data.items, batches: [saved] },
            });
            w.refresh();
          } else {
            load(previous => {
              const base = previous?.endpoint === endpoint && previous.data ? previous.data : data;
              const batches = base.batches.map(x => keyOf(x) === keyOf(b) && x.revision <= b.revision ? saved : x);
              return { endpoint, data: { ...base, batches } };
            });
          }
        } else {
          // Compatibility with servers returning only runId during rollout.
          block(true);
          w.refresh();
        }
        compare("");
        ask(false);
        if (result?.runId) activate(result.runId);
        if (issuing) {
          show("");
          pick("");
          history(true);
          choose(noPurchase ? 0 : 2);
          select(0);
          go(1);
          search("");
        }
      },
      !issuing ? t("تم الحفظ", "Saved", "محفوظ ہوا")
        : noPurchase
          ? t("أُغلقت الدفعة دون إصدار قوائم شراء", "Batch closed without purchase lists", "بیچ خریداری کی فہرست کے بغیر بند ہوا")
          : t("تم اعتماد القائمة", "Finalized", "منظور ہوا")
    );
  }
  const labels = {
    item: t("الصنف", "Item", "آئٹم"),
    branch: t("المطعم", "Restaurant", "ریستوراں"),
    unit: t("الوحدة", "Unit", "اکائی"),
    request: t("رقم الطلب", "Request", "نمبر"),
    orders: t("الطلبات", "Requests", "درخواستیں"),
    supplier: t("المورد", "Supplier", "سپلائر"),
    act: t("الإجراء", "Action", "عمل"),
    approve: t("تاريخ الاعتماد", "Approved", "منظوری"),
    group: t("تجميع الأصناف للشراء", "Group items to buy", "خرید کی فہرست"),
    pending: t("بانتظار الفحص", "Awaiting inspection", "جانچ باقی ہے"),
    edited: t("معدّل", "Edited", "ترمیم شدہ"),
    last: t("آخر سعر", "Last price", "آخری قیمت"),
    buy: t("كمية الشراء", "Buy qty", "خرید کی مقدار"),
    issued: t("صدر", "Issued", "جاری"),
    branches: t("المطاعم", "Restaurants", "ریستوران"),
    count: t("الأصناف", "Items", "اشیا"),
  };
  const state = (x: Batch, r: Order) => {
    const parts = x.groups.flatMap(g => g.parts.filter(y => y.requestId === r.id).map(part => ({ part, g })));
    const completed = parts.every(
      ({ part, g }) => g.buy !== null && (!+part.buy || x.state.allocation[part.lineId])
    );
    return (
      <>
        {x.issuedAt ? (
          <>
            <Pill s={2}>{x.sheets.length ? labels.issued : t("دون شراء", "No purchase", "بغیر خریداری")}</Pill>
            {x.id && x.sheets.length > 0 && p.permissions.includes("purchase.assign") &&
              <button className="link" disabled={!p.live} onClick={() => selectRun(x.id!)}>{t("إسناد الدفعة","Assign batch","بیچ تفویض کریں")}</button>}
          </>
        ) : !ready(x) ? (
          <Pill s={1}>{labels.pending}</Pill>
        ) : completed ? (
          <Pill s={2}>
            {parts.some(({ part }) => +part.buy)
              ? t("مكتمل التوزيع", "Allocated", "تقسیم مکمل")
              : t("متوفر", "In stock", "موجود")}
          </Pill>
        ) : (
          <Pill s={3}>{t("قيد المراجعة", "In review", "زیر جائزہ")}</Pill>
        )}
        {r.lines.some(l => x.state.edits[l.id] || x.state.purchase[l.itemId] !== undefined) && (
          <Pill s={1}>{labels.edited}</Pill>
        )}
      </>
    );
  };
  const matches = (...a: string[]) => a.join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const orders = batches
    .flatMap(x => x.orders.map(r => ({ x, r })))
    .filter(({ r }) =>
      matches(r.number, name(r.branch), ...r.lines.flatMap(l => [name(items[l.itemId]), items[l.itemId].sku]))
    );
  const stamp = (s: string) => (
    <>
      <bdi>{date(s)}</bdi>
      <small>{date(s, true)}</small>
    </>
  );
  const branch = (r: Order) => (
    <div className="product">
      <Icon name="store" />
      <b>{name(r.branch)}</b>
    </div>
  );
  const lists =
    tab === 2
      ? supplierLists(batches, items, prices, name).filter(v =>
          matches(v.title, v.number ?? "", ...v.rows.flatMap(r => [r.name, r.sku, r.request]))
        )
      : [];
  const h =
    tab === 0
      ? [
          labels.request,
          labels.branch,
          t("تاريخ الإنشاء", "Created", "تاریخ"),
          labels.approve,
          t("النوع", "Type", "قسم"),
          labels.count,
          t("الحالة", "Status", "حالت"),
        ]
      : tab === 1
        ? [labels.branch, labels.orders, labels.count, labels.act]
        : [
            labels.supplier,
            labels.branches,
            labels.count,
            t("التكلفة التقديرية", "Estimate", "تخمینہ"),
            labels.act,
          ];
  const listButton = (v: List) => (
    <button disabled={v.title === "—"} className="btn soft" onClick={() => open(v)}>
      <Icon name="sheet" />
      {v.branch ? t("احتياجات المطعم", "Requirements", "ضروریات") : t("عرض القائمة", "View list", "فہرست")}
    </button>
  );
  const rows =
    tab === 0
      ? orders.map(({ x, r }) => [
          <button
            className="link"
            onClick={() => {
              pick(r.id);
              show("detail");
            }}
          >
            <bdi>{r.number}</bdi>
          </button>,
          branch(r),
          stamp(r.created),
          stamp(r.approved),
          kind(r.kind),
          r.lines.length,
          state(x, r),
        ])
      : tab === 1
        ? [...new Set(orders.map(({ r }) => r.branch.id))].map(id => {
            const a = orders.filter(({ r }) => r.branch.id === id),
              first = a[0].r;
            const v: List = {
              branch: true,
              title: name(first.branch),
              rows: a.flatMap(({ x, r }) =>
                x.groups.flatMap(g =>
                  g.parts
                    .filter(y => y.requestId === r.id)
                    .map(y => ({
                      itemId: g.itemId,
                      sku: items[g.itemId].sku,
                      name: name(items[g.itemId]),
                      quantity: y.demand,
                      unit: name(base(items[g.itemId])),
                      cost: null,
                      supplier: "",
                      branch: name(r.branch),
                      request: r.number,
                    }))
                )
              ),
            };
            return [branch(first), a.length, new Set(v.rows.map(y => y.itemId)).size, listButton(v)];
          })
        : lists.map(v => [
            <>
              <b>{v.title}</b>
              <small>{v.number ?? t("مسودة", "Draft", "مسودہ")}</small>
            </>,
            new Set(v.rows.map(r => r.branch)).size,
            new Set(v.rows.map(r => r.itemId)).size,
            money(estimate(v)),
            listButton(v),
          ]);
  const pg = Math.min(page, Math.max(1, Math.ceil(rows.length / 15)));
  const counted = all.filter(b => Boolean(b.issuedAt) === archive);
  const activeOrders = counted.flatMap(x => x.orders);
  const supplierCount = new Set(
    counted.flatMap(x => Object.values(x.state.allocation).flatMap(a => a.shares.map(s => s.supplierId)))
  ).size;
  const message = (
    <>
      {w.notice}
      {(priceError || failed) && (
        <button className="notice warn" onClick={w.refresh}>
          {t("تعذر التحديث · إعادة المحاولة", "Refresh failed · Retry", "دوبارہ کوشش کریں")}
        </button>
      )}
    </>
  );
  const offers = (id: string) => prices[id] ?? [];
  function compareButton(x: Batch, g: Group, request?: string) {
    const list = offers(g.itemId);
    const selected = [
      ...new Set(
        g.parts
          .filter(part => !request || part.requestId === request)
          .flatMap(
            part =>
              x.state.allocation[part.lineId]?.shares.map(s => list.find(y => y.id === s.supplierId)?.name) ?? []
          )
      ),
    ];
    return (
      <>
        {!x.issuedAt && (
          <button
            className="btn soft"
            disabled={busy || !prices[g.itemId] || priceError}
            onClick={() => compare(g.itemId)}
          >
            <Icon name="swap" />
            {t("مقارنة الأسعار", "Compare prices", "قیمت کا موازنہ")}
          </button>
        )}
        <small className="green">{selected.join("، ")}</small>
      </>
    );
  }
  const canEdit = !!b && ready(b) && !b.issuedAt && !busy && p.live && !failed;
  const compared = b?.groups.find(g => g.itemId === comparison);
  const completed = b?.groups.filter(g => done(b, g)).length ?? 0;
  const options = batches.filter(x => !x.issuedAt);
  const allowVariance = p.live && p.permissions.includes("purchase.assign") && p.permissions.includes("warehouse.process");
  if(variance&&allowVariance)return <Suspense fallback={<p>…</p>}><Variances back={()=>viewVariance(false)}/></Suspense>;
  return (
    <div className="rom-ops area">
      {portal}
      <Banner
        title={t("مركز عمليات المستودع", "Warehouse operations", "گودام کے امور")}
        reload={w.refresh}
        metrics={[
          [
            partial ? "—" : activeOrders.length,
            archive
              ? t("طلبات مؤرشفة", "Archived requests", "محفوظ درخواستیں")
              : t("طلبات معتمدة", "Approved requests", "منظور شدہ"),
          ],
          [partial ? "—" : new Set(activeOrders.map(r => r.branch.id)).size, t("فروع", "Branches", "شاخیں")],
          [partial ? "—" : supplierCount, t("موردون", "Suppliers", "سپلائرز")],
        ]}
      />
      {!view && message}
      {partial && !failed && (
        <small role="status">{t("جارٍ تحميل بقية السجل…", "Loading earlier lists…", "باقی فہرستیں لوڈ ہو رہی ہیں…")}</small>
      )}
      {!p.live && (
        <div className="notice warn">
          {t(
            "وضع القراءة · يلزم الاتصال لتعديل الكميات واعتماد الموردين",
            "Read only · Connect to make changes",
            "تبدیلی کے لیے رابطہ ضروری ہے"
          )}
        </div>
      )}
      <div className="card manager">
        <div className="between navline wrap">
          <div className="navs">
            {[
              labels.orders,
              t("حسب الفروع", "By branch", "شاخ کے مطابق"),
              t("حسب الموردين", "By supplier", "سپلائر کے مطابق"),
            ].map((s, i) => (
              <button
                key={s}
                className={tab === i ? "on" : ""}
                onClick={() => {
                  choose(i);
                  go(1);
                  search("");
                }}
              >
                <Icon name={i === 0 ? "queue" : i === 1 ? "store" : "truck"} />
                {s}
              </button>
            ))}
            {allowVariance&&<button onClick={()=>viewVariance(true)}>{t("فروقات المشتريات","Purchase variances","خریداری کے فرق")}</button>}
          </div>
          {!archive && (
            <button
              className="btn main"
              disabled={!options.length}
              onClick={() => run(options.find(ready) ?? options[0])}
            >
              <Icon name="layers" />
              {labels.group}
            </button>
          )}
        </div>
        <div className="between toolbar wrap">
          <Search
            value={q}
            set={s => {
              search(s);
              go(1);
            }}
            hint={
              tab === 2
                ? t("المورد أو الصنف", "Supplier or item", "سپلائر یا آئٹم")
                : t("رقم الطلب أو المطعم أو الصنف", "Request, restaurant or item", "نمبر، ریستوراں یا آئٹم")
            }
          />
          <Seg
            items={[t("الكل", "All", "تمام"), kind("daily"), kind("monthly")]}
            value={filter}
            set={v => {
              select(v);
              go(1);
            }}
          />
          {tab === 2 && (
            <button
              className="btn"
              disabled={partial || !lists.length || (!archive && lists.some(x => x.title === "—"))}
              onClick={() => print(lists)}
            >
              <Icon name="print" />
              {t("طباعة القوائم", "Print lists", "پرنٹ")}
            </button>
          )}
        </div>
        <div className="scroll" key={tab + "-" + pg}>
          <Grid h={h} rows={rows.slice(15 * (pg - 1), 15 * pg)} />
        </div>
        <div className="bottom between wrap">
          {tab === 2 && !archive && (
            <small>
              {t("تظهر الكميات المعتمدة للموردين فقط", "Only confirmed allocations", "صرف منظور شدہ مقدار")}
            </small>
          )}
          {rows.length > 15 && <Pages page={pg} total={rows.length} set={go} />}
          <button
            className="link"
            onClick={() => {
              history(!archive);
              go(1);
              search("");
            }}
          >
            <Icon name="time" />
            {archive
              ? t("العودة للطلبات المفتوحة", "Open requests", "کھلی درخواستیں")
              : t("سجل القوائم الصادرة", "Issued lists", "جاری فہرستیں")}
          </button>
          {p.live && p.permissions.includes("purchase.assign") && <RuleInbox/>}
          <button className="link" onClick={() => logs(true)}>
            {t("سجل التعديلات", "Adjustments", "تبدیلیاں")}
          </button>
        </div>
      </div>
      {dispatch && <Suspense fallback={<Loading retry={w.refresh} />}><Dispatch runId={dispatch} live={p.live} close={() => selectRun("")} /></Suspense>}
      {log && <Adjustments close={() => logs(false)} />}
      {sheet && <Sheet list={sheet} close={() => open(undefined)} print={print} />}
      {compared && b ? (
        <Comparison
          key={keyOf(b) + b.revision + comparison}
          b={b}
          item={items[comparison]}
          request={view === "detail" ? order : ""}
          g={compared}
          offers={offers(comparison)}
          notice={message}
          busy={!canEdit || priceError || !prices[comparison]}
          close={() => compare("")}
          save={write}
        />
      ) : view === "detail" && b && o ? (
        <Modal
          wide
          close={close}
          title={
            <>
              {name(o.branch)} · <bdi>{o.number}</bdi>
            </>
          }
          foot={
            <>
              <small>
                {canEdit
                  ? t(
                      "يُحفظ التعديل عند مغادرة الحقل ويُشعر الشيف التنفيذي. أعد اعتماد المورد بعد تعديل الصنف.",
                      "Leaving the field saves and notifies the manager. Reconfirm the supplier.",
                      "تبدیلی پر مینیجر کو اطلاع ملے گی۔ سپلائر دوبارہ منتخب کریں۔"
                    )
                  : ""}
              </small>
              <button className="btn main" onClick={close}>
                {t("تم", "Done", "مکمل")}
              </button>
            </>
          }
        >
          {message}
          <div className="between wrap">
            <div className="row">
              {kind(o.kind)} {state(b, o)}
            </div>
            <small>
              {labels.approve} {date(o.approved)} {date(o.approved, true)}
            </small>
          </div>
          <Grid
            cls="detailgrid"
            h={[
              labels.item,
              t("الكمية", "Quantity", "مقدار"),
              labels.unit,
              t("آخر شراء", "Purchased", "آخری خرید"),
              t("سعر الوحدة", "Unit price", "قیمت"),
              t("آخر مورد", "Last supplier", "سپلائر"),
              t("المقارنة", "Compare", "موازنہ"),
            ]}
            rows={o.lines.map(l => {
              const edit = b.state.edits[l.id],
                a = edit ?? l,
                i = items[l.itemId],
                g = b.groups.find(g => g.itemId === i.id)!,
                last = recent(offers(i.id));
              const update = (quantity: string, unitId: string) =>
                write({ action: "edit", lineId: l.id, quantity, unitId });
              return [
                <>
                  <Pic item={i} />
                  {edit && (
                    <small className="orange">
                      {t("الأصل", "Original", "اصل")} {l.quantity} {name(l.unit)}
                    </small>
                  )}
                </>,
                <Quantity
                  key={l.id + b.revision + String(b.id) + w.err}
                  v={a.quantity}
                  positive
                  changed={!!edit}
                  label={name(i)}
                  disabled={!canEdit}
                  save={v => update(v, a.unitId)}
                />,
                <UnitPick item={i} value={a.unitId} disabled={!canEdit} set={v => update(a.quantity, v)} />,
                last?.date ? date(last.date) : "—",
                <Price
                  offer={last}
                  factor={a.factor}
                  unit={name(i.units.find(x => x.id === a.unitId) ?? l.unit)}
                />,
                last?.name ?? "—",
                compareButton(b, g, o.id),
              ];
            })}
          />
        </Modal>
      ) : view === "group" && b ? (
        <Modal
          wide
          title={labels.group}
          close={close}
          foot={
            <>
              <small>
                {noPurchase ? t("كمية الشراء صفر", "Nothing to buy", "خریداری کی مقدار صفر ہے")
                  : <>{t("اعتماد الموردين", "Allocated", "منظور")} {completed} / {b.groups.length}</>}
              </small>
              {confirm ? (
                <div className="row">
                  <button className="btn" onClick={() => ask(false)}>
                    {t("إلغاء", "Cancel", "منسوخ")}
                  </button>
                  <button disabled={!canEdit} className="btn main" onClick={() => write({ action: "issue" })}>
                    {noPurchase ? t("تأكيد الإغلاق وقفل التعديل", "Confirm closure and lock", "بند کرنے اور لاک کی تصدیق")
                      : t("تأكيد الإصدار وقفل التعديل", "Confirm and lock", "تصدیق اور لاک")}
                  </button>
                </div>
              ) : (
                <div className="row wrap">
                  <button
                    className="btn soft"
                    disabled={!canEdit || !b.groups.some(g => g.buy !== null && !done(b, g))}
                    onClick={() => write({ action: "defaults" })}
                  >
                    {t("اعتماد الافتراضي للمتبقي", "Use remaining defaults", "باقی کے لیے طے شدہ")}
                  </button>
                  {p.permissions.includes("purchase.issue") && (
                    <button
                      className="btn main"
                      disabled={!canEdit || completed !== b.groups.length || !b.id}
                      onClick={() => ask(true)}
                    >
                      <Icon name="check" />
                      {noPurchase ? t("إغلاق الدفعة دون شراء", "Close without purchase", "خریداری کے بغیر بیچ بند کریں")
                        : t("إصدار قوائم الشراء", "Issue lists", "فہرست جاری کریں")}
                    </button>
                  )}
                </div>
              )}
            </>
          }
        >
          {message}
          <div className="between wrap">
            <Seg
              disabled={[!active.some(x => x.kind === "daily"), !active.some(x => x.kind === "monthly")]}
              items={[kind("daily"), kind("monthly")]}
              value={b.kind === "daily" ? 0 : 1}
              set={n => {
                const next = active.find(x => x.kind === (n ? "monthly" : "daily"));
                if (next) run(next);
              }}
            />
            <select
              aria-label={labels.orders}
              value={keyOf(b)}
              onChange={e => run(active.find(x => keyOf(x) === e.target.value)!)}
            >
              {active.map(x => (
                <option key={keyOf(x)} value={keyOf(x)}>
                  {kind(x.kind)} · {x.orders[0].number} ({x.orders.length}) {!ready(x) ? labels.pending : ""}
                </option>
              ))}
            </select>
            <small>
              {b.kind === "monthly"
                ? t(
                    "رصيد ديجيترا غير متاح · أدخل كمية الشراء يدويًا",
                    "No stock file · Enter buy quantities",
                    "اسٹاک فائل نہیں۔ مقدار درج کریں"
                  )
                : ready(b)
                  ? t("حسب فحص العامل", "Based on inspection", "جانچ کے مطابق")
                  : labels.pending}
            </small>
          </div>
          <Grid
            h={[
              labels.item,
              t("المطلوب", "Demand", "درکار"),
              t("رصيد المستودع", "Stock", "اسٹاک"),
              labels.buy,
              labels.last,
              t("أفضل سعر", "Best price", "بہترین قیمت"),
              labels.supplier,
            ]}
            rows={b.groups.map(g => {
              const i = items[g.itemId],
                unit = name(base(i)),
                list = offers(i.id),
                last = recent(list),
                best = list.filter(x => x.last !== null).sort((x, y) => Number(x.last) - Number(y.last))[0];
              const change = (quantity: string | null) => write({ action: "buy", itemId: i.id, quantity });
              const edited = b.state.purchase[i.id] !== undefined;
              const gap = last?.last && best?.last ? Number(last.last) - Number(best.last) : 0;
              return [
                <Pic item={i} />,
                <Hint
                  title={g.parts
                    .map(
                      p => name(b.orders.find(x => x.id === p.requestId)?.branch) + " · " + p.demand + " " + unit
                    )
                    .join("\n")}
                >
                  {g.demand} {unit}
                </Hint>,
                g.stock ? (
                  <>
                    <bdi>{g.stock.quantity}</bdi> {name(i.units.find(x => x.id === g.stock?.unitId))}
                    {+g.stock.factor !== 1 && (
                      <small>
                        = {g.available} {unit}
                      </small>
                    )}
                  </>
                ) : ready(b) ? (
                  "—"
                ) : (
                  <Pill s={1}>{labels.pending}</Pill>
                ),
                ready(b) ? (
                  <div className="row">
                    <Quantity
                      key={i.id + keyOf(b) + b.revision + w.err}
                      v={g.buy}
                      changed={edited}
                      disabled={!canEdit}
                      label={labels.buy + " " + name(i) + " " + unit}
                      save={change}
                    />
                    {edited && (
                      <button
                        disabled={!canEdit}
                        title={t("استعادة المقترح", "Reset", "بحال") + " " + (g.suggested ?? "—")}
                        onClick={() => change(null)}
                      >
                        <Icon name="undo" />
                      </button>
                    )}
                  </div>
                ) : (
                  "—"
                ),
                <Price offer={last} unit={unit} />,
                <>
                  <Price offer={best} unit={unit} />
                  {gap > 0 && (
                    <small className="green">
                      {t("توفير", "Save", "بچت")} {money(gap)}
                    </small>
                  )}
                </>,
                g.buy !== null && !+g.buy ? (
                  <Pill s={2}>{t("لا يحتاج شراء", "No purchase", "ضرورت نہیں")}</Pill>
                ) : (
                  compareButton(b, g)
                ),
              ];
            })}
          />
        </Modal>
      ) : null}
    </div>
  );
}
