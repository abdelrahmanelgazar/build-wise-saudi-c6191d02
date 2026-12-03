import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { clearBoqScopeAtomic, savePricedBoqBatchAtomic } from "../../scripts/local-estimation-query";
import { computeCostControlVariance } from "@/lib/rate-analysis-engine";
import {
  parsePricedBoqAnalysisWorkbook,
  reconcilePricedBoqWithProject,
} from "@/lib/priced-boq-analysis-importer";

describe("BOQ Scope Safety, Atomic Batch RPCs, Formula Tracer & Financial Gate", () => {
  it("replaces only the reviewed scope and archives its previous workbook", () => {
    const initial = JSON.stringify({
      boq_items: [
        { id: "old", project_id: "p", tender_id: null },
        { id: "tender-row", project_id: "p", tender_id: "t" },
      ],
      boq_excel_versions: [
        { id: "old-file", project_id: "p", tender_id: null, status: "active" },
        { id: "tender-file", project_id: "p", tender_id: "t", status: "active" },
      ],
    });
    const input = {
      projectId: "p", tenderId: null, operationId: "replace", inputHash: "hash",
      expectedIds: ["old"],
      replacement: { rows: [{ id: "new", item_no: "1" }], workbook: { file_name: "new.xlsx" } },
    };
    expect(() => clearBoqScopeAtomic(initial, { ...input, expectedIds: ["stale"] })).toThrow("BOQ_SCOPE_CHANGED");
    const result = clearBoqScopeAtomic(initial, input);
    const after = JSON.parse(result.databaseJson);
    expect(after.boq_items.map(({ id }: { id: string }) => id)).toEqual(["tender-row", "new"]);
    expect(after.boq_excel_versions.map(({ status }: { status: string }) => status))
      .toEqual(["archived", "active", "active"]);
    expect(after.boq_items[1].excel_version_id).toBe(after.boq_excel_versions[2].id);
    expect(clearBoqScopeAtomic(result.databaseJson, input)).toEqual(result);
    expect(() => clearBoqScopeAtomic(result.databaseJson, { ...input, inputHash: "other" })).toThrow("OPERATION_INPUT_CHANGED");
  });

  it("1. clearBoqScopeAtomic isolates scopes (base vs tender1 vs tender2 with 1,097 rows), rolls back on failure, and is idempotent", () => {
    const boqRows: Array<Record<string, unknown>> = [
      { id: "base-1", project_id: "p1", tender_id: null, item_no: "B-1" },
      { id: "t1-1", project_id: "p1", tender_id: "tender-1", item_no: "T1-1" },
    ];
    for (let i = 0; i < 1097; i++) {
      boqRows.push({ id: `t2-${i}`, project_id: "p1", tender_id: "tender-2", item_no: `T2-${i}` });
    }
    const initialJson = JSON.stringify({
      boq_items: boqRows,
      price_analysis_items: [{ id: "pa-t2-0", project_id: "p1", boq_item_id: "t2-0" }],
    });

    // Injected failure rolls back completely
    expect(() =>
      clearBoqScopeAtomic(initialJson, {
        projectId: "p1",
        tenderId: "tender-2",
        operationId: "op-clear-1",
        expectedCount: 1097,
        inputHash: "hash-1097",
        injectFailureAfterDelete: true,
      }),
    ).toThrow("INJECTED_TRANSACTION_FAILURE");

    // Atomic clear succeeds for tender-2 (1,097 rows) without touching base or tender-1
    const first = clearBoqScopeAtomic(initialJson, {
      projectId: "p1",
      tenderId: "tender-2",
      operationId: "op-clear-1",
      expectedCount: 1097,
      inputHash: "hash-1097",
    });
    expect(first.receipt).toMatchObject({ deleted_boq_count: 1097, deleted_pa_count: 1, status: "completed" });
    const parsedAfter = JSON.parse(first.databaseJson);
    expect(parsedAfter.boq_items).toHaveLength(2);
    expect(parsedAfter.boq_items.map((r: { id: string }) => r.id)).toEqual(["base-1", "t1-1"]);

    // Idempotent retry returns identical receipt and DB state
    const retry = clearBoqScopeAtomic(first.databaseJson, {
      projectId: "p1",
      tenderId: "tender-2",
      operationId: "op-clear-1",
      expectedCount: 1097,
      inputHash: "hash-1097",
    });
    expect(retry.receipt).toEqual(first.receipt);
    expect(retry.databaseJson).toBe(first.databaseJson);
  });

  it("2. savePricedBoqBatchAtomic rolls back mid-batch failure and is idempotent on retry", () => {
    const dbJson = JSON.stringify({
      boq_items: [
        { id: "b1", project_id: "p1", tender_id: "t1", analysis_revision: 1 },
        { id: "b2", project_id: "p1", tender_id: "t1", analysis_revision: 1 },
      ],
      price_analysis_items: [],
    });

    expect(() =>
      savePricedBoqBatchAtomic(dbJson, {
        projectId: "p1",
        operationId: "op-save-1",
        inputHash: "h1",
        items: [
          { boq_item_id: "b1", resources: [{ resource_type: "material", quantity: 1, unit_price: 100 }] },
          { boq_item_id: "b2", resources: [{ resource_type: "labor", quantity: 1, unit_price: 50 }] },
        ],
        injectFailureAtIndex: 1,
      }),
    ).toThrow("INJECTED_BATCH_FAILURE");

    const ok = savePricedBoqBatchAtomic(dbJson, {
      projectId: "p1",
      operationId: "op-save-1",
      inputHash: "h1",
      items: [
        { boq_item_id: "b1", resources: [{ resource_type: "material", quantity: 1, unit_price: 100 }] },
        { boq_item_id: "b2", resources: [{ resource_type: "labor", quantity: 1, unit_price: 50 }] },
      ],
    });
    expect(ok.receipt).toMatchObject({ saved_count: 2, status: "completed" });
    const after = JSON.parse(ok.databaseJson);
    expect(after.boq_items[0].material_cost).toBe(100);
    expect(after.boq_items[0].analysis_revision).toBe(2);
    expect(after.boq_items[1].labor_cost).toBe(50);

    const retry = savePricedBoqBatchAtomic(ok.databaseJson, {
      projectId: "p1",
      operationId: "op-save-1",
      inputHash: "h1",
      items: [],
    });
    expect(retry.receipt).toEqual(ok.receipt);
  });

  it("3. Formula tracer isolates resources per item on a shared detail sheet and blocks ineligible rows via single gate", async () => {
    const boqSheet = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "Material", "Acc.", "RFT", "Transp. and Other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP", "COST", "PRICE", "TRUE OR FALSE"],
      ["02-01-02", "Excavation", "m3", 75000, 0, 0, 0, { t: "n", v: 81.17649573, f: "'Shared Detail'!F2" }, 0, { t: "n", v: 81.17649573, f: "SUM(E2:I2)" }, 107, 1.318, 6088237.18, 8025000, true],
      ["03-03-01", "RC Concrete", "m3", 3370, { t: "n", v: 1084.5062963, f: "'Shared Detail'!F3+'Shared Detail'!F4" }, 0, 0, 0, 0, { t: "n", v: 1084.5062963, f: "SUM(E3:I3)" }, 1421, 1.31, 3654786.22, 4788770, true],
      ["04-01-01", "100mm Blockwork", "m2", 500, { t: "n", v: 52.38333333, f: "IF(B1=\"Item Description\",'Shared Detail'!F5,999)" }, 0, 0, 0, 0, { t: "n", v: 52.38333333, f: "SUM(E4:I4)" }, 69, 1.31, 26191.67, 34500, true],
      ["09-99-99", "Unsupported External", "m2", 10, 0, 0, 0, 0, 0, { t: "n", v: 100, f: "'[External.xlsx]Sheet1'!A1" }, 120, 1.2, 1000, 1200, true],
    ]);
    const detailSheet = XLSX.utils.aoa_to_sheet([
      ["Seq", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["02.01.001", "Excavation Crew & Haul", "m3", 1, 81.17649573, 81.17649573],
      ["03.03.001", "Ready Mix C40", "m3", 1, 684.5062963, 684.5062963],
      ["03.03.002", "Rebar & Formwork", "m3", 1, 400, 400],
      ["04.01.001", "Hollow Blockwork Composite", "m2", 1, 52.38333333, 52.38333333],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, boqSheet, "BOQ");
    XLSX.utils.book_append_sheet(wb, detailSheet, "Shared Detail");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));

    const inspection = await parsePricedBoqAnalysisWorkbook({ pricedBytes: bytes });
    // Each item traced ONLY its own resources (1, 2, 1, 0) — zero cross-contamination!
    expect(inspection.items[0]!.resources.map((r) => r.seqRef)).toEqual(["02.01.001"]);
    expect(inspection.items[1]!.resources.map((r) => r.seqRef)).toEqual(["03.03.001", "03.03.002"]);
    expect(inspection.items[2]!.resources.map((r) => r.seqRef)).toEqual(["04.01.001"]);
    expect(inspection.items[3]!.classification).toBe("needs_review");
    expect(inspection.items[3]!.flags).toContain("external-workbook-ref");

    const reconciled = reconcilePricedBoqWithProject({
      inspection,
      boqItems: [
        { id: "b-04", item_no: "04-01-01", description_ar: "Block", unit: "m2", quantity: 500, sheet_name: "BOQ", is_group: false },
        { id: "b-09", item_no: "09-99-99", description_ar: "Ext", unit: "m2", quantity: 10, sheet_name: "BOQ", is_group: false },
      ],
      existingAnalysisItemIds: new Set(),
    });
    // 02-01-02 has no matching study item -> null originalDirectUnit & ineligible
    expect(reconciled[0]!.originalDirectUnit).toBeNull();
    expect(reconciled[0]!.eligibleForSave).toBe(false);
    expect(reconciled[0]!.ineligibleReason).toContain("لا يوجد بند مقابل");
    // 04-01-01 -> eligible!
    expect(reconciled[2]!.eligibleForSave).toBe(true);
    expect(reconciled[2]!.proposedSellingUnit).toBe(69);
    // 09-99-99 -> matched in study, but external ref forces needs_review -> ineligible!
    expect(reconciled[3]!.eligibleForSave).toBe(false);
  });

  it("4. Cost-control variance: actual 110 @ 12 vs allowed 100 @ 10 gives price 220, consumption 100, total 320", () => {
    const variance = computeCostControlVariance({
      completedWorkQty: 100,
      baselines: [
        {
          resourceKey: "mat-1",
          title_ar: "خرسانة",
          unit: "m3",
          approvedQtyPerWorkUnit: 1,
          baseUnitPriceSar: 10,
        },
      ],
      actuals: [
        {
          resourceKey: "mat-1",
          actualQtyConsumed: 110,
          actualAvgUnitPriceSar: 12,
        },
      ],
    });
    expect(variance.priceVarianceTotalSar).toBe(220);
    expect(variance.consumptionVarianceTotalSar).toBe(100);
    expect(variance.netVarianceTotalSar).toBe(320);
  });
});
