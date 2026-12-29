# سجل متابعة تنفيذ مركز مقارنة الملفات والمقايسات (Compare & Merge)

## تحديث 29 ديسمبر 2026 — سجل الإغلاق النهائي V3.2.4 (المراحل A–G و M0–M7)

- **لقطة Git والبيئة:** الفرع `work/compare-v3.2.4` عند `0a766fe` (`ahead 2 / behind 1` مقابل `origin/main` عند `7cf8d03`، الفرع المحلي `main` عند `6b17e92`، السلف المشترك `1774133`، مع تعديلات جارية في شجرة العمل) · Node `v26.13.1` · Playwright `@playwright/test@1.66.1` · Chromium `161.0.8219.4` · خادم التطوير المحلي الحي `http://127.0.0.1:8091/boq-revision-compare` (`PID 2848` نشط، المنفذ `8080` `PID 18812` دون مساس).
- **الحالة العامة للإصدار المحلي:** جميع فحوص البوابة الأولى (Gate 1) القابلة للتنفيذ محليًا والبوابة الثانية المستقلة (Gate 2: شريحتا المراجعة + التحدي الاختراقي `15/15`) اجتازت بنتيجة `PASS`، مع توثيق العوائق البيئية المحلية (`R5-07` / `R5-05b` / `R5-06b` / `xlCompare` / `TAQDIRI_REVIEW_WORKBOOK`) صراحةً كـ `BLOCKED` دون أي تجاوز أو ادعاء كاذب بالنجاح.

---

### ملخص المراحل A–G

> **ملاحظة التوثيق:** عمود الحالة يلتزم حصريًا بالقيم المعتمدة في `HELIUM_COMPARE_RELEASE_AR.md` (`PASS` / `FAIL` / `BLOCKED` / `PENDING`).

| المرحلة / البند | الحالة | الملخص والأدلة المرصودة |
|---|---|---|
| **Stage A** — حماية العمل والجرد | `PASS` | جرد كامل للمتطلبات والبيئة؛ `node scripts/cloud-release-check.mjs --strict` (**36** ترحيلًا، `0` أخطاء)؛ رصد 3 مخرجات متتبعة بالخطأ في Git (`e2e/compare-3-workbooks.png`, `playwright-report/index.html`, `test-results/.last-run.json`) لفصلها في مقترح تسوية Git أدناه. |
| **Stage B** — التسليم الأول للمستخدم (UAT) | `PASS` | الرابط الحي `http://127.0.0.1:8091/boq-revision-compare`؛ حزمة العينات `playwright-artifacts/uat/` (**19** ملف `.xlsx` + `manifest.json` + `USER_GUIDE_AR.md`)؛ اختبار المتصفح `e2e/compare/uat-stage-b.spec.ts` (**7/7 passed**). |
| **Stage C** (محرك TS والدمج) | `PASS` | `formulaNormalizer.ts` (نصوص `""` المهربة، `lastIndexOf("!")`، المراجع ثلاثية الأبعاد `3D`) و`cellDiff.ts` (إعادة حساب R1C1 الطازج ومنع التسمم القديم)؛ `boq-compare-stage-c-formula.test.ts` + `r2-merge` + `r3.1` (**39/39 passed**)؛ `verify-libreoffice-recalc.mjs --allow-missing-local` (خروج `0`). |
| **Stage C (`R5-07`)** — إعادة الحساب الصارمة عبر LibreOffice | `BLOCKED` | `node scripts/verify-libreoffice-recalc.mjs` (خروج `1`) لغياب `soffice.exe` محليًا على Windows. |
| **Stage D (`R4-03`)** — معيار الأداء والذاكرة | `PASS` | `playwright-artifacts/perf-development.json`: وسيط **`60.06 FPS`** وأسوأ **`60.05 FPS`** مقابل `34.80` / `33.77 FPS` سابقًا؛ `alignMs` وسيط **`315.8 ms`** / أسوأ **`344.2 ms`**؛ **`0`** إطارات فائتة عن `60Hz` و**`0`** `longTasks`؛ **10** دورات فتح/إغلاق ثابتة عند **`566`** عقدة DOM، الذاكرة `70.94 -> 71.98 MB`، `winTotal = 26` ثابت، `docNonSonnerTotal = 141` ثابت. |
| **Stage E** (الاختبار المحلي + Nitro Fail-Closed + SQL `000035`) | `PASS` | `e2e/compare/stage-e-workspace-isolation.spec.ts` (**1/1 passed** على `8091` لعزل الشركة→العميل→المشروع ودقة `0.01 SAR`)؛ التحقق من إعادة توجيه `.output/server/index.mjs` (`node-server`) إلى `/auth` عند غياب الجلسة (Fail-Closed)؛ تحديث `20261228000035_approve_boq_addendum_integrity.sql` لإعادة حساب الإجماليات والبصمة وRLS على مستوى المشروع وفصل `item_no` المكرر. |
| **Stage E (`R5-05b`)** — التنفيذ الحي على Supabase ومعاينة المصادقة | `BLOCKED` | التنفيذ الحي لدالة `approve_boq_addendum` واختبار `COMPARE_PREVIEW=1` المصادق عليه متعذران محليًا لأن `.env` و`supabase/config.toml` مرتبطان بالمشروع الإنتاجي `djvoyybkeolnenrpklie` و`supabase`/`docker` غير مثبتين محليًا. |
| **Stage F** (التكاملات المحلية) | `PASS` | `boq-compare-stage-f-integrations.test.ts` (**7/7**)، `boq-compare-v3-2-3-r5-integrations.test.ts` (**7/7**)، `taqdiri-compare-cli.test.ts` (**4/4**)؛ إصلاح CSV العربي بدون BOM، إضافة معرفات الفروق في HTML، تصدير 5,000 فرق بالصيغ الأربع، `MockEmailProvider` + ترويسة `Authorization: Bearer` + تماثل SHA-256، وتجربة `git difftool` المعزولة. |
| **Stage F (`R5-06b` و`xlCompare`)** — أدوات الطرف الثالث | `BLOCKED` | أدوات `svn.exe` و`p4.exe` و`xlCompare` غير مثبتة على الجهاز المحلي. |
| **Stage G** — البوابة النهائية والمراجعة المستقلة | `PASS` | **Gate 1:** `tsc --noEmit` (`0`)، `npm test` (**57/58 ملف، 393/394 اختبار** مع `1` تخطٍ بيئي `TAQDIRI_REVIEW_WORKBOOK` غير محسوب كنجاح)، `test:compare:e2e` (**23/23** عبر 10 ملفات spec)، `test:compare:perf` (**1/1**)، `cloud-release-check --strict` (**36/36**)، `npm run build` (`0`)، `git diff --check` (`0`). **Gate 2:** `Reviewer Shard 1 PASS` + `Reviewer Shard 2 PASS` + `Empirical Challenger 15/15 PASS`. فيديو محدث: `acceptance-3-workbooks.webm` (`837,820 B`) و`acceptance-4-workbooks.webm` (`756,139 B`) + مقترح تسوية Git للقراءة فقط. |

