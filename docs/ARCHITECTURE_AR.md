# مرجع روم التقني

[فهرس التوثيق](README.md) · [خطة المشتريات](ROM_SMART_PURCHASING_AR.md) · مراجعة الكود المحلي في 2026-12-21

يصف هذا المرجع ما تنفذه ملفات المشروع. يتطلب تأكيد تشغيل ميزة على الخادم معرفة الإصدار المنشور وترحيلاته واختبار الميزة عليه. عند تغيير مسار أو قاعدة عمل، حدّث فقرتها هنا مع رابط التنفيذ والاختبار الذي يثبت السلوك.

## من الشاشة إلى الخادم

تختار [واجهة React](../apps/web/src/App.tsx) الشاشة من [مسارات مساحة العمل](../apps/web/src/workspace-access.ts). إذا تعذر فتح المسار المطلوب، تختار أول مسار مسموح به، وتعرض رسالة عند غياب أي مسار مسموح. يقدّم [خادم NestJS وFastify](../apps/api/src/main.ts) ملفات الواجهة، ويضيف البادئة `/api/v1` إلى جميع مسارات الخادم الواردة أدناه.

| المهمة | مسار الشاشة | مسار الخادم وموضع التنفيذ |
| --- | --- | --- |
| طلب الفرع | [طلبات الفروع](../apps/web/src/components/requisition.tsx) `#/requisitions` | [كتالوج الفرع ومسوداته](../apps/api/src/requisition.controller.ts) تحت `/requisition` و`/requisitions` |
| مراجعة المدير | [الوارد](../apps/web/src/components/operations/inbox.tsx) `#/manager/requisitions` | `GET /operations/inbox` للعرض و[قرارات الطلب](../apps/api/src/manager-approval.controller.ts) تحت `/manager/requests/:requestId` |
| فحص اليومي | [فحص المخزون](../apps/web/src/components/operations/inspection.tsx) `#/warehouse/inspection` | [قراءة الفحص وحفظه](../apps/api/src/operations.controller.ts) عبر `GET` و`POST` على `/operations/inspection` |
| إدارة المستودع | [مركز العمليات](../apps/web/src/components/operations/warehouse.tsx) `#/warehouse/requests` | [تجميع الطلبات وتعديلها](../apps/api/src/operations.service.ts) عبر `/operations/warehouse`، والأسعار عبر `/operations/prices`، والإصدار عبر `/operations/issue` |
| التقارير | [التقارير](../apps/web/src/components/reports-dashboard.tsx) `#/reports` | [القراءة والتصدير](../apps/api/src/reports.controller.ts) تحت `/reports`، ويتطلب التصدير اتصالًا وصلاحية `reports.export` |

تسجّل [وحدة التطبيق](../apps/api/src/app.module.ts) المتحكمات وحارس الوصول ومعالجة الأخطاء ومسارات الدخول والخروج تحت `/auth`. يستخدم [مخزن الجلسات](../apps/api/src/session.service.ts) Redis عند ضبط `REDIS_URL` وإلا يستخدم TiDB. يتحقق [حارس الخادم](../apps/api/src/security.ts) في المسارات المحمية من الجلسة، وحماية CSRF عند الكتابة، وحالة الحساب وجميع الصلاحيات المطلوبة. يقارن `X-ROM-Scope` عند إرساله بنطاق العمل الحالي. وتتحقق الخدمات من نطاق الفروع عند الوصول إلى بياناتها.

## كيف تصل السلة إلى مدير المطاعم

