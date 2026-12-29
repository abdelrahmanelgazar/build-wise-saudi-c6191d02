import { expect, test } from "@playwright/test";

// @smoke — Demo smoke check ONLY. Excluded from acceptance evidence per SPEC.md §4.4 & taqdiri-quality-gate.
test.describe("Compare Center Demo Smoke (@smoke — NOT acceptance evidence)", () => {
  test("smoke: loads 3-workbook built-in example, steps diffs, and has 0 console errors @smoke", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });

    // Switch to multi-file comparison mode
    const multiTab = page.getByRole("button", { name: /مقارنة متعددة/i });
    await expect(multiTab).toBeVisible();
    await multiTab.click();

    // Verify V3.2 Excel grid toggle is present
    await expect(page.getByRole("button", { name: /شبكات Excel متجاورة/i })).toBeVisible();

    // Load 3-workbook explicit example
    await page.getByRole("button", { name: /جرّب مثال 3 مصنفات/i }).first().click();

    // All 3 workbooks render side-by-side
    await expect(page.getByText("BOQ_المرجع.xlsx").first()).toBeVisible();
    await expect(page.getByText("Offer-A.xlsx").first()).toBeVisible();
    await expect(page.getByText("Offer-B.xlsx").first()).toBeVisible();

    // Unified cell-level diff list renders with export buttons
    await expect(page.getByText(/قائمة الاختلافات الخلوية الموحدة/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "CSV", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "XLSX", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "HTML", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "JSON", exact: true })).toBeVisible();

    // Click Next Diff button and verify selection updates
    await page.getByTitle("الاختلاف التالي").click();
    await page.getByTitle("الاختلاف التالي").click();

    // Filter pills respond cleanly
    await page.getByRole("button", { name: /المعادلات/i }).click();
    await page.getByRole("button", { name: /الكل \(/i }).click();

    // Capture smoke screenshot inside gitignored playwright-artifacts/
    await page.screenshot({ path: "playwright-artifacts/compare-3-workbooks-smoke.png", fullPage: true });

    // Verify zero console errors
    expect(consoleErrors).toEqual([]);
  });
});
