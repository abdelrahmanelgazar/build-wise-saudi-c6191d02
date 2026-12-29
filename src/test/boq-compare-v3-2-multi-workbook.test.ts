import { compareCells } from "../modules/boq-compare/engine/cellDiff";
import { describe, expect, it } from "vitest";
import { buildMultiWorkbookAlignment } from "../modules/boq-compare/engine/multiWorkbookAlignment";
import type { CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";

function makeWorkbook(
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
    id: fileName,
    sourceKind: "excel",
    fileName,
    sheets: [sheet],
    warnings: [],
    rowLimitWarning: false,
    createdAt: new Date().toISOString(),
  };
}

describe("Compare Center V3.2 — Multi-Workbook Alignment Engine", () => {
  it("reports missing rows and changed quantities among the remaining workbooks", () => {
    const make = (name: string, rows: Array<Array<string | number>>) =>
      ({ id: name, workbook: makeWorkbook(name, ["Code", "Qty", "Total"], rows), sheetName: "BOQ", keyCols: [0], valueCol: 2 });
    const result = buildMultiWorkbookAlignment([
      make("reference", [["001", 10, 1000]]),
      make("offer-a", [["001", 15, 1500]]),
      make("offer-b", [["002", 1, 100]]),
    ]);
    const differences = result.diffItems.filter((item) => item.keyValue === "001");
    expect(differences.map((item) => item.kind)).toEqual(["missing", "value", "value"]);
    expect(differences[1]?.displayValues).toEqual(["10", "15", "غائب"]);
  });

  it("detects EXACT text changes with identical zero results in every comparison mode", () => {
    const make = (id: string, literal: string) => {
      const workbook = makeWorkbook(id, ["Code", "Option", "Total"], [["A", "Other", 0]]);
      const cell = workbook.sheets[0]!.rows[0]!.cells[2]!;
      cell.formula = `=IF(EXACT(B2,"${literal}"),500,0)`;
      return { id, workbook, sheetName: "BOQ", keyCols: [0], valueCol: 2, cell };
    };
    const left = make("left", "ALT A");
    const right = make("right", "ALTA");
    const result = buildMultiWorkbookAlignment([left, right], 0);
    expect(result.diffItems).toHaveLength(1);
    expect(result.diffItems[0]!.flags).toEqual(["formula"]);
    for (const formulaMode of ["literal", "r1c1"] as const) {
      const diff = compareCells({
        canonicalRole: "total", colLabel: "Total", leftCell: left.cell, rightCell: right.cell,
        numericTolerance: 0, formulaMode, ignoreWhitespace: true, ignoreCase: true,
      });
      expect(diff.formulaState).toBe("formula_changed_same_value");
      expect(diff.valueChanged).toBe(false);
    }
  });

  it("preserves spaces and case inside formula string literals", () => {
    const make = (name: string, literal: string) => {
      const workbook = makeWorkbook(name, ["Code", "Result"], [["001", "x"]]);
      workbook.sheets[0]!.rows[0]!.cells[1]!.formula = `IF(A2>0,"${literal}","x")`;
      return { id: name, workbook, sheetName: "BOQ", keyCols: [0], valueCol: 1 };
    };
    const result = buildMultiWorkbookAlignment([make("a", "AB"), make("b", "A B")]);
    expect(result.diffItems.some((item) => item.formulaChanged)).toBe(true);
  });
  it("aligns 3 workbooks with shifted rows, missing/added items, and highlights lowest/highest offers", () => {
    const ref = makeWorkbook("BOQ.xlsx", ["Code", "Desc", "Rate"], [
      ["S1", "Steel", 2800],
      ["S2", "Concrete", 250],
      ["S3", "Insulation", 45],
    ]);
    const offerA = makeWorkbook("Offer-A.xlsx", ["Code", "Desc", "Rate"], [
      ["S2", "Concrete", 240], // shifted!
      ["S1", "Steel", 2750],   // lowest
      ["S3", "Insulation", 50], // highest
    ]);
    const offerB = makeWorkbook("Offer-B.xlsx", ["Code", "Desc", "Rate"], [
      ["S1", "Steel", 2900],   // highest
      ["S2", "Concrete", 260], // highest
      ["S4", "Paint", 35],     // added
    ]);

    const res = buildMultiWorkbookAlignment([
      { id: "p0", workbook: ref, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: offerA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p2", workbook: offerB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ], 0);

    expect(res.counters.totalSlots).toBe(4);
    expect(res.counters.added).toBe(1);   // S4
    expect(res.counters.missing).toBe(1); // S3 missing in Offer-B

    const steel = res.slots.find((s) => s.keyValue === "S1")!;
    expect(steel.lowestPaneIdx).toBe(1);  // Offer-A (2750)
    expect(steel.highestPaneIdx).toBe(2); // Offer-B (2900)
    expect(res.paneRowToSlot[1]!.get(2)).toBe(steel.slotIndex); // Offer-A row index 2 maps to S1!
  });

  it("aligns 4 workbooks using composite keys [Sec | Code] and prevents false merges", () => {
    const mk = (name: string, rate: number) =>
      makeWorkbook(name, ["Sec", "Code", "Desc", "Rate"], [
        ["01", "100", "Concrete A", rate],
        ["02", "100", "Concrete B", rate + 10],
      ]);

    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: mk("Ref.xlsx", 250), sheetName: "BOQ", keyCols: [0, 1], valueCol: 3 },
      { id: "1", workbook: mk("A.xlsx", 240), sheetName: "BOQ", keyCols: [0, 1], valueCol: 3 },
      { id: "2", workbook: mk("B.xlsx", 260), sheetName: "BOQ", keyCols: [0, 1], valueCol: 3 },
      { id: "3", workbook: mk("C.xlsx", 245), sheetName: "BOQ", keyCols: [0, 1], valueCol: 3 },
    ], 0);

    expect(res.counters.ambiguous).toBe(0);
    expect(res.counters.totalSlots).toBe(2);
    expect(res.slots.map((s) => s.keyValue)).toEqual(["01 | 100", "02 | 100"]);
  });

  it("flags duplicate and blank keys as ambiguous manual-review rows without dropping them", () => {
    const ref = makeWorkbook("Ref.xlsx", ["Code", "Desc", "Rate"], [
      ["001", "Concrete", 100],
      ["001", "Steel", 200],
      ["", "No Code", 50],
    ]);
    const other = makeWorkbook("Other.xlsx", ["Code", "Desc", "Rate"], [
      ["001", "Steel", 210],
      ["001", "Concrete", 110],
    ]);

    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: ref, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "1", workbook: other, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ], 0);

    // ALL 5 rows preserved, ZERO auto-merged!
    expect(res.counters.totalSlots).toBe(5);
    expect(res.counters.ambiguous).toBe(5);
    expect(res.slots.every((s) => s.needsManualReview)).toBe(true);
  });

  it("performance benchmark: aligns 3 workbooks x 5,000 rows each in under 1.5s", () => {
    const makeBig = (name: string, offset: number) =>
      makeWorkbook(
        name,
        ["Code", "Desc", "Rate"],
        Array.from({ length: 5000 }, (_, i) => [`ITEM-${i}`, `Description ${i}`, 100 + offset + (i % 50)]),
      );

    const t0 = performance.now();
    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: makeBig("Ref.xlsx", 0), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "1", workbook: makeBig("OfferA.xlsx", 5), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "2", workbook: makeBig("OfferB.xlsx", -5), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ], 0);
    const elapsed = performance.now() - t0;

    expect(res.counters.totalSlots).toBe(5000);
    expect(elapsed).toBeLessThan(1500);
  });

  it("V3.2.1: Detects formula differences even when calculated values are equal (=C2*D2 vs =100*10)", () => {
    const mkWithFormula = (name: string, formula: string) => {
      const wb = makeWorkbook(name, ["Code", "Desc", "Qty", "Rate", "Total"], [["001", "Concrete", 10, 100, 1000]]);
      wb.sheets[0]!.rows[0]!.cells[4] = {
        address: "E2",
        colIndex: 4,
        rowIndex: 1,
        kind: "formula",
        rawValue: 1000,
        displayText: "1000",
        formula,
      };
      return wb;
    };

    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: mkWithFormula("A.xlsx", "=C2*D2"), sheetName: "BOQ", keyCols: [0], valueCol: 4 },
      { id: "1", workbook: mkWithFormula("B.xlsx", "=C2*D2"), sheetName: "BOQ", keyCols: [0], valueCol: 4 },
      { id: "2", workbook: mkWithFormula("C.xlsx", "=100*10"), sheetName: "BOQ", keyCols: [0], valueCol: 4 },
    ], 0);

    expect(res.counters.identical).toBe(0);
    expect(res.counters.modified).toBe(1);
    expect(res.counters.formulaDiffs).toBe(1);
    expect(res.diffItems[0]!.kind).toBe("formula");
    expect(res.diffItems[0]!.formulas).toEqual(["=C2*D2", "=C2*D2", "=100*10"]);
  });

  it("V3.2.1: Changing ONLY C2 reports C2 and [10, 10, 15] (NOT valueCol D2)", () => {
    const wb1 = makeWorkbook("Ref.xlsx", ["Code", "Desc", "Qty", "Rate"], [["001", "Concrete", 10, 100]]);
    const wb2 = makeWorkbook("B.xlsx", ["Code", "Desc", "Qty", "Rate"], [["001", "Concrete", 10, 100]]);
    const wb3 = makeWorkbook("C.xlsx", ["Code", "Desc", "Qty", "Rate"], [["001", "Concrete", 15, 100]]);

    const res = buildMultiWorkbookAlignment([
      { id: "0", workbook: wb1, sheetName: "BOQ", keyCols: [0], valueCol: 3 },
      { id: "1", workbook: wb2, sheetName: "BOQ", keyCols: [0], valueCol: 3 },
      { id: "2", workbook: wb3, sheetName: "BOQ", keyCols: [0], valueCol: 3 },
    ], 0);

    expect(res.diffItems).toHaveLength(1);
    expect(res.diffItems[0]!.cellAddresses).toEqual(["C2", "C2", "C2"]);
    expect(res.diffItems[0]!.displayValues).toEqual(["10", "10", "15"]);
  });

  it("V3.2.1: Changing 3 cells in the same item emits 3 separate cell diff items & preserves all 5,000+ diffs", () => {
    const wb1 = makeWorkbook("Ref.xlsx", ["Code", "Desc", "Qty", "Rate"], [["001", "Old", 10, 100]]);
    const wb2 = makeWorkbook("New.xlsx", ["Code", "Desc", "Qty", "Rate"], [["001", "New", 20, 200]]);
    const r3 = buildMultiWorkbookAlignment([
      { id: "0", workbook: wb1, sheetName: "BOQ", keyCols: [0], valueCol: 3 },
      { id: "1", workbook: wb2, sheetName: "BOQ", keyCols: [0], valueCol: 3 },
    ], 0);
    expect(r3.diffItems).toHaveLength(3);

    // 5,000 diffs with ZERO truncation
    const big1 = makeWorkbook("B1.xlsx", ["Code", "Val"], Array.from({ length: 5000 }, (_, i) => [`K${i}`, i]));
    const big2 = makeWorkbook("B2.xlsx", ["Code", "Val"], Array.from({ length: 5000 }, (_, i) => [`K${i}`, i + 1]));
    const rBig = buildMultiWorkbookAlignment([
      { id: "0", workbook: big1, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "1", workbook: big2, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ], 0);
    expect(rBig.diffItems).toHaveLength(5000);
  });

  it("V3.2.1: Aligns 5 workbooks simultaneously and distinguishes blank vs 0 vs absent", () => {
    const wbs = [1, 2, 3, 4, 5].map((n) =>
      makeWorkbook(`F${n}.xlsx`, ["Code", "Val"], [["001", n * 100]]),
    );
    const res5 = buildMultiWorkbookAlignment(
      wbs.map((wb, i) => ({ id: String(i), workbook: wb, sheetName: "BOQ", keyCols: [0], valueCol: 1 })),
      0,
    );
    expect(res5.diffItems).toHaveLength(1);
    expect(res5.diffItems[0]!.displayValues).toEqual(["100", "200", "300", "400", "500"]);

    // Blank vs 0 vs absent
    const wBlank = makeWorkbook("Blank.xlsx", ["Code", "Val"], [["001", ""]]);
    const wZero = makeWorkbook("Zero.xlsx", ["Code", "Val"], [["001", 0]]);
    const wAbs = makeWorkbook("Abs.xlsx", ["Code", "Val"], [["001", 0]]);
    delete wAbs.sheets[0]!.rows[0]!.cells[1];

    const rDist = buildMultiWorkbookAlignment([
      { id: "0", workbook: wBlank, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "1", workbook: wZero, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "2", workbook: wAbs, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ], 0);
    expect(rDist.counters.modified).toBe(1);
    expect(rDist.diffItems[0]!.displayValues).toEqual(["فارغ", "0", "غائب"]);
  });
});
