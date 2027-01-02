# قاموس بيانات روم

[فهرس التوثيق](README.md) · [البنية التقنية](ARCHITECTURE_AR.md) · [الصلاحيات](ACCESS_AR.md)

يصف القاموس [مخطط Prisma في المشروع](../prisma/schema.prisma). يوضح مكان المعلومة وما يرتبط بها. التحقق من مطابقة قاعدة منشورة يحتاج فحصًا مستقلًا. في 2026-12-30 تأكد تطبيق الترحيلين 24 و25 على قاعدة التشغيل. يقتصر [فحص الجداول والعلاقات](TESTS_AR.md) في هذه الجولة على هذين الترحيلين.

## فهرس الصور ونطاق الشيف · IMG-007 وCHEF-002

يحفظ [فهرس الجهاز](../apps/web/src/photo-library.ts) في IndexedDB ضمن `rom-photo-library.inventory` معرّف الحساب وبصمة صلاحياته والإصدار ومفاتيح الملفات المحلية. تبقى الملفات في Cache Storage. تُقرأ روابط الفروع والطلبات والإسنادات ومطابقات المسودات من الجداول الحالية دون مخطط إضافي. اقتصر تعديل التشغيل على إزالة إسنادات حسابَي الشيف للفرعين من `user_branch_scopes` وتوثيقها في `audit_logs`. لا تعديل في الأصناف أو الطلبات أو المخزون.

## تغييرات كتالوج الفروع · CAT-001

يضيف [الترحيل 27](../prisma/migrations/20261230160000_catalog_changes/migration.sql) جدولين دون تعديل الأصناف أو روابطها أو السلال. يبدأ العداد عند الصفر وتبني أول قراءة نسخة كاملة، فلا يلزم استيراد سابق.

- يحتفظ `catalog_revision` بصف واحد رقم 1. تزيد [خدمة السجل](../apps/api/src/catalog-changes.ts) العداد وتضيف الحدث في المعاملة نفسها التي تعدّل البيانات. يضمن قفل الصف ترتيب تثبيت التغييرات، ويُلغي التراجع الحدث والتعديل معًا. تشترك كتابات الكتالوج في هذا القفل، ويجب مراقبة انتظار الكتابات عند الاستيراد المتزامن.
- المفتاح الأساسي `catalog_changes.revision` يفهرس القراءة بعد آخر نسخة. يشير `branch_id` إلى الفرع المتأثر أو يكون فارغًا للتغيير المشترك. تحمل `item_ids` معرّفات الأصناف دون صور أو أسعار، ومصفوفة فارغة لتحديث إعدادات العرض وحدها. تعني قيمة SQL NULL أن المطلوب نسخة كاملة للنطاق المتأثر. لا يوجد اعتماد على بقاء روابط محذوفة.
- بعد تجاوز 2048 حدثًا يُحذف الأقدم كل 256 تحديثًا مع الاحتفاظ بآخر 2048. السجل مخصص للمزامنة وتبقى سجلات التدقيق مستقلة. يجب أن تسجل أدوات الاستيراد التي تعدّل البيانات مباشرة حدثًا في المعاملة نفسها. التعديل خارج هذه المسارات لا يولّد حدثًا تلقائيًا.

طُبّق الترحيل على قاعدة التشغيل في 2026-12-30 وتحققنا من الجدولين والمفتاحين والعداد في [سجل التحقق](TESTS_AR.md). يتطلب استخدام السجل نشر الخادم المحدّث. عند الرجوع إلى الخادم السابق يمكن إبقاء الجدولين، ثم أعد تشغيل جميع نسخ الخادم بعد أي فترة كتابة بإصدار قديم حتى تُبنى نسخ جديدة. راجع [اختبار السجل](../tests/catalog-journal.integration.test.ts).

## طابور تحويل الصور · IMG-001

يضيف [الترحيل 25](../prisma/migrations/20261229200000_image_jobs/migration.sql) جدولين للرفعات الجديدة دون تغيير صور سابقة.

- يحفظ `image_jobs` نوع العمل `kind` ومعرّف السجل `owner_id` ومفتاح الأصل أو مراجعة الشعار أو بصمة ملف الفاتورة في `source`. يُكتب الطلب في معاملة ربط الصورة. يفهرس `run_at` مع المعرّف لقراءة المستحق ويستخدم `attempts` لمنع عامل قديم من اعتماد نتيجة بعد انتهاء حجزه. يتحقق المعالج من بقاء السجل ومطابقة مرجعه قبل النشر. تُزال المهمة عند النجاح أو زوال الحاجة إليها، وتبقى بعد الفشل المؤقت.
- يضيف IMG-004 مهمتَي `logo_archive` و`invoice_archive` إلى الطابور نفسه دون ترحيل. يحمل `source` بصمة SHA-256 للأصل و`owner_id` معرّف الفرع أو ملف الفاتورة. يشتق روم مسار النسخة في المخزن من المعرّف والبصمة. تبقى `invoice_parts` وحقول الشعار مرجع التشغيل. لا تعبّئ أداة النسخ التاريخي `invoice_files.object_key` أو `invoice_previews` ولا تغيّر مسودات الفواتير.
- تتولى [أداة تجهيز العرض](../scripts/prepare-display-images.ts) في IMG-005 عملية منفصلة. تحفظ بايتات الشعار المتاحة قبل تغيير صيغة العرض في تحديث واحد مشروط بالمراجعة والصورة الحالية. تملأ `invoice_previews` من الملفات المصوّرة في القاعدة، وتعيد قراءة البصمة والأصل. لا تغيّر حقول الفواتير أو البنود أو الأسعار أو مرجع الملف، ولا تتطلب ترحيلًا.
- يحفظ `invoice_previews` معاينة واحدة لكل `invoice_files.id` وبصمتها الخاصة. يكتب [مصدر الفاتورة](../apps/api/src/invoice-source.ts) إما البايتات في القاعدة أو مفتاحًا في مخزن الفواتير الخاص بحسب مكان الأصل. يزول صف المعاينة بحذف صف الملف. تبقى أجزاء الأصل وبصمته ونسخ JSON دون تغيير.
- يبقى مصدر صور الأصناف والشيف في مخزن الصور مع مشتقاته بعد التحويل. يشير `items.image_object_key` أو `chef_photos.object_key` للأصل أثناء الانتظار ثم للنسخة الجاهزة. يحلّ الشعار المحوّل محل النسخة المصغّرة في `branch_pos_settings.logo_data_url`. يضيف [الترحيل 26](../prisma/migrations/20261230110000_logo_original/migration.sql) العمود الاختياري `branch_pos_settings.logo_original` من النوع MEDIUMBLOB. يحمل أصل الشعار الحالي من الرفعات الجديدة حتى استبداله أو حذفه. لا يغيّر الترحيل الشعارات السابقة. لا يستعيد أحجامًا مفقودة، والعميل القديم يرسل النسخة المصغّرة فقط.

## وصفات الشيف وطلب مكونات التست · CHEF-001

يضيف [الترحيل الرابع والعشرون](../prisma/migrations/20261229160000_chef_workspace/migration.sql) أربعة جداول ويحدّث اسم الدور ومنح `chef.manage`. لا يغيّر أرقام الطلبات أو إسنادات الفروع.

| الجدول | العلاقة وقاعدة الحفظ |
| --- | --- |
| `chef_recipes` | إصدار لفرع واحد. يتفرّد رقم الإصدار داخل `family`، وتمنع `revision` الكتابة فوق مراجعة أحدث. تضم `lines` معرّف المكوّن ونوعه واسمه في الوصفة والسوق والكمية والوحدة ومفتاح الصورة، وتحفظ `photos` معرّفات صور التجربة بالترتيب. |
| `chef_trials` | مكوّن تجريبي اسمه فريد داخل الفرع مرتبط بوحدة وصورة. يبقى `item_id` فارغًا حتى الاعتماد النهائي الذي يحوّله تلقائيًا، مع دعم التحويل اليدوي للإصدارات القديمة المعتمدة. |
| `chef_photos` | مفتاح للصورة في التخزين مع الفرع. يتحقق الخادم من انتماء الصور المشار إليها داخل JSON للفرع. |
| `chef_purchases` | رقم فريد وطلب واحد لكل إصدار، مع نسخة من المكونات وقياسات العامل وخطة السحب والشراء ونتائج المندوب. يرتبط الشيف والمندوب بجدول المستخدمين عبر `chef_id` و`agent_id` وفهرسين مع الحالة. يسجل `workflow` التحويل والمستلم والبلاغ والقرار، ويحتفظ التدقيق بالحركات المتتابعة. |

[ترحيل 28](../prisma/migrations/20261230190000_meal_workflow/migration.sql) يترك حقول الطلبات القديمة فارغة ولا يعيد توجيهها. يتبع [المسار الجديد](../apps/api/src/meal-workflow.ts) الفحص `checking` ثم التخطيط `planning` والشراء الاختياري `shopping` والتحويل `transfer` والاستلام `receipt`. يعيد التعذر الطلب للتخطيط، ويعيد الاختلاف الطلب للعامل `correction`. يبدأ `testing` بعد الاستلام، يتبعه `review` ثم `approved` أو `revise` أو `rejected`. تتطابق حالة الإصدار والطلب الجديد. يحفظ سجل التدقيق معرّف المنفذ وتوقيت كل انتقال. لا تتغير تكاليف المشتريات أو أرصدة المستودع المحاسبية.

## نسخ فاتورة المشتريات · SP-004

يضيف [ترحيل مساحة الفواتير](../prisma/migrations/20261226170000_invoice_workspace/migration.sql) سبعة جداول. يربط `invoices` الرقم الداخلي Inv وبصمة مجموعة الملفات والمورد والإذن التاريخي الاختياري. يحمي رقم النسخة من الكتابة المتزامنة وتمنع فريدة مفتاح المراجعة اعتماد مرجع المورد مرتين. تحوي `invoice_files` ترتيب الأصول والبصمة والحجم والموقع. تحفظ `invoice_parts` أجزاء حتى 512 كيبيبايت عند استخدام القاعدة. تُفحص بصمة المحتوى عند القراءة.

يتتبع `invoice_jobs` حالة القراءة والمحاولات والاستهلاك. يحفظ `invoice_revisions` الفاعل والتوقيت لكل نسخة. تسبق `raw_json` المطابقة في معاملة مستقلة ثم `processed_json` ثم نسخ `draft` والتثبيت `reviewed_json`. تُستبدل بنود البحث الحالية في `invoice_lines` ضمن معاملة حفظ النسخة المعالجة. يحفظ `invoice_rules` اقتراح الموظف ومصدره والمورد والصنف ووحدة الأساس والمعامل والسريان والقرار. لا تعدّل هذه العمليات قيود الشراء أو الملخصات. راجع [خدمة الحفظ](../apps/api/src/invoice.service.ts).

يضيف [ترحيل الذاكرة ومسودات الشراء](../prisma/migrations/20261227140000_invoice_memory/migration.sql) فهرس `invoices.grand_total` ويملأ الإجمالي المطبوع من النسخة الحالية المعالجة أو المسودة أو المراجعة عند سلامة الرقم. يُترك المجهول فارغًا. لا يحوّل المستندات السابقة إلى مشتريات. ترتبط `invoice_purchase_drafts` برقم الفاتورة الداخلي وبنسخة مراجعتها عبر مفتاح مركب، وتُحفظ لقطة واحدة للمورد والأصناف والكميات الأصلية والأساسية والتكاليف والضريبة والمجاميع. لا تحمل المسودة رقم إذن خارجي. تبقى مواضع سطور الإذن وتفسيرها وشواهدها في نسخة المراجعة التاريخية.