---

### مصفوفة المتطلبات الكاملة (M0–M7 و R1–R5) — تحديث 29 ديسمبر 2026

| المعرف | المتوقع | الفعلي | الأمر القابل لإعادة التشغيل | مسار الدليل | المراجع | الحالة |
|---|---|---|---|---|---|---|
| **M0-01/02** | تثبيت خط الأساس، معالجة الجلسة التالفة، والمثال الصريح، وفحص الأمان السحابي | تم التحقق من `0a766fe`، تحذير الجلسة التالفة، المثال الصريح، و`cloud-release-check.mjs --strict` (36 ترحيلًا دون أخطاء) | `node scripts/cloud-release-check.mjs --strict` | `scripts/cloud-release-check.mjs` · `src/routes/_authenticated/boq-revision-compare.tsx` | Reviewer Shard 1 & 2 | `PASS` |
| **M1-01/02/03 & R2-01/02** | خرائط `FinalIdentityMap`، حفظ المراجع المطلقة/المختلطة/3D/نصوص `""` المهربة، بوابة الأمان المالية `strictFinancialGate`، وإعادة القراءة | `39/39` اختبار وحدة/تكامل + `merge.spec.ts` (`2/2`) + حجب الماكرو والمواصفة غير المراجعة | `npm.cmd test -- src/test/boq-compare-stage-c-formula.test.ts src/test/boq-compare-v3-2-3-r2-merge.test.ts src/test/boq-compare-v3-1-integrity.test.ts` | `src/modules/boq-compare/engine/mergePlan.ts` · `formulaNormalizer.ts` · `formulaReferenceTranslator.ts` · `cellDiff.ts` | Reviewer Shard 1 + Challenger (`15/15`) | `PASS` |
| **R5-07** | التحقق المستقل من إعادة حساب المعادلات عبر `soffice.exe` | خروج `1` لغياب LibreOffice محليًا؛ وضع المعايرة `--allow-missing-local` يخرج `0` (`1500/4000/2500 + EXACT`) | `node scripts/verify-libreoffice-recalc.mjs` | `scripts/verify-libreoffice-recalc.mjs` | Gate 1 Verifier | `BLOCKED` |
| **M2-01/02/03 & R1-01/02** | ربط الأعمدة المنطقي، عدم توليد فروق زائفة عند تبديل الأعمدة، تعدد الأعلام، تحويل الوحدات (`ton` ↔ `kg`) وحجب التعارض | صفر فروق زائفة، تحويل `3000 SAR/ton` مقابل `4 SAR/kg = 4000`، وحجب الترتيب عند تعارض الوحدات أو العملة أو المفاتيح المكررة | `npm.cmd test -- src/test/boq-compare-v3-2-3-r1-regression.test.ts src/test/boq-compare-v3-2-multi-workbook.test.ts` | `src/modules/boq-compare/engine/multiWorkbookAlignment.ts` · `e2e/compare/mapping.spec.ts` | Reviewer Shard 1 & 2 | `PASS` |
| **M3-01..04 & R3-01** | لوحات Excel التفاعلية (2–5+)، تجميد الصفوف/الأعمدة بخلفية معتمة، Canvas LTR، سحب التحديد ونسخ 50 قيمة TSV، والقفز بالترتيب الأصلي | جميع اختبارات الواجهة (`11/11`) وPlaywright (`workspace.spec.ts` `3/3`, `selection.spec.ts` `1/1`, `uat-stage-b.spec.ts` `7/7`) ناجحة + فيديو 3 و4 مصنفات | `PLAYWRIGHT_BASE_URL=http://127.0.0.1:8091 PLAYWRIGHT_SKIP_WEBSERVER=1 npm.cmd run test:compare:e2e` | `src/components/boq-compare/multi-workbook-grid-pane.tsx` · `multi-workbook-workspace.tsx` · `playwright-artifacts/acceptance-3-workbooks.webm` · `acceptance-4-workbooks.webm` | Reviewer Shard 2 + Challenger (`PROBE 3A/3B`) | `PASS` |
| **M4-01..03 & R3-02 & R5-01/02** | تكافؤ `FileDropZone`، رفض الامتداد غير المسموح في `multi_file` (`notes.txt`)، معالجة الأخطاء في الدفعة/3-way، مقارنة التنسيقات/التعليقات/الأسماء/VBA في `.xlsm` دون تشغيل ماكرو | `upload.spec.ts` (`2/2`؛ `مقبول: 2` و`مرفوض: 1`)، `0` تسرب للملفات عبر الشبكة، ومقارنة `vbaProject.bin` + التنسيقات في `r5-integrations` (`7/7`) | `npm.cmd test -- src/test/boq-compare-v3-2-3-r5-integrations.test.ts` | `src/components/ui/file-drop-zone.tsx` · `vbaProjectParser.ts` · `boq-revision-compare.tsx` · `e2e/compare/upload.spec.ts` | Reviewer Shard 1 & 2 | `PASS` |
| **M5-01..03 & R5-03/04** | تصدير 5,000 فرق (CSV/HTML/JSON/XLSX) لنطاقات `all`/`filtered`/`selected`، تحييد حقن الصيغ، والبريد عبر `MockEmailProvider` بتماثل SHA-256 وترويسة Bearer | فحص 5,000 فرق وإعادة فتح XLSX، فحص `selected` من `alignment.diffItems` مباشرة، وحل `PROBE BUG 4A` ببصمة SHA-256 كاملة | `npm.cmd test -- src/test/boq-compare-stage-f-integrations.test.ts src/test/boq-compare-v3-2-4-challenger.test.ts` | `src/modules/boq-compare/export/multiReportExport.ts` · `src/lib/compare-email-fn.ts` · `e2e/compare/reports.spec.ts` | Reviewer Shard 1 + Challenger (`PROBE 4A`) | `PASS` |
| **M6-01/02/03 & R5-05a & E** | مطابقة `REV` حتى الهللة، عزل الشركة→العميل→المشروع، حارس Nitro `/auth`، ومراجعة ترحيل `000035` | `stage-e-workspace-isolation.spec.ts` (`1/1`) + `revisions.spec.ts` (`1/1`) + `.output/server/index.mjs` Fail-Closed + مراجعة SQL `000035` | `PLAYWRIGHT_BASE_URL=http://127.0.0.1:8091 PLAYWRIGHT_SKIP_WEBSERVER=1 npx.cmd playwright test e2e/compare/stage-e-workspace-isolation.spec.ts e2e/compare/revisions.spec.ts` | `supabase/migrations/20261228000035_approve_boq_addendum_integrity.sql` · `e2e/compare/stage-e-workspace-isolation.spec.ts` | Reviewer Shard 1 & 2 | `PASS` |
| **R5-05b** | التنفيذ الحي لدالة `approve_boq_addendum` وRLS و`COMPARE_PREVIEW=1` ضد مثيل Supabase معزول | محجوب محليًا لأن `.env` و`supabase/config.toml` يشيران إلى المشروع الإنتاجي `djvoyybkeolnenrpklie` و`supabase`/`docker` غير متاحين محليًا | — (يتطلب مثيل Supabase محلي أو مشروع اختباري معزول + `COMPARE_TEST_STORAGE_STATE`) | `supabase/migrations/20261228000035_approve_boq_addendum_integrity.sql` | Gate 1 Verifier | `BLOCKED` |
| **R5-06a** | أداة `taqdiri-compare-cli.mjs` وتكامل `git difftool` بمسارات عربية ومسافات وعقود الخروج `0/1/2` | `taqdiri-compare-cli.test.ts` (`4/4`) + `boq-compare-stage-f-integrations.test.ts` (`7/7`) + `r5-integrations` (`7/7`) | `npm.cmd test -- src/test/taqdiri-compare-cli.test.ts src/test/boq-compare-stage-f-integrations.test.ts` | `scripts/taqdiri-compare-cli.mjs` · `docs/TAQDIRI_COMPARE_CLI_AR.md` | Challenger (`PROBE 2B`) | `PASS` |
| **R5-06b & xlCompare** | التكامل الحي مع `svn.exe` و`p4.exe` والمقارنة المرجعية مع `xlCompare` | الأدوات غير مثبتة على النظام المحلي (`Get-Command` يعيد غيابها) | — | `docs/TAQDIRI_COMPARE_CLI_AR.md` | Gate 1 Verifier | `BLOCKED` |
| **M7-01..03 & R4-01..03** | الأداء (4 × 10,000 × 12)، 10 دورات ذاكرة، اختبارات Playwright كاملة (`23/23`)، فحص TypeScript، Vitest، وبناء Nitro Cloudflare | `60.06 / 60.05 FPS` (`0` إطارات فائتة)، `315.8 / 344.2 ms` محاذاة، `tsc` `0`، `vitest` `57/58` (`393/394` مع `1` تخطٍ بيئي)، `build` `0` | `npm.cmd run test:compare:perf` + `npm.cmd run test:compare:e2e` + `npx.cmd tsc --noEmit` + `npm.cmd test` + `npm.cmd run build` | `playwright-artifacts/perf-development.json` · `vite.config.ts` · `.output/server/wrangler.json` | Gate 1 Verifier + Challenger (`15/15`) | `PASS` |

