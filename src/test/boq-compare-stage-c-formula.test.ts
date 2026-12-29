import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { autoMapColumns } from "../modules/boq-compare";
import { parseWorkbookArrayBuffer } from "../modules/boq-compare/adapters/excelAdapter";
import { buildAlignmentIndex } from "../modules/boq-compare/engine/alignmentIndex";
import { compareCells } from "../modules/boq-compare/engine/cellDiff";
import {
  applyMergeDecision,
  buildMergedXlsxBuffer,
  computeBufferSha256,
  createEmptyChangeSet,
  redoChangeSet,
  undoChangeSet,
} from "../modules/boq-compare/engine/changeSet";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import {
  normalizeFormulaLiteral,
  normalizeFormulaToR1C1,
} from "../modules/boq-compare/engine/formulaNormalizer";
import { buildMultiWorkbookAlignment } from "../modules/boq-compare/engine/multiWorkbookAlignment";
import {
  buildMultiDiffCsv,
  buildMultiDiffJson,
} from "../modules/boq-compare/export/multiReportExport";
import type { CanonicalCell } from "../modules/boq-compare/types/canonical";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";

async function toArrayBuffer(wb: ExcelJS.Workbook): Promise<ArrayBuffer> {
  const raw = await wb.xlsx.writeBuffer();
  return raw instanceof ArrayBuffer
    ? raw
    : new Uint8Array(raw as ArrayBufferLike).slice().buffer;
}

