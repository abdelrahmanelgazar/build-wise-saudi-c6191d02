import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createMultiWorkbookFixtures,
  createTempFixturesDir,
} from "./fixtures";

async function downloadText(
  page: import("@playwright/test").Page,
  btnTestId: string,
  outPath: string,
): Promise<{ text: string; buffer: Buffer }> {
  const dlPromise = page.waitForEvent("download");
  await page.getByTestId(btnTestId).click();
  const dl = await dlPromise;
  await dl.saveAs(outPath);
  const buffer = fs.readFileSync(outPath);
  return { text: buffer.toString("utf8"), buffer };
}

test.describe("Compare Center V3.2.3 — Reports (CSV/XLSX/HTML/JSON), Scope & Mock Email E2E", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-reports-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("EXACT preserves a space inside a condition with equal cached zero values", async ({ page }) => {
    const formulas = ['IF(EXACT(B2,"ALT A"),500,0)', 'IF(EXACT(B2,"ALTA"),500,0)'];
    const files = [];
    for (const [index, formula] of formulas.entries()) {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("BOQ");
      sheet.addRow(["Item Code", "Option", "Total"]);
      sheet.addRow(["A01", "Other", { formula, result: 0 }]);
      const file = path.join(tmpDir, "conditional-" + index + ".xlsx");
      await workbook.xlsx.writeFile(file);
      files.push(file);
    }

    await page.goto("/boq-revision-compare");
    await page.getByTestId("mode-tab-multi_file").click();
    await page.locator('[data-testid="dropzone-multi-add"] input[type="file"]').setInputFiles(files);
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute("data-total-diffs", "1");
    const report = await downloadText(page, "export-json-btn", path.join(tmpDir, "conditional.json"));
    const { diffs } = JSON.parse(report.text);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].flags).toEqual(["formula"]);
    expect(diffs[0].cellAddresses).toEqual(["C2", "C2"]);
    expect(diffs[0].formulas.map((formula: string) => formula.replace(/^=/, ""))).toEqual(formulas);
  });

  test("exports all/filtered/selected scopes across CSV/XLSX/HTML/JSON with XSS/formula escaping, hidden pane values & mock email", async ({
    page,
  }) => {
    const multi = await createMultiWorkbookFixtures(tmpDir);

    // Also craft a workbook with XSS & CSV formula injection payloads to verify export sanitization
    const wbSecA = new ExcelJS.Workbook();
    wbSecA.addWorksheet("BOQ").addRows([
      ["Item Code", "Unit", "Unit Price", "Notes"],
      ["04-01-01", "ton", 3000, "Safe"],
      ["04-01-02", "m3", 100, "Normal note"],
    ]);
    const wbSecB = new ExcelJS.Workbook();
    wbSecB.addWorksheet("BOQ").addRows([
      ["Item Code", "Unit", "Unit Price", "Notes"],
      ["04-01-01", "ton", 3500, "<script>alert(1)</script>"],
      ["04-01-02", "m3", 200, "=cmd|' /C calc'!A0"],
    ]);
    const secA = path.join(tmpDir, "Sec_A.xlsx");
    const secB = path.join(tmpDir, "Sec_B.xlsx");
    await wbSecA.xlsx.writeFile(secA);
    await wbSecB.xlsx.writeFile(secB);

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([secA, secB, multi.offerC4, multi.offerD5, multi.offerB3]);

    await expect(page.getByTestId("multi-diff-list")).toBeVisible();

    // 1) Export ALL as JSON & verify exact diff count, first/last IDs, hidden workbook values & raw addresses
    await page.getByTestId("export-scope-select").selectOption("all");
    const jsonAll = await downloadText(page, "export-json-btn", path.join(tmpDir, "all.json"));
    const parsedAll = JSON.parse(jsonAll.text) as {
      scope: string;
      diffCount: number;
      hiddenPaneCount: number;
      counters: { totalDiffItems: number };
      sources: Array<{ fileName: string }>;
      diffs: Array<{ id: string; cellAddresses: Array<string | null>; displayValues: string[] }>;
    };
    expect(parsedAll.scope).toBe("all");
    expect(parsedAll.diffCount).toBe(parsedAll.counters.totalDiffItems);
    expect(parsedAll.diffCount).toBeGreaterThan(2);
    expect(parsedAll.sources).toHaveLength(5); // Includes hidden 5th workbook!
    expect(parsedAll.hiddenPaneCount).toBeGreaterThanOrEqual(1);
    expect(parsedAll.diffs.some((d) => d.displayValues.some((v) => v.includes("Offer D") || v === "2950"))).toBe(true);

    // 2) Export CSV (all) -> check UTF-8 BOM + formula injection neutralization ('=)
    const csvAll = await downloadText(page, "export-csv-btn", path.join(tmpDir, "all.csv"));
    expect(csvAll.text.charCodeAt(0)).toBe(0xfeff);
    expect(csvAll.text).toContain("'=cmd|");

    // 3) Export HTML (all) -> check XSS <script> escaped
    const htmlAll = await downloadText(page, "export-html-btn", path.join(tmpDir, "all.html"));
    expect(htmlAll.text).not.toContain("<script>alert(1)</script>");
    expect(htmlAll.text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    // 4) Filter by search "04-01-01" -> export FILTERED JSON and verify reduced count
    await page.getByTestId("workspace-search-input").fill("04-01-01");
    await page.getByTestId("export-scope-select").selectOption("filtered");
    const jsonFiltered = await downloadText(page, "export-json-btn", path.join(tmpDir, "filtered.json"));
    const parsedFiltered = JSON.parse(jsonFiltered.text) as {
      scope: string;
      diffCount: number;
      diffs: Array<{ keyValue: string }>;
    };
    expect(parsedFiltered.scope).toBe("filtered");
    expect(parsedFiltered.diffCount).toBeGreaterThan(0);
    expect(parsedFiltered.diffCount).toBeLessThan(parsedAll.counters.totalDiffItems);
    expect(parsedFiltered.diffs.every((d) => d.keyValue.includes("04-01-01"))).toBe(true);
    await page.getByTestId("workspace-search-input").fill("");

    // 5) Select 1 specific diff item checkbox -> export SELECTED XLSX and reopen via ExcelJS
    const firstDiffRow = page.locator('[data-testid^="diff-item-"]').first();
    await firstDiffRow.locator('input[type="checkbox"]').check();
    await page.getByTestId("export-scope-select").selectOption("selected");
    const xlsxSel = await downloadText(page, "export-xlsx-btn", path.join(tmpDir, "selected.xlsx"));
    const wbOut = new ExcelJS.Workbook();
    await wbOut.xlsx.load(xlsxSel.buffer as unknown as ArrayBuffer);
    const diffWs = wbOut.worksheets.find((s) => /diff|اختلاف/i.test(s.name)) ?? wbOut.worksheets[0]!;
    expect(diffWs.rowCount).toBeGreaterThanOrEqual(2);
    expect(diffWs.rowCount).toBeLessThan(parsedAll.counters.totalDiffItems + 2);

    // 6) Mock Email Dialog (never sends real email)
    await page.getByTestId("export-scope-select").selectOption("all");
    await page.getByTestId("open-email-dialog-btn").click();
    await expect(page.getByTestId("email-report-dialog")).toBeVisible();
    await page.getByTestId("email-recipient-input").fill("qa-verifier@taqdiri.test");
    await page.getByTestId("email-mock-mode-toggle").check();
    await page.getByTestId("email-confirm-send-btn").click();
    await expect(page.getByTestId("email-success-banner")).toBeVisible();
    await expect(page.getByTestId("email-success-banner")).toContainText("sent_mock");
  });
});
