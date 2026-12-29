import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";

const ROOT = process.cwd();
const UAT_DIR = path.join(ROOT, "playwright-artifacts", "uat");
const MULTI_DIR = path.join(UAT_DIR, "01-multi-offers");
const SENSITIVE_DIR = path.join(UAT_DIR, "02-sensitive-cases");

async function writeWorkbook(wb, filePath) {
  await wb.xlsx.writeFile(filePath);
  return filePath;
}

async function generateCoreMultiOffers() {
  fs.mkdirSync(MULTI_DIR, { recursive: true });

  // 1) 00_BOQ_Ref.xlsx (Reference BOQ — 11 data rows for 10x5 copy + definedName + style/note)
  const wbRef = new ExcelJS.Workbook();
  const wsRef = wbRef.addWorksheet("BOQ");
  wsRef.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  const refRow2 = wsRef.addRow([
    "04-01-01",
    "ton",
    10,
    3000,
    { formula: "C2*D2", result: 30000 },
    "Base Concrete & Steel",
  ]);
  refRow2.getCell(4).numFmt = "#,##0.00";
  refRow2.getCell(4).font = { bold: true, color: { argb: "FF1E293B" } };
  refRow2.getCell(4).note = "Reference market rate";

  for (let i = 2; i <= 11; i += 1) {
    const code = `04-01-${String(i).padStart(2, "0")}`;
    const qty = 10 + i;
    const rate = 100 + i * 5;
    wsRef.addRow([
      code,
      "m3",
      qty,
      rate,
      { formula: `C${i + 1}*D${i + 1}`, result: qty * rate },
      `Item ${i}`,
    ]);
  }
  wbRef.definedNames.add("'BOQ'!$D$2", "ApprovedRate");
  await writeWorkbook(wbRef, path.join(MULTI_DIR, "00_BOQ_Ref.xlsx"));

  // 2) 01_Offer_A.xlsx (Reordered columns: Item Code | Unit Price | Unit | Quantity | Total | Notes)
  //    4 SAR/kg = 4000 SAR/ton vs Ref 3000 SAR/ton, formula/format/comment diffs, 11 rows for 10x5 copy
  const wbA = new ExcelJS.Workbook();
  const wsA = wbA.addWorksheet("BOQ");
  wsA.addRow(["Item Code", "Unit Price", "Unit", "Quantity", "Total", "Notes"]);
  const rA2 = wsA.addRow([
    "04-01-01",
    4,
    "kg",
    10000,
    { formula: "10*3000", result: 30000 },
    "Base Concrete & Steel",
  ]);
  rA2.getCell(2).numFmt = "0.0";
  rA2.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
  rA2.getCell(2).note = "Offer A priced per kg";

  for (let i = 2; i <= 11; i += 1) {
    const code = `04-01-${String(i).padStart(2, "0")}`;
    const qty = 10 + i;
    const rate = 110 + i * 5;
    wsA.addRow([
      code,
      rate,
      "m3",
      qty,
      { formula: `B${i + 1}*D${i + 1}`, result: qty * rate },
      `Offer A ${i}`,
    ]);
  }
  wbA.definedNames.add("'BOQ'!$B$2", "ApprovedRate");
  await writeWorkbook(wbA, path.join(MULTI_DIR, "01_Offer_A.xlsx"));

  // 3) 02_Offer_B_Shifted.xlsx (518 filler rows so 04-01-01 sits at row 520, Unit Price at E520!)
  const wbB = new ExcelJS.Workbook();
  const wsB = wbB.addWorksheet("BOQ");
  wsB.addRow(["Item Code", "Description", "Unit", "Quantity", "Unit Price", "Total"]);
  for (let r = 1; r <= 518; r += 1) {
    wsB.addRow([
      `PRE-${String(r).padStart(4, "0")}`,
      `Preliminaries ${r}`,
      "ls",
      1,
      50,
      { formula: `D${r + 1}*E${r + 1}`, result: 50 },
    ]);
  }
  // Row 520 = 04-01-01 -> Unit Price at E520
  wsB.addRow([
    "04-01-01",
    "Base Concrete & Steel",
    "ton",
    10,
    3250,
    { formula: "D520*E520", result: 32500 },
  ]);
  // Row 521 = added item
  wsB.addRow([
    "99-99-01",
    "Added Waterproofing",
    "m2",
    100,
    45,
    { formula: "D521*E521", result: 4500 },
  ]);
  await writeWorkbook(wbB, path.join(MULTI_DIR, "02_Offer_B_Shifted.xlsx"));

  // 4) 03_Offer_C.xlsx (4th workbook)
  const wbC = new ExcelJS.Workbook();
  const wsC = wbC.addWorksheet("BOQ");
  wsC.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  wsC.addRow([
    "04-01-01",
    "ton",
    10,
    3100,
    { formula: "C2*D2", result: 31000 },
    "Offer C",
  ]);
  await writeWorkbook(wbC, path.join(MULTI_DIR, "03_Offer_C.xlsx"));

  // 5) 04_Offer_D_Fifth.xlsx (5th workbook — hidden pane test)
  const wbD = new ExcelJS.Workbook();
  const wsD = wbD.addWorksheet("BOQ");
  wsD.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  wsD.addRow([
    "04-01-01",
    "ton",
    10,
    2950,
    { formula: "C2*D2", result: 29500 },
    "Offer D Hidden Pane 5",
  ]);
  await writeWorkbook(wbD, path.join(MULTI_DIR, "04_Offer_D_Fifth.xlsx"));

  // 6) 05_Addendum_Owner.xlsx (independent addendum for project_vs_file / merge testing vs 00_BOQ_Ref.xlsx)
  const wbAdd = new ExcelJS.Workbook();
  const wsAdd = wbAdd.addWorksheet("BOQ");
  wsAdd.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  wsAdd.addRow([
    "04-01-01",
    "ton",
    15,
    3200,
    { formula: "C2*D2", result: 48000 },
    "Owner Addendum Revised Qty & Rate",
  ]);
  for (let i = 2; i <= 11; i += 1) {
    const code = `04-01-${String(i).padStart(2, "0")}`;
    const qty = 10 + i;
    const rate = 100 + i * 5;
    wsAdd.addRow([
      code,
      "m3",
      qty,
      rate,
      { formula: `C${i + 1}*D${i + 1}`, result: qty * rate },
      `Item ${i}`,
    ]);
  }
  wsAdd.addRow([
    "04-01-12",
    "m2",
    50,
    120,
    { formula: "C13*D13", result: 6000 },
    "Owner Addendum New Item",
  ]);
  await writeWorkbook(wbAdd, path.join(MULTI_DIR, "05_Addendum_Owner.xlsx"));
}

