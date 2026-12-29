import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createMultiWorkbookFixtures,
  createTempFixturesDir,
} from "./fixtures";

test.describe("Compare Center V3.2.3 — Column Mapping, Unit Integrity & Composite Keys", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-mapping-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("reordered identical columns (Code|Unit|Price vs Code|Price|Unit) yield 0 false diffs and support independent mapping dialog", async ({
    page,
  }) => {
    const fixtures = await createMultiWorkbookFixtures(tmpDir);
    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();

    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([fixtures.reorderedIdenticalA, fixtures.reorderedIdenticalB]);

    await expect(page.getByTestId("multi-workbook-workspace")).toBeVisible();
    await expect(page.getByTestId("shown-total-counter")).toContainText("0 / 0 فرق");

    // Open Column Mapping Dialog on Pane 1 and confirm explicit mapping + currency
    await page.getByTestId("open-mapping-btn-1").click();
    await expect(page.getByTestId("column-mapping-dialog")).toBeVisible();
    await page.getByTestId("mapping-field-unit_price").selectOption("1");
    await page.getByTestId("mapping-field-unit").selectOption("2");
    await page.getByTestId("mapping-currency").selectOption("SAR");
    await page.getByTestId("mapping-save-btn").click();
    await expect(page.getByTestId("column-mapping-dialog")).toBeHidden();
    await expect(page.getByTestId("shown-total-counter")).toContainText("0 / 0 فرق");
  });

  test("unit conversion ranks 3000 SAR/ton lower than 4 SAR/kg (4000/ton), and blocks incompatible units (m2 vs ton)", async ({
    page,
  }) => {
    const fixtures = await createMultiWorkbookFixtures(tmpDir);
    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();

    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([fixtures.ref3, fixtures.offerA3]);

    // Select 04-01-01 Unit Price diff
    await page.getByTestId("workspace-search-input").fill("04-01-01");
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

    // Now add incompatible unit workbook (m2 vs ton) -> rankingBlockedBanner must appear!
    await page
      .locator('[data-testid="multi-add-file-input"]')
      .setInputFiles(fixtures.incompatibleUnitOffer);
    await page.getByTestId("next-diff-btn").click();
    await expect(page.getByTestId("ranking-blocked-banner")).toBeVisible();
  });

  test("composite multi-key (Section + Item Code) prevents false merge across sections (+500 SAR in Section 01 only)", async ({
    page,
  }) => {
    const wb1 = new ExcelJS.Workbook();
    wb1.addWorksheet("BOQ").addRows([
      ["Section", "Item Code", "Description", "Unit", "Quantity", "Unit Price", "Total"],
      ["01", "100", "Concrete Sec 1", "m3", 10, 200, 2000],
      ["02", "100", "Concrete Sec 2", "m3", 10, 200, 2000],
    ]);
    const wb2 = new ExcelJS.Workbook();
    wb2.addWorksheet("BOQ").addRows([
      ["Section", "Item Code", "Description", "Unit", "Quantity", "Unit Price", "Total"],
      ["01", "100", "Concrete Sec 1", "m3", 10, 250, 2500],
      ["02", "100", "Concrete Sec 2", "m3", 10, 200, 2000],
    ]);

    const f1 = path.join(tmpDir, "Comp_A.xlsx");
    const f2 = path.join(tmpDir, "Comp_B.xlsx");
    await wb1.xlsx.writeFile(f1);
    await wb2.xlsx.writeFile(f2);

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([f1, f2]);

    // Map composite key (section + item_code) in both panes via mapping dialog
    for (const idx of [0, 1]) {
      await page.getByTestId(`open-mapping-btn-${idx}`).click();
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
    }

    // Wait for composite alignment: Section 01 + Item 100 modified (+500), Section 02 + Item 100 identical, 0 ambiguous!
    await expect(page.getByTestId("filter-pill-ambiguous")).toContainText("(0)");
    await expect(page.getByTestId("multi-diff-list")).toContainText(/01 \| 100|100 \| 01/);
    await expect(page.getByTestId("multi-diff-list")).not.toContainText(/02 \| 100|100 \| 02/);
  });
});