يضيف [الترحيل 29](../prisma/migrations/20261231173000_invoice_posting/migration.sql) جدول `invoice_cost_lines` ومنحة `invoice.approve` لمدخل البيانات ومدير النظام، دون اعتماد المسودات السابقة. يرتبط السطر بالفاتورة ونسخة اعتمادها والمورد والصنف ووحدة الأساس. يحفظ الكمية الأساسية والصافي قبل الضريبة والتكلفة وتاريخ الشراء والمرجع. تربط نسخة القرار في `invoice_revisions` الموظف والتوقيت والسبب ونسخة المراجعة بالقرار.

يتفرّد `active_key` بالفاتورة وموضع السطر الساري. عند الاستبدال أو الإلغاء يُفرّغ المفتاح وتُسجّل نسخة العكس في `reversed_version` وتبقى السطور القديمة محفوظة. فتح التصحيح يزيل مؤشر المسودة دون المساس بنسخة المراجعة أو آخر أثر سارٍ. يمنع [حارس البطاقات](../apps/api/src/master-data-integrity.service.ts) تغيير وحدة الأساس ذات تاريخ التكلفة.

يضيف [الترحيل 30](../prisma/migrations/20270102103000_purchase_variances/migration.sql) سبب الشراء المستقل الاختياري `outside_reason` على سطر التكلفة وجداول المقارنة التالية.

- `invoice_purchase_shares` يربط التكلفة بالقائمة ومعرّف السطر داخل لقطة الإصدار ويحفظ الكمية بوحدة الأساس ونصيبها الصافي. يبقى سجل التوزيع بعد عكس التكلفة ويُستبعد من المجاميع. لا يُعاد تصنيف فواتير قديمة بلا توزيع أو سبب تلقائيًا.
- `purchase_variance_decisions` يحتفظ بمعرّف العملية والهدف وبصمة العرض ولقطة الأدلة والقرار والكمية والسبب والمنفّذ والوقت. الهدف هو القائمة والسطر أو سطر التكلفة المستقل. تُقرأ القرارات بترتيب الأحدث لكل هدف.
- `purchase_variance_policies` يخصّص لكل نطاق صنف أو فئة سجلًا بنسبتين وسقف قيمة اختياري ورقم مراجعة لمنع الكتابة المتعارضة. لا يغيّر هذا الترحيل الصلاحيات أو أرصدة المخزون.

يضيف [الترحيل 31](../prisma/migrations/20270102150000_training_center/migration.sql) جدول `training_systems` بإعدادات المحاكاة وحالة التفعيل ورقم المراجعة وتفرّد الاسم مع الشركة. يرتبط `training_lessons` بالبيئة ويتفرد لكل نظام ومهمة وإصدار، ويحتفظ بالمصدر وخريطة الخطوات وحالة المراجعة وآخر اختبار ونتائج الحالات. تحفظ علاقتان بالمستخدم صاحب كل بطاقة ودرس. تسجّل الانتقالات في `audit_logs` في المعاملة نفسها. يقبل [مخطط الدرس](../apps/api/src/training.ts) المصادر `demo` و`guide` و`video` و`watch` في JSON القائم. تتطلب المشاهدة 15 خطوة مرتبة خلال 600 ثانية. يُحفظ معرّفا المصدر والهدف وطريقة الربط والثانية للخطوة. لا تُخزّن اللقطات والنصوص المستخرجة والفيديو ومفاتيح الاتصال، ولا يوجد ارتباط بالفواتير الفعلية. لا يلزم ترحيل إضافي.

يربط `invoice_supplier_rules` المقترح بالفاتورة والنسخة والمورد. تحفظ القاعدة صورة الحقول النصية ومفتاح الهوية وتاريخ السريان. يُملأ `active_key` للقاعدة المعتمدة وحدها ويُفرّغ عند السحب. تُحفظ هوية صاحب قرار السحب ووقته في جدولي قواعد المورد والصنف دون محو الاعتماد. لا تُعدّل بطاقات الموردين أو الأصناف.

يمكن أن تكون نسخة الاقتراح `draft` أو `reviewed_json`. تسجّل `submittedRules` في نسخة الإرسال المبكر نوع الاختيار ومواضع البنود المطلوبة، وقد يكون لبعضها قاعدة قائمة. للعينة المستقلة تحمل النسخة الأولى النوع `sample` بدل `received` مع بقاء حالة الاستلام العادية. تحمل نسخة المراجعة النهائية للعينة نتيجة `evaluation` أو سبب تعذر المقارنة. تستخدم هذه التغييرات أعمدة JSON والنوع الحالية بلا ترحيل. راجع [حساب العينة](../apps/api/src/invoice-evaluation.ts).

يضيف [الترحيل 23](../prisma/migrations/20261228120000_invoice_buyer/migration.sql) صف إعداد المؤسسة رقم 1 في `invoice_buyer_settings` برقم ضريبي فارغ حتى التهيئة. يقرأ [الخادم](../apps/api/src/invoice.controller.ts) الإعداد من قائمة الفواتير للإدارة فقط ويحفظه عبر `POST /api/v1/invoices/buyer` مع `taxNumber` و`revision`. يرفض نسخة متقادمة ويكتب زيادة الإصدار وسجل `buyer_tax_changed` في معاملة واحدة دون الرقم في السجل. لا يتغير نطاق الفروع ولا تُجدول العملية دون اتصال. لا يغير الترحيل الفواتير السابقة.

يُقرأ آخر سجل `supplier_confirmed` للفاتورة من `audit_logs`، وتظهر علامة التأكيد فقط عند تطابق معرّف المورد ورقم النسخة في `afterData`. لا يغيّر السجل المسودة أو قواعد التعلّم أو الأسعار.

يضيف [الترحيل 22](../prisma/migrations/20261227180000_invoice_search/migration.sql) حقل `invoice_jobs.provider_response` النصي لجسم رد استخراج DeepSeek الناجح قبل فك JSON. الحقل داخلي وقد يحتوي على بيانات الفاتورة كاملة. لا يُعاد إنشاء الردود السابقة من النسخ المطبّعة. يسبق الترحيل تشغيل الخادم المحدّث.

- تربط `supplier_aliases` الاسم اليدوي أو قاعدة الفاتورة بمورد واحد دون نسخ بطاقته. يضمن `manual_key` تفرد الإضافة اليدوية ويميز `rule_id` أصل الاسم المتعلّم. يتوقف استخدامه عند سحب القاعدة. لا تتبدل النسخ السابقة.
- تحفظ `supplier_search_terms` و`item_search_terms` مفاتيح بحث مركبة من بصمة نوع الحقل وقيمته بعد التطبيع ومعرّف البطاقة. يحدثها روم في معاملة حفظ البطاقة أو تفعيل بيانات الاستيراد. عند الإقلاع يفحص [مُعدّ الفهارس](../apps/api/src/invoice-search.ts) البطاقات والقواعد المعتمدة والمسودات التي تفتقد سجلات البحث على دفعات تصل إلى 100 لكل نوع. لا يعيد بناء الموجود تلقائيًا عند تعديل الاسم مباشرة خارج التطبيق.
- يفهرس `invoice_match_targets` الاسم، بما فيه أجزاء الرأس ثنائي اللغة، مع معرّف الفاتورة ونسختها. يُسجَّل معرّف صاحب قرار الاسم ووقت طلب إعادة الفحص. يُستبدل الهدف عند حفظ نسخة جديدة ويُزال عند حسم المورد. لا تنتقل قيمة شراء إلى الملخصات بهذه الخطوة.

تُحفظ نسخة JSON الكاملة بعد توحيد صيغة رد DeepSeek وقبل مطابقة الدليل. يبقى الملف المرفوع مرجع المراجعة. يحوي `invoice_jobs.usage` عدد إحداثيات الصور المستبعدة عند وجودها في `discardedBoxes`. يسجل حقل الخطأ رمزًا يميّز طول الرد أو تركيبه أو حقوله أو صفحاته أو غياب هوية البنود. تُحفظ اقتراحات الموردين ووحدات البدائل ضمن النسخة المعالجة ولا تغيّر بطاقات الدليل. لا يلزم ترحيل جديد.

يستخدم [قالب الإصدار 3](examples/invoice-v3.json) حقول JSON القائمة دون ترحيل إضافي. يحفظ الأصل `schemaVersion` و`pages` بترتيب الملفات والترقيم المطبوع ومرجع كل صفحة. يحتفظ بعملات البنود و`currencyTotals` و`exchangeRate` والمبالغ المطبوعة. تقابل `invoiceDiscount` و`netAfterDiscount` و`grandTotal` حقول `discount` و`net` و`total` في المسودة. يحفظ روم تأكيد الصفحات والمجاني ونتائج الحساب في النسخ المعالجة دون تعديل الأصل. يمكن قراءة القالب القديم وإعادة مطابقته. يرفض الخادم خفض إصدار مستند بالإصدار 3 عبر الاستيراد أو تعديل المسودة.

## كيف أتتبّع عملية؟

| السؤال | مسار المعلومة | ما يجب الانتباه إليه |
| --- | --- | --- |
| لماذا يرى المستخدم هذا الفرع؟ | `users` ← `user_roles` ← `roles` ← `role_permissions` ← `permissions`. يصل `user_branch_scopes` الحساب بالفروع، ويحفظ `server_sessions` معلومات الجلسات عند استخدامه | الإسناد وحده لا يمنح صلاحية الإجراء. راجع شروط الدور والخدمة |
| من أين تأتي شاشة الفرع؟ | `branches` و`branch_pos_settings` للهوية والترتيب. `branch_items` يربط الفرع بالصنف في `items`، والتصنيف في `categories` | الصنف المشترك بين فرعين له بطاقة واحدة وروابط مستقلة |
| ما وحدة الصنف ومورّده؟ | `item_units` يربط `items` بـ`units` ويحفظ معامل التحويل. `item_suppliers` يربط الأصناف بـ`suppliers`، والافتراضي في `items.default_supplier_id` | لا تجمع كميات أو تقارن أسعار وحدات مختلفة دون تحويل موثوق |
| ما رقم الطلب ومن وافق عليه؟ | ابحث عن `requests.request_number` ثم اتبع معرفه في `request_items` و`request_approvals` و`request_status_history`. راجع `audit_logs` للأثر و`notifications` للتنبيهات | عدّاد `document_number_sequences` مستقل لكل بادئة وسنة. يتولّى `row_version` كشف التعديلات المتزامنة وفق الخدمة |
| كيف أجمع الطلبات الصادرة للمورد؟ | `requests.warehouse_run_id` يشير إلى `warehouse_runs`، و`warehouse_sheets.run_id` يجمع قوائم الموردين لتلك الدفعة | تحفظ الدفعة الحالة في `state` وتحفظ القائمة نسخة الإصدار في `snapshot`. يتفرد رقم القائمة ولا تتكرر قائمة المورد داخل الدفعة |
| كيف كان يُسجّل الشراء؟ | `purchase_plans` لخطة طلب واحد. `purchase_allocations` لتوزيع البنود و`purchase_sheets` للقوائم و`purchase_receipts` للمشتريات المرتبطة بالتوزيع. `opening_purchases` لسجل الافتتاح | لا تربط إيصالًا بقائمة `warehouse_sheets` بمجرد تشابه رقم أو مورد |
| كيف أرجع إلى ملف الاستيراد؟ | `historical_import_batches` للملف، و`historical_import_rows` للصف الأصلي والمعالجة. `historical_documents` للمستند و`historical_document_lines` لبنوده، و`historical_entities` لهويات المصدر | يحفظ المصدر النوع والنظام والرقم معًا. معرّف الكيان التاريخي لا يكفي وحده لتحديد معرّف الصنف التشغيلي |

## تتبّع التقديم والإصدار من SP-001