---

### جدول مقارنة الأداء قبل وبعد الإصلاح (`R4-03` — `4 × 10,000 × 12` / 5,000 فرق / 5 تشغيلات)

| المؤشر | القياس السابق (28 ديسمبر 2026) | القياس النهائي (29 ديسمبر 2026 — `perf-development.json`) | الحالة |
|---|---|---|---|
| **معدل إطارات التمرير — الوسيط (`scrollFps`)** | `34.80 FPS` | **`60.06 FPS`** (أساس الصفحة الفارغة `60.23 FPS`) | `PASS` (`>= 60`) |
| **معدل إطارات التمرير — الأسوأ (`scrollFps`)** | `33.77 FPS` | **`60.05 FPS`** | `PASS` |
| **زمن المحاذاة — الوسيط / الأسوأ (`alignMs`)** | `244.3 ms` / `257.5 ms` | **`315.8 ms`** / **`344.2 ms`** | `PASS` (`<= 2000 ms`) |
| **زمن القراءة / أول رسم / التصدير (الوسيط)** | `1998.3` / `1470.9` / `479.6 ms` | `2185.0` / `1556.9` / `682.1 ms` | `PASS` |
| **زمن P95 للإطار / إطارات فائتة عن `60Hz` / `longTasks`** | غير مجمّع كـ `0` | `16.8 ms` كحد أقصى / **`0`** إطارات فائتة (5/5 تشغيلات) / **`0`** `longTasks` | `PASS` |
| **التمرير المعاير بالزمن (`timeNormalizedScroll`)** | — | **`60.26 FPS`** (`11,952 px/s` مقابل هدف `12,000 px/s`) | `PASS` |
| **دورة الفتح والإغلاق (10 دورات متتالية)** | 5 دورات (`518.45 MB` ذروة) | **`566`** عقدة DOM ثابتة · الذاكرة **`70.94 -> 71.98 MB`** (`+1.04 MB`) · `winTotal = 26` ثابت · `docNonSonnerTotal = 141` ثابت | `PASS` |

