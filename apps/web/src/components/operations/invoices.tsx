import { useState, useEffect, useRef } from "react";
import { workspaceFetch } from "../../workspace-store";
import { Modal, read, useText } from "./core";
import "./invoices.css";
const endpoint = "/api/v1/invoices";
type MapRow = Record<string, any>;
const get = <T = MapRow,>(part: string) => read<T>(endpoint + part, { cache: "no-store" });
async function send(path: string, value: unknown) {
  const { csrfToken } = await read<{ csrfToken: string }>("/api/v1/auth/csrf", { cache: "no-store" });
  const file = value instanceof FormData;
  return read<MapRow>(endpoint + path, {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken, ...(file ? {} : { "Content-Type": "application/json" }) },
    body: file ? value : JSON.stringify(value),
  });
}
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
    reviewed: t("تمت المراجعة", "Reviewed", "مکمل"),
    supplier: t("اسم المورد بالأصل", "Supplier", "سپلائر"),
    supplierCode: t("رمز المورد", "Supplier code", "کوڈ"),
    taxNumber: t("الرقم الضريبي", "Tax ID", "ٹیکس نمبر"),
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
    similar: t("اقتراح بالاسم أو الكود", "Suggested match", "تجویز"),
    header: t("بيانات الفاتورة أو المورد", "Header or supplier", "تفصیلات"),
    supplierConflict: t("تعارض هوية المورد", "Supplier conflict", "سپلائر کا تضاد"),
    history: t("الإذن التاريخي", "Historical purchase", "سابقہ خریداری"),
    item: t("مطابقة الصنف", "Match item", "شے کا انتخاب"),
    amount: t("الكمية أو السعر أو الخصم", "Check quantity, price and discount", "رقم"),
    lineTotal: t("فرق في حساب السطر", "Line mismatch", "فرق"),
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
        ? t("بحث برقم الإذن", "Find purchase number", "حوالہ")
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
function Original({ files, line }: { files: MapRow[]; line?: MapRow }) {
  const { t } = useText(),
    [index, pick] = useState(0),
    [url, set] = useState(""),
    [failed, fail] = useState(false),
    [zoom, size] = useState(100),
    [angle, turn] = useState(0);
  const file = files[index] || files[0],
    pdf = file.mime === "application/pdf";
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
    workspaceFetch(endpoint + "/file/" + file.id, { cache: "no-store" })
      .then(async r => {
        if (!r.ok) throw Error();
        const blob = await r.blob();
        if (active) {
          src = URL.createObjectURL(blob);
          set(src);
        }
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [file.id]);
  const box = line?.box;
  return (
    <section className="iv-source">
      <div className="iv-flex">
        <select aria-label={t("الأصل", "Original", "اصل")} value={index} onChange={e => pick(+e.target.value)}>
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
          <a href={url} download={file.name}>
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
            <img alt={file.name} src={url} />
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
export function RuleInbox() {
  const { t } = useText(),
    [rows, set] = useState<MapRow[] | null>(null),
    [error, fail] = useState(false),
    [busy, lock] = useState(false);
  async function load(row?: MapRow, status?: string) {
    lock(true);
    fail(false);
    try {
      if (row) await send("/rules/" + row.id, { status });
      set(await get<MapRow[]>("/rules"));
    } catch {
      fail(true);
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <button className="link" disabled={busy} onClick={() => load()}>
        {t("قواعد الفواتير", "Invoice rules", "انوائس قواعد")}
      </button>
      {error && <span role="alert">{t("تعذر التحديث", "Update failed", "ناکام")}</span>}
      {rows && (
        <Modal title={t("مراجعة قواعد الموردين", "Review rules", "قواعد")} close={() => set(null)}>
          {!rows.length && t("لا توجد مقترحات", "No proposals", "کوئی تجویز نہیں")}
          {rows.map(r => (
            <section className="iv-rule" key={r.id}>
              <strong>
                {r.supplier.supplierName} · {r.invoice.number} · #{r.position}
              </strong>
              <p>
                {[r.source.name, r.source.brand, r.source.pack, r.source.barcode, r.source.code, r.source.unit]
                  .filter(Boolean)
                  .join(" · ")}{" "}
                ← {r.item.nameAr} ({r.item.sku}) × {r.factor} {r.baseUnit.nameAr}
              </p>
              {r.effective.slice(0, 10)}{" "}
              <button className="btn" disabled={busy} onClick={() => load(r, "approved")}>
                {t("اعتماد القاعدة", "Approve rule", "منظور")}
              </button>{" "}
              <button disabled={busy} onClick={() => load(r, "rejected")}>
                {t("رفض", "Reject", "رد")}
              </button>
            </section>
          ))}
        </Modal>
      )}
    </>
  );
}

export function InvoicePage({ live }: { live: boolean }) {
  const { t, labels } = useLabels(),
    [term, search] = useState(""),
    [status, filter] = useState(""),
    [page, go] = useState(1),
    [reload, bump] = useState(0),
    [list, put] = useState<MapRow>(),
    [doc, open] = useState<MapRow>(),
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
        ? t("تغيرت النسخة أو سبق توثيق المرجع، أعد فتح الفاتورة", "Conflict or duplicate, reopen", "دوبارہ کھولیں")
        : t("تعذر إتمام العملية. راجع الحقول والاتصال.", "Check fields and connection", "تفصیلات اور رابطہ دیکھیں")
    );
  };
  const apply = (v: MapRow) => {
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
  const upload = (files: File[]) =>
    run(async () => {
      const results: string[] = [];
      const groups = join ? [files] : files.map(f => [f]);
      for (const [i, group] of groups.entries()) {
        msg(t("جارٍ رفع وحفظ", "Saving", "محفوظ") + " " + (i + 1) + " / " + groups.length);
        const form = new FormData();
        for (const f of group) form.append("file", f);
        try {
          const v = await send("", form);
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
    set(v);
    change(true);
  };
  const line = data?.items[selected];
  const chooseSupplier = (x: MapRow) =>
    data &&
    edit({
      ...data,
      romSupplier: x.supplierName,
      supplierId: x.id,
      items: data.items.map((l: MapRow) => ({ ...l, confirmed: false, propose: false })),
    });
  const editLine = (v: MapRow) => {
    if (data)
      edit({
        ...data,
        items: data.items.map((x: MapRow, i: number) =>
          i === selected
            ? {
                ...x,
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
              if (item) editLine(k === "unit" ? { ...field, factor: null } : field);
              else
                edit({
                  ...data,
                  ...field,
                  ...(["supplier", "supplierCode", "taxNumber"].includes(k)
                    ? {
                        supplierId: null,
                        romSupplier: null,
                        supplierAlternatives: [],
                        items: data.items.map((l: MapRow) => ({ ...l, confirmed: false, propose: false })),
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
        dirty &&
        !confirm(t("ترك التعديلات غير المحفوظة؟", "Discard unsaved edits?", "تبدیلیاں چھوڑیں؟"))
      )
        return;
      await send(path, {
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
      });
      apply(await get(path));
      msg(name === "read" ? "" : t("تم الحفظ", "Saved", "محفوظ"));
    });
  const readonly = busy || doc?.status === "reviewed" || doc?.status === "queued";
  const selectedFile = doc?.files?.map((f: MapRow) => f.name).join(" · ");
  const counts = Object.fromEntries((list?.counts || []).map((x: MapRow) => [x.status, x._count]));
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
            <small>{t("أو اسحب الملفات هنا", "Drop files here", "فائلیں")} · PDF / JPG / PNG / WebP · 10 MB</small>
            {list?.admin && (
              <details>
                <summary>{t("تهيئة القراءة", "Reader settings", "ترتیبات")}</summary>
                <p>
                  {list.settings.provider || "—"} · {list.settings.model || "—"} · {list.settings.storage} ·{" "}
                  {t("المحاولات", "Attempts", "کوششیں")} {list.settings.attempts}
                </p>
                <button
                  disabled={busy || !list.settings.enabled}
                  onClick={() =>
                    run(async () =>
                      msg((await send("/probe", {})).ok ? t("الاتصال متاح", "Connected", "متصل") : labels.failed)
                    )
                  }
                >
                  {t("اختبار الاتصال", "Test connection", "جانچ")}
                </button>
              </details>
            )}
          </section>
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
              {["", "received", "queued", "attention", "draft", "reviewed", "duplicate", "failed"].map(k => (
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
                placeholder={t("رقم أو مورد أو صنف أو تاريخ", "Number, supplier, item or date", "تلاش")}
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
                  <strong>{x.supplierName || x.files[0].name}</strong>
                  <span>
                    {x.reference} · {x.issuedOn?.slice(0, 10)}
                  </span>
                  <span>{labels[x.status]}</span>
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
                if (!dirty || confirm(t("تجاهل التعديلات غير المحفوظة؟", "Discard edits?", "ترمیم چھوڑیں؟"))) {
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
            <strong>{labels[doc.status]}</strong> {selectedFile}
            {doc.status === "failed" && doc.jobs[0]?.error && (
              <span role="alert">{labels[doc.jobs[0].error] || doc.jobs[0].error}</span>
            )}
            <button
              disabled={readonly || !list?.settings.enabled}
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
              disabled={readonly || !doc.versions.some((x: MapRow) => x.kind === "raw_json")}
              onClick={() => action("process")}
            >
              {t("إعادة مطابقة المحفوظ", "Rematch saved JSON", "دوبارہ ملائیں")}
            </button>
          </div>
          <div className="iv-split">
            <Original files={doc.files} line={line} />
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
                        run(async () => show(JSON.stringify(await get(path + "/version/" + v.version), null, 2)))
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
                  <button disabled={!json || readonly} onClick={() => action("import")}>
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
                                                [k]: !value ? null : k === "invoiceNumber" ? value : Number(value),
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
                    <details open={!!data.history}>
                      <summary>
                        {labels.history} {data.history}
                      </summary>
                      <Lookup kind="history" onPick={x => edit({ ...data, history: x.number })} />
                      {data.history && <button onClick={() => edit({ ...data, history: null })}>×</button>}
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
                      <strong>{!dirty && l.calc.problems.length === 0 ? "✓" : "○"}</strong>
                    </button>
                  ))}
                  <fieldset disabled={readonly}>
                    {line && (
                      <div className="iv-line">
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
                                    beforeDiscount: t("قبل خصم البند", "Before line discount", "رعایت سے پہلے"),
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
                            editLine({ included: e.target.value === "null" ? null : e.target.value === "true" })
                          }
                        >
                          <option value="null">{t("نوع السعر", "Price type", "قسم")}</option>
                          <option value="true">{t("شامل الضريبة", "Inclusive", "بشمول ٹیکس")}</option>
                          <option value="false">{t("قبل الضريبة", "Exclusive", "بغیر ٹیکس")}</option>
                        </select>
                        <h4>
                          {line.romName || labels.item} · {labels[line.evidence] || line.evidence}{" "}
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
                              {x.name} · {x.sku}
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
                          {(
                            line.units ?? line.alternatives?.find((a: MapRow) => a.id === line.itemId)?.units
                          )?.map((u: MapRow) => (
                            <button
                              key={u.unit.nameAr}
                              onClick={() => editLine({ unit: u.unit.nameAr, factor: u.conversionFactorToBase })}
                            >
                              {u.unit.nameAr} × {u.conversionFactorToBase}
                            </button>
                          ))}
                        </div>
                        {fields(["factor"], true)}
                        <p>
                          {line.base} ·{" "}
                          {!dirty && !noTotals && line.calc?.price != null && (
                            <>
                              {line.calc.quantity} × {line.calc.price} ·{" "}
                              <span
                                title={[data.romSupplier, line.lastDate, line.lastQuantity, line.base].join(" · ")}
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
                        <label>
                          <input
                            type="checkbox"
                            checked={!!line.propose}
                            onChange={e => editLine({ propose: e.target.checked, confirmed: line.confirmed })}
                          />
                          {t("اقتراح قاعدة للمستقبل", "Propose rule", "قاعدہ تجویز کریں")}
                        </label>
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
                          edit({ ...data, items: data.items.filter((_: unknown, i: number) => i !== selected) });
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
                          data.errors.includes("currency") || data.items.some((x: MapRow) => x.calc?.returned) ? (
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
                        {data.items.filter((l: MapRow) => l.calc.problems.length).length}
                      </p>
                      <p className="iv-error">
                        {data.errors.map(issue).join(" · ")} {data.duplicate}
                      </p>
                    </>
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
