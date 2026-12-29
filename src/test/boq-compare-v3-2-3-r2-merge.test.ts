import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { autoMapColumns } from "../modules/boq-compare";
import { parseWorkbookArrayBuffer } from "../modules/boq-compare/adapters/excelAdapter";
import { buildAlignmentIndex } from "../modules/boq-compare/engine/alignmentIndex";
import {
  applyMergeDecision,
  buildMergedXlsxBuffer,
  computeBufferSha256,
  createEmptyChangeSet,
} from "../modules/boq-compare/engine/changeSet";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import { translateFormulaForColumnMapping } from "../modules/boq-compare/engine/formulaReferenceTranslator";
import {
  buildMergePlan,
  evaluateMergeSafetyGate,
} from "../modules/boq-compare/engine/mergePlan";
import type { MergeDiagnostic } from "../modules/boq-compare/types/merge";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";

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
) {
  const leftWb = parseWorkbookArrayBuffer({ buffer: leftBuf, fileName: leftName });
  const rightWb = parseWorkbookArrayBuffer({ buffer: rightBuf, fileName: rightName });
  const leftSheet = leftWb.sheets.find((s) => s.name === sheetName)!;
  const rightSheet = rightWb.sheets.find((s) => s.name === sheetName)!;
  const mappings = autoMapColumns(leftSheet, rightSheet);
  const keyMap = mappings.find((m) => m.canonicalRole === "item_code")!;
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
  return { leftWb, rightWb, leftSheet, rightSheet, mappings, alignment };
}

