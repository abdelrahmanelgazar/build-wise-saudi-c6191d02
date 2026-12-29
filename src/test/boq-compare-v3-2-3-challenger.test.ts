import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { extractVbaModulesFromXlsmBuffer } from "../modules/boq-compare/adapters/vbaProjectParser";
import { parseWorkbookArrayBuffer } from "../modules/boq-compare/adapters/excelAdapter";
import { buildAlignmentIndex } from "../modules/boq-compare/engine/alignmentIndex";
import {
  applyMergeDecision,
  buildMergedXlsxBuffer,
  createEmptyChangeSet,
} from "../modules/boq-compare/engine/changeSet";
import { autoMapColumns } from "../modules/boq-compare/engine/columnAligner";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import {
  compareOneToMany,
  computeAllToAllMatrix,
} from "../modules/boq-compare/engine/multiFileCompare";
import { buildMultiWorkbookAlignment } from "../modules/boq-compare/engine/multiWorkbookAlignment";
import {
  buildMultiDiffCsv,
  buildMultiDiffHtml,
  buildMultiDiffXlsxBuffer,
} from "../modules/boq-compare/export/multiReportExport";
import {
  buildDiffCsv,
  buildStyledExcelReportBuffer,
  exportStyledHtmlReport,
} from "../modules/boq-compare/export/reportExport";
import {
  HARD_ROW_TARGET_LIMIT,
  type CanonicalCell,
  type CanonicalSheet,
  type CanonicalWorkbook,
} from "../modules/boq-compare/types/canonical";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";
import type { CompareResult } from "../modules/boq-compare/types/diff";
import type { MergeDiagnostic } from "../modules/boq-compare/types/merge";
import {
  handleCompareWorkerMessage,
  type CompareWorkerResponse,
} from "../modules/boq-compare/workers/compare.worker";

type CellSpec =
  | string
  | number
  | null
  | undefined
  | {
      raw: string | number | null;
      display?: string;
      formula?: string | null;
      numFmt?: string;
      comment?: string | null;
      absent?: boolean;
    };

