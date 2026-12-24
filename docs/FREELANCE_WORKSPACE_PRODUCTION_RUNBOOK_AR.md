# دليل التشغيل الإنتاجي: إطلاق مساحة العمل متعددة الشركات والهوية البصرية الجديدة

* **المشروع السحابي (Supabase Target):** `djvoyybkeolnenrpklie` (مرجع `supabase/config.toml`)
* **منصة النشر (Cloudflare Workers):** `taqdiri-platform` (`wrangler.jsonc`)
* **نطاق الدليل:** تطبيق الترحيلات `000033` و`000034` عبر **Supabase SQL Editor** (نظراً لحجب الاتصال المباشر بمنفذ TCP `5432` محلياً)، التحقق من عزل RLS وسلامة البيانات التاريخية، إغلاق القيود النهائية، ونشر التطبيق.

---

## 1. فحوصات ما قبل الترحيل على قاعدة الإنتاج (`Pre-Flight Checks`)

افتح **Supabase Dashboard ← Project `djvoyybkeolnenrpklie` ← SQL Editor** ونفّذ الاستعلامات التالية **قبل** تطبيق أي ترحيل لتوثيق الحالة الراهنة:

### أ. فحص سياسات RLS الحية ورصد أي `FOR ALL` أو `USING (true)` متداخلة
```sql
SELECT
  schemaname,
  tablename,
  policyname,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'workspaces', 'workspace_memberships',
    'companies', 'clients', 'company_client_links', 'projects',
    'resources', 'supplier_quotes', 'supplier_quote_items',
    'tenders', 'tender_transitions', 'tender_submissions',
    'boq_items', 'price_analysis_items', 'price_analysis_markup', 'project_files'
  )
ORDER BY tablename, cmd, policyname;
```

### ب. جرد الأعداد والإجماليات المالية المرجعية (`Baseline Snapshot`)
```sql
SELECT
  (SELECT COUNT(*) FROM public.projects) AS total_projects,
  (SELECT COUNT(*) FROM public.projects WHERE company_id IS NULL) AS projects_without_company,
  (SELECT COUNT(*) FROM public.projects WHERE company_client_link_id IS NULL) AS projects_without_link,
  (SELECT COALESCE(SUM(estimated_value), 0) FROM public.projects) AS total_estimated_value,
  (SELECT COALESCE(SUM(budget), 0) FROM public.projects) AS total_budget,
  (SELECT COUNT(*) FROM public.boq_items) AS total_boq_items,
  (SELECT COUNT(*) FROM public.clients) AS total_clients,
  (SELECT COUNT(*) FROM public.companies) AS total_companies,
  (SELECT COUNT(*) FROM public.resources) AS total_resources,
  (SELECT COUNT(*) FROM public.supplier_quotes) AS total_supplier_quotes;
```

### ج. فحص مساحات العمل والمدراء (`data_admin`) لتفادي الترقية التلقائية الخاطئة
```sql
SELECT
  m.workspace_id,
  COUNT(DISTINCT m.user_id) AS total_members,
  COUNT(DISTINCT m.user_id) FILTER (WHERE m.role = 'data_admin') AS data_admin_count,
  array_agg(DISTINCT m.user_id || ':' || m.role::text) AS members_roles
FROM public.workspace_memberships m
GROUP BY m.workspace_id
ORDER BY data_admin_count DESC, total_members DESC;
```

### د. فحص قيود الحذف الحالية (`ON DELETE SET NULL` vs `RESTRICT`)
```sql
SELECT
  conrelid::regclass AS table_name,
  conname,
  confrelid::regclass AS referenced_table,
  CASE confdeltype
    WHEN 'a' THEN 'NO ACTION'
    WHEN 'r' THEN 'RESTRICT'
    WHEN 'c' THEN 'CASCADE'
    WHEN 'n' THEN 'SET NULL'
    WHEN 'd' THEN 'SET DEFAULT'
  END AS delete_action
FROM pg_constraint
WHERE contype = 'f'
  AND conrelid::regclass::text IN (
    'public.projects', 'public.company_client_links',
    'public.resources', 'public.supplier_quotes'
  )
ORDER BY table_name, conname;
```