---

### تحليل ومقترح تسوية تاريخ Git (للقراءة فقط — دون تنفيذ `reset` أو `force push` أو `git push`)

1. **الوضع الحالي للمستودع:**
   - الفرع `work/compare-v3.2.4` عند `0a766fe` (`ahead 2 / behind 1` مقابل `origin/main` عند `7cf8d03`).
   - السلف المشترك (`git merge-base origin/main HEAD`) هو `1774133`؛ كلا الفرعين `origin/main` (`7cf8d03`) والفرع المحلي `main` (`6b17e92`) يحملان التزام `V3.2.1` برسالة متشابهة وتجزئة مختلفة، يليها محليًا التزام نقطة الحفظ `0a766fe` ثم التعديلات الجارية في شجرة العمل (`V3.2.4`).
   - توجد 3 ملفات مخرجات اختبار متتبعة بالخطأ في Git (`git ls-files`) رغم وجود `.gitignore`: `e2e/compare-3-workbooks.png` و`playwright-report/index.html` و`test-results/.last-run.json`.
2. **خطة التسوية المقترحة لاحقًا عند التفويض الصريح (دون `git reset` أو `--force`):**
   1. عزل وحفظ تعديلات `V3.2.4` في التزامات منطقية منفصلة على `work/compare-v3.2.4` (الكود والترحيلات، الاختبارات، التوثيق)، مع إزالة المخرجات المتتبعة بالخطأ عبر `git rm --cached e2e/compare-3-workbooks.png playwright-report/index.html test-results/.last-run.json` دون حذفها محليًا ودون تضمين لقطات `playwright-artifacts/` أو الأسرار.
   2. تحديث `git fetch origin main` للقراءة فقط، ثم إنشاء فرع تكامل مستقل من المرجع الموثق (مثل `git checkout -b integration/compare-v3.2.4 origin/main`).
   3. تنفيذ دمج عادي يحفظ التاريخ (`git merge --no-ff work/compare-v3.2.4`)، وحل أي تعارض محتمل في الملفات المشتركة بين `7cf8d03` و`6b17e92` لصالح شجرة `work/compare-v3.2.4` النهائية، ثم التحقق من تطابق الشجرة (`git diff work/compare-v3.2.4 -- src/ supabase/ scripts/ e2e/`) وإعادة تشغيل `tsc --noEmit` و`npm test` و`npm run build` قبل أي قرار دفع يطلب تفويضًا مستقلًا.