function makeWorkbook(
  fileName: string,
  headers: string[],
  rows: CellSpec[][],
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
    rows: rows.map((arr, idx) => {
      const cells: Record<number, CanonicalCell> = {};
      arr.forEach((spec, c) => {
        if (spec === undefined) return;
        const addr = `${String.fromCharCode(65 + c)}${idx + 2}`;
        if (spec !== null && typeof spec === "object") {
          if (spec.absent) return;
          cells[c] = {
            address: addr,
            colIndex: c,
            rowIndex: idx + 1,
            kind: spec.formula
              ? "formula"
              : spec.raw === null || spec.raw === ""
                ? "empty"
                : typeof spec.raw === "number"
                  ? "number"
                  : "string",
            rawValue: spec.raw,
            displayText: spec.display ?? (spec.raw === null ? "" : String(spec.raw)),
            numFmt: spec.numFmt,
            formula: spec.formula ?? null,
            ...(spec.comment !== undefined ? { comment: spec.comment } : {}),
          };
          return;
        }
        cells[c] = {
          address: addr,
          colIndex: c,
          rowIndex: idx + 1,
          kind:
            spec === null || spec === ""
              ? "empty"
              : typeof spec === "number"
                ? "number"
                : "string",
          rawValue: spec,
          displayText: spec === null ? "" : String(spec),
        };
      });
      return { sourceRowIndex: idx + 1, cells };
    }),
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

async function toArrayBuffer(wb: ExcelJS.Workbook): Promise<ArrayBuffer> {
  const raw = await wb.xlsx.writeBuffer();
  return raw instanceof ArrayBuffer
    ? raw
    : new Uint8Array(raw as ArrayBufferLike).slice().buffer;
}

describe("Gate 2 Challenger — R1 Boundary & Adversarial Probes", () => {
  it("R1.A: reordered columns with duplicate headers preserve both columns, warn until confirmed, and align identically", () => {
    const wbA = makeWorkbook("A.xlsx", ["Code", "Unit", "Price", "Price"], [
      ["001", "ton", 3000, 3100],
    ]);
    const wbB = makeWorkbook("B.xlsx", ["Code", "Price", "Unit", "Price"], [
      ["001", 3000, "ton", 3100],
    ]);

    const res = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      ],
      0,
    );

    expect(res.confirmedDuplicateHeaders).toBe(false);
    expect(res.duplicateHeaderWarnings.length).toBeGreaterThanOrEqual(2);
    expect(res.diffItems).toHaveLength(0);
    expect(res.counters.identical).toBe(1);
  });

  it("R1.B: distinguishes unmapped column (missingColumn), 0, empty string '', absent cell, and missingRow", () => {
    const wbA = makeWorkbook("Zero.xlsx", ["Code", "Price", "Notes"], [["001", 0, "ok"]]);
    const wbB = makeWorkbook("Empty.xlsx", ["Code", "Price", "Notes"], [["001", "", undefined]]);
    const wbC = makeWorkbook("NoNotes.xlsx", ["Code", "Price"], [["001", 0]]);
    const wbD = makeWorkbook("MissingRow.xlsx", ["Code", "Price", "Notes"], [["999", 0, "ok"]]);

    const res = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "c", workbook: wbC, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "d", workbook: wbD, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      ],
      0,
    );

    const priceDiff = res.diffItems.find(
      (d) => d.keyValue === "001" && d.fieldId === "unit_price" && d.kind !== "missing",
    );
    expect(priceDiff).toBeDefined();
    expect(priceDiff!.cellStates).toEqual(["present", "blank", "present", "missingRow"]);
    expect(priceDiff!.displayValues).toEqual(["0", "فارغ", "0", "غائب"]);

    const notesDiff = res.diffItems.find(
      (d) => d.keyValue === "001" && d.fieldId === "notes" && d.kind !== "missing",
    );
    expect(notesDiff).toBeDefined();
    expect(notesDiff!.cellStates).toEqual(["present", "missingCell", "missingColumn", "missingRow"]);
    expect(notesDiff!.displayValues[2]).toBe("عمود غير موجود");
  });

  it("R1.C1: multiWorkbookAlignment keeps composite keys containing '|', quotes, and leading zeros distinct", () => {
    const wbA = makeWorkbook("A.xlsx", ["K1", "K2", "Price"], [
      ["A | B", "C", 100],
      ["A", "B | C", 200],
      ['"001"', "X", 300],
      ["001", "X", 400],
      ["1", "X", 500],
    ]);
    const wbB = makeWorkbook("B.xlsx", ["K1", "K2", "Price"], [
      ["A | B", "C", 100],
      ["A", "B | C", 250],
      ['"001"', "X", 300],
      ["001", "X", 400],
      ["1", "X", 550],
    ]);

    const res = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0, 1], valueCol: 2 },
        { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0, 1], valueCol: 2 },
      ],
      0,
    );

    expect(res.counters.ambiguous).toBe(0);
    expect(res.counters.totalSlots).toBe(5);
    expect(res.counters.identical).toBe(3);
    expect(res.counters.modified).toBe(2);
  });

  it("R1.C2: compareOneToMany and computeAllToAllMatrix must NOT collide composite keys containing '|'", () => {
    const wbA = makeWorkbook("A.xlsx", ["K1", "K2", "Desc", "Unit", "Price"], [
      ["A | B", "C", "Pipe1", "ton", 100],
      ["A", "B | C", "Pipe2", "ton", 200],
    ]);
    const wbB = makeWorkbook("B.xlsx", ["K1", "K2", "Desc", "Unit", "Price"], [
      ["A | B", "C", "Pipe1", "ton", 100],
      ["A", "B | C", "Pipe2", "ton", 250],
    ]);

    const rows = compareOneToMany({
      reference: wbA,
      targets: [wbB],
      keyCols: [0, 1],
      descCol: 2,
      unitCol: 3,
      valueCol: 4,
    });

    expect(rows.some((r) => r.needsManualReview || r.isDuplicateKey)).toBe(false);
    expect(rows).toHaveLength(2);

    const matrix = computeAllToAllMatrix([wbA, wbB], 0, 4, { keyCols: [0, 1], unitCol: 3 });
    expect(matrix[0]!.ambiguousKeys).toBe(0);
    expect(matrix[0]!.sharedKeys).toBe(2);
    expect(matrix[0]!.differentKeys).toBe(1);
  });

  it("R1.C3: runCompareEngine (hygiene.buildRowKey) must NOT collide composite keys containing '||'", () => {
    const wbA = makeWorkbook("A.xlsx", ["Section", "Item Code", "Description", "Quantity", "Rate"], [
      ["A||B", "C", "First", 1, 100],
      ["A", "B||C", "Second", 1, 200],
    ]);
    const wbB = makeWorkbook("B.xlsx", ["Section", "Item Code", "Description", "Quantity", "Rate"], [
      ["A||B", "C", "First", 1, 100],
      ["A", "B||C", "Second", 1, 250],
    ]);

    const res = runCompareEngine({
      leftWorkbook: wbA,
      rightWorkbook: wbB,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        keyColIndicesLeft: [0, 1],
        keyColIndicesRight: [0, 1],
      },
    });

    expect(res.counters.ambiguousRows).toBe(0);
    expect(res.counters.unchangedRows).toBe(1);
    expect(res.counters.modifiedRows).toBe(1);
    expect(res.counters.netVariance).toBe(50);
  });

  it("R1.D: reverse unit conversion (kg ref vs ton target), m3 vs liter, m2 vs m3, negative/zero prices, and SAR vs AED/USD mismatch", () => {
    // 1) Reverse: ref = 4 SAR/kg, target = 3000 SAR/ton (= 3 SAR/kg -> target wins!)
    const refKg = makeWorkbook("RefKg.xlsx", ["Code", "Unit", "Price"], [["001", "kg", 4]]);
    const tgtTon = makeWorkbook("TgtTon.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 3000]]);
    const revRes = buildMultiWorkbookAlignment(
      [
        { id: "ref", workbook: refKg, sheetName: "BOQ", keyCols: [0], valueCol: 2, currency: "SAR" },
        { id: "tgt", workbook: tgtTon, sheetName: "BOQ", keyCols: [0], valueCol: 2, currency: "SAR" },
      ],
      0,
    );
    expect(revRes.slots[0]!.normalizedPrices).toEqual([4, 3]);
    expect(revRes.slots[0]!.lowestPaneIdx).toBe(1);
    expect(revRes.slots[0]!.highestPaneIdx).toBe(0);
    expect(revRes.slots[0]!.rankingBlockedReason).toBeNull();

    // 2) m3 vs liter (unsupported/incompatible) & m2 vs m3 (incompatible)
    const wbM3 = makeWorkbook("M3.xlsx", ["Code", "Unit", "Price"], [["001", "m3", 500]]);
    const wbLiter = makeWorkbook("Liter.xlsx", ["Code", "Unit", "Price"], [["001", "liter", 1]]);
    const wbM2 = makeWorkbook("M2.xlsx", ["Code", "Unit", "Price"], [["001", "m2", 50]]);
    const m3VsLiter = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbM3, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbLiter, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );
    expect(m3VsLiter.slots[0]!.lowestPaneIdx).toBeNull();
    expect(m3VsLiter.slots[0]!.rankingBlockedReason).toBeTruthy();

    const m2VsM3 = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbM2, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbM3, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );
    expect(m2VsM3.slots[0]!.lowestPaneIdx).toBeNull();
    expect(m2VsM3.slots[0]!.rankingBlockedReason).toBeTruthy();

    // 3) Zero vs positive vs negative price
    const wbZero = makeWorkbook("Zero.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 0]]);
    const wbNeg = makeWorkbook("Neg.xlsx", ["Code", "Unit", "Price"], [["001", "ton", -50]]);
    const wbPos = makeWorkbook("Pos.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 100]]);
    const priceSignRes = buildMultiWorkbookAlignment(
      [
        { id: "z", workbook: wbZero, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "n", workbook: wbNeg, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "p", workbook: wbPos, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );
    expect(priceSignRes.slots[0]!.paneValues).toEqual([0, -50, 100]);
    expect(priceSignRes.slots[0]!.lowestPaneIdx).toBe(1);
    expect(priceSignRes.slots[0]!.highestPaneIdx).toBe(2);

    // 4) Currency mismatch SAR vs AED
    const curRes = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbPos, sheetName: "BOQ", keyCols: [0], valueCol: 2, currency: "SAR" },
        { id: "b", workbook: wbZero, sheetName: "BOQ", keyCols: [0], valueCol: 2, currency: "AED" },
      ],
      0,
    );
    expect(curRes.slots[0]!.lowestPaneIdx).toBeNull();
    expect(curRes.slots[0]!.rankingBlockedReason).toMatch(/SAR.*AED|العملة/);
  });
});

