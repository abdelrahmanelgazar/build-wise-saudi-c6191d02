# سجل متابعة تنفيذ مركز مقارنة الملفات والمقايسات (Compare & Merge)

**تاريخ التحديث:** 23 ديسمبر 2026  
**المرجع:** [UNIFIED_BOQ_COMPARE_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/UNIFIED_BOQ_COMPARE_AR.md)

| المرحلة | الحالة | الأدلة / المتبقي |
|---|---|---|
| **الأولى — مقارنة الملفات المحلية والتصدير الملوّن** | `COMPLETED` (محلياً) | محولات Excel/XLSM/XLS/CSV/Paste + التنظيف (`Trim`/`Del Empty`/`Dedup`/`Sort`/`Copy`) + `HDR`/`KEY` + ربط الأعمدة + Web Worker + تصدير **ExcelJS** ملوّن + **HTML** + **TSV**. |
| **الثانية — المقارنة الهندسية والمعادلات** | `COMPLETED` (محلياً) | مطابقة متعددة المستويات + مقارنة `R1C1` والحرفية + اكتشاف `C35→C40` وتحويل الوحدات + الأثر المالي عبر `src/lib/boq-revisions/`. |
| **الرابعة A — الدمج الآمن (`approve_boq_addendum`)** | `COMPLETED` | تم تطبيق ترحيل [20261223000030_approve_boq_addendum_rpc.sql](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/supabase/migrations/20261223000030_approve_boq_addendum_rpc.sql) بنجاح على الإنتاج `djvoyybkeolnenrpklie` (`Success. No rows returned`). |
| **الثالثة — مقارنة إصدارات `REV` الحقيقية** | `COMPLETED` (الواجهة مربوطة بـ Supabase) | وضع `revision_vs_revision` يقرأ الإصدارات الحقيقية للمشروع النشط عبر `listSupabaseBoqRevisions` و`loadSupabaseRevisionWithItems`. |
| **الرابعة B — المقارنة الثلاثية** | `COMPLETED` (بمصادر حقيقية) | تم استبدال البيانات الثابتة بمدخلات فعلية لكل فرع (**A الأصل / B الشركة / C المالك**) عبر رفع ملف أو لصق، مع زر مثال صريح منفصل. |
| **V2.0 — المقارنة متعددة الملفات والبيانات الوصفية** | `COMPLETED` (محلياً) | مكون `FileDropZone` (سحب وإفلات)، وضع **`مقارنة متعددة (1:N)`** ومصفوفة **`All-to-All`**، محوّل `XML`/`TXT` للقراءة فقط، استخراج ومقارنة البيانات الوصفية للمصنفات (التنسيقات، التعليقات، الأسماء المعرّفة، VBA للقراءة فقط دون تنفيذ)، تصدير **CSV** / **JSON** / **Email (`mailto:`)**. |

| **تعميم `FileDropZone` وعزل الإصدارات** | `COMPLETED` (محلياً) | إضافة `useActiveRevisionId` / `setActiveRevisionId` في `active-project.ts`، ربط `scopeRowsByTenderAndRevision` في جميع الشاشات الـ8 (`boq.tsx`، `price-analysis.tsx`، `financial.tsx`، `reports.tsx`، `pricing-intelligence.tsx`، `enterprise-hub.tsx`، `tender-assurance.tsx`، `ai-assistant.tsx`)، وتعميم `FileDropZone` على جميع المواضع الـ10 المتبقية خارج `/boq-revision-compare`. |
| **أداة `CLI` ومواءمة `Supabase`** | `COMPLETED` (محلياً) | إضافة [taqdiri-compare-cli.mjs](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/scripts/taqdiri-compare-cli.mjs) + [TAQDIRI_COMPARE_CLI_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/TAQDIRI_COMPARE_CLI_AR.md) لتكامل `Git` / `SVN` / `Perforce`، ومواءمة `supabase/config.toml` مع `djvoyybkeolnenrpklie`. |

## نتائج التحقق الحالية (V2.0)
- `npx.cmd tsc --noEmit`: نجاح (0 أخطاء).
- `npm.cmd test`: `40 passed | 1 skipped (41)` ملفات اختبار، `231 passed | 1 skipped (232)` اختباراً.
- `npm.cmd run build`: نجاح كامل (يتضمن `compare.worker` و`exceljs`).

## ما بقي (خارجي يتطلب تدخلاً مباشراً)
1. مقارنة مرجعية يدوية على عينات مصطنعة مع برنامج **xlCompare** المكتبي واختبار E2E على مشروع عميل فعلي.
2. النشر الإنتاجي على **Cloudflare Workers** بعد اعتمادك المباشر.
