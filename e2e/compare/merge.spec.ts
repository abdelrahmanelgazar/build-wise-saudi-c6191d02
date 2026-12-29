import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createMergeFixtures,
  createTempFixturesDir,
} from "./fixtures";

async function readDownloadBuffer(download: import("@playwright/test").Download, outPath: string): Promise<Buffer> {
  await download.saveAs(outPath);
  return fs.readFileSync(outPath);
}

test.describe("Compare Center V3.2.3 — Binary Merge & Safety Gate E2E", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-merge-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("accepts added/modified rows & deletes in ExcelWorkspace, downloads merged .xlsx, verifies formulas/totals & source immutability", async ({
    page,
  }) => {
    const fixtures = await createMergeFixtures(tmpDir);
    const origLeftBytes = fs.readFileSync(fixtures.left);
    const origLeftSha = crypto.createHash("sha256").update(origLeftBytes).digest("hex");

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page
      .locator('[data-testid="dropzone-left"] input[type="file"]')
      .setInputFiles(fixtures.left);
    await page
      .locator('[data-testid="dropzone-right"] input[type="file"]')
      .setInputFiles(fixtures.right);

    // Select Item Code (col 1) as KEY on reordered FILE 2
    await page
      .locator("select")
      .filter({ has: page.locator("option", { hasText: /KEY:\s*Item Code/i }) })
      .last()
      .selectOption("1");

    await page.getByTestId("run-compare-btn").click();
    await expect(page.getByTestId("excel-workspace")).toBeVisible();

    // Accept the 001 deletion, 004 formula edit, and 005/006 additions (do NOT delete the Total row!)
    const diffTable = page.getByTestId("excel-workspace").locator("table").last();
    for (const rowText of ["001", "004", "005", "006"]) {
      const row = diffTable.locator("tbody tr", { hasText: rowText }).first();
      await row.getByRole("button", { name: /نقل/ }).click();
    }

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export-merged-xlsx-btn").click();
    const download = await downloadPromise;
    const mergedPath = path.join(tmpDir, "merged-out.xlsx");
    const mergedBuf = await readDownloadBuffer(download, mergedPath);

    // Re-open downloaded XLSX with ExcelJS and verify recalculated formulas & totals
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(mergedBuf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("BOQ")!;
    expect(ws).toBeDefined();

    // 002 (1,000), 003 (3,000), 004 (5*300=1,500), 005 (25*100=2,500), 006 (10*100=1,000) => Total = 9,000
    expect((ws.getCell("E2").value as { result?: number }).result).toBe(1000);
    expect((ws.getCell("E3").value as { result?: number }).result).toBe(3000);
    expect((ws.getCell("E4").value as { formula: string; result?: number }).formula).toBe("C4*D6");
    expect((ws.getCell("E4").value as { result?: number }).result).toBe(1500);
    expect((ws.getCell("E5").value as { formula: string; result?: number }).formula).toBe("C5*D5");
    expect((ws.getCell("E5").value as { result?: number }).result).toBe(2500);
    expect((ws.getCell("E6").value as { formula: string; result?: number }).formula).toBe("C6*D5");
    expect((ws.getCell("E6").value as { result?: number }).result).toBe(1000);
    expect((ws.getCell("E7").value as { formula: string; result?: number }).formula).toBe("SUM(E2:E6)");
    expect((ws.getCell("E7").value as { result?: number }).result).toBe(9000);

    // Original source file untouched
    const postLeftSha = crypto.createHash("sha256").update(fs.readFileSync(fixtures.left)).digest("hex");
    expect(postLeftSha).toBe(origLeftSha);
  });

  test("strict MergeSafetyGate blocks unsafe unresolved workbook export while fallback diff report export succeeds", async ({
    page,
  }) => {
    const fixtures = await createMergeFixtures(tmpDir);

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page
      .locator('[data-testid="dropzone-left"] input[type="file"]')
      .setInputFiles(fixtures.unsafeUnresolved);
    await page
      .locator('[data-testid="dropzone-right"] input[type="file"]')
      .setInputFiles(fixtures.unsafeUnresolved);

    await page.getByTestId("run-compare-btn").click();
    await expect(page.getByTestId("excel-workspace")).toBeVisible();

    await page.getByTestId("export-merged-xlsx-btn").click();
    const banner = page.getByTestId("merge-safety-gate-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("UNRESOLVED_FORMULA");

    // Fallback diff report button remains available and exports a valid XLSX report
    const fallbackDownloadPromise = page.waitForEvent("download");
    await page.getByTestId("merge-gate-fallback-report-btn").click();
    const fallbackDownload = await fallbackDownloadPromise;
    expect(fallbackDownload.suggestedFilename()).toMatch(/\.xlsx$/i);
  });
});