describe("Gate 2 Challenger — R2 Adversarial Merge Probes", () => {
  it("R2.A: forward + backward refs + interdependent added rows + deleted row inside SUM(E2:E6) + $C$2/C$2/$C2 + cross-sheet SUM(BOQ!E2:E6) match hand-computed totals", async () => {
    const l = new ExcelJS.Workbook();
    const lw = l.addWorksheet("BOQ");
    lw.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]); // R1
    lw.addRow(["001", "BaseHeaderAnchor", 10, 100, { formula: "$C$2*D$2", result: 1000 }]); // R2: 10*100 = 1000
    lw.addRow(["002", "ObsoleteInsideSum", 20, 50, { formula: "C3*D3", result: 1000 }]); // R3 -> DELETED!
    lw.addRow(["003", "SurvivingShifted", 5, 200, { formula: "$C4*D$2", result: 500 }]); // R4 -> shifts to R3: $C3*D$2 = 5*100 = 500
    lw.addRow(["004", "ForwardTarget", 2, 0, { formula: "C5*D5", result: 0 }]); // R5 -> shifts to R4, accepts forward ref to R7
    lw.addRow(["005", "TailAnchor", 4, 150, { formula: "C6*D6", result: 600 }]); // R6 -> shifts to R5: 4*150 = 600
    lw.addRow(["Total", "", "", "", { formula: "SUM(E2:E6)", result: 3100 }]); // R7 -> shifts around delete+2 inserts to R8!

    const sumWs = l.addWorksheet("Summary");
    sumWs.getCell("B2").value = { formula: "BOQ!E7", result: 3100 };
    sumWs.getCell("B3").value = { formula: "SUM(BOQ!E2:E6)", result: 3100 };

    // RIGHT (reordered cols): Quantity | Item Code | Description | Rate | Total
    const r = new ExcelJS.Workbook();
    const rw = r.addWorksheet("BOQ");
    rw.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]); // R1
    rw.addRow([10, "001", "BaseHeaderAnchor", 100, { formula: "$A$2*D$2", result: 1000 }]); // R2
    rw.addRow([5, "003", "SurvivingShifted", 200, { formula: "$A3*D$2", result: 500 }]); // R3
    rw.addRow([2, "004", "ForwardTarget", 0, { formula: "A4*D7", result: 600 }]); // R4 -> forward ref to R7 (Rate 300) -> 2*300 = 600
    rw.addRow([4, "005", "TailAnchor", 150, { formula: "A5*D5", result: 600 }]); // R5
    rw.addRow([10, "006", "AddedBackward", 50, { formula: "A6*D2", result: 1000 }]); // R6 -> added, backward ref to R2 Rate D2 (100) -> 10*100 = 1000
    rw.addRow([3, "007", "AddedInterdep", 300, { formula: "A7*D6", result: 150 }]); // R7 -> added, ref to added R6 Rate D6 (50) -> 3*50 = 150

    const lBuf = await toArrayBuffer(l);
    const rBuf = await toArrayBuffer(r);
    const lWb = parseWorkbookArrayBuffer({ buffer: lBuf, fileName: "L.xlsx" });
    const rWb = parseWorkbookArrayBuffer({ buffer: rBuf, fileName: "R.xlsx" });
    const leftSheet = lWb.sheets[0]!;
    const rightSheet = rWb.sheets[0]!;
    const mappings = autoMapColumns(leftSheet, rightSheet);
    const keyMap = mappings.find((m) => m.canonicalRole === "item_code")!;
    const cmp = runCompareEngine({
      leftWorkbook: lWb,
      rightWorkbook: rWb,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        keyColIndicesLeft: [keyMap.leftColIndex!],
        keyColIndicesRight: [keyMap.rightColIndex!],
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

    const slot004 = alignment.slots.find((s) => s.leftRow?.cells[0]?.rawValue === "004")!;
    const edit004 = alignment.diffItems.find((d) => d.slotIndex === slot004.slotIndex && d.leftAddress === "E5")!;
    cs = applyMergeDecision(cs, {
      diffId: edit004.id,
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: slot004.leftRow!.sourceRowIndex,
      rightRowIndex: slot004.rightRow!.sourceRowIndex,
      colIndex: edit004.leftColIndex!,
      value: 600,
      formula: "=A4*D7",
    });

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
      columnMappings: mappings,
      rightToLeftRowMap,
      strictFinancialGate: true,
    });

    const out = new ExcelJS.Workbook();
    await out.xlsx.load(merged);
    const outBoq = out.getWorksheet("BOQ")!;
    const outSummary = out.getWorksheet("Summary")!;

    // Hand-computed final rows:
    // R2 (001): $C$2*D$2 = 1000
    // R3 (003): $C3*D$2 = 5*100 = 500
    // R4 (004): C4*D7 = 2*300 = 600
    // R5 (005): C5*D5 = 4*150 = 600
    // R6 (006): C6*D2 = 10*100 = 1000
    // R7 (007): C7*D6 = 3*50 = 150
    // R8 (Total): SUM(E2:E7) = 3850
    expect(outBoq.getCell("E2").value).toMatchObject({ formula: "$C$2*D$2", result: 1000 });
    expect(outBoq.getCell("E3").value).toMatchObject({ formula: "$C3*D$2", result: 500 });
    expect(outBoq.getCell("E4").value).toMatchObject({ formula: "C4*D7", result: 600 });
    expect(outBoq.getCell("E5").value).toMatchObject({ formula: "C5*D5", result: 600 });
    expect(outBoq.getCell("E6").value).toMatchObject({ formula: "C6*D2", result: 1000 });
    expect(outBoq.getCell("E7").value).toMatchObject({ formula: "C7*D6", result: 150 });
    expect(outBoq.getCell("E8").value).toMatchObject({ formula: "SUM(E2:E7)", result: 3850 });
    expect(outSummary.getCell("B2").value).toMatchObject({ formula: "BOQ!E8", result: 3850 });
    expect(outSummary.getCell("B3").value).toMatchObject({ formula: "SUM(BOQ!E2:E7)", result: 3850 });

    // Also verify non-buffer fallback path produces identical translated formulas & totals
    const mergedFallback = await buildMergedXlsxBuffer(leftSheet, rightSheet, cs, {
      columnMappings: mappings,
      rightToLeftRowMap,
      strictFinancialGate: true,
    });
    const outFallback = new ExcelJS.Workbook();
    await outFallback.xlsx.load(mergedFallback);
    const fbBoq = outFallback.getWorksheet("BOQ")!;
    expect(fbBoq.getCell("E4").value).toMatchObject({ formula: "C4*D7", result: 600 });
    expect(fbBoq.getCell("E8").value).toMatchObject({ formula: "SUM(E2:E7)", result: 3850 });
  });

  it("R2.B: strictFinancialGate blocks unreviewed spec_changed rate transfer, malformed formula, same-sheet circular, and cross-sheet circular", async () => {
    // 1) unreviewed spec_changed
    const clean = new ExcelJS.Workbook();
    clean.addWorksheet("BOQ").addRows([["Code", "Total"], ["001", 100]]);
    const cleanBuf = await toArrayBuffer(clean);
    const cleanSheet = parseWorkbookArrayBuffer({ buffer: cleanBuf, fileName: "C.xlsx" }).sheets[0]!;
    await expect(
      buildMergedXlsxBuffer(cleanSheet, cleanSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: cleanBuf,
        strictFinancialGate: true,
        unreviewedSpecChangedIds: ["spec-diff-1"],
      }),
    ).rejects.toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "SPEC_CHANGE_UNREVIEWED", diffId: "spec-diff-1" }),
      ]),
    });

    // 2) malformed formula (=SUM(B2:B3 unclosed paren)
    const malformed = new ExcelJS.Workbook();
    malformed.addWorksheet("BOQ").addRows([
      ["Code", "Total"],
      ["001", 100],
      ["Total", { formula: "SUM(B2:B2", result: 100 }],
    ]);
    const malBuf = await toArrayBuffer(malformed);
    const malSheet = parseWorkbookArrayBuffer({ buffer: malBuf, fileName: "M.xlsx" }).sheets[0]!;
    await expect(
      buildMergedXlsxBuffer(malSheet, malSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: malBuf,
        strictFinancialGate: true,
      }),
    ).rejects.toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "UNRESOLVED_FORMULA", cellAddress: "B3" }),
      ]),
    });

    // 3) same-sheet circular formula
    const circ = new ExcelJS.Workbook();
    const cw = circ.addWorksheet("BOQ");
    cw.addRow(["Code", "A", "B"]);
    cw.addRow(["001", { formula: "C2+1", result: 1 }, { formula: "B2+1", result: 2 }]);
    const circBuf = await toArrayBuffer(circ);
    const circSheet = parseWorkbookArrayBuffer({ buffer: circBuf, fileName: "Circ.xlsx" }).sheets[0]!;
    await expect(
      buildMergedXlsxBuffer(circSheet, circSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: circBuf,
        strictFinancialGate: true,
      }),
    ).rejects.toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "CIRCULAR_FORMULA" }),
      ]),
    });

    // 4) cross-sheet circular formula (BOQ!B2 <-> Summary!A1)
    const xCirc = new ExcelJS.Workbook();
    xCirc.addWorksheet("BOQ").addRows([["Code", "Val"], ["001", { formula: "Summary!A1+1", result: 2 }]]);
    xCirc.addWorksheet("Summary").getCell("A1").value = { formula: "BOQ!B2+1", result: 3 };
    const xCircBuf = await toArrayBuffer(xCirc);
    const xCircSheet = parseWorkbookArrayBuffer({ buffer: xCircBuf, fileName: "XCirc.xlsx" }).sheets[0]!;
    let xErr: unknown;
    try {
      await buildMergedXlsxBuffer(xCircSheet, xCircSheet, createEmptyChangeSet(), {
        originalWorkbookBuffer: xCircBuf,
        strictFinancialGate: true,
      });
    } catch (e) {
      xErr = e;
    }
    expect(xErr).toBeInstanceOf(Error);
    const diags = (xErr as { diagnostics?: MergeDiagnostic[] }).diagnostics ?? [];
    expect(diags.some((d) => d.code === "CIRCULAR_FORMULA" || d.code === "UNRESOLVED_FORMULA")).toBe(true);
  });
});

