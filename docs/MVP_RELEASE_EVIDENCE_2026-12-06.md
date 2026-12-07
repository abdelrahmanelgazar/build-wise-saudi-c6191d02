# سجل أدلة وبوابات إطلاق MVP — تقديري (تاريخ: 2026-12-07)

- **رقم الالتزام الأساسي (Commit SHA):** `f55f051`
- **تاريخ التوليد (UTC):** `2026-12-07T13:28:23.416Z`
- **عدد الترحيلات المراجعة:** `21` (من `20261123_000_base_schema_bootstrap.sql` إلى `20261203000020_boq_transaction_entrypoints.sql`)
- **حالة القرار الحالي:** **مرشح للتجربة (Staging Candidate)** — لا يحتوي هذا السجل على أي أسرار أو مفاتيح.

## 1. نتائج الفحص الآلي المحلي (اليوم 1)

| البوابة | الأمر المنفّذ | الحالة | الزمن (ms) | الملخص |
|---|---|---|---|---|
| فحص الترحيلات والإصدار | `node scripts/cloud-release-check.mjs --strict` | **ناجح** | 434 | 21 ترحيلاً، 0 أخطاء |
| فحص TypeScript | `npx.cmd tsc --noEmit` | **ناجح** | 15456 | 0 أخطاء |
| اختبارات القبول والوحدة | `npx.cmd vitest run` | **ناجح** | 16816 | نجحت جميع الاختبارات |
| بناء الإنتاج | `npm.cmd run build` | **ناجح** | 10285 | اكتمل بناء Vite/Nitro بنجاح |

## 2. مصفوفة بوابات الإطلاق (اليوم 1 – اليوم 5)

| البوابة | البيئة | رقم البناء | الحالة | دليل التشغيل / الملاحظة | المعتمد |
|---|---|---|---|---|---|
| اليوم 1: بناء نظيف + `tsc` + `vitest` + `cloud:check` | محلي | `f55f051` | **ناجح** | ناتج `node scripts/mvp-release-evidence.mjs` (نجحت جميع الاختبارات) | مسؤول الإصدار |
| اليوم 1: مقارنة ترحيلات Staging + `dry-run` + HTTPS + تدوير مفتاح المزود | Staging | — | **لم يُختبر** | يتطلب وصول Supabase / الاستضافة الفعلية وتدوير المفتاح على الخادم | مسؤول الإصدار والبيانات |
| اليومان 2–3: استيراد فيفا وتوثيق فروق `02-01-02` (20.00) و`02-04-01` (37.70) و`04-01-01` (34,500) + سلم C40←C35 | محلي (آلي) / Staging (فعلي) | `f55f051` | **ناجح محلياً / لم يُختبر على Staging** | مغطى آلياً في `platform-five-priorities-acceptance.test.ts` و`executive-appendix-04-01-01.test.ts`؛ يلزم تشغيله على ملف فيفا الفعلي | مهندس التسعير |
| اليومان 2–3: عزل منافستين + 1,097 صفاً + فشل/تزامن/إعادة إرسال + استعادة DB وStorage | محلي (آلي) / Staging (فعلي) | `f55f051` | **ناجح محلياً / لم يُختبر على Staging** | مغطى آلياً في `boq-scope-safety-and-tracer.test.ts`؛ يلزم تنفيذه على قاعدة Staging المستضافة | مسؤول البيانات |
| اليوم 4: فتح نسخ التصدير الثلاث في Microsoft Excel ومراجعة الطباعة والمجاميع والخصوصية | Excel / Staging | `f55f051` | **ناجح محلياً (OOXML) / لم يُختبر في Excel** | فحص OOXML والخصوصية ناجح آلياً؛ يلزم فتح النسخ الثلاث بصرياً في Excel | مهندس التسعير ومسؤول Excel |
| اليوم 5: تجربة المتصفح على Staging + قياس الأزمنة + إقرار مفاتيح الإيقاف المؤقت | Staging | `f55f051` | **لم يُختبر** | مفاتيح الإيقاف المؤقت (`isMvpOperationalGateEnabled`) مفعّلة في الكود لـ`pricedBoqBatchWrite` و`ownerOoxmlExport` و`comparisonDraftCreate` | مسؤول الإصدار ومالك المنصة |

## 3. ضوابط المراقبة والرجوع (أول 48 ساعة)

- إيقاف فوري لمسار الكتابة الدفعية للاستيراد عبر `VITE_PAUSE_PRICED_BOQ_WRITE=1` (تبقى المعاينة متاحة).
- إيقاف فوري لمسار تصدير ملف المالك عبر `VITE_PAUSE_OWNER_EXPORT=1`.
- إيقاف إنشاء مسودات مقارنة جديدة عبر `VITE_PAUSE_COMPARISON_DRAFTS=1` مع بقاء الوصول للأعمال المحفوظة.