| الموضع | البيانات المحفوظة في السجلات الجديدة |
| --- | --- |
| `audit_logs.after_data` عند `first_submitted` و`returned_request_resubmitted` | `branchId` و`submissionVersion` و`submittedOnThisAttempt`. لكل بند في `snapshots` معرّف السطر، وداخل `snapshot` معرّف الصنف و`requestedQuantity` ومعرّف وحدة الصنف ومعاملها وكمية الأساس والمورد |
| `warehouse_runs.state` | الرصيد المفحوص وتعديلات البنود وكميات الشراء اليدوية والتوزيع. تعديل المستودع لا يكتب فوق بند الاعتماد |
| `warehouse_sheets.snapshot` | معرّف `sheetLineId` لكل سطر، و`requestId` و`requestItemId` و`branchId` و`itemId` و`supplierId` و`itemUnitId` و`unitId` و`factor` و`basis` مع بيانات العرض والكمية والتكلفة التقديرية عند الإصدار |

هذه مفاتيح داخل JSON. لا تفرض القاعدة مفاتيح خارجية على محتوى JSON. تقبل القراءة غيابها في السجلات السابقة. يضمن [ترحيل SP-001](../prisma/migrations/20261221120000_smart_purchasing_foundation/migration.sql) وجود صلاحية الصور ومنحها لمدير النظام. كانت الصلاحية موجودة في قاعدة التشغيل، فأُضيف رابط واحد في `role_permissions` وسُجل الترحيل في `_prisma_migrations` دون تغيير هيكل الجداول أو إعادة كتابة المستندات. أثبت [الفحص بعد النشر](TESTS_AR.md) حفظ نسختي تقديم مستقلتين ومعرّف لكل حصة في القوائم الثلاث. تُستمد حالة الإصدار من `warehouse_runs.issued_at`، وقد يبقى الطلب بحالة `sent_to_warehouse` بعد صدور القوائم.

## حصص المندوبين · SP-002

يضيف [ترحيل الإسناد](../prisma/migrations/20261226130000_purchase_assignments/migration.sql) رقم نسخة مستقلًا `warehouse_runs.assignment_revision` يبدأ بصفر. يجمع `purchase_assignments` القائمة وبند الطلب والمندوب بعلاقات مقيّدة الحذف. يضمن المفتاح الفريد (القائمة، مفتاح السطر، المندوب) حصة واحدة. تفهرس قاعدة البيانات المندوب وبند الطلب. يقيس `quantity` الحصة بوحدة الإصدار، وتزداد `version` عند التغيير. يبقى سجل الصفر بعد النقل الكامل.

تستعمل [الخدمة](../apps/api/src/assignments.ts) معرّف سطر الإصدار. عند غيابه تتحقق من رقم الطلب داخل الدورة وتطابق بند واحد فعّال بمعرّف الصنف أو رمزه ووحدة الأساس الحالية باسمها، وتستخدم موضع السطر الثابت بدءًا من الصفر داخل القائمة. تُستبعد الروابط الملتبسة دون تعديل اللقطة. يحفظ `audit_logs` معرّف العملية وبصمتها والمستخدم والدورة والنسخة وسبب النقل وأرصدة الطرفين قبل التغيير وبعده. لا يكتب الإسناد في ملخصات الكميات أو الأسعار.

## تأشيرات المندوب · SP-003

يضيف [ترحيل التأشيرات](../prisma/migrations/20261226150000_purchase_task_events/migration.sql) جدول `purchase_task_events` وصلاحية `purchase.confirm` للمندوب ومدير النظام. معرّف الحدث هو معرّف العملية الفريد. تربط الحصة المندوب والقائمة والمورد والدفعة دون تكرار الهوية. تحفظ الحصة الصفرية بعد النقل حتى يُعرف المنفذ الأصلي. يفهرس الجدول الحصة ونسختها قبل الحدث. لا تعيد المحاولة المطابقة كتابة الحدث.

يحفظ السجل نوع التأشير والملاحظة وهوية الجهاز والتسلسل وتوقيت الإجراء وإزاحة المنطقة بالدقائق ووقت الاستلام ومؤشر التعارض. يعتمد العرض الحدث المقبول المطابق للنسخة السابقة مباشرة. يبقى تاريخ الأحداث السابقة والتعارضات ظاهرًا في سجل الدفعة. لا يضيف التأشير إيصالًا أو تكلفة أو حركة مخزون.

## فهارس القراءة · DB-002

يضيف [الترحيل](../prisma/migrations/20261222120000_tidb_read_indexes/migration.sql) أربعة فهارس عادية. تقرأها القاعدة بالترتيب المناسب للاستعلام، وتُحدّثها عند كتابة المفاتيح. تقبل تكرار القيم ولا تغيّر شروط الحفظ أو تحدد هوية الصنف أو تنشئ أسعارًا جديدة.

| الجدول والفهرس | الأعمدة بالترتيب | الاستخدام |
| --- | --- | --- |
| `historical_document_lines.hist_lines_source_code_doc_idx` | `source_code, document_id` | البحث بأكواد المصدر وربط البنود برؤوس المشتريات |
| `historical_documents.hist_docs_date_number_id_idx` | `document_date, number, id` | الصفحة الأحدث من المستندات مع ثبات الترتيب عند تعادل التاريخ والرقم |
| `audit_logs.audit_logs_time_id_idx` | `occurred_at, id` | سجل التدقيق المرتب زمنيًا عبر الكيانات |
| `requests.requests_status_updated_id_idx` | `status, updated_at, id` | أحدث الطلبات المعلقة في قائمة المراجعة عند اختيار حالة واحدة |

