import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseWorkbookArrayBuffer } from "../modules/boq-compare/adapters/excelAdapter";
import { buildAlignmentIndex } from "../modules/boq-compare/engine/alignmentIndex";
import {
  applyMergeDecision,
  buildMergedXlsxBuffer,
  computeBufferSha256,
  createEmptyChangeSet,
} from "../modules/boq-compare/engine/changeSet";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import {
  compareOneToMany,
  computeAllToAllMatrix,
} from "../modules/boq-compare/engine/multiFileCompare";
import { autoMapColumns } from "../modules/boq-compare";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";
import type { CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";

async function toArrayBuffer(wb: ExcelJS.Workbook): Promise<ArrayBuffer> {
  const raw = await wb.xlsx.writeBuffer();
  return raw instanceof ArrayBuffer
    ? raw
    : new Uint8Array(raw as ArrayBufferLike).slice().buffer;
}

function compareAndAlign(
  leftBuf: ArrayBuffer,
  leftName: string,
  rightBuf: ArrayBuffer,
  rightName: string,
  sheetName: string,
  keyRole: "item_code" = "item_code",
) {
  const leftWb = parseWorkbookArrayBuffer({ buffer: leftBuf, fileName: leftName });
  const rightWb = parseWorkbookArrayBuffer({ buffer: rightBuf, fileName: rightName });
  const leftSheet = leftWb.sheets.find((s) => s.name === sheetName)!;
  const rightSheet = rightWb.sheets.find((s) => s.name === sheetName)!;
  const mappings = autoMapColumns(leftSheet, rightSheet);
  const keyMap = mappings.find((m) => m.canonicalRole === keyRole)!;
  const result = runCompareEngine({
    leftWorkbook: leftWb,
    rightWorkbook: rightWb,
    config: {
      ...DEFAULT_COMPARE_CONFIG,
      leftSheetName: sheetName,
      rightSheetName: sheetName,
      keyColIndicesLeft: [keyMap.leftColIndex!],
      keyColIndicesRight: [keyMap.rightColIndex!],
      columnMappings: mappings,
    },
  });
  const alignment = buildAlignmentIndex(leftSheet, rightSheet, result);
  return { leftWb, rightWb, leftSheet, rightSheet, result, alignment };
}

function makeSimpleWorkbook(
  fileName: string,
  sheetName: string,
  headers: string[],
  dataRows: Array<Array<string | number>>,
): CanonicalWorkbook {
  const sheet: CanonicalSheet = {
    name: sheetName,
    orderIndex: 0,
    isHidden: false,
    rowCount: dataRows.length,
    colCount: headers.length,
    headers,
    headerRowIndex: 0,
    rows: dataRows.map((arr, r) => ({
      sourceRowIndex: r + 1,
      cells: Object.fromEntries(
        arr.map((v, c) => [
          c,
          {
            address: `${String.fromCharCode(65 + c)}${r + 2}`,
            colIndex: c,
            rowIndex: r + 1,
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
    id: fileName,
    sourceKind: "excel",
    fileName,
    sheets: [sheet],
    warnings: [],
    rowLimitWarning: false,
    createdAt: new Date().toISOString(),
  };
}

describe("Compare Center V3.1.1 — End-to-End XLSX Data Integrity Suite", () => {
  it("1. Range starting at A1 patches exact cell and leaves untouched cells intact", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]);
    lw.addRow(["001", "Concrete", 10]);
    lw.addRow(["002", "Steel", 20]);

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["001", "Concrete", 15]);
    rw.addRow(["002", "Steel", 20]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");

    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "C2")!;
    expect(qtyDiff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 15,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
      expectedWorkbookFileName: "L.xlsx",
      sourceWorkbookFileName: "L.xlsx",
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect(ws.getCell("C2").value).toBe(15);
    expect(ws.getCell("C3").value).toBe(20);
    expect(ws.getCell("B2").value).toBe("Concrete");
  });

  it("2. Range starting at A14 preserves row offset across parse -> compare -> merge -> reload", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.getCell("A14").value = "Item Code";
    lw.getCell("B14").value = "Description";
    lw.getCell("C14").value = "Quantity";
    lw.getCell("A15").value = "001";
    lw.getCell("B15").value = "Concrete";
    lw.getCell("C15").value = 10;

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.getCell("A14").value = "Item Code";
    rw.getCell("B14").value = "Description";
    rw.getCell("C14").value = "Quantity";
    rw.getCell("A15").value = "001";
    rw.getCell("B15").value = "Concrete";
    rw.getCell("C15").value = 15;

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");

    expect(leftSheet.headerRowIndex).toBe(13);
    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "C15")!;
    expect(qtyDiff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 15,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect(ws.getCell("C15").value).toBe(15);
    expect(ws.getCell("C2").value).toBeNull();
  });

  it("3. Range starting at C14:E15 (reviewer reproduction!) writes 15 to E15 and leaves C2 EMPTY", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.getCell("C14").value = "Item Code";
    lw.getCell("D14").value = "Description";
    lw.getCell("E14").value = "Quantity";
    lw.getCell("C15").value = "001";
    lw.getCell("D15").value = "Concrete";
    lw.getCell("E15").value = 10;

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.getCell("C14").value = "Item Code";
    rw.getCell("D14").value = "Description";
    rw.getCell("E14").value = "Quantity";
    rw.getCell("C15").value = "001";
    rw.getCell("D15").value = "Concrete";
    rw.getCell("E15").value = 15;

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");

    expect(leftSheet.originRowIndex).toBe(13);
    expect(leftSheet.originColIndex).toBe(2);
    expect(leftSheet.headerRowIndex).toBe(13);
    expect(leftSheet.rows[0]!.sourceRowIndex).toBe(14);
    expect(leftSheet.rows[0]!.cells[4]?.address).toBe("E15");

    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "E15")!;
    expect(qtyDiff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 15,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    // CRITICAL REVIEWER ASSERTIONS:
    expect(ws.getCell("E15").value).toBe(15);
    expect(ws.getCell("C2").value).toBeNull();
    expect(ws.getCell("C15").value).toBe("001");
    expect(ws.getCell("D15").value).toBe("Concrete");
  });

  it("4. Range starting at H50 detects header at row 50 and patches J51 accurately", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.getCell("H50").value = "Item Code";
    lw.getCell("I50").value = "Description";
    lw.getCell("J50").value = "Quantity";
    lw.getCell("H51").value = "A-01";
    lw.getCell("I51").value = "Excavation";
    lw.getCell("J51").value = 100;

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.getCell("H50").value = "Item Code";
    rw.getCell("I50").value = "Description";
    rw.getCell("J50").value = "Quantity";
    rw.getCell("H51").value = "A-01";
    rw.getCell("I51").value = "Excavation";
    rw.getCell("J51").value = 250;

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");

    expect(leftSheet.headerRowIndex).toBe(49);
    const diff = alignment.diffItems.find((d) => d.leftAddress === "J51")!;
    expect(diff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: diff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[diff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[diff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: diff.leftColIndex ?? diff.colIndex,
      value: 250,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect(ws.getCell("J51").value).toBe(250);
    expect(ws.getCell("H51").value).toBe("A-01");
    expect(ws.getCell("C2").value).toBeNull();
  });

  it("5. Multi-row title banner above table is preserved untouched", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.getCell("A1").value = "MINISTRY OF HEALTH";
    lw.getCell("A2").value = "RIYADH HOSPITAL BOQ";
    lw.getCell("A3").value = "REV.00";
    lw.getCell("A5").value = "Item Code";
    lw.getCell("B5").value = "Description";
    lw.getCell("C5").value = "Quantity";
    lw.getCell("A6").value = "1";
    lw.getCell("B6").value = "Concrete";
    lw.getCell("C6").value = 50;

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.getCell("A1").value = "MINISTRY OF HEALTH";
    rw.getCell("A2").value = "RIYADH HOSPITAL BOQ";
    rw.getCell("A3").value = "REV.01";
    rw.getCell("A5").value = "Item Code";
    rw.getCell("B5").value = "Description";
    rw.getCell("C5").value = "Quantity";
    rw.getCell("A6").value = "1";
    rw.getCell("B6").value = "Concrete";
    rw.getCell("C6").value = 75;

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const diff = alignment.diffItems.find((d) => d.leftAddress === "C6")!;
    expect(diff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: diff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[diff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[diff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: diff.leftColIndex ?? diff.colIndex,
      value: 75,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect(ws.getCell("A1").value).toBe("MINISTRY OF HEALTH");
    expect(ws.getCell("A2").value).toBe("RIYADH HOSPITAL BOQ");
    expect(ws.getCell("C6").value).toBe(75);
  });

  it("6. Preserves ALL 5 sheets, formulas, bold styles, and untouched cells", async () => {
    const l = new ExcelJS.Workbook();
    l.addWorksheet("Cover").getCell("A1").value = "Cover Page";
    const sSum = l.addWorksheet("Summary");
    sSum.getCell("B1").value = { formula: "SUM(BOQ!C2:C3)", result: 30 };
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]);
    lw.getCell("A1").font = { bold: true };
    lw.addRow(["001", "Concrete", 10]);
    lw.addRow(["002", "Steel", 20]);
    l.addWorksheet("Rates").getCell("A1").value = 2800;
    l.addWorksheet("Notes").getCell("A1").value = "Keep me intact";

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["001", "Concrete", 12]);
    rw.addRow(["002", "Steel", 20]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const diff = alignment.diffItems.find((d) => d.leftAddress === "C2")!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: diff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[diff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[diff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: diff.leftColIndex ?? diff.colIndex,
      value: 12,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    expect(out.worksheets.map((w) => w.name)).toEqual(["Cover", "Summary", "BOQ", "Rates", "Notes"]);
    expect((out.getWorksheet("Summary")!.getCell("B1").value as { formula: string }).formula).toBe(
      "SUM(BOQ!C2:C3)",
    );
    expect(out.getWorksheet("BOQ")!.getCell("A1").font?.bold).toBe(true);
    expect(out.getWorksheet("BOQ")!.getCell("C2").value).toBe(12);
    expect(out.getWorksheet("BOQ")!.getCell("C3").value).toBe(20);
    expect(out.getWorksheet("Rates")!.getCell("A1").value).toBe(2800);
    expect(out.getWorksheet("Notes")!.getCell("A1").value).toBe("Keep me intact");
  });

  it("7. Deletes row between two items and shrinks SUM formula range", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["A", "First", 10]);                      // R2
    lw.addRow(["B", "DeleteMe", 20]);                   // R3
    lw.addRow(["C", "Third", 30]);                      // R4
    lw.addRow(["Total", "", { formula: "SUM(C2:C4)", result: 60 }]); // R5

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const leftSheet = leftWb.sheets[0]!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "del-B",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 2, // 0-based = Excel row 3 ("B", "DeleteMe")
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, leftSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect(ws.getCell("A2").value).toBe("A");
    expect(ws.getCell("A3").value).toBe("C");
    expect(ws.getCell("A4").value).toBe("Total");
    expect((ws.getCell("C4").value as { formula: string }).formula).toBe("SUM(C2:C3)");
  });

  it("8. Inserts added row BEFORE Total row and expands SUM formula range", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["A", "First", 10]);                      // R2
    lw.addRow(["B", "Second", 20]);                     // R3
    lw.addRow(["Total", "", { formula: "SUM(C2:C3)", result: 30 }]); // R4

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["A", "First", 10]);
    rw.addRow(["B", "Second", 20]);
    rw.addRow(["C", "Added Item", 50]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
    expect(addDiff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: addDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: alignment.slots[addDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    // Added row MUST be inserted at R4 BEFORE Total (now R5)!
    expect(ws.getCell("A4").value).toBe("C");
    expect(ws.getCell("C4").value).toBe(50);
    expect(ws.getCell("A5").value).toBe("Total");
    expect((ws.getCell("C5").value as { formula: string }).formula).toBe("SUM(C2:C4)");
  });

  it("9. Reordered duplicate item codes in multiFileCompare are NEVER auto-matched by position", () => {
    const oldWb = makeSimpleWorkbook("Old.xlsx", "BOQ", ["Code", "Desc", "Qty"], [
      ["001", "Concrete", 10],
      ["001", "Steel", 20],
    ]);
    const newWb = makeSimpleWorkbook("New.xlsx", "BOQ", ["Code", "Desc", "Qty"], [
      ["001", "Steel", 20],
      ["001", "Concrete", 15],
    ]);

    const rows = compareOneToMany({
      reference: oldWb,
      targets: [newWb],
      keyCol: 0,
      descCol: 1,
      valueCol: 2,
    });

    // Zero row loss (all 4 rows preserved for manual review!)
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.needsManualReview === true)).toBe(true);
    expect(rows.every((r) => r.lowestSource === null)).toBe(true);
    expect(rows.every((r) => r.offers.every((o) => o.status === "ambiguous"))).toBe(true);

    // With composite key [0, 1] (Code | Desc) -> unambiguous exact match!
    const composite = compareOneToMany({
      reference: oldWb,
      targets: [newWb],
      keyCols: [0, 1],
      descCol: 1,
      valueCol: 2,
    });
    expect(composite).toHaveLength(2);
    expect(composite.every((r) => r.needsManualReview === false)).toBe(true);
    const concrete = composite.find((r) => r.key === "001 | Concrete")!;
    expect(concrete.refValue).toBe(10);
    expect(concrete.offers[0]!.value).toBe(15);

    const matrix = computeAllToAllMatrix([oldWb, newWb], 0, 2);
    expect(matrix[0]!.ambiguousKeys).toBe(1);
    expect(matrix[0]!.sharedKeys).toBe(0);
  });

  it("10. Rejects missing sheet, mismatched workbook identity, and wrong-sheet decisions", async () => {
    const l = new ExcelJS.Workbook();
    l.addWorksheet("ActualSheet").addRow(["Item Code", "Quantity"]);
    const lBuf = await toArrayBuffer(l);
    const fakeSheet = makeSimpleWorkbook("L.xlsx", "WrongSheet", ["Item Code", "Quantity"], [["1", 10]]).sheets[0]!;

    // Missing sheet MUST throw (never silently fall back to worksheets[0])
    await expect(
      buildMergedXlsxBuffer(fakeSheet, fakeSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: lBuf,
      }),
    ).rejects.toThrow(/WrongSheet/);

    // Stale workbook identity MUST throw
    await expect(
      buildMergedXlsxBuffer(fakeSheet, fakeSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: lBuf,
        expectedWorkbookFileName: "NewPaste.xlsx",
        sourceWorkbookFileName: "OldFile.xlsx",
      }),
    ).rejects.toThrow(/عدم تطابق هوية المصنف/);

    // Decision for a different sheet MUST throw
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "bad-sheet",
      action: "accept_right",
      sheetName: "OtherSheet",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 99,
      formula: null,
    });
    await expect(buildMergedXlsxBuffer(fakeSheet, fakeSheet, cs)).rejects.toThrow(/OtherSheet/);
  });

  it("11. Different column order between Left and Right writes to LEFT's matching column", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.getCell("C14").value = "Item Code";
    lw.getCell("D14").value = "Description";
    lw.getCell("E14").value = "Quantity";
    lw.getCell("C15").value = "001";
    lw.getCell("D15").value = "Concrete";
    lw.getCell("E15").value = 10;

    // Right workbook has DIFFERENT column order: [Quantity, Item Code, Description] at A1
    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description"]);
    rw.addRow([99, "001", "Concrete"]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");

    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "E15")!;
    expect(qtyDiff).toBeDefined();
    expect(qtyDiff.leftColIndex).toBe(4); // Col E
    expect(qtyDiff.rightColIndex).toBe(0); // Col A

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex!,
      value: 99,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect(ws.getCell("E15").value).toBe(99);
    expect(ws.getCell("C15").value).toBe("001");
    expect(ws.getCell("A15").value).toBeNull();
  });

  it("12. Blocks export when unresolved conflicts exist and unblocks once resolved", async () => {
    const wb = makeSimpleWorkbook("L.xlsx", "BOQ", ["Item Code", "Quantity"], [["1", 10]]);
    const sheet = wb.sheets[0]!;
    const cs = createEmptyChangeSet();

    await expect(
      buildMergedXlsxBuffer(sheet, sheet, cs, {
        unresolvedConflictIds: ["c-1", "c-2"],
      }),
    ).rejects.toThrow(/تعارضات غير محسومة/);

    let resolved = applyMergeDecision(cs, {
      diffId: "c-1",
      action: "keep_left",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 10,
      formula: null,
    });
    resolved = applyMergeDecision(resolved, {
      diffId: "c-2",
      action: "keep_left",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: 10,
      formula: null,
    });
    const out = await buildMergedXlsxBuffer(sheet, sheet, resolved, {
      unresolvedConflictIds: ["c-1", "c-2"],
    });
    expect(out.byteLength).toBeGreaterThan(0);
  });

  it("13. V3.1.2 P0.1: Adds row with DIFFERENT column order using ColumnMapping (002 | Steel | 25)", async () => {
    // Original: Item Code | Description | Quantity
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]);
    lw.addRow(["001", "Concrete", 10]);

    // Addendum: Quantity | Item Code | Description
    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description"]);
    rw.addRow([10, "001", "Concrete"]);
    rw.addRow([25, "002", "Steel"]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "Orig.xlsx", rBuf, "Add.xlsx", "BOQ");
    const mappings = autoMapColumns(leftSheet, rightSheet);

    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
    expect(addDiff).toBeDefined();

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: addDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: alignment.slots[addDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
      columnMappings: mappings,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    expect(ws.getCell("A2").value).toBe("001");
    expect(ws.getCell("B2").value).toBe("Concrete");
    expect(ws.getCell("C2").value).toBe(10);
    // CRITICAL REVIEWER ASSERTION:
    expect(ws.getCell("A3").value).toBe("002");
    expect(ws.getCell("B3").value).toBe("Steel");
    expect(ws.getCell("C3").value).toBe(25);
  });

  it("14. V3.1.2 P0.2: Recalculates SUM(C2:C4) cached result from 60 -> 65 and sets fullCalcOnLoad", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["001", "Concrete", 10]);                 // R2
    lw.addRow(["002", "Steel", 20]);                    // R3
    lw.addRow(["003", "Brick", 30]);                    // R4
    lw.addRow(["Total", "", { formula: "SUM(C2:C4)", result: 60 }]); // R5

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["001", "Concrete", 15]);
    rw.addRow(["002", "Steel", 20]);
    rw.addRow(["003", "Brick", 30]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "C2")!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 15,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    expect(ws.getCell("C2").value).toBe(15);
    const totalCell = ws.getCell("C5").value as { formula: string; result?: number };
    expect(totalCell.formula).toBe("SUM(C2:C4)");
    expect(totalCell.result).toBe(65);
    // Verify OOXML xl/workbook.xml actually carries fullCalcOnLoad="1" (ExcelJS skips hydrating it on load)
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(merged);
    const workbookXml = await zip.file("xl/workbook.xml")!.async("string");
    expect(workbookXml).toMatch(/<calcPr[^>]*fullCalcOnLoad="1"/);
  });

  it("15. V3.1.2 P0.2/P0.3: Recalculates AVERAGE/ROUND/multi-range SUM and strips stale cache on unsupported formulas", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["001", "A", 10]);                        // R2
    lw.addRow(["002", "B", 20]);                        // R3
    lw.addRow(["AVG", "", { formula: "AVERAGE($C$2:$C$3)", result: 15 }]); // R4
    lw.addRow(["MULTI", "", { formula: "SUM(C2:C2,C3:C3)", result: 30 }]); // R5
    lw.addRow(["RND", "", { formula: "ROUND(C2/3, 2)", result: 3.33 }]);   // R6
    lw.addRow(["XSHEET", "", { formula: "OtherSheet!A1", result: 999 }]);  // R7

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["001", "A", 30]);
    rw.addRow(["002", "B", 20]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "C2")!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 30,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    expect((ws.getCell("C4").value as { result?: number }).result).toBe(25); // (30+20)/2
    expect((ws.getCell("C5").value as { result?: number }).result).toBe(50); // 30+20
    expect((ws.getCell("C6").value as { result?: number }).result).toBe(10); // ROUND(30/3, 2)
    // Unsupported cross-sheet formula MUST NOT keep stale cached result 999!
    expect((ws.getCell("C7").value as { result?: number }).result).toBeUndefined();
  });

  it("16. V3.1.2 P0.4: Rejects two different files sharing the exact same filename via SHA-256 fingerprint", async () => {
    const wbA = new ExcelJS.Workbook();
    wbA.addWorksheet("BOQ").addRow(["Item Code", "Quantity"]);
    const bufA = await toArrayBuffer(wbA);
    const shaA = await computeBufferSha256(bufA);

    const wbB = new ExcelJS.Workbook();
    const wsB = wbB.addWorksheet("BOQ");
    wsB.addRow(["Item Code", "Quantity"]);
    wsB.addRow(["DIFFERENT", 999]);
    const bufB = await toArrayBuffer(wbB);
    const shaB = await computeBufferSha256(bufB);

    expect(shaA).not.toBe(shaB);

    const sheet = makeSimpleWorkbook("BOQ.xlsx", "BOQ", ["Item Code", "Quantity"], [["1", 10]]).sheets[0]!;
    await expect(
      buildMergedXlsxBuffer(sheet, sheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: bufB,
        expectedWorkbookFileName: "BOQ.xlsx",
        sourceWorkbookFileName: "BOQ.xlsx",
        expectedWorkbookSha256: shaA,
        sourceWorkbookSha256: shaB,
      }),
    ).rejects.toThrow(/SHA-256/);
  });

  it("17. V3.1.3: Deleting Steel row updates Masonry formula C4*D4 -> C3*D3 and Total 6,000 -> 4,000", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]); // R2
    lw.addRow(["002", "Steel", 20, 100, { formula: "C3*D3", result: 2000 }]);    // R3
    lw.addRow(["003", "Masonry", 30, 100, { formula: "C4*D4", result: 3000 }]);  // R4
    lw.addRow(["Total", "", "", "", { formula: "SUM(E2:E4)", result: 6000 }]);   // R5

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const leftSheet = leftWb.sheets[0]!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "del-steel",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 2, // 0-based = Excel row 3 (Steel)
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, leftSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    expect((ws.getCell("E2").value as { formula: string; result?: number }).result).toBe(1000);
    // Masonry shifted R4 -> R3, its formula MUST be C3*D3 = 3000!
    const masonryTotal = ws.getCell("E3").value as { formula: string; result?: number };
    expect(masonryTotal.formula).toBe("C3*D3");
    expect(masonryTotal.result).toBe(3000);
    // Grand total MUST be SUM(E2:E3) = 4000!
    const grandTotal = ws.getCell("E4").value as { formula: string; result?: number };
    expect(grandTotal.formula).toBe("SUM(E2:E3)");
    expect(grandTotal.result).toBe(4000);
  });

  it("preserves referenced item identity when deleting and adding rows in one merge", async () => {
    const original = new ExcelJS.Workbook();
    const sheet = original.addWorksheet("BOQ");
    sheet.addRows([
      ["Item Code", "Description", "Quantity", "Rate", "Total"],
      ["001", "Concrete", 10, 100, 1000],
      ["002", "Steel", 20, 200, 4000],
      ["003", "Brick", 30, 300, 9000],
    ]);
    const revised = new ExcelJS.Workbook();
    revised.addWorksheet("BOQ").addRows([
      ["Item Code", "Description", "Quantity", "Rate", "Total"],
      ["002", "Steel", 20, 200, 4000],
      ["003", "Brick", 30, 300, 9000],
      ["004", "Extra", 5, null, { formula: "C4*D2", result: 1000 }],
    ]);
    const originalBuffer = await toArrayBuffer(original);
    const revisedBuffer = await toArrayBuffer(revised);
    const left = parseWorkbookArrayBuffer({ buffer: originalBuffer, fileName: "L.xlsx" }).sheets[0]!;
    const right = parseWorkbookArrayBuffer({ buffer: revisedBuffer, fileName: "R.xlsx" }).sheets[0]!;
    let decisions = createEmptyChangeSet();
    decisions = applyMergeDecision(decisions, { diffId: "delete", action: "delete_row", sheetName: "BOQ", leftRowIndex: 1, rightRowIndex: null, colIndex: null, value: null, formula: null });
    decisions = applyMergeDecision(decisions, { diffId: "add", action: "accept_right", sheetName: "BOQ", leftRowIndex: null, rightRowIndex: 3, colIndex: null, value: null, formula: null });
    const merged = await buildMergedXlsxBuffer(left, right, decisions, {
      originalWorkbookBuffer: originalBuffer,
      columnMappings: autoMapColumns(left, right),
      rightToLeftRowMap: new Map([[2, 3], [3, 4]]),
    });
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(merged);
    expect(reopened.getWorksheet("BOQ")!.getCell("E4").value).toMatchObject({ formula: "C4*D2", result: 1000 });
  });

  it("18. V3.1.3: Translates added-row formula A3*D3 -> C3*D3 = 2,500 across different column order", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]);
    lw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]);

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]);
    rw.addRow([10, "001", "Concrete", 100, { formula: "A2*D2", result: 1000 }]);
    rw.addRow([25, "002", "Steel", 100, { formula: "A3*D3", result: 2500 }]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const mappings = autoMapColumns(leftSheet, rightSheet);

    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: addDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: alignment.slots[addDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
      columnMappings: mappings,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    expect(ws.getCell("A3").value).toBe("002");
    expect(ws.getCell("B3").value).toBe("Steel");
    expect(ws.getCell("C3").value).toBe(25);
    expect(ws.getCell("D3").value).toBe(100);
    const total = ws.getCell("E3").value as { formula: string; result?: number };
    expect(total.formula).toBe("C3*D3");
    expect(total.result).toBe(2500);
  });

  it("19. V3.1.3: Evaluates IF(C2>0,20,0) inside SUM(C2:C4) to exact total 65", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["001", "Concrete", 10]);                 // R2
    lw.addRow(["002", "Conditional", { formula: "IF(C2>0,20,0)", result: 20 }]); // R3
    lw.addRow(["003", "Masonry", 30]);                  // R4
    lw.addRow(["Total", "", { formula: "SUM(C2:C4)", result: 60 }]); // R5

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["001", "Concrete", 15]);
    rw.addRow(["002", "Conditional", { formula: "IF(C2>0,20,0)", result: 20 }]);
    rw.addRow(["003", "Masonry", 30]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "C2")!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 15,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect((ws.getCell("C3").value as { result?: number }).result).toBe(20);
    expect((ws.getCell("C5").value as { result?: number }).result).toBe(65);
  });

  it("20. V3.1.3: Recalculates Total placed ABOVE its data rows via topological sort (50 -> 60)", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["Total", "", { formula: "SUM(C3:C4)", result: 50 }]); // R2 (ABOVE data!)
    lw.addRow(["001", "Concrete", 20]);                 // R3
    lw.addRow(["002", "Steel", 30]);                    // R4

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity"]);
    rw.addRow(["Total", "", { formula: "SUM(C3:C4)", result: 60 }]);
    rw.addRow(["001", "Concrete", 30]);
    rw.addRow(["002", "Steel", 30]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const qtyDiff = alignment.diffItems.find((d) => d.leftAddress === "C3")!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: qtyDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[qtyDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: alignment.slots[qtyDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: qtyDiff.leftColIndex ?? qtyDiff.colIndex,
      value: 30,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    expect((ws.getCell("C2").value as { result?: number }).result).toBe(60);
  });

  it("21. V3.1.3: Unsupported formula inside SUM POISONS total (never emits silent partial total 45)", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["001", "Concrete", 15]);                 // R2
    lw.addRow(["002", "Magic", { formula: "UNSUPPORTED_FN(C2)", result: 20 }]); // R3
    lw.addRow(["003", "Masonry", 30]);                  // R4
    lw.addRow(["Total", "", { formula: "SUM(C2:C4)", result: 65 }]); // R5

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const leftSheet = leftWb.sheets[0]!;

    const merged = await buildMergedXlsxBuffer(leftSheet, leftSheet, createEmptyChangeSet(), {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;
    // Both C3 (unsupported) AND C5 (SUM depending on C3) MUST have result stripped (undefined)!
    expect((ws.getCell("C3").value as { result?: number }).result).toBeUndefined();
    expect((ws.getCell("C5").value as { result?: number }).result).toBeUndefined();
  });

  it("22. V3.1.3: Detects circular reference and blocks export with explicit error", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Value"]);
    lw.addRow(["A", { formula: "B3+1", result: 1 }]);
    lw.addRow(["B", { formula: "B2+1", result: 2 }]);

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const leftSheet = leftWb.sheets[0]!;

    await expect(
      buildMergedXlsxBuffer(leftSheet, leftSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: lBuf,
      }),
    ).rejects.toThrow(/مرجع دائري/);
  });

  it("23. V3.1.4: Reordered Concrete & Steel rows translate =C4*D3 -> =C4*D2 = 500 via rightToLeftRowMap", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]); // R2
    lw.addRow(["002", "Steel", 20, 200, { formula: "C3*D3", result: 4000 }]);    // R3

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    rw.addRow(["002", "Steel", 20, 200, { formula: "C2*D2", result: 4000 }]);    // R2 (swapped!)
    rw.addRow(["001", "Concrete", 10, 100, { formula: "C3*D3", result: 1000 }]); // R3 (swapped!)
    rw.addRow(["003", "Extra Concrete", 5, 0, { formula: "C4*D3", result: 500 }]); // R4 -> refs Concrete R3!

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const mappings = autoMapColumns(leftSheet, rightSheet);

    const rightToLeftRowMap = new Map<number, number>();
    for (const slot of alignment.slots) {
      if (slot.leftRow && slot.rightRow) {
        rightToLeftRowMap.set(slot.rightRow.sourceRowIndex + 1, slot.leftRow.sourceRowIndex + 1);
      }
    }

    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: addDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: alignment.slots[addDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
      columnMappings: mappings,
      rightToLeftRowMap,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    const extraTotal = ws.getCell("E4").value as { formula: string; result?: number };
    expect(extraTotal.formula).toBe("C4*D2");
    expect(extraTotal.result).toBe(500);
  });

  it("24. V3.1.4: Cross-sheet ref Summary!A1 = BOQ!E4 updates to BOQ!E3 when Steel row is deleted", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]); // R2
    lw.addRow(["002", "Steel", 20, 100, { formula: "C3*D3", result: 2000 }]);    // R3
    lw.addRow(["003", "Masonry", 30, 100, { formula: "C4*D4", result: 3000 }]);  // R4
    lw.addRow(["Total", "", "", "", { formula: "SUM(E2:E4)", result: 6000 }]);   // R5

    const sumWs = l.addWorksheet("Summary");
    sumWs.getCell("A1").value = { formula: "BOQ!E4", result: 3000 };

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const leftSheet = leftWb.sheets.find((s) => s.name === "BOQ")!;

    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "del-steel-xsheet",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 2, // Excel row 3 (Steel)
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    const merged = await buildMergedXlsxBuffer(leftSheet, leftSheet, cs, {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const summaryRef = out.getWorksheet("Summary")!.getCell("A1").value as { formula: string };
    expect(summaryRef.formula).toBe("BOQ!E3");
  });

  it("25. V3.1.4: ROUND(-2.5, 0) equals -3 matching Excel round-half-away-from-zero", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Value"]);
    lw.addRow(["NEG", { formula: "ROUND(-2.5,0)", result: 0 }]);

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const merged = await buildMergedXlsxBuffer(leftWb.sheets[0]!, leftWb.sheets[0]!, createEmptyChangeSet(), {
      originalWorkbookBuffer: lBuf,
    });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    expect((out.getWorksheet("BOQ")!.getCell("B2").value as { result?: number }).result).toBe(-3);
  });

  it("26. V3.1.4: Blocks export when an added row formula references an unmapped column", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Quantity"]);
    lw.addRow(["001", 10]);

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Quantity", "UnmappedFactor"]);
    rw.addRow(["001", 10, 2]);
    rw.addRow(["002", { formula: "C3*10", result: 20 }, 2]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const mappings = autoMapColumns(leftSheet, rightSheet);

    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: addDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: alignment.slots[addDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: null,
      value: null,
      formula: null,
    });

    await expect(
      buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
        originalWorkbookBuffer: lBuf,
        columnMappings: mappings,
      }),
    ).rejects.toThrow(/عمود غير مربوط/);
  });

  it("27. V3.1.4: Blocks export when a formula directly references a deleted row", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Value"]);
    lw.addRow(["A", 10]);
    lw.addRow(["B", 20]);
    lw.addRow(["C", { formula: "B3*2", result: 40 }]); // Directly references deleted Row 3!

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "del-referenced",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 2, // Row 3
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    await expect(
      buildMergedXlsxBuffer(leftWb.sheets[0]!, leftWb.sheets[0]!, cs, {
        originalWorkbookBuffer: lBuf,
      }),
    ).rejects.toThrow(/الصف المحذوف/);
  });

  it("28. V3.2.1 P0: Blocks export when added row formula references a row missing from target workbook", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]); // R2
    lw.addRow(["002", "Steel", 20, 200, { formula: "C3*D3", result: 4000 }]);    // R3 (200 SAR, NOT the 300 SAR item!)

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    rw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]); // R2
    rw.addRow(["099", "Special Mix", 1, 300, { formula: "C3*D3", result: 300 }]); // R3 ONLY in new workbook!
    rw.addRow(["003", "Extra", 5, 0, { formula: "C4*D3", result: 1500 }]); // R4 references R3 (missing from target!)

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(lBuf, "L.xlsx", rBuf, "R.xlsx", "BOQ");
    const mappings = autoMapColumns(leftSheet, rightSheet);

    const rightToLeftRowMap = new Map<number, number>();
    for (const slot of alignment.slots) {
      if (slot.leftRow && slot.rightRow) {
        rightToLeftRowMap.set(slot.rightRow.sourceRowIndex + 1, slot.leftRow.sourceRowIndex + 1);
      }
    }

    // User accepts ONLY row "003" (leaving "099" unmerged!)
    const extraDiff = alignment.diffItems.find((d) => d.visualKind === "added" && d.itemLabel === "003")!;
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: extraDiff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: alignment.slots[extraDiff.slotIndex]!.rightRow!.sourceRowIndex,
      colIndex: null,
      value: null,
      formula: null,
    });

    await expect(
      buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
        originalWorkbookBuffer: lBuf,
        columnMappings: mappings,
        rightToLeftRowMap,
      }),
    ).rejects.toThrow(/صف غير موجود أو غير مربوط/);
  });
});
