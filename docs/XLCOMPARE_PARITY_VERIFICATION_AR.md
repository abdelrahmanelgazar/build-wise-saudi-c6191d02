# مصفوفة التحقق من التكافؤ الوظيفي مع xlCompare

**تاريخ التحقق:** 23 ديسمبر 2026  
**المرجع:** [UNIFIED_BOQ_COMPARE_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/UNIFIED_BOQ_COMPARE_AR.md) · **الاختبار الآلي:** [boq-compare-engine.test.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/test/boq-compare-engine.test.ts)

| الرمز | الوظيفة | الحالة في تقديري | الدليل |
|---|---|---|---|
| `W01` | فتح ملفات `XLSX`/`XLSM`/`XLS`/`CSV` أو لصق نطاق | ✅ منفّذ ومختبَر | `excelAdapter.ts` + `csvPasteAdapter.ts` (حفظ الأكواد ذات الأصفار البادئة) |
| `W02` | اختيار الورقة وربط الأعمدة التلقائي/اليدوي | ✅ منفّذ ومختبَر | `sheetAligner.ts` + `columnAligner.ts` + `headerDetector.ts` |
| `W03` | تعيين `HDR` و`KEY` وتحليل التكرارات والفراغات | ✅ منفّذ ومختبَر | `analyzeKeyColumn` + منتقي `KEY` في الشاشة |
| `W04` | أدوات التنظيف (`Trim`, `Del Empty`, `Dedup`, `Sort`, `Copy`) | ✅ منفّذ ومختبَر | `hygiene.ts` مع حفظ `sourceRowIndex` |
| `W05` | مقارنة الصفوف والأعمدة والخلايا والحركة | ✅ منفّذ ومختبَر | `diffEngine.ts` (3 مستويات مطابقة + `C35→C40` + `+68,750`) |
| `W06` | مقارنة المعادلات الحرفية والنسبية `R1C1` | ✅ منفّذ ومختبَر | `formulaNormalizer.ts` (`=D10*E10` ↔ `=D12*E12` → `=RC[-2]*RC[-1]`) |
| `W07` | عرض متجاور وموحّد | ✅ منفّذ | زر التبديل `متجاور / موحد` في `/boq-revision-compare` |
| `W08` | عدادات فلترة + فاحص الفروق + عكس الطرفين | ✅ منفّذ | `/boq-revision-compare` مع لوحة تفاصيل الخلية والمعادلة |
| `W09` | نسخ TSV + تصدير HTML ملوّن + ExcelJS ملوّن | ✅ منفّذ ومختبَر | `export/reportExport.ts` (Lazy-loaded `exceljs`) |
| `W10` | معالجة محلية داخل المتصفح دون رفع الملفات | ✅ منفّذ | `compare.worker.ts` (`15.76 kB` standalone chunk) |
| `D01` | مقارنة ثلاثية بمصادر فعلية (`A / B / C`) | ✅ منفّذ ومختبَر | `threeWay.ts` (اكتشاف تعارضات التعديل والحذف والمواصفات) |
| `D02` | اعتماد الملحق في `REV` مستقل دون تعديل الأصل | ✅ مفعّل على Supabase | RPC `approve_boq_addendum` (`000030` مطبّق على `djvoyybkeolnenrpklie`) |

## ملاحظة التحقق المقارن
- الأداء المقاس آلياً: **3,000 × 3,000 صف خلال `44ms`**، و**5,000 + 10,000 صف خلال `373ms`**.
- **متبقي تشغيلي فقط:** تشغيل نفس العينة الاصطناعية يدوياً على واجهة **xlCompare** المكتبية/الويب عند توفر الترخيص لإرفاق لقطات مقارنة بصرية.