بقيت فهارس الفرع والحالة، والمستند وموضع البند، وسجل الكيان، والمشتريات الافتتاحية والإيصالات كما هي. لا تتغير المفاتيح الخارجية أو علاقات الفروع والمورّدين. تبيّن [مراجعة المسارات](ARCHITECTURE_AR.md#تحسين-الأداء-على-tidb) متى يُستفاد من كل مفتاح.

لبيئة جديدة طبّق الترحيلات عبر Prisma وتحقق من سجلها، ثم راجع [فحص ترتيب الأعمدة وخطط القراءة](../scripts/sql/explain-tidb-reads.sql). إذا توقف الترحيل افحص كل اسم وأعمدته قبل أي استئناف، فقد تنجح بعض أوامر إنشاء الفهارس فقط. لا تسجّل الترحيل كمكتمل قبل تحقق الأربعة. يفحص [اختبار التكامل](../tests/read-indexes.integration.test.ts) وجودها وظهورها وترتيب أعمدتها كاملة في قاعدة اختبار معزولة.

## ملخصات أسعار الشراء · DB-004

يضيف [الترحيل](../prisma/migrations/20261222160000_purchase_price_summaries/migration.sql) جدولين. تبقى الحركات الأصلية في جداولها. الملخص قابل لإعادة البناء، ولا ينشئ رابط توريد أو يُفعّل صنفًا أو يُحدّث قائمة صدرت سابقًا.

| الحقول | معناها وكيف تُراجع |
| --- | --- |
| `purchase_price_summaries.item_id, supplier_id` | المفتاح الأساسي المركب يمنع تكرار الملخص. تشير العلاقات إلى الصنف والمورّد ووحدة الأساس عند توفرها. يُحذف الصف المشتق عند الحذف الفعلي لأي أصل مرتبط به. تبقى صلاحية العرض مشروطة بالربط النشط ونطاق المستخدم |
| `purchase_count, historical_count, total_amount, total_base_quantity` | عدد الحركات المحتسبة بعد منع التكرار، والجزء المستورد منها، ومجموع الصافي وكمية الأساس. تُعدّ البنود المستقلة ولا يلزم أن يساوي عددها عدد الفواتير |
| `average_cost, minimum_cost, maximum_cost, last_cost` | أسعار وحدة الأساس إلى ست منازل. غياب السعر يمثّل بقيمة فارغة. تختلف هذه الحالة عن تكلفة فعلية مسجلة بصفر |
| `last_purchased_on, last_document, last_source, last_movement_id` | التاريخ والمرجع المتاح ونوع الحركة ومعرّفها. ارجع إلى بند المستند التاريخي أو الافتتاحية أو الإيصال بحسب المصدر. يحتفظ `last_amount, last_base_quantity` بالأصل قبل تقريب السعر |
| `excluded_unit, excluded_tax, excluded_invalid` | أعداد البنود المستوردة المستبعدة لالتباس التحويل أو الضريبة أو نقص شروط الصلاحية. راجع المصدر قبل تعديل الوحدات |
| `purchase_price_state` | صف واحد بمعرّف 1. يتزايد `revision` عند استيراد مشتريات جديدة أو تسجيل خرائط التفعيل. تقارنه الخدمة مع `history_revision` وتفحص `input_key` و`native_count` قبل قبول الملخص. يصف `refreshed_at` وقت البناء فقط |

### تشغيل البناء والمطابقة

بعد الترحيل وتوليد Prisma Client، شغّل [أداة الملخصات](../scripts/purchase-price-summaries.ts) من جذر المشروع ببيئة الاتصال المقصودة. تقبل الأداة قاعدة التشغيل على TiDB أو قاعدة اختبار محلية معزولة باتصال مشفّر. يحدّد اسم القاعدة الوجهة صراحةً. الأمر الأول يكتب في جدول الملخصات فقط، والثاني يعيد الحساب دون كتابة.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/purchase-price-summaries.ts --apply REQUEST
node node_modules/tsx/dist/cli.mjs scripts/purchase-price-summaries.ts --verify REQUEST
```

كل دفعة تضم حتى 150 بطاقة. يقفل البناء صفوفها بترتيب المعرّف ويطابق ما كُتب داخل المعاملة. عند الخطأ تتراجع الدفعة المتأثرة، وتبقى الدفعات الناجحة. أعد التشغيل بعد استقرار الاستيراد إذا تغيّر إصدار التاريخ. تأكد من خروج الأداة بنجاح و`mismatches = 0`. يقيس `priced` الروابط ذات حركة صالحة، ويعدّ `missingBase` الروابط التي تفتقد وحدة أساس، وقد تخص عدة روابط الصنف نفسه. لا يقيس التحقق صحة المستند الورقي أو صحة إدخال المصدر يدويًا. راجع [قواعد القراءة](ARCHITECTURE_AR.md#أسعار-المستودع--db-004) و[اختبارات المطابقة](../tests/price-summaries.integration.test.ts).

## ملخصات الكميات · DB-007

ينشئ [الترحيل](../prisma/migrations/20261226110000_quantity_summaries/migration.sql) جدول `report_quantity_summaries`. المفتاح يجمع نوع الحركة ومعرّف المستند وترتيب المجموعة داخله. ترتبط صفوفه بمصادرها عبر خمسة مفاتيح أجنبية للطلب أو قائمة المستودع أو الإيصال أو القيد الافتتاحي أو المستند التاريخي. يؤدي حذف الأصل إلى حذف صفوف الملخص التابعة له فقط. تحافظ فهارس الفترة والفرع والنوع وفهارس العلاقات على مسارات الاستعلام. معرّفات الأصناف والموردين قد تكون تشغيلية أو تاريخية حسب النوع، وتُحفظ تسميتها ووحدة الحركة دون إنشاء بطاقات جديدة.

### إجراء التهيئة والتحقق

شغّل [أداة الكميات](../scripts/quantity-summaries.ts) من جذر المشروع باتصال مشفّر. المعاينة تقرأ المصادر فقط وتعمل قبل الترحيل. يلزم تطبيق الترحيل وتوليد Prisma Client قبل التعبئة. عند نشر النسخة الجديدة أعد التعبئة والمطابقة بعد توقف الكتّاب القدامى لتغطية أي مستندات ظهرت أثناء الانتقال.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/quantity-summaries.ts --preview REQUEST
node node_modules/tsx/dist/cli.mjs scripts/quantity-summaries.ts --apply REQUEST
node node_modules/tsx/dist/cli.mjs scripts/quantity-summaries.ts --verify REQUEST
```

تضيف التعبئة المستندات المفقودة فقط، حتى 80 مستندًا لكل معاملة. تحجز صفوف الطلبات المعنية أثناء بنائها. عند اختلاف صف موجود تتراجع الدفعة دون إعادة كتابة المصدر أو تصحيح الفرق تلقائيًا. افحص تغيّر الأسماء والوحدات والروابط قبل أي تصحيح. يمكن إعادة المحاولة دون مضاعفة الكميات. التحقق للقراءة فقط. راجع `discrepancies` و`missing` و`withoutRows` لكل نوع. قد يُستبعد مستند تاريخي بكامله مثل عرض سعر، أو تحويل إلى المستودع نفسه. يستدعي غياب صفوف طلب مقدّم فحص نسخة التقديم. يظل التقرير معتمدًا على البيانات المبنية إلى أن تُستكمل التعبئة. راجع [آلية الحساب](ARCHITECTURE_AR.md) و[التحقق](TESTS_AR.md).

## صيانة القاموس

حدّث شرح المسار هنا مع أي تغيير دلالي. يُولّد التفصيل أدناه من تعريفات المشروع وملفات الترحيل. العمود الأول يحمل الاسم الفعلي، ويليه اسم حقل Prisma ونوعه. تشير `?` إلى قبول قيمة فارغة، و`@id` إلى مفتاح رئيسي و`@unique` إلى قيد فريد. تظهر القيود المركبة والفهارس بأسماء حقول النموذج. يعرض بند العلاقة المفتاح في جهة التخزين، مع الحقول المرجعية وسياسة الحذف المصرّح بها.

<!-- schema:start -->
## تفصيل المخطط

68 جدولًا · 540 عمودًا · 123 علاقة · 7 مجموعات قيم · 31 ترحيلًا في المشروع

### ملفات الترحيل

- [20260824090000_canonical_phase2a_tidb_baseline](../prisma/migrations/20260824090000_canonical_phase2a_tidb_baseline/migration.sql)
- [20260824170000_add_server_sessions_fallback](../prisma/migrations/20260824170000_add_server_sessions_fallback/migration.sql)
- [20260929174500_optional_email_username_login](../prisma/migrations/20260929174500_optional_email_username_login/migration.sql)
- [20261123090000_item_setup_supplier](../prisma/migrations/20261123090000_item_setup_supplier/migration.sql)
- [20261123110000_unify_item_supplier](../prisma/migrations/20261123110000_unify_item_supplier/migration.sql)
- [20261123160000_central_document_numbering](../prisma/migrations/20261123160000_central_document_numbering/migration.sql)
- [20261124153000_purchase_workflow](../prisma/migrations/20261124153000_purchase_workflow/migration.sql)
- [20261124160000_opening_purchases](../prisma/migrations/20261124160000_opening_purchases/migration.sql)
- [20261130160000_historical_records](../prisma/migrations/20261130160000_historical_records/migration.sql)
- [20261215160000_branch_pos_settings](../prisma/migrations/20261215160000_branch_pos_settings/migration.sql)
- [20261215180000_branch_urdu_name](../prisma/migrations/20261215180000_branch_urdu_name/migration.sql)
- [20261215210000_supplier_reference_cost](../prisma/migrations/20261215210000_supplier_reference_cost/migration.sql)
- [20261219120000_operations_center](../prisma/migrations/20261219120000_operations_center/migration.sql)
- [20261221120000_smart_purchasing_foundation](../prisma/migrations/20261221120000_smart_purchasing_foundation/migration.sql)
- [20261222120000_tidb_read_indexes](../prisma/migrations/20261222120000_tidb_read_indexes/migration.sql)
- [20261222160000_purchase_price_summaries](../prisma/migrations/20261222160000_purchase_price_summaries/migration.sql)
- [20261226110000_quantity_summaries](../prisma/migrations/20261226110000_quantity_summaries/migration.sql)
- [20261226130000_purchase_assignments](../prisma/migrations/20261226130000_purchase_assignments/migration.sql)
- [20261226150000_purchase_task_events](../prisma/migrations/20261226150000_purchase_task_events/migration.sql)
- [20261226170000_invoice_workspace](../prisma/migrations/20261226170000_invoice_workspace/migration.sql)
- [20261227140000_invoice_memory](../prisma/migrations/20261227140000_invoice_memory/migration.sql)
- [20261227180000_invoice_search](../prisma/migrations/20261227180000_invoice_search/migration.sql)
- [20261228120000_invoice_buyer](../prisma/migrations/20261228120000_invoice_buyer/migration.sql)
- [20261229160000_chef_workspace](../prisma/migrations/20261229160000_chef_workspace/migration.sql)
- [20261229200000_image_jobs](../prisma/migrations/20261229200000_image_jobs/migration.sql)
- [20261230110000_logo_original](../prisma/migrations/20261230110000_logo_original/migration.sql)
- [20261230160000_catalog_changes](../prisma/migrations/20261230160000_catalog_changes/migration.sql)
- [20261230190000_meal_workflow](../prisma/migrations/20261230190000_meal_workflow/migration.sql)
- [20261231173000_invoice_posting](../prisma/migrations/20261231173000_invoice_posting/migration.sql)
- [20270102103000_purchase_variances](../prisma/migrations/20270102103000_purchase_variances/migration.sql)
- [20270102150000_training_center](../prisma/migrations/20270102150000_training_center/migration.sql)

### القيم المتاحة

- `RecordStatus` ← `active`، `inactive`
- `RequestStatus` ← `draft`، `pending_approval`، `returned`، `rejected`، `approved`، `sent_to_warehouse`، `preparing`، `ready`، `dispatched`، `completed`
- `RequestLineStatus` ← `active`، `excluded`
- `ActorType` ← `user`، `system`
- `ApprovalDecision` ← `approved`، `returned`، `rejected`
- `PurchasePlanStatus` ← `draft`، `issued`
- `PurchaseCostBasis` ← `last`، `average`

### users · User

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `username` | `username` | `String` | `@unique @db.VarChar(100)` |
| `email` | `email` | `String?` | `@unique @db.VarChar(320)` |
| `password_hash` | `passwordHash` | `String?` | `@db.VarChar(255)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |
| `deleted_at` | `deletedAt` | `DateTime?` | `@db.DateTime(3)` |

### roles · Role

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `code` | `code` | `String` | `@unique @db.VarChar(100)` |
| `name` | `name` | `String` | `@db.VarChar(150)` |
| `description` | `description` | `String?` | `@db.VarChar(500)` |

### permissions · Permission

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `code` | `code` | `String` | `@unique @db.VarChar(120)` |
| `name` | `name` | `String` | `@db.VarChar(150)` |
| `description` | `description` | `String?` | `@db.VarChar(500)` |

### user_roles · UserRole

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `user_id` | `userId` | `String` | `@db.Char(36)` |
| `role_id` | `roleId` | `String` | `@db.Char(36)` |

`@@id([userId, roleId])` · `@@index([roleId])`

- `user` ← `users` · `@relation(fields: [userId], references: [id], onDelete: Cascade)`
- `role` ← `roles` · `@relation(fields: [roleId], references: [id], onDelete: Cascade)`

### role_permissions · RolePermission

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `role_id` | `roleId` | `String` | `@db.Char(36)` |
| `permission_id` | `permissionId` | `String` | `@db.Char(36)` |

`@@id([roleId, permissionId])` · `@@index([permissionId])`

- `role` ← `roles` · `@relation(fields: [roleId], references: [id], onDelete: Cascade)`
- `permission` ← `permissions` · `@relation(fields: [permissionId], references: [id], onDelete: Cascade)`

### branch_pos_settings · BranchPosSettings

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `branch_id` | `branchId` | `String` | `@id @db.Char(36)` |
| `logo_data_url` | `logoDataUrl` | `String?` | `@db.MediumText` |
| `logo_original` | `logoOriginal` | `Bytes?` | `@db.MediumBlob` |
| `category_order` | `categoryOrder` | `Json` | — |
| `revision` | `revision` | `Int` | `@default(1)` |

- `branch` ← `branches` · `@relation(fields: [branchId], references: [id], onDelete: Cascade)`

### branches · Branch

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `code` | `code` | `String` | `@unique @db.VarChar(50)` |
| `name_ar` | `nameAr` | `String` | `@db.VarChar(200)` |
| `name_en` | `nameEn` | `String` | `@db.VarChar(200)` |
| `name_ur` | `nameUr` | `String?` | `@db.VarChar(200)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |

### user_branch_scopes · UserBranchScope

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `user_id` | `userId` | `String` | `@db.Char(36)` |
| `branch_id` | `branchId` | `String` | `@db.Char(36)` |

`@@id([userId, branchId])` · `@@index([branchId])`

- `user` ← `users` · `@relation(fields: [userId], references: [id], onDelete: Cascade)`
- `branch` ← `branches` · `@relation(fields: [branchId], references: [id], onDelete: Cascade)`

### suppliers · Supplier

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `supplier_code` | `supplierCode` | `String` | `@unique @db.VarChar(80)` |
| `supplier_name` | `supplierName` | `String` | `@db.VarChar(200)` |
| `tax_number` | `taxNumber` | `String?` | `@unique @db.VarChar(100)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `deleted_at` | `deletedAt` | `DateTime?` | `@db.DateTime(3)` |

### units · Unit

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `code` | `code` | `String` | `@unique @db.VarChar(40)` |
| `name_ar` | `nameAr` | `String` | `@db.VarChar(100)` |
| `name_en` | `nameEn` | `String?` | `@db.VarChar(100)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |

### categories · Category

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `name_ur` | `nameUr` | `String?` | `@db.VarChar(200)` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `code` | `code` | `String` | `@unique @db.VarChar(50)` |
| `name_ar` | `nameAr` | `String` | `@db.VarChar(200)` |
| `name_en` | `nameEn` | `String?` | `@db.VarChar(200)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `deleted_at` | `deletedAt` | `DateTime?` | `@db.DateTime(3)` |

### items · Item

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `sku` | `sku` | `String` | `@unique @db.VarChar(80)` |
| `barcode` | `barcode` | `String?` | `@unique @db.VarChar(120)` |
| `category_id` | `categoryId` | `String` | `@db.Char(36)` |
| `name_ar` | `nameAr` | `String` | `@db.VarChar(250)` |
| `name_en` | `nameEn` | `String?` | `@db.VarChar(250)` |
| `name_ur` | `nameUr` | `String?` | `@db.VarChar(250)` |
| `image_object_key` | `imageObjectKey` | `String?` | `@db.VarChar(500)` |
| `default_supplier_id` | `defaultSupplierId` | `String?` | `@db.Char(36)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `deleted_at` | `deletedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@index([categoryId])` · `@@index([defaultSupplierId])`

- `category` ← `categories` · `@relation(fields: [categoryId], references: [id], onDelete: Restrict)`
- `defaultSupplier` ← `suppliers` · `@relation("ItemDefaultSupplier", fields: [defaultSupplierId], references: [id], onDelete: Restrict)`

### purchase_price_state · PurchasePriceState

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `Int` | `@id` |
| `revision` | `revision` | `Int` | `@default(1)` |

### purchase_price_summaries · PurchasePriceSummary

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `base_unit_id` | `baseUnitId` | `String?` | `@db.Char(36)` |
| `history_revision` | `historyRevision` | `Int` | — |
| `input_key` | `inputKey` | `String` | `@db.Char(64)` |
| `native_count` | `nativeCount` | `Int` | — |
| `purchase_count` | `purchaseCount` | `Int` | — |
| `historical_count` | `historicalCount` | `Int` | — |
| `excluded_unit` | `excludedUnit` | `Int` | — |
| `excluded_tax` | `excludedTax` | `Int` | — |
| `excluded_invalid` | `excludedInvalid` | `Int` | — |
| `total_amount` | `totalAmount` | `Decimal` | `@db.Decimal(65, 24)` |
| `total_base_quantity` | `totalBaseQuantity` | `Decimal` | `@db.Decimal(65, 24)` |
| `average_cost` | `averageCost` | `Decimal?` | `@db.Decimal(65, 6)` |
| `minimum_cost` | `minimumCost` | `Decimal?` | `@db.Decimal(65, 6)` |
| `maximum_cost` | `maximumCost` | `Decimal?` | `@db.Decimal(65, 6)` |
| `last_cost` | `lastCost` | `Decimal?` | `@db.Decimal(65, 6)` |
| `last_amount` | `lastAmount` | `Decimal?` | `@db.Decimal(65, 24)` |
| `last_base_quantity` | `lastBaseQuantity` | `Decimal?` | `@db.Decimal(65, 24)` |
| `last_purchased_on` | `lastPurchasedOn` | `DateTime?` | `@db.Date` |
| `last_document` | `lastDocument` | `String?` | `@db.VarChar(1000)` |
| `last_source` | `lastSource` | `String?` | `@db.VarChar(12)` |
| `last_movement_id` | `lastMovementId` | `String?` | `@db.Char(36)` |
| `refreshed_at` | `refreshedAt` | `DateTime` | `@db.DateTime(3)` |

`@@id([itemId, supplierId])` · `@@index([supplierId])` · `@@index([baseUnitId])`

- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Cascade)`
- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Cascade)`
- `baseUnit` ← `units` · `@relation(fields: [baseUnitId], references: [id], onDelete: Cascade)`

