# حالة تنفيذ محرر المعادلات — تقديري (V1.1)

**تاريخ التحديث:** 20 ديسمبر 2026  
**المرجع:** `docs/FORMULA_EDITOR_AR.md` (الإصدار V1.1)

> [!NOTE]
<<<<<<< HEAD
=======
<<<<<<< HEAD
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
> يلتزم هذا السجل بالحالة الفعلية المثبتة بالأدلة المحلية فقط. لم يتم نشر الإنتاج أو تعديل بيانات العملاء.

| المرحلة | الوصف | الحالة | الدليل / الملاحظات |
|---|---|---|---|
| **0** | جرد الكود والاختبارات الأساسية وعينات `formula_expression` | `COMPLETED` | نجح `src/test/rate-analysis-v4.test.ts` (21/21). |
| **1** | المحرك الموحد + سجل الدوال + المكوّنات المشتركة | `COMPLETED` | `src/lib/formula-engine.ts` (30 دالة — 19 دفعة أولى + 11 دفعة ثانية، صفر `eval`/`new Function`) + `src/components/formula/formula-components.tsx` + `formula-engine.test.ts` (7/7 + `P95 < 300ms`) + `formula-engine-batch2.test.ts` (4/4). |
| **2** | مكتبة نماذج البنود (`TemplateResourceDraftLine`) | `COMPLETED` | نجح فحص المتصفح الحي على `PA-03-03-02-01` (`FormulaBar` + 18 زر `ƒx` + قفل الاستخدامات على `1` + نافذة الدوال الـ30 + البحث عن «تقريب» + إصلاح تحذير تداخل `<button>`). |
| **3** | تحليل الأسعار وترحيل قاعدة البيانات | `COMPLETED` | نجح فحص المتصفح الحي على `/price-analysis` (**553 بنداً** مع ظهور زر `ƒx`، صفر أخطاء Console)، وتم تطبيق ترحيل `20261220000027_formula_metadata_columns.sql` بنجاح على مشروع `djvoyybkeolnenrpklie` عبر SQL Editor (`Success. No rows returned`). |
| **4** | جدول الكميات BOQ | `COMPLETED` (محلياً) | ربط `FormulaInput` بحقول الكمية وتكاليف المواد والعمالة والمعدات داخل [boq.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/boq.tsx). |
| **5** | الموارد وعروض الأسعار والإنتاجية | `COMPLETED` (محلياً) | ربط `FormulaInput` بسعر الوحدة داخل [resources.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/resources.tsx). |
| **6** | غير المباشر والتحميلات والأرباح | `COMPLETED` (محلياً) | ربط `FormulaInput` بحقل ضريبة القيمة المضافة مع التقييد `[0..100]` داخل [financial.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/financial.tsx). |
| **7** | السيناريوهات ومركز ذكاء التسعير | `COMPLETED` (محلياً) | ربط `FormulaInput` بكافة مدخلات الصدمات، نسبة ربح السيناريو، السعر المستهدف، الحد الأدنى للهامش، المصروفات الثابتة، وتأخر التحصيل داخل [pricing-intelligence.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/pricing-intelligence.tsx). |
| **8** | الدوال المتقدمة والمراجع بين البنود (`ITEM`) | `COMPLETED` | **11 دالة متقدمة** + `formula-cross-item-service.ts` (عزل الشركة والمشروع، منع الحقول غير المصرح بها، كشف الدورات عبر البنود) + مصفوفة التوافق [FORMULA_EXCEL_COMPATIBILITY_MATRIX_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/FORMULA_EXCEL_COMPATIBILITY_MATRIX_AR.md) + `formula-cross-item.test.ts`. |

<<<<<<< HEAD
## الحالة النهائية للعوائق
- ✅ **تم إغلاق اختبار المتصفح الحي (Chrome)** على محرر المكتبة (`PA-03-03-02-01`) وتحليل الأسعار (`/price-analysis`).
- ✅ **تم إغلاق ترحيل `20261220000027_formula_metadata_columns.sql`** على قاعدة Supabase `djvoyybkeolnenrpklie` (`Success. No rows returned`).
=======
## عوائق خارجية متبقية
1. **اختبار المتصفح الحي (`BLOCKED_BROWSER_CONNECTION`):** ينتظر الضغط على **Allow** في نافذة `"Allow remote debugging?"` في Chrome.
2. **دفع الترحيل البعيد (`20261220000027`):** مشروع Supabase `djvoyybkeolnenrpklie` يرجع `status 544` (مهلة اتصال).
=======
> يلتزم هذا السجل بالحالة الفعلية المثبتة بالأدلة المحلية فقط. لا يتم نشر الإنتاج أو تعديل بيانات العملاء ضمن هذه الدفعة.

| المرحلة | الوصف | الحالة | الدليل / الملاحظات |
|---|---|---|---|
| **0** | جرد الكود والاختبارات الأساسية وعينات `formula_expression` | `COMPLETED` | نجح `src/test/rate-analysis-v4.test.ts` (21 اختباراً). تم توثيق عيب التقييم الجشع لـ `IF` في `evaluateParameterFormula`. |
| **1** | المحرك الموحد + سجل الدوال الـ19 + المكوّنات المشتركة | `COMPLETED` | `src/lib/formula-engine.ts` (دون `eval` أو `new Function`) + `src/components/formula/formula-components.tsx` (`FormulaInput`, `FormulaBar`, `FormulaFunctionPicker`, `FormulaAutocomplete`) + `src/test/formula-engine.test.ts` (7 اختبارات ناجحة شاملاً §3.1 و§6 و§6.1 وقياس P95 < 300ms على 1,500 بند × 100 تعديل). |
| **2** | ربط مكتبة نماذج البنود (`TemplateResourceDraftLine`) | `PARTIAL` | تم ربط `FormulaBar` و`FormulaInput` في `item-breakdown-library_.edit.$templateId.tsx` وحفظ `formulas` في `src/lib/template-draft-engine.ts` مع تثبيت `reuse_cycles = 1` للموارد غير القابلة لإعادة الاستخدام. **المتبقي:** اختبار E2E من المتصفح (إغلاق/فتح/نسخ/تراجع) باللغتين. |
| **3** | ربط تحليل الأسعار وترحيل قاعدة البيانات | `PARTIAL` | تمت ترقية `InlineFormulaNumericPill` في `pa-grid.tsx` ليستخدم `evaluateUnifiedFormula` مع إظهار زر `ƒx` دائماً وفتح `FormulaFunctionPicker`، وإضافة ترحيل `20261220000027_formula_metadata_columns.sql`. **المتبقي:** دفع الترحيل للخادم المستضاف بعد حل خطأ اتصال Supabase (`status 544`) واختبار E2E من المتصفح. |
| **4** | تعميم المعادلات على جدول الكميات BOQ | `NOT STARTED` | خارج الدفعة الأولى. |
| **5** | تعميم على الموارد وعروض الأسعار والإنتاجية | `NOT STARTED` | خارج الدفعة الأولى. |
| **6** | تعميم على غير المباشر والتحميلات والأرباح | `NOT STARTED` | خارج الدفعة الأولى. |
| **7** | ربط السيناريوهات ومركز ذكاء التسعير | `NOT STARTED` | خارج الدفعة الأولى. |
| **8** | الدوال المتقدمة (`SUMIF`, `XLOOKUP`, إلخ) والمراجع بين البنود | `NOT STARTED` | لم تُضف تبعية `HyperFormula` بسبب ترخيص GPLv3 التجاري. |
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
