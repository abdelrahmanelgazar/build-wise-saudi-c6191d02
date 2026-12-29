import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test, type Page } from "@playwright/test";

const ROOT = process.cwd();
const UAT_DIR = path.join(ROOT, "playwright-artifacts", "uat");
const MULTI_DIR = path.join(UAT_DIR, "01-multi-offers");
const SENSITIVE_DIR = path.join(UAT_DIR, "02-sensitive-cases");
const MANIFEST_PATH = path.join(UAT_DIR, "manifest.json");

interface UatManifest {
  baseUrl: string;
  coreMultiOffersExpectations: {
    twoFiles_Ref_vs_OfferA: {
      files: string[];
      totalSlots: number;
      item_04_01_01: {
        unitPriceRef: { address: string; raw: number; unit: string; normalizedPerTon: number };
        unitPriceOfferA: { address: string; raw: number; unit: string; normalizedPerTon: number; deltaPerTon: number; pctDelta: number };
      };
      copy10x5: { rows: number; cols: number; totalCells: number; firstRowMustContain: string[] };
    };
    threeFiles_Ref_OfferA_OfferB: {
      files: string[];
      item_04_01_01_addresses: { ref: string; offerA: string; offerB_shifted: string };
    };
    fourFiles_Ref_OfferA_OfferB_OfferC: {
      files: string[];
      visiblePanes: number;
    };
    fiveFiles_plus_OfferD: {
      files: string[];
      totalSources: number;
      hiddenPaneCount: number;
      hiddenWorkbookFileName: string;
      item_04_01_01_offerD: { address: string; raw: number; notes: string };
    };
  };
  stageB4Cases: {
    case1_reorderedIdentical: {
      files: string[];
      expectedTotalDiffItems: number;
      expectedTotalSlots: number;
    };
    case2_compositeDuplicateKey: {
      files: string[];
      codeOnly: { expectedAmbiguousCountMin: number };
      sectionPlusCode: {
        expectedAmbiguousCount: number;
        modifiedKey: string;
        identicalKey: string;
        totalA: number;
        totalB: number;
      };
    };
    case3_unitConversionAndIncompat: {
      filesCompatible: string[];
      expectedRefNormalized: number;
      expectedKgNormalized: number;
      incompatibleFile: string;
    };
    case4_exactFormulaWhitespace: {
      otherFiles: string[];
      otherExpected: {
        totalDiffItems: number;
        addressA: string;
        addressB: string;
        flags: string[];
        formulaA: string;
        formulaB: string;
      };
      altaFiles: string[];
      altaExpected: {
        totalDiffItems: number;
        flags: string[];
        valueA: number;
        valueB: number;
      };
    };
    case5_multiWorkbooksShiftedHiddenCopy: {
      files: string[];
      expectedAddresses: string[];
      copyRange: { rows: number; cols: number; totalCells: number };
    };
    case6_wide80Columns: {
      files: string[];
      lastColIndex0: number;
      expectedTotalDiffItems: number;
      expectedValues: string[];
    };
    case7_projectVsFileAndExportReopen: {
      addendumPair: string[];
      expectedAddendumModifiedKey: string;
      expectedAddendumModifiedNewTotal: number;
      expectedAddendumAddedKey: string;
      expectedAddendumAddedTotal: number;
      multiOfferExport: {
        sourcesCount: number;
        hiddenPaneCount: number;
        mustContainAddressesFor040101UnitPrice: string[];
        mustContainOfferDValue: string;
      };
    };
  };
}

