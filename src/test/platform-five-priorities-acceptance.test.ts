import JSZip from "jszip";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { getAllBreakdownTemplates } from "@/lib/breakdown-library";
import { matchBoqItemToTemplates } from "@/lib/boq-matching-engine";
import {
  createBoqComparisonBatch,
  resolveTwoAxisComparisonDecision,
} from "@/lib/boq-comparison-service";
import {
  bindTemplateRowsToPriceSources,
  computeDraftLineDelta,
  validComparisonRows,
} from "@/lib/boq-comparison-draft";
import { arrayBufferToBase64 } from "@/lib/excel-roundtrip";
import {
  buildOoxmlPreservedOwnerWorkbook,
  verifyOoxmlOwnerPreservation,
} from "@/lib/ooxml-owner-patcher";
import {
  parsePricedBoqAnalysisWorkbook,
  reconcilePricedBoqWithProject,
  applyPricedBoqAnalysesToProject,
} from "@/lib/priced-boq-analysis-importer";
import { setMvpOperationalGatePaused } from "@/lib/workspace-settings";
import { applyLocalDraft } from "../../scripts/local-estimation-query";

describe("Dec 6 Five-Priority Platform Plan Acceptance Suite", () => {
  it("Priority 1: Unifies two-axis decision — Stairs C40 -> Stairs C35 suspends direct approval & records structured difference", () => {
    const templates = getAllBreakdownTemplates();
    const match = matchBoqItemToTemplates({
      boqItemId: "st-40",
      itemNo: "03-99",
      descriptionAr: "خرسانة مسلحة للسلالم والدرج مصبوبة بالموقع C40",
      unit: "م³",
      templates,
    });
    const top = match.topCandidates[0]!;
    expect(top.templateCode).toBe("03-30-28-STAIR");

    const decision = resolveTwoAxisComparisonDecision({
      candidate: top,
      uomConflict: false,
      missingPriceCount: 0,
      ownerDescription: "خرسانة مسلحة للسلالم والدرج مصبوبة بالموقع C40",
    });
    expect(decision.structuralVerdict).toBe("adaptable");
    expect(decision.pricingReadiness).toBe("requires_resource_update");
    expect(decision.directApprovalAllowed).toBe(false);
    expect(decision.structuredDifferences.some((d) => d.kind === "grade_adaptation")).toBe(true);
  });

  it("Priority 2: Draft preserves same-name resources by resourceLineId on reorder, flags ambiguous legacy duplicates & computes line delta", () => {
    const items = [
      { id: "line-a", description_ar: "خرسانة جاهزة", unit: "م³", resource_type: "material" as const, quantity: 1 },
      { id: "line-b", description_ar: "خرسانة جاهزة", unit: "م³", resource_type: "material" as const, quantity: 0.5 },
    ];
    const sourcesWithIds = [
      { resourceLineId: "line-b", resourceName: "خرسانة جاهزة", unit: "م³", supplierName: "مورد ب", unitPrice: 315, sourceKind: "supplier_quote" as const },
      { resourceLineId: "line-a", resourceName: "خرسانة جاهزة", unit: "م³", supplierName: "مورد أ", unitPrice: 248, sourceKind: "supplier_quote" as const },
    ];
    // Reversed order still binds exact distinct prices by resourceLineId!
    const bound = bindTemplateRowsToPriceSources({ templateItems: items, priceSources: sourcesWithIds });
    expect(bound[0]!.unit_price).toBe(248);
    expect(bound[1]!.unit_price).toBe(315);
    expect(validComparisonRows(bound)).toBe(true);

    // Legacy duplicate same-name without resourceLineId -> requiresManualSourceSelection & blocks validation
    const legacyAmbiguous = bindTemplateRowsToPriceSources({
      templateItems: [{ description_ar: "خرسانة جاهزة", unit: "م³", resource_type: "material", quantity: 1 }],
      priceSources: [
        { resourceName: "خرسانة جاهزة", unit: "م³", supplierName: "مورد أ", unitPrice: 248, sourceKind: "supplier_quote" },
        { resourceName: "خرسانة جاهزة", unit: "م³", supplierName: "مورد ب", unitPrice: 315, sourceKind: "supplier_quote" },
      ],
    });
    expect(legacyAmbiguous[0]!.requiresManualSourceSelection).toBe(true);
    expect(legacyAmbiguous[0]!.unit_price).toBe(0);
    expect(validComparisonRows(legacyAmbiguous)).toBe(false);

    // Line value delta calculation over owner quantity
    const delta = computeDraftLineDelta({
      rows: bound,
      ownerQuantity: 100,
      markups: { overhead_pct: 10, profit_pct: 0, pricing_policy: "additive_v2", round_up_rate: true },
      existingUnitRate: 400,
    });
    expect(delta.currentRate).toBe(400);
    expect(delta.proposedRate).toBe(Math.ceil((248 + 315 * 0.5) * 1.1));
    expect(delta.lineValueDelta).toBe((delta.proposedRate - 400) * 100);
  });

  it("Priority 3: OOXML privacy guard detects planted internal note/margin in comments & produces cell diff report", async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Desc", "UNIT", "QTY", "Rate", "Total"],
      ["04-01-01", "Blockwork", "m2", 500, null, null],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "BOQ");
    const origBytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
    const origB64 = arrayBufferToBase64(origBytes.buffer.slice(origBytes.byteOffset, origBytes.byteOffset + origBytes.byteLength) as ArrayBuffer);

    const exported = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: origB64,
      rows: [
        {
          id: "b1",
          item_no: "04-01-01",
          description_ar: "Blockwork",
          quantity: 500,
          is_group: false,
          sheet_name: "BOQ",
          rate_cell_ref: "E2",
          total_cell_ref: "F2",
          manual_unit_price: 69,
        },
      ],
      paSellingRates: new Map(),
      mode: "owner_only",
    });
    expect(exported.preservation.preserved).toBe(true);
    expect(exported.preservation.diffReport.changedCellsBySheet["xl/worksheets/sheet1.xml"]).toEqual(["E2", "F2"]);

    // Plant an internal note inside xl/comments1.xml -> privacy check MUST catch it
    const tamperedZip = await JSZip.loadAsync(exported.bytes);
    tamperedZip.file("xl/comments1.xml", "<comments><commentList><comment><text><t>INTERNAL_MARGIN_SECRET_14PCT</t></text></comment></commentList></comments>");
    const tamperedBytes = await tamperedZip.generateAsync({ type: "uint8array" });

    const privacyCheck = await verifyOoxmlOwnerPreservation({
      originalBytes: origBytes,
      patchedBytes: tamperedBytes,
      allowedCellsBySheetPath: new Map([["xl/worksheets/sheet1.xml", new Set(["E2", "F2"])]]),
      mode: "owner_only",
      extraForbiddenTokens: ["INTERNAL_MARGIN_SECRET_14PCT"],
    });
    expect(privacyCheck.preserved).toBe(false);
    expect(privacyCheck.leakedTokens).toContain("xl/comments1.xml:INTERNAL_MARGIN_SECRET_14PCT");
  });

  it("Priority 4: Computes exact direct discrepancy impact (02-01-02: 20 x 75,000 = 1,500,000; 02-04-01: 37.70 x 850 = 32,045) and blocks save", async () => {
    const boq = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "Material", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP"],
      ["02-01-02", "Excavation", "m3", 75000, { t: "n", v: 61.18, f: "'Detail'!F2" }, 81.18, 107, 1.318],
      ["02-04-01", "Backfill", "m3", 850, { t: "n", v: 102.79, f: "'Detail'!F3" }, 140.49, 185, 1.317],
    ]);
    const detail = XLSX.utils.aoa_to_sheet([
      ["Seq", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["02.01.001", "Excavation Traced Part", "m3", 1, 61.18, 61.18],
      ["02.04.001", "Backfill Traced Part", "m3", 1, 102.79, 102.79],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, boq, "Div02");
    XLSX.utils.book_append_sheet(wb, detail, "Detail");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));

    const insp = await parsePricedBoqAnalysisWorkbook({ pricedBytes: bytes });
    const reconciled = reconcilePricedBoqWithProject({
      inspection: insp,
      boqItems: [
        { id: "i1", item_no: "02-01-02", description_ar: "Excavation", unit: "m3", quantity: 75000, sheet_name: "Div02", is_group: false },
        { id: "i2", item_no: "02-04-01", description_ar: "Backfill", unit: "m3", quantity: 850, sheet_name: "Div02", is_group: false },
      ],
      existingAnalysisItemIds: new Set(),
    });

    expect(reconciled[0]!.directDiscrepancy).toBe(-20);
    expect(reconciled[0]!.directDiscrepancyImpactSar).toBe(-1500000);
    expect(reconciled[0]!.eligibleForSave).toBe(false);

    expect(reconciled[1]!.directDiscrepancy).toBe(-37.7);
    expect(reconciled[1]!.directDiscrepancyImpactSar).toBe(-32045);
    expect(reconciled[1]!.eligibleForSave).toBe(false);
  });

  it("Priority 5: Two tabs competing on same item -> first succeeds, second sees revision conflict; backup/restore matches", () => {
    const t0 = "2026-12-06T09:00:00.000Z";
    const dbInitial = JSON.stringify({
      boq_items: [{ id: "b1", project_id: "p1", updated_at: t0, analysis_revision: 1 }],
      boq_comparison_items: [
        {
          id: "c1",
          batch_id: "batch-1",
          project_id: "p1",
          boq_item_id: "b1",
          review_decision: "approved",
          updated_at: t0,
          apply_status: "not_applied",
          match_status: "EXACT_MATCH",
          comparison_draft: {
            boqUpdatedAt: t0,
            analysisRevision: 1,
            scopeNote: "",
            rows: [{ resource_type: "material", description_ar: "Concrete", unit: "m3", quantity: 1, unit_price: 250 }],
          },
        },
        {
          id: "c2",
          batch_id: "batch-2",
          project_id: "p1",
          boq_item_id: "b1",
          review_decision: "approved",
          updated_at: t0,
          apply_status: "not_applied",
          match_status: "EXACT_MATCH",
          comparison_draft: {
            boqUpdatedAt: t0,
            analysisRevision: 1,
            scopeNote: "",
            rows: [{ resource_type: "material", description_ar: "Concrete", unit: "m3", quantity: 1, unit_price: 260 }],
          },
        },
      ],
    });

    // Tab 1 applies cleanly -> analysis_revision increments to 2
    const afterTab1 = applyLocalDraft(dbInitial, "c1", t0);
    const snapshotBackup = JSON.parse(afterTab1);
    expect(snapshotBackup.boq_items[0].analysis_revision).toBe(2);

    // Tab 2 trying to apply stale revision 1 fails with revision conflict!
    expect(() => applyLocalDraft(afterTab1, "c2", t0)).toThrow("BOQ item changed");
  });

  it("Priority 4B: Traces scalar leaf cell ('Analysis'!K11 = 20.00) & plain mixed category (37.70) to 0 discrepancy", async () => {
    const boq = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "Material", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP"],
      ["02-01-02", "Excavation", "m3", 75000, { t: "n", v: 81.18, f: "'Detail'!F2+'Analysis'!K11" }, 0, 81.18, 107, 1.318],
      ["02-04-01", "Backfill", "m3", 850, { t: "n", v: 102.79, f: "'Detail'!F3" }, 37.7, 140.49, 185, 1.317],
    ]);
    const detail = XLSX.utils.aoa_to_sheet([
      ["Seq", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["02.01.001", "Excavation Traced Part", "m3", 1, 61.18, 61.18],
      ["02.04.001", "Backfill Traced Part", "m3", 1, 102.79, 102.79],
    ]);
    const analysis = XLSX.utils.aoa_to_sheet([
      ["Summary"],
    ]);
    analysis["J11"] = { t: "s", v: "نقل وترحيل ناتج الحفر" };
    analysis["K11"] = { t: "n", v: 20 };
    analysis["!ref"] = "A1:K12";

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, boq, "Div02");
    XLSX.utils.book_append_sheet(wb, detail, "Detail");
    XLSX.utils.book_append_sheet(wb, analysis, "Analysis");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));

    const insp = await parsePricedBoqAnalysisWorkbook({ pricedBytes: bytes });
    const reconciled = reconcilePricedBoqWithProject({
      inspection: insp,
      boqItems: [
        { id: "i1", item_no: "02-01-02", description_ar: "Excavation", unit: "m3", quantity: 75000, sheet_name: "Div02", is_group: false },
        { id: "i2", item_no: "02-04-01", description_ar: "Backfill", unit: "m3", quantity: 850, sheet_name: "Div02", is_group: false },
      ],
      existingAnalysisItemIds: new Set(),
    });

    expect(reconciled[0]!.directDiscrepancy).toBe(0);
    expect(reconciled[0]!.eligibleForSave).toBe(true);
    expect(reconciled[0]!.extracted.resources.some((r) => r.sourceCell === "Analysis!K11" && r.amount === 20)).toBe(true);

    expect(reconciled[1]!.directDiscrepancy).toBe(0);
    expect(reconciled[1]!.eligibleForSave).toBe(true);
    expect(reconciled[1]!.extracted.resources.some((r) => r.sourceCell === "Div02!F3" && r.amount === 37.7)).toBe(true);
  });

  it("Priority 2B: Full draft lifecycle — reorder same-name rows -> save -> reload -> approve -> apply syncs BOQ & PA", () => {
    const t0 = "2026-12-06T10:00:00.000Z";
    const bound = bindTemplateRowsToPriceSources({
      templateItems: [
        { id: "r-a", description_ar: "خرسانة جاهزة", unit: "م³", resource_type: "material", quantity: 1 },
        { id: "r-b", description_ar: "خرسانة جاهزة", unit: "م³", resource_type: "material", quantity: 0.5 },
      ],
      priceSources: [
        { resourceLineId: "r-a", resourceName: "خرسانة جاهزة", unit: "م³", supplierName: "أ", unitPrice: 248, sourceKind: "supplier_quote" },
        { resourceLineId: "r-b", resourceName: "خرسانة جاهزة", unit: "م³", supplierName: "ب", unitPrice: 315, sourceKind: "supplier_quote" },
      ],
    });
    // Reorder rows, serialize & reload (simulate close & reopen tab)
    const reordered = JSON.parse(JSON.stringify([bound[1]!, bound[0]!]));
    const dbJson = JSON.stringify({
      boq_items: [{ id: "boq-st", project_id: "p1", updated_at: t0, analysis_revision: 1 }],
      boq_comparison_items: [
        {
          id: "cmp-st",
          batch_id: "batch-st",
          project_id: "p1",
          boq_item_id: "boq-st",
          review_decision: "approved",
          updated_at: t0,
          apply_status: "not_applied",
          match_status: "EXACT_MATCH",
          comparison_draft: {
            boqUpdatedAt: t0,
            analysisRevision: 1,
            scopeNote: "",
            rows: reordered,
          },
        },
      ],
    });
    const applied = JSON.parse(applyLocalDraft(dbJson, "cmp-st", t0));
    expect(applied.boq_items[0].material_cost).toBeCloseTo(405.5, 2);
    expect(applied.boq_items[0].analysis_revision).toBe(2);
    expect(applied.price_analysis_items.map((r: { unit_price: number }) => r.unit_price)).toEqual([315, 248]);
  });

  it("MVP Rollback Kill-Switch: pauses priced BOQ batch write and comparison draft creation immediately and restores cleanly", async () => {
    await setMvpOperationalGatePaused("pricedBoqBatchWrite", true);
    try {
      await expect(
        applyPricedBoqAnalysesToProject({
          projectId: "p1",
          userId: "u1",
          approvedRows: [],
          replaceExisting: false,
        }),
      ).rejects.toThrow("OPERATIONAL_GATE_PAUSED");
    } finally {
      await setMvpOperationalGatePaused("pricedBoqBatchWrite", false);
    }

    await setMvpOperationalGatePaused("comparisonDraftCreate", true);
    try {
      await expect(
        createBoqComparisonBatch({
          projectId: "p1",
          userId: "u1",
          source: "boq_import",
          boqItems: [],
        }),
      ).rejects.toThrow("OPERATIONAL_GATE_PAUSED");
    } finally {
      await setMvpOperationalGatePaused("comparisonDraftCreate", false);
    }
  });
});
