import {useText} from "./core";

export function useTrainingLabels(){
  const {t}=useText();
  const labels:Record<string,string>={
    name:t("اسم النظام","System","نظام"),company:t("الشركة","Company","کمپنی"),
    warehouse:t("المستودع","Warehouse","گودام"),branch:t("الفرع","Branch","شاخ"),
    origin:t("عنوان الموقع الاختباري (اختياري)","Test origin (optional)","آزمائشی ویب سائٹ (اختیاری)"),
    mode:t("طريقة الربط المخططة","Planned method","طریقہ"),language:t("لغة النظام","Language","زبان"),
    browser:t("المتصفح","Browser","براؤزر"),api:"API",hybrid:t("هجين","Hybrid","مشترکہ"),
    draft:t("مسودة","Draft","مسودہ"),reviewed:t("تحت الاختبار","Testing","جانچ"),
    approved:t("معتمد للتدريب","Lab approved","تربیت کی منظوری"),suspended:t("موقوف","Disabled","معطل"),
    review:t("تأكيد مراجعة الخطوات","Confirm review","جائزے کی تصدیق"),
    approve:t("اعتماد إصدار التدريب","Approve lab version","تربیتی ورژن منظور کریں"),
    restore:t("استعادة هذا الإصدار","Restore version","ورژن بحال کریں"),suspend:t("تعليق الإصدار","Suspend","ورژن معطل کریں"),
    demo:t("محاكاة على الشاشة","On-screen demo","اسکرین پر مشق"),video:t("فيديو محلي","Local video","مقامی ویڈیو"),
    watch:t("مشاهدة تبويب","Watch tab","ٹیب دیکھیں"),guide:t("دليل الخطوات","Guided template","رہنما"),
    session:t("صلاحية الجلسة","Session validity","سیشن"),screen:t("شاشة عرض السعر","RFQ screen","پیشکش کی اسکرین"),
    supplier:t("رمز المورد","Supplier code","سپلائر کوڈ"),reference:t("رقم الفاتورة","Invoice reference","انوائس نمبر"),
    date:t("التاريخ","Date","تاریخ"),item:t("رمز الصنف","Item code","شے کوڈ"),
    unit:t("الوحدة","Unit","اکائی"),quantity:t("الكمية","Quantity","مقدار"),price:t("سعر الوحدة","Unit price","قیمت"),
    tax:t("الضريبة","Tax","ٹیکس"),total:t("الإجمالي","Total","کل"),
    preview:t("معاينة طلب عرض السعر","Preview RFQ","درخواست کا جائزہ"),
    attachment:t("إرفاق الأصل التجريبي","Attach sample","نمونہ منسلک کریں"),
    verify:t("مطابقة المرفق","Verify attachment","منسلکہ چیک کریں"),
    normal:t("المسار السليم","Valid document","درست دستاویز"),
    running:t("جارٍ الاختبار","Testing","جانچ جاری ہے"),paused:t("إيقاف مؤقت","Paused","عارضی طور پر روک دیا"),
    manual:t("تحكم يدوي","Manual control","دستی کنٹرول"),stopped:t("توقف الاختبار","Stopped","رک گیا"),
    passed:t("نجح الاختبار","Passed","کامیاب"),blocked:t("توقف عند الاختلاف كما هو مطلوب","Stopped as expected","حسب توقع رک گیا"),
    failed:t("خريطة غير صحيحة، أنشئ إصدارًا مصححًا","Mapping failed. Create a corrected version.","غلط نقشہ، نیا ورژن بنائیں"),
    step:t("تنفيذ خطوة","Step","ایک قدم"),finish:t("تشغيل حتى التوقف","Run until stop","رکنے تک چلائیں"),
    take:t("استلام التحكم","Take control","کنٹرول لیں"),pause:t("إيقاف مؤقت","Pause","وقفہ"),
    resume:t("استئناف","Resume","دوبارہ شروع کریں"),stop:t("إيقاف الاختبار","Stop test","ٹیسٹ روکیں")
  };
  const cases:Record<string,string>={normal:labels.normal,screen:t("تغيّر الواجهة","Changed page","بدلی اسکرین"),
    session:t("انتهاء الجلسة","Expired session","سیشن ختم"),company:t("شركة مختلفة","Wrong company","غلط کمپنی"),
    item:t("صنف مفقود","Missing item","شے غائب"),unit:t("وحدة مختلفة","Wrong unit","غلط اکائی"),
    attachment:t("مرفق مفقود","Missing attachment","منسلکہ غائب")};
  return {t,labels,cases};
}