describe("Compare Center V3.2.3 — R2 Merge Integrity Regression Tests (TDD-First)", () => {
  it("R2.1: resolves forward reference from surviving LEFT row to newly added RIGHT row, two interdependent added rows, prior row deletion, and column reorder via FinalIdentityMap (1,500 / 4,000 / 2,500)", async () => {
    // LEFT: Item Code | Description | Quantity | Rate | Total
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Obsolete", 10, 50, { formula: "C2*D2", result: 500 }]); // R2 -> deleted
    lw.addRow(["002", "Concrete", 10, 100, { formula: "C3*D3", result: 1000 }]); // R3 -> survives at R2 (1,000)
    lw.addRow(["003", "Masonry", 30, 100, { formula: "C4*D4", result: 3000 }]); // R4 -> survives at R3 (3,000); 002+003 = 4,000
    lw.addRow(["004", "LinkedSurviving", 5, 0, { formula: "C5*D5", result: 0 }]); // R5 -> survives at R4, accepts formula referencing newly added 006!
    lw.addRow(["Total", "", "", "", { formula: "SUM(E2:E5)", result: 4500 }]); // R6 -> shifts around del+2 inserts

    // RIGHT (reordered columns!): Quantity | Item Code | Description | Rate | Total
    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]); // R1
    rw.addRow([10, "002", "Concrete", 100, { formula: "A2*D2", result: 1000 }]); // R2
    rw.addRow([30, "003", "Masonry", 100, { formula: "A3*D3", result: 3000 }]); // R3
    rw.addRow([5, "004", "LinkedSurviving", 0, { formula: "A4*D6", result: 1500 }]); // R4 -> forward ref to newly added R6 (006 Rate=300)!
    rw.addRow([25, "005", "NewSteel", 100, { formula: "A5*D5", result: 2500 }]); // R5 -> newly added (25*100 = 2,500)
    rw.addRow([10, "006", "NewSteelDerived", 300, { formula: "A6*D5", result: 1000 }]); // R6 -> newly added referencing newly added R5 (10*100 = 1,000), Rate=300!

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const origSha = await computeBufferSha256(lBuf);
    const { leftSheet, rightSheet, mappings, alignment } = compareAndAlign(
      lBuf,
      "Left.xlsx",
      rBuf,
      "Right.xlsx",
      "BOQ",
    );

    // Only matched surviving rows exist in rightToLeftRowMap (newly added 005 & 006 do NOT exist in LEFT yet!)
    const rightToLeftRowMap = new Map<number, number>();
    for (const slot of alignment.slots) {
      if (slot.leftRow && slot.rightRow) {
        rightToLeftRowMap.set(slot.rightRow.sourceRowIndex + 1, slot.leftRow.sourceRowIndex + 1);
      }
    }

    let cs = createEmptyChangeSet();

    // 1) Delete obsolete row 001 (LEFT row index 1)
    const delDiff = alignment.diffItems.find((d) => d.visualKind === "deleted")!;
    expect(delDiff).toBeDefined();
    cs = applyMergeDecision(cs, {
      diffId: delDiff.id,
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[delDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    // 2) Accept formula edit on surviving LEFT row 004 referencing newly added row 006
    const slot004 = alignment.slots.find((s) => s.leftRow?.cells[0]?.rawValue === "004")!;
    const edit004Diff = alignment.diffItems.find(
      (d) => d.slotIndex === slot004.slotIndex && d.leftAddress === "E5",
    )!;
    expect(edit004Diff).toBeDefined();
    cs = applyMergeDecision(cs, {
      diffId: edit004Diff.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: slot004.leftRow!.sourceRowIndex,
      rightRowIndex: slot004.rightRow!.sourceRowIndex,
      colIndex: edit004Diff.leftColIndex!,
      value: 1500,
      formula: "=A4*D6",
    });

    // 3) Accept newly added interdependent rows 005 and 006
    const addDiffs = alignment.diffItems.filter((d) => d.visualKind === "added");
    expect(addDiffs).toHaveLength(2);
    for (const addDiff of addDiffs) {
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
    }

    const merged = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      originalWorkbookBuffer: lBuf,
      expectedWorkbookFileName: "Left.xlsx",
      sourceWorkbookFileName: "Left.xlsx",
      expectedWorkbookSha256: origSha,
      sourceWorkbookSha256: origSha,
      columnMappings: mappings,
      rightToLeftRowMap,
    });

    // Original buffer untouched
    expect(await computeBufferSha256(lBuf)).toBe(origSha);

    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const ws = out.getWorksheet("BOQ")!;

    // Row 2 = 002 (1,000), Row 3 = 003 (3,000) -> surviving subtotal = 4,000
    const r2Val = ws.getCell("E2").value as { formula: string; result?: number };
    const r3Val = ws.getCell("E3").value as { formula: string; result?: number };
    expect(r2Val.formula).toBe("C2*D2");
    expect(r2Val.result).toBe(1000);
    expect(r3Val.formula).toBe("C3*D3");
    expect(r3Val.result).toBe(3000);
    expect((r2Val.result ?? 0) + (r3Val.result ?? 0)).toBe(4000);

    // Row 4 = 004 (surviving LEFT row referencing newly added Row 6 Rate D6 = 300 -> 5 * 300 = 1,500)
    const r4Val = ws.getCell("E4").value as { formula: string; result?: number };
    expect(r4Val.formula).toBe("C4*D6");
    expect(r4Val.result).toBe(1500);

    // Row 5 = 005 (newly added row with reordered col mapping -> C5*D5 = 25 * 100 = 2,500)
    const r5Val = ws.getCell("E5").value as { formula: string; result?: number };
    expect(r5Val.formula).toBe("C5*D5");
    expect(r5Val.result).toBe(2500);

    // Row 6 = 006 (newly added row referencing newly added Row 5 Rate D5 = 100 -> C6*D5 = 10 * 100 = 1,000)
    const r6Val = ws.getCell("E6").value as { formula: string; result?: number };
    expect(r6Val.formula).toBe("C6*D5");
    expect(r6Val.result).toBe(1000);

    // Row 7 = Total: SUM(E2:E6) = 1000 + 3000 + 1500 + 2500 + 1000 = 9000
    const grandTotal = ws.getCell("E7").value as { formula: string; result?: number };
    expect(grandTotal.formula).toBe("SUM(E2:E6)");
    expect(grandTotal.result).toBe(9000);
  });

  it("R2.2: blocks deleted row reference (#REF!) with structured MergeDiagnostic (sheetName, cellAddress, formula, reason, suggestedAction)", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Value"]);
    lw.addRow(["A", 10]);
    lw.addRow(["B", 20]); // R3 -> deleted
    lw.addRow(["C", { formula: "B3*2", result: 40 }]); // R4 references deleted R3!

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "del-r3",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 2,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });

    let caughtError: unknown;
    try {
      await buildMergedXlsxBuffer(leftWb.sheets[0]!, leftWb.sheets[0]!, cs, {
        originalWorkbookBuffer: lBuf,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(Error);
    const diagnostics = (caughtError as { diagnostics?: MergeDiagnostic[] }).diagnostics;
    expect(Array.isArray(diagnostics)).toBe(true);
    expect(diagnostics!.length).toBeGreaterThan(0);
    expect(diagnostics![0]).toMatchObject({
      code: "DELETED_ROW_REF",
      sheetName: "BOQ",
      cellAddress: "B4",
      formula: "B3*2",
    });
    expect(String(diagnostics![0]!.reason ?? "").length).toBeGreaterThan(5);
    expect(String(diagnostics![0]!.suggestedAction ?? "").length).toBeGreaterThan(5);
  });

  it("R2.3: translates cross-sheet references (Sheet2!B4 / Summary!C5 / BOQ!A3) under column mapping and row insert/delete", async () => {
    // 1) Unit contract: translateFormulaForColumnMapping remaps same-sheet-qualified ref (`BOQ!A3*D3` -> `BOQ!C3*D3`)
    const lCols = new ExcelJS.Workbook();
    lCols.addWorksheet("BOQ").addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]);
    const rCols = new ExcelJS.Workbook();
    rCols.addWorksheet("BOQ").addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]);
    const lColSheet = parseWorkbookArrayBuffer({ buffer: await toArrayBuffer(lCols), fileName: "L.xlsx" }).sheets[0]!;
    const rColSheet = parseWorkbookArrayBuffer({ buffer: await toArrayBuffer(rCols), fileName: "R.xlsx" }).sheets[0]!;
    const colMaps = autoMapColumns(lColSheet, rColSheet);

    const xSheetMapped = translateFormulaForColumnMapping(
      "=BOQ!A3*D3",
      colMaps,
      3,
      3,
      new Map([[2, 2]]),
    );
    expect(xSheetMapped.formula).toBe("BOQ!C3*D3");

    // 2) Full multi-sheet merge: Summary!C5 and Sheet2!B4 track BOQ row delete + row insert
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Obsolete", 10, 50, { formula: "C2*D2", result: 500 }]); // R2 -> deleted
    lw.addRow(["002", "Concrete", 10, 100, { formula: "C3*D3", result: 1000 }]); // R3 -> becomes R2
    lw.addRow(["003", "Masonry", 30, 100, { formula: "C4*D4", result: 3000 }]); // R4 -> becomes R3
    lw.addRow(["Total", "", "", "", { formula: "SUM(E2:E4)", result: 4500 }]); // R5 -> becomes R4 then R5 after insert

    const sumWs = l.addWorksheet("Summary");
    sumWs.getCell("C5").value = { formula: "BOQ!E4", result: 3000 };

    const s2 = l.addWorksheet("Sheet2");
    s2.getCell("B4").value = { formula: "BOQ!E5", result: 4500 };

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]); // reordered cols!
    rw.addRow([10, "002", "Concrete", 100, { formula: "A2*D2", result: 1000 }]);
    rw.addRow([30, "003", "Masonry", 100, { formula: "A3*D3", result: 3000 }]);
    rw.addRow([25, "004", "AddedSteel", 100, { formula: "A4*D4", result: 2500 }]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, mappings, alignment } = compareAndAlign(
      lBuf,
      "L.xlsx",
      rBuf,
      "R.xlsx",
      "BOQ",
    );

    let cs = createEmptyChangeSet();
    const delDiff = alignment.diffItems.find((d) => d.visualKind === "deleted")!;
    cs = applyMergeDecision(cs, {
      diffId: delDiff.id,
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[delDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });
    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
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
    // Masonry moved from R4 -> R3 (and new row inserted at R4, Total shifted R5 -> R4 -> R5)
    expect((out.getWorksheet("Summary")!.getCell("C5").value as { formula: string }).formula).toBe("BOQ!E3");
    expect((out.getWorksheet("Sheet2")!.getCell("B4").value as { formula: string }).formula).toBe("BOQ!E5");
  });

  it("R2.4: preserves absolute & mixed references ($C$4, C$2, $A3*D$3) accurately under structural row edits and column remapping", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "HeaderRef", 10, 100, { formula: "C$2*D$2", result: 1000 }]); // R2
    lw.addRow(["002", "Obsolete", 20, 200, { formula: "C3*D3", result: 4000 }]); // R3 -> deleted!
    lw.addRow(["003", "KeepMixedAbs", 30, 300, { formula: "$C$4*D$2", result: 3000 }]); // R4 -> shifts to R3 => $C$3*D$2

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]); // R1 (reordered)
    rw.addRow([10, "001", "HeaderRef", 100, { formula: "A$2*D$2", result: 1000 }]); // R2
    rw.addRow([30, "003", "KeepMixedAbs", 300, { formula: "$A3*D$2", result: 3000 }]); // R3
    rw.addRow([25, "004", "AddedMixed", 100, { formula: "$A4*D$4", result: 2500 }]); // R4 -> added at R4 => $C4*D$4

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, mappings, alignment } = compareAndAlign(
      lBuf,
      "L.xlsx",
      rBuf,
      "R.xlsx",
      "BOQ",
    );

    let cs = createEmptyChangeSet();
    const delDiff = alignment.diffItems.find((d) => d.visualKind === "deleted")!;
    cs = applyMergeDecision(cs, {
      diffId: delDiff.id,
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: alignment.slots[delDiff.slotIndex]!.leftRow!.sourceRowIndex,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });
    const addDiff = alignment.diffItems.find((d) => d.visualKind === "added")!;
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

    expect(ws.getCell("E2").value).toMatchObject({ formula: "C$2*D$2", result: 1000 });
    expect(ws.getCell("E3").value).toMatchObject({ formula: "$C$3*D$2", result: 3000 });
    expect(ws.getCell("E4").value).toMatchObject({ formula: "$C4*D$4", result: 2500 });
  });

  it("R2.5: detects ambiguous Total-row insertion position (AMBIGUOUS_INSERT_POSITION) and blocks export", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]); // R2
    lw.addRow(["002", "Steel", 20, 100, { formula: "C3*D3", result: 2000 }]); // R3
    lw.addRow(["", "Sub Total", "", "", { formula: "SUM(E2:E3)", result: 3000 }]); // R4 candidate Total #1
    lw.addRow(["", "Grand Total", "", "", { formula: "SUM(E2:E3)", result: 3000 }]); // R5 candidate Total #2

    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]);
    rw.addRow(["001", "Concrete", 10, 100, 1000]);
    rw.addRow(["002", "Steel", 20, 100, 2000]);
    rw.addRow(["003", "Masonry", 30, 100, 3000]);

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const { leftSheet, rightSheet, alignment } = compareAndAlign(
      lBuf,
      "L.xlsx",
      rBuf,
      "R.xlsx",
      "BOQ",
    );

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

    let caughtError: unknown;
    try {
      await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
        originalWorkbookBuffer: lBuf,
        strictFinancialGate: true,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(Error);
    const diagnostics = (caughtError as { diagnostics?: MergeDiagnostic[] }).diagnostics ?? [];
    expect(
      diagnostics.some((d) => d.code === "AMBIGUOUS_INSERT_POSITION") ||
        /AMBIGUOUS_INSERT_POSITION|تعدد صفوف الإجمالي|موضع الإدراج/i.test(
          (caughtError as Error).message,
        ),
    ).toBe(true);
  });

  it("R2.6: strict financial gate (evaluateMergeSafetyGate / strictFinancialGate: true) blocks unresolvedCells and macro/signature strip risk while keeping diff report available", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity"]); // R1
    lw.addRow(["001", "Concrete", 15]); // R2
    lw.addRow(["002", "Magic", { formula: "UNSUPPORTED_FN(C2)", result: 20 }]); // R3
    lw.addRow(["003", "Masonry", 30]); // R4
    lw.addRow(["Total", "", { formula: "SUM(C2:C4)", result: 65 }]); // R5

    const lBuf = await toArrayBuffer(l);
    const leftWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const leftSheet = leftWb.sheets[0]!;

    // 1) strictFinancialGate: true MUST block unresolved formulas
    let unresolvedErr: unknown;
    try {
      await buildMergedXlsxBuffer(leftSheet, leftSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: lBuf,
        strictFinancialGate: true,
      });
    } catch (err) {
      unresolvedErr = err;
    }
    expect(unresolvedErr).toBeInstanceOf(Error);
    const unresolvedDiags = (unresolvedErr as { diagnostics?: MergeDiagnostic[] }).diagnostics ?? [];
    expect(unresolvedDiags.some((d) => d.code === "UNRESOLVED_FORMULA")).toBe(true);

    // 2) strictFinancialGate: true MUST block VBA macro / digital signature stripping risk
    const cleanWb = new ExcelJS.Workbook();
    cleanWb.addWorksheet("BOQ").addRow(["Item Code", "Quantity"]);
    cleanWb.getWorksheet("BOQ")!.addRow(["001", 10]);
    const cleanBuf = await toArrayBuffer(cleanWb);
    const cleanSheet = parseWorkbookArrayBuffer({ buffer: cleanBuf, fileName: "Macro.xlsm" }).sheets[0]!;

    let macroErr: unknown;
    try {
      await buildMergedXlsxBuffer(cleanSheet, cleanSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: cleanBuf,
        strictFinancialGate: true,
        sourceHasVbaProject: true,
        sourceHasDigitalSignature: true,
      });
    } catch (err) {
      macroErr = err;
    }
    expect(macroErr).toBeInstanceOf(Error);
    const macroDiags = (macroErr as { diagnostics?: MergeDiagnostic[] }).diagnostics ?? [];
    expect(macroDiags.some((d) => d.code === "UNSAFE_MACRO_OR_SIGNATURE_STRIP")).toBe(true);

    // 3) evaluateMergeSafetyGate contract returns safeToExportFinancialWorkbook: false + diffReportAvailable: true
    expect(typeof evaluateMergeSafetyGate).toBe("function");
    const gate = evaluateMergeSafetyGate(
      buildMergePlan(cleanSheet, createEmptyChangeSet()),
      [
        {
          sheetName: "BOQ",
          recalculatedCount: 0,
          invalidatedCount: 2,
          circularCells: [],
          unresolvedCells: ["C3", "C5"],
        },
      ],
      { strictFinancialGate: true, sourceHasVbaProject: true },
    );
    expect(gate.safeToExportFinancialWorkbook).toBe(false);
    expect(gate.diffReportAvailable).toBe(true);
    expect(gate.diagnostics.some((d) => d.code === "UNRESOLVED_FORMULA")).toBe(true);
    expect(gate.diagnostics.some((d) => d.code === "UNSAFE_MACRO_OR_SIGNATURE_STRIP")).toBe(true);
  });
});