describe("Stage C — Formula Integrity, Stale-R1C1 Prevention & Merge Reopen Verification", () => {
  it("normalizes R1C1 with escaped double-quotes, function names (LOG10/ATAN2), ranges, and cross-sheet prefixes", () => {
    // Escaped double quotes inside string literals must NEVER be rewritten as cell refs
    const escaped = normalizeFormulaToR1C1(
      '=IF(EXACT(B2,"Say ""A1"" ok"),C2,0)',
      1,
      3, // D2
    );
    expect(escaped).toBe('=IF(EXACT(RC[-2],"Say ""A1"" ok"),RC[-1],0)');

    const escapedAlt = normalizeFormulaToR1C1(
      '=IF(EXACT(B2,"ALT ""A"""),C2,0)',
      1,
      3,
    );
    expect(escapedAlt).toBe('=IF(EXACT(RC[-2],"ALT ""A"""),RC[-1],0)');

    // Function names containing digits must never be corrupted
    const fnNames = normalizeFormulaToR1C1("=LOG10(A1)+ATAN2(B2,$C$1)", 1, 3); // D2
    expect(fnNames).toBe("=LOG10(R[-1]C[-3])+ATAN2(RC[-2],R1C3)");

    // Same-sheet ranges with mixed $ markers
    const rangeNorm = normalizeFormulaToR1C1("=SUM($C$2:D4)", 4, 4); // E5
    expect(rangeNorm).toBe("=SUM(R2C3:R[-1]C[-1])");

    // Cross-sheet refs preserving `'Sheet 2'!` and `Summary!` prefixes and $ anchors
    const crossSheetQuoted = normalizeFormulaToR1C1("='Sheet 2'!$A$1:B$5", 2, 2); // C3
    expect(crossSheetQuoted).toBe("='Sheet 2'!R1C1:R5C[-1]");

    const crossSheetBare = normalizeFormulaToR1C1("=Summary!B2+$D$1", 1, 2); // C2
    expect(crossSheetBare).toBe("=Summary!RC[-1]+R1C4");

    // Literal normalization preserves string spacing and quoted sheet spaces
    expect(normalizeFormulaLiteral("='Sheet 2'!a1 + b2")).toBe("='SHEET 2'!A1+B2");
    expect(normalizeFormulaLiteral('=IF(EXACT(B2,"ALT A"),500,0)')).not.toBe(
      normalizeFormulaLiteral('=IF(EXACT(B2,"ALTA"),500,0)'),
    );
  });

  it("prevents stale cached formulaR1C1 from masking real formula mutations in compareCells", () => {
    const leftCell: CanonicalCell = {
      address: "E2",
      colIndex: 4,
      rowIndex: 1,
      kind: "formula",
      rawValue: 0,
      displayText: "0",
      formula: '=IF(EXACT(B2,"ALTA"),500,0)',
      // Simulate stale cached R1C1 from before `formula` was mutated
      formulaR1C1: '=IF(EXACT(RC[-3],"ALT A"),500,0)',
      cachedResultState: "cached",
    };

    const rightCell: CanonicalCell = {
      address: "E2",
      colIndex: 4,
      rowIndex: 1,
      kind: "formula",
      rawValue: 0,
      displayText: "0",
      formula: '=IF(EXACT(B2,"ALT A"),500,0)',
      formulaR1C1: '=IF(EXACT(RC[-3],"ALT A"),500,0)',
      cachedResultState: "cached",
    };

    const diffR1C1 = compareCells({
      canonicalRole: "total",
      colLabel: "Total",
      leftCell,
      rightCell,
      numericTolerance: 0.001,
      formulaMode: "r1c1",
      ignoreWhitespace: false,
      ignoreCase: false,
    });
    expect(diffR1C1.valueChanged).toBe(false);
    expect(diffR1C1.formulaEquivalentR1C1).toBe(false);
    expect(diffR1C1.formulaChanged).toBe(true);
    expect(diffR1C1.formulaState).toBe("formula_changed_same_value");

    // Also verify numeric arithmetic mutation with stale formulaR1C1
    const mutatedLeft: CanonicalCell = {
      address: "E2",
      colIndex: 4,
      rowIndex: 1,
      kind: "formula",
      rawValue: 1000,
      displayText: "1000",
      formula: "=C2*D2+10",
      formulaR1C1: "=RC[-2]*RC[-1]", // stale!
      cachedResultState: "cached",
    };
    const matchingRight: CanonicalCell = {
      address: "E2",
      colIndex: 4,
      rowIndex: 1,
      kind: "formula",
      rawValue: 1000,
      displayText: "1000",
      formula: "=C2*D2",
      formulaR1C1: "=RC[-2]*RC[-1]",
      cachedResultState: "cached",
    };

    const diffMutated = compareCells({
      canonicalRole: "total",
      colLabel: "Total",
      leftCell: mutatedLeft,
      rightCell: matchingRight,
      numericTolerance: 0.001,
      formulaMode: "r1c1",
      ignoreWhitespace: false,
      ignoreCase: false,
    });
    expect(diffMutated.formulaEquivalentR1C1).toBe(false);
    expect(diffMutated.formulaChanged).toBe(true);
    expect(diffMutated.formulaState).toBe("formula_changed_same_value");
  });

  it("detects equal-result (0 === 0) EXACT & escaped-quote formula diffs across 2-file (literal & r1c1), multi-workbook, filtering, and JSON/CSV exports", async () => {
    const wbA = new ExcelJS.Workbook();
    const wsA = wbA.addWorksheet("BOQ");
    wsA.addRow(["Item Code", "Option", "Total", "QuotedCheck"]);
    wsA.addRow([
      "A01",
      "Other",
      { formula: 'IF(EXACT(B2,"ALT A"),500,0)', result: 0 },
      { formula: 'IF(EXACT(B2,"Say ""A1"" ok"),100,0)', result: 0 },
    ]);
    wsA.addRow(["A02", "Same", 100, 100]);

    const wbB = new ExcelJS.Workbook();
    const wsB = wbB.addWorksheet("BOQ");
    wsB.addRow(["Item Code", "Option", "Total", "QuotedCheck"]);
    wsB.addRow([
      "A01",
      "Other",
      { formula: 'IF(EXACT(B2,"ALTA"),500,0)', result: 0 },
      { formula: 'IF(EXACT(B2,"Say ""A2"" ok"),100,0)', result: 0 },
    ]);
    wsB.addRow(["A02", "Same", 100, 100]);

    const bufA = await toArrayBuffer(wbA);
    const bufB = await toArrayBuffer(wbB);
    const parsedA = parseWorkbookArrayBuffer({ buffer: bufA, fileName: "OfferA.xlsx" });
    const parsedB = parseWorkbookArrayBuffer({ buffer: bufB, fileName: "OfferB.xlsx" });
    const mappings = autoMapColumns(parsedA.sheets[0]!, parsedB.sheets[0]!);

    // 1) Two-file engine in both literal & r1c1 modes
    for (const formulaMode of ["literal", "r1c1"] as const) {
      const cmp = runCompareEngine({
        leftWorkbook: parsedA,
        rightWorkbook: parsedB,
        config: {
          ...DEFAULT_COMPARE_CONFIG,
          leftSheetName: "BOQ",
          rightSheetName: "BOQ",
          keyColIndicesLeft: [0],
          keyColIndicesRight: [0],
          columnMappings: mappings,
          formulaMode,
        },
      });

      const a01 = cmp.groups.find((g) => g.keyValue.toLowerCase() === "a01")!;
      expect(a01.status).toBe("formula_changed");
      expect(a01.tags).toContain("formula_changed");
      const totalCellDiff = a01.cellDiffs.find((c) => c.leftAddress === "C2")!;
      const quotedCellDiff = a01.cellDiffs.find((c) => c.leftAddress === "D2")!;
      expect(totalCellDiff.valueChanged).toBe(false);
      expect(totalCellDiff.formulaChanged).toBe(true);
      expect(totalCellDiff.formulaState).toBe("formula_changed_same_value");
      expect(quotedCellDiff.valueChanged).toBe(false);
      expect(quotedCellDiff.formulaChanged).toBe(true);
      expect(quotedCellDiff.formulaState).toBe("formula_changed_same_value");
    }

    // 2) Multi-workbook alignment, filtering & JSON/CSV export
    const panes = [
      { id: "p0", workbook: parsedA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: parsedB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];
    const multi = buildMultiWorkbookAlignment(panes, 0);
    expect(multi.counters.formulaDiffs).toBe(2);
    expect(multi.diffItems).toHaveLength(2);
    expect(multi.diffItems.every((d) => d.flags.includes("formula") && d.formulaChanged)).toBe(true);

    // Filter to Total column only
    const filteredTotal = multi.diffItems.filter((d) => d.cellAddresses[0] === "C2");
    expect(filteredTotal).toHaveLength(1);
    expect(filteredTotal[0]!.formulas).toEqual([
      '=IF(EXACT(B2,"ALT A"),500,0)',
      '=IF(EXACT(B2,"ALTA"),500,0)',
    ]);

    const jsonFiltered = JSON.parse(
      buildMultiDiffJson(panes, multi, { scope: "filtered", filteredItems: filteredTotal }),
    ) as {
      scope: string;
      diffCount: number;
      diffs: Array<{ formulas: Array<string | null>; cellAddresses: Array<string | null> }>;
    };
    expect(jsonFiltered.scope).toBe("filtered");
    expect(jsonFiltered.diffCount).toBe(1);
    expect(jsonFiltered.diffs[0]!.cellAddresses).toEqual(["C2", "C2"]);
    expect(jsonFiltered.diffs[0]!.formulas).toEqual([
      '=IF(EXACT(B2,"ALT A"),500,0)',
      '=IF(EXACT(B2,"ALTA"),500,0)',
    ]);

    const csvAll = buildMultiDiffCsv(panes, multi, { scope: "all" });
    expect(csvAll.charCodeAt(0)).toBe(0xfeff);
    expect(csvAll).toContain("'=IF(EXACT(B2,\"\"ALT A\"\"),500,0)");
    expect(csvAll).toContain("'=IF(EXACT(B2,\"\"ALTA\"\"),500,0)");
    expect(csvAll).toContain("Say \"\"\"\"A1\"\"\"\" ok");
    expect(csvAll).toContain("Say \"\"\"\"A2\"\"\"\" ok");
  });

  it("handles cross-sheet refs, $/mixed refs, forward refs, insert-before-Total, row delete, col reorder, undo/redo & independent ExcelJS reopen", async () => {
    // LEFT: Item Code | Description | Quantity | Rate | Total
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "Obsolete", 10, 50, { formula: "C2*D2", result: 500 }]); // R2 -> deleted
    lw.addRow(["002", "Concrete", 10, 100, { formula: "C$3*D$3", result: 1000 }]); // R3 -> becomes R2 (C$2*D$2)
    lw.addRow(["003", "Masonry", 30, 100, { formula: "$C$4*D4", result: 3000 }]); // R4 -> becomes R3 ($C$3*D3)
    lw.addRow(["004", "LinkedSurviving", 5, 0, { formula: "C5*D5", result: 0 }]); // R5 -> becomes R4, accepts forward ref to R6
    lw.addRow(["Total", "", "", "", { formula: "SUM(E2:E5)", result: 4500 }]); // R6 -> becomes R7 after del+2 adds

    const sumWs = l.addWorksheet("Summary");
    sumWs.getCell("C2").value = { formula: "BOQ!E4", result: 3000 }; // Tracks 003 Masonry (R4 -> R3)
    sumWs.getCell("C3").value = { formula: "'BOQ'!E6", result: 4500 }; // Tracks Total (R6 -> R7)

    // RIGHT: reordered columns [Quantity | Item Code | Description | Rate | Total]
    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]); // R1
    rw.addRow([10, "002", "Concrete", 100, { formula: "A$2*D$2", result: 1000 }]); // R2
    rw.addRow([30, "003", "Masonry", 100, { formula: "$A$3*D3", result: 3000 }]); // R3
    rw.addRow([5, "004", "LinkedSurviving", 0, { formula: "A4*D6", result: 1500 }]); // R4 -> forward ref to R6
    rw.addRow([25, "005", "AddedSteel", 100, { formula: "A5*$D$5", result: 2500 }]); // R5 -> added
    rw.addRow([10, "006", "AddedDerived", 300, { formula: "$A6*D5", result: 1000 }]); // R6 -> added (10*100=1000, Rate=300)

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const origSha = await computeBufferSha256(lBuf);

    const parsedL = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "Left.xlsx" });
    const parsedR = parseWorkbookArrayBuffer({ buffer: rBuf, fileName: "Right.xlsx" });
    const leftSheet = parsedL.sheets[0]!;
    const rightSheet = parsedR.sheets[0]!;
    const mappings = autoMapColumns(leftSheet, rightSheet);

    const cmp = runCompareEngine({
      leftWorkbook: parsedL,
      rightWorkbook: parsedR,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        keyColIndicesLeft: [0],
        keyColIndicesRight: [1],
        columnMappings: mappings,
      },
    });
    const alignment = buildAlignmentIndex(leftSheet, rightSheet, cmp);

    const rightToLeftRowMap = new Map<number, number>();
    for (const slot of alignment.slots) {
      if (slot.leftRow && slot.rightRow) {
        rightToLeftRowMap.set(slot.rightRow.sourceRowIndex + 1, slot.leftRow.sourceRowIndex + 1);
      }
    }

    let cs = createEmptyChangeSet();

    // Delete 001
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

    // Test undo & redo on decision state
    const slot004 = alignment.slots.find((s) => s.leftRow?.cells[0]?.rawValue === "004")!;
    const edit004Diff = alignment.diffItems.find(
      (d) => d.slotIndex === slot004.slotIndex && d.leftAddress === "E5",
    )!;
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
    expect(Object.keys(cs.decisions)).toHaveLength(2);
    cs = undoChangeSet(cs);
    expect(Object.keys(cs.decisions)).toHaveLength(1);
    expect(cs.decisions[edit004Diff.id]).toBeUndefined();
    cs = redoChangeSet(cs);
    expect(Object.keys(cs.decisions)).toHaveLength(2);
    expect(cs.decisions[edit004Diff.id]?.formula).toBe("=A4*D6");

    // Accept both added rows 005 & 006 (inserted before Total row)
    for (const addDiff of alignment.diffItems.filter((d) => d.visualKind === "added")) {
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
      strictFinancialGate: true,
    });

    // Source buffer remains completely immutable
    expect(await computeBufferSha256(lBuf)).toBe(origSha);

    // Reopen independently with ExcelJS
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(merged);
    const boq = reopened.getWorksheet("BOQ")!;
    const sum = reopened.getWorksheet("Summary")!;

    // Row 2: 002 Concrete (shifted R3 -> R2, mixed $ preserved: C$2*D$2)
    expect(boq.getCell("A2").value).toBe("002");
    expect(boq.getCell("E2").value).toMatchObject({ formula: "C$2*D$2", result: 1000 });

    // Row 3: 003 Masonry (shifted R4 -> R3, mixed/abs $ preserved: $C$3*D3)
    expect(boq.getCell("A3").value).toBe("003");
    expect(boq.getCell("E3").value).toMatchObject({ formula: "$C$3*D3", result: 3000 });

    // Row 4: 004 LinkedSurviving (forward ref translated to newly inserted R6 -> C4*D6 = 1500)
    expect(boq.getCell("A4").value).toBe("004");
    expect(boq.getCell("E4").value).toMatchObject({ formula: "C4*D6", result: 1500 });

    // Row 5: 005 AddedSteel (column reordered + inserted before Total -> C5*$D$5 = 2500)
    expect(boq.getCell("A5").value).toBe("005");
    expect(boq.getCell("E5").value).toMatchObject({ formula: "C5*$D$5", result: 2500 });

    // Row 6: 006 AddedDerived (column reordered + references added R5 -> $C6*D5 = 1000)
    expect(boq.getCell("A6").value).toBe("006");
    expect(boq.getCell("E6").value).toMatchObject({ formula: "$C6*D5", result: 1000 });

    // Row 7: Total (inserted before Total, SUM expanded E2:E6 = 9000)
    expect(boq.getCell("A7").value).toBe("Total");
    expect(boq.getCell("E7").value).toMatchObject({ formula: "SUM(E2:E6)", result: 9000 });

    // Cross-sheet references in Summary updated & recalculated cleanly
    expect(sum.getCell("C2").value).toMatchObject({ formula: "BOQ!E3", result: 3000 });
    expect(sum.getCell("C3").value).toMatchObject({ formula: "'BOQ'!E7", result: 9000 });
  });
});