1. تحفظ [مزامنة السلة](../apps/web/src/components/cart-sync.ts) التعديلات محليًا وتعرض أثرها فورًا. يفصل مفتاح التخزين بين المستخدمين والفروع. يعبّر وجود `submitKey` عن طلب تقديم معلّق حتى يؤكد الخادم نجاحه.
2. ترسل [أوامر السلة](../apps/web/src/components/cart-commands.ts) أول بند مع `POST /requisitions` لإنشاء المسودة أو استئنافها. تتوقف شاشة الفرع للمراجعة عند اكتشاف مسودة سابقة بها بنود نشطة لم يرها المستخدم.
3. للمسودة المعروفة، يحفظ `cart-batch` من 2 إلى 100 تعديل دفعة واحدة. عند طلب التقديم يجمع `cart-submit` آخر 1 إلى 100 تعديل مع التقديم في معاملة واحدة. كلاهما تحت `/requisitions/:requestId/`. إذا اكتمل الحفظ مسبقًا، يستخدم العميل `submit` أو `resubmit` للطلب المعاد. يعيد العميل تجربة التعديلات منفردة عند رد الدفعة برمز 400 أو 404 أو 409.
4. تقفل [خدمة الطلبات](../apps/api/src/requisition.service.ts) الطلب عند حفظ [دفعة تعديلات](../apps/api/src/cart-batch.ts). عند تقديم السلة بمفتاح عملية، تقرأ [خدمة التقديم](../apps/api/src/request-submission.service.ts) الطلب المقيّد بصاحبه وبيانات الفرع وإيصال العملية باستعلام واحد داخل المعاملة. تفحص نطاق الفرع قبل قبول الإيصال، وتتحقق من تطابق الحمولة عند إعادة المحاولة. يستمر شرط الحالة ورقم النسخة عند الكتابة. يُحفظ الانتقال إلى `pending_approval` والتدقيق والإشعار معًا. تغطي [اختبارات الإعادة](../tests/offline-submission.test.ts) و[اختبارات التكامل](../tests/phase5-requisition.integration.test.ts) فقدان الرد والتقديم الأول والمعاد.
5. يجمّد [تجهيز البنود](../apps/api/src/request-line-preparation.service.ts) الكمية ومعرّف الصنف ووحدة الصنف ومعاملها في حدث كل تقديم. تظل `submittedAt` للمرّة الأولى. استعمل `submittedOnThisAttempt` و`submissionVersion` لتمييز إعادة التقديم. تختلف هذه الكميات عن الكمية الحالية بعد تعديل المدير.

**عند فحص التأخير** قِس المدة من الضغط حتى وصول تأكيد الفرع، ثم المدة حتى ظهور الطلب في الوارد. راجع طلبات الشبكة المتتابعة وقيمة `Server-Timing` لزمن معالجة كل كتابة على الخادم. ترسل [قناة الأحداث](../apps/api/src/session-events.service.ts) عبر `GET /auth/events` إشارة `workflow-changed` لتحديث العرض، ويعيد العميل قراءة البيانات بصلاحياته.

**عند تحديث التطبيق** تربط الواجهة كل عملية معلّقة بالمستخدم ومفتاح العملية عبر `X-Cart-Actor` و`X-Cart-Operation`. يرفض الخادم العملية برمز 410 إذا اختلف `X-Cart-Generation` عن `2`. يميّز [جيل السلة](../apps/web/src/cart-storage.ts) السلال التجريبية القديمة، ويظل ثابتًا عند نشر تحديث عادي.

## من الاعتماد إلى قائمة الشراء

يطلب [عميل المزامنة](../apps/web/src/sync-contract.ts) تأكيدًا مختصرًا عند اعتماد الطلب عبر `POST /manager/requests/:id/approve` بالترويسة `Prefer: return=minimal`. يعيد [المتحكم](../apps/api/src/manager-approval.controller.ts) المعرّف والحالة والنسخة بعد حفظ القرار والإحالة والإشعارات. يحتفظ العميل الذي لا يرسل الترويسة بالتفاصيل الكاملة. تُكتب حركتا الاعتماد والإحالة في دفعة واحدة لكل من التاريخ والتدقيق مع بقاء الحدثين منفصلين. راجع [اختبارات القرار](../tests/phase6-manager-approval.integration.test.ts).

