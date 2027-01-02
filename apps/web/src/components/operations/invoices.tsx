import { InvoiceSplit, type Distribution } from "./invoice-split";
import { LibraryPhoto } from "../catalog-image";
import { useState, useEffect, useRef } from "react";
import { workspaceFetch } from "../../workspace-store";
import { retryAfter } from "../../photo-cache";
import { Modal, useText } from "./core";
import { endpoint, get, send, type MapRow } from "./invoice-api";
import "./invoices.css";

function useLabels() {
  const { t } = useText();
  const labels: Record<string, string> = {
    pageMismatch: t(
      "ترتيب الصفحات أو عددها أو رقم الفاتورة غير متطابق",
      "Check page order, count and reference",
      "صفحات یا نمبر میں فرق"
    ),
    pageUnknown: t("تأكد من اكتمال الصفحات", "Verify all pages", "تمام صفحات کی تصدیق کریں"),
    returnLine: t("مرتجع يحتاج مراجعة مستقلة", "Review return separately", "واپسی کا الگ جائزہ"),
    priceBasis: t("سعر الوحدة بالنسبة لخصم البند", "Unit price basis", "رعایت اور قیمت"),
    freeReview: t("أكّد الكمية المجانية", "Confirm free units", "مفت مقدار کی تصدیق"),
    freeConflict: t("تعارض في البند المجاني", "Free line mismatch", "مفت شے میں فرق"),
    deliveryMismatch: t(
      "الكمية المستلمة تختلف عن المفوتر مع المجاني",
      "Delivered quantity differs from billed plus free units",
      "وصول شدہ مقدار میں فرق"
    ),
    weightMismatch: t("الوزن الصافي يتجاوز الإجمالي", "Net weight exceeds gross", "خالص وزن زیادہ ہے"),
    discountBasis: t("أساس خصم الفاتورة", "Invoice discount basis", "رعایت کی بنیاد"),
    lineTotalsBasis: t("مبالغ البنود المطبوعة", "Printed line amounts", "درج رقوم"),
    subtotalBeforeDiscount: t("المجموع قبل الخصم", "Subtotal before discount", "رعایت سے پہلے"),
    lineDiscountTotal: t("مجموع خصومات البنود", "Sum of line discounts", "کل اشیاء کی رعایت"),
    invoiceDiscountPercent: t("خصم الفاتورة %", "Invoice discount %", "بل کی رعایت %"),
    deliveryCharge: t("راجع النقل وضريبته", "Check freight and tax", "ترسیل اور ٹیکس دیکھیں"),
    paymentMismatch: t(
      "المدفوع والمتبقي لا يطابقان الإجمالي",
      "Payment and balance mismatch",
      "ادائیگی اور بقایا میں فرق"
    ),
    currencyTotals: t("الإجمالي لكل عملة", "Totals by currency", "فی کرنسی کل"),
    exchangeRate: t("سعر الصرف المطبوع", "Printed exchange rate", "شرح تبادلہ"),
    deliveryNet: t("النقل قبل الضريبة", "Freight excluding tax", "کرایہ بغیر ٹیکس"),
    deliveryTax: t("ضريبة النقل", "Freight tax", "کرایہ ٹیکس"),
    rounding: t("فرق التقريب", "Rounding", "گولائی کا فرق"),
    paid: t("المدفوع", "Paid", "ادا شدہ"),
    balanceDue: t("المتبقي", "Balance due", "بقایا"),
    orderedQuantity: t("الكمية المطلوبة", "Ordered", "مطلوبہ مقدار"),
    deliveredQuantity: t("المستلم شامل المجاني", "Delivered including free units", "مفت سمیت وصولی"),
    freeQuantity: t("المجاني الإضافي", "Extra free units", "اضافی مفت مقدار"),
    listPrice: t("سعر القائمة", "List price", "فہرست قیمت"),
    discountPercent: t("خصم البند %", "Line discount %", "رعایت %"),
    freeLabel: t("عبارة المجانية المطبوعة", "Printed free label", "مفت کا متن"),
    lineType: t("نوع البند", "Line type", "قسم"),
    grossWeight: t("الوزن الإجمالي", "Gross weight", "کل وزن"),
    netWeight: t("الوزن الصافي", "Net weight", "خالص وزن"),
    weightUnit: t("وحدة الوزن", "Weight unit", "وزن کی اکائی"),
    printedPageNumber: t("رقم الصفحة المطبوع", "Printed page", "صفحہ نمبر"),
    printedTotalPages: t("عدد الصفحات المطبوع", "Printed page count", "کل صفحات"),
    invoiceNumber: t("رقم الفاتورة على الصفحة", "Page invoice number", "صفحے پر بل نمبر"),
    received: t("الوارد", "Inbox", "موصول"),
    sample: t("عينة قياس", "Evaluation sample", "جانچ کا نمونہ"),
    queued: t("جارٍ التحليل", "Reading", "تجزیہ"),
    failed: t("تعذر التحليل", "Failed", "ناکام"),
    invalid_length: t(
      "توقف الرد قبل نهاية الفاتورة. راجع الصفحات واستكمل JSON من الأصل.",
      "Response truncated. Check pages and complete the JSON from the original.",
      "جواب نامکمل ہے۔ اصل صفحات سے JSON مکمل کریں۔"
    ),
    invalid_json: t("تعذرت قراءة صيغة JSON", "Malformed JSON", "JSON کی ساخت درست نہیں"),
    invalid_schema: t(
      "حقول القراءة لا تطابق قالب الفاتورة",
      "Unexpected invoice fields or values",
      "بل کے خانے سانچے کے مطابق نہیں"
    ),
    invalid_page: t(
      "ترقيم الصفحات في الرد لا يطابق الملفات",
      "Response pages do not match files",
      "صفحات فائلوں سے مطابقت نہیں رکھتے"
    ),
    invalid_identity: t(
      "لم تُقرأ أسماء أصناف أو أكواد أو باركود",
      "No readable item names or codes",
      "اشیاء کے نام یا کوڈ نہیں ملے"
    ),
    invalid: t(
      "تعذر التحقق من نتيجة القراءة",
      "Could not validate the response",
      "نتیجے کی تصدیق نہیں ہو سکی"
    ),
    draft: t("مسودات", "Drafts", "مسودے"),
    attention: t("تحتاج مراجعة", "Check", "جائزہ"),
    duplicate: t("اشتباه تكرار", "Duplicates", "نقل"),
    approved: t("معتمدة","Approved","منظور شدہ"),
    cancelled: t("ملغاة","Cancelled","منسوخ شدہ"),
    reviewed: t("تمت المراجعة", "Reviewed", "مکمل"),
    purchases: t("مسودات الشراء", "Purchase drafts", "خریداری کے مسودے"),
    supplier: t("اسم المورد بالأصل", "Supplier", "سپلائر"),
    supplierCode: t("رمز المورد", "Supplier code", "کوڈ"),
    taxNumber: t("الرقم الضريبي للمورد", "Supplier VAT ID", "سپلائر کا ٹیکس نمبر"),
    reference: t("رقم الفاتورة", "Reference", "نمبر"),
    date: t("التاريخ", "Date", "تاریخ"),
    deliveryDate: t("تاريخ التوريد", "Delivery date", "فراہمی"),
    currency: t("العملة", "Currency", "کرنسی"),
    payment: t("الدفع", "Payment", "ادائیگی"),
    name: t("اسم الصنف بالأصل", "Source name", "اصل نام"),
    code: t("الكود", "Code", "کوڈ"),
    barcode: t("الباركود", "Barcode", "بارکوڈ"),
    brand: t("الماركة", "Brand", "برانڈ"),
    pack: t("العبوة", "Pack", "پیک"),
    unit: t("الوحدة", "Unit", "اکائی"),
    quantity: t("الكمية", "Quantity", "مقدار"),
    factor: t("معامل التحويل", "Factor", "تبدیلی"),
    price: t("سعر الوحدة", "Unit price", "قیمت"),
    taxRate: t("الضريبة %", "Tax %", "ٹیکس %"),
    discount: t("الخصم", "Discount", "رعایت"),
    net: t("الصافي", "Net", "خالص"),
    tax: t("الضريبة", "Tax", "ٹیکس"),
    total: t("الإجمالي", "Total", "کل"),
    reason: t("سبب الشراء المستقل", "Direct purchase reason", "وجہ"),
    page: t("الصفحة", "Page", "صفحہ"),
    conflict: t("تعارض أو عبوة تحتاج تدقيقًا", "Conflict or pack change", "تضاد"),
    missing: t("تعيين يدوي", "Manual match", "دستی"),
    memory: t("قاعدة معتمدة", "Approved rule", "منظور شدہ"),
    savedChoice: t("اختيار محفوظ بالمسودة", "Saved draft choice", "مسودے کا انتخاب"),
    similar: t("اقتراح بالاسم أو الكود", "Suggested match", "تجویز"),
    header: t("بيانات الفاتورة أو المورد", "Header or supplier", "تفصیلات"),
    supplierConflict: t("تعارض هوية المورد", "Supplier conflict", "سپلائر کا تضاد"),
    history: t("الإذن التاريخي", "Historical purchase", "سابقہ خریداری"),
    aliasConflict: t(
      "راجع اسم المورد والرقم الضريبي قبل اقتراح القاعدة",
      "Verify the supplier identity",
      "سپلائر کی شناخت دیکھیں"
    ),
    historyLines: t(
      "اختر لكل بند سطور إذن غير مكررة",
      "Select distinct purchase lines for each item",
      "ہر شے کے لیے الگ قطار منتخب کریں"
    ),
    historyExplain: t(
      "فسّر اختلاف الكمية أو الوحدة أو جمع السطور",
      "Explain the conversion or split",
      "تبدیلی کی وضاحت کریں"
    ),
    historyNote: t("تفسير الربط والتحويل", "Mapping and conversion note", "تبدیلی کی وجہ"),
    item: t("مطابقة الصنف", "Match item", "شے کا انتخاب"),
    amount: t("الكمية أو السعر أو الخصم", "Check quantity, price and discount", "رقم"),
    lineTotal: t("فرق في حساب السطر", "Line mismatch", "فرق"),
    priceQuantityMismatch: t("راجع الكمية وسعر الوحدة والصافي", "Check quantity, price and net", "مقدار، قیمت اور خالص رقم چیک کریں"),
    quantityCheck: t(
      "تحقق من الكمية. للبند مبلغ موجب وكمية صفرية أو غير مقروءة",
      "Check quantity against the positive line total",
      "مثبت رقم کی مقدار دیکھیں"
    ),
    discountColumn: t(
      "مبلغ الخصم يطابق صافي البند ويتعارض مع الفاتورة. راجع عمود الخصم في الصورة",
      "Discount repeats the net amount and conflicts with the invoice. Check the discount column.",
      "رعایت خالص رقم سے ملتی ہے، اصل کالم چیک کریں"
    ),
    confirm: t("تأكيد الربط", "Confirm match", "تصدیق"),
  };
  return { t, labels };
}
function Lookup({ kind, onPick }: { kind: string; onPick: (v: MapRow) => void }) {
  const { t } = useText(),
    [q, set] = useState(""),
    [rows, list] = useState<MapRow[]>([]),
    [error, fail] = useState(false);
  useEffect(() => {
    let active = true;
    list([]);
    fail(false);
    if (!q.trim()) return;
    const timer = setTimeout(
      () =>
        get<MapRow[]>("/lookup?kind=" + kind + "&q=" + encodeURIComponent(q))
          .then(v => {
            if (active) list(v);
          })
          .catch(() => {
            if (active) fail(true);
          }),
      300
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, kind]);
  const label =
    kind === "supplier"
      ? t("بحث عن مورد", "Find supplier", "سپلائر")
      : kind === "history"
        ? t(
            "رقم الإذن أو المرجع أو المورد أو التاريخ",
            "Purchase number, reference, supplier or date",
            "حوالہ، سپلائر یا تاریخ"
          )
        : t("بحث عن صنف روم", "Find item", "شے تلاش کریں");
  return (
    <div className="iv-find">
      <input aria-label={label} placeholder={label} value={q} onChange={e => set(e.target.value)} />
      {error && <small role="alert">{t("تعذر البحث", "Search failed", "ناکام")}</small>}
      {rows.map(x => (
        <div key={x.id || x.number}>
          <button
            onClick={() => {
              onPick(x);
              set("");
            }}
          >
            {x.supplierName || x.nameAr || x.supplier?.name} · {x.sku || x.number || x.supplierCode}{" "}
            {x.documentDate?.slice(0, 10)}
          </button>
          {x.lines && (
            <details>
              <summary>
                {x.lines.length} {t("بنود", "lines", "اشیاء")}
              </summary>
              {x.lines.map((l: MapRow) => (
                <p key={l.position}>
                  {l.sourceName} · {l.quantity} {l.sourceUnit} × {l.unitCost}
                </p>
              ))}
            </details>
          )}
        </div>
      ))}
    </div>
  );
}
export function Original({ files, line, filePath = "/file/" }: { files: MapRow[]; line?: MapRow; filePath?: string }) {
  const { t } = useText(),
    [index, pick] = useState(0),
    [url, set] = useState(""),
    [originalId, setOriginalId] = useState(""),
    [failed, fail] = useState(false),
    [zoom, size] = useState(100),
    [angle, turn] = useState(0);
  const file = files[index] || files[0],
    pdf = file.mime === "application/pdf";
  const preview=!pdf && file.mime!=="image/webp" && originalId!==file.id;
  const first = 1 + files.slice(0, index).reduce((n, f) => n + f.pages, 0),
    page = line?.page || 1;
  useEffect(() => {
    let n = 0;
    const i = files.findIndex(f => (n += f.pages) >= page);
    if (i >= 0) pick(i);
  }, [page, files]);
  useEffect(() => {
    let active = true,
      src = "";
    set("");
    fail(false);
    turn(0);
    size(100);
    const controller = new AbortController();
    let attempt = 0;
    const load = async () => {
      try {
        const r = await workspaceFetch(endpoint + filePath + file.id + (preview ? "?view=preview" : ""), {
          cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])
        });
        if (!active) return;
        if (preview && [404,410].includes(r.status)) return setOriginalId(file.id);
        if (r.status >= 500 || r.status === 408) throw Error();
        if (!r.ok) return fail(true);
        const blob = await r.blob();
        if (active) {
          src = URL.createObjectURL(blob);
          set(src);
          fail(false);
        }
      } catch {
        if (!active) return;
        if (attempt >= 3 || !navigator.onLine) fail(true);
        retryAfter(attempt++,controller.signal,load);
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [file.id,preview,filePath]);
  const box = line?.box;
  return (
    <section className="iv-source">
      <div className="iv-flex">
        <select
          aria-label={t("الأصل", "Original", "اصل")}
          value={index}
          onChange={e => pick(+e.target.value)}
        >
          {files.map((f, i) => (
            <option key={f.id} value={i}>
              {f.name} ({f.pages})
            </option>
          ))}
        </select>
        {!pdf && (
          <>
            <button onClick={() => size(Math.max(50, zoom - 25))}>−</button>
            {zoom}%<button onClick={() => size(Math.min(300, zoom + 25))}>+</button>
            <button aria-label={t("تدوير", "Rotate", "گھمائیں")} onClick={() => turn(angle + 90)}>
              ↻
            </button>
          </>
        )}
        {url && (
          <a href={pdf ? url : endpoint + filePath + file.id} download={file.name}>
            {t("حفظ الأصل", "Download", "اصل محفوظ کریں")}
          </a>
        )}
      </div>
      <div className="iv-scroll">
        {failed ? (
          t("تعذر عرض الأصل", "File unavailable", "فائل نہیں ملی")
        ) : !url ? (
          "…"
        ) : pdf ? (
          <iframe title={file.name} src={url + "#page=" + Math.max(1, page - first + 1)} />
        ) : (
          <div style={{ position: "relative", width: zoom + "%", transform: "rotate(" + angle + "deg)" }}>
            <img key={url} alt={file.name} src={url} onError={()=>preview ? setOriginalId(file.id) : fail(true)} />
            {page === first && box && (
              <div
                className="iv-box"
                style={{
                  left: box[0] * 100 + "%",
                  top: box[1] * 100 + "%",
                  width: box[2] * 100 + "%",
                  height: box[3] * 100 + "%",
                }}
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
}
type PostingAction = "approve" | "cancel" | "correct";
function PurchaseDecision({doc,disabled,submit}:{
  doc:MapRow;disabled:boolean;submit:(action:PostingAction,reason:string,distribution?:Distribution)=>void;
}){
  const {t}=useLabels();
  const [choice,choose]=useState<PostingAction>(),[reason,explain]=useState("");
  const d=doc.purchaseDraft.snapshot;
  const approved=doc.status==="approved", pending=doc.status==="reviewed";
  const by=doc.versions[0];
  const titles={
    approve:t("اعتماد الفاتورة","Approve invoice","انوائس منظور کریں"),
    cancel:t("إلغاء الاعتماد","Cancel approval","منظوری منسوخ کریں"),
    correct:t("فتح للتصحيح","Open correction","تصحیح کریں"),
  };
  return <section className="iv-card iv-posting">
    {!pending&&<p><b>{approved?t("اعتمدها","Approved by","منظور کنندہ"):t("ألغى اعتمادها","Cancelled by","منسوخ کنندہ")}</b>
      {" "}<bdi>{by.actor?.username} · {new Date(by.createdAt).toLocaleString()}</bdi> {doc.draft?.posting?.reason}</p>}
    {!choice?<div className="iv-flex">
      {pending&&<button disabled={disabled} className="primary" onClick={()=>choose("approve")}>{titles.approve}</button>}
      {approved&&<button disabled={disabled} className="iv-reverse" onClick={()=>choose("cancel")}>{titles.cancel}</button>}
      <button disabled={disabled} onClick={()=>choose("correct")}>{titles.correct}</button>
    </div>:<div role="group" aria-label={titles[choice]}>
      <strong>{titles[choice]} · {d.supplier} · <bdi>{d.reference} · {d.totals.total} {d.currency}</bdi></strong>
      <p>{choice==="approve"
        ?t("سيُحدّث روم أسعار الشراء من صافي البنود قبل الضريبة. لن تُسجّل حركة مخزون أو دفعة.","Updates purchase costs before tax. No stock or payment is recorded.","ٹیکس سے پہلے قیمتیں بدلیں گی، اسٹاک یا ادائیگی نہیں۔")
        :choice==="cancel"
          ?t("سيُستبعد أثر الفاتورة من الأسعار ويُحفظ سجل الاعتماد.","Prices will exclude this invoice. Its history is retained.","قیمتوں سے انوائس کا اثر ختم ہو گا، ریکارڈ محفوظ رہے گا۔")
          :doc.activePosting?t("تبقى الأسعار الحالية حتى اعتماد التصحيح. لا تغيّر المورد أو رقم الفاتورة.","Current prices stay until reapproval. Keep the supplier and reference.","دوبارہ منظوری تک قیمتیں برقرار رہیں گی۔ سپلائر اور نمبر برقرار رکھیں۔")
          :t("ستعود الفاتورة إلى مسودة للمراجعة.","Returns the invoice to draft.","انوائس مسودہ بن جائے گی۔")}</p>
      {choice!=="approve"&&<label>{t("السبب","Reason","وجہ")}<input required maxLength={500} disabled={disabled} value={reason} onChange={e=>explain(e.target.value)}/></label>}
      <div className="iv-flex">
        {choice==="approve"?<InvoiceSplit doc={doc} disabled={disabled} confirm={t("تأكيد","Confirm","تصدیق")+" · "+titles.approve} submit={d=>submit("approve","",d)}/>:
        <button disabled={disabled||!reason.trim()} className={choice==="cancel"?"iv-reverse":"primary"}
          onClick={()=>submit(choice,reason.trim())}>{t("تأكيد","Confirm","تصدیق")} · {titles[choice]}</button>}
        <button disabled={disabled} onClick={()=>{choose(undefined);explain("")}}>{t("تراجع","Back","واپس")}</button>
      </div>
    </div>}
  </section>
}

function PurchaseDraft({ draft, status, sample }: { draft: MapRow; status:string; sample:boolean }) {
  const { t, labels } = useLabels();
  const d = draft.snapshot;
  return (
    <section className="iv-card iv-purchase">
      <div className="iv-flex">
        <strong>
          {sample ? t("عينة قياس فقط","Evaluation only","صرف جانچ")
            : status === "approved" ? t("تفاصيل الشراء المعتمد","Approved purchase details","منظور شدہ خریداری کی تفصیلات")
            : status === "cancelled" ? t("تفاصيل الشراء الملغى","Cancelled purchase details","منسوخ شدہ خریداری کی تفصیلات")
            : t("مسودة شراء بانتظار الاعتماد", "Purchase draft awaiting approval", "خریداری منظوری کی منتظر ہے")}
        </strong>
        <bdi>
          {d.supplierCode} · {d.supplier}
        </bdi>
        <span>
          {labels.reference} <bdi>{d.reference}</bdi>
        </span>
        <bdi>
          {d.date} · v{draft.version}
        </bdi>
        {d.deliveryDate && (
          <span>
            {labels.deliveryDate} <bdi>{d.deliveryDate}</bdi>
          </span>
        )}
        {d.payment && (
          <span>
            {labels.payment} · {d.payment}
          </span>
        )}
      </div>
      <div className="iv-scroll">
        <table>
          <thead>
            <tr>
              <th>{t("صنف روم", "ROM item", "شے")}</th>
              <th>{labels.quantity}</th>
              <th>{labels.price}</th>
              <th>{labels.factor}</th>
              <th>{t("كمية الأساس", "Base quantity", "بنیادی مقدار")}</th>
              <th>{t("تكلفة الوحدة قبل الضريبة", "Net unit cost", "فی یونٹ لاگت")}</th>
              <th>{labels.net}</th>
              <th>{labels.tax}</th>
              <th>{labels.total}</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l: MapRow) => (
              <tr key={l.position}>
                <th scope="row">
                  {l.name}
                  <small>
                    {l.sku} · {l.sourceName}
                  </small>
                </th>
                <td>
                  {l.quantity} {l.unit}
                  {Number(l.freeQuantity) > 0 && (
                    <small>
                      + {l.freeQuantity} {t("مجاني", "free", "مفت")}
                    </small>
                  )}
                </td>
                <td>
                  {l.price}
                  <small>
                    {l.included ? t("شامل", "Incl.", "شامل") : t("قبل الضريبة", "Excl.", "بغیر ٹیکس")}
                  </small>
                </td>
                <td>{l.factor}</td>
                <td>
                  {l.baseQuantity} {l.base}
                </td>
                <td>{l.unitCost}</td>
                <td>{l.net}</td>
                <td>
                  {l.tax}
                  {l.taxRate != null && <small>{l.taxRate}%</small>}
                </td>
                <td>{l.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="iv-flex">
        {Number(d.totals.invoiceDiscount) > 0 && (
          <span>
            {labels.discount} {d.totals.invoiceDiscount}
          </span>
        )}
        {Number(d.deliveryNet) > 0 && (
          <span>
            {labels.deliveryNet} {d.deliveryNet} + {d.deliveryTax}
          </span>
        )}
        {!!Number(d.rounding) && (
          <span>
            {labels.rounding} {d.rounding}
          </span>
        )}
        <span>
          {labels.net} {d.totals.net}
        </span>
        <span>
          {labels.tax} {d.totals.tax}
        </span>
        <strong>
          {labels.total} {d.totals.total} {d.currency}
        </strong>
      </div>
    </section>
  );
}

function SampleResults({
  result,
  load,
  inspect,
  busy,
}: {
  result: MapRow;
  load: (page: number) => void;
  inspect: (id: string) => void;
  busy: boolean;
}) {
  const { t, labels } = useLabels();
  const ratio = (n: number, d: number) =>
    d ? (
      <bdi>
        {n}/{d} · {((100 * n) / d).toFixed(1)}%
      </bdi>
    ) : (
      "—"
    );
  const scored = result.rows.map((r: MapRow) => r.evaluation).filter((e: MapRow) => e && !e.excluded);
  const sum = (key: string) => scored.reduce((n: number, e: MapRow) => n + Number(e[key]), 0);
  return (
    <section className="iv-card iv-purchase">
      <div className="iv-flex">
        <strong>
          {t("نتائج الصفحة من أول مطابقة", "First matches on this page", "صفحے کی پہلی مطابقت")}
        </strong>
        <span>
          {t("تم قياس", "Scored", "جانچ")}{" "}
          <bdi>
            {scored.length}/{result.rows.length}
          </bdi>
        </span>
        <span>
          {t("إجمالي العينة", "All samples", "تمام نمونے")} {result.total}
        </span>
      </div>
      <p>
        {t(
          "تظهر النتيجة بعد إتمام المراجعة. الدقة بين الاقتراحات المكتملة، والتغطية من كل البنود. الحقول تخص القراءة الآلية فقط.",
          "Review to score. Precision is over complete predictions, coverage over all lines. Fields are for AI reads only.",
          "جائزے کے بعد نتیجہ۔ درستگی مکمل تجاویز میں، کوریج تمام اشیا میں۔"
        )}
      </p>
      <div className="iv-scroll">
        <table>
          <thead>
            <tr>
              <th>{t("الفاتورة", "Invoice", "انوائس")}</th>
              <th>{t("المصدر", "Source", "ماخذ")}</th>
              <th>{t("المورد", "Supplier", "سپلائر")}</th>
              <th>{t("دقة المطابقة", "Precision", "درستگی")}</th>
              <th>{t("التغطية", "Coverage", "کوریج")}</th>
              <th>{t("حقول صحيحة", "Correct fields", "صحیح خانے")}</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map(({ id, number, status, evaluation: e }: MapRow) => (
              <tr key={id}>
                <th scope="row">
                  <button disabled={busy} onClick={() => inspect(id)}>
                    {number}
                  </button>
                </th>
                {!e || e.excluded ? (
                  <td colSpan={5}>
                    {e
                      ? t("تعذر قياس أول قراءة", "First read unavailable", "پہلی نقل دستیاب نہیں")
                      : labels[status]}
                  </td>
                ) : (
                  <>
                    <td>{e.model || "JSON"}</td>
                    <td>{e.supplier ? "✓" : "×"}</td>
                    <td>{ratio(e.correct, e.proposals)}</td>
                    <td>{ratio(e.proposals, e.lines)}</td>
                    <td>{e.model ? ratio(e.read, e.fields) : "—"}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
          {scored.length > 0 && (
            <tfoot>
              <tr>
                <th colSpan={2}>{t("مجموع الصفحة", "Page total", "صفحہ")}</th>
                <td>{ratio(sum("supplier"), scored.length)}</td>
                <td>{ratio(sum("correct"), sum("proposals"))}</td>
                <td>{ratio(sum("proposals"), sum("lines"))}</td>
                <td>—</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="iv-flex">
        <button disabled={busy || result.page === 1} onClick={() => load(result.page - 1)}>
          {t("السابق", "Previous", "پچھلا")}
        </button>
        <span>{result.page}</span>
        <button disabled={busy || result.page * 15 >= result.total} onClick={() => load(result.page + 1)}>
          {t("التالي", "Next", "اگلا")}
        </button>
      </div>
    </section>
  );
}

function MatchPreview({ result, close }: { result: MapRow; close: () => void }) {
  const { t, labels } = useLabels();
  const lines: MapRow[] = result.items;
  return (
    <section className="iv-card iv-purchase">
      <div className="iv-flex">
        <strong>
          {t("اختبار الذاكرة من الأصل", "Memory test from source", "اصل سے جانچ")} · JSON #{result.rawVersion}
        </strong>
        <button onClick={close}>{t("إغلاق المعاينة", "Close preview", "بند کریں")}</button>
      </div>
      <p>
        {t(
          "نتائج تلقائية دون تصحيحات المسودة أو حفظ أو قراءة مدفوعة.",
          "Automatic matches without draft edits, saving or paid extraction.",
          "مسودہ تبدیل کیے بغیر خودکار نتائج"
        )}
      </p>
      <div className="iv-flex">
        <strong>{result.supplier || t("لم يتحدد المورد", "No supplier match", "سپلائر نہیں ملا")}</strong>
        {result.alias && <span>✓ {labels.memory}</span>}
        <span>
          {t("صنف ووحدة", "Item and unit", "شے اور اکائی")}{" "}
          <bdi>
            {lines.filter(l => l.conversion).length} / {lines.length}
          </bdi>
        </span>
      </div>
      <div className="iv-scroll iv-mapping">
        <table>
          <thead>
            <tr>
              <th>{t("البند المطبوع", "Printed line", "اصل شے")}</th>
              <th>{t("صنف روم", "ROM item", "روم کی شے")}</th>
              <th>{t("التحويل", "Conversion", "تبدیلی")}</th>
              <th>{t("الدليل", "Evidence", "ثبوت")}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <th scope="row">
                  {i + 1} · {l.name || "—"} {l.unit}
                </th>
                <td>
                  {l.match || "—"} <bdi>{l.sku}</bdi>
                </td>
                <td>{l.conversion ? l.factor + " " + l.base : "—"}</td>
                <td>{result.supplier ? labels[l.evidence] || l.evidence : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function InvoicePage({ live }: { live: boolean }) {
  const { t, labels } = useLabels(),
    [term, search] = useState(""),
    [status, filter] = useState(""),
    [page, go] = useState(1),
    [reload, bump] = useState(0),
    [list, put] = useState<MapRow>(),
    [buyerEdit, setBuyerEdit] = useState<{ taxNumber: string; revision: number }>(),
    [doc, open] = useState<MapRow>(),
    [preview, showPreview] = useState<MapRow>(),
    [sample, markSample] = useState(false),
    [scores, showScores] = useState<MapRow>(),
    [data, set] = useState<MapRow>(),
    [dirty, change] = useState(false),
    [selected, select] = useState(0),
    [notice, msg] = useState(""),
    [conflicted, setConflicted] = useState(false),
    [busy, lock] = useState(false),
    [json, show] = useState(""),
    [join, combine] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    camera = useRef<HTMLInputElement>(null);
  const fail = (e: unknown) => {
    if (String(e).includes("409") && doc) setConflicted(true);
    msg(
      String(e).includes("409")
        ? t(
            "تغيرت النسخة أو سبق توثيق المرجع، أعد فتح الفاتورة",
            "Conflict or duplicate, reopen",
            "دوبارہ کھولیں"
          )
        : t(
            "تعذر إتمام العملية. راجع الحقول والاتصال.",
            "Check fields and connection",
            "تفصیلات اور رابطہ دیکھیں"
          )
    );
  };
  const apply = (v: MapRow) => {
    showPreview(undefined);
    showScores(undefined);
    setConflicted(false);
    open(v);
    set(v.draft);
    change(false);
    select(0);
    show("");
  };
  async function run(action: () => Promise<void>) {
    if (busy) return;
    lock(true);
    msg("");
    try {
      await action();
    } catch (e) {
      fail(e);
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    if (!live || doc) return;
    let active = true;
    const load = () =>
      get("?term=" + encodeURIComponent(term) + "&status=" + status + "&page=" + page)
        .then(v => {
          if (active) put(v);
        })
        .catch(e => {
          if (active) fail(e);
        });
    const timer = setTimeout(load, term ? 300 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [term, status, page, reload, live, doc]);
  useEffect(() => {
    if (!live || !doc || dirty || busy || (doc.status !== "queued" && doc.versions[0]?.kind !== "raw_json"))
      return;
    let active = true;
    let tries = 0;
    let pending = false;
    const timer = setInterval(() => {
      if (pending) return;
      if (doc.status !== "queued" && ++tries > 8) {
        clearInterval(timer);
        msg(
          t(
            "حُفظ JSON. اختر إعادة مطابقة المحفوظ.",
            "JSON saved. Rematch the saved data.",
            "JSON محفوظ ہے، دوبارہ ملائیں"
          )
        );
        return;
      }
      pending = true;
      void get("/" + doc.id)
        .then(v => {
          if (active && v.status !== "queued" && v.version > doc.version) {
            apply(v);
            msg(labels[v.status]);
          }
        })
        .catch(e => {
          if (active) fail(e);
        })
        .finally(() => {
          pending = false;
        });
    }, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [doc, live, dirty, busy]);
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);
  const inspect = (id: string) => run(async () => apply(await get("/" + id)));
  const loadScores = (page: number) =>
    run(async () => showScores({ ...(await get("/evaluation?page=" + page)), page }));
  const upload = (files: File[]) =>
    run(async () => {
      showScores(undefined);
      markSample(false);
      const results: string[] = [];
      const groups = join ? [files] : files.map(f => [f]);
      for (const [i, group] of groups.entries()) {
        msg(t("جارٍ رفع وحفظ", "Saving", "محفوظ") + " " + (i + 1) + " / " + groups.length);
        const form = new FormData();
        for (const f of group) form.append("file", f);
        try {
          const v = await send(sample ? "?sample=1" : "", form);
          results.push(v.number + (v.duplicate ? " · " + labels.duplicate : ""));
          if (groups.length === 1) apply(await get("/" + v.id));
        } catch {
          results.push(group[0].name + " · " + t("فشل الرفع", "Failed upload", "ناکام"));
        }
      }
      msg(results.join(" | "));
      go(1);
      filter("");
      search("");
      bump(x => x + 1);
    });
  const picker = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) void upload(files);
  };
  const edit = (v: MapRow) => {
    showPreview(undefined);
    set(v);
    change(true);
  };
  const line = data?.items[selected];
  const unitOptions = line?.units ?? line?.alternatives?.find((a: MapRow) => a.id === line.itemId)?.units;
  const chooseHistory = (x: MapRow | null) =>
    data &&
    edit({
      ...data,
      history: x?.number ?? null,
      historyEvidence: x,
      items: data.items.map((l: MapRow) =>
        data.history === x?.number ? l : { ...l, historyPositions: [], historyNote: null }
      ),
    });
  const resetMatch = (l: MapRow) => ({
    ...l,
    itemId: null,
    romName: null,
    units: undefined,
    base: null,
    factor: null,
    alternatives: [],
    confirmed: false,
    propose: false,
    evidence: null,
    linked: false,
    purchased: false,
  });
  const chooseSupplier = (x: MapRow) =>
    data &&
    edit({
      ...data,
      romSupplier: x.supplierName,
      supplierId: x.id,
      supplierRuleId: null, supplierAliasId: null,
      proposeSupplier: false,
      items: data.supplierId === x.id ? data.items : data.items.map(resetMatch),
    });
  const editLine = (v: MapRow) => {
    if (data)
      edit({
        ...data,
        items: data.items.map((x: MapRow, i: number) =>
          i === selected
            ? {
                ...(Object.keys(v).some(k =>
                  ["name", "pack", "code", "brand", "barcode", "additionalBarcodes"].includes(k)
                )
                  ? resetMatch(x)
                  : x),
                ...(Object.keys(v).every(k => ["propose", "confirmed", "freeConfirmed"].includes(k))
                  ? {}
                  : { confirmed: false, freeConfirmed: false }),
                ...v,
              }
            : x
        ),
      });
  };
  const fields = (keys: string[], item = false) => (
    <div className="iv-fields">
      {keys.map(k => (
        <label key={k}>
          {data?.schemaVersion === 3 && k === "discount"
            ? item
              ? t("مبلغ خصم البند", "Line discount amount", "شے کی رعایت")
              : t("مبلغ خصم الفاتورة", "Invoice discount amount", "بل کی رعایت")
            : labels[k]}
          <input
            type={["date", "deliveryDate"].includes(k) ? "date" : "text"}
            inputMode={
              ["net", "tax", "price", "discount", "factor", "total", "quantity", "taxRate"].includes(k)
                ? "decimal"
                : undefined
            }
            value={(item ? line : data)?.[k] ?? ""}
            onChange={e => {
              if (!data) return;
              const v = e.target.value || null;
              const field = { [k]: k === "page" && v ? Number(v) : v };
              if (item) editLine(k === "unit" ? { ...field, factor: null, propose: false } : field);
              else
                edit({
                  ...data,
                  ...field,
                  ...(["supplier", "supplierCode", "taxNumber"].includes(k)
                    ? {
                        supplierId: null,
                        supplierRuleId: null, supplierAliasId: null,
                        proposeSupplier: false,
                        romSupplier: null,
                        supplierAlternatives: [],
                        items: data.items.map(resetMatch),
                      }
                    : k === "date" && (data.supplierRuleId || data.supplierAliasId)
                      ? {
                          supplierId: null,
                          supplierRuleId: null, supplierAliasId: null,
                          romSupplier: null,
                          items: data.items.map(resetMatch),
                        }
                      : k === "date"
                        ? {
                            items: data.items.map((l: MapRow) =>
                              l.evidence === "memory" ? resetMatch(l) : l
                            ),
                          }
                        : {}),
                });
            }}
          />
        </label>
      ))}
    </div>
  );
  const choiceField = (key: string, options: Record<string, string>, item = false) => (
    <label>
      {labels[key]}
      <select
        value={(item ? line : data)?.[key] ?? ""}
        onChange={e => {
          const patch = { [key]: e.target.value || null };
          if (item) editLine(patch);
          else edit({ ...data, ...patch });
        }}
      >
        <option value="">—</option>
        {Object.entries(options).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  const issue = (k: string) =>
    k === "currency"
      ? t(
          "راجع العملة. لا يجمع روم العملات أو يحولها.",
          "Review currency. No conversion or aggregation.",
          "کرنسی دیکھیں، خودکار تبدیلی نہیں"
        )
      : (labels[k] ?? k);
  const noTotals = data?.totals?.total === null || Number(data?.totals?.total) < 0;
  const path = "/" + doc?.id;
  const action = (name: string) =>
    run(async () => {
      if (!doc) return;
      if (
        (name === "process" || name === "read" || name === "import") &&
        (dirty || !!data) &&
        !confirm(
          t(
            "ستحل القراءة محل المسودة الحالية. تبقى النسخ المحفوظة في السجل. متابعة؟",
            "Replace the current draft? Saved versions stay in history.",
            "موجودہ مسودہ بدلیں؟ محفوظ نسخے ریکارڈ میں رہیں گے۔"
          )
        )
      )
        return;
      const payload = {
        version: doc.version,
        action: name,
        data:
          name === "read"
            ? { provider: list?.settings.provider }
            : name === "import"
              ? JSON.parse(json)
              : ["draft", "review"].includes(name)
                ? data
                : undefined,
      };
      let saved: MapRow;
      try {
        saved = await send(path, payload);
      } catch (error) {
        // Proposals refer to an immutable saved draft. Check its receipt, never repeat the write.
        if (name !== "propose" || dirty || !data || !(error instanceof Error && error.message === "409"))
          throw error;
        const latest = await get(path).catch(() => null);
        const receipt = latest?.draft?.submittedRules;
        const positions = data.items.flatMap((l: MapRow, i: number) => (l.propose ? [i + 1] : []));
        if (
          !latest ||
          latest.id !== doc.id ||
          latest.version !== doc.version + 1 ||
          latest.versions[0]?.kind !== "draft" ||
          latest.versions[0]?.version !== latest.version ||
          !receipt ||
          receipt.supplier !== !!data.proposeSupplier ||
          JSON.stringify(receipt.positions) !== JSON.stringify(positions)
        )
          throw error;
        apply(latest);
        msg(
          t(
            "سُجّل إرسال مقترحات هذه النسخة مسبقًا. حُمّلت آخر نسخة دون تكرار الإرسال.",
            "These proposals were already submitted. Loaded the latest version without resending.",
            "یہ تجاویز پہلے ہی بھیجی جا چکی تھیں۔ دوبارہ بھیجے بغیر تازہ نسخہ کھول دیا گیا۔"
          )
        );
        return;
      }
      try {
        const latest = await get(path);
        if (saved.version != null && !(latest.version >= saved.version)) throw new Error("Stale invoice");
        apply(latest);
      } catch {
        setConflicted(true);
        change(false);
        msg(
          t(
            "نجحت العملية، وتعذر عرض النسخة المحدّثة. اختر «تحميل آخر نسخة» دون تكرار العملية.",
            "Operation succeeded. Reload the latest version without repeating the action.",
            "کارروائی کامیاب ہوئی۔ اسے دہرائے بغیر تازہ نسخہ کھولیں۔"
          )
        );
        return;
      }
      msg(
        name === "read"
          ? ""
          : name === "propose"
            ? t(
                "تم فحص المقترحات وإرسال الجديد منها للمراجعة. ما زالت الفاتورة مفتوحة.",
                "New proposals sent for review. Invoice stays open.",
                "نئی تجاویز بھیج دی گئیں۔ انوائس کھلی ہے۔"
              )
            : t("تم الحفظ", "Saved", "محفوظ")
      );
    });
  const closed=["reviewed","approved","cancelled"].includes(doc?.status);
  const readonly = busy || conflicted || closed || doc?.status === "queued";
  const post=(action:PostingAction, reason:string,distribution?:Distribution)=>run(async()=>{
    if(!doc||conflicted)return;
    const payload={action,version:doc.version,...(action==="approve"?distribution:{reason})};
    try {
      await send(path+"/posting",payload);
    }catch(e){
      if(e instanceof Error && e.message==="400"){
        msg(t("تعذّر الاعتماد. راجع التاريخ والعملة والوحدات والمبالغ وحالة البطاقات.","Check date, currency, amounts, units and active records.","تاریخ، کرنسی، رقم، اکائیاں اور ریکارڈ چیک کریں۔"));return;
      }
      if(e instanceof Error && e.message==="409")throw e;
      setConflicted(true);
      msg(t("لم يتأكد الحفظ. حمّل آخر نسخة قبل المحاولة.","Result unknown. Reload the invoice.","تازہ انوائس کھولیں۔"));return;
    }
    try{
      const updated=await get(path);
      if(updated.version<=doc.version)throw new Error();
      apply(updated);
      msg(t("حُفظ القرار","Decision saved","فیصلہ محفوظ ہے"));
    }catch{
      setConflicted(true);msg(t("حُفظ القرار. حمّل آخر نسخة.","Saved. Load latest version.","محفوظ ہے۔ تازہ نسخہ کھولیں۔"));
    }
  });
  const isSample = doc?.versions.some((v: MapRow) => v.kind === "sample");
  const proposals =
    (data?.proposeSupplier ? 1 : 0) + (data?.items.filter((l: MapRow) => l.propose).length ?? 0);
  const blockedProposal =
    data &&
    (!data.date ||
      !data.supplierId ||
      !data.supplier?.trim() ||
      data.duplicate ||
      data.errors.some((e: string) => ["supplierConflict", "aliasConflict", "history"].includes(e)) ||
      data.items.some(
        (l: MapRow, i: number) =>
          l.propose &&
          (!l.confirmed ||
            !l.itemId ||
            !l.factor ||
            !l.unit?.trim() ||
            data.historyIssues?.[i] ||
            l.calc.problems.some((e: string) =>
              ["item", "unit", "factor", "conflict", "confirm"].includes(e)
            ))
      ));
  const selectedFile = doc?.files?.map((f: MapRow) => f.name).join(" · ");
  const counts = Object.fromEntries((list?.counts || []).map((x: MapRow) => [x.status, x._count]));
  counts.purchases = list?.purchases ?? 0;
  const total = status
    ? counts[status] || 0
    : (list?.counts || []).reduce((n: number, c: MapRow) => n + c._count, 0);
  if (!live)
    return (
      <p role="alert">
        {t("اتصل بالإنترنت للوصول إلى الفواتير الخاصة.", "Connect to access invoices", "رابطہ ضروری ہے")}
      </p>
    );
  return (
    <div className="iv">
      {busy && <progress aria-label={t("جارٍ التنفيذ", "Working", "انتظار")} />}
      {notice && <p role="status">{notice}</p>}
      {!doc ? (
        <>
          <section
            className="iv-card iv-flex"
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault();
              if (!busy && e.dataTransfer.files.length) void upload(Array.from(e.dataTransfer.files));
            }}
          >
            <input
              hidden
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              multiple
              ref={input}
              onChange={picker}
            />
            <input hidden type="file" accept="image/*" capture="environment" ref={camera} onChange={picker} />
            <button className="primary" disabled={busy} onClick={() => input.current?.click()}>
              {t("رفع فواتير", "Upload", "اپ لوڈ")}
            </button>
            <button disabled={busy} onClick={() => camera.current?.click()}>
              {t("تصوير فاتورة", "Camera", "کیمرہ")}
            </button>
            <label>
              <input type="checkbox" checked={join} onChange={e => combine(e.target.checked)} />{" "}
              {t("دمج الملفات كصفحات لفاتورة واحدة", "Group files as one invoice", "ایک انوائس")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={sample}
                disabled={busy}
                onChange={e => markSample(e.target.checked)}
              />{" "}
              {t(
                "استبعاد الدفعة التالية من التعلّم لقياس الدقة",
                "Hold out next upload from training",
                "اگلی کھیپ صرف جانچ کے لیے"
              )}
            </label>
            <button disabled={busy} onClick={() => (scores ? showScores(undefined) : loadScores(1))}>
              {scores
                ? t("إخفاء النتائج", "Hide results", "چھپائیں")
                : t("نتائج عينة القياس", "Evaluation results", "جانچ کے نتائج")}
            </button>
            <small>
              {t("أو اسحب الملفات هنا", "Drop files here", "فائلیں")} · PDF / JPG / PNG / WebP · 10 MB
            </small>
            {list?.admin && (
              <details>
                <summary>{t("تهيئة القراءة", "Reader settings", "ترتیبات")}</summary>
                <p>
                  {list.settings.provider || "—"} · {list.settings.model || "—"} · {list.settings.storage} ·{" "}
                  {t("المحاولات", "Attempts", "کوششیں")} {list.settings.attempts}
                </p>
                {list.settings.buyer && (
                  <div>
                    <label>
                      {t("الرقم الضريبي للمؤسسة المشترية", "Buyer VAT ID", "خریدار کا ٹیکس نمبر")}
                      <input dir="ltr" inputMode="numeric" maxLength={40} disabled={busy || !live}
                        value={buyerEdit?.taxNumber ?? list.settings.buyer.taxNumber ?? ""}
                        onChange={e => setBuyerEdit({
                          taxNumber: e.target.value, revision: buyerEdit?.revision ?? list.settings.buyer.revision,
                        })} />
                    </label>
                    <small>{t("١٥ رقمًا. يُرسل مع كل قراءة عبر DeepSeek ويُستبعد من مطابقة المورد.",
                      "15 digits. Sent to DeepSeek for each read and excluded from supplier matching.",
                      "۱۵ ہندسے۔ ہر بار ڈیپ سیک کو بھیجا جاتا ہے اور سپلائر سے مماثلت میں استعمال نہیں ہوتا۔")}</small>
                    <button type="button" disabled={busy || !live || !buyerEdit ||
                      !/^[0-9٠-٩۰-۹]{15}$/.test(buyerEdit.taxNumber.replace(/[\s-]/g, ""))}
                      onClick={() => run(async () => {
                        try {
                          const buyer = await send("/buyer", buyerEdit);
                          put(old => old && ({ ...old, settings: { ...old.settings, buyer } }));
                          setBuyerEdit(undefined);
                          msg(t("حُفظ الرقم الضريبي للمشتري", "Buyer VAT ID saved", "خریدار کا ٹیکس نمبر محفوظ ہو گیا"));
                        } catch (e) {
                          if (!String(e).includes("409")) throw e;
                          setBuyerEdit(undefined);
                          bump(v => v + 1);
                          msg(t("تغير إعداد المؤسسة، راجع الرقم الحالي", "Buyer settings changed. Check the current number.", "موجودہ نمبر دوبارہ دیکھیں"));
                        }
                      })}>{t("حفظ رقم المشتري", "Save buyer VAT ID", "خریدار کا نمبر محفوظ کریں")}</button>
                  </div>
                )}
                <button
                  disabled={busy || !list.settings.enabled}
                  onClick={() =>
                    run(async () =>
                      msg(
                        (await send("/probe", {})).ok ? t("الاتصال متاح", "Connected", "متصل") : labels.failed
                      )
                    )
                  }
                >
                  {t("اختبار الاتصال", "Test connection", "جانچ")}
                </button>
              </details>
            )}
          </section>
          {scores && <SampleResults result={scores} load={loadScores} inspect={inspect} busy={busy} />}
          {list && !list.settings.enabled && (
            <p>
              {t(
                "القراءة الآلية غير مهيأة. يمكنك رفع الأصل وإدخال JSON.",
                "Reader not configured. Upload and import JSON.",
                "خودکار مطالعہ دستیاب نہیں"
              )}
            </p>
          )}
          <section className="iv-card">
            <div className="iv-flex">
              {[
                "",
                "received",
                "queued",
                "attention",
                "draft",
                "reviewed",
                "purchases",
                "approved",
                "cancelled",
                "duplicate",
                "failed",
              ].map(k => (
                <button
                  key={k}
                  aria-pressed={status === k}
                  onClick={() => {
                    go(1);
                    filter(k);
                  }}
                >
                  {labels[k] || t("الأرشيف", "All", "تمام")} {k ? counts[k] || 0 : ""}
                </button>
              ))}
            </div>
            <div className="iv-flex">
              <input
                type="search"
                placeholder={t(
                  "رقم أو مورد أو صنف أو تاريخ أو مبلغ",
                  "Number, supplier, item, date or amount",
                  "تلاش"
                )}
                value={term}
                onChange={e => {
                  go(1);
                  search(e.target.value);
                }}
              />
              <button onClick={() => bump(x => x + 1)}>{t("تحديث", "Refresh", "تازہ کریں")}</button>
            </div>
            {!list ? (
              "…"
            ) : !list.rows.length ? (
              <p>{t("لا توجد فواتير هنا", "No invoices", "کوئی انوائس نہیں")}</p>
            ) : (
              list.rows.map((x: MapRow) => (
                <button className="iv-row" key={x.id} disabled={busy} onClick={() => inspect(x.id)}>
                  <bdi>{x.number}</bdi>
                  <strong>{x.supplierName || x.files[0]?.name || t("المرفق غير متاح", "No attachment", "فائل دستیاب نہیں")}</strong>
                  <span>
                    {x.reference} · {x.issuedOn?.slice(0, 10)}
                    {x.grandTotal != null && (
                      <>
                        {" "}
                        · <bdi>{x.grandTotal}</bdi>
                      </>
                    )}
                  </span>
                  <span>{labels[x.purchaseDraft && x.status==="reviewed" && !x.versions?.length ? "purchases" : x.status]}</span>
                </button>
              ))
            )}
            {total > 15 && (
              <div className="iv-flex">
                <button disabled={page === 1} onClick={() => go(page - 1)}>
                  −
                </button>
                {page} / {Math.ceil(total / 15)}
                <button disabled={page * 15 >= total} onClick={() => go(page + 1)}>
                  +
                </button>
              </div>
            )}
          </section>
        </>
      ) : (
        <>
          <div className="iv-card iv-flex">
            <button
              disabled={busy}
              onClick={() => {
                if (
                  !dirty ||
                  confirm(t("تجاهل التعديلات غير المحفوظة؟", "Discard edits?", "ترمیم چھوڑیں؟"))
                ) {
                  setConflicted(false);
                  open(undefined);
                  change(false);
                  msg("");
                }
              }}
            >
              {t("رجوع للصندوق", "Inbox", "واپس")}
            </button>
            {conflicted && (
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    !dirty ||
                    confirm(
                      t(
                        "تحميل النسخة المحفوظة سيلغي تعديلاتك غير المحفوظة. هل تتابع؟",
                        "Reload and discard unsaved edits?",
                        "غیر محفوظ تبدیلیاں ختم کرکے دوبارہ کھولیں؟"
                      )
                    )
                  )
                    void inspect(doc.id);
                }}
              >
                {t("تحميل آخر نسخة", "Reload latest version", "تازہ نسخہ کھولیں")}
              </button>
            )}
            <bdi>{doc.number}</bdi>
            {isSample && (
              <strong>
                {t("عينة قياس · التعلّم معطل", "Evaluation · training disabled", "جانچ · تربیت بند")}
              </strong>
            )}
            <strong>{labels[doc.status]}</strong> {selectedFile}
            {doc.status === "failed" && doc.jobs[0]?.error && (
              <span role="alert">{labels[doc.jobs[0].error] || doc.jobs[0].error}</span>
            )}
            <button
              disabled={readonly || !!doc.activePosting || !doc.files.length || !list?.settings.enabled}
              onClick={() => {
                if (
                  confirm(
                    t(
                      "إرسال أصل الفاتورة للقراءة المدفوعة عبر " + list?.settings.provider + "؟",
                      "Send original for paid extraction by " + list?.settings.provider + "?",
                      list?.settings.provider + " کو معاوضے کے ساتھ اصل فائل بھیجیں؟"
                    )
                  )
                )
                  void action("read");
              }}
            >
              {t("قراءة بالذكاء الاصطناعي", "AI read", "پڑھیں")}
            </button>
            <button
              disabled={readonly || !!doc.activePosting || !doc.versions.some((x: MapRow) => x.kind === "raw_json")}
              onClick={() => action("process")}
            >
              {t("إعادة مطابقة المحفوظ", "Rematch saved JSON", "دوبارہ ملائیں")}
            </button>
            {doc.versions.some((x: MapRow) => x.kind === "raw_json") && (
              <button
                disabled={busy || doc.status === "queued" || dirty}
                onClick={() =>
                  run(async () => showPreview(await get(path + "/preview?version=" + doc.version)))
                }
              >
                {t("اختبار المطابقة دون حفظ", "Preview matches without saving", "محفوظ کیے بغیر جانچیں")}
              </button>
            )}
          </div>
          {preview && <MatchPreview result={preview} close={() => showPreview(undefined)} />}
          {doc.activePosting && doc.status!=="approved" && <p role="status">{t("تصحيح قيد المراجعة. يظل اعتماد النسخة السابقة ساريًا حتى اعتماد التصحيح. احتفظ بالمورد والمرجع.","Correction pending. Previous prices remain active. Keep supplier and reference.","تصحیح زیر غور ہے۔ سابقہ قیمتیں برقرار ہیں۔ سپلائر اور حوالہ برقرار رکھیں۔")} <bdi>v{doc.activePosting}</bdi></p>}
          {doc.purchaseDraft && <PurchaseDraft draft={doc.purchaseDraft} status={doc.status} sample={!!isSample} />}
          {doc.purchaseDraft && doc.mayPost && !isSample && !doc.historicalId && closed &&
            <PurchaseDecision key={doc.id+":"+doc.version} doc={doc} disabled={busy||conflicted||dirty} submit={post}/>}

          <div className="iv-split">
            {doc.files.length ? <Original files={doc.files} line={line} /> :
              <p role="alert">{t("المرفق غير متاح", "No attachment", "فائل دستیاب نہیں")}</p>}
            <section className="iv-card">
              <details open={!data && doc.status !== "queued"}>
                <summary>{t("ملف JSON وسجل النسخ", "JSON and versions", "ریکارڈ")}</summary>
                <div className="iv-flex">
                  {doc.versions.map((v: MapRow) => (
                    <button
                      disabled={busy}
                      key={v.version}
                      title={v.actor.username + " · " + v.createdAt}
                      onClick={() =>
                        run(async () =>
                          show(JSON.stringify(await get(path + "/version/" + v.version), null, 2))
                        )
                      }
                    >
                      #{v.version} {v.kind}
                    </button>
                  ))}
                </div>
                <textarea dir="ltr" aria-label="JSON" value={json} onChange={e => show(e.target.value)} />
                <div className="iv-flex">
                  <button onClick={() => show(JSON.stringify(doc.template, null, 2))}>
                    {t("قالب فارغ", "Template", "نمونہ")}
                  </button>
                  <input
                    type="file"
                    accept=".json"
                    disabled={readonly}
                    onChange={e => {
                      const f = e.target.files?.[0];
                      if (f && f.size < 800000) void f.text().then(show).catch(fail);
                      else if (f) {
                        show("");
                        msg(t("حجم ملف JSON يتجاوز الحد المسموح", "JSON too large", "فائل بڑی ہے"));
                      }
                    }}
                  />
                  <button disabled={!json || readonly || !!doc.activePosting} onClick={() => action("import")}>
                    {t("استيراد JSON الأصلي", "Import raw JSON", "درآمد")}
                  </button>
                  {json && (
                    <button
                      onClick={() => {
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
                        a.download = doc.number + ".json";
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                      }}
                    >
                      {t("تنزيل JSON", "Download JSON", "ڈاؤن لوڈ")}
                    </button>
                  )}
                </div>
              </details>
              {doc.status === "queued" && <progress />}
              {data && (
                <>
                  {doc.supplierConfirmed && !dirty && <p>✓ {t("تم تأكيد هوية المورد لهذه النسخة", "Supplier identity confirmed for this version", "اس ورژن کے سپلائر کی تصدیق ہو گئی")}</p>}
                  {data.buyerTaxNumber && <p>{t("الرقم الضريبي للمشتري", "Buyer VAT ID", "خریدار کا ٹیکس نمبر")} · <bdi>{data.buyerTaxNumber}</bdi></p>}
                  <fieldset disabled={readonly}>
                    {fields([
                      "supplier",
                      "supplierCode",
                      "taxNumber",
                      "reference",
                      "date",
                      "deliveryDate",
                      "currency",
                      "payment",
                      "reason",
                    ])}
                    {data.schemaVersion === 3 && (
                      <details
                        open={data.errors?.some((k: string) => k === "pageUnknown" || k === "pageMismatch")}
                      >
                        <summary>
                          {t("مراجعة الصفحات", "Check pages", "صفحات کا جائزہ")} · {data.pages.length}
                        </summary>
                        {data.pages.map((p: MapRow, i: number) => (
                          <div key={i}>
                            <b>
                              {labels.page} {p.page}
                            </b>
                            <div className="iv-fields">
                              {["printedPageNumber", "printedTotalPages", "invoiceNumber"].map(k => (
                                <label key={k}>
                                  {labels[k]}
                                  <input
                                    type={k === "invoiceNumber" ? "text" : "number"}
                                    min={1}
                                    value={p[k] ?? ""}
                                    onChange={e => {
                                      const value = e.target.value;
                                      edit({
                                        ...data,
                                        pagesConfirmed: false,
                                        pages: data.pages.map((row: MapRow, index: number) =>
                                          index !== i
                                            ? row
                                            : {
                                                ...row,
                                                [k]: !value
                                                  ? null
                                                  : k === "invoiceNumber"
                                                    ? value
                                                    : Number(value),
                                              }
                                        ),
                                      });
                                    }}
                                  />
                                </label>
                              ))}
                            </div>
                          </div>
                        ))}
                        {data.pages.some(
                          (p: MapRow) => p.printedPageNumber == null || p.printedTotalPages == null
                        ) && (
                          <label>
                            <input
                              type="checkbox"
                              checked={!!data.pagesConfirmed}
                              onChange={e => edit({ ...data, pagesConfirmed: e.target.checked })}
                            />
                            {t(
                              "راجعت الأصل وتأكدت من اكتمال الصفحات وترتيبها",
                              "Verified page completeness and order",
                              "تمام صفحات اور ترتیب کی تصدیق کی"
                            )}
                          </label>
                        )}
                      </details>
                    )}
                    <div className="iv-flex">
                      <strong>
                        {data.supplierId
                          ? "✓ " + (data.romSupplier || data.supplier)
                          : t("حدد مورد روم", "Select supplier", "سپلائر منتخب کریں")}
                      </strong>
                    </div>
                    {!dirty && data.taxDifference && (
                      <p className="iv-error" role="alert">
                        {data.taxDifference.name} · {t("راجع الرقم الضريبي في الأصل. الاختلاف في الخانة رقم", "Check VAT ID against original. Differing digit", "اصل ٹیکس نمبر چیک کریں۔ مختلف ہندسہ")}
                        {" "}{data.taxDifference.position} {t("من اليسار", "from left", "بائیں سے")}
                      </p>
                    )}
                    {!data.supplierId && data.supplierAlternatives?.length > 0 && (
                      <div className="iv-flex">
                        <span>
                          {t("موردون مقترحون للمراجعة", "Suggested suppliers", "تجویز کردہ سپلائرز")}
                        </span>
                        {data.supplierAlternatives.map((x: MapRow) => (
                          <button key={x.id} onClick={() => chooseSupplier(x)}>
                            {x.supplierName} · {x.supplierCode}
                          </button>
                        ))}
                      </div>
                    )}
                    <Lookup kind="supplier" onPick={chooseSupplier} />
                    {(data.supplierRuleId || data.supplierAliasId) && <small>✓ {labels.memory}</small>}
                    {!isSample && data.supplierId && !data.supplierRuleId && !data.supplierAliasId && (
                      <label>
                        <input
                          type="checkbox"
                          checked={!!data.proposeSupplier}
                          disabled={!data.supplier?.trim()}
                          onChange={e => edit({ ...data, proposeSupplier: e.target.checked })}
                        />
                        {t("اقتراح اسم المورد للتعلّم", "Propose supplier alias", "سپلائر کا نام تجویز کریں")}
                      </label>
                    )}
                    {dirty && data.supplierId && data.supplierId !== doc.draft?.supplierId && (
                      <button className="primary" onClick={() => action("draft")}>
                        {t(
                          "حفظ المورد ومطابقة البنود",
                          "Save supplier and match lines",
                          "سپلائر محفوظ کریں اور اشیاء ملائیں"
                        )}
                      </button>
                    )}
                    <details open={!!data.history}>
                      <summary>
                        {labels.history} {data.history}
                      </summary>
                      <Lookup kind="history" onPick={chooseHistory} />
                      {data.history && (
                        <>
                          <p>
                            {data.historyEvidence?.supplier?.name} ·{" "}
                            {data.historyEvidence?.documentDate?.slice(0, 10)}
                          </p>
                          <p>
                            {t(
                              "هذه فاتورة تاريخية. لن تُنشأ لها مسودة شراء جديدة.",
                              "Historical invoice. No new purchase draft.",
                              "سابقہ انوائس کا نیا مسودہ نہیں بنے گا۔"
                            )}
                          </p>
                          <button onClick={() => chooseHistory(null)}>
                            {t("فك الربط", "Unlink", "ربط ہٹائیں")}
                          </button>
                        </>
                      )}
                    </details>
                  </fieldset>
                  <h3>
                    {t("بنود الفاتورة", "Invoice items", "اشیاء")} · {data.items.length}
                  </h3>
                  {data.items.map((l: MapRow, i: number) => (
                    <button
                      className="iv-row"
                      aria-pressed={selected === i}
                      key={i}
                      disabled={busy}
                      onClick={() => select(i)}
                    >
                      <b>{i + 1}</b>
                      <span>{l.name || "—"}</span>
                      <span>
                        {l.quantity} {l.unit} × {l.price}
                      </span>
                      <strong>
                        {!dirty && l.calc.extension ? <span className="iv-error">{labels.priceQuantityMismatch}</span>
                          : !dirty && l.calc.problems.length === 0 && !data.historyIssues?.[i] ? "✓" : "○"}
                      </strong>
                    </button>
                  ))}
                  <fieldset disabled={readonly}>
                    {line && (
                      <div className="iv-line">
                        {!dirty && line.calc?.extension && (
                          <p role="alert" className="iv-error">
                            <bdi dir="ltr">{line.quantity} × {line.price} = {line.calc.extension}</bdi>
                            {" · "}{t("الصافي المطبوع", "Printed net", "درج خالص رقم")} {line.net}
                          </p>
                        )}
                        {!dirty && line.calc?.quantityHint && (
                          <p role="note">
                            {t(
                              "إذا كان سعر الوحدة شاملًا للضريبة ولا يوجد خصم، فالكمية المحتملة",
                              "If tax is included and there is no discount, possible quantity",
                              "اگر قیمت میں ٹیکس شامل اور رعایت صفر ہے تو ممکنہ مقدار"
                            )}{" "}
                            <bdi>
                              {line.total} ÷ {line.price} = {line.calc.quantityHint} {line.unit}
                            </bdi>
                            .{" "}
                            {t(
                              "تحقق منها قبل إدخالها يدويًا.",
                              "Verify before entering manually.",
                              "درج کرنے سے پہلے تصدیق کریں۔"
                            )}
                          </p>
                        )}
                        {fields(
                          [
                            "name",
                            "code",
                            "barcode",
                            "brand",
                            "pack",
                            "page",
                            "quantity",
                            "unit",
                            "price",
                            "discount",
                            "taxRate",
                            "net",
                            "tax",
                            "total",
                          ],
                          true
                        )}
                        {data.schemaVersion === 3 && (
                          <>
                            <details
                              key={selected}
                              open={line.calc?.problems?.some((k: string) =>
                                [
                                  "priceBasis",
                                  "freeConflict",
                                  "deliveryMismatch",
                                  "weightMismatch",
                                  "returnLine",
                                  "currency",
                                ].includes(k)
                              )}
                            >
                              <summary>
                                {t(
                                  "الكميات والخصم وتفاصيل البند",
                                  "Quantities, discounts and details",
                                  "مقدار، رعایت اور تفصیلات"
                                )}
                              </summary>
                              <div className="iv-fields">
                                {choiceField(
                                  "lineType",
                                  {
                                    purchase: t("شراء", "Purchase", "خرید"),
                                    free: t("مجاني", "Free", "مفت"),
                                    return: t("مرتجع", "Return", "واپسی"),
                                  },
                                  true
                                )}
                                {choiceField(
                                  "priceBasis",
                                  {
                                    beforeDiscount: t(
                                      "قبل خصم البند",
                                      "Before line discount",
                                      "رعایت سے پہلے"
                                    ),
                                    afterDiscount: t("بعد خصم البند", "After line discount", "رعایت کے بعد"),
                                  },
                                  true
                                )}
                              </div>
                              {fields(
                                [
                                  "currency",
                                  "orderedQuantity",
                                  "deliveredQuantity",
                                  "freeQuantity",
                                  "freeLabel",
                                  "listPrice",
                                  "discountPercent",
                                  "grossWeight",
                                  "netWeight",
                                  "weightUnit",
                                ],
                                true
                              )}
                              <div className="iv-fields">
                                <label>
                                  {t(
                                    "باركودات إضافية مفصولة بفواصل",
                                    "Additional barcodes, comma separated",
                                    "مزید بارکوڈ، کوما سے الگ"
                                  )}
                                  <input
                                    value={line.additionalBarcodes.join(",")}
                                    onChange={e =>
                                      editLine({
                                        additionalBarcodes: e.target.value
                                          ? e.target.value.split(/[,،]/).map(v => v.trim())
                                          : [],
                                      })
                                    }
                                  />
                                </label>
                              </div>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={!!line.continuedLine}
                                  onChange={e => editLine({ continuedLine: e.target.checked })}
                                />
                                {t(
                                  "تكملة من الصفحة السابقة",
                                  "Continued from previous page",
                                  "گزشتہ صفحے کا تسلسل"
                                )}
                              </label>
                            </details>
                            {(line.calc?.free ||
                              line.lineType === "free" ||
                              line.freeLabel ||
                              Number(line.freeQuantity) > 0 ||
                              line.price === "0" ||
                              Number(line.discountPercent) === 100) && (
                              <label>
                                <input
                                  type="checkbox"
                                  checked={!!line.freeConfirmed}
                                  onChange={e => editLine({ freeConfirmed: e.target.checked })}
                                />
                                {labels.freeReview}
                              </label>
                            )}
                          </>
                        )}
                        <select
                          aria-label={t("نوع السعر", "Price type", "قسم")}
                          value={String(line.included)}
                          onChange={e =>
                            editLine({
                              included: e.target.value === "null" ? null : e.target.value === "true",
                            })
                          }
                        >
                          <option value="null">{t("نوع السعر", "Price type", "قسم")}</option>
                          <option value="true">{t("شامل الضريبة", "Inclusive", "بشمول ٹیکس")}</option>
                          <option value="false">{t("قبل الضريبة", "Exclusive", "بغیر ٹیکس")}</option>
                        </select>
                        {data.historyEvidence && (
                          <details open>
                            <summary>
                              {labels.history} · {data.history} · {line.historyPositions?.length || 0}
                            </summary>
                            <div className="iv-mapping">
                              {data.historyEvidence.lines.map((l: MapRow) => {
                                const positions: number[] = line.historyPositions ?? [];
                                const used = data.items.some(
                                  (other: MapRow, i: number) =>
                                    i !== selected && other.historyPositions?.includes(l.position)
                                );
                                return (
                                  <label key={l.position}>
                                    <input
                                      type="checkbox"
                                      checked={positions.includes(l.position)}
                                      disabled={used && !positions.includes(l.position)}
                                      onChange={e =>
                                        editLine({
                                          historyPositions: e.target.checked
                                            ? [...positions, l.position]
                                            : positions.filter(p => p !== l.position),
                                        })
                                      }
                                    />
                                    #{l.position} · {l.sourceName} · {l.quantity} {l.sourceUnit} ×{" "}
                                    {l.unitCost}
                                  </label>
                                );
                              })}
                            </div>
                            {fields(["historyNote"], true)}
                            {!dirty && data.historyIssues?.[selected] && (
                              <p className="iv-error">{labels[data.historyIssues[selected]]}</p>
                            )}
                          </details>
                        )}
                        {!data.supplierId ? (
                          <p role="note">
                            {t(
                              "حدد المورد أولًا لمطابقة الأصناف والوحدات",
                              "Choose the supplier before matching items",
                              "پہلے سپلائر منتخب کریں"
                            )}
                          </p>
                        ) : (
                          <>
                            {!dirty && !line.unit && line.unitSuggestion && (
                              <p role="note">
                                {t("الوحدة مفقودة. راجع المطابقة السابقة ثم أكّد الربط", "Unit missing. Review previous match, then confirm", "اکائی غائب ہے۔ سابقہ ربط دیکھ کر تصدیق کریں")}
                                {" "}<button onClick={() => {
                                  const hint = line.unitSuggestion;
                                  editLine({ itemId: hint.itemId, romName: hint.name, base: hint.base, unit: hint.unit,
                                    factor: hint.factor, propose: false, units: undefined, evidence: "savedChoice" });
                                }}>
                                  {line.unitSuggestion.name} · {line.unitSuggestion.sku} · {line.unitSuggestion.unit}
                                  {" × "}{line.unitSuggestion.factor} {line.unitSuggestion.base}
                                </button>
                              </p>
                            )}
                            <h4>
                              <LibraryPhoto id={line.itemId}/>{line.romName || labels.item} · {labels[line.evidence] || line.evidence}{" "}
                              {line.linked && !dirty ? t("· مرتبط بالمورد", "· linked", "· منسلک") : ""}
                            </h4>
                            <div className="iv-flex">
                              {line.alternatives?.map((x: MapRow) => (
                                <button
                                  key={x.id}
                                  onClick={() =>
                                    editLine({
                                      itemId: x.id,
                                      romName: x.name,
                                      factor: null,
                                      base: x.units?.find((u: MapRow) => u.isBaseUnit)?.unit.nameAr ?? null,
                                      units: x.units ?? [],
                                      propose: false,
                                    })
                                  }
                                >
                                  <LibraryPhoto id={x.id}/>{x.name} · {x.sku}
                                  {x.purchased && !dirty
                                    ? t(" · شراء سابق", " · purchased", " · سابقہ خریداری")
                                    : ""}
                                  {x.linked && !dirty ? t(" · مرتبط بالمورد", " · linked", " · منسلک") : ""}
                                </button>
                              ))}
                            </div>
                            <Lookup
                              kind="item"
                              onPick={x =>
                                editLine({
                                  itemId: x.id,
                                  romName: x.nameAr,
                                  factor: null,
                                  propose: false,
                                  base: x.itemUnits.find((u: MapRow) => u.isBaseUnit)?.unit.nameAr,
                                  units: x.itemUnits,
                                })
                              }
                            />
                            <div className="iv-flex">
                              {unitOptions?.map((u: MapRow) => (
                                <button
                                  key={u.unit.nameAr}
                                  onClick={() =>
                                    editLine({
                                      unit: line.unit?.trim() ? line.unit : u.unit.nameAr,
                                      factor: u.conversionFactorToBase,
                                      propose: false,
                                    })
                                  }
                                >
                                  {u.unit.nameAr} × {u.conversionFactorToBase}
                                </button>
                              ))}
                            </div>
                            {!!line.unit?.trim() && !!unitOptions?.length && (
                              <small>
                                {t(
                                  "اختر معاملًا يطابق وحدة الفاتورة. يبقى نص الوحدة كما هو.",
                                  "Choose the factor for the printed unit. Its text is preserved.",
                                  "انوائس کی اکائی کے مطابق شرح منتخب کریں۔ اصل عبارت برقرار رہے گی۔"
                                )}
                              </small>
                            )}
                            {fields(["factor"], true)}
                            <p>
                              {line.base} ·{" "}
                              {!dirty && !noTotals && line.calc?.price != null && (
                                <>
                                  {line.calc.quantity} × {line.calc.price} ·{" "}
                                  <span
                                    title={[
                                      data.romSupplier,
                                      line.lastDate,
                                      line.lastQuantity,
                                      line.base,
                                    ].join(" · ")}
                                  >
                                    {t("آخر سعر", "Last price", "آخری قیمت")} {line.last || "—"}{" "}
                                    {line.change != null && line.change + "%"}
                                  </span>
                                </>
                              )}
                            </p>
                            <label>
                              <input
                                type="checkbox"
                                checked={!!line.confirmed}
                                onChange={e => editLine({ confirmed: e.target.checked })}
                              />
                              {labels.confirm}
                            </label>
                            {!isSample && (
                              <label>
                                <input
                                  type="checkbox"
                                  checked={!!line.propose}
                                  onChange={e =>
                                    editLine({ propose: e.target.checked, confirmed: line.confirmed })
                                  }
                                />
                                {t("اقتراح قاعدة للمستقبل", "Propose rule", "قاعدہ تجویز کریں")}
                              </label>
                            )}
                          </>
                        )}
                        {!dirty && <p className="iv-error">{line.calc?.problems.map(issue).join(" · ")}</p>}
                      </div>
                    )}
                    <div className="iv-flex">
                      <button
                        onClick={() => {
                          edit({
                            ...data,
                            items: [...data.items, { ...doc.template.items[0], itemId: null, factor: null }],
                          });
                          select(data.items.length);
                        }}
                      >
                        {t("إضافة بند", "Add item", "اضافہ")}
                      </button>
                      <button
                        disabled={data.items.length === 1}
                        onClick={() => {
                          edit({
                            ...data,
                            items: data.items.filter((_: unknown, i: number) => i !== selected),
                          });
                          select(0);
                        }}
                      >
                        {t("استبعاد البند من المسودة", "Remove draft line", "ہٹائیں")}
                      </button>
                    </div>
                    {data.schemaVersion === 3 && (
                      <details
                        open={data.errors?.some(
                          (k: string) => !["header", "pageUnknown", "pageMismatch"].includes(k)
                        )}
                      >
                        <summary>
                          {t(
                            "خصومات الفاتورة والنقل والدفع والعملات",
                            "Discounts, freight, payments and currencies",
                            "رعایت، ترسیل، ادائیگی اور کرنسی"
                          )}
                        </summary>
                        <div className="iv-fields">
                          {choiceField("discountBasis", {
                            net: t("قبل الضريبة", "Net", "بغیر ٹیکس"),
                            gross: t("شامل الضريبة", "Gross", "بشمول ٹیکس"),
                          })}
                          {choiceField("lineTotalsBasis", {
                            beforeInvoiceDiscount: t(
                              "قبل خصم الفاتورة",
                              "Before invoice discount",
                              "بل کی رعایت سے پہلے"
                            ),
                            afterInvoiceDiscount: t(
                              "بعد خصم الفاتورة",
                              "After invoice discount",
                              "بل کی رعایت کے بعد"
                            ),
                          })}
                        </div>
                        {fields([
                          "subtotalBeforeDiscount",
                          "lineDiscountTotal",
                          "invoiceDiscountPercent",
                          "deliveryNet",
                          "deliveryTax",
                          "rounding",
                          "paid",
                          "balanceDue",
                          "exchangeRate",
                        ])}
                        <b>{labels.currencyTotals}</b>
                        {data.currencyTotals.map((v: MapRow, i: number) => (
                          <div key={i} className="iv-fields">
                            {["currency", "total"].map(k => (
                              <label key={k}>
                                {labels[k]}
                                <input
                                  value={v[k] ?? ""}
                                  onChange={e =>
                                    edit({
                                      ...data,
                                      currencyTotals: data.currencyTotals.map((r: MapRow, index: number) =>
                                        index !== i ? r : { ...r, [k]: e.target.value || null }
                                      ),
                                    })
                                  }
                                />
                              </label>
                            ))}
                            <button
                              onClick={() =>
                                edit({
                                  ...data,
                                  currencyTotals: data.currencyTotals.filter(
                                    (_: unknown, index: number) => index !== i
                                  ),
                                })
                              }
                            >
                              {t("استبعاد من المسودة", "Remove from draft", "مسودے سے ہٹائیں")}
                            </button>
                          </div>
                        ))}
                        <button
                          disabled={data.currencyTotals.length >= 30}
                          onClick={() =>
                            edit({
                              ...data,
                              currencyTotals: [...data.currencyTotals, { currency: "", total: null }],
                            })
                          }
                        >
                          {t("إضافة عملة", "Add currency", "کرنسی شامل کریں")}
                        </button>
                      </details>
                    )}
                    {fields(["discount", "net", "tax", "total"])}
                  </fieldset>
                  {!dirty && (
                    <>
                      <p>
                        {noTotals ? (
                          data.errors.includes("currency") ||
                          data.items.some((x: MapRow) => x.calc?.returned) ? (
                            t(
                              "أُوقف حساب الإجمالي لحين مراجعة العملات أو المرتجعات",
                              "Totals withheld pending currency or return review",
                              "کرنسی یا واپسی کا جائزہ لیں"
                            )
                          ) : (
                            t(
                              "أُوقف حساب الإجمالي. راجع الكميات والأسعار والخصومات والضريبة في الأصل.",
                              "Totals withheld. Check quantities, prices, discounts and tax.",
                              "مقدار، قیمت، رعایت اور ٹیکس چیک کریں۔"
                            )
                          )
                        ) : (
                          <>
                            {t("المحسوب", "Calculated", "حساب")} · {data.totals.net} + {data.totals.tax}{" "}
                            {Number(data.rounding) ? " + (" + data.rounding + ")" : ""} ={" "}
                            <strong>{data.totals.total}</strong>
                          </>
                        )}
                      </p>
                      <p>
                        {t("عدد البنود التي تحتاج مراجعة", "Lines to check", "جائزہ")} ·{" "}
                        {
                          data.items.filter(
                            (l: MapRow, i: number) => l.calc.problems.length || data.historyIssues?.[i]
                          ).length
                        }
                      </p>
                      <p className="iv-error">
                        {data.errors.map(issue).join(" · ")} {data.duplicate}
                      </p>
                    </>
                  )}
                  {proposals > 0 && !closed && (
                    <div className="iv-flex">
                      <button
                        disabled={readonly || dirty || !!blockedProposal}
                        onClick={() => action("propose")}
                      >
                        {t("إرسال مقترحات التعلّم", "Submit learning proposals", "تجاویز بھیجیں")} (
                        {proposals})
                      </button>
                      <small>
                        {dirty
                          ? t("احفظ المسودة أولًا", "Save draft first", "پہلے محفوظ کریں")
                          : blockedProposal
                            ? t(
                                "راجع المورد والتاريخ والتكرار وتأكيد البنود المقترحة ووحداتها",
                                "Check supplier, date, duplicates and proposed lines and units",
                                "سپلائر، تاریخ، تکرار اور اکائیاں دیکھیں"
                              )
                            : t(
                                "للمراجعة دون إقفال الفاتورة",
                                "For review without closing the invoice",
                                "انوائس بند کیے بغیر"
                              )}
                      </small>
                    </div>
                  )}
                  {!isSample && !closed && (
                    <p>{t(
                      "تُرسل المطابقات الجديدة عند إتمام المراجعة إلى ذاكرة التعلّم. لا تُستخدم قبل اعتماد مدير المستودع أو مدير النظام.",
                      "New mappings go to learning review on completion. A warehouse manager or administrator must approve them.",
                      "نئی مطابقت کے لیے گودام کے مدیر یا منتظم کی منظوری ضروری ہے۔"
                    )}</p>
                  )}
                  {doc.status === "reviewed" && data.proposedOnReview && (
                    <p role="status">{t("مقترحات جديدة أُرسلت للمراجعة", "New proposals submitted", "نئی تجاویز")} · {data.proposedOnReview.positions.length + Number(data.proposedOnReview.supplier)}</p>
                  )}
                  {doc.status === "reviewed" && data.learned && (
                    <p role="status">
                      {t("قواعد أصناف جديدة من المراجعة", "New item rules from review", "جائزے سے نئے قواعد")} · {data.learned.positions.length}
                      {data.learned.supplier && t(" · حُفظ اسم المورد", " · Supplier name saved", " · سپلائر کا نام محفوظ")}
                    </p>
                  )}
                  <div className="iv-flex iv-actions">
                    {dirty && <small>{t("احفظ لإعادة التدقيق", "Save to validate", "محفوظ کریں")}</small>}
                    <button disabled={readonly} onClick={() => action("draft")}>
                      {t("حفظ مسودة", "Save draft", "مسودہ")}
                    </button>
                    <button
                      className="primary"
                      disabled={readonly || dirty || noTotals || !data.valid}
                      onClick={() => action("review")}
                    >
                      {t("إتمام المراجعة", "Complete review", "جائزہ مکمل")}
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