> **ملاحظة أمان:** خذ نسخة احتياطية سريعة (Snapshot / Backup) من لوحة Supabase قبل الانتقال للخطوة التالية.

---

## 2. تطبيق ملفات الترحيل في Supabase SQL Editor

نفّذ الملفين بالترتيب الصارم التالي (انسخ محتوى كل ملف بالكامل داخل SQL Editor واضغط **Run**):

1. `supabase/migrations/20261225000033_freelance_multi_company_workspace.sql`
   - ينشئ `public.workspaces` و`private.workspace_memberships` ويُفعّل مزامنة العضويات.
   - يضيف `owner_user_id` **فقط** للحالات غير الملتبسة (يتركها `NULL` عند تعدد مدراء `data_admin`).
   - ينشئ `public.legacy_migration_audit` ويلتقط لقطة الأساس (Stage A) قبل الربط.
   - يوسّع `companies` و`clients` و`company_client_links` و`projects` و`resources` و`supplier_quotes` مع `archived_at` و`ON DELETE RESTRICT` لمنع تسرب الأسعار (`Price Bleed`).
   - يطبّق الربط التلقائي المؤكد `1:1` (Stage B) ويُسجل الحالات الملتبسة والعملاء اليتامى (Stage C).
   - يحدّث دوال `is_active_approved_user` و`get_my_access_status` و`has_active_company_access` و`get_or_bootstrap_my_workspace` لتمكين المهندس المستقل الجديد من إنشاء شركته الأولى.
   - يستبدل جميع سياسات `FOR ALL` و`USING (true)` بسياسات صريحة غير متداخلة لكل عملية (`SELECT / INSERT / UPDATE / DELETE`).
2. `supabase/migrations/20261225000034_legacy_linking_verification_and_constraints.sql`
   - يضيف دالتي `public.get_legacy_linking_status()` و`public.finalize_legacy_project_constraints()`.

### تعيين المالك الصريح للمساحات متعددة المدراء (إن وُجدت)
إذا ظهر في الاستعلام التالي مساحات فيها `owner_user_id IS NULL` (نتيجة وجود أكثر من `data_admin` في مساحة واحدة):
```sql
SELECT id, name, mode, owner_user_id, created_at
FROM public.workspaces
WHERE owner_user_id IS NULL;
```
عيّن المالك الفعلي صراحةً يدوياً (استبدل المعرّفات بالقيم المعتمدة):
```sql
-- نفّذ فقط بعد التحقق من هوية المالك الحقيقي للمساحة
UPDATE public.workspaces
SET owner_user_id = '<ACTUAL_OWNER_AUTH_USER_UUID>'::uuid,
    updated_at = now()
WHERE id = '<TARGET_WORKSPACE_UUID>'::uuid
  AND owner_user_id IS NULL;

-- تأكد من منحه نطاق all_companies في private.workspace_memberships
INSERT INTO private.workspace_memberships (
  identity_id, workspace_id, workspace_role, scope_mode, status
)
SELECT ai.id, '<TARGET_WORKSPACE_UUID>'::uuid, 'data_admin', 'all_companies', 'active'
FROM private.approved_identities ai
WHERE ai.auth_user_id = '<ACTUAL_OWNER_AUTH_USER_UUID>'::uuid
ON CONFLICT (identity_id, workspace_id) DO UPDATE
  SET scope_mode = 'all_companies',
      workspace_role = 'data_admin',
      status = 'active',
      revoked_at = NULL,
      updated_at = now();
```

---

## 3. التحقق بعد الترحيل مباشرة (`Post-Migration Verification`)

