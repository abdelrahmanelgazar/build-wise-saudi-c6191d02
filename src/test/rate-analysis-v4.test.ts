import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  computeDirectUnitCost,
  computeMaterialSplitCosts,
  computePricingPhase2,
  roundTo,
} from "@/lib/estimation-calc";
import {
  WALL_REFERENCE_FIXTURE,
  computeCostControlVariance,
  computeLoadedResourceConsumption,
  evaluateParameterFormula,
  findParameterDependents,
  listCostControlMeasurements,
  normalizeImportedResourceQuantity,
  previewParameterImpact,
  recordCostControlMeasurement,
  saveProjectAnalysisRevision,
} from "@/lib/rate-analysis-engine";
import { decimalRoundHalfAway, decimalRoundUpInt, toScaledDecimal } from "@/lib/decimal-math";
import { previewUomConversion, resolveCanonicalUom } from "@/lib/uom-registry";
import { buildPriceAnalysisExportRows, buildStructuredRateBuildUpWorkbook } from "@/lib/pa-export";
import { buildDualModeOwnerWorkbook, verifyNoInternalLeakage } from "@/lib/excel-roundtrip";
import { executeUnifiedSearch } from "@/lib/unified-search";
import { parseExternalAnalysisWorkbook } from "@/lib/pa-import-engine";