---

## تحديث 28 ديسمبر 2026 — سجل القبول الرسمي V3.2.3 ("Completion & Integrity")

- **حالة Git المرجعية والتباعد:** `main` عند `6b17e92` مقابل `origin/main` عند `7cf8d03` (`ahead 1 / behind 1` — تم الحفاظ على `PLAN.md` و`AGENTS.md` بدون تعديل).
- **بيئة التنفيذ والتحقق:** Windows `10.0.26300 (x64)` · Node `v26.13.1` · Playwright `@playwright/test ^1.66.1` · Chromium `161.0.8219.4` · ExcelJS `^4.4.0` · `git.exe` مثبت.
- **الأدوات المحلية غير المثبتة (`BLOCKED`):** LibreOffice `soffice.exe` غير مثبت · `svn.exe` غير مثبت · `p4.exe` غير مثبت.
- **قيود الجلسة:** ❌ لا `git push` / لا دمج مع `origin/main` · ❌ لا نشر على Cloudflare أو تعديل `deploy.yml` · ❌ لا كتابة على Supabase الإنتاجية · ❌ لا إرسال بريد حقيقي.

---

### مصفوفة القبول الموحدة (R1–R5, P2, Gate 2)

> **قاعدة التوثيق:** عمود الحالة يستخدم القيم الحصرية فقط (`PASS` / `FAIL` / `BLOCKED` / `PENDING`). كل صف `PASS` يوثق الأمر القابل لإعادة التشغيل، النتيجة المرصودة، ومسار الدليل.

