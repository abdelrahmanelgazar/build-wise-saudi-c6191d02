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
});
