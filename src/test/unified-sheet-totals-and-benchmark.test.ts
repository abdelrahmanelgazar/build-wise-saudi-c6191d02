import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  auditLibraryEngineeringCoverage,
  runMatchingBenchmark20,
} from "@/lib/boq-matching-engine";
import { buildOoxmlPreservedOwnerWorkbook } from "@/lib/ooxml-owner-patcher";
import { computePricingPhase2 } from "@/lib/estimation-calc";

function makeWorkbookB64(sheets: Array<{ name: string; aoa: (string | number | { t: "n"; v: number; f: string })[][] }>): string {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.aoa);
    XLSX.utils.book_append_sheet(wb, ws, s.name);
  }
  const bytes = XLSX.write(wb, { type: "base64", bookType: "xlsx" });
  return bytes;
}

describe("Unified Plan (Packages A–E): Library Audit, 20-Item Benchmark, Sheet Totals & SUMMARY", () => {
  it("Packages A & B: audits full active library and achieves >= 18/20 valid in top 3 with 0 critical-conflict auto-approvals", () => {
    const audit = auditLibraryEngineeringCoverage();
    expect(audit.totalTemplates).toBeGreaterThanOrEqual(130);
    expect(audit.classifiedCount).toBeGreaterThan(100);
    expect(audit.coveragePct).toBeGreaterThan(75);

    const bench = runMatchingBenchmark20();
    expect(bench.totalCases).toBe(20);
    expect(bench.top3ValidCount).toBeGreaterThanOrEqual(18);
    expect(bench.criticalConflictAutoApprovedCount).toBe(0);
  });

  it("Package C: qty 850 with +2 SAR selling rate delta changes line total by exact 1,700 SAR", () => {
    const p1 = computePricingPhase2({ directUnitCost: 185, quantity: 850, markups: { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 0, round_up_rate: true } });
    const p2 = computePricingPhase2({ directUnitCost: 187, quantity: 850, markups: { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 0, round_up_rate: true } });
    expect(p2.lineSellingPrice - p1.lineSellingPrice).toBe(1700);
  });

  it("Package D: inserts missing sheet totals + creates SUMMARY sheet, and reflects +500 SAR when qty=500 rate rises 69 -> 70", async () => {
    const origB64 = makeWorkbookB64([
      {
        name: "Div04",
        aoa: [
          ["ITEM", "Description", "Unit", "Qty", "Rate", "Total"],
          ["04-01-01", "Masonry 100mm", "m2", 500, 0, 0],
          ["04-01-02", "Zero-priced approved item", "m2", 10, 0, 0],
          ["04-01-03", "بند اختياري (Optional)", "m2", 20, 100, 2000],
          ["", "توقيع المهندس", "", "", "", ""],
        ],
      },
      {
        name: "الشروط",
        aoa: [["شروط عامة", "لا يجمع ضمن المقايسة"]],
      },
    ]);

    const rows = [
      {
        id: "r1",
        item_no: "04-01-01",
        description_ar: "Masonry 100mm",
        quantity: 500,
        manual_unit_price: 69,
        sheet_name: "Div04",
        rate_cell_ref: "E2",
        total_cell_ref: "F2",
        is_group: false,
      },
      {
        id: "r2",
        item_no: "04-01-02",
        description_ar: "Zero-priced approved item",
        quantity: 10,
        manual_unit_price: 0,
        sheet_name: "Div04",
        rate_cell_ref: "E3",
        total_cell_ref: "F3",
        is_group: false,
      },
      {
        id: "r3",
        item_no: "04-01-03",
        description_ar: "بند اختياري (Optional)",
        quantity: 20,
        manual_unit_price: 100,
        sheet_name: "Div04",
        rate_cell_ref: "E4",
        total_cell_ref: "F4",
        is_group: false,
      },
    ];

    const res69 = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: origB64,
      rows,
      paSellingRates: new Map([["r1", 69], ["r2", 0], ["r3", 100]]),
      mode: "owner_only",
      completeSheetTotalsAndSummary: true,
    });

    expect(res69.preservation.preserved).toBe(true);
    expect(res69.preservation.leakedTokens).toEqual([]);
    expect(res69.sheetTotalsReport?.reconciliationPassed).toBe(true);
    expect(res69.sheetTotalsReport?.summarySheetName).toBe("SUMMARY");
    expect(res69.sheetTotalsReport?.baseProjectTotal).toBe(34500);
    expect(res69.receipt?.reconciliationPassed).toBe(true);

    // Raise 04-01-01 from 69 to 70 -> +500 SAR in sheet total and SUMMARY
    const res70 = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: origB64,
      rows: rows.map((r) => (r.id === "r1" ? { ...r, manual_unit_price: 70 } : r)),
      paSellingRates: new Map([["r1", 70], ["r2", 0], ["r3", 100]]),
      mode: "owner_only",
      completeSheetTotalsAndSummary: true,
    });
    expect(res70.sheetTotalsReport?.baseProjectTotal).toBe(35000);
    expect(res70.sheetTotalsReport!.baseProjectTotal - res69.sheetTotalsReport!.baseProjectTotal).toBe(500);

    // Verify SUMMARY sheet formulas & no duplicate SUMMARY on all 3 modes
    const outWb = XLSX.read(res70.bytes, { type: "array" });
    expect(outWb.SheetNames).toContain("SUMMARY");
    expect(outWb.SheetNames.filter((n) => n === "SUMMARY").length).toBe(1);
    const sumWs = outWb.Sheets["SUMMARY"]!;
    expect(sumWs["E2"]?.f).toContain("'Div04'!");
    expect(sumWs["E3"]?.f).toContain("SUM(");

    // Repeated export with appendix & summary modes also succeeds cleanly
    for (const mode of ["owner_with_appendix", "owner_with_summary"] as const) {
      const mRes = await buildOoxmlPreservedOwnerWorkbook({
        originalWorkbookB64: origB64,
        rows,
        paSellingRates: new Map([["r1", 69], ["r2", 0], ["r3", 100]]),
        mode,
        completeSheetTotalsAndSummary: true,
      });
      expect(mRes.sheetTotalsReport?.reconciliationPassed).toBe(true);
    }
  });

  it("Package D: repairs partial-coverage sheet total (accidental numeric match dropping 0-priced item) and separates discount/VAT in existing summary", async () => {
    const origB64 = makeWorkbookB64([
      {
        name: "Div02",
        aoa: [
          ["ITEM", "Description", "Unit", "Qty", "Rate", "Total"],
          ["02-01", "Excavation", "m3", 100, 50, 5000],
          ["02-02", "Zero item", "m3", 10, 0, 0],
          ["", "إجمالي القسم", "", "", "", { t: "n", v: 5000, f: "SUM(F2:F2)" }],
        ],
      },
      {
        name: "ملخص",
        aoa: [
          ["القسم", "الإجمالي"],
          ["Div02", { t: "n", v: 5000, f: "'Div02'!F4" }],
          ["ملخص آخر", { t: "n", v: 5000, f: "'Div02'!F4" }],
          ["خصم تجاري", -500],
          ["ضريبة القيمة المضافة 15%", 675],
        ],
      },
    ]);

    const res = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: origB64,
      rows: [
        { id: "d1", item_no: "02-01", description_ar: "Excavation", quantity: 100, manual_unit_price: 50, sheet_name: "Div02", rate_cell_ref: "E2", total_cell_ref: "F2", is_group: false },
        { id: "d2", item_no: "02-02", description_ar: "Zero item", quantity: 10, manual_unit_price: 0, sheet_name: "Div02", rate_cell_ref: "E3", total_cell_ref: "F3", is_group: false },
      ],
      paSellingRates: new Map([["d1", 50], ["d2", 0]]),
      mode: "owner_only",
      completeSheetTotalsAndSummary: true,
    });

    const div02Rep = res.sheetTotalsReport?.sheetReports.find((s) => s.sheetName === "Div02");
    expect(div02Rep?.action).toBe("repaired_existing");
    expect(div02Rep?.formulaWritten).toBe("=SUM(F2:F3)");
    expect(res.sheetTotalsReport?.existingSummaryDetected).toBe(true);
    expect(res.sheetTotalsReport?.baseProjectTotal).toBe(5000);
    expect(res.sheetTotalsReport?.discountAmount).toBe(500);
    expect(res.sheetTotalsReport?.vatAmount).toBe(675);
    expect(res.sheetTotalsReport?.netProjectTotal).toBe(5175);
  });
});