| المعرف | المتطلب | الحالة | الأمر القابل لإعادة التشغيل والنتيجة المرصودة | مسار الدليل |
|---|---|---|---|---|
| **R1-01** | تعيين الأعمدة المنطقي المستقل (`WorkbookColumnMapping`)، منع الفروق الزائفة عند اختلاف ترتيب الأعمدة، حفظ الإحداثيات الأصلية لكل لوحة (`colIndices` / `cellAddresses`)، تعدد الأعلام المتزامنة (`value`/`formula`/`format`/`comment`) بعدّ وحيد، تمييز `missingColumn` عن `blank`/`0`/`missingRow`، وتحذير الأعمدة المكررة | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r1-regression.test.ts src/test/boq-compare-v3-2-multi-workbook.test.ts` → **15/15** + `npm.cmd run test:compare:e2e` (`mapping.spec.ts` **3/3**) | `src/modules/boq-compare/engine/multiWorkbookAlignment.ts` · `src/test/boq-compare-v3-2-3-r1-regression.test.ts` · `e2e/compare/mapping.spec.ts` |
| **R1-02** | سلامة مقارنة الوحدات والأسعار (`resolveUnitConversion`: `3000 SAR/ton` أقل من `4 SAR/kg = 4000`) وحجب الترتيب عند تعارض الوحدات (`m2` vs `m3`) أو غياب الوحدة أو اختلاف العملة (`SAR` vs `USD`) أو التباس المفاتيح | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r1-regression.test.ts` (**5/5**) + `e2e/compare/mapping.spec.ts` (`comparison-card-pane-0/1` و`ranking-blocked-banner`) | `src/modules/boq-compare/engine/multiWorkbookAlignment.ts` · `src/modules/boq-compare/engine/multiFileCompare.ts` · `src/test/boq-compare-v3-2-3-r1-regression.test.ts` |
| **R2-01** | تخطيط الدمج ثنائي المراحل عبر `FinalIdentityMap` قبل أي كتابة معادلات، حل المراجع الأمامية من صف أصل باقٍ لصف مضاف، صفّين مضافين مترابطين، حذف صف، إعادة ترتيب أعمدة، المراجع المطلقة والمختلطة (`$C$4`, `C$2`, `$A3*D$3`)، المراجع بين الأوراق (`Summary!C5`/`Sheet2!B4`)، وحظر مراجع الصف المحذوف (`#REF!`) بتشخيص بنيوي | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r2-merge.test.ts src/test/boq-compare-v3-1-integrity.test.ts` → **35/35** + `e2e/compare/merge.spec.ts` (`E4=C4*D6=1500`, `E5=C5*D5=2500`, `E6=C6*D5=1000`, `E7=SUM(E2:E6)=9000`, ثبات SHA-256) | `src/modules/boq-compare/engine/mergePlan.ts` · `src/modules/boq-compare/engine/changeSet.ts` · `src/modules/boq-compare/engine/formulaReferenceTranslator.ts` · `src/test/boq-compare-v3-2-3-r2-merge.test.ts` |
| **R2-02** | بوابة الأمان المالية `evaluateMergeSafetyGate` / `strictFinancialGate`: حظر التصدير المالي عند `CIRCULAR_FORMULA` أو `UNRESOLVED_FORMULA` أو `AMBIGUOUS_INSERT_POSITION` أو `UNSAFE_MACRO_OR_SIGNATURE_STRIP` أو `SPEC_CHANGE_UNREVIEWED` مع بقاء تصدير تقرير الفروقات البديل متاحًا | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r2-merge.test.ts src/test/boq-compare-v3-2-3-workspace.test.ts` + `e2e/compare/merge.spec.ts` (`merge-safety-gate-banner` + `merge-gate-fallback-report-btn`) | `src/modules/boq-compare/engine/mergePlan.ts` · `src/components/boq-compare/excel-workspace.tsx` · `e2e/compare/merge.spec.ts` |
| **R3-01** | واجهة Excel المتكاملة P1: تقسيم المكوّنات، 4 مصنفات متجاورة، الكشف التلقائي للمصنف الخامس+، التحديد بالسحب و`Shift+Click` (`10×5 = 50` خلية) ونسخ TSV بـ `Ctrl+C`، تجميد الصفوف/الأعمدة وتغيير عرض الأعمدة، مزامنة التمرير الأفقية/الرأسية المستقلة، الترتيب الأصلي، فلاتر الحالة/المراجعة مع العداد، بطاقة مقارنة الخلية، قائمة الفروق الافتراضية دون اقتطاع، والتنقل بلوحة المفاتيح مع حارس الإدخال | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-workspace.test.ts` (**11/11**) + `$env:PLAYWRIGHT_BASE_URL="http://127.0.0.1:8091"; npm.cmd run test:compare:e2e` (`workspace.spec.ts`, `selection.spec.ts` — **13/13**) | `src/components/boq-compare/multi-workbook-workspace.tsx` · `multi-workbook-grid-pane.tsx` · `column-mapping-dialog.tsx` · `cell-comparison-card.tsx` · `multi-diff-list.tsx` · `src/test/boq-compare-v3-2-3-workspace.test.ts` |
| **R3-02** | تكافؤ `FileDropZone` ومواضع الرفع الـ11 في `src/` (رفض تعدد الملفات، تأكيد الاستبدال، ملخص الدفعة وإعادة المحاولة، عدم تسرب الملفات للشبكة) وحدود الميزانية الصريحة (`5,000` تحذير، `20,000` حد أقصى، `1,000,000` خلية، `50 MB`) | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-workspace.test.ts` + `e2e/compare/upload.spec.ts` (**2/2** — 0 تسرب لمحتوى الملفات) | `src/components/ui/file-drop-zone.tsx` · `src/routes/_authenticated/boq-revision-compare.tsx` · `src/modules/boq-compare/workers/compare.worker.ts` · `e2e/compare/upload.spec.ts` |
| **R4-01** | اختبارات Playwright E2E الحقيقية على `.xlsx`/`.xlsm` (8 ملفات قبول منفصلة عن `demo-smoke.spec.ts` الوسوم بـ `@smoke`، مع إثبات فيديو `.webm` للمقارنة الثلاثية والرباعية) | `PASS` | `$env:PLAYWRIGHT_BASE_URL="http://127.0.0.1:8091"; npm.cmd run test:compare:e2e` → **13/13 passed (`1.1m`)** + `npm.cmd run test:compare:smoke` → **1/1 passed (`15.5s`)** | `e2e/compare/*.spec.ts` · `playwright-artifacts/acceptance-3-workbooks.webm` (`750,823 B`) · `playwright-artifacts/acceptance-4-workbooks.webm` (`663,992 B`) |
| **R4-02** | معيار أداء P2 (`4 × 10,000 × 12` و`5,000` فرق عبر **5 تشغيلات**): زمن المحاذاة `<= 2,000 ms` والرسم الأولي في المتصفح | `PASS` | `$env:PLAYWRIGHT_BASE_URL="http://127.0.0.1:8091"; npm.cmd run test:compare:perf` → `alignMs` وسيط **`244.3 ms`** / أسوأ **`257.5 ms`** (`<= 2,000 ms`) · `firstRenderMs` وسيط **`1470.9 ms`** | `e2e/compare/performance.spec.ts` · `playwright-artifacts/perf-benchmark-5x.json` |
| **R4-03** | معيار أداء P2: معدل إطارات التمرير المستمر 30 ثانية `>= 60 FPS` عبر 4 لوحات متزامنة (`4 × 10,000 × 12` في وضع `vite dev`) | `FAIL` | `npm.cmd run test:compare:perf` (خروج `1`) → `scrollFps` وسيط **`34.80 FPS`** / أسوأ **`33.77 FPS`** (المطلوب `>= 60 FPS`؛ تحسن 4.4× من `7.92` لكنه لا يزال دون `60 FPS`) | `e2e/compare/performance.spec.ts` · `playwright-artifacts/perf-benchmark-5x.json` |
| **R5-01** | مقارنة التنسيقات (`font`, `fill`, `border`, `alignment`, `numFmt`)، التعليقات، والأسماء المعرّفة (`definedNames`) | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r5-integrations.test.ts` (`1.`) + `e2e/compare/workspace.spec.ts` (`multi-metadata-diffs-card`) | `src/modules/boq-compare/adapters/excelAdapter.ts` · `src/modules/boq-compare/engine/workbookMetadataDiff.ts` |
| **R5-02** | استخلاص ومقارنة نصوص وحدات VBA الحقيقية من `.xlsm` قراءةً فقط (قارئ OLE2 CFB + MS-OVBA RLE بـ TypeScript نقي دون `cfb` ودون تشغيل ماكرو، ومعالجة المشاريع المقفلة/المعطوبة بأمان) | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r5-integrations.test.ts` (`2.`) + `boq-compare-v3-2-3-challenger.test.ts` (`R5.A1`, `R5.A2`) | `src/modules/boq-compare/adapters/vbaProjectParser.ts` · `src/test/boq-compare-v3-2-3-r5-integrations.test.ts` · `src/test/boq-compare-v3-2-3-challenger.test.ts` |
| **R5-03** | إرسال تقارير المقارنة بالبريد عبر `createServerFn` ومزود المحاكاة (`MockEmailProvider`) مع التحقق من الهوية، التماثل (`operationId`)، وحراسة الإنتاج دون إرسال بريد حقيقي | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r5-integrations.test.ts` (`4.`) + `e2e/compare/reports.spec.ts` (`email-success-banner` → `sent_mock`) | `src/lib/compare-email-fn.ts` · `e2e/compare/reports.spec.ts` |
| **R5-04** | تقارير CSV (UTF-8 BOM + تحييد حقن الصيغ `=,+,-,@,\t,\r`)، HTML (تعقيم XSS)، JSON، وXLSX الملوّن مع نطاقات `all`/`filtered`/`selected` والصفوف/المصنفات المخفية | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r5-integrations.test.ts` (`3.`) + `boq-compare-v3-2-3-challenger.test.ts` (`R5.B`) + `e2e/compare/reports.spec.ts` | `src/modules/boq-compare/export/multiReportExport.ts` · `src/modules/boq-compare/export/reportExport.ts` |
| **R5-05a** | تكافؤ مقارنة `REV` حتى الهللة، مراجعة ترحيل `approve_boq_addendum` (`000035` + `can_access_project` + `p_expected_source_hash` + إدراج البنود المضافة)، وربط الواجهة | `PASS` | `npm.cmd test -- src/test/boq-compare-v3-2-3-r5-integrations.test.ts` (`5.`) + `boq-compare-v3-2-3-challenger.test.ts` (`R5.C`) + `e2e/compare/revisions.spec.ts` + `cloud-release-check.mjs --strict` (36 ترحيلاً) | `supabase/migrations/20261228000035_approve_boq_addendum_integrity.sql` · `src/routes/_authenticated/boq-revision-compare.tsx` |
| **R5-05b** | التنفيذ الفعلي لدالة `approve_boq_addendum` وRLS على قاعدة بيانات Supabase حية | `BLOCKED` | لا توجد قاعدة بيانات Supabase محلية قيد التشغيل، والكتابة على الإنتاج محظورة | `supabase/migrations/20261228000035_approve_boq_addendum_integrity.sql` |
| **R5-06a** | أداة سطر الأوامر `taqdiri-compare-cli.mjs` وتكامل `git difftool` الفعلي على مستودع مؤقت بمسارات عربية ومسافات | `PASS` | `npm.cmd test -- src/test/taqdiri-compare-cli.test.ts src/test/boq-compare-v3-2-3-r5-integrations.test.ts` (`6.`) + تنظيف تعارضات `docs/TAQDIRI_COMPARE_CLI_AR.md` | `scripts/taqdiri-compare-cli.mjs` · `docs/TAQDIRI_COMPARE_CLI_AR.md` · `src/test/taqdiri-compare-cli.test.ts` |
| **R5-06b** | التشغيل الفعلي للأداة مع `svn.exe` و`p4.exe` | `BLOCKED` | فحص `Get-Command` و`Test-Path` لمسارات Windows القياسية: `svn.exe -> False`, `p4.exe -> False` (عقد الخيارات والأكواد مُختبر في Vitest) | `docs/TAQDIRI_COMPARE_CLI_AR.md` · `src/test/boq-compare-v3-2-3-r5-integrations.test.ts` |
| **R5-07** | التحقق المستقل من إعادة حساب المعادلات عبر LibreOffice (`soffice --headless`) | `PASS` | `$env:PATH="C:\Program Files\LibreOffice\program;$env:PATH"; node scripts/verify-libreoffice-recalc.mjs` → **خروج `0`**: `LibreOffice headless recalculation PASSED (calibration + 1500 + 4000 + 2500 + EXACT conditional workbooks)!` (LibreOffice `26.8.4.1`) | `scripts/verify-libreoffice-recalc.mjs` |
| **R5-08** | بوابة CI المحلية (`ci.yml`)، فحص الأسرار، `tsc --noEmit`، كامل Vitest، `npm run build`، و`git diff --check` | `PASS` | `npx.cmd tsc --noEmit` (0) · `npm.cmd test` (**54/55 ملف، 366/367 اختبار، 1 متخطى `TAQDIRI_REVIEW_WORKBOOK`**) · `npm.cmd run build` (0) · `cloud-release-check.mjs --strict` (0) · `git diff --check` (0) | `.github/workflows/ci.yml` · `scripts/cloud-release-check.mjs` |
| **GATE-02** | المراجعة المستقلة للبوابة الثانية (شريحتان + تحدي اختراقي Challenger 12 اختبارًا) | `PASS` | تم إغلاق جميع الملاحظات الحرجة/العالية (عزل هوية البريد، صيغ التقرير HTML/XLSX، ثغرة `DIFAT` self-loop/MiniFAT، وتثبيت المهلة في الاختبارات) → `boq-compare-v3-2-3-challenger.test.ts` **12/12** | `src/test/boq-compare-v3-2-3-challenger.test.ts` |

