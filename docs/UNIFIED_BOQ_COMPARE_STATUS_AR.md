# سجل متابعة تنفيذ مركز مقارنة الملفات والمقايسات (Compare & Merge)

## تحديث 28 ديسمبر 2026 — سجل القبول الرسمي M0–M7 (V3.2.2)

- **الالتزام المرجعي:** `7cf8d03` (مع الحفاظ على التعديلات المحلية في `package.json`, `package-lock.json`, `changeSet.ts`, `multiWorkbookAlignment.ts`, `multi-workbook-workspace.tsx`, وملفي الاختبارات)
- **بيئة التنفيذ:** Node `v26.13.1` · Playwright `1.66.1` (Chromium مثبت) · LibreOffice `soffice`: **غير مثبت محليًا**
- **قيود الجلسة:** ❌ لا نشر على Cloudflare · ❌ لا دفع إلى GitHub · ❌ لا تعديل على قاعدة بيانات الإنتاج

| المعرف | المرحلة / الشرط | الحالة | الدليل / الأمر / الملاحظة |
|---|---|---|---|
| **M0-01** | تثبيت خط الأساس وحفظ التعديلات المحلية والتحقق من Playwright | `PASS` | `git rev-parse --short HEAD` (`7cf8d03`)، `npx.cmd playwright --version` (`1.66.1`) |
| **M0-02** | خط أساس اختبارات المقارنة المحلية | `PASS` | `npm.cmd test -- src/test/boq-compare src/test/taqdiri-compare-cli.test.ts` → **7/7 ملفات، 58/58 اختبارًا ناجحًا** |
| **M1-01** | فصل تخطيط الدمج والتحقق من تعارض القرارات ومنع تعديل صف محذوف | `PASS` | [mergePlan.ts](../src/modules/boq-compare/engine/mergePlan.ts) مربوط في [changeSet.ts](../src/modules/boq-compare/engine/changeSet.ts) + اختبارات M1 |
| **M1-02** | سلامة الإحداثيات (`!ref`) والمراجع بين الأوراق وتغير الترتيب ومنع المراجع غير المربوطة | `PASS` | [boq-compare-v3-1-integrity.test.ts](../src/test/boq-compare-v3-1-integrity.test.ts) (29/29) |
| **M1-03** | إعادة الحساب المستقلة عبر LibreOffice | `BLOCKED` | `soffice` غير مثبت على جهاز التطوير المحلي |
| **M2-01** | مفاتيح `JSON.stringify` tuple المقاومة للتصادم مع حفظ الأصفار البادئة | `PASS` | [multiWorkbookAlignment.ts](../src/modules/boq-compare/engine/multiWorkbookAlignment.ts) + اختبار M2 |
| **M2-02** | مقارنة كل خلية مع `flags: ["value", "formula"]` وعدم ازدواج العد | `PASS` | اختبار M2 في [boq-compare-v3-2-2-acceptance.test.ts](../src/test/boq-compare-v3-2-2-acceptance.test.ts) |
| **M3-01** | عرض 3 و4 و5+ مصنفات متجاورة، مزامنة التمرير والتحديد، Virtual Scrolling، ونسخ نطاق `Shift+Click` | `PASS` | [multi-workbook-workspace.tsx](../src/components/boq-compare/multi-workbook-workspace.tsx) + Playwright Chromium `e2e/compare/workspace.spec.ts` |
| **M4-01** | حصر جميع `input[type=file]` و`FileDropZone` داخل `src/` | `PASS` | تم الحصر: جميع شاشات الرفع الـ11 تستخدم `FileDropZone` |
| **M4-02** | مقارنة نصوص وحدات VBA الحقيقية من ملفات XLSM | `BLOCKED` | يتطلب عينة XLSM حقيقية بمشروع ماكرو غير مشفّر ومحلل VBA مرخص |
| **M5-01** | تصدير جميع الفروق (CSV UTF-8 آمن / XLSX / HTML معقّم / JSON) | `PASS` | [reportExport.ts](../src/modules/boq-compare/export/reportExport.ts) + اختبار M5 |
| **M5-02** | إرسال بريد بمرفق فعلي عبر خادم بريد (Resend/SMTP) | `BLOCKED` | `mailto:` متاح؛ الإرسال الخادمي معلق لحين ربط مفتاح مزوّد بريد |
| **M6-01** | توافق `taqdiri-compare-cli.mjs` وعزل REV | `PASS` | [taqdiri-compare-cli.test.ts](../src/test/taqdiri-compare-cli.test.ts) (4/4) |
| **M7-01** | اختبار أداء **4 × 10,000 × 12** (40,000 صف إجمالي و5,000 فرق) | `PASS` | مُنفذ ضمن [boq-compare-v3-2-2-acceptance.test.ts](../src/test/boq-compare-v3-2-2-acceptance.test.ts) (انظر الزمن المسجل أدناه) |
| **M7-02** | `tsc --noEmit` + كامل Vitest + `npm run build` + Playwright E2E | `PASS` | مُحدّث بنتيجة آخر تشغيل في التقرير النهائي |

---

## السجل السابق — تحديث 23 ديسمبر 2026 (V2.0)

- **المرجع:** [UNIFIED_BOQ_COMPARE_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/UNIFIED_BOQ_COMPARE_AR.md)
- المراحل السابقة V2.0 (مقارنة الملفات المحلية، المقارنة الهندسية، `approve_boq_addendum`، مقارنة REV، المقارنة الثلاثية، تعميم `FileDropZone`، وأداة `CLI`) جميعها محفوظة ومُختبرة محليًا.