## أدلة التشغيل اليدوية

### 1. التحقق الآلي في Microsoft Excel 16.0 وبصمات SHA-256 لملفات فيفا (المرشح `8dd365b`)

تم فتح صادرات فيفا الثلاث في Microsoft Excel 16.0 (`owner_only`, `owner_with_appendix`, `owner_with_summary`) مع إعادة احتساب كاملة (`CalculateFullRebuild`) وتصدير PDF: عدد أخطاء الصيغ `0` في كل نسخة، اتجاه طباعة `القسم الثاني-أعمال الموقع` محفوظ (`Landscape = 2`)، وقراءات البند `02-01-02` هي `I11 = 107` و`K11 = 8,025,000`.

| الملف | SHA-256 |
|---|---|
| أصل المالك (`مستشفى_عام_50_سرير_-_فيفا_-_جازان.xlsx`) | `aec6300491863a8c11568fe1430db1473837b491c47e66c6214c447efb914d4d` |
| المسعّر (`مستشفى_عام_50_سرير_-_فيفا_-_جازان+تحليل_الاسعار_-_c&a.xlsx`) | `0d24fa6374a4cd08bd7646e65e3e066f5ed4b3a61e27ab32fd267af67eb9d744` |
| `fifa-owner_only.xlsx` (19 ورقة، 0 أخطاء صيغ) | `2835694f6ede9f593f251b0d18e75a5f4a0f17320ed425dae31650afd8711e3b` |
| `fifa-owner_with_appendix.xlsx` (20 ورقة، `Rate_Analysis_Appendix`، 0 أخطاء صيغ) | `fe59aad553e7ab897b7d5a0848420a372919e643e65c742053241337faf272ab` |
| `fifa-owner_with_summary.xlsx` (20 ورقة، `Direct_Cost_Summary`، 0 أخطاء صيغ) | `f01c6041e2a704369ab1b5644029a5e602e6396d907af929ea14c3f2d92269d7` |

### 2. التحقق الحي على قاعدة Supabase المستضافة (`djvoyybkeolnenrpklie`) — 7 ديسمبر 2026

- **البيئة:** مشروع Supabase `djvoyybkeolnenrpklie` (`ACTIVE_HEALTHY`, Postgres `17`, منطقة `ap-southeast-2`).
- **تطبيق الترحيلات:** `21 / 21` مطبّقة (`public_tables = 53`، `rls_enabled_tables = 53` [100%]، `public_rls_policies = 62`، `storage_rls_policies = 7`، `public_functions = 21`).
- **اختبارات القبول الحية (اليومان 2–3) على القاعدة المستضافة (5/5 ناجحة، تلاها تنظيف كامل إلى `0` صفوف):**
  1. `seed_1097_and_sibling_tender`: **ناجح** (`t1_imported = 1097`, `t2_imported = 10`).
  2. `mid_replace_rollback_1097_intact`: **ناجح** — فشل مقصود وسط الاستبدال (`boq_items_parent_id_fkey`) أبقى الـ `1,097` صفاً السابقة كاملة.
  3. `scoped_clear_idempotent_and_sibling_isolated`: **ناجح** — إفراغ النطاق حذف `1,097` صفاً بالضبط، وإعادة إرسال نفس `operation_id` أعادت الإيصال نفسه (`retry_identical = true`)، وبقيت المنافسة الثانية سليمة (`10` صفوف، مجموع مواد `2,500`، نسخة Excel نشطة `1`).
  4. `concurrent_revision_conflict_detected`: **ناجح** — رفض تعديل الجلسة الثانية المتقادم بـ `CONCURRENT_EDIT_CONFLICT` (`v2` مقابل `v1`).
  5. `cross_company_rls_and_rpc_denied`: **ناجح** — حساب شركة أخرى رأى `0` صفوف في `projects / boq_items / tenders / project_files` عند الاستعلام بالمعرّف المباشر، ورفض `commit_boq_scope` الطلب بـ `PROJECT_ACCESS_DENIED`.
- **التحقق بعد التنظيف:** `projects = 0`, `boq_items = 0`, `tenders = 0`, `files = 0`, `receipts = 0`.
- **المتبقي خارج CLI:** نشر خادم TanStack Start على استضافة سحابية، وتدوير مفتاح مزوّد الذكاء الاصطناعي من لوحة المزوّد، وتجربة استعادة نسخة احتياطية كاملة لـ DB وStorage في مشروع منفصل، والمراجعة البصرية لـ PDF وتوقيعات الإطلاق.
