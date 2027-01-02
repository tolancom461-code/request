// No free text or values may leave the reader. Recognize labels, never instructions.
function normalize(text:string){
  return text.normalize("NFKC").toLowerCase().replace(/[\p{M}ـ]/gu,"")
    .replace(/[أإآٱ]/g,"ا").replace(/[ىی]/g,"ي").replace(/ة/g,"ه")
    .replace(/[^\p{L}\p{N}]+/gu," ").trim();
}
const privateTerms=[
  "كلمة المرور","كلمة السر","كلمه مرور","تسجيل الدخول","تسجيل دخول","اسم المستخدم","رمز التحقق","رمز المرور",
  "رمز التفعيل","كود التحقق","رمز سري","مفتاح الوصول","بيانات الدخول","رقم سري","كلمة مرور","كلمة سر",
  "password","passcode","sign in","log in","authentication","verification code","username","security code",
  "access token","api key","secret","one time code","پاس ورڈ","لاگ ان"
].map(term=>normalize(term).replaceAll(" ",""));
const labels:Record<string,string[]>={
  session:["صلاحية الجلسة","جلسة نشطة","session validity","active session","session valid"],
  company:["الشركة","اسم الشركة","company"],
  screen:["عرض سعر","عرض السعر","طلب عروض أسعار","request for quotation","rfq","quotation"],
  supplier:["المورد","مورد","supplier","vendor"],
  reference:["رقم الفاتورة","مرجع الفاتورة","invoice number","invoice reference","invoice no"],
  date:["التاريخ","تاريخ","date"],
  item:["الصنف","رمز صنف","اسم صنف","item","sku","product code"],
  unit:["الوحدة","وحدة القياس","unit","uom"],
  quantity:["الكمية","كمية","quantity","qty"],
  price:["سعر الوحدة","سعر","السعر","unit price","price"],
  tax:["الضريبة","ضريبة","vat","tax"],
  total:["الإجمالي","إجمالي","المجموع","total"],
  preview:["معاينة","preview"],
  attachment:["إرفاق","إضافة مرفق","رفع المرفق","attach","upload attachment","attachment"],
  verify:["مطابقة المرفق","التحقق من المرفق","verify attachment","check attachment"]
};
const terms=Object.entries(labels).flatMap(([field,list])=>list.map(term=>({field,term:" "+normalize(term)+" "})))
  .sort((a,b)=>b.term.length-a.term.length);
export type Observation={blocked:boolean;fields:string[]};
export function classifyFrame(text:string):Observation {
  const all=normalize(text),compact=all.replaceAll(" ","");
  if(privateTerms.some(term=>compact.includes(term))||/\b(otp|pin|2fa|mfa|totp|token)\b/.test(all)||
    /[●•*]{3}|@|[0-9٠-٩]{6,}/u.test(text))return {blocked:true,fields:[]};
  const fields=new Set<string>();
  for(const row of text.split(/\r?\n/)){
    let line=" "+normalize(row)+" ";
    if(!line.trim())continue;
    for(const entry of terms)if(line.includes(entry.term)){
      fields.add(entry.field);
      line=line.replaceAll(entry.term," ");
    }
  }
  if(fields.has("preview"))fields.delete("screen");
  if(fields.has("verify"))fields.delete("attachment");
  return {blocked:false,fields:[...fields]};
}

// A form with several visible labels is not evidence of an ordered sequence.
export function transitions(){
  let previous=new Set<string>();
  const seen=new Set<string>();
  return ({blocked,fields}:Observation)=>{
    if(blocked)return;
    const changed=fields.filter(field=>!previous.has(field));
    previous=new Set(fields);
    if(changed.length!==1||seen.has(changed[0]))return;
    seen.add(changed[0]);
    return changed[0];
  };
}
export function samples(duration:number){
  if(!Number.isFinite(duration)||duration<=0||duration>1800)throw new Error("duration");
  const count=Math.min(120,Math.ceil(duration/2));
  return Array.from({length:count},(_,i)=>Math.min(duration*.999,(i+.25)*duration/count));
}
