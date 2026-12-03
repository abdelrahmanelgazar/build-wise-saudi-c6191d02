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
| 11 | — (جديد لفرز العروض والترجمة ومطابقة المقايسة) | `20261129000011_quote_triage_translation_boq_matching.sql` | جداول `quote_scan_triage_lines` و`quote_line_translations` و`boq_matching_decisions` ودالة الحفظ الذري `save_quote_with_triage_atomic` |
| 12 | — (جديد لسجل مستندات العروض والتدقيق وعقد التسعير) | `20261129000012_supplier_quote_documents_and_pricing_contract.sql` | جداول `supplier_quote_documents` و`supplier_quotation_audit_events` وحقول تصنيف المورد والضريبة وبصمة المستند |
| 13 | — (جديد لعقد الحفظ الموحد وتراجع الاستدعاء) | `20261129000013_unified_quote_contract_and_boq_recall_rpc.sql` | بصمة تعارض `request_payload_hash`، وفصل السعر الأصلي ورسوم الطلب، وتتبع دفعات الاستدعاء `recall_batch_id` وتوحيد RPC الحفظ |
| 14 | — (جديد لصيانة وتنظيف مستندات العروض المرحلية) | `20261129000014_quote_document_maintenance_rpc.sql` | دالة الخادم `cleanup_orphaned_quote_documents` لتعليم وتنظيف الأصول المؤقتة المنتهية بدون مرجع حي |
| 15 | — (جديد لذاكرة المساعد الحواري ودفعات التسعير) | `20261129000015_ai_chat_sessions_and_pricing_batches.sql` | جداول `ai_chat_sessions` و`ai_chat_messages` و`ai_pricing_batches` و`ai_pricing_batch_items` و`ai_provider_diagnostics` مع RLS |
| 16 | — (جديد لإدارة وتبديل مزودي الذكاء الاصطناعي) | `20261130000016_ai_provider_profiles_and_secrets.sql` | جدول `ai_provider_profiles` الآمن و`ai_provider_secrets` المغلق للخادم مع دوال `upsert_user_ai_provider_config` و`revoke_user_ai_provider_key` |
| 17 | — (جديد لكتالوج النماذج وسياسات المهام ومراجعة مقارنة BOQ) | `20261130000017_model_catalog_task_policies_and_comparison_review.sql` | جداول `ai_model_catalog_entries` و`ai_task_routing_policies` و`boq_comparison_batches` و`boq_comparison_items` وتوسعة `openrouter` مع RLS |
| 18 | مسودات المقارنة | `20261130000018_boq_comparison_drafts.sql` | حفظ مسودة التحليل وتطبيقها مع تحديث المقايسة في معاملة واحدة |
| 19 | سلامة النطاق والحفظ الدفعي | `20261203000019_boq_scope_safety_and_atomic_batch_rpcs.sql` | جدول إيصالات `boq_operation_receipts` ودالتا `clear_boq_scope_atomic` و`save_priced_boq_batch_atomic` بعزل `IS NOT DISTINCT FROM` |
| 20 | نقاط المعاملات الذرية | `20261203000020_boq_transaction_entrypoints.sql` | معاملات إفراغ الدراسة واستبدال Excel وحفظ التحليلات والمقارنة مع الإيصالات |
| 20 | معاملات إفراغ واستبدال الدراسة وحفظ التحليلات | `20261203000020_boq_transaction_entrypoints.sql` | ربط الواجهة بمعاملات النطاق، وفحص هوية الصفوف، وأرشفة قالب الدراسة، وإيصالات الحفظ |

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


