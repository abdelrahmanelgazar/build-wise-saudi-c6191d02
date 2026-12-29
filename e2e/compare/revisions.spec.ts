import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createTempFixturesDir,
} from "./fixtures";

test.describe("Compare Center V3.2.3 — Revisions, Project vs File & Three-Way Parity E2E", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-revisions-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("exercises three-way conflict detection, project_vs_file upload parity, and offline revision_vs_revision safety", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const mkFile = async (name: string, rate001: number, extraRow?: [string, string, string, number, number]) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("BOQ");
      ws.addRow(["Item Code", "Description", "Unit", "Quantity", "Unit Price"]);
      ws.addRow(["001", "Concrete C35", "m3", 10, rate001]);
      if (extraRow) ws.addRow(extraRow);
      const outPath = path.join(tmpDir, name);
      await wb.xlsx.writeFile(outPath);
      return outPath;
    };

    const fBase = await mkFile("Rev_Base.xlsx", 250);
    const fCompany = await mkFile("Rev_Company.xlsx", 265);
    const fOwner = await mkFile("Rev_Owner.xlsx", 280, ["002", "Waterproofing", "m2", 50, 45]);

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });

    // 1) Three-way conflict detection with real XLSX uploads
    await page.getByTestId("mode-tab-three_way").click();
    await page
      .locator('[data-testid="dropzone-three-way-a"] input[type="file"]')
      .setInputFiles(fBase);
    await page
      .locator('[data-testid="dropzone-three-way-b"] input[type="file"]')
      .setInputFiles(fCompany);
    await page
      .locator('[data-testid="dropzone-three-way-c"] input[type="file"]')
      .setInputFiles(fOwner);

    await expect(page.getByText("001").first()).toBeVisible();
    await expect(page.getByText("002").first()).toBeVisible();
    await expect(page.getByText("265").first()).toBeVisible();
    await expect(page.getByText("280").first()).toBeVisible();

    // 2) Project vs File mode parity check (clean file-vs-file comparison + merge decisions)
    await page.getByTestId("mode-tab-project_vs_file").click();
    await page
      .locator('[data-testid="dropzone-left"] input[type="file"]')
      .setInputFiles(fBase);
    await page
      .locator('[data-testid="dropzone-right"] input[type="file"]')
      .setInputFiles(fOwner);
    await page.getByTestId("run-compare-btn").click();
    await expect(page.getByTestId("excel-workspace")).toBeVisible();

    // 3) Revision vs Revision offline handling (no active Supabase project/session -> graceful UI, no crash)
    await page.getByTestId("mode-tab-revision_vs_revision").click();
    await expect(page.getByRole("button", { name: "تحميل الإصدارين للمقارنة" })).toBeVisible();
    // Clicking without selected revisions shows validation gracefully and keeps page responsive
    await page.getByRole("button", { name: "تحميل الإصدارين للمقارنة" }).click();
    await expect(page.getByTestId("compare-mode-switcher")).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