### item_suppliers · ItemSupplier

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `reference_cost` | `referenceCost` | `Decimal?` | `@db.Decimal(24, 12)` |
| `reference_unit_id` | `referenceUnitId` | `String?` | `@db.Char(36)` |
| `reference_source` | `referenceSource` | `String?` | `@db.VarChar(500)` |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |

`@@id([itemId, supplierId])` · `@@index([supplierId])`

- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Restrict)`
- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Restrict)`

### item_units · ItemUnit

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `unit_id` | `unitId` | `String` | `@db.Char(36)` |
| `conversion_factor_to_base` | `conversionFactorToBase` | `Decimal` | `@db.Decimal(18, 6)` |
| `is_base_unit` | `isBaseUnit` | `Boolean` | `@default(false)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `active_base_item_id` | `activeBaseItemId` | `String?` | `@unique @db.Char(36)` |

`@@unique([itemId, unitId])` · `@@index([itemId, status])` · `@@index([unitId])`

- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Restrict)`
- `unit` ← `units` · `@relation(fields: [unitId], references: [id], onDelete: Restrict)`

### catalog_revision · CatalogRevision

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `Int` | `@id` |
| `revision` | `revision` | `BigInt` | `@default(0)` |

### catalog_changes · CatalogChange

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `revision` | `revision` | `BigInt` | `@id` |
| `branch_id` | `branchId` | `String?` | `@db.Char(36)` |
| `item_ids` | `itemIds` | `Json?` | — |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

### branch_items · BranchItem

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `branch_id` | `branchId` | `String` | `@db.Char(36)` |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `status` | `status` | `RecordStatus` | `@default(active)` |
| `deleted_at` | `deletedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@unique([branchId, itemId])` · `@@index([itemId])`

- `branch` ← `branches` · `@relation(fields: [branchId], references: [id], onDelete: Restrict)`
- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Restrict)`

### purchase_task_events · PurchaseTaskEvent

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @db.Char(36)` |
| `assignment_id` | `assignmentId` | `String` | `@db.Char(36)` |
| `assignment_version` | `assignmentVersion` | `Int` | — |
| `status` | `status` | `String` | `@db.VarChar(16)` |
| `note` | `note` | `String?` | `@db.VarChar(500)` |
| `device_id` | `deviceId` | `String` | `@db.Char(36)` |
| `device_sequence` | `sequence` | `Int` | — |
| `acted_at` | `actedAt` | `DateTime` | `@db.DateTime(3)` |
| `offset_minutes` | `offsetMinutes` | `Int` | — |
| `received_at` | `receivedAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `conflict` | `conflict` | `Boolean` | `@default(false)` |

`@@index([assignmentId,assignmentVersion])`

- `assignment` ← `purchase_assignments` · `@relation(fields:[assignmentId],references:[id],onDelete:Restrict)`

### purchase_assignments · PurchaseAssignment

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `sheet_id` | `sheetId` | `String` | `@db.Char(36)` |
| `line_key` | `lineKey` | `String` | `@db.VarChar(64)` |
| `request_item_id` | `requestItemId` | `String` | `@db.Char(36)` |
| `agent_id` | `agentId` | `String` | `@db.Char(36)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(24,6)` |
| `version` | `version` | `Int` | `@default(1)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |

`@@unique([sheetId,lineKey,agentId])` · `@@index([agentId])` · `@@index([requestItemId])`

- `sheet` ← `warehouse_sheets` · `@relation(fields:[sheetId],references:[id],onDelete:Restrict)`
- `requestItem` ← `request_items` · `@relation(fields:[requestItemId],references:[id],onDelete:Restrict)`
- `agent` ← `users` · `@relation(fields:[agentId],references:[id],onDelete:Restrict)`

### warehouse_runs · WarehouseRun

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `assignment_revision` | `assignmentRevision` | `Int` | `@default(0)` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `kind` | `kind` | `String` | `@db.VarChar(12)` |
| `revision` | `revision` | `Int` | `@default(1)` |
| `state` | `state` | `Json` | — |
| `created_by_user_id` | `createdByUserId` | `String` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `issued_at` | `issuedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@index([kind,issuedAt])` · `@@index([createdByUserId])`

- `createdBy` ← `users` · `@relation(fields:[createdByUserId],references:[id],onDelete:Restrict)`

### warehouse_sheets · WarehouseSheet

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `run_id` | `runId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `number` | `number` | `String` | `@unique @db.VarChar(80)` |
| `snapshot` | `snapshot` | `Json` | — |

`@@unique([runId,supplierId])` · `@@index([supplierId])`

- `run` ← `warehouse_runs` · `@relation(fields:[runId],references:[id],onDelete:Restrict)`
- `supplier` ← `suppliers` · `@relation(fields:[supplierId],references:[id],onDelete:Restrict)`

### requests · RequestRecord

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `fulfillment_kind` | `fulfillmentKind` | `String?` | `@db.VarChar(12)` |
| `warehouse_run_id` | `warehouseRunId` | `String?` | `@db.Char(36)` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `request_number` | `requestNumber` | `String` | `@unique @db.VarChar(80)` |
| `branch_id` | `branchId` | `String` | `@db.Char(36)` |
| `created_by_user_id` | `createdByUserId` | `String` | `@db.Char(36)` |
| `status` | `status` | `RequestStatus` | `@default(draft)` |
| `row_version` | `rowVersion` | `Int` | `@default(1)` |
| `submitted_at` | `submittedAt` | `DateTime?` | `@db.DateTime(3)` |
| `approved_at` | `approvedAt` | `DateTime?` | `@db.DateTime(3)` |
| `warehouse_available_at` | `warehouseAvailableAt` | `DateTime?` | `@db.DateTime(3)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |

`@@index([warehouseRunId])` · `@@index([fulfillmentKind,status])` · `@@index([branchId, status])` · `@@index([createdByUserId, status])` · `@@index([status, updatedAt, id], map: "requests_status_updated_id_idx")`

- `warehouseRun` ← `warehouse_runs` · `@relation(fields:[warehouseRunId], references:[id],onDelete:Restrict)`
- `branch` ← `branches` · `@relation(fields: [branchId], references: [id], onDelete: Restrict)`
- `createdBy` ← `users` · `@relation("RequestCreator", fields: [createdByUserId], references: [id], onDelete: Restrict)`

### request_items · RequestItem

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `request_id` | `requestId` | `String` | `@db.Char(36)` |
| `branch_item_id_snapshot` | `branchItemIdSnapshot` | `String` | `@db.Char(36)` |
| `item_id_snapshot` | `itemIdSnapshot` | `String` | `@db.Char(36)` |
| `item_unit_id_snapshot` | `itemUnitIdSnapshot` | `String` | `@db.Char(36)` |
| `supplier_id_snapshot` | `supplierIdSnapshot` | `String` | `@db.Char(36)` |
| `supplier_code_snapshot` | `supplierCodeSnapshot` | `String` | `@db.VarChar(80)` |
| `supplier_name_snapshot` | `supplierNameSnapshot` | `String` | `@db.VarChar(200)` |
| `requested_quantity` | `requestedQuantity` | `Decimal` | `@db.Decimal(18, 6)` |
| `conversion_factor_snapshot` | `conversionFactorSnapshot` | `Decimal` | `@db.Decimal(18, 6)` |
| `base_quantity_snapshot` | `baseQuantitySnapshot` | `Decimal` | `@db.Decimal(18, 6)` |
| `line_status` | `lineStatus` | `RequestLineStatus` | `@default(active)` |
| `added_after_first_submission` | `addedAfterFirstSubmission` | `Boolean` | `@default(false)` |
| `added_by_user_id` | `addedByUserId` | `String?` | `@db.Char(36)` |
| `added_at` | `addedAt` | `DateTime?` | `@db.DateTime(3)` |
| `removed_by_user_id` | `removedByUserId` | `String?` | `@db.Char(36)` |
| `removed_at` | `removedAt` | `DateTime?` | `@db.DateTime(3)` |
| `removal_reason` | `removalReason` | `String?` | `@db.VarChar(500)` |

`@@index([requestId, lineStatus])` · `@@index([branchItemIdSnapshot])` · `@@index([itemIdSnapshot])` · `@@index([itemUnitIdSnapshot])` · `@@index([supplierIdSnapshot])` · `@@index([addedByUserId])` · `@@index([removedByUserId])`

- `request` ← `requests` · `@relation(fields: [requestId], references: [id], onDelete: Restrict)`
- `branchItemSnapshot` ← `branch_items` · `@relation("RequestItemBranchItemSnapshot", fields: [branchItemIdSnapshot], references: [id], onDelete: Restrict)`
- `itemSnapshot` ← `items` · `@relation("RequestItemItemSnapshot", fields: [itemIdSnapshot], references: [id], onDelete: Restrict)`
- `itemUnitSnapshot` ← `item_units` · `@relation("RequestItemUnitSnapshot", fields: [itemUnitIdSnapshot], references: [id], onDelete: Restrict)`
- `supplierSnapshot` ← `suppliers` · `@relation("RequestItemSupplierSnapshot", fields: [supplierIdSnapshot], references: [id], onDelete: Restrict)`
- `addedBy` ← `users` · `@relation("RequestItemAddedBy", fields: [addedByUserId], references: [id], onDelete: SetNull)`
- `removedBy` ← `users` · `@relation("RequestItemRemovedBy", fields: [removedByUserId], references: [id], onDelete: SetNull)`

### request_approvals · RequestApproval

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `request_id` | `requestId` | `String` | `@db.Char(36)` |
| `actor_user_id` | `actorUserId` | `String` | `@db.Char(36)` |
| `decision` | `decision` | `ApprovalDecision` | — |
| `comment` | `comment` | `String?` | `@db.VarChar(1000)` |
| `decided_at` | `decidedAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([requestId, decidedAt])` · `@@index([actorUserId])`

- `request` ← `requests` · `@relation(fields: [requestId], references: [id], onDelete: Restrict)`
- `actor` ← `users` · `@relation("ApprovalActor", fields: [actorUserId], references: [id], onDelete: Restrict)`

### request_status_history · RequestStatusHistory

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `request_id` | `requestId` | `String` | `@db.Char(36)` |
| `actor_type` | `actorType` | `ActorType` | — |
| `actor_user_id` | `actorUserId` | `String?` | `@db.Char(36)` |
| `from_status` | `fromStatus` | `RequestStatus?` | — |
| `to_status` | `toStatus` | `RequestStatus` | — |
| `reason` | `reason` | `String?` | `@db.VarChar(1000)` |
| `occurred_at` | `occurredAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([requestId, occurredAt])` · `@@index([actorUserId])`

