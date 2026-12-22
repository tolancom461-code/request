import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { watchTimings, type Measurement } from "../operation-metrics";

const ms = (value?: number) => value === undefined ? "—" : value.toFixed(1);

export function OperationTimings({scope}: {scope:string}) {
  const {i18n} = useTranslation();
  const lang = i18n.language.startsWith("ar") ? 0 : i18n.language.startsWith("ur") ? 2 : 1;
  const [rows, setRows] = useState<Measurement[]>([]);
  useLayoutEffect(() => watchTimings({scope, record: entry => setRows(old => [entry, ...old.slice(0, 19)])}), [scope]);
  const title = ["قياس الأداء بالمللي ثانية", "Performance in ms", "کارکردگی ملی سیکنڈ میں"][lang];
  const headers = [
    ["العملية", "حتى الرد", "الخادم", "الجلسة", "الصلاحيات", "فتح المعاملة", "المعاملة", "إنهاؤها", "التسعير", "انتظار Prisma", "أطول استدعاء", "عدد الاستدعاءات"],
    ["Action", "To headers", "Server", "Session", "Grants", "Open", "Transaction", "Close", "Pricing", "Prisma wait", "Longest call", "Calls"],
    ["عمل", "جواب تک", "سرور", "سیشن", "اجازت", "آغاز", "لین دین", "اختتام", "قیمتیں", "Prisma انتظار", "طویل ترین", "تعداد"],
  ][lang];
  return <details style={{minWidth:0, background:"white", padding:8, borderRadius:8}}>
    <summary style={{cursor:"pointer"}}>{title} ({rows.length})</summary>
    <small>{[
      "آخر 20 استجابة في هذه الشاشة. يتوقف القياس عند وصول ترويسات الرد. تتداخل المدد فلا تجمعها.",
      "Last 20 responses in this view. Timing ends at the response headers. Durations overlap.",
      "آخری 20 جوابات۔ پیمائش ہیڈرز پر ختم ہوتی ہے۔ اوقات کو جمع نہ کریں۔",
    ][lang]}</small>
    <div style={{overflow:"auto",maxHeight:"35vh"}}>
      <table aria-label={title} style={{width:"100%",whiteSpace:"nowrap",textAlign:"start",fontSize:12,borderSpacing:"12px 4px"}}>
        <thead><tr>{headers.map(h=><th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map(({ label, elapsed, phases: p, calls }, index) =>
          <tr key={index}>
            <th scope="row">{label[lang]}</th>
            {[elapsed,p.rom,p.session,p.grants,p.tx_open,p.transaction,p.tx_close,p.pricing,p.db,p.db_max]
              .map((v,i)=><td key={i} dir="ltr">{ms(v)}</td>)}
            <td>{calls ?? "—"}</td>
          </tr>)}</tbody>
      </table>
    </div>
    <button type="button" onClick={()=>setRows([])}>{["مسح القياسات","Clear measurements","پیمائش صاف کریں"][lang]}</button>
  </details>;
}
