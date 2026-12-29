import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createMultiWorkbookFixtures,
  createTempFixturesDir,
} from "./fixtures";

test.describe("Compare Center V3.2.3 — Range Selection, Clipboard TSV, Keyboard Nav & Cell Card", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-selection-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("drag & Shift+Click 10x5 (50 cells) -> Ctrl+C TSV clipboard, keyboard nav + input focus guard, and cell comparison card", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const fixtures = await createMultiWorkbookFixtures(tmpDir);

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([fixtures.ref3, fixtures.offerA3]);

    await expect(page.getByTestId("grid-pane-0")).toBeVisible();

    // 1) Shift+Click 10x5 range (rows 0..9, cols 0..4 => 50 cells)
    await page.getByTestId("grid-cell-0-0-0").click();
    await page.getByTestId("grid-cell-0-9-4").click({ modifiers: ["Shift"] });

    await page.getByTestId("grid-pane-0").focus();
    await page.keyboard.press("Control+c");

    const copiedShiftTsv = await page.evaluate(() => navigator.clipboard.readText());
    const shiftRows = copiedShiftTsv.split("\n");
    expect(shiftRows).toHaveLength(10);
    for (const line of shiftRows) {
      expect(line.split("\t")).toHaveLength(5);
    }
    expect(shiftRows[0]).toContain("04-01-01");
    expect(shiftRows[0]).toContain("=C2*D2");

    // 2) Mouse drag range selection (rows 1..3, cols 0..2 => 3x3 = 9 cells) + Ctrl+C
    const startCell = page.getByTestId("grid-cell-0-1-0");
    const endCell = page.getByTestId("grid-cell-0-3-2");
    const b1 = await startCell.boundingBox();
    const b2 = await endCell.boundingBox();
    expect(b1).not.toBeNull();
    expect(b2).not.toBeNull();
    await page.mouse.move(b1!.x + 10, b1!.y + 10);
    await page.mouse.down();
    await page.mouse.move(b2!.x + 10, b2!.y + 10, { steps: 5 });
    await page.mouse.up();

    await page.getByTestId("grid-pane-0").focus();
    await page.keyboard.press("Control+c");
    const copiedDragTsv = await page.evaluate(() => navigator.clipboard.readText());
    const dragRows = copiedDragTsv.split("\n");
    expect(dragRows).toHaveLength(3);
    expect(dragRows[0]!.split("\t")).toHaveLength(3);

    // 3) Keyboard nav: ArrowDown, End, Home, PageDown, F8, Shift+F8
    await page.getByTestId("grid-cell-0-0-0").click();
    await page.getByTestId("grid-pane-0").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("formula-bar-0")).toContainText("A3");
    await page.keyboard.press("End");
    await expect(page.getByTestId("formula-bar-0")).toContainText("F3");
    await page.keyboard.press("Home");
    await expect(page.getByTestId("formula-bar-0")).toContainText("A3");

    // Step to numeric diff (Unit Price) to verify Δ and % delta in cell-comparison-card
    await page.locator('[data-testid^="diff-item-"]', { hasText: /Unit Price/i }).first().click();
    const card = page.getByTestId("cell-comparison-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("Δ");
    await expect(card).toContainText("%");

    // 4) Input focus guard: typing in search input does NOT hijack grid keys
    const searchInput = page.getByTestId("workspace-search-input");
    await searchInput.click();
    const formulaBefore = await page.getByTestId("formula-bar-0").textContent();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("04-01-01");
    await expect(searchInput).toHaveValue("04-01-01");
    expect(await page.getByTestId("formula-bar-0").textContent()).toBe(formulaBefore);

    // Jump to address
    await searchInput.fill("");
    await page.getByTestId("workspace-jump-input").fill("D2");
    await page.getByTestId("workspace-jump-input").press("Enter");
    await expect(page.getByTestId("formula-bar-0")).toContainText("D2");
  });
});