بعد نجاح [المزامنة في الصفحة](../apps/web/src/workspace-store.ts) يتلقى [صندوق المدير](../apps/web/src/components/operations/inbox.tsx) نطاق الجلسة والمسار والنسخة. يستبعد النسخة المحسومة والأقدم من المعلّق حتى يتجدد العرض. لا يخفي الطلب عند مجرد إدخاله في الطابور. تُبطل الصفحة و[المزامنة الخلفية](../apps/web/src/background-replay.ts) [صفحات التخزين المحلي](../apps/web/src/offline-db.ts) المتأثرة من النطاق نفسه. يبقى طلب الحساب الآخر والنسخة الجديدة بعد إعادة التقديم متاحين. راجع [اختبارات المزامنة](../apps/web/src/workspace-sync.dom.harness.tsx) و[إعادة المحاولة الخلفية](../apps/web/src/background-sync.dom.harness.tsx).

ترتبط نتيجة [لوحة المستودع](../apps/web/src/components/operations/warehouse.tsx) بعنوان الاستعلام الخاص بعرض المفتوح أو الصادر. ينتظر الانتقال إلى السجل بياناته قبل حساب العدادات. يحتفظ تحديث الأسعار بقيم المجموعة نفسها حتى وصول البديل ويزيلها إذا تغيّرت الطلبات أو فشل التحميل. راجع [اختبارات الواجهة](../apps/web/src/components/operations/operations.dom.harness.tsx).

ينقل [اعتماد مدير المطاعم](../apps/api/src/manager-approval.service.ts) الطلب إلى `sent_to_warehouse`. في اليومي يحفظ العامل مسودة الفحص محليًا، ويشترط [التحقق من الفحص](../apps/api/src/operations-domain.ts) كمية ووحدة لكل صنف، ويقبل الصفر. يبدأ الشهري لدى مدير المستودع مباشرة. عند غياب ملف الرصيد يُدخل المدير كميات الشراء يدويًا.

تُحفظ تعديلات المستودع والتوزيع في `WarehouseRun.state` مع الاحتفاظ بقيم البنود الواردة. يتحقق الخادم من رقم المراجعة ويرسل إشعارات التغيير، ويحفظ عند الإصدار نسخة لكل مورد في `WarehouseSheet`. تمنع حالة الإصدار تعديل المجموعة مجددًا. ينشئ [الإصدار](../apps/api/src/operations.service.ts) معرّف `sheetLineId` لكل حصة مورد عند إنشاء السطر فقط، وتُخزّن كمية الشراء بوحدة الأساس. تبقى القائمة السابقة التي لا تحمل المعرّف قابلة للقراءة. لا تستنتج صلة آلية من تطابق الاسم أو ترتيب السطر.

تجمع [خدمة المشتريات](../apps/api/src/purchase.service.ts) الحركات التشغيلية والافتتاحية والتاريخية. تراعي [المقارنة](../apps/api/src/warehouse-prices.ts) وحدة الأساس، وتستبعد السجلات التاريخية غير الصالحة أو ذات التحويل الملتبس أو الضريبة غير المطابقة. يحسب المتوسط بقسمة مجموع المبالغ على مجموع كميات الأساس ثم التحويل لوحدة العرض. عند تكرار مرجع في اليوم نفسه للصنف والمورد تُقدّم الحركة التشغيلية ثم الافتتاحية ثم المستوردة.

## التخزين والعمل دون اتصال