### أ. التحقق من خلو الجداول الحساسة من `FOR ALL` و`USING (true)`
```sql
SELECT
  tablename,
  policyname,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'workspaces', 'workspace_memberships',
    'companies', 'clients', 'company_client_links', 'projects',
    'resources', 'supplier_quotes', 'supplier_quote_items',
    'tenders', 'tender_transitions', 'tender_submissions',
    'boq_items', 'price_analysis_items', 'price_analysis_markup', 'project_files'
  )
  AND (
    cmd = 'ALL'
    OR qual = 'true'
    OR with_check = 'true'
  );
```
> **النتيجة المتوقعة:** `0` صفوف.

### ب. التحقق من `ON DELETE RESTRICT` على `resources` و`supplier_quotes` و`projects`
```sql
SELECT
  conrelid::regclass AS table_name,
  conname,
  confrelid::regclass AS referenced_table,
  confdeltype
FROM pg_constraint
WHERE contype = 'f'
  AND conrelid::regclass::text IN (
    'public.projects', 'public.company_client_links',
    'public.resources', 'public.supplier_quotes'
  )
  AND confdeltype = 'n';
```
> **النتيجة المتوقعة:** `0` صفوف على `company_id` / `client_id` / `company_client_link_id` (جميعها أصبحت `confdeltype = 'r'` أي `RESTRICT`).

### ج. مطابقة الأعداد والإجماليات المالية مع خط الأساس
```sql
SELECT public.get_legacy_linking_status();
```
تحقق من أن:
* `deltas.project_count_delta = 0`
* `deltas.estimated_value_delta = 0`
* `deltas.budget_delta = 0`
* `deltas.boq_items_delta = 0`

### د. استعراض السجلات العالقة في `legacy_migration_audit`
```sql
SELECT
  id,
  entity_type,
  entity_id,
  workspace_id,
  reason,
  details,
  captured_at
FROM public.legacy_migration_audit
WHERE record_type = 'entity_issue'
  AND resolved_at IS NULL
ORDER BY entity_type, captured_at;
```

---

## 4. معالجة سجلات «بحاجة إلى ربط» (المشاريع والعملاء اليتامى)

1. **ربط المشاريع القديمة:**
   - من واجهة تقديري: افتح صفحة **المشاريع (`/projects`) ← تبويب «بحاجة إلى ربط»** واربط كل مشروع بشركته وعميله (تُنشأ العلاقة تلقائياً ويُحدّث `legacy_migration_audit`).
   - أو من SQL Editor مباشرة عند الحاجة:
     ```sql
     SELECT public.link_legacy_project_atomic(
       '<PROJECT_UUID>'::uuid,
       '<COMPANY_UUID>'::uuid,
       '<CLIENT_UUID>'::uuid
     );
     ```
2. **معالجة العملاء اليتامى (`clients.workspace_id IS NULL`) غير المرتبطين بأي مشروع:**
   ```sql
   SELECT id, code, name, type, created_at
   FROM public.clients
   WHERE workspace_id IS NULL;
   ```
   لإسناد عميل يتيم إلى مساحة العمل الصحيحة (أو أرشفته):
   ```sql
   UPDATE public.clients
   SET workspace_id = '<TARGET_WORKSPACE_UUID>'::uuid,
       updated_at = now()
   WHERE id = '<ORPHAN_CLIENT_UUID>'::uuid
     AND workspace_id IS NULL;

   UPDATE public.legacy_migration_audit
   SET resolved_at = now()
   WHERE record_type = 'entity_issue'
     AND entity_type = 'client'
     AND entity_id = '<ORPHAN_CLIENT_UUID>'::uuid
     AND resolved_at IS NULL;
   ```
3. **إعادة التحقق قبل القفل النهائي:**
   ```sql
   SELECT public.get_legacy_linking_status();
   ```
   تأكد أن النتيجة تحتوي على:
   * `"unlinked_projects": 0`
   * `"orphan_clients": 0`
   * `"ready_for_strict_constraints": true`

