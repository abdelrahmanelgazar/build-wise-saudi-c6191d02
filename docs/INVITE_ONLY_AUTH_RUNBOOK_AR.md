# دليل تفعيل نظام التسجيل بالدعوات فقط على الإنتاج (Invite-Only Auth Runbook)

**المشروع الحي:** `djvoyybkeolnenrpklie` (`main · PRODUCTION`)  
**الترحيل:** [20261224000031_invite_only_auth_schema.sql](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/supabase/migrations/20261224000031_invite_only_auth_schema.sql)

## 1. جرد الحسابات الحالية قبل الإغلاق (إلزامي لمنع القفل الذاتي)
نفّذ هذا الاستعلام في **Supabase SQL Editor** واعتمد حسابَي إدارة واسترداد أولاً:
```sql
SELECT id, email, created_at, email_confirmed_at, last_sign_in_at
FROM auth.users
ORDER BY created_at;

SELECT id, workspace_id, name, code FROM public.companies ORDER BY created_at;
SELECT * FROM public.user_roles;
SELECT * FROM public.workspace_memberships;
```

## 2. تطبيق الترحيل `000031`
1. الصق محتوى [20261224000031_invite_only_auth_schema.sql](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/supabase/migrations/20261224000031_invite_only_auth_schema.sql) في SQL Editor وشغّله.
2. أدخل حسابَي الإدارة والاسترداد المعتمدين في `private.approved_identities` و`private.company_access` بحالة `active` قبل إغلاق التسجيل العام.
3. تأكد من تفعيل **MFA (TOTP)** لحسابَي الإدارة بحيث يصبح مستوى الجلسة `aal2`.

## 3. إعدادات Supabase Auth الحية
من **Authentication → Settings / Providers / Hooks**:
1. **تعطيل التسجيل العام:** `Allow new users to sign up` = **OFF**.
2. **تعطيل Google OAuth مؤقتاً** لحين اجتياز اختبارات ربط الحسابات في Staging.
3. **إعداد مدة OTP:** `5 دقائق` (300 ثانية) ومعدل الإرسال `60 ثانية`.
4. **نشر وتفعيل الخطافات الثلاثة:**
   - `supabase/functions/auth-before-user-created` → **Before User Created Hook**
   - `supabase/functions/auth-send-email-hook` → **Send Email Hook**
   - `supabase/functions/auth-custom-access-token` → **Custom Access Token Hook**

## 4. أسرار Cloudflare Workers
أضف المتغيرات السرية على Worker `taqdiri-platform` (دون وضعها في المتصفح أو Git):
```bash
npx.cmd wrangler secret put SUPABASE_URL --config .output/server/wrangler.json
npx.cmd wrangler secret put SUPABASE_SERVICE_ROLE_KEY --config .output/server/wrangler.json
```

## 5. اختبارات القبول اليدوية قبل الإعلان الرسمي
1. تجربة بريد مجهول عبر كلمة المرور وOTP والاتصال المباشر بـ `/auth/v1/otp` ← صفر حسابات وصفر رسائل.
2. إصدار دعوة عبر تبويب **«الإعدادات ← الصلاحيات»** وتجربة النقر المزدوج ← تفعيل واحد فقط.
3. تعليق عضوية أثناء جلسة نشطة ← رفض الطلب التالي وتحويل فوري إلى `/auth`.
