import path from "node:path";
import ExcelJS from "exceljs";
import { expect, test, type Page } from "@playwright/test";
import { cleanupTempFixturesDir, createTempFixturesDir } from "./fixtures";

const SUFFIX = Date.now().toString(36);
const COMPANY_ALPHA = `E2E-STAGE-E-Co-Alpha-${SUFFIX}`;
const COMPANY_BETA = `E2E-STAGE-E-Co-Beta-${SUFFIX}`;
const CLIENT_ALPHA = `E2E-STAGE-E-Client-Alpha-${SUFFIX}`;
const CLIENT_BETA = `E2E-STAGE-E-Client-Beta-${SUFFIX}`;
const PROJECT_ALPHA = `E2E-STAGE-E-Proj-Alpha-${SUFFIX}`;

async function localQuery(
  page: Page,
  body: Record<string, unknown>,
): Promise<{ data: any; count: number | null; error: { message: string } | null }> {
  return page.evaluate(async (payload) => {
    const res = await fetch("/__taqdiri_local/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Taqdiri-Local": "1",
      },
      body: JSON.stringify(payload),
    });
    return res.json();
  }, body);
}

test.describe("Stage E — Engineer Workflow, Company/Client Isolation & Halala Financial Reconciliation E2E", () => {
  test.skip(
    Boolean(process.env["COMPARE_PREVIEW"]),
    "Local SQLite dev-store isolation spec runs against vite dev only",
  );

  let tmpDir: string;
  const createdIds: {
    companyIds: string[];
    clientIds: string[];
    linkIds: string[];
    projectIds: string[];
  } = {
    companyIds: [],
    clientIds: [],
    linkIds: [],
    projectIds: [],
  };

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-stage-e-");
  });

  test.afterAll(async ({ browser }) => {
    cleanupTempFixturesDir(tmpDir);

    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto("/companies", { waitUntil: "domcontentloaded" });

      // Find any synthetic Stage E records (both tracked and from aborted retries)
      const [projRes, compRes, cliRes] = await Promise.all([
        localQuery(page, {
          table: "projects",
          filters: [],
          orders: [],
          operation: "read",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        }),
        localQuery(page, {
          table: "companies",
          filters: [],
          orders: [],
          operation: "read",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        }),
        localQuery(page, {
          table: "clients",
          filters: [],
          orders: [],
          operation: "read",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        }),
      ]);

      const projectIds = new Set<string>(createdIds.projectIds);
      for (const p of (projRes.data as any[]) ?? []) {
        if (typeof p.name === "string" && p.name.startsWith("E2E-STAGE-E-")) {
          projectIds.add(p.id);
        }
      }
      const companyIds = new Set<string>(createdIds.companyIds);
      for (const c of (compRes.data as any[]) ?? []) {
        if (typeof c.name === "string" && c.name.startsWith("E2E-STAGE-E-")) {
          companyIds.add(c.id);
        }
      }
      const clientIds = new Set<string>(createdIds.clientIds);
      for (const c of (cliRes.data as any[]) ?? []) {
        if (typeof c.name === "string" && c.name.startsWith("E2E-STAGE-E-")) {
          clientIds.add(c.id);
        }
      }

      for (const pid of projectIds) {
        await localQuery(page, {
          table: "projects",
          filters: [["id", pid]],
          orders: [],
          operation: "delete",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        });
      }

      const linksRes = await localQuery(page, {
        table: "company_client_links",
        filters: [],
        orders: [],
        operation: "read",
        values: [],
        conflict: [],
        head: false,
        count: false,
        cardinality: "many",
      });
      const linkIds = new Set<string>(createdIds.linkIds);
      for (const l of (linksRes.data as any[]) ?? []) {
        if (companyIds.has(l.company_id) || clientIds.has(l.client_id)) {
          linkIds.add(l.id);
        }
      }

      for (const lid of linkIds) {
        await localQuery(page, {
          table: "company_client_links",
          filters: [["id", lid]],
          orders: [],
          operation: "delete",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        });
      }
      for (const clid of clientIds) {
        await localQuery(page, {
          table: "clients",
          filters: [["id", clid]],
          orders: [],
          operation: "delete",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        });
      }
      for (const cid of companyIds) {
        await localQuery(page, {
          table: "companies",
          filters: [["id", cid]],
          orders: [],
          operation: "delete",
          values: [],
          conflict: [],
          head: false,
          count: false,
          cardinality: "many",
        });
      }
    } finally {
      await context.close();
    }
  });

  test("enforces company->client->project isolation, navigates sidebar routes cleanly, compares revisions/addendum, and reconciles /financial to 0.01 SAR", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const pageErrors: string[] = [];
    const unexpectedConsoleErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (res) => {
      if (res.status() === 400 && res.url().includes("/__taqdiri_local/query")) {
        let table: unknown = null;
        try {
          table = res.request().postDataJSON()?.table ?? null;
        } catch {
          table = null;
        }
        if (table !== "boq_revisions" && table !== "boq_revision_scopes") {
          unexpectedConsoleErrors.push(
            `Unexpected 400 from /__taqdiri_local/query for table=${String(table)}`,
          );
        }
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        const locUrl = msg.location().url ?? "";
        // Local dev SQLite store does not implement PostgreSQL `boq_revisions` /
        // `boq_revision_scopes` tables, so visiting `/boq-revisions` or
        // `revision_vs_revision` logs a 400 fetch error on `/__taqdiri_local/query`.
        // Any 400 on another URL (or on `/__taqdiri_local/query` for another table,
        // checked in the `response` listener above) is still recorded as a failure.
        const isExpectedLocalQuery400 =
          locUrl.includes("/__taqdiri_local/query") && text.includes("status of 400");
        if (!isExpectedLocalQuery400) {
          unexpectedConsoleErrors.push(text);
        }
      }
    });

    // 1) Start from /dashboard and verify sidebar navigation buttons work cleanly
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    const sidebar = page.locator("aside").first();
    await expect(sidebar).toBeVisible();

    await sidebar.getByRole("button", { name: "العملاء", exact: true }).click();
    await expect(page).toHaveURL(/\/clients/);

    await sidebar.getByRole("button", { name: "المشاريع", exact: true }).click();
    await expect(page).toHaveURL(/\/projects/);

    await sidebar.getByRole("button", { name: "إصدارات المقايسة" }).click();
    await expect(page).toHaveURL(/\/boq-revisions/);

    await sidebar.getByRole("button", { name: "مركز مقارنة الملفات" }).click();
    await expect(page).toHaveURL(/\/boq-revision-compare/);

    await sidebar.getByRole("button", { name: "المراجعة المالية" }).click();
    await expect(page).toHaveURL(/\/financial/);

    // 2) Create two synthetic companies (Alpha & Beta) via /companies UI
    await sidebar.getByRole("button", { name: "الشركات", exact: true }).click();
    await expect(page).toHaveURL(/\/companies/);

    for (const [name, code] of [
      [COMPANY_ALPHA, `E2EA-${SUFFIX.slice(-4)}`],
      [COMPANY_BETA, `E2EB-${SUFFIX.slice(-4)}`],
    ] as const) {
      await page.getByRole("button", { name: "إضافة شركة جديدة" }).first().click();
      const dialog = page.getByRole("dialog", { name: "إضافة شركة جديدة" });
      await expect(dialog).toBeVisible();
      await dialog.locator("#company-form-name").fill(name);
      await dialog.locator("#company-form-code").fill(code);
      await dialog.getByRole("button", { name: "حفظ الشركة" }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      await expect(page.getByText(name).first()).toBeVisible();
    }

    // Track created company IDs for clean teardown
    const companiesRes = await localQuery(page, {
      table: "companies",
      filters: [],
      orders: [],
      operation: "read",
      values: [],
      conflict: [],
      head: false,
      count: false,
      cardinality: "many",
    });
    const compAlpha = (companiesRes.data as any[]).find((c) => c.name === COMPANY_ALPHA);
    const compBeta = (companiesRes.data as any[]).find((c) => c.name === COMPANY_BETA);
    expect(compAlpha?.id).toBeTruthy();
    expect(compBeta?.id).toBeTruthy();
    createdIds.companyIds.push(compAlpha.id, compBeta.id);

    // 3) Create one Client under Alpha and one Client under Beta via /clients UI
    await sidebar.getByRole("button", { name: "العملاء", exact: true }).click();
    await expect(page).toHaveURL(/\/clients/);

    const selectFromOpenPopover = async (searchPlaceholder: string, optionText: string) => {
      const searchBox = page.getByPlaceholder(searchPlaceholder);
      await expect(searchBox).toBeVisible();
      await searchBox.fill(optionText);
      const popover = page.locator('[data-radix-popper-content-wrapper]').filter({ has: searchBox });
      await popover.getByRole("button", { name: new RegExp(optionText) }).first().click();
    };

    const createClientForCompany = async (companyName: string, clientName: string, clientCode: string) => {
      await page.getByRole("button", { name: "عميل جديد" }).first().click();
      const dialog = page.getByRole("dialog", { name: "إضافة عميل أو جهة مالكة جديدة" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("combobox").first().click();
      await selectFromOpenPopover("ابحث عن شركة…", companyName);
      await dialog.getByPlaceholder("MOH-SA").fill(clientCode);
      await dialog.getByPlaceholder(/وزارة الصحة/).fill(clientName);
      await dialog.getByRole("button", { name: "حفظ العميل" }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
    };

    await createClientForCompany(COMPANY_ALPHA, CLIENT_ALPHA, `CA-${SUFFIX.slice(-4)}`);
    await createClientForCompany(COMPANY_BETA, CLIENT_BETA, `CB-${SUFFIX.slice(-4)}`);

    // Track created client & link IDs for clean teardown
    const clientsRes = await localQuery(page, {
      table: "clients",
      filters: [],
      orders: [],
      operation: "read",
      values: [],
      conflict: [],
      head: false,
      count: false,
      cardinality: "many",
    });
    const cliAlpha = (clientsRes.data as any[]).find((c) => c.name === CLIENT_ALPHA);
    const cliBeta = (clientsRes.data as any[]).find((c) => c.name === CLIENT_BETA);
    expect(cliAlpha?.id).toBeTruthy();
    expect(cliBeta?.id).toBeTruthy();
    createdIds.clientIds.push(cliAlpha.id, cliBeta.id);

    const linksRes = await localQuery(page, {
      table: "company_client_links",
      filters: [],
      orders: [],
      operation: "read",
      values: [],
      conflict: [],
      head: false,
      count: false,
      cardinality: "many",
    });
    for (const l of linksRes.data as any[]) {
      if (l.company_id === compAlpha.id || l.company_id === compBeta.id) {
        createdIds.linkIds.push(l.id);
      }
    }

    // 4) Verify CompanySwitcher filters /clients strictly by selected Company
    const companySwitcher = sidebar.getByRole("button", { name: "تبديل الشركة النشطة" });
    await companySwitcher.click();
    await selectFromOpenPopover("ابحث عن شركة…", COMPANY_ALPHA);

    await expect(page).toHaveURL(/\/clients/);
    await expect(page.getByText(CLIENT_ALPHA).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(CLIENT_BETA)).toHaveCount(0);

    await companySwitcher.click();
    await selectFromOpenPopover("ابحث عن شركة…", COMPANY_BETA);

    await expect(page).toHaveURL(/\/clients/);
    await expect(page.getByText(CLIENT_BETA).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(CLIENT_ALPHA)).toHaveCount(0);

    // Reset CompanySwitcher to All Companies before creating Project under Alpha
    await companySwitcher.click();
    await page.locator('[data-radix-popper-content-wrapper]').getByRole("button", { name: "جميع الشركات", exact: true }).click();

    // 5) Navigate to /projects and verify ProjectFormDialog enforces company->client isolation
    await sidebar.getByRole("button", { name: "المشاريع", exact: true }).click();
    await expect(page).toHaveURL(/\/projects/);

    await page.getByRole("button", { name: "مشروع جديد" }).click();
    const projDialog = page.getByRole("dialog", { name: "إضافة مشروع جديد" });
    await expect(projDialog).toBeVisible();

    const comboboxes = projDialog.getByRole("combobox");
    const companyCombo = comboboxes.nth(0);
    const clientCombo = comboboxes.nth(1);

    // Select Company Alpha -> Client dropdown MUST show CLIENT_ALPHA and exclude CLIENT_BETA
    await companyCombo.click();
    await selectFromOpenPopover("ابحث عن شركة…", COMPANY_ALPHA);
    await expect(clientCombo).toContainText(/اختر العميل المرتبط بالشركة/, { timeout: 15_000 });

    await clientCombo.click();
    const clientPopover1 = page.locator('[data-radix-popper-content-wrapper]').filter({ has: page.getByPlaceholder("ابحث عن عميل…") });
    await expect(clientPopover1.getByRole("button", { name: new RegExp(CLIENT_ALPHA) })).toBeVisible({ timeout: 10_000 });
    await expect(clientPopover1.getByRole("button", { name: new RegExp(CLIENT_BETA) })).toHaveCount(0);
    await clientPopover1.getByRole("button", { name: new RegExp(CLIENT_ALPHA) }).first().click();

    // Switch Company to Beta -> Client selection MUST clear, and Client dropdown MUST show CLIENT_BETA and exclude CLIENT_ALPHA
    await companyCombo.click();
    await selectFromOpenPopover("ابحث عن شركة…", COMPANY_BETA);
    await expect(clientCombo).toContainText(/اختر العميل المرتبط بالشركة/, { timeout: 15_000 });

    await clientCombo.click();
    const clientPopover2 = page.locator('[data-radix-popper-content-wrapper]').filter({ has: page.getByPlaceholder("ابحث عن عميل…") });
    await expect(clientPopover2.getByRole("button", { name: new RegExp(CLIENT_BETA) })).toBeVisible({ timeout: 10_000 });
    await expect(clientPopover2.getByRole("button", { name: new RegExp(CLIENT_ALPHA) })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Switch back to Company Alpha, pick CLIENT_ALPHA, and create PROJECT_ALPHA
    await companyCombo.click();
    await selectFromOpenPopover("ابحث عن شركة…", COMPANY_ALPHA);
    await expect(clientCombo).toContainText(/اختر العميل المرتبط بالشركة/, { timeout: 15_000 });

    await clientCombo.click();
    await selectFromOpenPopover("ابحث عن عميل…", CLIENT_ALPHA);

    await projDialog.getByPlaceholder(/إنشاء مستشفى عام/).fill(PROJECT_ALPHA);
    await projDialog.getByRole("button", { name: "حفظ المشروع" }).click();
    await expect(projDialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText(PROJECT_ALPHA).first()).toBeVisible();

    const projectsRes = await localQuery(page, {
      table: "projects",
      filters: [],
      orders: [],
      operation: "read",
      values: [],
      conflict: [],
      head: false,
      count: false,
      cardinality: "many",
    });
    const projAlpha = (projectsRes.data as any[]).find((p) => p.name === PROJECT_ALPHA);
    expect(projAlpha?.id).toBeTruthy();
    expect(projAlpha.company_id).toBe(compAlpha.id);
    expect(projAlpha.client_id).toBe(cliAlpha.id);
    createdIds.projectIds.push(projAlpha.id);

    // 6) Add BOQ item in /boq with halala-exact totals:
    //    qty = 3.7035, material_cost = 100 -> Direct = 370.35 SAR, Selling (pre-VAT) = 370.35 SAR,
    //    VAT 15% = 55.55 SAR (roundTo(370.35 * 0.15, 2)), Grand Total = 425.90 SAR.
    await sidebar.getByRole("button", { name: "جدول الكميات" }).click();
    await expect(page).toHaveURL(/\/boq/);

    await page.getByRole("button", { name: "بند جديد" }).click();
    const boqDialog = page.getByRole("dialog", { name: "إضافة بند" });
    await expect(boqDialog).toBeVisible();
    await boqDialog.getByPlaceholder("01.05").fill("03.01");
    await boqDialog.locator("input[required]").fill("خرسانة مسلحة E2E");
    await boqDialog.getByPlaceholder("م³").fill("م³");

    // FormulaInputs inside NewBoqDialog: Quantity, Material, Labor, Equipment
    const formulaInputs = boqDialog.locator('input[dir="ltr"]');
    await formulaInputs.nth(0).click();
    await formulaInputs.nth(0).fill("3.7035");
    await formulaInputs.nth(0).press("Enter");

    await formulaInputs.nth(1).click();
    await formulaInputs.nth(1).fill("100");
    await formulaInputs.nth(1).press("Enter");

    await boqDialog.getByRole("button", { name: "حفظ" }).click();
    await expect(boqDialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText("370.35").first()).toBeVisible();

    // 7) Verify /financial matches down to the halala (0.01 SAR): 370.35 / 55.55 / 425.90
    await sidebar.getByRole("button", { name: "المراجعة المالية" }).click();
    await expect(page).toHaveURL(/\/financial/);
    await expect(page.getByText("370.35 ر.س").first()).toBeVisible();
    await expect(page.getByText("55.55 ر.س").first()).toBeVisible();
    await expect(page.getByText("425.90 ر.س").first()).toBeVisible();

    // 8) Check /boq-revisions and /boq-revision-compare:
    //    Verify /boq-revisions handles local dev without pageerror, and verify Compare Center
    //    reconciles REV 0 baseline vs REV 1 addendum down to 0.01 SAR.
    await sidebar.getByRole("button", { name: "إصدارات المقايسة" }).click();
    await expect(page).toHaveURL(/\/boq-revisions/);
    await expect(page.getByText("سجل إصدارات المقايسة")).toBeVisible();

    const rev0Path = path.join(tmpDir, "REV0_Baseline.xlsx");
    const rev1Path = path.join(tmpDir, "REV1_Addendum.xlsx");
    {
      const wb0 = new ExcelJS.Workbook();
      const ws0 = wb0.addWorksheet("BOQ");
      ws0.addRow(["رقم البند", "بيان الأعمال", "الوحدة", "الكمية", "سعر الوحدة", "الإجمالي"]);
      ws0.addRow(["03.01", "خرسانة مسلحة E2E", "م³", 3.7035, 100, 370.35]);
      await wb0.xlsx.writeFile(rev0Path);

      const wb1 = new ExcelJS.Workbook();
      const ws1 = wb1.addWorksheet("BOQ");
      ws1.addRow(["رقم البند", "بيان الأعمال", "الوحدة", "الكمية", "سعر الوحدة", "الإجمالي"]);
      ws1.addRow(["03.01", "خرسانة مسلحة E2E", "م³", 4.5, 102.5, 461.25]);
      ws1.addRow(["03.02", "ملحق عزل E2E", "م²", 2, 50.25, 100.5]);
      await wb1.xlsx.writeFile(rev1Path);
    }

    await sidebar.getByRole("button", { name: "مركز مقارنة الملفات" }).click();
    await expect(page).toHaveURL(/\/boq-revision-compare/);

    // Verify revision_vs_revision tab mounts cleanly
    await page.getByTestId("mode-tab-revision_vs_revision").click();
    await expect(page.getByRole("button", { name: "تحميل الإصدارين للمقارنة" })).toBeVisible();

    // Run baseline vs addendum comparison in project_vs_file mode with halala precision
    await page.getByTestId("mode-tab-project_vs_file").click();
    await page.locator('[data-testid="dropzone-left"] input[type="file"]').setInputFiles(rev0Path);
    await page.locator('[data-testid="dropzone-right"] input[type="file"]').setInputFiles(rev1Path);
    await page.getByTestId("run-compare-btn").click();

    await expect(page.getByText("370.35 ر.س").first()).toBeVisible();
    await expect(page.getByText("561.75 ر.س").first()).toBeVisible();
    await expect(page.getByText("79.65 ر.س").first()).toBeVisible();
    await expect(page.getByText("11.25 ر.س").first()).toBeVisible();
    await expect(page.getByText("191.40 ر.س").first()).toBeVisible();
    await expect(page.getByText("متوازن حتى الهللة")).toBeVisible();

    // 9) Add a second item in /boq (qty = 2.01, unit = 50 -> 100.50) and confirm /financial
    //    updates to exact halala: 470.85 pre-VAT, 70.63 VAT (15% of 470.85 = 70.6275), 541.48 gross
    await sidebar.getByRole("button", { name: "جدول الكميات" }).click();
    await expect(page).toHaveURL(/\/boq/);

    await page.getByRole("button", { name: "بند جديد" }).click();
    const boqDialog2 = page.getByRole("dialog", { name: "إضافة بند" });
    await expect(boqDialog2).toBeVisible();
    await boqDialog2.getByPlaceholder("01.05").fill("03.02");
    await boqDialog2.locator("input[required]").fill("ملحق عزل E2E");
    await boqDialog2.getByPlaceholder("م³").fill("م²");

    const formulaInputs2 = boqDialog2.locator('input[dir="ltr"]');
    await formulaInputs2.nth(0).click();
    await formulaInputs2.nth(0).fill("2.01");
    await formulaInputs2.nth(0).press("Enter");

    await formulaInputs2.nth(1).click();
    await formulaInputs2.nth(1).fill("50");
    await formulaInputs2.nth(1).press("Enter");

    await boqDialog2.getByRole("button", { name: "حفظ" }).click();
    await expect(boqDialog2).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText("470.85").first()).toBeVisible();

    await sidebar.getByRole("button", { name: "المراجعة المالية" }).click();
    await expect(page).toHaveURL(/\/financial/);
    await expect(page.getByText("470.85 ر.س").first()).toBeVisible();
    await expect(page.getByText("70.63 ر.س").first()).toBeVisible();
    await expect(page.getByText("541.48 ر.س").first()).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(unexpectedConsoleErrors).toEqual([]);
  });
});