---

## 5. قفل القيود النهائية (`Stage D — Final Constraint Lock`)

> [!CAUTION]
> لا تنفّذ هذا الأمر إلا بعد التأكد من أن `ready_for_strict_constraints = true` في الخطوة السابقة.

```sql
SELECT public.finalize_legacy_project_constraints();
```

تحقق من تطبيق `NOT NULL` على الأعمدة الإلزامية:
```sql
SELECT
  table_name,
  column_name,
  is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'projects' AND column_name IN ('workspace_id', 'company_id', 'client_id', 'company_client_link_id'))
    OR (table_name = 'clients' AND column_name = 'workspace_id')
  )
ORDER BY table_name, column_name;
```
> **النتيجة المتوقعة:** `is_nullable = 'NO'` لجميع الصفوف الخمسة.

---

## 6. بناء ونشر منصة `taqdiri-platform` على Cloudflare Workers

نفّذ الأوامر التالية من جذر المستودع على Windows PowerShell للتحقق الكامل والبناء والنشر:

```powershell
# 1. التحقق من الأنواع والاختبارات الآلية
npx.cmd tsc --noEmit
npm.cmd test

# 2. التحقق الصارم من ترتيب الترحيلات وملفات الإطلاق (djvoyybkeolnenrpklie)
node scripts/cloud-release-check.mjs --strict

# 3. بناء نسخة الإنتاج (Nitro / Cloudflare Module)
npm.cmd run build

# 4. نشر العامل على Cloudflare Workers (taqdiri-platform)
npx.cmd wrangler deploy --config .output/server/wrangler.json
```

> **ملاحظة قواعد المشروع:** يحتوي المستودع على `wrangler.jsonc` وتُنتج عملية البناء `.output/server/wrangler.json` لـ `taqdiri-platform`. تأكد من ضبط متغيرات البيئة والأسرار الإنتاجية (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, ومفاتيح الذكاء الاصطناعي الخادمية فقط) في بيئة Cloudflare Worker قبل إرسال الزيارات.

---

## 7. فحص ما بعد النشر (`Post-Deploy Smoke Test`)

1. **اختبار المهندس المستقل الجديد:** سجّل الدخول بحساب مفعّل بدون شركات سابقة ← تأكد من إنشاء المساحة الشخصية تلقائياً، نجاح إنشاء **الشركة الأولى** وظهورها فوراً في القائمة الجانبية.
2. **اختبار عزل شركتين لنفس العميل:** أضف **«وزارة الصحة»** لشركة أ ثم اربطها بشركة ب بعلاقة مستقلة، وأنشئ مشروع **«مستشفى الرياض»** لكل منهما بأسعار موارد وعروض موردين مختلفة ← تأكد من عدم اختلاط الأسعار عند التبديل من مفتاح **`جميع الشركات ▼`**.
3. **اختبار عزل العضو المدعو لشركة واحدة (`000031`):** سجّل الدخول بعضو مقيد بشركة أ فقط ← تأكد من أنه لا يرى شركة ب ولا عملاءها ولا عروض أسعارها في الشبكة (استعلام مباشر من Supabase يرجع 0 صفوف).
4. **اختبار الأرشفة بدون تسرب الأسعار:** أرشف شركة لديها أسعار مخصصة وعروض موردين ← تأكد من بقاء `company_id` محفوظاً تاريخياً وعدم تحوّل أسعارها إلى مكتبة المساحة (`company_id IS NULL`).
5. **اختبار الهوية البصرية:** افتح التطبيق في متصفح نظيف ← تأكد من تحميل **الوضع الفاتح (`Light Mode`)** افتراضياً، ثم التبديل إلى الوضع الداكن وإعادة التحميل للتأكد من ثبات التفضيل دون أخطاء Hydration.