- `request` ← `requests` · `@relation(fields: [requestId], references: [id], onDelete: Restrict)`
- `actorUser` ← `users` · `@relation("StatusHistoryUserActor", fields: [actorUserId], references: [id], onDelete: SetNull)`

### audit_logs · AuditLog

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `actor_type` | `actorType` | `ActorType` | — |
| `actor_user_id` | `actorUserId` | `String?` | `@db.Char(36)` |
| `entity_type` | `entityType` | `String` | `@db.VarChar(100)` |
| `entity_id` | `entityId` | `String` | `@db.Char(36)` |
| `action` | `action` | `String` | `@db.VarChar(120)` |
| `before_data` | `beforeData` | `Json?` | — |
| `after_data` | `afterData` | `Json?` | — |
| `occurred_at` | `occurredAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([entityType, entityId, occurredAt])` · `@@index([actorUserId])` · `@@index([occurredAt, id], map: "audit_logs_time_id_idx")`

- `actorUser` ← `users` · `@relation("AuditUserActor", fields: [actorUserId], references: [id], onDelete: SetNull)`

### notifications · Notification

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `recipient_user_id` | `recipientUserId` | `String` | `@db.Char(36)` |
| `type` | `type` | `String` | `@db.VarChar(120)` |
| `payload` | `payload` | `Json` | — |
| `read_at` | `readAt` | `DateTime?` | `@db.DateTime(3)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([recipientUserId, readAt])`

- `recipient` ← `users` · `@relation(fields: [recipientUserId], references: [id], onDelete: Restrict)`

### server_sessions · ServerSession

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @db.Char(36)` |
| `user_id` | `userId` | `String` | `@db.Char(36)` |
| `csrf_token` | `csrfToken` | `String` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@db.DateTime(3)` |
| `last_seen_at` | `lastSeenAt` | `DateTime` | `@db.DateTime(3)` |
| `expires_at` | `expiresAt` | `DateTime` | `@db.DateTime(3)` |

`@@index([userId])` · `@@index([expiresAt])`

- `user` ← `users` · `@relation(fields: [userId], references: [id], onDelete: Cascade)`

### document_number_sequences · DocumentNumberSequence

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `prefix` | `prefix` | `String` | `@db.VarChar(16)` |
| `year` | `year` | `Int` | — |
| `last_value` | `lastValue` | `BigInt` | `@default(0) @db.UnsignedBigInt` |
| `updated_at` | `updatedAt` | `DateTime` | `@default(now()) @updatedAt @db.DateTime(3)` |

`@@id([prefix, year])`

### purchase_plans · PurchasePlan

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `request_id` | `requestId` | `String` | `@unique @db.Char(36)` |
| `revision` | `revision` | `Int` | `@default(1)` |
| `status` | `status` | `PurchasePlanStatus` | `@default(draft)` |
| `basis` | `basis` | `PurchaseCostBasis` | — |
| `created_by_user_id` | `createdByUserId` | `String` | `@db.Char(36)` |
| `issued_by_user_id` | `issuedByUserId` | `String?` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |
| `issued_at` | `issuedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@index([createdByUserId])` · `@@index([issuedByUserId])`

- `request` ← `requests` · `@relation(fields: [requestId], references: [id], onDelete: Restrict)`
- `createdBy` ← `users` · `@relation("PurchasePlanCreator", fields: [createdByUserId], references: [id], onDelete: Restrict)`
- `issuedBy` ← `users` · `@relation("PurchasePlanIssuer", fields: [issuedByUserId], references: [id], onDelete: Restrict)`

### purchase_allocations · PurchaseAllocation

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `plan_id` | `planId` | `String` | `@db.Char(36)` |
| `request_item_id` | `requestItemId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(18, 6)` |
| `estimated_unit_cost` | `estimatedUnitCost` | `Decimal?` | `@db.Decimal(38, 6)` |
| `sheet_id` | `sheetId` | `String?` | `@db.Char(36)` |

`@@unique([planId, requestItemId, supplierId])` · `@@index([requestItemId])` · `@@index([supplierId])` · `@@index([sheetId])`

- `plan` ← `purchase_plans` · `@relation(fields: [planId], references: [id], onDelete: Restrict)`
- `requestItem` ← `request_items` · `@relation(fields: [requestItemId], references: [id], onDelete: Restrict)`
- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Restrict)`
- `sheet` ← `purchase_sheets` · `@relation(fields: [sheetId], references: [id], onDelete: Restrict)`

### purchase_sheets · PurchaseSheet

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `plan_id` | `planId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `number` | `number` | `String` | `@unique @db.VarChar(80)` |
| `supplier_code` | `supplierCode` | `String` | `@db.VarChar(80)` |
| `supplier_name` | `supplierName` | `String` | `@db.VarChar(200)` |
| `issued_at` | `issuedAt` | `DateTime` | `@db.DateTime(3)` |

`@@unique([planId, supplierId])` · `@@index([supplierId])`

- `plan` ← `purchase_plans` · `@relation(fields: [planId], references: [id], onDelete: Restrict)`
- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Restrict)`

### purchase_receipts · PurchaseReceipt

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `operation_id` | `operationId` | `String` | `@unique @db.Char(36)` |
| `allocation_id` | `allocationId` | `String` | `@db.Char(36)` |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(18, 6)` |
| `base_quantity` | `baseQuantity` | `Decimal` | `@db.Decimal(36, 12)` |
| `unit_cost` | `unitCost` | `Decimal` | `@db.Decimal(18, 6)` |
| `net_amount` | `netAmount` | `Decimal` | `@db.Decimal(36, 12)` |
| `purchased_on` | `purchasedOn` | `DateTime` | `@db.Date` |
| `invoice_reference` | `invoiceReference` | `String?` | `@db.VarChar(200)` |
| `recorded_by_user_id` | `recordedByUserId` | `String` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([itemId, supplierId, purchasedOn, createdAt])` · `@@index([allocationId])` · `@@index([supplierId])` · `@@index([recordedByUserId])`

- `allocation` ← `purchase_allocations` · `@relation(fields: [allocationId], references: [id], onDelete: Restrict)`
- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Restrict)`
- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Restrict)`
- `recordedBy` ← `users` · `@relation(fields: [recordedByUserId], references: [id], onDelete: Restrict)`

### opening_purchases · OpeningPurchase

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `operation_id` | `operationId` | `String` | `@unique @db.Char(36)` |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `item_unit_id` | `itemUnitId` | `String` | `@db.Char(36)` |
| `supplier_code` | `supplierCode` | `String` | `@db.VarChar(80)` |
| `supplier_name` | `supplierName` | `String` | `@db.VarChar(200)` |
| `unit_code` | `unitCode` | `String` | `@db.VarChar(40)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(18, 6)` |
| `base_quantity` | `baseQuantity` | `Decimal` | `@db.Decimal(36, 12)` |
| `unit_cost` | `unitCost` | `Decimal` | `@db.Decimal(18, 6)` |
| `net_amount` | `netAmount` | `Decimal` | `@db.Decimal(36, 12)` |
| `purchased_on` | `purchasedOn` | `DateTime` | `@db.Date` |
| `invoice_reference` | `invoiceReference` | `String?` | `@db.VarChar(200)` |
| `recorded_by_user_id` | `recordedByUserId` | `String` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([itemId, supplierId, purchasedOn, createdAt])` · `@@index([supplierId])` · `@@index([itemUnitId])` · `@@index([recordedByUserId])`

- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Restrict)`
- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Restrict)`
- `itemUnit` ← `item_units` · `@relation(fields: [itemUnitId], references: [id], onDelete: Restrict)`
- `recordedBy` ← `users` · `@relation(fields: [recordedByUserId], references: [id], onDelete: Restrict)`

### historical_entities · HistoricalEntity

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `kind` | `kind` | `String` | `@db.VarChar(20)` |
| `source_key` | `sourceKey` | `String` | `@unique @db.VarChar(80)` |
| `source_code` | `sourceCode` | `String?` | `@db.VarChar(250)` |
| `name` | `name` | `String` | `@db.VarChar(500)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([kind, name(length: 100)])`

