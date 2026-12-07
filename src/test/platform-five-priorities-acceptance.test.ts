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

  it("Priority 4 (Fifa real structure): Reconciles exact Arabic Fifa sheets and formulas for 02-01-02, 02-04-01, and 04-01-01", async () => {
    const wb = XLSX.utils.book_new();

    const div02 = XLSX.utils.aoa_to_sheet([]);
    div02["!ref"] = "A1:V16";
    // Header row 6 (matches Fifa Div02 structure)
    XLSX.utils.sheet_add_aoa(
      div02,
      [["ITEM", "Item Description", "UNIT", "QTY", "", "", "", "", "", "", "", "", "Material", "Acc.", "Transp. And other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP"]],
      { origin: "A6" },
    );
    // Row 11: 02-01-02
    div02["A11"] = { t: "s", v: "02-01-02" };
    div02["B11"] = { t: "s", v: "أعمال الحفر والقطع الصخري" };
    div02["C11"] = { t: "s", v: "m3" };
    div02["D11"] = { t: "n", v: 75000 };
    div02["M11"] = { t: "n", v: 35.81, f: "'Rate Analysis (1 M3)'!K115" };
    div02["N11"] = { t: "n", v: 33.62, f: "'Rate Analysis (1 M3)'!K121" };
    div02["O11"] = { t: "n", v: 6.0, f: "'Rate Analysis (1 M3)'!K127" };
    div02["P11"] = { t: "n", v: 5.75, f: "'Rate Analysis (1 M3)'!K133" };
    div02["Q11"] = { t: "n", v: 81.18, f: "SUM(M11:P11)" };
    div02["R11"] = { t: "n", v: 107.0 };
    div02["S11"] = { t: "n", v: 1.318 };

    // Row 15: 02-04-01
    div02["A15"] = { t: "s", v: "02-04-01" };
    div02["B15"] = { t: "s", v: "طبقة أساس من الحصى المكسور" };
    div02["C15"] = { t: "s", v: "m2" };
    div02["D15"] = { t: "n", v: 850 };
    div02["M15"] = { t: "n", v: 20.0 };
    div02["N15"] = { t: "n", v: 102.79, f: "'Rate Analysis (1 M3)'!F140" };
    div02["O15"] = { t: "n", v: 2.7, f: "45*(1*1*0.06)" };
    div02["P15"] = { t: "n", v: 15.0 };
    div02["Q15"] = { t: "n", v: 140.49, f: "SUM(M15:P15)" };
    div02["R15"] = { t: "n", v: 185.0 };
    div02["S15"] = { t: "n", v: 1.317 };

    const ra1m3 = XLSX.utils.aoa_to_sheet([]);
    ra1m3["!ref"] = "A1:L165";
    ra1m3["A110"] = { t: "s", v: "02-01-02" };
    ra1m3["A112"] = { t: "s", v: "Material" };
    ra1m3["A113"] = { t: "s", v: "Explosives & Fuel" };
    ra1m3["E113"] = { t: "s", v: "m3" };
    ra1m3["G113"] = { t: "n", v: 35.81 };
    ra1m3["K115"] = { t: "n", v: 35.81, f: "G113" };

    ra1m3["A116"] = { t: "s", v: "Labors or S/C Total" };
    ra1m3["A117"] = { t: "s", v: "3 Labors" };
    ra1m3["E117"] = { t: "s", v: "day" };
    ra1m3["G117"] = { t: "n", v: 9.0 };
    ra1m3["A118"] = { t: "s", v: "Civil Supervisor" };
    ra1m3["E118"] = { t: "s", v: "day" };
    ra1m3["G118"] = { t: "n", v: 4.62 };
    ra1m3["A119"] = { t: "s", v: "logistic" };
    ra1m3["E119"] = { t: "s", v: "m3" };
    ra1m3["G119"] = { t: "n", v: 20.0 };
    ra1m3["K121"] = { t: "n", v: 33.62, f: "SUM(G117:G119)" };

    ra1m3["A124"] = { t: "s", v: "Equipment" };
    ra1m3["E124"] = { t: "s", v: "m3" };
    ra1m3["G124"] = { t: "n", v: 6.0 };
    ra1m3["K127"] = { t: "n", v: 6.0, f: "G124" };

    ra1m3["A130"] = { t: "s", v: "Subcontractor" };
    ra1m3["E130"] = { t: "s", v: "m3" };
    ra1m3["G130"] = { t: "n", v: 5.75 };
    ra1m3["K133"] = { t: "n", v: 5.75, f: "G130" };

    // 02-04-01 linked subtotal F140
    ra1m3["A139"] = { t: "s", v: "02-04-01 Base Course" };
    ra1m3["F140"] = { t: "n", v: 102.79, f: "SUM(F141:F143)" };
    ra1m3["A141"] = { t: "s", v: "Crushed Aggregate" };
    ra1m3["F141"] = { t: "n", v: 69.98 };
    ra1m3["A142"] = { t: "s", v: "QC Testing" };
    ra1m3["F142"] = { t: "n", v: 0.81 };
    ra1m3["A143"] = { t: "s", v: "Subcontractor Laying" };
    ra1m3["F143"] = { t: "n", v: 32.0 };

    const div04 = XLSX.utils.aoa_to_sheet([]);
    div04["!ref"] = "A1:V12";
    XLSX.utils.sheet_add_aoa(
      div04,
      [["ITEM", "Item Description", "UNIT", "QTY", "", "", "", "", "", "", "", "", "Material", "Acc.", "Transp. And other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP"]],
      { origin: "A6" },
    );
    div04["A10"] = { t: "s", v: "04-01-01" };
    div04["B10"] = { t: "s", v: "بلوك أسمنتي مفرغ 100 مم" };
    div04["C10"] = { t: "s", v: "m2" };
    div04["D10"] = { t: "n", v: 500 };
    div04["M10"] = { t: "n", v: 28.28, f: "'بلوك أسمنتي مفرغ 100 مم '!E34" };
    div04["N10"] = { t: "n", v: 4.25, f: "'بلوك أسمنتي مفرغ 100 مم '!E39" };
    div04["O10"] = { t: "n", v: 3.85, f: "'بلوك أسمنتي مفرغ 100 مم '!E47+'بلوك أسمنتي مفرغ 100 مم '!E50" };
    div04["P10"] = { t: "n", v: 16.0, f: "'بلوك أسمنتي مفرغ 100 مم '!E44" };
    div04["Q10"] = { t: "n", v: 52.38, f: "SUM(M10:P10)" };
    div04["R10"] = { t: "n", v: 69.0 };
    div04["S10"] = { t: "n", v: 1.317 };

    const blockSheet = XLSX.utils.aoa_to_sheet([]);
    blockSheet["!ref"] = "A1:F55";
    blockSheet["A33"] = { t: "s", v: "Hollow Block 100mm" };
    blockSheet["E34"] = { t: "n", v: 28.28 };
    blockSheet["A38"] = { t: "s", v: "Accessories" };
    blockSheet["E39"] = { t: "n", v: 4.25 };
    blockSheet["A43"] = { t: "s", v: "Labor/Sub" };
    blockSheet["E44"] = { t: "n", v: 16.0 };
    blockSheet["A46"] = { t: "s", v: "Transport" };
    blockSheet["E47"] = { t: "n", v: 3.5 };
    blockSheet["A49"] = { t: "s", v: "Other" };
    blockSheet["E50"] = { t: "n", v: 0.35 };

    XLSX.utils.book_append_sheet(wb, div02, "القسم الثاني-أعمال الموقع");
    XLSX.utils.book_append_sheet(wb, div04, "القسم الرابع-اعمال البناء");
    XLSX.utils.book_append_sheet(wb, ra1m3, "Rate Analysis (1 M3)");
    XLSX.utils.book_append_sheet(wb, blockSheet, "بلوك أسمنتي مفرغ 100 مم ");

    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const inspection = await parsePricedBoqAnalysisWorkbook({ pricedBytes: bytes });
    const reconciled = reconcilePricedBoqWithProject({
      inspection,
      boqItems: [
        { id: "f1", item_no: "02-01-02", description_ar: "أعمال الحفر والقطع الصخري", unit: "m3", quantity: 75000, sheet_name: "القسم الثاني-أعمال الموقع", is_group: false },
        { id: "f2", item_no: "02-04-01", description_ar: "طبقة أساس من الحصى المكسور", unit: "m2", quantity: 850, sheet_name: "القسم الثاني-أعمال الموقع", is_group: false },
        { id: "f3", item_no: "04-01-01", description_ar: "بلوك أسمنتي مفرغ 100 مم", unit: "m2", quantity: 500, sheet_name: "القسم الرابع-اعمال البناء", is_group: false },
      ],
      existingAnalysisItemIds: new Set(),
    });

    const row020102 = reconciled.find((r) => r.matchedBoqItem?.id === "f1");
    const row020401 = reconciled.find((r) => r.matchedBoqItem?.id === "f2");
    const row040101 = reconciled.find((r) => r.matchedBoqItem?.id === "f3");

    expect(row020102?.extracted.directUnitCost).toBeCloseTo(81.18, 2);
    expect(row020102?.extracted.sellingRate).toBeCloseTo(107.0, 2);
    // Exact Fifa Rate Analysis (1 M3)!G119 = 20.00 scalar logistic leaf is traced -> 0 discrepancy
    expect(row020102?.proposedDirectUnit).toBeCloseTo(81.18, 2);
    expect(row020102?.directDiscrepancy).toBe(0);
    expect(row020102?.eligibleForSave).toBe(true);

    // 02-04-01: N15 = 'Rate Analysis (1 M3)'!F140 (102.79) + M15 (20) + O15 (2.70) + P15 (15) = 140.49 -> 0 discrepancy
    expect(row020401?.extracted.directUnitCost).toBeCloseTo(140.49, 2);
    expect(row020401?.proposedDirectUnit).toBeCloseTo(140.49, 2);
    expect(row020401?.directDiscrepancy).toBe(0);
    expect(row020401?.eligibleForSave).toBe(true);

    // 04-01-01: linked to 'بلوك أسمنتي مفرغ 100 مم '!E34/E39/E47+E50/E44 = 52.38, selling = 69.00
    expect(row040101?.extracted.directUnitCost).toBeCloseTo(52.38, 2);
    expect(row040101?.extracted.sellingRate).toBeCloseTo(69.0, 2);
    expect(row040101?.proposedDirectUnit).toBeCloseTo(52.38, 2);
    expect(row040101?.directDiscrepancy).toBe(0);
    expect(row040101?.eligibleForSave).toBe(true);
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