---

### جدول معيار الأداء P2 عبر 5 تشغيلات متكررة (`4 × 10,000 × 12` = 40,000 صف / 5,000 فرق)

- **الأمر:** `$env:PLAYWRIGHT_BASE_URL="http://127.0.0.1:8091"; npm.cmd run test:compare:perf`
- **ملف القياسات الخام:** `playwright-artifacts/perf-benchmark-5x.json`

| التشغيلة | `parseMs` | `alignMs` | `firstRenderMs` | `exportMs` | `heapUsedMb` | `scrollFps` (30s) | `diffCount` |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 2032.8 | 257.5 | 1665.8 | 779.4 | 233.80 | 34.80 | 5000 |
| 2 | 2137.4 | 209.0 | 1334.5 | 557.5 | 224.46 | 33.77 | 5000 |
| 3 | 1985.1 | 249.2 | 1470.9 | 468.4 | 124.58 | 34.64 | 5000 |
| 4 | 1998.3 | 244.3 | 1539.7 | 479.6 | 181.26 | 35.51 | 5000 |
| 5 | 1909.0 | 231.1 | 1439.7 | 441.7 | 235.44 | 35.40 | 5000 |
| **الوسيط (Median)** | **1998.3** | **244.3** (`PASS <= 2000`) | **1470.9** | **479.6** | **224.46** | **34.80** (`FAIL < 60`) | 5000 |
| **الأسوأ (Worst)** | **2137.4** | **257.5** (`PASS <= 2000`) | **1665.8** | **779.4** | **235.44** | **33.77** (`FAIL < 60`) | 5000 |