| البيانات | أين تُحفظ وما حدودها |
| --- | --- |
| السجلات المعتمدة | يدير Prisma بيانات الخادم وفق [المخطط](../prisma/schema.prisma). تُجهّز [صور الأصناف](../apps/api/src/item-images.ts) بنسختي WebP للعرض والـPOS ويحفظها [مخزن متوافق مع S3](../apps/api/src/storage.service.ts). |
| جهاز الفرع | يحفظ [IndexedDB عبر Dexie](../apps/web/src/offline-db.ts) الكتالوج والمسودة. يستعمل [تحديث الفرع](../apps/web/src/components/branch-workspace.ts) `GET /requisition/offline` ومؤشر `X-ROM-Catalog` عند توفره. تعتمد [صور الفرع المحلية](../apps/web/public/branch-photos.js) على اكتمال تخزينها مسبقًا. مدة الدخول المحلي في [إعداد الفرع](../apps/web/src/branch-cache.ts) 24 ساعة افتراضيًا ويمكن تقصيرها. |
| العمليات المعلّقة | يحفظ `localStorage` طابور السلة. يستخدم [عامل المزامنة](../apps/web/src/background-replay.ts) [نسخة منفصلة في IndexedDB](../apps/web/src/background-store.ts) لأن العامل لا يقرأ `localStorage`. يعتمد توقيت المزامنة بعد إغلاق التطبيق على دعم المتصفح وجدولته. |
| بقية الشاشات | تخزّن [مساحة العمل](../apps/web/src/workspace-store.ts) صفحات وعمليات محددة حسب النطاق. يقبل [عقد المزامنة](../apps/web/src/sync-contract.ts) مثلًا فحص اليومي وقرارات المدير ورفع الصور. يتطلب حفظ تعديلات مدير المستودع وإصدار القوائم في مركز العمليات اتصالًا بالخادم. |

قد يؤدي مسح بيانات المتصفح إلى فقدان ما لم يصل للخادم. راجع [النسخ المشفّرة](../apps/web/src/pending-backup.ts) و[المجلد المحلي](../apps/web/src/backup-folder.ts) قبل تغيير أسلوب حفظ الطوابير.

## حدود التنفيذ والتحقق

يرتبط [تسجيل الشراء السابق](../apps/api/src/purchase.controller.ts) عبر `/warehouse/requests/:requestId/purchasing/receipts` بتخصيص `PurchaseAllocation`. لا يؤدي إصدار `WarehouseSheet` إلى تسجيل فاتورة. يرد إسناد القوائم للمندوب واعتماد الفواتير الذكية والترحيل والتنبؤ ضمن [خطة المشتريات](ROM_SMART_PURCHASING_AR.md).

- **فحص محلي** من جذر المشروع، راجع [الأوامر](../package.json) وشغّل `pnpm check` و`pnpm test` و`pnpm exec vitest run --config tests/vitest.dom.config.ts` و`pnpm build`. من الاختبارات المباشرة [المزامنة](../tests/offline-submission.test.ts) و[المستودع](../tests/operations-center.test.ts) و[الأسعار](../tests/warehouse-prices.test.ts) و[واجهات العمليات](../apps/web/src/components/operations/operations.dom.harness.tsx).
- **التكامل** يشترط [إعداد الاختبار](../tests/vitest.config.ts) عند تفعيل `RUN_DATABASE_TESTS=1` رابط `TEST_DATABASE_URL` لقاعدة معزولة باسم `REQUEST_verify_` متبوعًا بثماني خانات سداسية عشرية صغيرة. تشمل المراجعة [تقديم الفرع](../tests/phase5-requisition.integration.test.ts) و[قرارات المدير](../tests/phase6-manager-approval.integration.test.ts).
- **تطبيق الترحيلات** بعد نجاح الاختبار والمحاكاة واعتماد المرحلة، راجع [الترحيلات](../prisma/migrations) المعلّقة وتوافقها مع النسخة العاملة. احفظ [نسخة مشفّرة](../scripts/database-snapshot.mjs) وتحقق من فكّها وبصمات الجداول قبل تغيير قاعدة التشغيل. عند تطبيق الترحيلات المعتمدة افحص سجل Prisma وقارن التغيير المتوقع بالحالة السابقة. وثّق النتيجة في [سجل التحقق](TESTS_AR.md). يتطلب فكّ مفتاح النسخة المحلية حساب Windows الذي حفظها. لا تُرفق النسخ الاحتياطية بإصدار التطبيق.
- **نشر التطبيق** افصل نتيجة البناء عن تطبيق الترحيلات ونشر النسخة. يفحص `GET /health/ready` القاعدة ومخزن الجلسات. يتطلب إثبات دورة الطلب تجربة حسابات الاختبار وتسجيل رقم الطلب وحالته في كل محطة.