### historical_import_batches · HistoricalImportBatch

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `kind` | `kind` | `String` | `@db.VarChar(20)` |
| `file_name` | `fileName` | `String` | `@db.VarChar(255)` |
| `file_hash` | `fileHash` | `String` | `@db.VarChar(64)` |
| `row_count` | `rowCount` | `Int` | — |
| `created_by_user_id` | `createdByUserId` | `String` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@unique([kind, fileHash])` · `@@index([createdByUserId])`

- `createdBy` ← `users` · `@relation(fields: [createdByUserId], references: [id], onDelete: Restrict)`

### historical_import_rows · HistoricalImportRow

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `batch_id` | `batchId` | `String` | `@db.Char(36)` |
| `source_row` | `sourceRow` | `Int` | — |
| `source_document_number` | `sourceDocumentNumber` | `String?` | `@db.VarChar(200)` |
| `sheet_name` | `sheetName` | `String` | `@db.VarChar(100)` |
| `raw_data` | `rawData` | `Json` | — |
| `normalized_data` | `normalizedData` | `Json` | — |
| `issues` | `issues` | `Json` | — |
| `status` | `status` | `String` | `@default("pending") @db.VarChar(20)` |
| `document_id` | `documentId` | `String?` | `@db.Char(36)` |

`@@unique([batchId, sourceRow])` · `@@index([batchId, status])` · `@@index([batchId, status, sourceDocumentNumber], map: "hist_rows_batch_status_number_idx")` · `@@index([documentId])`

- `batch` ← `historical_import_batches` · `@relation(fields: [batchId], references: [id], onDelete: Restrict)`
- `document` ← `historical_documents` · `@relation(fields: [documentId], references: [id], onDelete: Restrict)`

### historical_documents · HistoricalDocument

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `kind` | `kind` | `String` | `@db.VarChar(20)` |
| `source_system` | `sourceSystem` | `String` | `@default("digetra") @db.VarChar(40)` |
| `number` | `number` | `String` | `@db.VarChar(200)` |
| `source_url` | `sourceUrl` | `String?` | `@db.VarChar(1000)` |
| `document_date` | `documentDate` | `DateTime?` | `@db.Date` |
| `source_status` | `sourceStatus` | `String?` | `@db.VarChar(100)` |
| `supplier_id` | `supplierId` | `String?` | `@db.Char(36)` |
| `branch_id` | `branchId` | `String?` | `@db.Char(36)` |
| `warehouse_id` | `warehouseId` | `String?` | `@db.Char(36)` |
| `content_hash` | `contentHash` | `String` | `@db.VarChar(64)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@unique([kind, sourceSystem, number])` · `@@index([supplierId, documentDate])` · `@@index([branchId, documentDate])` · `@@index([warehouseId, documentDate])` · `@@index([kind, documentDate])` · `@@index([documentDate, number, id], map: "hist_docs_date_number_id_idx")`

- `supplier` ← `historical_entities` · `@relation("HistoricalSupplier", fields: [supplierId], references: [id], onDelete: Restrict)`
- `branch` ← `historical_entities` · `@relation("HistoricalBranch", fields: [branchId], references: [id], onDelete: Restrict)`
- `warehouse` ← `historical_entities` · `@relation("HistoricalWarehouse", fields: [warehouseId], references: [id], onDelete: Restrict)`

### report_quantity_summaries · ReportQuantitySummary

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `kind` | `kind` | `String` | `@db.VarChar(16)` |
| `document_id` | `documentId` | `String` | `@db.Char(36)` |
| `position` | `position` | `Int` | — |
| `occurred_at` | `occurredAt` | `DateTime` | `@db.DateTime(3)` |
| `number` | `number` | `String` | `@db.VarChar(200)` |
| `branch_id` | `branchId` | `String?` | `@db.Char(36)` |
| `source_branch` | `sourceBranch` | `String?` | `@db.VarChar(500)` |
| `supplier_id` | `supplierId` | `String?` | `@db.Char(36)` |
| `supplier` | `supplier` | `String?` | `@db.VarChar(500)` |
| `item_id` | `itemId` | `String?` | `@db.Char(36)` |
| `sku` | `sku` | `String?` | `@db.VarChar(250)` |
| `name` | `name` | `String` | `@db.VarChar(500)` |
| `unit` | `unit` | `String` | `@db.VarChar(250)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(48, 12)` |
| `request_id` | `requestId` | `String?` | `@db.Char(36)` |
| `sheet_id` | `sheetId` | `String?` | `@db.Char(36)` |
| `receipt_id` | `receiptId` | `String?` | `@db.Char(36)` |
| `opening_id` | `openingId` | `String?` | `@db.Char(36)` |
| `history_id` | `historyId` | `String?` | `@db.Char(36)` |

`@@id([kind, documentId, position])` · `@@index([branchId, occurredAt], map: "qty_branch_id_occurred_at_idx")` · `@@index([kind, occurredAt], map: "qty_kind_occurred_at_idx")` · `@@index([occurredAt], map: "qty_occurred_at_idx")` · `@@index([requestId], map: "qty_request_id_idx")` · `@@index([sheetId], map: "qty_sheet_id_idx")` · `@@index([receiptId], map: "qty_receipt_id_idx")` · `@@index([openingId], map: "qty_opening_id_idx")` · `@@index([historyId], map: "qty_history_id_idx")`

- `request` ← `requests` · `@relation(fields: [requestId], references: [id], onDelete: Cascade, onUpdate: Cascade, map: "qty_request_fkey")`
- `sheet` ← `warehouse_sheets` · `@relation(fields: [sheetId], references: [id], onDelete: Cascade, onUpdate: Cascade, map: "qty_sheet_fkey")`
- `receipt` ← `purchase_receipts` · `@relation(fields: [receiptId], references: [id], onDelete: Cascade, onUpdate: Cascade, map: "qty_receipt_fkey")`
- `opening` ← `opening_purchases` · `@relation(fields: [openingId], references: [id], onDelete: Cascade, onUpdate: Cascade, map: "qty_opening_fkey")`
- `history` ← `historical_documents` · `@relation(fields: [historyId], references: [id], onDelete: Cascade, onUpdate: Cascade, map: "qty_history_fkey")`

### historical_document_lines · HistoricalDocumentLine

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `document_id` | `documentId` | `String` | `@db.Char(36)` |
| `position` | `position` | `Int` | — |
| `source_row` | `sourceRow` | `Int` | — |
| `item_id` | `itemId` | `String?` | `@db.Char(36)` |
| `unit_id` | `unitId` | `String?` | `@db.Char(36)` |
| `source_code` | `sourceCode` | `String?` | `@db.VarChar(250)` |
| `source_name` | `sourceName` | `String` | `@db.VarChar(500)` |
| `source_unit` | `sourceUnit` | `String` | `@db.VarChar(250)` |
| `quantity` | `quantity` | `Decimal?` | `@db.Decimal(24, 6)` |
| `unit_cost` | `unitCost` | `Decimal?` | `@db.Decimal(24, 12)` |
| `total_cost` | `totalCost` | `Decimal?` | `@db.Decimal(36, 12)` |
| `tax_label` | `taxLabel` | `String?` | `@db.VarChar(250)` |
| `reference` | `reference` | `String?` | `@db.VarChar(1000)` |
| `issues` | `issues` | `Json` | — |
| `source_data` | `sourceData` | `Json` | — |

`@@unique([documentId, position])` · `@@index([itemId, documentId])` · `@@index([unitId])` · `@@index([sourceCode, documentId], map: "hist_lines_source_code_doc_idx")`

- `document` ← `historical_documents` · `@relation(fields: [documentId], references: [id], onDelete: Restrict)`
- `item` ← `historical_entities` · `@relation("HistoricalItem", fields: [itemId], references: [id], onDelete: Restrict)`
- `unit` ← `historical_entities` · `@relation("HistoricalUnit", fields: [unitId], references: [id], onDelete: Restrict)`

### invoice_buyer_settings · InvoiceBuyerSettings

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `Int` | `@id` |
| `tax_number` | `taxNumber` | `String?` | `@db.Char(15)` |
| `revision` | `revision` | `Int` | `@default(0)` |
| `updated_at` | `updatedAt` | `DateTime` | `@default(now()) @updatedAt @db.DateTime(3)` |

### invoices · Invoice

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `grand_total` | `grandTotal` | `Decimal?` | `@db.Decimal(24,6)` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `number` | `number` | `String` | `@unique @db.VarChar(40)` |
| `fingerprint` | `fingerprint` | `String` | `@unique @db.Char(64)` |
| `status` | `status` | `String` | `@db.VarChar(24)` |
| `version` | `version` | `Int` | `@default(1)` |
| `creator_id` | `creatorId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String?` | `@db.Char(36)` |
| `reference` | `reference` | `String?` | `@db.VarChar(150)` |
| `supplier_name` | `supplierName` | `String?` | `@db.VarChar(250)` |
| `issued_on` | `issuedOn` | `DateTime?` | `@db.Date` |
| `review_key` | `reviewKey` | `String?` | `@unique @db.Char(64)` |
| `historical_id` | `historicalId` | `String?` | `@unique @db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |

`@@index([grandTotal])` · `@@index([status,createdAt,id])` · `@@index([supplierId,reference])` · `@@index([issuedOn])` · `@@index([creatorId])`

- `creator` ← `users` · `@relation(fields:[creatorId],references:[id],onDelete:Restrict)`
- `supplier` ← `suppliers` · `@relation(fields:[supplierId],references:[id],onDelete:Restrict)`
- `historical` ← `historical_documents` · `@relation(fields:[historicalId],references:[id],onDelete:Restrict)`

### invoice_files · InvoiceFile

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `position` | `position` | `Int` | — |
| `name` | `name` | `String` | `@db.VarChar(255)` |
| `mime` | `mime` | `String` | `@db.VarChar(40)` |
| `size` | `size` | `Int` | — |
| `pages` | `pages` | `Int` | — |
| `digest` | `digest` | `String` | `@db.Char(64)` |
| `object_key` | `objectKey` | `String?` | `@db.VarChar(255)` |

`@@unique([invoiceId,position])` · `@@index([digest])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`

### invoice_parts · InvoicePart

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `file_id` | `fileId` | `String` | `@db.Char(36)` |
| `position` | `position` | `Int` | — |
| `bytes` | `bytes` | `Bytes` | `@db.MediumBlob` |

`@@id([fileId,position])`

- `file` ← `invoice_files` · `@relation(fields:[fileId],references:[id],onDelete:Restrict)`

### invoice_revisions · InvoiceRevision

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `version` | `version` | `Int` | — |
| `kind` | `kind` | `String` | `@db.VarChar(24)` |
| `actor_id` | `actorId` | `String` | `@db.Char(36)` |
| `payload` | `payload` | `Json` | — |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@id([invoiceId,version])` · `@@index([actorId])` · `@@index([invoiceId,kind,version])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`
- `actor` ← `users` · `@relation(fields:[actorId],references:[id],onDelete:Restrict)`

### invoice_cost_lines · InvoiceCostLine

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `outside_reason` | `outsideReason` | `String?` | `@db.VarChar(500)` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `version` | `version` | `Int` | — |
| `position` | `position` | `Int` | — |
| `active_key` | `activeKey` | `String?` | `@unique @db.VarChar(48)` |
| `reversed_version` | `reversedVersion` | `Int?` | — |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `base_unit_id` | `baseUnitId` | `String` | `@db.Char(36)` |
| `base_quantity` | `baseQuantity` | `Decimal` | `@db.Decimal(40,12)` |
| `net_amount` | `netAmount` | `Decimal` | `@db.Decimal(36,12)` |
| `unit_cost` | `unitCost` | `Decimal` | `@db.Decimal(48,6)` |
| `purchased_on` | `purchasedOn` | `DateTime` | `@db.Date` |
| `invoice_reference` | `invoiceReference` | `String` | `@db.VarChar(150)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@unique([invoiceId,version,position])` · `@@index([itemId,supplierId,reversedVersion,purchasedOn])` · `@@index([supplierId,invoiceReference])` · `@@index([baseUnitId])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId], references:[id], onDelete:Restrict)`
- `approval` ← `invoice_revisions` · `@relation(fields:[invoiceId,version], references:[invoiceId,version], onDelete:Restrict)`
- `item` ← `items` · `@relation(fields:[itemId],references:[id],onDelete:Restrict)`
- `supplier` ← `suppliers` · `@relation(fields:[supplierId],references:[id],onDelete:Restrict)`
- `baseUnit` ← `units` · `@relation(fields:[baseUnitId],references:[id],onDelete:Restrict)`

### invoice_purchase_shares · InvoicePurchaseShare

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `cost_id` | `costId` | `String` | `@db.Char(36)` |
| `sheet_id` | `sheetId` | `String` | `@db.Char(36)` |
| `line_key` | `lineKey` | `String` | `@db.Char(36)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(40,12)` |
| `net` | `net` | `Decimal` | `@db.Decimal(36,12)` |

`@@id([costId,sheetId,lineKey])` · `@@index([sheetId,lineKey])`

- `cost` ← `invoice_cost_lines` · `@relation(fields:[costId],references:[id],onDelete:Restrict)`
- `sheet` ← `warehouse_sheets` · `@relation(fields:[sheetId],references:[id],onDelete:Restrict)`

### training_systems · TrainingSystem

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `name` | `name` | `String` | `@db.VarChar(80)` |
| `company` | `company` | `String` | `@db.VarChar(80)` |
| `profile` | `profile` | `Json` | — |
| `enabled` | `enabled` | `Boolean` | `@default(true)` |
| `revision` | `revision` | `Int` | `@default(1)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `author_id` | `authorId` | `String` | `@db.Char(36)` |

`@@index([authorId])` · `@@unique([name,company])`

- `author` ← `users` · `@relation(fields:[authorId],references:[id],onDelete:Restrict)`

### training_lessons · TrainingLesson

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `system_id` | `systemId` | `String` | `@db.Char(36)` |
| `task` | `task` | `String` | `@db.VarChar(24)` |
| `version` | `version` | `Int` | — |
| `status` | `status` | `String` | `@default("draft") @db.VarChar(20)` |
| `steps` | `steps` | `Json` | — |
| `rehearsal` | `rehearsal` | `Json?` | — |
| `author_id` | `authorId` | `String` | `@db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `updated_at` | `updatedAt` | `DateTime` | `@updatedAt @db.DateTime(3)` |

`@@unique([systemId,task,version])` · `@@index([authorId])`

- `system` ← `training_systems` · `@relation(fields:[systemId],references:[id],onDelete:Restrict)`
- `author` ← `users` · `@relation(fields:[authorId],references:[id],onDelete:Restrict)`

### purchase_variance_decisions · PurchaseVarianceDecision

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @db.Char(36)` |
| `target` | `target` | `String` | `@db.VarChar(80)` |
| `fingerprint` | `fingerprint` | `String` | `@db.Char(64)` |
| `action` | `action` | `String` | `@db.VarChar(24)` |
| `quantity` | `quantity` | `Decimal` | `@db.Decimal(40,12)` |
| `note` | `note` | `String` | `@db.VarChar(500)` |
| `actor_id` | `actorId` | `String` | `@db.Char(36)` |
| `evidence` | `evidence` | `Json` | — |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([actorId])` · `@@unique([target,fingerprint])` · `@@index([target,createdAt])`

- `actor` ← `users` · `@relation(fields:[actorId],references:[id],onDelete:Restrict)`

### purchase_variance_policies · PurchaseVariancePolicy

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `scope` | `scope` | `String` | `@id @db.VarChar(48)` |
| `shortage` | `shortage` | `Decimal` | `@db.Decimal(12,6)` |
| `surplus` | `surplus` | `Decimal` | `@db.Decimal(12,6)` |
| `ceiling` | `ceiling` | `Decimal?` | `@db.Decimal(24,6)` |
| `revision` | `revision` | `Int` | `@default(1)` |

### invoice_purchase_drafts · InvoicePurchaseDraft

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `invoice_id` | `invoiceId` | `String` | `@id @db.Char(36)` |
| `version` | `version` | `Int` | — |
| `snapshot` | `snapshot` | `Json` | — |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@unique([invoiceId, version])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`
- `revision` ← `invoice_revisions` · `@relation(fields:[invoiceId, version],references:[invoiceId, version],onDelete:Restrict)`

