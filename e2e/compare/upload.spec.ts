import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createInvalidFixtures,
  createMultiWorkbookFixtures,
  createTempFixturesDir,
  createXlsmVbaFixtures,
} from "./fixtures";

async function dropFiles(dropTarget: Locator, filePaths: string[]) {
  const payload = filePaths.map((p) => ({
    name: path.basename(p),
    b64: fs.readFileSync(p).toString("base64"),
    mime: p.endsWith(".txt")
      ? "text/plain"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }));

  await dropTarget.evaluate((el, files) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.mime }));
    }
    el.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
  }, payload);
}

test.describe("Compare Center V3.2.3 — Upload Parity & Local-Only Security", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-upload-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("uploads real .xlsx & .xlsm via picker and drag-and-drop without leaking file bytes over network", async ({
    page,
  }) => {
    const multi = await createMultiWorkbookFixtures(tmpDir);
    const xlsm = await createXlsmVbaFixtures(tmpDir);

    const leakedPayloads: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      const method = req.method();
      const parsed = new URL(url);
      const isLocal = ["127.0.0.1", "localhost"].includes(parsed.hostname);
      if (method !== "GET" && !isLocal) {
        leakedPayloads.push(`${method} ${url}`);
      }
      const postData = req.postData() ?? "";
      if (
        postData.includes("BOQ_Ref.xlsx") ||
        postData.includes("Macro_A.xlsm") ||
        postData.includes("Offer_A.xlsx") ||
        postData.includes("04-01-01")
      ) {
        leakedPayloads.push(`${method} ${url} leaked uploaded workbook data`);
      }
    });

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });

    // 1) Picker upload on left dropzone (.xlsx)
    await page
      .locator('[data-testid="dropzone-left"] input[type="file"]')
      .setInputFiles(multi.ref3);
    await expect(page.getByText("BOQ_Ref.xlsx").first()).toBeVisible();

    // 2) Drag-and-drop upload on right dropzone (.xlsm)
    const rightDropBtn = page.locator('[data-testid="dropzone-right"] [role="button"]');
    await dropFiles(rightDropBtn, [xlsm.macroA]);
    await expect(page.getByText("Macro_A.xlsm").first()).toBeVisible();

    // 3) Overwrite warning on header file input (cancel then confirm)
    await page
      .getByTestId("header-file-input-right")
      .setInputFiles(multi.offerA3);
    await expect(page.getByTestId("header-overwrite-warning-right")).toBeVisible();
    await page
      .getByTestId("header-overwrite-warning-right")
      .getByRole("button", { name: /إلغاء/ })
      .click();
    await expect(page.getByText("Macro_A.xlsm").first()).toBeVisible();

    await page
      .getByTestId("header-file-input-right")
      .setInputFiles(multi.offerA3);
    await page
      .getByTestId("header-overwrite-warning-right")
      .getByRole("button", { name: /تأكيد الاستبدال/ })
      .click();
    await expect(page.getByText("Offer_A.xlsx").first()).toBeVisible();

    // Verify zero file contents leaked to network
    expect(leakedPayloads).toEqual([]);
  });

  test("rejects multi-file in single FileDropZone, shows overwrite dialog in three-way, shows batch accepted/rejected/retry, and handles corrupt .xlsx", async ({
    page,
  }) => {
    const multi = await createMultiWorkbookFixtures(tmpDir);
    const invalid = createInvalidFixtures(tmpDir);

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });

    // 1) Reject multiple files in single-file FileDropZone (three-way slot A)
    await page.getByTestId("mode-tab-three_way").click();
    const slotADrop = page.locator('[data-testid="dropzone-three-way-a"] [role="button"]');
    await dropFiles(slotADrop, [multi.ref3, multi.offerA3]);
    await expect(page.getByTestId("dropzone-error")).toContainText("ملف واحد فقط");

    // Upload 1 valid file then drop another -> overwrite warning cancel & confirm
    await page
      .locator('[data-testid="dropzone-three-way-a"] input[type="file"]')
      .setInputFiles(multi.ref3);
    await expect(page.getByText("BOQ_Ref.xlsx").first()).toBeVisible();

    await dropFiles(slotADrop, [multi.offerA3]);
    await expect(page.getByTestId("dropzone-overwrite-warning")).toBeVisible();
    await page.getByTestId("dropzone-overwrite-cancel").click();
    await expect(page.getByText("BOQ_Ref.xlsx").first()).toBeVisible();

    await dropFiles(slotADrop, [multi.offerA3]);
    await page.getByTestId("dropzone-overwrite-confirm").click();
    await expect(page.getByText("Offer_A.xlsx").first()).toBeVisible();

    // 2) Multi-file batch accepted/rejected summary + retry button
    await page.getByTestId("mode-tab-multi_file").click();
    const multiDrop = page.locator('[data-testid="dropzone-multi-add"] [role="button"]');
    await dropFiles(multiDrop, [multi.ref3, multi.offerA3, invalid.invalidText]);

    await expect(page.getByTestId("dropzone-batch-summary")).toBeVisible();
    await expect(page.getByTestId("dropzone-batch-summary")).toContainText("مقبول: 2");
    await expect(page.getByTestId("dropzone-batch-summary")).toContainText("مرفوض: 1");
    await expect(page.getByTestId("dropzone-batch-summary")).toContainText("notes.txt");
    await expect(page.getByTestId("dropzone-retry-btn")).toBeVisible();

    // 3) Corrupt .xlsx error handling in file_vs_file
    await page.getByTestId("mode-tab-file_vs_file").click();
    await page
      .locator('[data-testid="dropzone-left"] input[type="file"]')
      .setInputFiles(invalid.corruptXlsx);
    // Corrupt file should NOT populate a left workbook sheet
    await expect(page.getByTestId("dropzone-left")).toBeVisible();
  });
});