describe("RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN Acceptance Suite", () => {
  it("1. Wall Calibration Fixture: verifies SHA-256 and exact 6-markup cascaded vs additive_v2 math", () => {
    expect(WALL_REFERENCE_FIXTURE.sha256).toBe(
      "ea1f822b8cfb453a96d8771034b19f886b22bf22ce04126d3923beeb6333f11d",
    );

    const cascaded = computePricingPhase2({
      directUnitCost: WALL_REFERENCE_FIXTURE.directUnitCostF87,
      quantity: 1,
      markups: {
        ...WALL_REFERENCE_FIXTURE.markups,
        pricing_policy: "cascaded_sheet_v1",
        round_up_rate: false,
      },
    });
    expect(cascaded.rawUnitSellingPrice).toBeCloseTo(WALL_REFERENCE_FIXTURE.expectedCascadedSheetSellingF99, 6);
    expect(cascaded.approvedUnitRate).toBe(WALL_REFERENCE_FIXTURE.expectedCascadedSheetDisplay);

    const additive = computePricingPhase2({
      directUnitCost: WALL_REFERENCE_FIXTURE.directUnitCostF87,
      quantity: 1,
      markups: {
        ...WALL_REFERENCE_FIXTURE.markups,
        pricing_policy: "additive_v2",
        round_up_rate: true,
      },
    });
    expect(additive.rawUnitSellingPrice).toBeCloseTo(WALL_REFERENCE_FIXTURE.expectedTaqdiriAdditiveRaw, 6);
    expect(additive.approvedUnitRate).toBe(WALL_REFERENCE_FIXTURE.expectedTaqdiriApprovedRate);
  });

  it("2. Restricted Formula Evaluator: supports IF/MIN/MAX/ROUND/ROUNDUP/SUM, detects cycles/div0/missing/dependents", () => {
    const params = {
      thickness: { name: "thickness", value: 0.3, unit: "m" },
      waste: { name: "waste", value: 0, unit: "%" },
      cycA: { name: "cycA", value: null, unit: "m", formula: "cycB + 1" },
      cycB: { name: "cycB", value: null, unit: "m", formula: "cycA + 1" },
    };

    expect(evaluateParameterFormula("IF(thickness >= 0.25, thickness * 1.05, 0.20)", params)).toBeCloseTo(0.315, 6);
    expect(evaluateParameterFormula("ROUNDUP(SUM(1, 2, waste) / 2, 0)", params)).toBe(2);
    expect(evaluateParameterFormula("waste", params)).toBe(0); // explicit 0 allowed

    expect(() => evaluateParameterFormula("cycA", params)).toThrow("CIRCULAR_DEPENDENCY");
    expect(() => evaluateParameterFormula("10 / waste", params)).toThrow("DIVISION_BY_ZERO");
    expect(() => evaluateParameterFormula("missing_p * 2", params)).toThrow("MISSING_PARAMETER");

    const deps = findParameterDependents("thickness", [
      { id: "r1", description_ar: "خرسانة", formula_expression: "thickness * 1.05" },
      { id: "r2", description_ar: "عمالة", formula_expression: "1 / 20" },
    ]);
    expect(deps.length).toBe(1);
    expect(deps[0]!.id).toBe("r1");
  });

  it("3. Flexible External Excel Importer: reads header at row 34 with `Rate (SAR)`, handles batch basis & single-waste", async () => {
    const aoa: unknown[][] = [];
    for (let i = 0; i < 33; i++) {
      aoa.push(i === 2 ? ["Wall Thickness", 0.3, "m"] : ["Metadata", `Row ${i + 1}`]);
    }
    // Row 34 (0-based index 33): `Rate (SAR)` header
    aoa.push(["Task", "Description", "UOM", "QTY", "Rate (SAR)", "Amount"]);
    aoa.push(["MA-01", "Ready Mix Concrete C35", "m3", 12, 250, 3000]);
    aoa.push(["MP-01", "Concrete Crew", "hr", 10, 40, 400]);
    aoa.push(["", "Total Direct Cost", "", "", "", 3400]);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, "Wall_Analysis");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);

    // Batch 10 m2 -> 12 / 10 = 1.2 m3/unit, net with 5% waste applied once
    const previewNet = await parseExternalAnalysisWorkbook({
      bytes,
      fileName: "wall_row34.xlsx",
      sourceBasis: "batch_total",
      itemBaseQty: 10,
      includesWaste: false,
    });
    expect(previewNet.headerRowIndex).toBe(33);
    expect(previewNet.items.length).toBe(2);
    expect(previewNet.excludedSubtotals.length).toBe(1);
    expect(previewNet.items[0]!.normalizedQuantity).toBe(1.2);
    expect(previewNet.parameters.some((p) => p.name === "Wall_Thickness" && p.value === 0.3)).toBe(true);

    // Test single-waste guard: if includesWaste = true, wastePct stays 0; if false with 5%, wastePct stays 5
    const netWaste = normalizeImportedResourceQuantity({
      rawQty: 12,
      sourceBasis: "batch_total",
      itemBaseQty: 10,
      includesWaste: false,
      wastePct: 5,
    });
    expect(netWaste).toEqual({ normalizedNetQty: 1.2, effectiveWastePct: 5 });

    const inclWaste = normalizeImportedResourceQuantity({
      rawQty: 12,
      sourceBasis: "batch_total",
      itemBaseQty: 10,
      includesWaste: true,
      wastePct: 5,
    });
    expect(inclWaste).toEqual({ normalizedNetQty: 1.2, effectiveWastePct: 0 });
  });

  it("4. Structured Rate Build-Up & Dual-Mode Owner BOQ Delivery (zero leakage in owner_only, collapsed outline in appendix)", () => {
    const { workbook: libWb } = buildStructuredRateBuildUpWorkbook(
      { item_no: "03-10", description_ar: "حائط خرساني", description_en: null, unit: "م³", quantity: 10, manual_unit_price: null },
      [{ resource_type: "material", description_ar: "خرسانة", unit: "م³", quantity: 1.05, waste_pct: 5, unit_price: 250 } as any],
      { profit_pct: 20 } as any,
      "ar",
      { audience: "library_direct_only" },
    );
    expect(libWb.SheetNames).toEqual(["Rate Build-Up", "Crew_Productivity_Audit"]);
    const libText = JSON.stringify(XLSX.utils.sheet_to_json(libWb.Sheets["Rate Build-Up"]!, { header: 1 }));
    expect(libText).not.toContain("الربح");

    // Dual-Mode Owner BOQ
    const origWb = XLSX.utils.book_new();
    const wsOwner = XLSX.utils.aoa_to_sheet([
      ["رقم البند", "التوصيف", "الكمية", "السعر", "الإجمالي"],
      ["03-10", "حائط خرساني", 10, null, { f: "C2*D2", t: "n", v: 0 }],
    ]);
    XLSX.utils.book_append_sheet(origWb, wsOwner, "BOQ_Owner");
    const origB64 = XLSX.write(origWb, { type: "base64", bookType: "xlsx" });

    const rows = [
      {
        id: "b1",
        item_no: "03-10",
        description_ar: "حائط خرساني",
        quantity: 10,
        is_group: false,
        manual_unit_price: 300,
        sheet_name: "BOQ_Owner",
        excel_row_index: 2,
        rate_cell_ref: "D2",
        total_cell_ref: "E2",
      },
    ];

    const ownerOnly = buildDualModeOwnerWorkbook({
      originalWorkbookB64: origB64,
      rows,
      paSellingRates: new Map([["b1", 300]]),
      mode: "owner_only",
    });
    expect(ownerOnly.workbook.SheetNames).toEqual(["BOQ_Owner"]);
    expect(verifyNoInternalLeakage(ownerOnly.workbook, "owner_only").clean).toBe(true);

    const withAppendix = buildDualModeOwnerWorkbook({
      originalWorkbookB64: origB64,
      rows,
      paSellingRates: new Map([["b1", 300]]),
      paRawRowsByItemId: new Map([
        ["b1", [{ resource_type: "material", description_ar: "خرسانة C35", unit: "م³", quantity: 1.05, unit_price: 250, waste_pct: 0 }]],
      ]),
      mode: "owner_with_appendix",
    });
    expect(withAppendix.workbook.SheetNames).toEqual(["BOQ_Owner", "Rate_Analysis_Appendix"]);
    const appSheet = withAppendix.workbook.Sheets["Rate_Analysis_Appendix"]!;
    expect(appSheet["!rows"]?.some((r) => r.level === 1 && r.hidden === true)).toBe(true);
  });

  it("5. Unified Permission-Aware Search: exact code priority, Arabic normalization, and tenant isolation", () => {
    const auth = new Set(["proj-1"]);
    const results = executeUnifiedSearch({
      query: "03-10",
      authorizedProjectIds: auth,
      boqItems: [
        { id: "b1", project_id: "proj-1", item_no: "03-10", description_ar: "أسمنت مقاوم" },
        { id: "b2", project_id: "proj-2", item_no: "03-10", description_ar: "بند شركة أخرى" },
      ],
    });
    expect(results.length).toBe(1);
    expect(results[0]!.id).toBe("boq-b1");

    const fuzzy = executeUnifiedSearch({
      query: "اسمنت",
      authorizedProjectIds: auth,
      boqItems: [{ id: "b1", project_id: "proj-1", item_no: "03-10", description_ar: "أسمنت مقاوم" }],
    });
    expect(fuzzy.length).toBe(1);
  });

  it("6. Cost-Control Baseline vs Actual Variance: matches exact 100m3 Wall example (+1,250 consumption + 1,100 price = +2,350)", () => {
    const variance = computeCostControlVariance({
      completedWorkQty: 100,
      baselines: [
        {
          resourceKey: "conc",
          title_ar: "خرسانة جاهزة",
          unit: "م³",
          approvedQtyPerWorkUnit: 1.05,
          baseUnitPriceSar: 250,
        },
      ],
      actuals: [
        {
          resourceKey: "conc",
          actualQtyConsumed: 110,
          actualAvgUnitPriceSar: 260,
        },
      ],
    });

    expect(variance.allowedCostTotalSar).toBe(26250);
    expect(variance.consumptionVarianceTotalSar).toBe(1250);
    expect(variance.priceVarianceTotalSar).toBe(1100);
    expect(variance.netVarianceTotalSar).toBe(2350);
  });

  it("7. SQL Migration 20261128000008 includes parameters, 6-markup columns, import maps, and cost baselines", () => {
    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261128000008_rate_analysis_v4_and_owner_boq.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("financing_pct");
    expect(sql).toContain("insurance_pct");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.analysis_import_mappings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.project_cost_baselines");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.cost_control_measurements");
  });

  it("8. Wall UI Acceptance (thickness 0.30 -> 0.25): updates formwork area 6.667 -> 8 and plywood consumption 0.917 -> 1.10 at 10% waste & 8 cycles", () => {
    const netAt030 = evaluateParameterFormula("2 / thickness", { thickness: 0.3 });
    expect(roundTo(netAt030, 3)).toBe(6.667);

    const plyAt030 = computeLoadedResourceConsumption({
      resourceType: "material",
      netQty: netAt030,
      wastePct: 10,
      reuseCycles: 8,
    });
    expect(roundTo(plyAt030.loadedQty, 3)).toBe(0.917);
    expect(roundTo(plyAt030.loadedQty * 45.35, 2)).toBe(41.57);

    const directBefore = computeDirectUnitCost([
      {
        resource_type: "material",
        material_category: "accessory",
        quantity: netAt030,
        waste_pct: 10,
        reuse_cycles: 8,
        unit_price: 45.35,
      },
    ]);
    expect(roundTo(directBefore.accessoryMaterialCost, 2)).toBe(41.57);

    const impact = previewParameterImpact({
      items: [
        {
          id: "ply-1",
          description_ar: "بلاي وود فيرفيس",
          resource_type: "material",
          quantity: netAt030,
          waste_pct: 10,
          unit_price: 45.35,
          formula_expression: "2 / thickness",
          cell_styles: { reuse_cycles: 8 },
        },
      ],
      nextParameters: [{ name: "thickness", value: 0.25, unit: "م" }],
    });

    expect(impact.length).toBe(1);
    expect(roundTo(impact[0]!.newNetQty, 3)).toBe(8);
    expect(roundTo(impact[0]!.newLoadedQty, 2)).toBe(1.1);
  });

  it("9. Split-Waste & Material Tree Acceptance (202 + 10.10 + 10.00 = 222.10, delete resets to 10.00, 8-cycle no double-count)", () => {
    const splitA = computeMaterialSplitCosts({
      quantity: 1,
      unitPrice: 202,
      wastePct: 5,
      reuseCycles: 1,
    });
    expect(roundTo(splitA.netCost, 2)).toBe(202);
    expect(roundTo(splitA.wasteCost, 2)).toBe(10.1);
    expect(roundTo(splitA.totalCost, 2)).toBe(212.1);

    const matA = {
      resource_type: "material" as const,
      material_category: "primary" as const,
      quantity: 1,
      waste_pct: 5,
      unit_price: 202,
    };
    const matB = {
      resource_type: "material" as const,
      material_category: "accessory" as const,
      quantity: 1,
      waste_pct: 0,
      unit_price: 10,
    };

    const withBoth = computeDirectUnitCost([matA, matB]);
    expect(withBoth.primaryMaterialCost).toBe(212.1);
    expect(withBoth.accessoryMaterialCost).toBe(10);
    expect(withBoth.materialCost).toBe(222.1);

    const afterDelete = computeDirectUnitCost([matB]);
    expect(afterDelete.materialCost).toBe(10);

    const eightCycles = computeMaterialSplitCosts({
      quantity: 8,
      unitPrice: 100,
      wastePct: 10,
      reuseCycles: 8,
    });
    expect(roundTo(eightCycles.netCost, 2)).toBe(100);
    expect(roundTo(eightCycles.wasteCost, 2)).toBe(10);
    expect(roundTo(eightCycles.totalCost, 2)).toBe(110);
  });

  it("10. Shared UOM Registry & Cost-Invariant Conversion (متر مكعب/m3/m³ & ton -> kg)", () => {
    expect(resolveCanonicalUom("متر مكعب")?.code).toBe("m3");
    expect(resolveCanonicalUom("m3")?.code).toBe("m3");
    expect(resolveCanonicalUom("m³")?.code).toBe("m3");

    const conv = previewUomConversion({
      fromUom: "ton",
      toUom: "kg",
      quantity: 0.14,
      unitPrice: 2800,
    });
    expect(conv.compatible).toBe(true);
    expect(roundTo(conv.newQuantity, 3)).toBe(140);
    expect(roundTo(conv.newUnitPrice, 2)).toBe(2.8);
    expect(roundTo(conv.costAfter, 2)).toBe(roundTo(conv.costBefore, 2));
  });

  it("11. Split-Waste Export & BOQ Identity Preservation", () => {
    const boqItem = {
      item_no: "03-01",
      description_ar: "خرسانة مسلحة\nتوريد وصب حسب المواصفة",
      description_en: "Reinforced Concrete",
      unit: "م³",
      quantity: 10,
      manual_unit_price: null,
    };
    const { aoa } = buildPriceAnalysisExportRows(
      boqItem,
      [
        {
          id: "m1",
          resource_type: "material",
          description_ar: "خرسانة جاهزة",
          unit: "م³",
          quantity: 1,
          waste_pct: 5,
          unit_price: 202,
        },
      ],
      null,
      "ar",
      "library_direct_only",
    );
    const hasWasteRow = aoa.some((r) => String(r[2] ?? "").includes("هالك — خرسانة جاهزة") && Number(r[7]) === 10.1);
    expect(hasWasteRow).toBe(true);
    expect(aoa[2]![1]).toBe("خرسانة مسلحة\nتوريد وصب حسب المواصفة");
  });

  it("12. Optimistic Revision Save: enforces revision conflict & idempotency retry", async () => {
    let dbRev = 1;
    const mockClient: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { analysis_revision: dbRev, project_id: "p1" }, error: null }),
          }),
        }),
        update: (patch: any) => ({
          eq: () => ({
            eq: (_col: string, expected: number) => ({
              select: async () => {
                if (expected !== dbRev) return { data: [], error: null };
                dbRev = patch.analysis_revision;
                return { data: [{ id: "b1", analysis_revision: dbRev }], error: null };
              },
            }),
          }),
        }),
      }),
    };

    const ok = await saveProjectAnalysisRevision({
      boqItemId: "b1",
      expectedAnalysisRevision: 1,
      idempotencyKey: "save-b1-rev1",
      client: mockClient,
    });
    expect(ok.newRevision).toBe(2);

    // Retry with same idempotencyKey returns cached success
    const retry = await saveProjectAnalysisRevision({
      boqItemId: "b1",
      expectedAnalysisRevision: 1,
      idempotencyKey: "save-b1-rev1",
      client: mockClient,
    });
    expect(retry.newRevision).toBe(2);

    // Second concurrent tab with stale rev 1 & different key fails with CONCURRENT_EDIT_CONFLICT
    await expect(
      saveProjectAnalysisRevision({
        boqItemId: "b1",
        expectedAnalysisRevision: 1,
        idempotencyKey: "save-b1-tab2",
        client: mockClient,
      }),
    ).rejects.toThrow("CONCURRENT_EDIT_CONFLICT");
  });

  it("13. 28-digit Decimal Math: half-away-from-zero & ROUNDUP boundaries without IEEE-754 drift", () => {
    expect(decimalRoundHalfAway(toScaledDecimal("10.005"), 2)).toBe(10.01);
    expect(decimalRoundUpInt(toScaledDecimal("6.25"))).toBe(7);
    expect(decimalRoundUpInt(toScaledDecimal("6.000000000001"))).toBe(7);
    expect(decimalRoundUpInt(toScaledDecimal("7"))).toBe(7);
  });

  it("14. Excel Importer: detects cached-value vs formula mismatch & extracts multi-region parameters", async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Description", "Unit", "QTY", "Rate (SAR)"],
      ["خرسانة جاهزة", "m3", 1, 250],
    ]);
    // Inject a formula cell with mismatched cached value (f: "2*3" = 6, v: 99)
    ws["C2"] = { t: "n", f: "2*3", v: 99 };
    const wsParams = XLSX.utils.aoa_to_sheet([
      ["thickness", 0.3, "m"],
      ["height", 4.5, "m"],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Breakdown");
    XLSX.utils.book_append_sheet(wb, wsParams, "Params");

    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
    const preview = await parseExternalAnalysisWorkbook({
      bytes,
      fileName: "mismatch.xlsx",
      extraRegions: [{ sheetName: "Params", startRow: 1, endRow: 2, kind: "parameter" }],
    });

    expect(preview.items[0]?.formulaCachedMismatch).toBe(true);
    expect(preview.warnings.some((w) => w.includes("تعارض بين القيمة المخبأة"))).toBe(true);
    expect(preview.parameters.some((p) => p.name === "thickness" && p.value === 0.3)).toBe(true);
  });

  it("15. Persisted Cost-Control Measurement: handles inventory returns & explicit 0 actuals", async () => {
    const rec = await recordCostControlMeasurement({
      projectId: "p1",
      boqItemId: "b-cc-1",
      resourceKey: "conc-1",
      titleAr: "خرسانة",
      unit: "m3",
      approvedQtyPerWorkUnit: 1.05,
      baseUnitPriceSar: 250,
      costCode: "03-01",
      periodLabel: "2026-11",
      measurementDate: "2026-11-29",
      completedWorkQty: 100,
      issuedQty: 120,
      returnedQty: 10,
      actualAvgUnitPrice: 260,
    });
    expect(rec.actual_qty_consumed).toBe(110);
    expect(rec.consumption_variance_sar).toBe(1250);
    expect(rec.price_variance_sar).toBe(1100);
    expect(rec.net_variance_sar).toBe(2350);

    const zeroRec = await recordCostControlMeasurement({
      projectId: "p1",
      boqItemId: "b-cc-1",
      resourceKey: "conc-1",
      titleAr: "خرسانة",
      unit: "m3",
      approvedQtyPerWorkUnit: 1.05,
      baseUnitPriceSar: 250,
      periodLabel: "2026-11",
      measurementDate: "2026-11-29",
      completedWorkQty: 100,
      issuedQty: 0,
      returnedQty: 0,
      actualAvgUnitPrice: 250,
    });
    expect(zeroRec.actual_qty_consumed).toBe(0);
    expect(zeroRec.consumption_variance_sar).toBe(-26250);

    const list = await listCostControlMeasurements("b-cc-1");
    expect(list.length).toBeGreaterThanOrEqual(2);
  });

  it("16. Unified Search Attachment Indexing & SQL Migration 000009 Atomic Save RPC", () => {
    const auth = new Set(["proj-1"]);
    const attResults = executeUnifiedSearch({
      query: "عزل مائي",
      authorizedProjectIds: auth,
      attachments: [
        {
          id: "f1",
          project_id: "proj-1",
          file_name: "specs.pdf",
          sheet_or_page: "صفحة 14",
          extracted_text: "توريد وتركيب نظام عزل مائي بيتوميني",
        },
        {
          id: "f2",
          project_id: "proj-2",
          file_name: "secret.pdf",
          sheet_or_page: "صفحة 1",
          extracted_text: "عزل مائي شركة أخرى",
        },
      ],
    });
    expect(attResults.length).toBe(1);
    expect(attResults[0]!.kind).toBe("attachment");
    expect(attResults[0]!.subtitle).toContain("صفحة 14");

    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261129000009_atomic_pa_save_and_outbox.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.domain_outbox_events");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.save_price_analysis_atomic");
    expect(sql).toContain("numeric(38,12)");
  });
});
