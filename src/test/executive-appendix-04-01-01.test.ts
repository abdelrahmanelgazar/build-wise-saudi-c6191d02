import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { computeDirectUnitCost, computePricingPhase2, roundTo } from "@/lib/estimation-calc";
import { arrayBufferToBase64 } from "@/lib/excel-roundtrip";
import { buildOoxmlPreservedOwnerWorkbook } from "@/lib/ooxml-owner-patcher";
import {
  parsePricedBoqAnalysisWorkbook,
  reconcilePricedBoqWithProject,
} from "@/lib/priced-boq-analysis-importer";

describe("Executive Appendix: Fifa Hospital 04-01-01, Importer & OOXML Owner Preservation", () => {
  it("verifies 04-01-01 direct cost (52.383333), O10 split (3.50 + 0.35), selling rate (69 * 500 = 34,500), and inspect-priced-boq.mjs output", () => {
    const blockResources = [
      { resource_type: "material" as const, material_category: "primary" as const, quantity: 1, unit_price: 27.5, waste_pct: 0 },
      { resource_type: "material" as const, material_category: "accessory" as const, quantity: 1, unit_price: 4.5, waste_pct: 0 },
      { resource_type: "labor" as const, quantity: 1, unit_price: 16.533333, waste_pct: 0 },
      { resource_type: "equipment" as const, quantity: 1, unit_price: 3.5, waste_pct: 0 },
      { resource_type: "quality_control" as const, quantity: 1, unit_price: 0.35, waste_pct: 0 },
    ];
    const direct = computeDirectUnitCost(blockResources);
    expect(direct.equipmentCost).toBeCloseTo(3.5, 2);
    expect(direct.qualityControlCost).toBeCloseTo(0.35, 2);
    expect(direct.directUnitCost).toBeCloseTo(52.3833, 4);
    expect(roundTo((27.5 + 4.5 + 16.5333333333 + 3.5 + 0.35) * 500, 2)).toBe(26191.67);

    const pricing = computePricingPhase2({
      directUnitCost: direct.directUnitCost,
      quantity: 500,
      markups: {
        overhead_pct: 31,
        profit_pct: 0,
        pricing_policy: "additive_v2",
        round_up_rate: true,
      },
    });
    expect(pricing.approvedUnitRate).toBe(69);
    expect(pricing.lineSellingPrice).toBe(34500);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inspect-boq-"));
    try {
      const ownerPath = path.join(tmpDir, "owner.xlsx");
      const pricedPath = path.join(tmpDir, "priced.xlsx");

      const ownerSheet = XLSX.utils.aoa_to_sheet([
        ["ITEM", "Item Description", "UNIT", "QTY", "Material", "Acc.", "RFT", "Transp. and Other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP", "COST", "PRICE", "TRUE OR FALSE"],
        ["04-01-01", "100mm Hollow Blockwork", "m2", 500, null, null, null, null, null, null, null, null, null, null, null],
      ]);
      const ownerWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(ownerWb, ownerSheet, "Div 04 Masonry");
      XLSX.writeFile(ownerWb, ownerPath);

      const pricedSheet = XLSX.utils.aoa_to_sheet([
        ["ITEM", "Item Description", "UNIT", "QTY", "Material", "Acc.", "RFT", "Transp. and Other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP", "COST", "PRICE", "TRUE OR FALSE"],
        [
          "04-01-01",
          "100mm Hollow Blockwork",
          "m2",
          500,
          27.5,
          4.5,
          0,
          20.383333,
          0,
          { t: "n", v: 52.383333, f: "'Masonry Analysis'!F2" },
          { t: "n", v: 69, f: "ROUNDUP(J2*L2,0)" },
          1.31,
          { t: "n", v: 26191.67, f: "ROUND(J2*D2,2)" },
          { t: "n", v: 34500, f: "K2*D2" },
          true,
        ],
      ]);
      const detailSheet = XLSX.utils.aoa_to_sheet([
        ["Seq", "Description", "Unit", "Qty", "Rate", "Amount"],
        ["04.01.001", "Hollow Block + Mortar + Crew + Equip + QC", "m2", 1, 52.383333, 52.383333],
      ]);
      const pricedWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(pricedWb, pricedSheet, "Div 04 Masonry");
      XLSX.utils.book_append_sheet(pricedWb, detailSheet, "Masonry Analysis");
      XLSX.writeFile(pricedWb, pricedPath);

      const rawOut = execFileSync("node", ["scripts/inspect-priced-boq.mjs", ownerPath, pricedPath], {
        encoding: "utf8",
      });
      const report = JSON.parse(rawOut);
      expect(report.ownerHash).toMatch(/^[a-f0-9]{64}$/);
      expect(report.pricedHash).toMatch(/^[a-f0-9]{64}$/);
      expect(report.extraSheets).toEqual(["Masonry Analysis"]);
      expect(report.sheets[0].status).toBe("recognized");
      expect(report.sheets[0].items[0].status).toBe("detail-candidate");
      expect(report.sheets[0].items[0].code).toBe("04-01-01");
      expect(report.sheets[0].items[0].resources).toHaveLength(1);
      expect(report.sheets[0].items[0].flags).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("imports & reconciles 04-01-01 from Priced BOQ and exports OOXML-preserved owner_only / appendix / summary workbooks", async () => {
    const ownerSheet = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "Material", "Acc.", "RFT", "Transp. and Other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP", "COST", "PRICE", "TRUE OR FALSE"],
      ["04-01-01", "100mm Hollow Blockwork", "m2", 500, null, null, null, null, null, null, null, null, null, null, null],
      ["", "Section Total", "", "", "", "", "", "", "", "", "", "", "", { t: "n", v: 0, f: "SUM(N2:N2)" }, ""],
    ]);
    ownerSheet["!cols"] = [{ wch: 14 }, { wch: 42 }, { wch: 10 }, { wch: 12 }];
    ownerSheet["!merges"] = [{ s: { r: 2, c: 1 }, e: { r: 2, c: 2 } }];
    const ownerWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(ownerWb, ownerSheet, "Div 04 Masonry");
    const baseOwnerBytes = new Uint8Array(XLSX.write(ownerWb, { type: "array", bookType: "xlsx" }));

    // Inject explicit pageSetup, pageMargins, and cell style attribute into the owner OOXML fixture
    const ownerZip = await JSZip.loadAsync(baseOwnerBytes);
    const s1Xml = await ownerZip.file("xl/worksheets/sheet1.xml")!.async("string");
    const enrichedXml = s1Xml
      .replace('r="K2"', 'r="K2" s="0"')
      .replace('r="N2"', 'r="N2" s="0"')
      .replace(
        "</worksheet>",
        '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup orientation="landscape" paperSize="9"/></worksheet>',
      );
    ownerZip.file("xl/worksheets/sheet1.xml", enrichedXml);
    const ownerBytes = await ownerZip.generateAsync({ type: "uint8array" });

    const pricedSheet = XLSX.utils.aoa_to_sheet([
      ["ITEM", "Item Description", "UNIT", "QTY", "Material", "Acc.", "RFT", "Transp. and Other", "Sub.", "TOTAL", "TOTAL * OVERHEAD", "COMPANY MARK-UP", "COST", "PRICE", "TRUE OR FALSE"],
      [
        "04-01-01",
        "100mm Hollow Blockwork",
        "m2",
        500,
        27.5,
        4.5,
        0,
        20.383333,
        0,
        { t: "n", v: 52.383333, f: "'Masonry Analysis'!F2" },
        { t: "n", v: 69, f: "ROUNDUP(J2*L2,0)" },
        1.31,
        { t: "n", v: 26191.67, f: "ROUND(J2*D2,2)" },
        { t: "n", v: 34500, f: "K2*D2" },
        true,
      ],
    ]);
    const detailSheet = XLSX.utils.aoa_to_sheet([
      ["Seq", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["04.01.001", "Hollow Blockwork Composite", "m2", 1, 52.383333, 52.383333],
    ]);
    const pricedWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pricedWb, pricedSheet, "Div 04 Masonry");
    XLSX.utils.book_append_sheet(pricedWb, detailSheet, "Masonry Analysis");
    const pricedBytes = new Uint8Array(XLSX.write(pricedWb, { type: "array", bookType: "xlsx" }));

    // 1. Inspect & Reconcile
    const inspection = await parsePricedBoqAnalysisWorkbook({ pricedBytes, ownerBytes });
    expect(inspection.counts.detail_matched).toBe(1);
    expect(inspection.items[0]!.code).toBe("04-01-01");
    expect(inspection.items[0]!.sellingRate).toBe(69);
    expect(inspection.items[0]!.sellingAmount).toBe(34500);

    const reconciled = reconcilePricedBoqWithProject({
      inspection,
      boqItems: [
        {
          id: "boq-04-01-01",
          item_no: "04-01-01",
          description_ar: "100mm Hollow Blockwork",
          unit: "m2",
          quantity: 500,
          sheet_name: "Div 04 Masonry",
          is_group: false,
        },
      ],
      existingAnalysisItemIds: new Set(),
    });
    expect(reconciled[0]!.matchMethod).toBe("sheet_and_code");
    expect(reconciled[0]!.proposedSellingUnit).toBe(69);
    expect(reconciled[0]!.proposedResources).toHaveLength(1);

    // 2. OOXML-Preserved Export (owner_only)
    const ownerB64 = arrayBufferToBase64(ownerBytes.buffer.slice(ownerBytes.byteOffset, ownerBytes.byteOffset + ownerBytes.byteLength) as ArrayBuffer);
    const paSellingRates = new Map([["boq-04-01-01", 69]]);
    const paItemsByItemId = new Map([["boq-04-01-01", reconciled[0]!.proposedResources]]);
    const markupsByItemId = new Map([
      ["boq-04-01-01", { overhead_pct: 31, profit_pct: 0, pricing_policy: "additive_v2" as const, round_up_rate: true }],
    ]);
    const rows = [
      {
        id: "boq-04-01-01",
        item_no: "04-01-01",
        description_ar: "100mm Hollow Blockwork",
        unit: "m2",
        quantity: 500,
        is_group: false,
        sheet_name: "Div 04 Masonry",
        excel_row_index: 2,
        rate_cell_ref: "K2",
        total_cell_ref: "N2",
        rate_source: "analysis",
      },
    ];

    const exportedOnly = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: ownerB64,
      rows,
      paSellingRates,
      paItemsByItemId,
      markupsByItemId,
      mode: "owner_only",
    });
    expect(exportedOnly.preservation.preserved).toBe(true);
    expect(exportedOnly.preservation.nonWorksheetFilesChanged).toEqual([]);
    expect(exportedOnly.preservation.structuralDiffs).toEqual([]);
    expect(exportedOnly.preservation.unauthorizedCellChanges).toEqual([]);

    const outWb = XLSX.read(exportedOnly.bytes, { type: "array", cellFormula: true });
    expect(outWb.SheetNames).toEqual(["Div 04 Masonry"]);
    expect(outWb.Sheets["Div 04 Masonry"]!["K2"]?.v).toBe(69);
    expect(outWb.Sheets["Div 04 Masonry"]!["N2"]?.v).toBe(34500);
    expect(outWb.Sheets["Div 04 Masonry"]!["N3"]?.f).toBe("SUM(N2:N2)");

    // 3. OOXML-Preserved Export (owner_with_summary & owner_with_appendix)
    const exportedSummary = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: ownerB64,
      rows,
      paSellingRates,
      paItemsByItemId,
      markupsByItemId,
      mode: "owner_with_summary",
    });
    const summaryWb = XLSX.read(exportedSummary.bytes, { type: "array" });
    expect(summaryWb.SheetNames).toEqual(["Div 04 Masonry", "Direct_Cost_Summary"]);

    const exportedAppendix = await buildOoxmlPreservedOwnerWorkbook({
      originalWorkbookB64: ownerB64,
      rows,
      paSellingRates,
      paItemsByItemId,
      markupsByItemId,
      paRawRowsByItemId: paItemsByItemId,
      mode: "owner_with_appendix",
    });
    const appendixWb = XLSX.read(exportedAppendix.bytes, { type: "array" });
    expect(appendixWb.SheetNames).toEqual(["Div 04 Masonry", "Rate_Analysis_Appendix"]);
  });
});

it("detects direct-cost tables without markup and skips selling-only totals", async () => {
  const book = XLSX.utils.book_new();
  for (const [name, headings] of [
    ["cost", ["التكلفة المباشرة للوحدة", "الكمية - QTY", "البند - ITEM"]],
    ["sale", ["Total", "QTY", "ITEM"]],
  ] as const) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Title"], [...headings], [75, 2, "B01"]]), name);
  }
  const pricedBytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
  const result = await parsePricedBoqAnalysisWorkbook({ pricedBytes });
  expect(result.items.map(row => [row.sheetName, row.code, row.directUnitCost])).toEqual([["cost", "B01", 75]]);
});