async function generateSensitiveCases() {
  fs.mkdirSync(SENSITIVE_DIR, { recursive: true });

  // Case 1: Reordered columns & different header aliases, identical content -> 0 value diffs
  const wb1A = new ExcelJS.Workbook();
  wb1A.addWorksheet("BOQ").addRows([
    ["Item Code", "Unit", "Quantity", "Unit Price", "Total"],
    ["04-01-01", "ton", 10, 3000, 30000],
    ["04-01-02", "m3", 20, 250, 5000],
  ]);
  const wb1B = new ExcelJS.Workbook();
  wb1B.addWorksheet("BOQ").addRows([
    ["Code", "Rate", "Qty", "UOM", "Amount"],
    ["04-01-01", 3000, 10, "ton", 30000],
    ["04-01-02", 250, 20, "m3", 5000],
  ]);
  await writeWorkbook(wb1A, path.join(SENSITIVE_DIR, "case1_reordered_A.xlsx"));
  await writeWorkbook(wb1B, path.join(SENSITIVE_DIR, "case1_reordered_B.xlsx"));

  // Case 2: Duplicate code "100" in two sections "01" & "02", qty 10, price 100 vs 150
  //         With Code-only -> ambiguity review; with Section+Code -> +500 total (+50 unit price) in Section 01 only
  const wb2A = new ExcelJS.Workbook();
  wb2A.addWorksheet("BOQ").addRows([
    ["Section", "Item Code", "Description", "Unit", "Quantity", "Unit Price", "Total"],
    ["01", "100", "Concrete Sec 1", "m3", 10, 100, { formula: "E2*F2", result: 1000 }],
    ["02", "100", "Concrete Sec 2", "m3", 10, 100, { formula: "E3*F3", result: 1000 }],
  ]);
  const wb2B = new ExcelJS.Workbook();
  wb2B.addWorksheet("BOQ").addRows([
    ["Section", "Item Code", "Description", "Unit", "Quantity", "Unit Price", "Total"],
    ["01", "100", "Concrete Sec 1", "m3", 10, 150, { formula: "E2*F2", result: 1500 }],
    ["02", "100", "Concrete Sec 2", "m3", 10, 100, { formula: "E3*F3", result: 1000 }],
  ]);
  await writeWorkbook(wb2A, path.join(SENSITIVE_DIR, "case2_composite_dup_A.xlsx"));
  await writeWorkbook(wb2B, path.join(SENSITIVE_DIR, "case2_composite_dup_B.xlsx"));

  // Case 3: Units (3000 SAR/ton vs 4 SAR/kg -> 4000/ton, and m2 blocks ranking)
  const wb3Ton = new ExcelJS.Workbook();
  wb3Ton.addWorksheet("BOQ").addRows([
    ["Item Code", "Unit", "Quantity", "Unit Price", "Total"],
    ["04-01-01", "ton", 10, 3000, 30000],
  ]);
  const wb3Kg = new ExcelJS.Workbook();
  wb3Kg.addWorksheet("BOQ").addRows([
    ["Item Code", "Unit", "Quantity", "Unit Price", "Total"],
    ["04-01-01", "kg", 10000, 4, 40000],
  ]);
  const wb3M2 = new ExcelJS.Workbook();
  wb3M2.addWorksheet("BOQ").addRows([
    ["Item Code", "Unit", "Quantity", "Unit Price", "Total"],
    ["04-01-01", "m2", 10, 200, 2000],
  ]);
  await writeWorkbook(wb3Ton, path.join(SENSITIVE_DIR, "case3_units_ref_ton.xlsx"));
  await writeWorkbook(wb3Kg, path.join(SENSITIVE_DIR, "case3_units_kg.xlsx"));
  await writeWorkbook(wb3M2, path.join(SENSITIVE_DIR, "case3_units_incompat_m2.xlsx"));

  // Case 4a: EXACT formula whitespace diff with B2="Other", cached=0 -> 1 formula diff at C2, equal cached 0
  const wb4OtherA = new ExcelJS.Workbook();
  wb4OtherA.addWorksheet("BOQ").addRows([
    ["Item Code", "Option", "Total"],
    ["A01", "Other", { formula: 'IF(EXACT(B2,"ALT A"),500,0)', result: 0 }],
  ]);
  const wb4OtherB = new ExcelJS.Workbook();
  wb4OtherB.addWorksheet("BOQ").addRows([
    ["Item Code", "Option", "Total"],
    ["A01", "Other", { formula: 'IF(EXACT(B2,"ALTA"),500,0)', result: 0 }],
  ]);
  await writeWorkbook(wb4OtherA, path.join(SENSITIVE_DIR, "case4_exact_other_A.xlsx"));
  await writeWorkbook(wb4OtherB, path.join(SENSITIVE_DIR, "case4_exact_other_B.xlsx"));

  // Case 4b: EXACT formula whitespace diff with B2="ALT A", results 500 vs 0
  const wb4AltaA = new ExcelJS.Workbook();
  wb4AltaA.addWorksheet("BOQ").addRows([
    ["Item Code", "Option", "Total"],
    ["A01", "ALT A", { formula: 'IF(EXACT(B2,"ALT A"),500,0)', result: 500 }],
  ]);
  const wb4AltaB = new ExcelJS.Workbook();
  wb4AltaB.addWorksheet("BOQ").addRows([
    ["Item Code", "Option", "Total"],
    ["A01", "ALT A", { formula: 'IF(EXACT(B2,"ALTA"),500,0)', result: 0 }],
  ]);
  await writeWorkbook(wb4AltaA, path.join(SENSITIVE_DIR, "case4_exact_alta_A.xlsx"));
  await writeWorkbook(wb4AltaB, path.join(SENSITIVE_DIR, "case4_exact_alta_B.xlsx"));

  // Case 6: Wide 80 columns so horizontal scroll reaches column 80 (CB)
  for (const [suffix, val] of [
    ["A", "wide-a"],
    ["B", "wide-b"],
  ]) {
    const wbWide = new ExcelJS.Workbook();
    const wsWide = wbWide.addWorksheet("BOQ");
    wsWide.addRow(Array.from({ length: 80 }, (_, idx) => `Field ${idx}`));
    wsWide.addRow(Array.from({ length: 80 }, (_, idx) => (idx === 79 ? val : idx)));
    await writeWorkbook(wbWide, path.join(SENSITIVE_DIR, `case6_wide80_${suffix}.xlsx`));
  }
}

