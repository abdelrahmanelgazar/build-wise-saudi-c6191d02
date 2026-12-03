import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { parsePricedBoqAnalysisWorkbook } from "@/lib/priced-boq-analysis-importer";

function toBytes(wb: XLSX.WorkBook): Uint8Array {
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

describe("Generalized BOQ & Rate Analysis Recognition (5 Patterns & Shape Invariance)", () => {
  it("1. Horizontal Categories WITHOUT Company Mark-up + Arabic Merged Headers", async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["مشروع تجريبي", null, null, null, null, null, null, null],
      ["رقم البند", "الوصف", "الوحدة", "الكمية", "مواد", "عمالة", "معدات", "التكلفة المباشرة"],
      ["04-01-01", "بلوك مفرغ 100 مم", "م2", 500, 32, 16.5333, 3.85, 52.3833],
    ]);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "المقايسة");

    const res = await parsePricedBoqAnalysisWorkbook({ pricedBytes: toBytes(wb) });
    expect(res.recognizedSheetsCount).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.classification).toBe("category_summary");
    expect(res.items[0]!.formatPattern).toBe("horizontal_categories");
    expect(res.items[0]!.directUnitCost).toBeCloseTo(52.3833, 4);
    expect(res.items[0]!.categories.material).toBe(32);
    expect(res.items[0]!.categories.labor).toBeCloseTo(16.5333, 4);
  });

  it("2. Vertical Sub-rows under BOQ Item (excludes Subtotal rows from summation)", async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Item", "Description", "Unit", "Qty", "Unit Rate", "Total Price"],
      ["04-01-01", "100mm Hollow Blockwork", "m2", 500, 52.38, 26190],
      ["", "Hollow Block 100mm", "pcs", 12.5, 2.2, 27.5],
      ["", "Mortar & Sand", "m3", 0.02, 225, 4.5],
      ["", "Mason Crew", "m2", 1, 20.38, 20.38],
      ["", "Subtotal", "", 1, 52.38, 52.38],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Vertical");

    const res = await parsePricedBoqAnalysisWorkbook({ pricedBytes: toBytes(wb) });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.formatPattern).toBe("vertical_subrows");
    expect(res.items[0]!.classification).toBe("detail_matched");
    expect(res.items[0]!.resources.map((r) => r.description)).toEqual([
      "Hollow Block 100mm",
      "Mortar & Sand",
      "Mason Crew",
    ]);
    expect(res.items[0]!.resources.reduce((s, r) => s + r.amount, 0)).toBeCloseTo(52.38, 2);
  });

  it("3. Shape Invariance: Reordered & Shifted Detail Columns + Two Analyses in One Sheet", async () => {
    const boq = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP"],
      ["04-01-01", "Blockwork", "m2", 500, { t: "n", v: 52.3833, f: "'Details'!C5" }, 69, 1.31],
      ["03-01-01", "Concrete", "m3", 100, { t: "n", v: 250, f: "'Details'!C10" }, 325, 1.3],
    ]);
    // Detail sheet has shifted headers at row 4 and REORDERED columns: Qty (A), Rate (B), Amount (C), Unit (D), Description (E), Seq (F)
    const details = XLSX.utils.aoa_to_sheet([
      ["Metadata"],
      [null],
      [null],
      ["Qty", "Rate", "Amount", "Unit", "Description", "Seq"],
      [1, 52.3833, 52.3833, "m2", "Blockwork Composite", "04.01.001"],
      [null],
      [null],
      [null],
      ["Qty", "Rate", "Amount", "Unit", "Description", "Seq"],
      [1, 250, 250, "m3", "Ready Mix C40", "03.01.001"],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, boq, "BOQ");
    XLSX.utils.book_append_sheet(wb, details, "Details");

    const res = await parsePricedBoqAnalysisWorkbook({ pricedBytes: toBytes(wb) });
    expect(res.items[0]!.classification).toBe("detail_matched");
    expect(res.items[0]!.resources).toHaveLength(1);
    expect(res.items[0]!.resources[0]!.description).toBe("Blockwork Composite");
    expect(res.items[0]!.resources[0]!.rate).toBeCloseTo(52.3833, 4);

    expect(res.items[1]!.classification).toBe("detail_matched");
    expect(res.items[1]!.resources).toHaveLength(1);
    expect(res.items[1]!.resources[0]!.description).toBe("Ready Mix C40");
    expect(res.items[1]!.resources[0]!.rate).toBe(250);
  });

  it("4. Flat Long Resource Table with Non-Contiguous Item Rows", async () => {
    const boq = XLSX.utils.aoa_to_sheet([
      ["Item", "Description", "Unit", "Qty", "Direct Cost"],
      ["04-01-01", "Blockwork", "m2", 500, 52.38],
      ["03-01-01", "Concrete", "m3", 100, 250],
    ]);
    const flat = XLSX.utils.aoa_to_sheet([
      ["Item Code", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["04-01-01", "Hollow Block", "pcs", 12.5, 2.2, 27.5],
      ["03-01-01", "C40 Concrete", "m3", 1, 250, 250],
      ["04-01-01", "Block Mortar & Crew", "m2", 1, 24.88, 24.88],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, boq, "Owner BOQ");
    XLSX.utils.book_append_sheet(wb, flat, "All Resources");

    const res = await parsePricedBoqAnalysisWorkbook({ pricedBytes: toBytes(wb) });
    expect(res.items[0]!.formatPattern).toBe("flat_resource_table");
    expect(res.items[0]!.resources).toHaveLength(2);
    expect(res.items[1]!.resources).toHaveLength(1);
  });

  it("5. Selling-Only & Stripped-Formula Downgrade (never fabricates detail)", async () => {
    const sellingOnly = XLSX.utils.aoa_to_sheet([
      ["Item", "Description", "Unit", "Qty", "Selling Rate", "Total Price"],
      ["04-01-01", "Blockwork", "m2", 500, 69, 34500],
    ]);
    const wb1 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb1, sellingOnly, "Selling");
    const res1 = await parsePricedBoqAnalysisWorkbook({ pricedBytes: toBytes(wb1) });
    expect(res1.items[0]!.classification).toBe("selling_only");
    expect(res1.items[0]!.resources).toHaveLength(0);
    expect(res1.discoveredBlocks[0]!.ambiguities).toHaveLength(1);

    // Stripping formulas from a horizontal category sheet downgrades gracefully to category_summary
    const valuesOnly = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "Material", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP"],
      ["04-01-01", "Blockwork", "m2", 500, 52.3833, 52.3833, 69, 1.31],
    ]);
    const wb2 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb2, valuesOnly, "ValuesOnly");
    const res2 = await parsePricedBoqAnalysisWorkbook({ pricedBytes: toBytes(wb2) });
    expect(res2.items[0]!.classification).toBe("category_summary");
    expect(res2.items[0]!.resources).toHaveLength(0);
  });
});