function loadManifest(): UatManifest {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing UAT manifest at ${MANIFEST_PATH}. Run: node scripts/generate-uat-samples.mjs`);
  }
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as UatManifest;
}

function attachSecurityAndErrorGuards(page: Page) {
  const leakedPayloads: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const sensitiveTokens = [
    "00_BOQ_Ref.xlsx",
    "01_Offer_A.xlsx",
    "02_Offer_B_Shifted.xlsx",
    "03_Offer_C.xlsx",
    "04_Offer_D_Fifth.xlsx",
    "05_Addendum_Owner.xlsx",
    "04-01-01",
    "wide-a",
    "ALT A",
    "Concrete Sec 1",
  ];

  page.on("request", (req) => {
    const url = req.url();
    const method = req.method();
    const parsed = new URL(url);
    const isLocal = ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if (!isLocal && method !== "GET") {
      leakedPayloads.push(`External ${method} to ${url}`);
    }
    const postData = req.postData() ?? "";
    if (postData) {
      for (const token of sensitiveTokens) {
        if (postData.includes(token)) {
          leakedPayloads.push(`${method} ${url} contained workbook token "${token}"`);
        }
      }
    }
  });

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  return {
    assertClean: () => {
      expect(leakedPayloads, "No workbook bytes/content may leave localhost").toEqual([]);
      expect(consoleErrors, "No console errors expected").toEqual([]);
      expect(pageErrors, "No uncaught page errors expected").toEqual([]);
    },
  };
}

async function downloadToPath(page: Page, btnTestId: string, outPath: string): Promise<Buffer> {
  const dlPromise = page.waitForEvent("download");
  await page.getByTestId(btnTestId).click();
  const dl = await dlPromise;
  await dl.saveAs(outPath);
  return fs.readFileSync(outPath);
}

test.describe("Stage B UAT Verification — Taqdiri Compare Center (http://127.0.0.1:8091)", () => {
  let manifest: UatManifest;
  let tmpDownloadDir: string;

  test.beforeAll(() => {
    manifest = loadManifest();
    tmpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "taqdiri-uat-dl-"));
  });

  test.afterAll(() => {
    try {
      fs.rmSync(tmpDownloadDir, { recursive: true, force: true });
    } catch {
      // ignore on Windows
    }
  });

  test("B4-CASE-1: reordered columns with different header aliases produce 0 false diffs", async ({
    page,
  }) => {
    const guard = attachSecurityAndErrorGuards(page);
    const c1 = manifest.stageB4Cases.case1_reorderedIdentical;

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(c1.files.map((f) => path.join(SENSITIVE_DIR, f)));

    await expect(page.getByTestId("multi-workbook-workspace")).toBeVisible();
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute(
      "data-total-diffs",
      String(c1.expectedTotalDiffItems),
    );
    await expect(page.getByTestId("shown-total-counter")).toContainText(
      `0 / ${c1.expectedTotalDiffItems} فرق`,
    );
    await expect(page.getByTestId("filter-pill-all")).toContainText(`(${c1.expectedTotalSlots})`);

    guard.assertClean();
  });

  test("B4-CASE-2: composite key (Section + Item Code) resolves duplicate code 100 ambiguity and surfaces +500 SAR in Section 01 only", async ({
    page,
  }) => {
    const guard = attachSecurityAndErrorGuards(page);
    const c2 = manifest.stageB4Cases.case2_compositeDuplicateKey;

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(c2.files.map((f) => path.join(SENSITIVE_DIR, f)));

    await expect(page.getByTestId("multi-workbook-workspace")).toBeVisible();

    // Code-only default key triggers manual review ambiguity
    const ambigPillText = await page.getByTestId("filter-pill-ambiguous").textContent();
    const ambigMatch = ambigPillText?.match(/\((\d+)\)/);
    expect(Number(ambigMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(
      c2.codeOnly.expectedAmbiguousCountMin,
    );

    // Map Section + Item Code as composite key in both panes
    for (const idx of [0, 1]) {
      await page.getByTestId(`open-mapping-btn-${idx}`).click();
      await expect(page.getByTestId("column-mapping-dialog")).toBeVisible();
      await page.getByTestId("mapping-field-section").selectOption("0");
      await page.getByTestId("mapping-field-item_code").selectOption("1");
      const secToggle = page.getByTestId("mapping-key-toggle-section");
      if ((await secToggle.textContent())?.includes("تعيين كمفتاح")) {
        await secToggle.click();
      }
      const codeToggle = page.getByTestId("mapping-key-toggle-item_code");
      if ((await codeToggle.textContent())?.includes("تعيين كمفتاح")) {
        await codeToggle.click();
      }
      await page.getByTestId("mapping-save-btn").click();
      await expect(page.getByTestId("column-mapping-dialog")).toBeHidden();
    }

    await expect(page.getByTestId("filter-pill-ambiguous")).toContainText(
      `(${c2.sectionPlusCode.expectedAmbiguousCount})`,
    );
    await expect(page.getByTestId("multi-diff-list")).toContainText(/01 \| 100|100 \| 01/);
    await expect(page.getByTestId("multi-diff-list")).not.toContainText(/02 \| 100|100 \| 02/);

    // Click Total diff for 01 | 100 and check +500 SAR delta in CellComparisonCard
    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Total/i })
      .first()
      .click();
    const card = page.getByTestId("cell-comparison-card");
    await expect(card).toContainText(String(c2.sectionPlusCode.totalA));
    await expect(card).toContainText(String(c2.sectionPlusCode.totalB));
    await expect(card).toContainText("+500.00");

    guard.assertClean();
  });

  test("B4-CASE-3: unit conversion normalizes 4 SAR/kg to 4,000 SAR/ton and m2 blocks price ranking", async ({
    page,
  }) => {
    const guard = attachSecurityAndErrorGuards(page);
    const c3 = manifest.stageB4Cases.case3_unitConversionAndIncompat;

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(c3.filesCompatible.map((f) => path.join(SENSITIVE_DIR, f)));

    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Unit Price/i })
      .first()
      .click();
    const card = page.getByTestId("cell-comparison-card");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("comparison-card-pane-0")).toContainText(/3,?000/);
    await expect(page.getByTestId("comparison-card-pane-0")).toContainText("أقل سعر");
    await expect(page.getByTestId("comparison-card-pane-1")).toContainText(/4,?000/);
    await expect(page.getByTestId("comparison-card-pane-1")).toContainText("أعلى سعر");

    // Add incompatible unit workbook (m2 vs ton) -> ranking blocked banner appears
    await page
      .locator('[data-testid="multi-add-file-input"]')
      .setInputFiles(path.join(SENSITIVE_DIR, c3.incompatibleFile));
    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Unit Price/i })
      .first()
      .click();
    await expect(page.getByTestId("ranking-blocked-banner")).toBeVisible();

    guard.assertClean();
  });

  test("B4-CASE-4: EXACT formula preserves internal space with equal cached 0 (Other) and distinct 500 vs 0 (ALT A)", async ({
    page,
  }) => {
    const guard = attachSecurityAndErrorGuards(page);
    const c4 = manifest.stageB4Cases.case4_exactFormulaWhitespace;

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();

    // 4a: B2="Other", cached=0 -> 1 formula-only diff at C2
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(c4.otherFiles.map((f) => path.join(SENSITIVE_DIR, f)));
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute(
      "data-total-diffs",
      String(c4.otherExpected.totalDiffItems),
    );
    const otherJsonBuf = await downloadToPath(
      page,
      "export-json-btn",
      path.join(tmpDownloadDir, "case4-other.json"),
    );
    const otherReport = JSON.parse(otherJsonBuf.toString("utf8"));
    expect(otherReport.diffs).toHaveLength(c4.otherExpected.totalDiffItems);
    expect(otherReport.diffs[0].flags).toEqual(c4.otherExpected.flags);
    expect(otherReport.diffs[0].cellAddresses).toEqual([
      c4.otherExpected.addressA,
      c4.otherExpected.addressB,
    ]);
    expect(otherReport.diffs[0].formulas.map((f: string) => f.replace(/^=/, ""))).toEqual([
      c4.otherExpected.formulaA,
      c4.otherExpected.formulaB,
    ]);

    // Close session and test 4b: B2="ALT A", results 500 vs 0
    await page.getByTestId("close-multi-session").click();
    await expect(page.getByTestId("multi-workbook-workspace")).toBeHidden();

    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(c4.altaFiles.map((f) => path.join(SENSITIVE_DIR, f)));
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute(
      "data-total-diffs",
      String(c4.altaExpected.totalDiffItems),
    );
    const altaJsonBuf = await downloadToPath(
      page,
      "export-json-btn",
      path.join(tmpDownloadDir, "case4-alta.json"),
    );
    const altaReport = JSON.parse(altaJsonBuf.toString("utf8"));
    expect(altaReport.diffs).toHaveLength(1);
    expect(altaReport.diffs[0].flags).toEqual(c4.altaExpected.flags);
    expect(altaReport.diffs[0].rawValues).toEqual([
      c4.altaExpected.valueA,
      c4.altaExpected.valueB,
    ]);

    guard.assertClean();
  });

  test("B4-CASE-5 & B4-CASE-7b: 2->3->4->5 workbooks, 10x5 TSV copy, shifted D2 vs E520, hidden 5th pane reveal, XLSX & JSON export reopen, and session close/reopen", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const guard = attachSecurityAndErrorGuards(page);
    const core = manifest.coreMultiOffersExpectations;
    const c5 = manifest.stageB4Cases.case5_multiWorkbooksShiftedHiddenCopy;
    const c7Export = manifest.stageB4Cases.case7_projectVsFileAndExportReopen.multiOfferExport;

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();

    // Step 1: Upload 2 workbooks (00_BOQ_Ref + 01_Offer_A)
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(core.twoFiles_Ref_vs_OfferA.files.map((f) => path.join(MULTI_DIR, f)));

    await expect(page.getByTestId("grid-pane-0")).toContainText("00_BOQ_Ref.xlsx");
    await expect(page.getByTestId("grid-pane-1")).toContainText("01_Offer_A.xlsx");

    // Verify 10x5 Shift+Click selection & Ctrl+C TSV clipboard copy (50 cells)
    await page.getByTestId("grid-cell-0-0-0").click();
    await page.getByTestId("grid-cell-0-9-4").click({ modifiers: ["Shift"] });
    await page.getByTestId("grid-pane-0").focus();
    await page.keyboard.press("Control+c");

    const tsv = await page.evaluate(() => navigator.clipboard.readText());
    const tsvRows = tsv.split("\n");
    expect(tsvRows).toHaveLength(core.twoFiles_Ref_vs_OfferA.copy10x5.rows);
    for (const line of tsvRows) {
      expect(line.split("\t")).toHaveLength(core.twoFiles_Ref_vs_OfferA.copy10x5.cols);
    }
    for (const mustToken of core.twoFiles_Ref_vs_OfferA.copy10x5.firstRowMustContain) {
      expect(tsvRows[0]).toContain(mustToken);
    }

    // Step 2: Add 3rd workbook (02_Offer_B_Shifted) -> verify D2 vs B2 vs E520
    await page
      .locator('[data-testid="multi-add-file-input"]')
      .setInputFiles(path.join(MULTI_DIR, "02_Offer_B_Shifted.xlsx"));
    await expect(page.getByTestId("grid-pane-2")).toContainText("02_Offer_B_Shifted.xlsx");

    await page.getByTestId("workspace-search-input").fill("04-01-01");
    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Unit Price/i })
      .first()
      .click();
    await expect(page.getByTestId("cell-comparison-card")).toContainText(
      core.threeFiles_Ref_OfferA_OfferB.item_04_01_01_addresses.ref,
    );
    await expect(page.getByTestId("cell-comparison-card")).toContainText(
      core.threeFiles_Ref_OfferA_OfferB.item_04_01_01_addresses.offerA,
    );
    await expect(page.getByTestId("cell-comparison-card")).toContainText(
      core.threeFiles_Ref_OfferA_OfferB.item_04_01_01_addresses.offerB_shifted,
    );

    // Step 3: Add 4th workbook (03_Offer_C)
    await page
      .locator('[data-testid="multi-add-file-input"]')
      .setInputFiles(path.join(MULTI_DIR, "03_Offer_C.xlsx"));
    await expect(page.getByTestId("grid-pane-3")).toContainText("03_Offer_C.xlsx");

    // Step 4: Add 5th workbook (04_Offer_D_Fifth) -> hidden switcher & auto-reveal on click
    await page
      .locator('[data-testid="multi-add-file-input"]')
      .setInputFiles(path.join(MULTI_DIR, "04_Offer_D_Fifth.xlsx"));
    await expect(page.getByTestId("five-plus-switcher")).toBeVisible();
    await expect(page.getByTestId("switcher-pane-4")).toContainText(
      core.fiveFiles_plus_OfferD.hiddenWorkbookFileName,
    );
    await expect(page.getByTestId("switcher-pane-4")).toContainText("(مخفي)");

    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Unit Price/i })
      .first()
      .click();
    await expect(page.getByTestId("grid-pane-4")).toBeVisible();
    await expect(page.getByTestId("grid-pane-4")).toContainText(
      core.fiveFiles_plus_OfferD.hiddenWorkbookFileName,
    );

    // Step 5: Export ALL as JSON and XLSX, reopen both, and match against manifest.json
    await page.getByTestId("workspace-search-input").fill("");
    await page.getByTestId("export-scope-select").selectOption("all");

    const jsonBuf = await downloadToPath(
      page,
      "export-json-btn",
      path.join(tmpDownloadDir, "multi-5-all.json"),
    );
    const jsonData = JSON.parse(jsonBuf.toString("utf8")) as {
      sources: Array<{ fileName: string }>;
      hiddenPaneCount: number;
      diffCount: number;
      counters: { totalDiffItems: number };
      diffs: Array<{
        keyValue: string;
        fieldId: string;
        cellAddresses: Array<string | null>;
        displayValues: string[];
      }>;
    };
    expect(jsonData.sources).toHaveLength(c7Export.sourcesCount);
    expect(jsonData.hiddenPaneCount).toBe(c7Export.hiddenPaneCount);
    expect(jsonData.diffCount).toBe(jsonData.counters.totalDiffItems);
    const priceDiff040101 = jsonData.diffs.find(
      (d) => d.keyValue === "04-01-01" && d.fieldId === "unit_price",
    );
    expect(priceDiff040101).toBeDefined();
    expect(priceDiff040101!.cellAddresses).toEqual(c5.expectedAddresses);
    expect(priceDiff040101!.displayValues).toContain(c7Export.mustContainOfferDValue);

    const xlsxBuf = await downloadToPath(
      page,
      "export-xlsx-btn",
      path.join(tmpDownloadDir, "multi-5-all.xlsx"),
    );
    const wbExported = new ExcelJS.Workbook();
    await wbExported.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
    const summaryWs = wbExported.getWorksheet("Summary");
    const diffWs = wbExported.getWorksheet("Differences");
    expect(summaryWs).toBeDefined();
    expect(diffWs).toBeDefined();
    expect(diffWs!.rowCount).toBe(jsonData.diffCount + 1);

    // Find 04-01-01 Unit Price row in reopened XLSX and verify addresses & Offer D value
    let foundXlsxRow = false;
    diffWs!.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const key = String(row.getCell(2).value ?? "");
      const col = String(row.getCell(3).value ?? "");
      if (key === "04-01-01" && /Unit Price/i.test(col)) {
        foundXlsxRow = true;
        const rowValues = (row.values as Array<unknown>).map((v) => String(v ?? ""));
        for (const addr of c7Export.mustContainAddressesFor040101UnitPrice) {
          expect(rowValues).toContain(addr);
        }
        expect(rowValues).toContain(c7Export.mustContainOfferDValue);
      }
    });
    expect(foundXlsxRow).toBe(true);

    // Step 6: Session close & reopen cleanly without page reload
    await page.getByTestId("close-multi-session").click();
    await expect(page.getByTestId("grid-scroll-0")).toHaveCount(0);
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(core.twoFiles_Ref_vs_OfferA.files.map((f) => path.join(MULTI_DIR, f)));
    await expect(page.getByTestId("grid-scroll-0")).toBeVisible();

    guard.assertClean();
  });

  test("B4-CASE-6: wide 80-column workbook scrolls horizontally to column 80 (CB)", async ({
    page,
  }) => {
    const guard = attachSecurityAndErrorGuards(page);
    const c6 = manifest.stageB4Cases.case6_wide80Columns;

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(c6.files.map((f) => path.join(SENSITIVE_DIR, f)));

    const grid = page.getByTestId("grid-scroll-0");
    await expect(grid).toBeVisible();
    await grid.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect(page.getByTestId(`grid-cell-0-0-${c6.lastColIndex0}`)).toHaveText(
      c6.expectedValues[0]!,
    );
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute(
      "data-total-diffs",
      String(c6.expectedTotalDiffItems),
    );
    await expect(page.getByTestId("multi-diff-list")).toContainText(c6.expectedValues[1]!);

    guard.assertClean();
  });

  test("B4-CASE-7a: project_vs_file mode compares 00_BOQ_Ref.xlsx vs 05_Addendum_Owner.xlsx, merges & reopens XLSX with source immutability", async ({
    page,
  }) => {
    const guard = attachSecurityAndErrorGuards(page);
    const c7 = manifest.stageB4Cases.case7_projectVsFileAndExportReopen;
    const refPath = path.join(MULTI_DIR, c7.addendumPair[0]!);
    const addPath = path.join(MULTI_DIR, c7.addendumPair[1]!);
    const origSha = crypto.createHash("sha256").update(fs.readFileSync(refPath)).digest("hex");

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-project_vs_file").click();

    await page.locator('[data-testid="dropzone-left"] input[type="file"]').setInputFiles(refPath);
    await page.locator('[data-testid="dropzone-right"] input[type="file"]').setInputFiles(addPath);
    await page.getByTestId("run-compare-btn").click();

    await expect(page.getByTestId("excel-workspace")).toBeVisible();

    // Accept all cell changes on modified row (04-01-01: Quantity + Unit Price + Notes) and added row (04-01-12)
    const diffTable = page.getByTestId("excel-workspace").locator("table").last();
    for (const code of [c7.expectedAddendumModifiedKey, c7.expectedAddendumAddedKey]) {
      const matchingRows = diffTable.locator("tbody tr", { hasText: code });
      const count = await matchingRows.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        const transferBtn = matchingRows.nth(i).getByRole("button", { name: /^نقل$/ });
        if ((await transferBtn.count()) > 0) {
          await transferBtn.click();
        }
      }
    }

    const mergedBuf = await downloadToPath(
      page,
      "export-merged-xlsx-btn",
      path.join(tmpDownloadDir, "addendum-merged.xlsx"),
    );
    const wbMerged = new ExcelJS.Workbook();
    await wbMerged.xlsx.load(mergedBuf as unknown as ArrayBuffer);
    const ws = wbMerged.getWorksheet("BOQ");
    expect(ws).toBeDefined();
    expect((ws!.getCell("E2").value as { result?: number }).result).toBe(
      c7.expectedAddendumModifiedNewTotal,
    );
    expect((ws!.getCell("E13").value as { result?: number }).result).toBe(
      c7.expectedAddendumAddedTotal,
    );

    // Source immutability check
    const postSha = crypto.createHash("sha256").update(fs.readFileSync(refPath)).digest("hex");
    expect(postSha).toBe(origSha);

    guard.assertClean();
  });
});