### invoice_lines · InvoiceLine

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `position` | `position` | `Int` | — |
| `item_id` | `itemId` | `String?` | `@db.Char(36)` |
| `source_name` | `sourceName` | `String` | `@db.VarChar(500)` |
| `detail` | `detail` | `Json` | — |

`@@id([invoiceId,position])` · `@@index([itemId,invoiceId])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`
- `item` ← `items` · `@relation(fields:[itemId],references:[id],onDelete:Restrict)`

### invoice_jobs · InvoiceJob

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `provider_response` | `providerResponse` | `String?` | `@db.LongText` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `actor_id` | `actorId` | `String` | `@db.Char(36)` |
| `model` | `readerModel` | `String` | `@db.VarChar(100)` |
| `state` | `state` | `String` | `@db.VarChar(20)` |
| `attempt` | `attempt` | `Int` | `@default(0)` |
| `due` | `due` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `version` | `version` | `Int` | — |
| `error` | `error` | `String?` | `@db.VarChar(60)` |
| `usage` | `usage` | `Json?` | — |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@unique([invoiceId,version])` · `@@index([state,due])` · `@@index([actorId])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`
- `actor` ← `users` · `@relation(fields:[actorId],references:[id],onDelete:Restrict)`

### invoice_rules · InvoiceRule

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `withdrawn_at` | `withdrawnAt` | `DateTime?` | `@db.DateTime(3)` |
| `withdrawn_by` | `withdrawnBy` | `String?` | `@db.Char(36)` |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `version` | `version` | `Int` | — |
| `position` | `position` | `Int` | — |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `base_unit_id` | `baseUnitId` | `String` | `@db.Char(36)` |
| `match_key` | `matchKey` | `String` | `@db.Char(64)` |
| `source` | `source` | `Json` | — |
| `factor` | `factor` | `Decimal` | `@db.Decimal(18,6)` |
| `effective` | `effective` | `DateTime` | `@db.Date` |
| `status` | `status` | `String` | `@default("pending") @db.VarChar(20)` |
| `decided_by` | `decidedBy` | `String?` | `@db.Char(36)` |
| `decided_at` | `decidedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@index([withdrawnBy])` · `@@unique([invoiceId,version,position])` · `@@index([supplierId,matchKey,status,effective],map:"invoice_rules_lookup_idx")` · `@@index([status])` · `@@index([itemId])` · `@@index([baseUnitId])` · `@@index([decidedBy])`

- `withdrawer` ← `users` · `@relation("ItemWithdrawer",fields:[withdrawnBy],references:[id],onDelete:Restrict)`
- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`
- `supplier` ← `suppliers` · `@relation(fields:[supplierId],references:[id],onDelete:Restrict)`
- `item` ← `items` · `@relation(fields:[itemId],references:[id],onDelete:Restrict)`
- `baseUnit` ← `units` · `@relation(fields:[baseUnitId],references:[id],onDelete:Restrict)`
- `reviewer` ← `users` · `@relation("ItemReviewer",fields:[decidedBy],references:[id],onDelete:Restrict)`

### invoice_supplier_rules · InvoiceSupplierRule

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `version` | `version` | `Int` | — |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `source` | `source` | `Json` | — |
| `match_key` | `matchKey` | `String` | `@db.Char(64)` |
| `active_key` | `activeKey` | `String?` | `@unique @db.Char(64)` |
| `effective` | `effective` | `DateTime` | `@db.Date` |
| `status` | `status` | `String` | `@default("pending") @db.VarChar(20)` |
| `decided_by` | `decidedBy` | `String?` | `@db.Char(36)` |
| `decided_at` | `decidedAt` | `DateTime?` | `@db.DateTime(3)` |
| `withdrawn_at` | `withdrawnAt` | `DateTime?` | `@db.DateTime(3)` |
| `withdrawn_by` | `withdrawnBy` | `String?` | `@db.Char(36)` |

`@@unique([invoiceId,version])` · `@@index([supplierId])` · `@@index([decidedBy])` · `@@index([withdrawnBy])` · `@@index([status,id])`

- `invoice` ← `invoices` · `@relation(fields:[invoiceId],references:[id],onDelete:Restrict)`
- `supplier` ← `suppliers` · `@relation(fields:[supplierId],references:[id],onDelete:Restrict)`
- `reviewer` ← `users` · `@relation("SellerReviewer",fields:[decidedBy],references:[id],onDelete:Restrict)`
- `withdrawer` ← `users` · `@relation("SellerWithdrawer",fields:[withdrawnBy],references:[id],onDelete:Restrict)`

### supplier_search_terms · SupplierSearchTerm

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `term` | `term` | `String` | `@db.Char(64)` |

`@@id([term, supplierId])` · `@@index([supplierId])`

- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Cascade)`

### item_search_terms · ItemSearchTerm

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `item_id` | `itemId` | `String` | `@db.Char(36)` |
| `term` | `term` | `String` | `@db.Char(64)` |

`@@id([term, itemId])` · `@@index([itemId])`

- `item` ← `items` · `@relation(fields: [itemId], references: [id], onDelete: Cascade)`

### supplier_aliases · SupplierAlias

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `supplier_id` | `supplierId` | `String` | `@db.Char(36)` |
| `name` | `name` | `String` | `@db.VarChar(250)` |
| `name_key` | `nameKey` | `String` | `@db.Char(64)` |
| `manual_key` | `manualKey` | `String?` | `@unique @db.Char(64)` |
| `rule_id` | `ruleId` | `String?` | `@unique @db.Char(36)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([supplierId])` · `@@index([nameKey])`

- `supplier` ← `suppliers` · `@relation(fields: [supplierId], references: [id], onDelete: Cascade)`
- `rule` ← `invoice_supplier_rules` · `@relation(fields: [ruleId], references: [id], onDelete: Cascade)`

### invoice_match_targets · InvoiceMatchTarget

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `invoice_id` | `invoiceId` | `String` | `@db.Char(36)` |
| `version` | `version` | `Int` | — |
| `name_key` | `nameKey` | `String` | `@db.Char(64)` |
| `requested_by` | `requestedBy` | `String?` | `@db.Char(36)` |
| `requested_at` | `requestedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@id([invoiceId, nameKey])` · `@@index([nameKey])` · `@@index([requestedAt])` · `@@index([requestedBy])`

- `invoice` ← `invoices` · `@relation(fields: [invoiceId], references: [id], onDelete: Cascade)`
- `actor` ← `users` · `@relation(fields: [requestedBy], references: [id], onDelete: Restrict)`

### chef_recipes · ChefRecipe

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @db.Char(36)` |
| `family` | `family` | `String` | `@db.Char(36)` |
| `version` | `version` | `Int` | — |
| `branch_id` | `branchId` | `String` | `@db.Char(36)` |
| `name` | `name` | `String` | `@db.VarChar(120)` |
| `servings` | `servings` | `Int` | — |
| `notes` | `notes` | `String` | `@db.VarChar(1000)` |
| `lines` | `lines` | `Json` | — |
| `state` | `state` | `String` | `@default("ready") @db.VarChar(20)` |
| `revision` | `revision` | `Int` | `@default(1)` |
| `photos` | `photos` | `Json` | — |
| `tasting` | `tasting` | `String` | `@default("") @db.VarChar(1000)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `decided_at` | `decidedAt` | `DateTime?` | `@db.DateTime(3)` |

`@@unique([family,version])` · `@@index([branchId,state,createdAt])`

- `branch` ← `branches` · `@relation(fields:[branchId], references:[id], onDelete:Restrict)`

### chef_trials · ChefTrial

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @db.Char(36)` |
| `branch_id` | `branchId` | `String` | `@db.Char(36)` |
| `name` | `name` | `String` | `@db.VarChar(200)` |
| `unit_id` | `unitId` | `String` | `@db.Char(36)` |
| `photo_id` | `photoId` | `String` | `@db.Char(36)` |
| `item_id` | `itemId` | `String?` | `@db.Char(36)` |
| `revision` | `revision` | `Int` | `@default(1)` |

`@@unique([branchId,name])`

- `branch` ← `branches` · `@relation(fields:[branchId], references:[id], onDelete:Restrict)`
- `unit` ← `units` · `@relation(fields:[unitId], references:[id], onDelete:Restrict)`
- `photo` ← `chef_photos` · `@relation(fields:[photoId], references:[id], onDelete:Restrict)`
- `item` ← `items` · `@relation(fields:[itemId], references:[id], onDelete:Restrict)`

### chef_photos · ChefPhoto

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @db.Char(36)` |
| `branch_id` | `branchId` | `String` | `@db.Char(36)` |
| `object_key` | `objectKey` | `String` | `@db.VarChar(500)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([branchId])`

- `branch` ← `branches` · `@relation(fields:[branchId], references:[id], onDelete:Restrict)`

### chef_purchases · ChefPurchase

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `chef_id` | `chefId` | `String?` | `@db.Char(36)` |
| `agent_id` | `agentId` | `String?` | `@db.Char(36)` |
| `workflow` | `workflow` | `Json?` | — |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `recipe_id` | `recipeId` | `String` | `@unique @db.Char(36)` |
| `number` | `number` | `String` | `@unique @db.VarChar(40)` |
| `state` | `state` | `String` | `@default("sent") @db.VarChar(20)` |
| `lines` | `lines` | `Json` | — |
| `notes` | `notes` | `String` | `@db.VarChar(500)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([chefId,state])` · `@@index([agentId,state])` · `@@index([state,createdAt])`

- `chef` ← `users` · `@relation("MealChef",fields:[chefId],references:[id],onDelete:Restrict)`
- `agent` ← `users` · `@relation("MealAgent",fields:[agentId],references:[id],onDelete:Restrict)`
- `recipe` ← `chef_recipes` · `@relation(fields:[recipeId], references:[id], onDelete:Restrict)`

### invoice_previews · InvoicePreview

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `file_id` | `fileId` | `String` | `@id @db.Char(36)` |
| `bytes` | `bytes` | `Bytes?` | `@db.MediumBlob` |
| `object_key` | `objectKey` | `String?` | `@db.VarChar(255)` |
| `digest` | `digest` | `String` | `@db.Char(64)` |

- `file` ← `invoice_files` · `@relation(fields: [fileId], references: [id], onDelete: Cascade)`

### image_jobs · ImageJob

| العمود | الحقل | النوع | الخصائص |
| --- | --- | --- | --- |
| `id` | `id` | `String` | `@id @default(uuid()) @db.Char(36)` |
| `kind` | `kind` | `String` | `@db.VarChar(16)` |
| `owner_id` | `ownerId` | `String` | `@db.Char(36)` |
| `source` | `source` | `String` | `@db.VarChar(500)` |
| `attempts` | `attempts` | `Int` | `@default(0)` |
| `run_at` | `runAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |
| `created_at` | `createdAt` | `DateTime` | `@default(now()) @db.DateTime(3)` |

`@@index([runAt,id])` · `@@index([kind,ownerId])`
<!-- schema:end -->