function writeManifest() {
  // Manually derived expected results BEFORE running any comparison engine!
  const manifest = {
    schemaVersion: "1.0.0",
    generatedAt: new Date().toISOString(),
    derivationMethod: "manual_independent_calculation",
    notes:
      "All expected numbers, cell addresses, formulas, and flags in this manifest are manually derived from the synthetic Excel inputs before running the Taqdiri comparison engine.",
    baseUrl: "http://127.0.0.1:8091/boq-revision-compare",
    packs: {
      multiOffersDir: "playwright-artifacts/uat/01-multi-offers",
      sensitiveCasesDir: "playwright-artifacts/uat/02-sensitive-cases",
    },
    coreMultiOffersExpectations: {
      twoFiles_Ref_vs_OfferA: {
        files: ["00_BOQ_Ref.xlsx", "01_Offer_A.xlsx"],
        totalSlots: 11,
        item_04_01_01: {
          unitPriceRef: { address: "D2", raw: 3000, unit: "ton", normalizedPerTon: 3000, rank: "lowest" },
          unitPriceOfferA: { address: "B2", raw: 4, unit: "kg", normalizedPerTon: 4000, rank: "highest", deltaPerTon: 1000, pctDelta: 33.3 },
          totalRef: { address: "E2", formula: "C2*D2", cachedValue: 30000 },
          totalOfferA: { address: "E2", formula: "10*3000", cachedValue: 30000, flags: ["formula"] },
        },
        copy10x5: {
          rows: 10,
          cols: 5,
          totalCells: 50,
          firstRowMustContain: ["04-01-01", "=C2*D2"],
        },
      },
      threeFiles_Ref_OfferA_OfferB: {
        files: ["00_BOQ_Ref.xlsx", "01_Offer_A.xlsx", "02_Offer_B_Shifted.xlsx"],
        item_04_01_01_addresses: {
          ref: "D2",
          offerA: "B2",
          offerB_shifted: "E520",
        },
        item_04_01_01_pricesPerTon: {
          ref: 3000,
          offerA: 4000,
          offerB: 3250,
        },
        addedInOfferB: {
          key: "99-99-01",
          rowInOfferB: 521,
          unitPrice: 45,
        },
        prelimFillerRowsInOfferB: 518,
      },
      fourFiles_Ref_OfferA_OfferB_OfferC: {
        files: ["00_BOQ_Ref.xlsx", "01_Offer_A.xlsx", "02_Offer_B_Shifted.xlsx", "03_Offer_C.xlsx"],
        visiblePanes: 4,
        item_04_01_01_offerC: { address: "D2", raw: 3100, unit: "ton" },
      },
      fiveFiles_plus_OfferD: {
        files: [
          "00_BOQ_Ref.xlsx",
          "01_Offer_A.xlsx",
          "02_Offer_B_Shifted.xlsx",
          "03_Offer_C.xlsx",
          "04_Offer_D_Fifth.xlsx",
        ],
        totalSources: 5,
        visiblePanesBeforeReveal: 4,
        hiddenPaneCount: 1,
        hiddenWorkbookFileName: "04_Offer_D_Fifth.xlsx",
        item_04_01_01_offerD: { address: "D2", raw: 2950, unit: "ton", notes: "Offer D Hidden Pane 5" },
      },
    },
    stageB4Cases: {
      case1_reorderedIdentical: {
        id: "B4-CASE-1",
        files: ["case1_reordered_A.xlsx", "case1_reordered_B.xlsx"],
        expectedTotalDiffItems: 0,
        expectedTotalSlots: 2,
        expectedIdenticalSlots: 2,
      },
      case2_compositeDuplicateKey: {
        id: "B4-CASE-2",
        files: ["case2_composite_dup_A.xlsx", "case2_composite_dup_B.xlsx"],
        codeOnly: {
          expectedAmbiguousCountMin: 2,
          expectedNeedsManualReview: true,
        },
        sectionPlusCode: {
          expectedAmbiguousCount: 0,
          modifiedKey: "01 | 100",
          identicalKey: "02 | 100",
          unitPriceDelta: 50,
          totalDelta: 500,
          totalA: 1000,
          totalB: 1500,
        },
      },
      case3_unitConversionAndIncompat: {
        id: "B4-CASE-3",
        filesCompatible: ["case3_units_ref_ton.xlsx", "case3_units_kg.xlsx"],
        expectedRefNormalized: 3000,
        expectedKgNormalized: 4000,
        expectedDelta: 1000,
        expectedPctDelta: 33.3,
        incompatibleFile: "case3_units_incompat_m2.xlsx",
        expectedRankingBlockedContains: "ton",
      },
      case4_exactFormulaWhitespace: {
        id: "B4-CASE-4",
        otherFiles: ["case4_exact_other_A.xlsx", "case4_exact_other_B.xlsx"],
        otherExpected: {
          totalDiffItems: 1,
          addressA: "C2",
          addressB: "C2",
          flags: ["formula"],
          cachedA: 0,
          cachedB: 0,
          formulaA: 'IF(EXACT(B2,"ALT A"),500,0)',
          formulaB: 'IF(EXACT(B2,"ALTA"),500,0)',
        },
        altaFiles: ["case4_exact_alta_A.xlsx", "case4_exact_alta_B.xlsx"],
        altaExpected: {
          totalDiffItems: 1,
          addressA: "C2",
          addressB: "C2",
          flags: ["value", "formula"],
          valueA: 500,
          valueB: 0,
        },
      },
      case5_multiWorkbooksShiftedHiddenCopy: {
        id: "B4-CASE-5",
        files: [
          "00_BOQ_Ref.xlsx",
          "01_Offer_A.xlsx",
          "02_Offer_B_Shifted.xlsx",
          "03_Offer_C.xlsx",
          "04_Offer_D_Fifth.xlsx",
        ],
        expectedAddresses: ["D2", "B2", "E520", "D2", "D2"],
        copyRange: { rows: 10, cols: 5, totalCells: 50 },
      },
      case6_wide80Columns: {
        id: "B4-CASE-6",
        files: ["case6_wide80_A.xlsx", "case6_wide80_B.xlsx"],
        columnCount: 80,
        lastColIndex0: 79,
        lastColLetter: "CB",
        diffCellAddress: "CB2",
        expectedTotalDiffItems: 1,
        expectedValues: ["wide-a", "wide-b"],
      },
      case7_projectVsFileAndExportReopen: {
        id: "B4-CASE-7",
        addendumPair: ["00_BOQ_Ref.xlsx", "05_Addendum_Owner.xlsx"],
        expectedAddendumModifiedKey: "04-01-01",
        expectedAddendumModifiedNewTotal: 48000,
        expectedAddendumAddedKey: "04-01-12",
        expectedAddendumAddedTotal: 6000,
        multiOfferExport: {
          sourcesCount: 5,
          hiddenPaneCount: 1,
          mustContainAddressesFor040101UnitPrice: ["D2", "B2", "E520", "D2", "D2"],
          mustContainOfferDValue: "2950",
        },
      },
    },
  };

  fs.writeFileSync(
    path.join(UAT_DIR, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
}

function writeArabicUserGuide() {
  const guide = `# دليل الاختبار العملي السريع (5 دقائق) — مركز مقارنة المقايسات (تقديري)

هذا الدليل موجّه للمهندس / الفاحص اليدوي لتجربة **تقديري — مركز مقارنة الملفات والمقايسات** محلياً باستخدام عينات UAT حقيقية ومعزولة.

---

## 1. رابط التشغيل المحلي ومجلد العينات

- **رابط الصفحة المباشر:** \`http://127.0.0.1:8091/boq-revision-compare\`
- **مجلد العينات الرئيسي (عروض متعددة):** \`playwright-artifacts/uat/01-multi-offers/\`
- **أول ملف تبدأ برفعه (المرجع الأساسي):** \`playwright-artifacts/uat/01-multi-offers/00_BOQ_Ref.xlsx\`
- **مجلد الحالات الحساسة المعزولة (7 حالات):** \`playwright-artifacts/uat/02-sensitive-cases/\`
- **ملف التوقعات المرجعية المشتقة يدوياً:** \`playwright-artifacts/uat/manifest.json\`

---

## 2. سيناريو الاختبار خلال 5 دقائق (خطوة بخطوة)

### الدقيقة 1: فتح المقارنة المتعددة (ملفان ثم 3 ثم 4 ثم 5 مصنفات)
1. افتح \`http://127.0.0.1:8091/boq-revision-compare\`.
2. اضغط على تبويب **«مقارنة متعددة (1:N)»**.
3. اسحب أو اختر ملفين من \`01-multi-offers/\`:
   - \`00_BOQ_Ref.xlsx\` (المرجع: \`3000 SAR/ton\` في الخلية \`D2\`)
   - \`01_Offer_A.xlsx\` (\`4 SAR/kg\` في الخلية \`B2\` = \`4,000 SAR/ton\`)
4. تحقّق من بطاقة الخلية عند البند \`04-01-01\` (عمود \`Unit Price\`):
   - المرجع **أقل سعر** (\`3,000\`)، وعرض A **أعلى سعر** (\`4,000\`، فرق \`+1,000\` بنسبة \`+33.3%\`).
5. أضف الملف الثالث \`02_Offer_B_Shifted.xlsx\` (يحتوي 518 صفاً تمهيدياً، والبند \`04-01-01\` يقع في الصف **520** والعمود **E520** بسعر \`3250\`):
   - انقر على فرق \`04-01-01\` وشاهد ظهور \`D2\` مقابل \`B2\` مقابل \`E520\`.
6. أضف الرابع \`03_Offer_C.xlsx\` (\`3100\`) ثم الخامس \`04_Offer_D_Fifth.xlsx\` (\`2950\`):
   - لاحظ ظهور شريط التبديل للوحات 5+ مع وسم \`04_Offer_D_Fifth.xlsx (مخفي)\`.
   - انقر فرق \`04-01-01\` (أو اضغط **F8**) وستنكشف اللوحة الخامسة تلقائياً دون فقدان المرجع المثبت.

### الدقيقة 2: تعيين الأعمدة والمفاتيح المركبة (\`Section + Item Code\`)
1. اضغط **«إغلاق المقارنة»** لإفراغ الجلسة.
2. ارفع من \`02-sensitive-cases/\`: \`case1_reordered_A.xlsx\` و \`case1_reordered_B.xlsx\` (ترتيب أعمدة وعناوين مختلفة، نفس المحتوى):
   - المتوقع: \`0 / 0 فرق\`.
3. أغلق الجلسة، ثم ارفع \`case2_composite_dup_A.xlsx\` و \`case2_composite_dup_B.xlsx\` (كود مكرر \`100\` في قسم \`01\` وقسم \`02\`):
   - افتراضياً (مفتاح الكود فقط): يظهر في **«مراجعة يدوية»** بسبب تكرار \`100\`.
   - افتح زر تعيين الأعمدة لكل لوحة، عيّن \`section\` + \`item_code\` كمفتاحين مركبين واحفظ:
     - النتيجة المتوقعة: اختفاء الالتباس (\`مراجعة يدوية (0)\`) وظهور فرق **+500 ريال** في الإجمالي (\`1000\` إلى \`1500\`) و**+50 ريال** في سعر الوحدة لبند \`01 | 100\` فقط، وبقاء \`02 | 100\` متطابقاً.

### الدقيقة 3: تحويل الوحدات وحظر ترتيب الوحدات غير المتوافقة + معادلات EXACT
1. أغلق الجلسة، وارفع \`case3_units_ref_ton.xlsx\` مع \`case3_units_kg.xlsx\`:
   - المتوقع: تحويل \`4 SAR/kg\` إلى \`4,000 / ton\` وترتيب صحيح ضد \`3,000 / ton\`.
2. أضف \`case3_units_incompat_m2.xlsx\` (وحدة \`m2\`):
   - المتوقع: ظهور تنبيه **«تم حجب ترتيب الأسعار»** بسبب عدم توافق \`ton ↔ m2\`.
3. أغلق الجلسة، وارفع \`case4_exact_other_A.xlsx\` و \`case4_exact_other_B.xlsx\`:
   - المتوقع: \`1\` فرق **معادلة فقط** عند \`C2\` رغم تساوي القيمة المخزنة (\`0\` مقابل \`0\`)، لأن المسافة داخل \`"ALT A"\` محفوظة بدقة.
   - كرّر مع \`case4_exact_alta_A.xlsx\` و \`case4_exact_alta_B.xlsx\`: يظهر فرق قيمة ومعادلة (\`500\` مقابل \`0\`).

### الدقيقة 4: التحديد والنسخ 10×5، التمرير الأفقي 80 عموداً، وإغلاق/إعادة فتح الجلسة
1. ارفع \`00_BOQ_Ref.xlsx\` و \`01_Offer_A.xlsx\`:
   - انقر الخلية الأولى \`A2\` ثم \`Shift+Click\` عند الصف العاشر والعمود الخامس (نطاق \`10×5\` = 50 خلية)، واضغط \`Ctrl+C\`.
   - الصق في Excel/مفكرة وتأكد من وجود 10 أسطر × 5 أعمدة (بما فيها صيغة \`=C2*D2\`).
2. اضغط **«إغلاق المقارنة»**، ثم ارفع \`case6_wide80_A.xlsx\` و \`case6_wide80_B.xlsx\`:
   - مرّر أفقياً إلى نهاية الشبكة (العمود 80 / \`CB\`) وتأكد من ظهور قيمة \`wide-a\` في \`CB2\` ووجود فرق واحد فقط.

### الدقيقة 5: إعادة فتح التصدير (XLSX / JSON) ووضع «إصدار وملحق»
1. ارفع المصنفات الخمسة من \`01-multi-offers/\` (\`00_BOQ_Ref\` حتى \`04_Offer_D_Fifth\`).
2. من شريط قائمة الاختلافات، اختر **«تصدير: الكل»** واضغط **XLSX** و **JSON**:
   - افتح ملف XLSX أو JSON وتأكد من وجود المصادر الخمسة (بما فيها \`04_Offer_D_Fifth.xlsx\` وقيمة \`2950\`) والعناوين الخام \`D2\`, \`B2\`, \`E520\`.
3. انتقل لتبويب **«إصدار وملحق»** (\`project_vs_file\`):
   - ارفع \`00_BOQ_Ref.xlsx\` يساراً و \`05_Addendum_Owner.xlsx\` يميناً واضغط **«تشغيل المقارنة»**.
   - تأكد من رصد تعديل البند \`04-01-01\` (الإجمالي \`48,000\`) وإضافة البند الجديد \`04-01-12\` (\`6,000\`).

---

## 3. ما هو مسموح محلياً مقابل قيود الإنتاج والسلامة المالية

- **بيئة التشغيل المحلية (Local Dev Bypass):** الخادم المحلي \`127.0.0.1:8091\` يعمل بوضع التطوير المحلي (\`isLocalDevelopment()\`) باستخدام \`localEstimationStore\` وتجاوز المصادقة على عنوان Loopback فقط — وهذا **مختلف عن مسار الإنتاج المحمي** الذي يفرض تسجيل الدخول في Supabase وسياسات RLS وعزل الشركات (\`get_my_access_status\` و \`approve_boq_addendum\`).
- **إعادة الحساب عبر LibreOffice (\`recalc\`):** حالة \`soffice / LibreOffice\` محلياً هي **BLOCKED** (غير مثبت على الجهاز المحلي). يُسمح بالتجربة وتصدير تقارير المقارنة (\`CSV / XLSX / HTML / JSON\`) وبمعاينة الدمج المحلي، بينما **يُمنع اعتماد أي مصنف مالي نهائي للإنتاج** دون تشغيل بوابة إعادة الحساب المستقلة (\`npm run test:compare:recalc\`) في بيئة تحتوي LibreOffice أو Excel وتمرير فحوص المراجعة المالية.
- **الأمان المحلي:** كافة ملفات Excel تُقرأ وتُقارن داخل المتصفح فقط ولا تُرسل إلى خوادم خارجية. لا تستخدم ملفات عملاء حقيقية أثناء الاختبار.

---

## 4. أين وكيف تبلّغ عن الأخطاء

عند رصد أي خلل، سجّل الملاحظة مع البيانات التالية:
1. **معرّف الحالة** (مثل: \`B4-CASE-2\` أو اسم الملف من \`02-sensitive-cases/\`).
2. **خطوات إعادة الإنتاج الدقيقة** (الوضع المختار، الملفات المرفوعة بالترتيب، إعدادات الربط/المفتاح).
3. **النتيجة المتوقعة** (من \`playwright-artifacts/uat/manifest.json\`) مقابل **النتيجة الفعلية** (العنوان، القيمة، لقطة شاشة أو ملف التصدير JSON/XLSX).
4. **أخطاء وحدة التحكم (Console / Network)** إن وجدت، وارفقها في تذكرة العمل / سجل الاختبار (\`docs/UNIFIED_BOQ_COMPARE_STATUS_AR.md\` أو تقرير المراجعة).
`;

  fs.writeFileSync(path.join(UAT_DIR, "USER_GUIDE_AR.md"), guide, "utf8");
}

async function main() {
  await generateCoreMultiOffers();
  await generateSensitiveCases();
  writeManifest();
  writeArabicUserGuide();

  console.log(`Generated Stage B UAT samples successfully in: ${UAT_DIR}`);
  console.log(`- Core multi-offers: ${MULTI_DIR}`);
  console.log(`- Sensitive cases:   ${SENSITIVE_DIR}`);
  console.log(`- Manifest:          ${path.join(UAT_DIR, "manifest.json")}`);
  console.log(`- Arabic User Guide: ${path.join(UAT_DIR, "USER_GUIDE_AR.md")}`);
}

main().catch((err) => {
  console.error("Failed to generate UAT samples:", err);
  process.exit(1);
});