describe("Gate 2 Challenger — R5 Adversarial Probes", () => {
  it("R5.A1: handles truncated/corrupt vbaProject.bin and cyclic FAT/MiniFAT/Dir without hanging", async () => {
    // 1) Truncated <512 bytes
    const z1 = new JSZip();
    z1.file("xl/vbaProject.bin", new Uint8Array(100));
    const res1 = await extractVbaModulesFromXlsmBuffer(await z1.generateAsync({ type: "arraybuffer" }));
    expect(res1.status).toBe("locked_or_unreadable");

    // 2) Cyclic FAT chain (sector 1 -> sector 1)
    const bin = new Uint8Array(3 * 512);
    const dv = new DataView(bin.buffer);
    [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => dv.setUint8(i, b));
    dv.setUint16(0x1e, 9, true);
    dv.setUint16(0x20, 6, true);
    dv.setUint32(0x2c, 1, true);
    dv.setUint32(0x30, 1, true); // firstDirSector = 1
    dv.setUint32(0x38, 4096, true);
    dv.setUint32(0x3c, 0xfffffffe, true);
    dv.setUint32(0x44, 0xfffffffe, true);
    for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, i === 0 ? 0 : 0xffffffff, true);
    const fatView = new DataView(bin.buffer, 512, 512);
    for (let i = 0; i < 128; i++) fatView.setUint32(i * 4, 0xffffffff, true);
    fatView.setUint32(0, 0xfffffffd, true);
    fatView.setUint32(4, 1, true); // FAT[1] = 1 (self-loop!)
    const z2 = new JSZip();
    z2.file("xl/vbaProject.bin", bin);
    const res2 = await extractVbaModulesFromXlsmBuffer(await z2.generateAsync({ type: "arraybuffer" }));
    expect(res2.status).toBe("locked_or_unreadable");
    expect(res2.warning).toMatch(/Cycle|غير قابل للقراءة/);
  });

  it("R5.A2: malformed CFB DIFAT self-loop and oversized streamSize must return locked_or_unreadable instead of OOM/DoS", () => {
    const script = `
      import { createRequire } from "node:module";
      const require = createRequire(${JSON.stringify(resolve(process.cwd(), "package.json"))});
      const JSZip = require("jszip");
      const { createServer } = require("vite");
      const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
      try {
        const { extractVbaModulesFromXlsmBuffer } = await vite.ssrLoadModule("/src/modules/boq-compare/adapters/vbaProjectParser.ts");
        const mode = process.argv[1];
        if (mode === "difat") {
          const bin = new Uint8Array(1024);
          const dv = new DataView(bin.buffer);
          [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => dv.setUint8(i, b));
          dv.setUint16(0x1e, 9, true);
          dv.setUint16(0x20, 6, true);
          dv.setUint32(0x2c, 0xffffffff, true);
          dv.setUint32(0x30, 0xfffffffe, true);
          dv.setUint32(0x44, 0, true);
          dv.setUint32(0x48, 0xffffffff, true);
          for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, 0xffffffff, true);
          const z = new JSZip(); z.file("xl/vbaProject.bin", bin);
          const r = await extractVbaModulesFromXlsmBuffer(await z.generateAsync({ type: "arraybuffer" }));
          console.log(JSON.stringify(r));
        } else {
          const bin = new Uint8Array(4 * 512);
          const dv = new DataView(bin.buffer);
          [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => dv.setUint8(i, b));
          dv.setUint16(0x1e, 9, true); dv.setUint16(0x20, 6, true);
          dv.setUint32(0x2c, 1, true); dv.setUint32(0x30, 1, true);
          dv.setUint32(0x38, 0xffffffff, true); dv.setUint32(0x3c, 0xfffffffe, true); dv.setUint32(0x44, 0xfffffffe, true);
          for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, i === 0 ? 0 : 0xffffffff, true);
          const fv = new DataView(bin.buffer, 512, 512);
          for (let i = 0; i < 128; i++) fv.setUint32(i * 4, 0xffffffff, true);
          fv.setUint32(0, 0xfffffffd, true); fv.setUint32(4, 0xfffffffe, true); fv.setUint32(8, 0xfffffffe, true);
          const writeDir = (idx, name, type, l, r, c, s, sz) => {
            const d = new DataView(bin.buffer, 1024 + idx * 128, 128);
            for (let i = 0; i < name.length; i++) d.setUint16(i * 2, name.charCodeAt(i), true);
            d.setUint16(0x40, (name.length + 1) * 2, true); d.setUint8(0x42, type);
            d.setUint32(0x44, l, true); d.setUint32(0x48, r, true); d.setUint32(0x4c, c, true);
            d.setUint32(0x74, s, true); d.setUint32(0x78, sz, true);
          };
          writeDir(0, "Root Entry", 5, 0xffffffff, 0xffffffff, 1, 2, 64);
          writeDir(1, "PROJECT", 2, 0xffffffff, 0xffffffff, 0xffffffff, 0, 0x7fffffff);
          const z = new JSZip(); z.file("xl/vbaProject.bin", bin);
          const r = await extractVbaModulesFromXlsmBuffer(await z.generateAsync({ type: "arraybuffer" }));
          console.log(JSON.stringify(r));
        }
      } finally { await vite.close(); }
    `;

    const difatRun = spawnSync(
      process.execPath,
      ["--max-old-space-size=256", "--input-type=module", "-e", script, "difat"],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(difatRun.status).toBe(0);
    expect(JSON.parse(difatRun.stdout.trim()).status).toBe("locked_or_unreadable");

    const miniRun = spawnSync(
      process.execPath,
      ["--max-old-space-size=256", "--input-type=module", "-e", script, "minifat"],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(miniRun.status).toBe(0);
    expect(JSON.parse(miniRun.stdout.trim()).status).toBe("locked_or_unreadable");
  }, 25_000);

  it("R5.B: CSV, XLSX, and HTML exports neutralize =1+1, \\t=CMD, +1+1, -1+1, @SUM and escape <img src=x onerror=alert(1)>", async () => {
    const payloads = ["=1+1", "\t=CMD", "+1+1", "-1+1", "@SUM(1,1)"];
    const wbA = makeWorkbook(
      "<img src=x onerror=alert(1)>.xlsx",
      ["Code", "Desc"],
      payloads.map((p, idx) => [`K${idx}`, p]),
    );
    const wbB = makeWorkbook(
      "Right.xlsx",
      ["Code", "Desc"],
      payloads.map((_, idx) => [`K${idx}`, "<img src=x onerror=alert(1)>"]),
    );
    const panes = [
      { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ];
    const alignment = buildMultiWorkbookAlignment(panes, 0);

    const csv = buildMultiDiffCsv(panes, alignment);
    for (const p of payloads) {
      expect(csv).toContain(`'${p}`);
    }

    const html = buildMultiDiffHtml(panes, alignment);
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const xlsxBuf = await buildMultiDiffXlsxBuffer(panes, alignment);
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(xlsxBuf);
    const ws = reopened.getWorksheet("Differences")!;
    payloads.forEach((p, idx) => {
      expect(ws.getCell(idx + 2, 7).value).toBe(`'${p}`);
    });

    // Also verify 2-file reportExport.ts
    const twoFileRes: CompareResult = {
      jobId: "j1",
      leftFileName: "<img src=x onerror=alert(1)>",
      rightFileName: "r.xlsx",
      leftSheetName: "BOQ",
      rightSheetName: "BOQ",
      elapsedMs: 1,
      counters: {
        totalGroups: 5,
        unchangedRows: 0,
        addedRows: 0,
        deletedRows: 0,
        modifiedRows: 5,
        formulaChangedRows: 0,
        movedRows: 0,
        ambiguousRows: 0,
        conflictRows: 0,
        changedCells: 5,
        baseTotal: 0,
        newTotal: 0,
        quantityImpact: 0,
        priceImpact: 0,
        additionImpact: 0,
        deletionImpact: 0,
        scopeChangeImpact: 0,
        netVariance: 0,
        variancePct: 0,
        reconciled: true,
      },
      groups: payloads.map((p, i) => ({
        id: `g${i}`,
        status: "modified",
        tags: [p],
        matchBasis: "exact_key",
        confidence: 1,
        leftRow: null,
        rightRow: null,
        keyValue: p,
        moved: false,
        cellDiffs: [],
        specDiffs: [],
        rateTransferAllowed: true,
        quantityImpact: 0,
        priceImpact: 0,
        additionImpact: 0,
        deletionImpact: 0,
        scopeChangeImpact: 0,
        netDelta: 0,
      })),
      warnings: [],
    };
    const csv2 = buildDiffCsv(twoFileRes);
    for (const p of payloads) expect(csv2).toContain(`'${p}`);
    const html2 = exportStyledHtmlReport(twoFileRes);
    expect(html2).not.toContain("<img src=x onerror=alert(1)>");
    const xlsx2 = await buildStyledExcelReportBuffer(twoFileRes);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(xlsx2);
    payloads.forEach((p, i) => {
      expect(wb2.getWorksheet("Differences")!.getCell(i + 2, 2).value).toBe(`'${p}`);
    });
  });

  it("R5.C: worker sessionId/generation supersession, cancel, and hard budget rejection without silent truncation", () => {
    const wbA = makeWorkbook("A.xlsx", ["Code", "Price"], [["001", 100]]);
    const wbB = makeWorkbook("B.xlsx", ["Code", "Price"], [["001", 200]]);
    const panes = [
      { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ];

    const emitted: CompareWorkerResponse[] = [];
    handleCompareWorkerMessage(
      { type: "align_multi", jobId: "j1", sessionId: "s1", generation: 1, panes },
      (p) => emitted.push(p),
    );
    handleCompareWorkerMessage(
      { type: "align_multi", jobId: "j2", sessionId: "s1", generation: 2, panes },
      (p) => emitted.push(p),
    );
    handleCompareWorkerMessage(
      { type: "cancel", jobId: "j2", sessionId: "s1", generation: 2 },
      (p) => emitted.push(p),
    );
    handleCompareWorkerMessage(
      { type: "align_multi", jobId: "j3", sessionId: "s2", generation: 1, panes },
      (p) => emitted.push(p),
    );

    const dones = emitted.filter((e) => e.type === "multi_done");
    expect(dones.map((d) => `${d.sessionId}:${d.generation}`)).toEqual(["s1:1", "s1:2", "s2:1"]);

    // Exceed HARD_ROW_TARGET_LIMIT -> BUDGET_EXCEEDED error, no silent truncation
    const hugeSheet: CanonicalSheet = {
      ...wbA.sheets[0]!,
      rowCount: HARD_ROW_TARGET_LIMIT + 1,
    };
    const hugeWb: CanonicalWorkbook = { ...wbA, sheets: [hugeSheet] };
    const budgetEmitted: CompareWorkerResponse[] = [];
    handleCompareWorkerMessage(
      {
        type: "align_multi",
        jobId: "j-huge",
        sessionId: "s3",
        generation: 1,
        panes: [
          { id: "a", workbook: hugeWb, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
          { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        ],
      },
      (p) => budgetEmitted.push(p),
    );
    expect(budgetEmitted).toHaveLength(1);
    expect(budgetEmitted[0]).toMatchObject({ type: "error", code: "BUDGET_EXCEEDED" });
  });
});
