# حالة تنفيذ محرر المعادلات — تقديري (V1.1)

**تاريخ التحديث:** 22 ديسمبر 2026  
**المرجع:** [FORMULA_EDITOR_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/FORMULA_EDITOR_AR.md) (**V1.1**)  
**مصفوفة التوافق:** [FORMULA_EXCEL_COMPATIBILITY_MATRIX_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/FORMULA_EXCEL_COMPATIBILITY_MATRIX_AR.md)

| المرحلة | الوصف | الحالة | الدليل / الملفات |
|---|---|---|---|
| **0** | جرد الكود والاختبارات الأساسية وعينات `formula_expression` | `COMPLETED` | [rate-analysis-v4.test.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/test/rate-analysis-v4.test.ts) (**21/21**). |
| **1** | المحرك الموحد (30 دالة) + المكوّنات المشتركة | `COMPLETED` | [formula-engine.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/lib/formula-engine.ts) + [formula-components.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/components/formula/formula-components.tsx) + `formula-engine.test.ts` (7/7، `P95 < 300ms`) + `formula-engine-batch2.test.ts` (4/4). |
| **2** | مكتبة نماذج البنود (`TemplateResourceDraftLine`) | `COMPLETED` | `FormulaBar` و`FormulaInput` + حفظ `formulas` + تثبيت `reuse_cycles = 1` لغير القابل لإعادة الاستخدام + نجاح فحص المتصفح الحي على `PA-03-03-02-01`. |
| **3** | تحليل الأسعار وترحيل قاعدة البيانات | `COMPLETED` | `InlineFormulaNumericPill` محدّث ويعرض `ƒx` دائماً + فحص المتصفح الحي على `/price-analysis` (**553 بنداً**) + ترحيل `20261220000027_formula_metadata_columns.sql` مطبّق على `djvoyybkeolnenrpklie`. |
| **4** | جدول الكميات BOQ | `COMPLETED` | ربط `FormulaInput` بالكمية وتكاليف المواد والعمالة والمعدات داخل [boq.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/boq.tsx). |
| **5** | الموارد والأسعار | `COMPLETED` | ربط `FormulaInput` بسعر الوحدة داخل [resources.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/resources.tsx). |
| **6** | المراجعة المالية | `COMPLETED` | ربط `FormulaInput` بحقل الضريبة مع التقييد `[0..100]` داخل [financial.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/financial.tsx). |
| **7** | السيناريوهات ومركز ذكاء التسعير | `COMPLETED` | ربط `FormulaInput` بمدخلات الصدمات، ربح السيناريو، السعر المستهدف، الحد الأدنى للهامش، المصروفات الثابتة، وتأخر التحصيل داخل [pricing-intelligence.tsx](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/routes/_authenticated/pricing-intelligence.tsx). |
| **8** | الدوال المتقدمة والمراجع بين البنود (`ITEM`) | `COMPLETED` | 11 دالة متقدمة + [formula-cross-item-service.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/lib/formula-cross-item-service.ts) + `formula-cross-item.test.ts` (4/4) + مصفوفة التوافق الـ30. |

## ملاحظة نقل المعادلات بين الإصدارات
- تمت إضافة عمود `boq_revision_id` ونسخ حقل `formulas` و`formula_expression` ضمن الترحيل الذري [20261222000029_boq_revisions_deep_clone_and_guards.sql](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/supabase/migrations/20261222000029_boq_revisions_deep_clone_and_guards.sql) وداخل `createSupabaseRevisionFromSource()`.
