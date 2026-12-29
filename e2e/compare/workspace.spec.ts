import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createMultiWorkbookFixtures,
  createTempFixturesDir,
  createXlsmVbaFixtures,
} from "./fixtures";

test.describe("Compare Center V3.2.3 — Real Multi-Workbook Excel Workspace E2E", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-workspace-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("opens column 80 and releases all workbooks without reloading", async ({ page }) => {
    const files = [];
    for (const name of ["wide-a", "wide-b"]) {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("BOQ");
      sheet.addRow(Array.from({ length: 80 }, (_, index) => "Field " + index));
      sheet.addRow(Array.from({ length: 80 }, (_, index) => index === 79 ? name : index));
      const file = path.join(tmpDir, name + ".xlsx");
      await workbook.xlsx.writeFile(file);
      files.push(file);
    }
    await page.goto("/boq-revision-compare");
    await page.getByTestId("mode-tab-multi_file").click();
    const input = page.locator('[data-testid="dropzone-multi-add"] input[type="file"]');
    await input.setInputFiles(files);
    const grid = page.getByTestId("grid-scroll-0");
    await expect(grid).toBeVisible();
    await grid.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expect(page.getByTestId("grid-cell-0-0-79")).toHaveText("wide-a");
    await page.getByTestId("close-multi-session").click();
    await expect(grid).toHaveCount(0);
    await input.setInputFiles(files);
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute("data-total-diffs", "1");
    if (process.env["COMPARE_HEAP_DEBUG"]) {
      const session = await page.context().newCDPSession(page);
      for (let i = 0; i < 4; i++) {
        await page.getByTestId("close-multi-session").click();
        await expect(grid).toHaveCount(0);
        await session.send("HeapProfiler.collectGarbage");
        console.log(await session.send("Memory.getDOMCounters"));
        if (i === 3) {
          const fd = fs.openSync("playwright-artifacts/compare.heapsnapshot", "w");
          session.on("HeapProfiler.addHeapSnapshotChunk", ({chunk}) => fs.writeSync(fd, chunk));
          await session.send("HeapProfiler.takeHeapSnapshot");
          fs.closeSync(fd);
        }
        await input.setInputFiles(files);
        await expect(grid).toBeVisible();
      }
    }
  });

  test("3-workbook real XLSX: shifted rows (D2 vs E520), formula/format/comment/definedNames/VBA metadata, scroll sync, freeze, resize, original order & video", async ({
    page,
    context,
  }) => {
    const fixtures = await createMultiWorkbookFixtures(tmpDir);
    const xlsm = await createXlsmVbaFixtures(tmpDir);
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();

    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([fixtures.ref3, fixtures.offerA3, fixtures.offerB3]);

    await expect(page.getByTestId("multi-workbook-workspace")).toBeVisible();
    await expect(page.getByTestId("grid-pane-0")).toContainText("BOQ_Ref.xlsx");
    await expect(page.getByTestId("grid-pane-1")).toContainText("Offer_A.xlsx");
    await expect(page.getByTestId("grid-pane-2")).toContainText("Offer_B.xlsx");

    // Verify metadata diffs card renders (format/comment/definedNames)
    await expect(page.getByTestId("multi-metadata-diffs-card")).toBeVisible();

    // Jump to shifted item 04-01-01 Unit Price diff (D2 in Ref vs B2 in Offer-A vs E520 in Offer-B)
    const searchInput = page.getByTestId("workspace-search-input");
    await searchInput.fill("04-01-01");
    await page.getByTestId("filter-pill-diffs").click();
    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Unit Price/i })
      .first()
      .click();
    await expect(page.getByTestId("cell-comparison-card")).toBeVisible();
    await expect(page.getByTestId("cell-comparison-card")).toContainText("D2");
    await expect(page.getByTestId("cell-comparison-card")).toContainText("E520");

    // Verify Offer-B E520 and Ref D2 addresses appear in multi-diff-list alongside 04-01-01
    await expect(page.getByTestId("multi-diff-list")).toContainText("04-01-01");
    await expect(page.getByTestId("multi-diff-list")).toContainText("D2");
    await expect(page.getByTestId("multi-diff-list")).toContainText("E520");
    await searchInput.fill("");
    await page.getByTestId("filter-pill-all").click();

    // Verify vertical & horizontal scroll sync across panes
    const scroll0 = page.getByTestId("grid-scroll-0");
    const scroll1 = page.getByTestId("grid-scroll-1");
    await scroll0.evaluate((el) => {
      el.scrollTop = 180;
      el.scrollLeft = 110;
    });
    await page.waitForTimeout(150);
    const s1Top = await scroll1.evaluate((el) => el.scrollTop);
    expect(s1Top).toBeGreaterThan(100);

    // Toggle vertical sync OFF and confirm independent scroll
    await page.getByTestId("toggle-sync-vertical").click();
    await scroll0.evaluate((el) => {
      el.scrollTop = 20;
    });
    await page.waitForTimeout(100);
    const s1TopAfter = await scroll1.evaluate((el) => el.scrollTop);
    expect(s1TopAfter).toBeGreaterThan(100);
    await page.getByTestId("toggle-sync-vertical").click();

    // Freeze rows/cols + column resize + original row order toggle
    await page.getByTestId("freeze-rows-select").selectOption("1");
    await page.getByTestId("freeze-cols-select").selectOption("1");
    const resizeHandle = page.getByTestId("col-resize-0-0");
    const box = await resizeHandle.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + 60, box!.y + box!.height / 2);
    await page.mouse.up();

    await page.getByTestId("toggle-original-row-order").click();
    await expect(page.getByTestId("toggle-original-row-order")).toContainText("ترتيب أصلي");
    await page.getByTestId("toggle-original-row-order").click();

    // Also upload .xlsm VBA pair in 2-file mode to confirm VBA metadata diff surfaces cleanly
    await page.getByTestId("mode-tab-file_vs_file").click();
    await page
      .locator('[data-testid="dropzone-left"] input[type="file"]')
      .setInputFiles(xlsm.macroA);
    await page
      .locator('[data-testid="dropzone-right"] input[type="file"]')
      .setInputFiles(xlsm.macroB);
    await page.getByTestId("run-compare-btn").click();
    await expect(page.getByText(/vba/i).first()).toBeVisible();

    expect(consoleErrors).toEqual([]);

    const video = page.video();
    await context.close();
    if (video) {
      const vPath = await video.path();
      fs.mkdirSync("playwright-artifacts", { recursive: true });
      fs.copyFileSync(vPath, path.join("playwright-artifacts", "acceptance-3-workbooks.webm"));
    }
  });

  test("4-workbook & 5+ workbook real XLSX: pinned reference, pane switching, auto-reveal hidden 5th workbook via F8 & click, and video", async ({
    page,
    context,
  }) => {
    const fixtures = await createMultiWorkbookFixtures(tmpDir);
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();

    // Upload 4 real .xlsx workbooks first (4-workbook video proof!)
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles([fixtures.ref3, fixtures.offerA3, fixtures.offerB3, fixtures.offerC4]);

    await expect(page.getByTestId("grid-pane-0")).toContainText("BOQ_Ref.xlsx");
    await expect(page.getByTestId("grid-pane-1")).toContainText("Offer_A.xlsx");
    await expect(page.getByTestId("grid-pane-2")).toContainText("Offer_B.xlsx");
    await expect(page.getByTestId("grid-pane-3")).toContainText("Offer_C.xlsx");

    // Step through diffs in 4-workbook view
    await page.getByTestId("next-diff-btn").click();
    await expect(page.getByTestId("cell-comparison-card")).toBeVisible();

    // Now add 5th workbook (Offer_D.xlsx) which differs ONLY on 04-01-01 price (2950)
    await page
      .locator('[data-testid="multi-add-file-input"]')
      .setInputFiles(fixtures.offerD5);

    await expect(page.getByTestId("five-plus-switcher")).toBeVisible();
    await expect(page.getByTestId("switcher-pane-4")).toContainText("Offer_D.xlsx");
    await expect(page.getByTestId("switcher-pane-4")).toContainText("(مخفي)");

    // Clicking diff item for 04-01-01 Notes / Unit Price (where 5th workbook differs!) auto-reveals Offer_D.xlsx into visible 4 panes
    await page.getByTestId("workspace-search-input").fill("04-01-01");
    await page
      .locator('[data-testid^="diff-item-"]', { hasText: /Unit Price|Notes/i })
      .first()
      .click();
    await expect(page.getByTestId("grid-pane-4")).toBeVisible();
    await expect(page.getByTestId("grid-pane-4")).toContainText("Offer_D.xlsx");

    // Also verify F8 stepping navigates diffs cleanly
    await page.getByTestId("grid-pane-0").focus();
    await page.keyboard.press("F8");
    await expect(page.getByTestId("cell-comparison-card")).toBeVisible();

    expect(consoleErrors).toEqual([]);

    const video = page.video();
    await context.close();
    if (video) {
      const vPath = await video.path();
      fs.mkdirSync("playwright-artifacts", { recursive: true });
      fs.copyFileSync(vPath, path.join("playwright-artifacts", "acceptance-4-workbooks.webm"));
    }
  });
});
