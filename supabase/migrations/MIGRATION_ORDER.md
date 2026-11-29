# سجل ترتيب الترحيلات وخطة المطابقة (CLOUD_RELEASE_PLAN §1)

تقرأ أداة Supabase CLI رقم الإصدار من الجزء الرقمي قبل أول شرطة سفلية (`_`). لتجنّب تصادم الإصدارين `002` و`003` على البادئة `20261125`، تم تثبيت معرفات زمنية فريدة ومرتبة:

| الترتيب | الاسم السابق | الاسم النهائي المعتمد | الحالة البعيدة |
|---|---|---|---|
| 1 | `20261124_001_independence_schema_and_rls.sql` | `20261124_001_independence_schema_and_rls.sql` | يُفحص بـ `supabase migration list --linked` قبل الدفع |
| 2 | `20261125_002_csi_01_10_assemblies_and_quotes.sql` | `20261125000002_csi_01_10_assemblies_and_quotes.sql` | يُطبّق بعد 001 |
| 3 | `20261125_003_v2_excel_tender_rfi_ai.sql` | `20261125000003_v2_excel_tender_rfi_ai.sql` | يُطبّق بعد 002 |
| 4 | — (جديد لتغطية فحص §2) | `20261126000004_rls_completeness_and_atomic_submit_rpc.sql` | يستكمل سياسات RLS للجداول الأربعة ويضيف دالة التقديم الذرية `submit_tender_version` |
| 5 | — (جديد للمرحلة V3.0) | `20261126000005_tender_knowledge_and_assurance_v3.sql` | مكتبة المعرفة، أدلة الأسعار، التعليقات، فحوص الجاهزية، المقارنات الموحدة، فروق BOQ، وسجل التدقيق |
| 6 | — (جديد للتحقق الخادمي) | `20261126000006_server_recompute_submit_rpc.sql` | إعادة حساب إجماليات `submit_tender_version` داخل PostgreSQL والتحقق من الجاهزية وبصمة ملف التقديم + Storage bucket |
| 7 | — (جديد للتصليد وتجهيز التقديم) | `20261126000007_assurance_hardening_and_staging.sql` | جدول تجهيز التقديم `submission_stagings`، توحيد توقيع `submit_tender_version`، حماية الإصدار المقفل، وRPC حفظ المكتبة الذري |
| 8 | — (جديد لمحرر التحليل ومقايسة المالك V4) | `20261128000008_rate_analysis_v4_and_owner_boq.sql` | معاملات التحليل والمراجعات، النسب الست، خرائط الاستيراد المرنة، وخط الأساس لرقابة التكلفة |
| 9 | — (جديد للحفظ الذري والمخرجات) | `20261129000009_atomic_pa_save_and_outbox.sql` | جدول أحداث `domain_outbox_events` وRPC الخادم الذري `save_price_analysis_atomic` بدقة `NUMERIC(38,12)` |
| 10 | — (جديد لضبط الجودة والهالك الشامل) | `20261129000010_quality_control_and_inclusive_waste.sql` | إضافة نوع المورد `quality_control` وعمود `quality_control_cost` ودعم الهالك الشامل في `save_price_analysis_atomic` |

## أوامر التنفيذ في بيئة التجربة ثم الإنتاج

```bash
# 1. التحقق من المشروع المرتبط ومقارنة السجل
supabase link --project-ref <STAGING_OR_PROD_PROJECT_REF>
supabase migration list --linked

# 2. معاينة التغييرات قبل الدفع
supabase db push --dry-run

# 3. التطبيق على التجربة أولاً ثم الإنتاج بعد استيفاء بوابات الاستلام
supabase db push
```
