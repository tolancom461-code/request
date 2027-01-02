import {DailySwitch,orderKind} from "../daily-switch";
import { ProductPhoto } from "../catalog-image";
import { logoFallback, retryImage } from "../image-fallback";
import {useTranslation} from "react-i18next";
import { useEffect, useLayoutEffect, useState } from "react";
import { WORKFLOW_CHANGED } from "../../session-events";
import { SYNCED, type SyncedWork } from "../../workspace-store";
import { useSearchTerm } from "../../data-pages";
import {
  Banner,
  Grid,
  Loading,
  Modal,
  Pages,
  Pic,
  Pill,
  Search,
  Seg,
  date,
  post,
  root,
  useRead,
  useText,
  useWork,
  type Order,
  type Props,
  type Items,
} from "./core";
import { Icon } from "./icons";
type Inbox = {
  orders: Order[];
  logos: Record<string, string>;
  total: number;
  pending: number;
  accepted: number;
  rejected: number;
  items: Items;
};

export function InboxPage(p: Props) {
  const { t, name, kind } = useText(),
    w = useWork();
  const [history, hist] = useState(0),
    [page, go] = useState(1),
    [q, search] = useState(""),
    [id, pick] = useState(""),
    [monthly, select] = useState(0),
    [reason, explain] = useState<string | null>(null);
  const [confirm,setConfirm]=useState("");
  const {t:label}=useTranslation();
  const term = useSearchTerm(q);
  const [incoming, refreshInbox] = useState(0);
  useEffect(() => {
    if (!p.live) return;
    const refresh = () => {
      if (document.visibilityState !== "hidden") refreshInbox(value => value + 1);
    };
    window.addEventListener(WORKFLOW_CHANGED, refresh);
    document.addEventListener("visibilitychange", refresh);
    // Recover missed notifications when the stream reconnects or changes replicas.
    const timer = window.setInterval(refresh, 45000);
    return () => {
      window.removeEventListener(WORKFLOW_CHANGED, refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [p.live]);
  const { value: inbox, failed } = useRead<Inbox>(
    root + `inbox?history=${history}&page=${page}&q=${encodeURIComponent(term)}`,
    p.refresh + w.revision + incoming,
    true
  );
  // A queued decision still needs confirmation. Once acknowledged, never offer
  // the same version for a second decision while refreshing the server totals.
  const [confirmed, mark] = useState<Record<string, number>>({});
  useEffect(() => {
    const onSync = (event: Event) => {
      const work = (event as CustomEvent<SyncedWork>).detail;
      if (work?.scope !== p.scope || work.version === undefined) return;
      const match = /^\/api\/v1\/manager\/requests\/([^/]+)\/(approve|reject|return)$/.exec(work.path);
      if (!match) return;
      const key = match[1]!, version = work.version;
      mark(previous => ({ ...previous, [key]: Math.max(previous[key] ?? 0, version) }));
    };
    window.addEventListener(SYNCED, onSync);
    return () => window.removeEventListener(SYNCED, onSync);
  }, [p.scope]);
  const orders = !history && inbox
    ? inbox.orders.filter(row => (confirmed[row.id] ?? -1) < row.version)
    : inbox?.orders;
  const refreshing = orders?.length !== inbox?.orders.length;
  const d = refreshing && inbox && orders
    ? { ...inbox, orders, total: inbox.total - (inbox.orders.length - orders.length) } : inbox;
  const counters = refreshing ? undefined : inbox;
  // A new first row must not steal a decision in progress from the selected order.
  const o = id ? d?.orders.find(x => x.id === id) : d?.orders[0];
  useLayoutEffect(() => {
    if (!d || (id && o)) return;
    pick(d.orders[0]?.id ?? "");
    setConfirm("");
    select(orderKind.get(p.scope+(d.orders[0]?.id??""))?1:0);
    if (id) {
      explain(null);
    }
  }, [d, o, id, p.scope]);
  const waiting = o && p.pending.includes(o.id);
  function decide(reject: boolean) {
    if (!o || waiting) return;
    if(!reject && monthly && confirm!==o.id+":"+o.version){ setConfirm(o.id+":"+o.version);return }
    setConfirm("");
    const body = {
      expectedRowVersion: o.version,
      ...(reject ? { reason: reason?.trim() } : { fulfillmentKind: monthly ? "monthly" : "daily" }),
    };
    const clear = () => {
      orderKind.delete(p.scope+o.id);
      explain(null);
      select(0);
      if (page > 1 && d?.orders.length === 1) go(1);
    };
    void w.run(
      async () => {
        await post("/api/v1/manager/requests/" + o.id + (reject ? "/reject" : "/approve"), body, o.number);
        mark(previous => ({ ...previous, [o.id]: o.version }));
        clear();
      },
      t("تم الحفظ", "Saved", "محفوظ ہوگیا"),
      clear
    );
  }
  return (
    <div className="rom-ops area">
      <Banner
        title={t("طلبات المطاعم", "Branch approvals", "برانچ کی درخواستیں")}
        reload={w.refresh}
        metrics={[
          [counters?.pending ?? "—", t("بانتظار القرار", "Pending", "زیر غور")],
          [counters?.accepted ?? "—", t("معتمدة", "Approved", "منظور")],
          [counters?.rejected ?? "—", t("مرفوضة", "Rejected", "مسترد")],
        ]}
      />
      {w.notice}
      {d && failed && <button className="notice warn" onClick={w.refresh}>
        {t("تعذّر تحديث الطلبات. اضغط لإعادة المحاولة", "Orders could not refresh. Retry", "درخواستیں تازہ نہیں ہوئیں۔ دوبارہ کوشش کریں")}
      </button>}
      <div className="split">
        <div className="card rail">
          <div className="railhead">
            <Seg
              items={[t("بانتظار القرار", "Pending", "زیر غور"), t("السجل", "History", "ریکارڈ")]}
              value={history}
              set={v => {
                hist(v);
                go(1);
                pick("");
                select(0);
              }}
            />
            <Search
              value={q}
              set={s => {
                search(s);
                go(1);
              }}
              hint={t("المطعم أو رقم الطلب", "Restaurant or request", "ریستوراں یا نمبر")}
            />
          </div>
          <div className="railbody">
            {d?.orders.map(x => (
              <div className="chef-request" key={x.id}>
              <button className={"pick " + (o === x ? "selected" : "")}
                onClick={() => {
                  pick(x.id); setConfirm("");
                  select(orderKind.get(p.scope+x.id)?1:0);
                }}
              >
                <div className="product">
                  {d.logos[x.branch.id] ? (
                    d.logos[x.branch.id]!.startsWith("/api/v1/display/brand/") ?
                      <ProductPhoto className="logo" src={d.logos[x.branch.id]!} /> :
                    <img key={d.logos[x.branch.id]} className="logo" alt="" src={d.logos[x.branch.id]}
                      onError={e=>retryImage(e.currentTarget,logoFallback(x.branch.id))} />
                  ) : (
                    <Icon name="store" />
                  )}
                  <div>
                    <b>{name(x.branch)}</b>
                    <small>{x.number}</small>
                  </div>
                </div>
                <div>
                  {date(x.created, true)}
                  <small>
                    {t("عدد الأصناف", x.lines.length === 1 ? "Item" : "Items", "اشیا کی تعداد")} {x.lines.length}
                  </small>
                </div>
              </button>
              {!history && !p.pending.includes(x.id) && p.permissions.includes("request.approve") &&
                <DailySwitch daily={o===x?!monthly:!orderKind.get(p.scope+x.id)}
                  change={daily=>{pick(x.id);setConfirm("");select(daily?0:1);orderKind.set(p.scope+x.id,!daily)}}/>}
              </div>
            ))}
          </div>
          {d && d.total > 15 && <Pages page={page} total={d.total} set={go} />}
        </div>
        <div className="card review">
          {!d ? (
            <Loading failed={failed} retry={w.refresh} />
          ) : refreshing && !d.orders.length ? (
            <div className="empty" role="status">
              {t("تم حفظ القرار", "Decision saved", "فیصلہ محفوظ ہو گیا")}
              <button className="link" onClick={w.refresh}>
                {t("تحديث الطلبات", "Refresh orders", "درخواستیں تازہ کریں")}
              </button>
            </div>
          ) : !o ? (
            <div className="empty">{t("لا توجد طلبات", "No requests", "کوئی درخواست نہیں")}</div>
          ) : (
            <>
              <div className="between headroom wrap">
                <div>
                  <h2>{name(o.branch)}</h2>
                  <small>
                    <bdi>{o.number}</bdi> · {date(o.created)} {date(o.created, true)}
                  </small>
                </div>
                {history ? (
                  <Pill s={o.kind ? 2 : 1}>
                    {o.status === "returned"
                      ? t("معاد", "Returned", "واپس")
                      : o.status === "rejected"
                        ? t("مرفوض", "Rejected", "مسترد")
                        : o.kind
                          ? kind(o.kind)
                          : t("معتمد", "Approved", "منظور")}
                  </Pill>
                ) : (
                  <div className="row">
                    <b>{t("نوع الطلبية", "Type", "قسم")}</b>
                    <Pill>{kind(monthly?"monthly":"daily")}</Pill>
                  </div>
                )}
              </div>
              <div className="scroll" key={o.id}>
                <Grid
                  h={[
                    t("الصنف", "Item", "آئٹم"),
                    t("الكمية المطلوبة", "Requested", "مقدار"),
                    t("الوحدة", "Unit", "اکائی"),
                  ]}
                  rows={o.lines.map(l => [
                    <Pic item={d.items[l.itemId]} />,
                    <bdi>{l.quantity}</bdi>,
                    name(l.unit),
                  ])}
                />
              </div>
              <div className="bottom between wrap">
                <button
                  className="link"
                  onClick={() => (location.hash = "#/manager/requisitions/" + o.id + "/review")}
                >
                  {t("التفاصيل والتعديلات", "Review details", "تفصیلات")}
                </button>
                {!history &&
                  (waiting ? (
                    <Pill>{t("بانتظار المزامنة", "Pending sync", "ہم وقت سازی کا انتظار")}</Pill>
                  ) : (
                    <>
                      <span className="target">
                        {monthly
                          ? t("إلى مدير المستودع", "Warehouse manager", "گودام مینیجر")
                          : t("إلى عامل المستودع للفحص", "Stock inspection", "اسٹاک کی جانچ")}
                      </span>
                      <div className="row">
                        {p.permissions.includes("request.reject") && (
                          <button disabled={w.busy} className="btn reject" onClick={() => explain("")}>
                            {t("رفض", "Reject", "مسترد")}
                          </button>
                        )}
                        {p.permissions.includes("request.approve") && (
                          <button className="btn main" disabled={w.busy} onClick={() => decide(false)}>
                            <Icon name="check" />
                            {t("اعتماد الطلب", "Approve", "منظور کریں")}
                          </button>
                        )}
                      </div>
                    </>
                  ))}
              </div>
              {!!confirm && confirm===o.id+":"+o.version && monthly===1 && !history && <Modal title={name(o.branch)+" · "+o.number} close={()=>setConfirm("")}
                foot={<><button className="btn reject" disabled={w.busy||!!waiting} onClick={()=>decide(false)}>{label("chef_monthlyConfirm")}</button><button className="btn" onClick={()=>setConfirm("")}>{label("cancel")}</button></>}>
                <div role="alert" style={{border:"2px solid #bc3434",color:"#982626",padding:16,borderRadius:10}}>{label("chef_monthlyAlert")}</div>
              </Modal>}
              {reason !== null && (
                <Modal
                  title={name(o.branch) + " · " + o.number}
                  close={() => explain(null)}
                  foot={
                    <button
                      className="btn reject"
                      disabled={!reason.trim() || w.busy}
                      onClick={() => decide(true)}
                    >
                      {t("تأكيد الرفض", "Confirm rejection", "مسترد کریں")}
                    </button>
                  }
                >
                  <label>
                    {t("سبب الرفض", "Reason", "وجہ")}
                    <input id="reason" value={reason} maxLength={1000} onChange={e => explain(e.target.value)} />
                  </label>
                  {w.notice}
                </Modal>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