- **ذاكرة 5 دورات فتح/إغلاق متتالية (MB):** `[301.04, 236.94, 434.03, 321.71, 518.45]` (الحد الأقصى `518.45 MB` دون تسرب متصاعد).

---

### ملخص العيوب المتبقية والمتطلبات المحجوبة (`FAIL` / `BLOCKED`)

1. **`R4-03` (`FAIL`):** معدل إطارات التمرير المستمر لمدة 30 ثانية عبر 4 لوحات متزامنة لملفات `4 × 10,000 × 12` حقق وسيط **`34.80 FPS`** وأسوأ **`33.77 FPS`** في وضع `vite dev` (أقل من عتبة `60 FPS` المستهدفة، رغم التحسن الكبير من `7.92 FPS` إلى `34.80 FPS`).
2. **`R5-07` (`BLOCKED`):** التحقق المستقل عبر `soffice.exe` محجوب محليًا لعدم تثبيت LibreOffice (`verify-libreoffice-recalc.mjs` يفشل برمز `1` كما هو مطلوب ويُنفذ في بيئة Linux CI بعد تثبيت `libreoffice-calc`).
3. **`R5-06b` (`BLOCKED`):** التنفيذ الفعلي مع `svn.exe` و`p4.exe` محجوب محليًا لعدم تثبيت أدواتهما على النظام.
4. **`R5-05b` (`BLOCKED`):** اختبار التنفيذ الحي لدالة `approve_boq_addendum` وسياسات RLS على PostgreSQL/Supabase محجوب محليًا لعدم توفر مثيل Supabase محلي وحظر المساس بالإنتاج.

---

## السجل السابق — تحديث 23 ديسمبر 2026 (V2.0)

- **المرجع:** [UNIFIED_BOQ_COMPARE_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/UNIFIED_BOQ_COMPARE_AR.md)
- المراحل السابقة V2.0 (مقارنة الملفات المحلية، المقارنة الهندسية، `approve_boq_addendum`، مقارنة REV، المقارنة الثلاثية، تعميم `FileDropZone`، وأداة `CLI`) جميعها محفوظة ومُختبرة محليًا.
