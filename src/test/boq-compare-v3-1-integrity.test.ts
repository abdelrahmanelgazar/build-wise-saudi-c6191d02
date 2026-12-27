import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  applyMergeDecision,
  buildMergedXlsxBuffer,
  createEmptyChangeSet,
} from "../modules/boq-compare/engine/changeSet";
import {
  compareOneToMany,
  computeAllToAllMatrix,
} from "../modules/boq-compare/engine/multiFileCompare";
import { colIndexToLetter } from "../modules/boq-compare/engine/alignmentIndex";
import type { CanonicalCell, CanonicalRow, CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";

function makeCell(colIndex: number, rowIndex: number, raw: string | number, formula?: string): CanonicalCell {
  return {
    address: `${colIndexToLetter(colIndex)}${rowIndex + 1}`,
    colIndex,
    rowIndex,
    kind: formula ? "formula" : typeof raw === "number" ? "number" : "string",
    rawValue: raw,
    displayText: String(raw),
    ...(formula ? { formula, cachedResultState: "cached" } : {}),
  };
}

function makeRow(sourceRowIndex: number, values: Array<string | number>): CanonicalRow {
  return {
    sourceRowIndex,
    cells: Object.fromEntries(values.map((v, c) => [c, makeCell(c, sourceRowIndex, v)])),
  };
}

function makeSheet(
  name: string,
  headers: string[],
  rows: CanonicalRow[],
  headerRowIndex = 0,
): CanonicalSheet {
  return {
    name,
    orderIndex: 0,
    isHidden: false,
    rowCount: rows.length,
    colCount: headers.length,
    headers,
    headerRowIndex,
    rows,
    mergedRanges: [],
    warnings: [],
  };
}

function makeWorkbook(fileName: string, sheets: CanonicalSheet[]): CanonicalWorkbook {
  return {
    id: fileName,
    sourceKind: "excel",
    fileName,
    sheets,
    warnings: [],
    rowLimitWarning: false,
    createdAt: new Date().toISOString(),
  };
}

describe("Compare Center V3.1 — Data Integrity Acceptance Tests", () => {
  it("patches the exact row via sourceRowIndex when header is at row 14 and data starts at row 15 (fallback path)", async () => {
    // 0-based sourceRowIndex: 13 = Excel row 14 (header), 14 = Excel row 15 (Concrete), 15 = Excel row 16 (Steel)
    const baseSheet = makeSheet(
      "BOQ",
      ["Code", "Item", "Qty", "Rate"],
      [
        makeRow(14, ["1.1", "Concrete", 10, 250]),
        makeRow(15, ["1.2", "Steel", 20, 2800]),
        makeRow(16, ["1.3", "Paint", 50, 35]),
      ],
      13,
    );
    const targetSheet = makeSheet(
      "BOQ",
      ["Code", "Item", "Qty", "Rate"],
      [
        makeRow(14, ["1.1", "Concrete", 10, 270]),
        makeRow(15, ["1.2", "Steel", 20, 2800]),
        makeRow(16, ["1.3", "Paint", 50, 35]),
      ],
      13,
    );

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "d-concrete-rate",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 14, // Excel row 15 (array index 0!)
      rightRowIndex: 14,
      colIndex: 3, // Rate column
      value: 270,
      formula: null,
    });

    const outBuf = await buildMergedXlsxBuffer(baseSheet, targetSheet, cs);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(outBuf);
    const ws = wb.getWorksheet("BOQ")!;

    // Row 1 = Concrete (patched), Row 2 = Steel (untouched!), Row 3 = Paint (untouched!)
    expect(ws.getCell(1, 2).value).toBe("Concrete");
    expect(ws.getCell(1, 4).value).toBe(270);
    expect(ws.getCell(2, 2).value).toBe("Steel");
    expect(ws.getCell(2, 4).value).toBe(2800);
    expect(ws.getCell(3, 2).value).toBe("Paint");
    expect(ws.getCell(3, 4).value).toBe(35);
  });

  it("preserves ALL 3 sheets, formulas, styles, and untouched cells in lossless ExcelJS round-trip merge", async () => {
    const src = new ExcelJS.Workbook();

    const s1 = src.addWorksheet("Summary");
    s1.getCell("A1").value = "Project Total";
    s1.getCell("B1").value = { formula: "SUM(BOQ!D15:D16)", result: 58500 };

    const s2 = src.addWorksheet("BOQ");
    s2.getCell("A14").value = "Code";
    s2.getCell("B14").value = "Item";
    s2.getCell("C14").value = "Qty";
    s2.getCell("D14").value = "Rate";
    s2.getCell("A14").font = { bold: true };
    s2.getCell("A15").value = "1.1";
    s2.getCell("B15").value = "Concrete";
    s2.getCell("C15").value = 10;
    s2.getCell("D15").value = 250;
    s2.getCell("A16").value = "1.2";
    s2.getCell("B16").value = "Steel";
    s2.getCell("C16").value = 20;
    s2.getCell("D16").value = 2800;

    const s3 = src.addWorksheet("Notes");
    s3.getCell("A1").value = "Keep this sheet intact";

    const rawBytes = await src.xlsx.writeBuffer();
    const originalBuffer =
      rawBytes instanceof ArrayBuffer
        ? rawBytes
        : new Uint8Array(rawBytes as ArrayBufferLike).slice().buffer;

    const baseSheet = makeSheet(
      "BOQ",
      ["Code", "Item", "Qty", "Rate"],
      [
        makeRow(14, ["1.1", "Concrete", 10, 250]),
        makeRow(15, ["1.2", "Steel", 20, 2800]),
      ],
      13,
    );
    const targetSheet = makeSheet(
      "BOQ",
      ["Code", "Item", "Qty", "Rate"],
      [
        makeRow(14, ["1.1", "Concrete", 10, 295]),
        makeRow(15, ["1.2", "Steel", 20, 2800]),
      ],
      13,
    );

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "d-patch-1",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 14, // Excel row 15
      rightRowIndex: 14,
      colIndex: 3, // Col D
      value: 295,
      formula: null,
    });

    const mergedBuf = await buildMergedXlsxBuffer(baseSheet, targetSheet, cs, {
      originalWorkbookBuffer: originalBuffer,
    });

    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(mergedBuf);

    // ALL 3 sheets survived
    expect(reloaded.worksheets.map((w) => w.name)).toEqual(["Summary", "BOQ", "Notes"]);

    // Formula in Summary survived
    const summaryCell = reloaded.getWorksheet("Summary")!.getCell("B1").value as { formula: string };
    expect(summaryCell.formula).toBe("SUM(BOQ!D15:D16)");

    // Notes sheet survived
    expect(reloaded.getWorksheet("Notes")!.getCell("A1").value).toBe("Keep this sheet intact");

    // Target cell in BOQ row 15 col D updated, header style & row 16 untouched
    const boq = reloaded.getWorksheet("BOQ")!;
    expect(boq.getCell("A14").font?.bold).toBe(true);
    expect(boq.getCell("D15").value).toBe(295);
    expect(boq.getCell("D16").value).toBe(2800);
    expect(boq.getCell("B16").value).toBe("Steel");
  });

  it("blocks merged workbook export when unresolved conflicts exist", async () => {
    const sheet = makeSheet("BOQ", ["Code", "Rate"], [makeRow(1, ["1", 100])]);
    const cs = createEmptyChangeSet();

    await expect(
      buildMergedXlsxBuffer(sheet, sheet, cs, {
        unresolvedConflictIds: ["conflict-1", "conflict-2"],
      }),
    ).rejects.toThrow(/تعارضات غير محسومة/);

    // Resolving both conflicts unblocks export
    let resolved = applyMergeDecision(cs, {
      diffId: "conflict-1",
      action: "keep_left",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 100,
      formula: null,
    });
    resolved = applyMergeDecision(resolved, {
      diffId: "conflict-2",
      action: "keep_left",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 100,
      formula: null,
    });

    const out = await buildMergedXlsxBuffer(sheet, sheet, resolved, {
      unresolvedConflictIds: ["conflict-1", "conflict-2"],
    });
    expect(out.byteLength).toBeGreaterThan(0);
  });

  it("applies delete_row actions in descending order without shifting remaining targeted rows", async () => {
    const src = new ExcelJS.Workbook();
    const ws = src.addWorksheet("BOQ");
    ws.addRow(["Code", "Item"]); // Row 1 (0-based 0)
    ws.addRow(["A", "First"]);   // Row 2 (0-based 1)
    ws.addRow(["B", "Second"]);  // Row 3 (0-based 2)
    ws.addRow(["C", "Third"]);   // Row 4 (0-based 3)
    ws.addRow(["D", "Fourth"]);  // Row 5 (0-based 4)

    const rawBytes = await src.xlsx.writeBuffer();
    const originalBuffer =
      rawBytes instanceof ArrayBuffer
        ? rawBytes
        : new Uint8Array(rawBytes as ArrayBufferLike).slice().buffer;

    const sheet = makeSheet("BOQ", ["Code", "Item"], [
      makeRow(1, ["A", "First"]),
      makeRow(2, ["B", "Second"]),
      makeRow(3, ["C", "Third"]),
      makeRow(4, ["D", "Fourth"]),
    ]);

    // Delete Row 2 (index 1: "First") AND Row 4 (index 3: "Third")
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
      diffId: "del-3",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 3,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    const out = await buildMergedXlsxBuffer(sheet, sheet, cs, {
      originalWorkbookBuffer: originalBuffer,
    });
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(out);
    const outSheet = reloaded.getWorksheet("BOQ")!;

    expect(outSheet.getCell("A1").value).toBe("Code");
    expect(outSheet.getCell("A2").value).toBe("B");
    expect(outSheet.getCell("A3").value).toBe("D");
    expect(outSheet.rowCount).toBe(3);
  });

  it("multiFileCompare preserves duplicate keys (#2, #3) with zero row loss and supports composite keys", () => {
    const refSheet = makeSheet("Civil", ["Sec", "Code", "Desc", "Qty", "Rate"], [
      makeRow(1, ["01", "100", "Concrete Section A", 10, 250]),
      makeRow(2, ["02", "100", "Concrete Section B", 20, 250]),
    ]);
    const supASheet = makeSheet("Civil", ["Sec", "Code", "Desc", "Qty", "Rate"], [
      makeRow(1, ["01", "100", "Concrete Section A", 10, 240]),
      makeRow(2, ["02", "100", "Concrete Section B", 20, 260]),
    ]);
    const refWb = makeWorkbook("Owner.xlsx", [refSheet]);
    const supAWb = makeWorkbook("SupplierA.xlsx", [supASheet]);

    // Single key col (1 = Code) where "100" repeats twice -> MUST preserve both rows!
    const singleKeyRows = compareOneToMany({
      reference: refWb,
      targets: [supAWb],
      keyCol: 1,
      descCol: 2,
      valueCol: 4,
      sheetName: "Civil",
    });
    expect(singleKeyRows).toHaveLength(2);
    expect(singleKeyRows.some((r) => r.key === "100 #2" && r.isDuplicateKey === true)).toBe(true);

    // Composite key cols [0, 1] (Sec | Code) -> both keys are unique!
    const compositeRows = compareOneToMany({
      reference: refWb,
      targets: [supAWb],
      keyCols: [0, 1],
      descCol: 2,
      valueCol: 4,
      sheetName: "Civil",
    });
    expect(compositeRows).toHaveLength(2);
    expect(compositeRows.map((r) => r.key)).toEqual(["01 | 100", "02 | 100"]);
    expect(compositeRows.every((r) => !r.isDuplicateKey)).toBe(true);

    const matrix = computeAllToAllMatrix([refWb, supAWb], 1, 4, {
      keyCols: [0, 1],
      sheetName: "Civil",
    });
    expect(matrix).toEqual([
      { leftName: "Owner.xlsx", rightName: "SupplierA.xlsx", sharedKeys: 2, differentKeys: 2 },
    ]);
  });
});
