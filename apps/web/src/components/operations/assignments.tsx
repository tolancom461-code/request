import { useState } from "react";
import { queueTask, type Work } from "../../workspace-store";
import { taskPath } from "../../sync-contract";
import { date, Loading, Modal, post, root, useRead, useText, useWork, type Props } from "./core";
import "./assignments.css";

type Mark = { status: string; note?: string; actedAt: string; receivedAt: string; offsetMinutes: number };
type Trip = {
  agent: string;
  suspect: boolean;
  visits: { supplier: string; first: string; last: string; count: number; gapSeconds: number | null }[];
};
type Report = Mark & { conflict: boolean; agent: string; number: string; name: string };
function useLabels() {
  const { t } = useText();
  return {
    purchased: t("تم الشراء", "Purchased", "خرید لیا"),
    pending: t("معلّق", "Pending", "زیر التوا"),
    unavailable: t("غير متوفر", "Unavailable", "دستیاب نہیں"),
    deferred: t("مؤجل", "Deferred", "ملتوی"),
  } as Record<string, string>;
}
function FollowUp({ board }: { board: Board }) {
  const { t } = useText(),
    labels = useLabels();
  const shares = board.sheets.flatMap(s => s.lines.flatMap(l => l.shares));
  const count = shares.filter(s => s.event?.status === "purchased").length;
  const conflicts = board.events?.filter(e => e.conflict) ?? [];
  const time = (s: string) => new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Riyadh" });
  const duration = (n: number) =>
    [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(v => String(v).padStart(2, "0")).join(":");
  return (
    <section className="sp-progress">
      <strong>
        {t("حصص تم تأكيد شرائها", "Confirmed shares", "تصدیق شدہ حصے")}{" "}
        <bdi>
          {count} / {shares.length}
        </bdi>{" "}
        {shares.length ? " · " + Math.round((count * 100) / shares.length) + "%" : ""}
      </strong>
      <progress value={count} max={shares.length || 1} />
      <small>
        {t("بانتظار تأكيد الشراء", "Awaiting purchase", "تصدیق باقی")} {shares.length - count} ·{" "}
        {t("دون تأشير", "Unmarked", "بغیر نشان")} {shares.filter(h => !h.event).length}
      </small>
      {!!conflicts.length && (
        <div role="alert" className="notice warn">
          {t("تعارضات تأشير لم تُحتسب", "Conflicting marks excluded", "متنازع نشانات شامل نہیں")} (
          {conflicts.length})
          {conflicts.map((e, i) => (
            <div key={i}>
              {e.agent} · {e.number} · {e.name} · {labels[e.status]} · {time(e.actedAt)}
            </div>
          ))}
        </div>
      )}
      {!!board.events?.length && (
        <details>
          <summary>
            {t("توقيت المندوبين وسجل التأشير", "Agent timing and activity", "اوقات اور ریکارڈ")}
          </summary>
          <small>
            {t(
              "بتوقيت الرياض. الفواصل بين التأكيدات تشمل الانتظار والتحميل.",
              "Riyadh time. Gaps include waiting and loading.",
              "ریاض کا وقت، وقفے میں انتظار اور لوڈنگ شامل ہیں۔"
            )}
          </small>
          {board.trips.map(trip => (
            <section key={trip.agent}>
              <h4>{trip.agent}</h4>
              {trip.suspect && (
                <p role="alert">
                  {t(
                    "توقيت غير موثوق أو أجهزة متعددة. راجع السجل.",
                    "Clock or device mismatch. Review log.",
                    "وقت یا آلات کی جانچ کریں۔"
                  )}
                </p>
              )}
              {trip.visits.map((v, i) => (
                <div key={i}>
                  <b>{v.supplier}</b> ·{" "}
                  <bdi>
                    {time(v.first)}
                    {v.count > 1 ? " – " + time(v.last) : ""}
                  </bdi>
                  {!trip.suspect && v.count > 1 && (
                    <>
                      {" "}
                      · {t("المدة", "Duration", "مدت")}{" "}
                      <bdi>{duration(Math.floor((Date.parse(v.last) - Date.parse(v.first)) / 1000))}</bdi>
                    </>
                  )}
                  {v.gapSeconds !== null && (
                    <>
                      {" "}
                      · {t("الفاصل التالي", "Next gap", "اگلا وقفہ")} <bdi>{duration(v.gapSeconds)}</bdi>
                    </>
                  )}
                </div>
              ))}
            </section>
          ))}
          {board.events.map((e, i) => (
            <p key={i}>
              {e.agent} · {e.number} · {e.name} · {labels[e.status]} {e.note}{" "}
              {e.conflict && t("(تعارض)", "(Conflict)", "(تنازع)")}
              <small>
                {t("الجهاز", "Device", "آلہ")} <bdi>{time(e.actedAt)}</bdi> ·{" "}
                {t("وصول الخادم", "Received", "موصول")} <bdi>{time(e.receivedAt)}</bdi>
              </small>
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
type Agent = { id: string; username: string };
type Line = {
  lineKey: string;
  name: string;
  sku: string;
  unit: string;
  quantity: string;
  request: string;
  branch: string;
  supplier: string;
  free: string;
  shares: { agent: Agent; quantity: string; event?: Mark }[];
};
type Sheet = { id: string; number: string; blocked: number; lines: Line[] };
type Change = {
  number: string;
  request: string;
  quantity: string;
  name: string;
  unit: string;
  source?: Agent;
};
type Board = {
  trips: Trip[];
  events: Report[];
  revision: number;
  agents: Agent[];
  sheets: Sheet[];
  history: {
    occurredAt: string;
    actorUser?: Agent;
    afterData: { revision: number; agent: Agent; changes: Change[]; reason?: string };
  }[];
};
type Edit = { sheet: Sheet; line: Line; source?: Agent; max: string };
type Part = { sheetId: string; lineKey: string; quantity: string };
const confirmed = (line: Line, agent?: Agent) =>
  line.shares.some(s => s.agent.id === agent?.id && s.event?.status === "purchased");
const remaining = (sheet: Sheet, agent?: Agent) =>
  sheet.lines
    .filter(l => l.free !== "0" && !confirmed(l, agent))
    .map(l => ({ sheetId: sheet.id, lineKey: l.lineKey, quantity: l.free }));
const micros = (v: string) => BigInt(v.split(".")[0] + (v.split(".")[1] ?? "").padEnd(6, "0"));
const path = root + "assignments";
export function Dispatch({ runId, live, close }: { runId: string; live: boolean; close: () => void }) {
  const { t } = useText(),
    w = useWork(false),
    labels = useLabels();
  const { value: b, failed } = useRead<Board>(path + "?runId=" + runId, w.revision);
  const [chosen, choose] = useState(""),
    [edit, setEdit] = useState<Edit>(),
    [amount, setAmount] = useState(""),
    [reason, explain] = useState("");
  const agent =
    b?.agents.find(a => a.id === chosen) ?? (!chosen && b?.agents.length === 1 ? b.agents[0] : undefined);
  const blocked = !live || w.busy || !agent;
  const parts = b?.sheets.flatMap(s => remaining(s, agent)) ?? [];
  const unavailable = edit
    ? confirmed(edit.line, agent)
    : b?.sheets.some(s => s.lines.some(l => l.free !== "0" && confirmed(l, agent)));
  const start = (e: Edit) => {
    setEdit(e);
    setAmount(e.max);
    explain("");
  };
  function assign(rows: Part[], source?: Agent) {
    if (!b || blocked || !rows.length) return;
    const input = {
      runId,
      operationId: crypto.randomUUID(),
      revision: b.revision,
      agentId: agent!.id,
      parts: rows,
      ...(source ? { fromAgentId: source.id, reason: reason.trim() } : {}),
    };
    void w.run(
      async () => {
        try {
          await post(path, input);
        } finally {
          setEdit(undefined);
          w.refresh();
        }
      },
      t("تم حفظ التكليف", "Assignment saved", "کام محفوظ ہو گیا")
    );
  }
  const valid =
    edit &&
    !unavailable &&
    /^\d{1,18}(\.\d{1,6})?$/.test(amount) &&
    micros(amount) > 0n &&
    micros(amount) <= micros(edit.max) &&
    (!edit.source || (edit.source.id !== agent?.id && reason.trim().length > 0));
  const move = t("نقل", "Transfer", "منتقل");
  const assignLabel = t("إسناد", "Assign", "تفویض");
  return (
    <Modal
      wide
      close={() => {
        if (!w.busy) close();
      }}
      title={t("توزيع قوائم الدفعة", "Assign batch sheets", "بیچ کی تقسیم")}
    >
      {w.notice}
      {!live && <p role="alert">{t("الاتصال مطلوب", "Connection required", "انٹرنیٹ درکار ہے")}</p>}
      {!b ? (
        <Loading failed={failed} retry={w.refresh} />
      ) : (
        <div className="sp-dispatch">
          {!edit && <FollowUp board={b} />}
          <div className="sp-pick">
            <label>
              {t("المندوب المستلم", "Receiving agent", "وصول کنندہ")}{" "}
              <select value={agent?.id ?? ""} onChange={e => choose(e.target.value)} disabled={w.busy}>
                <option value="">{t("اختر المندوب", "Select agent", "منتخب کریں")}</option>
                {b.agents.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.username}
                  </option>
                ))}
              </select>
            </label>
            {unavailable && (
              <strong role="alert">
                {t(
                  "استُبعدت السطور التي أكد هذا المندوب شراءها. اختر لها مندوبًا آخر.",
                  "Already confirmed lines excluded. Select a different agent for them.",
                  "تصدیق شدہ سطریں خارج ہیں۔ دوسرا نمائندہ منتخب کریں۔"
                )}
              </strong>
            )}
            {!b.agents.length && (
              <strong>{t("لا يوجد مندوب نشط", "No active agents", "کوئی فعال نمائندہ نہیں")}</strong>
            )}
            {!edit && (
              <button className="btn" disabled={blocked || !parts.length} onClick={() => assign(parts)}>
                {t("إسناد المتبقي لكل قوائم الدفعة", "Assign remaining batch", "باقی بیچ تفویض کریں")} (
                {parts.length})
              </button>
            )}
            <button
              className="link"
              disabled={w.busy}
              onClick={() => {
                setEdit(undefined);
                w.refresh();
              }}
            >
              {t("تحديث", "Refresh", "تازہ کریں")}
            </button>
          </div>
          {edit ? (
            <form
              onSubmit={e => {
                e.preventDefault();
                if (valid)
                  assign(
                    [{ sheetId: edit.sheet.id, lineKey: edit.line.lineKey, quantity: amount }],
                    edit.source
                  );
              }}
            >
              <h3>
                {edit.line.name} · {edit.line.branch} · {edit.sheet.number}
              </h3>
              <p>
                {edit.source?.username ?? t("غير مسند", "Unassigned", "غیر تفویض شدہ")} · {edit.max}{" "}
                {edit.line.unit}
              </p>
              <label>
                {t("الكمية", "Quantity", "مقدار")}{" "}
                <input
                  autoFocus
                  inputMode="decimal"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                />
              </label>
              {edit.source && (
                <label>
                  {t("سبب النقل", "Transfer reason", "منتقلی کی وجہ")}{" "}
                  <input required maxLength={500} value={reason} onChange={e => explain(e.target.value)} />
                </label>
              )}
              {edit.source && edit.source.id === agent?.id && (
                <p>{t("اختر مندوبًا آخر", "Select a different agent", "دوسرا نمائندہ منتخب کریں")}</p>
              )}
              <button className="btn" disabled={blocked || !valid}>
                {edit.source ? move : assignLabel} {agent?.username}
              </button>
              <button type="button" disabled={w.busy} className="link" onClick={() => setEdit(undefined)}>
                {t("إلغاء", "Cancel", "منسوخ")}
              </button>
            </form>
          ) : (
            <>
              {b.sheets.map(s => (
                <section key={s.id}>
                  <div className="between wrap">
                    <h3>
                      {s.number} · {s.lines[0]?.supplier}
                    </h3>
                    <button
                      className="btn soft"
                      disabled={blocked || !remaining(s, agent).length}
                      onClick={() => assign(remaining(s, agent))}
                    >
                      {t("إسناد باقي القائمة", "Assign remaining sheet", "باقی فہرست تفویض کریں")}
                    </button>
                  </div>
                  {!!s.blocked && (
                    <p role="alert">
                      {t("سطور غير قابلة للربط", "Unresolved lines", "نامکمل روابط")} · {s.blocked}
                    </p>
                  )}
                  {s.lines.map(l => (
                    <div key={l.lineKey} className="sp-row">
                      <div>
                        <strong>
                          {l.name} · {l.quantity} {l.unit}
                        </strong>
                        <small>
                          {l.sku} · {l.branch} · {l.request}
                        </small>
                      </div>
                      <div>
                        {l.shares.map(h => (
                          <button
                            className="link"
                            key={h.agent.id}
                            disabled={w.busy || h.event?.status === "purchased"}
                            onClick={() => start({ sheet: s, line: l, source: h.agent, max: h.quantity })}
                          >
                            {h.agent.username} · {h.quantity} ·{" "}
                            {h.event ? labels[h.event.status] : t("دون تأشير", "Unmarked", "بغیر نشان")}{" "}
                            {h.event?.status !== "purchased" && " · " + move}
                            {h.event?.note && <small>{h.event.note}</small>}
                          </button>
                        ))}
                      </div>
                      <button
                        className="btn soft"
                        disabled={w.busy || l.free === "0"}
                        onClick={() => start({ sheet: s, line: l, max: l.free })}
                      >
                        {t("المتبقي", "Remaining", "باقی")} {l.free} · {assignLabel}
                      </button>
                    </div>
                  ))}
                </section>
              ))}
              <details>
                <summary>
                  {t("سجل التكليف والنقل", "Assignment history", "تفویض کی تاریخ")} ({b.history.length})
                </summary>
                {b.history.map(({ afterData: a, actorUser, occurredAt }) => (
                  <div key={a.revision}>
                    <strong>
                      #{a.revision} · {date(occurredAt, true)} · {actorUser?.username}
                    </strong>
                    {a.changes.map((c, i) => (
                      <p key={i}>
                        {c.number} · {c.request} · {c.name} · {c.quantity} {c.unit} ·{" "}
                        <bdi dir="ltr">
                          {c.source?.username} → {a.agent.username}
                        </bdi>
                      </p>
                    ))}
                    {a.reason}
                  </div>
                ))}
              </details>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

type Task = {
  id: string;
  runId: string;
  version: number;
  number: string;
  supplierId: string;
  supplier: string;
  name: string;
  sku: string;
  quantity: string;
  unit: string;
  event?: Mark;
};
function TaskCard({
  row,
  scope,
  queued,
  canMark,
}: {
  row: Task;
  scope: string;
  queued?: Work;
  canMark: boolean;
}) {
  const { t } = useText(),
    labels = useLabels();
  const [other, setOther] = useState(""),
    [note, setNote] = useState(""),
    [busy, save] = useState(false),
    [error, warn] = useState(false);
  const state = queued ? String(queued.body.status) : row.event?.status;
  async function mark(status: string) {
    if (queued || busy || !canMark) return;
    save(true);
    warn(false);
    try {
      await queueTask(scope, row, status, note, row.number + " · " + row.name + " · " + labels[status]);
      setOther("");
      setNote("");
    } catch {
      warn(true);
    } finally {
      save(false);
    }
  }
  return (
    <div className="sp-task">
      <div>
        <strong>{row.name}</strong>
        <small>
          {row.sku} · {row.number}
        </small>
      </div>
      <b>
        {row.quantity} {row.unit}
      </b>
      <div className="sp-actions">
        {state && (
          <strong role="status">
            {labels[state]} ·{" "}
            {queued
              ? queued.problem
                ? t("تحتاج مراجعة", "Review required", "جائزہ درکار")
                : t("بانتظار المزامنة", "Pending sync", "ہم وقت سازی باقی")
              : t("تمت المزامنة", "Synced", "محفوظ")}
          </strong>
        )}
        {row.event?.note && !queued && <small>{row.event.note}</small>}
        {error && (
          <small role="alert">
            {t(
              "تعذر الحفظ. راجع الجلسة ومساحة الجهاز.",
              "Not saved. Check session and storage.",
              "سیشن اور جگہ کی جانچ کریں۔"
            )}
          </small>
        )}
        {canMark &&
          !queued &&
          state !== "purchased" &&
          (!other ? (
            <>
              <button className="btn" disabled={busy} onClick={() => void mark("purchased")}>
                {labels.purchased}
              </button>
              <button className="link" disabled={busy} onClick={() => setOther("pending")}>
                {t("حالة أخرى", "Other status", "دوسری حالت")}
              </button>
            </>
          ) : (
            <form
              onSubmit={e => {
                e.preventDefault();
                if (note.trim()) void mark(other);
              }}
            >
              <select
                aria-label={t("الحالة", "Status", "حالت")}
                value={other}
                onChange={e => setOther(e.target.value)}
              >
                {["pending", "unavailable", "deferred"].map(k => (
                  <option key={k} value={k}>
                    {labels[k]}
                  </option>
                ))}
              </select>
              <label>
                {t("ملاحظة", "Note", "نوٹ")}
                <input required value={note} maxLength={500} onChange={e => setNote(e.target.value)} />
              </label>
              <button className="btn" disabled={busy || !note.trim()}>
                {t("حفظ", "Save", "محفوظ")}
              </button>
              <button className="link" type="button" disabled={busy} onClick={() => setOther("")}>
                {t("إلغاء", "Cancel", "منسوخ")}
              </button>
            </form>
          ))}
      </div>
    </div>
  );
}
export function PurchasingPage(p: Props & { invoices: boolean; work?: Work[] }) {
  const { t } = useText();
  const [reload, set] = useState(0);
  const queued = p.work?.filter(w => w.scope === p.scope && w.path === taskPath) ?? [];
  const { value, failed } = useRead<Task[] | { entryEnabled: false }>(
    root + (p.invoices ? "invoice-workspace" : "my-assignments"),
    p.refresh + reload
  );
  const retry = () => set(n => n + 1);
  const groups = new Map<string, Task[]>();
  if (Array.isArray(value))
    for (const row of value) {
      const key = row.runId + ":" + row.supplierId;
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
  return (
    <div className="rom-ops area">
      <div className="card sp-dispatch">
        {!p.invoices && !p.live && (
          <div className="notice">
            {t("دون اتصال · مهام محفوظة على هذا الجهاز", "Offline · Saved tasks", "آف لائن · محفوظ کام")}
          </div>
        )}
        {queued
          .filter(w => w.problem)
          .map(w => (
            <div role="alert" className="notice warn" key={w.key}>
              {w.label} ·{" "}
              {w.problem === 409
                ? t(
                    "تغيّرت الحصة. راجع المستودع، لم يُحتسب التأشير.",
                    "Assignment changed. Mark not counted. Contact warehouse.",
                    "کام تبدیل ہوا۔ گودام سے رابطہ کریں۔"
                  )
                : t("تحتاج مراجعة", "Review required", "جائزہ درکار")}
            </div>
          ))}
        {!value ? (
          <Loading failed={failed} retry={retry} />
        ) : p.invoices ? (
          <p>
            {t(
              "حساب مدخل البيانات جاهز. إدخال الفواتير غير متاح بعد.",
              "Invoice entry is not yet available.",
              "انوائس کا اندراج ابھی دستیاب نہیں۔"
            )}
          </p>
        ) : (
          <>
            <button className="btn soft" onClick={retry}>
              {t("تحديث", "Refresh", "تازہ کریں")}
            </button>
            {!groups.size && <p>{t("لا توجد تكليفات حاليًا", "No assignments", "کوئی کام نہیں")}</p>}
            {[...groups].map(([key, rows]) => (
              <section key={key}>
                <h3>
                  {rows[0].supplier} · {rows[0].number}
                </h3>
                {rows.map(row => (
                  <TaskCard
                    key={row.id + ":" + row.version}
                    row={row}
                    scope={p.scope}
                    queued={queued.find(w => w.body.assignmentId === row.id)}
                    canMark={p.permissions.includes("purchase.confirm")}
                  />
                ))}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
