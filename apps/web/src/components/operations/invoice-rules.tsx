import { lazy, Suspense, useState } from "react";
import { Modal, useText } from "./core";
import { get, send, type MapRow } from "./invoice-api";
import "./invoices.css";

const Editor = lazy(async()=>({ default: (await import("./invoice-memory")).MemoryEditor }));
const Preview = lazy(async () => ({ default: (await import("./invoices")).Original }));
export function RuleInbox({memory=false,onChanged}:{memory?:boolean;onChanged?:()=>void} = {}) {
  const [editing,edit]=useState<MapRow>();
  const [preview,showPreview]=useState<string>();
  const { t } = useText(),
    [kind, changeKind] = useState("item"),
    [filter, changeFilter] = useState("pending"),
    [page, go] = useState(1),
    [rows, set] = useState<MapRow[] | null>(null),
    [error, fail] = useState(false),
    [busy, lock] = useState(false);
  async function load(nextKind = kind, nextFilter = filter, nextPage = page, row?: MapRow, status?: string) {
    showPreview(undefined);
    lock(true);
    fail(false);
    try {
      if (row) {
        await send("/rules/" + row.id, { status, kind });
        window.dispatchEvent(new Event("rom-memory-refresh"));
        onChanged?.();
        set([]);
        if (rows?.length === 1 && nextPage > 1) nextPage--;
      }
      const result = await get<MapRow[]>(`/rules?kind=${nextKind}&status=${nextFilter}&page=${nextPage}`);
      changeKind(nextKind);
      changeFilter(nextFilter);
      go(nextPage);
      set(result);
    } catch {
      fail(true);
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <button className="link" disabled={busy} onClick={() => load("item", "pending", 1)}>
        {memory?t("المقترحات وسجل القواعد","Proposals and rules","تجاویز اور قواعد"):t("قواعد الفواتير", "Invoice rules", "انوائس قواعد")}
      </button>
      {!rows && error && <span role="alert">{t("تعذر التحديث", "Update failed", "ناکام")}</span>}
      {editing && <Modal wide title={t("مراجعة المقترح","Review proposal","تجویز کا جائزہ")} close={()=>edit(undefined)}><Suspense fallback={<progress/>}><Editor proposal={editing.id} row={{supplier:editing.supplier.supplierName,
          supplierId:editing.supplierId,name:editing.source.name,state:filter,refs:[{invoiceId:editing.invoiceId,version:editing.version,
          number:editing.invoice.number,position:editing.position,date:editing.effective.slice(0,10)}]}}
          onClose={changed=>{edit(undefined);if(changed){onChanged?.();void load()}}}/></Suspense></Modal>}
      {rows && !editing && (
        <Modal title={t("قواعد الفواتير", "Invoice rules", "انوائس قواعد")} close={() => !busy && set(null)}>
          <div className="iv-flex">
            <select
              value={kind}
              disabled={busy}
              aria-label={t("النوع", "Type", "قسم")}
              onChange={e => load(e.target.value, filter, 1)}
            >
              <option value="item">{t("الأصناف والوحدات", "Items and units", "اشیاء اور اکائیاں")}</option>
              <option value="supplier">{t("أسماء الموردين", "Supplier names", "سپلائر کے نام")}</option>
            </select>
            <select
              value={filter}
              disabled={busy}
              aria-label={t("الحالة", "Status", "حالت")}
              onChange={e => load(kind, e.target.value, 1)}
            >
              <option value="pending">{t("بانتظار المراجعة", "Pending", "زیر جائزہ")}</option>
              <option value="deferred">{t("مؤجلة","Deferred","ملتوی")}</option>
              <option value="approved">{t("معتمدة", "Approved", "منظور")}</option>
              <option value="rejected">{t("مرفوضة", "Rejected", "مسترد")}</option>
              <option value="withdrawn">{t("مسحوبة", "Withdrawn", "واپس لی گئی")}</option>
            </select>
          </div>
          {error && (
            <p role="alert">
              {t(
                "تعذر التحديث. تحقق من الهوية والقواعد المعتمدة ثم حدّث القائمة.",
                "Check identity and active rules, then refresh.",
                "شناخت اور قواعد دیکھیں۔"
              )}
            </p>
          )}
          {!busy && !error && !rows.length && t("لا توجد قواعد", "No rules", "کوئی قاعدہ نہیں")}
          {rows.slice(0, 15).map(r => (
            <section className="iv-rule" key={r.id}>
              <strong>
                {r.supplier.supplierName} · {r.invoice.number} · v{r.version} {r.position && "#" + r.position}
                {r.source.learnedOnReview && t(" · تعلّم تلقائي عند المراجعة", " · Learned on review", " · جائزے پر خودکار یادداشت")}
              </strong>
              {kind === "supplier" ? (
                <p>
                  {t("الفاتورة", "Invoice", "انوائس")} ·{" "}
                  {[r.source.supplier, r.source.supplierCode, r.source.taxNumber].filter(Boolean).join(" · ")}
                  <br />
                  ROM ·{" "}
                  {[r.supplier.supplierName, r.supplier.supplierCode, r.supplier.taxNumber]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ) : (
                <p>
                  {[
                    r.source.name,
                    r.source.brand,
                    r.source.pack,
                    r.source.barcode,
                    r.source.code,
                    r.source.unit,
                  ]
                    .filter(Boolean)
                    .join(" · ")}{" "}
                  ← {r.item.nameAr} ({r.item.sku}) × {r.factor} {r.baseUnit.nameAr}
                  {r.source.previousRule && (
                    <><br />{t("الربط السابق", "Previous match", "سابقہ ربط")} · {r.source.previousRule.invoice}
                    {" · v"}{r.source.previousRule.version} · {r.source.previousRule.name} × {r.source.previousRule.factor}
                    {" "}{r.source.previousRule.base} · {r.source.previousRule.effective}</>
                  )}
                  {r.source.history && (
                    <>
                      <br />
                      {r.source.history} · #{r.source.historyPositions.join(", ")} · {r.source.historyNote}
                    </>
                  )}
                </p>
              )}
              {r.effective.slice(0, 10)}{" "}
              {(filter === "pending" || filter === "deferred") && (
                <>
                  {kind==="supplier" && !!r.invoice.files?.length && <>
                    <button disabled={busy} aria-expanded={preview===r.id}
                      onClick={()=>showPreview(preview===r.id ? undefined : r.id)}>
                      {t("صورة الفاتورة","View invoice","انوائس کی تصویر")}
                    </button>
                    {preview===r.id && <Suspense fallback={<progress/>}>
                      <Preview files={r.invoice.files} filePath="/memory/file/"/>
                    </Suspense>}
                  </>}
                  {kind==="item" && <button disabled={busy} onClick={()=>edit(r)}>{t("معاينة وتعديل","Preview and edit","ترمیم")}</button>}
                  {filter==="pending" && <button disabled={busy} onClick={()=>load(kind,filter,page,r,"deferred")}>{t("تأجيل","Defer","ملتوی")}</button>}
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => load(kind, filter, page, r, "approved")}
                  >
                    {t("اعتماد القاعدة", "Approve rule", "منظور")}
                  </button>{" "}
                  <button disabled={busy} onClick={() => load(kind, filter, page, r, "rejected")}>
                    {t("رفض", "Reject", "رد")}
                  </button>
                </>
              )}
              {filter === "approved" && (
                <button disabled={busy} onClick={() => load(kind, filter, page, r, "withdrawn")}>
                  {t("سحب الاعتماد", "Withdraw approval", "منظوری واپس لیں")}
                </button>
              )}
            </section>
          ))}
          <div className="iv-flex">
            <button disabled={busy || page === 1} onClick={() => load(kind, filter, page - 1)}>
              {t("السابق", "Previous", "پچھلا")}
            </button>
            <button disabled={busy} onClick={() => load()}>
              {t("تحديث", "Refresh", "تازہ کریں")}
            </button>
            <button disabled={busy || rows.length <= 15} onClick={() => load(kind, filter, page + 1)}>
              {t("التالي", "Next", "اگلا")}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
