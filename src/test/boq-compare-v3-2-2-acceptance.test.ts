import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildMergePlan } from "../modules/boq-compare/engine/mergePlan";
import { applyMergeDecision, createEmptyChangeSet } from "../modules/boq-compare/engine/changeSet";
import { buildMultiWorkbookAlignment } from "../modules/boq-compare/engine/multiWorkbookAlignment";
import {
  buildMultiDiffCsv,
  buildMultiDiffHtml,
  buildMultiDiffJson,
  buildMultiDiffXlsxBuffer,
} from "../modules/boq-compare/export/multiReportExport";
import type { CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";

function makeWb(
  fileName: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  sheetName = "BOQ",
): CanonicalWorkbook {
  const sheet: CanonicalSheet = {
    name: sheetName,
    orderIndex: 0,
    isHidden: false,
    rowCount: rows.length,
    colCount: headers.length,
    headers,
    headerRowIndex: 0,
    rows: rows.map((arr, idx) => ({
      sourceRowIndex: idx + 1,
      cells: Object.fromEntries(
        arr.map((v, c) => [
          c,
          {
            address: `${String.fromCharCode(65 + c)}${idx + 2}`,
            colIndex: c,
            rowIndex: idx + 1,
            kind: typeof v === "number" ? "number" : "string",
            rawValue: v,
            displayText: String(v),
          },
        ]),
      ),
    })),
    mergedRanges: [],
    warnings: [],
  };
  return {
    id: `wb-${fileName}-${Math.random().toString(36).slice(2, 6)}`,
    sourceKind: "excel",
    fileName,
    sheets: [sheet],
    warnings: [],
    rowLimitWarning: false,
    createdAt: new Date().toISOString(),
  };
}

describe("V3.2.2 Acceptance Suite (M1, M2, M5, M7)", () => {
  it("M1: buildMergePlan rejects editing a row marked delete_row and conflicting cell decisions", () => {
    const wb = makeWb("Base.xlsx", ["Code", "Qty"], [["001", 10], ["002", 20]]);
    const sheet = wb.sheets[0]!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "del-1",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });
    cs = applyMergeDecision(cs, {
      diffId: "edit-deleted-1",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 99,
      formula: null,
    });

    const plan = buildMergePlan(sheet, cs);
    expect(plan.valid).toBe(false);
    expect(plan.issues.some((i) => i.code === "EDIT_DELETED_ROW")).toBe(true);

    // Conflicting decisions on same cell
    let csConflict = createEmptyChangeSet();
    csConflict = applyMergeDecision(csConflict, {
      diffId: "e1",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 50,
      formula: null,
    });
    csConflict = applyMergeDecision(csConflict, {
      diffId: "e2",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 75,
      formula: null,
    });
    const planConflict = buildMergePlan(sheet, csConflict);
    expect(planConflict.valid).toBe(false);
    expect(planConflict.issues.some((i) => i.code === "CONFLICTING_CELL_DECISIONS")).toBe(true);
  });

  it("M2: collision-proof JSON tuple keys prevent 'A | B' + 'C' colliding with 'A' + 'B | C' and preserve leading zeros", () => {
    const wb1 = makeWb("Ref.xlsx", ["Sec", "Code", "Val"], [
      ["A | B", "C", 100],
      ["A", "B | C", 200],
      ["001", "X", 10],
      ["1", "X", 20],
    ]);
    const wb2 = makeWb("New.xlsx", ["Sec", "Code", "Val"], [
      ["A | B", "C", 150],
      ["A", "B | C", 200],
      ["001", "X", 10],
      ["1", "X", 25],
    ]);

    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: wb1, sheetName: "BOQ", keyCols: [0, 1], valueCol: 2 },
      { id: "1", workbook: wb2, sheetName: "BOQ", keyCols: [0, 1], valueCol: 2 },
    ], 0);

    expect(res.counters.ambiguous).toBe(0);
    expect(res.counters.totalSlots).toBe(4);
    expect(res.counters.modified).toBe(2);
    expect(res.counters.identical).toBe(2);
  });

  it("M2: changing BOTH value AND formula sets both flags while counting ONCE in totalDiffItems", () => {
    const mk = (name: string, val: number, fx: string) => {
      const wb = makeWb(name, ["Code", "Total"], [["001", val]]);
      wb.sheets[0]!.rows[0]!.cells[1] = {
        address: "B2",
        colIndex: 1,
        rowIndex: 1,
        kind: "formula",
        rawValue: val,
        displayText: String(val),
        formula: fx,
      };
      return wb;
    };

    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: mk("A.xlsx", 1000, "=C2*D2"), sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "1", workbook: mk("B.xlsx", 1500, "=C2*150"), sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ], 0);

    expect(res.diffItems).toHaveLength(1);
    expect(res.diffItems[0]!.flags).toEqual(["value", "formula"]);
    expect(res.counters.formulaDiffs).toBe(1);
  });

  it("M5: exports CSV/JSON/HTML/XLSX safely neutralizing formula injection (=cmd) and preserving all rows", async () => {
    const wb1 = makeWb("Ref.xlsx", ["Code", "Desc", "Val"], [["001", "=SUM(A1:A2)", 100]]);
    const wb2 = makeWb("New.xlsx", ["Code", "Desc", "Val"], [["001", "<script>alert(1)</script>", 200]]);
    const panes = [
      { id: "0", workbook: wb1, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "1", workbook: wb2, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];
    const align = buildMultiWorkbookAlignment(panes, 0);

    const csv = buildMultiDiffCsv(panes, align);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(A1:A2)");

    const html = buildMultiDiffHtml(panes, align);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");

    const parsedJson = JSON.parse(buildMultiDiffJson(panes, align));
    expect(parsedJson.diffCount).toBe(2);

    const xlsxBuf = await buildMultiDiffXlsxBuffer(panes, align);
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(xlsxBuf);
    const ws = out.getWorksheet("Differences")!;
    expect(ws.rowCount).toBe(3); // 1 header + 2 cell diffs
    expect(String(ws.getCell("G2").value)).toBe("'=SUM(A1:A2)");
  });

  it("M7 Performance: aligns 4 workbooks x 10,000 rows x 12 columns (40,000 rows total) and records timing", () => {
    const headers = Array.from({ length: 12 }, (_, c) => `Col${c}`);
    const makeBig = (name: string, delta: number) =>
      makeWb(
        name,
        headers,
        Array.from({ length: 10000 }, (_, r) => [
          `KEY-${r}`,
          `Item ${r}`,
          ...Array.from({ length: 10 }, (_, c) => (c === 9 && r < 5000 ? r + delta : r + c)),
        ]),
      );

    const wbs = [
      makeBig("Ref.xlsx", 0),
      makeBig("OfferA.xlsx", 1),
      makeBig("OfferB.xlsx", 2),
      makeBig("OfferC.xlsx", 3),
    ];

    const t0 = performance.now();
    const res = buildMultiWorkbookAlignment(
      wbs.map((wb, i) => ({ id: String(i), workbook: wb, sheetName: "BOQ", keyCols: [0], valueCol: 11 })),
      0,
    );
    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
    console.info(`[M7 Benchmark] 4x10,000x12 aligned in ${elapsedMs}ms | diffs=${res.diffItems.length}`);

    expect(res.counters.totalSlots).toBe(10000);
    expect(res.diffItems).toHaveLength(5000);
  });
});
