# حالة تنفيذ محرر المعادلات — تقديري (V1.1)

**تاريخ التحديث:** 20 ديسمبر 2026  
**المرجع:** `docs/FORMULA_EDITOR_AR.md` (الإصدار V1.1)

> [!NOTE]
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
