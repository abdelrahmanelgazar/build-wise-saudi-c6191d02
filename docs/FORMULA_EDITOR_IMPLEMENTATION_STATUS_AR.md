# حالة تنفيذ محرر المعادلات — تقديري (V1.1)

**تاريخ التحديث:** 20 ديسمبر 2026  
**المرجع:** `docs/FORMULA_EDITOR_AR.md` (الإصدار V1.1)

> [!NOTE]
> يلتزم هذا السجل بالحالة الفعلية المثبتة بالأدلة المحلية فقط. لم يتم نشر الإنتاج أو تعديل بيانات العملاء.

| المرحلة | الوصف | الحالة | الدليل / الملاحظات |
|---|---|---|---|
| **0** | جرد الكود والاختبارات الأساسية وعينات `formula_expression` | `COMPLETED` | نجح `src/test/rate-analysis-v4.test.ts` (21/21). |
| **1** | المحرك الموحد + سجل الدوال + المكوّنات المشتركة | `COMPLETED` | `src/lib/formula-engine.ts` (30 دالة — 19 دفعة أولى + 11 دفعة ثانية، صفر `eval`/`new Function`) + `src/components/formula/formula-components.tsx` + `formula-engine.test.ts` (7/7 + `P95 < 300ms`) + `formula-engine-batch2.test.ts` (4/4). |
| **2** | مكتبة نماذج البنود (`TemplateResourceDraftLine`) | `COMPLETED` (محلياً) / بانتظار E2E | `FormulaBar` و`FormulaInput` + حفظ `formulas` + تثبيت `reuse_cycles = 1` لغير القابل لإعادة الاستخدام. |
| **3** | تحليل الأسعار وترحيل قاعدة البيانات | `BLOCKED` (الترحيل البعيد) | `InlineFormulaNumericPill` محدّث ويعرض `ƒx` دائماً. ترحيل `20261220000027_formula_metadata_columns.sql` يجتاز الفحص الصارم (28/28)، لكن الدفع البعيد لمشروع `djvoyybkeolnenrpklie` فشل بسبب `DbConfigLoginRoleStatusError (status 544)`. |
| **4** | جدول الكميات BOQ | `COMPLETED` (محلياً) | ربط `FormulaInput` بحقول الكمية وتكاليف المواد والعمالة والمعدات داخل [boq.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/boq.tsx). |
| **5** | الموارد وعروض الأسعار والإنتاجية | `COMPLETED` (محلياً) | ربط `FormulaInput` بسعر الوحدة داخل [resources.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/resources.tsx). |
| **6** | غير المباشر والتحميلات والأرباح | `COMPLETED` (محلياً) | ربط `FormulaInput` بحقل ضريبة القيمة المضافة مع التقييد `[0..100]` داخل [financial.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/financial.tsx). |
| **7** | السيناريوهات ومركز ذكاء التسعير | `COMPLETED` (محلياً) | ربط `FormulaInput` بكافة مدخلات الصدمات، نسبة ربح السيناريو، السعر المستهدف، الحد الأدنى للهامش، المصروفات الثابتة، وتأخر التحصيل داخل [pricing-intelligence.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/pricing-intelligence.tsx). |
| **8** | الدوال المتقدمة والمراجع بين البنود (`ITEM`) | `PARTIAL` | تم تنفيذ واختبار **11 دالة متقدمة** (`SUMIF`, `SUMIFS`, `COUNTIF`, `COUNTIFS`, `AVERAGEIF`, `SUMPRODUCT`, `INDEX`, `MATCH`, `VLOOKUP`, `XLOOKUP`, `ITEM`) مع عزل الصلاحيات ومنع `IFERROR` من إخفاء `PERMISSION_DENIED`/`CIRCULAR_DEPENDENCY`. المتبقي: ربط `resolveCrossItem` بالخادم ومصفوفة مقارنة مع Excel مرجعي. |

## عوائق خارجية متبقية
1. **اختبار المتصفح الحي (`BLOCKED_BROWSER_CONNECTION`):** ينتظر الضغط على **Allow** في نافذة `"Allow remote debugging?"` في Chrome.
2. **دفع الترحيل البعيد (`20261220000027`):** مشروع Supabase `djvoyybkeolnenrpklie` يرجع `status 544` (مهلة اتصال).
