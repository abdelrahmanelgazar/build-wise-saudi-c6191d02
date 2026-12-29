import { describe, expect, it } from "vitest";
import { buildMultiWorkbookAlignment } from "../modules/boq-compare/engine/multiWorkbookAlignment";
import type { CanonicalCell, CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";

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
          const cell: CanonicalCell & { comment?: string | null } = {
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
            displayText:
              spec.display ?? (spec.raw === null ? "" : String(spec.raw)),
            numFmt: spec.numFmt,
            formula: spec.formula ?? null,
          };
          if (spec.comment !== undefined) {
            cell.comment = spec.comment;
          }
          cells[c] = cell;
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
      return {
        sourceRowIndex: idx + 1,
        cells,
      };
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

describe("Compare Center V3.2.3 — R1.1 & R1.2 Regression Tests (TDD-First)", () => {
  it("R1.1: reordered identical columns (Code|Unit|Price vs Code|Price|Unit) emit 0 diffs", () => {
    const wbA = makeWorkbook("A.xlsx", ["Code", "Unit", "Price"], [
      ["A", "ton", 3000],
    ]);
    const wbB = makeWorkbook("B.xlsx", ["Code", "Price", "Unit"], [
      ["A", 3000, "ton"],
    ]);

    const res = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      ],
      0,
    );

    expect(res.diffItems).toHaveLength(0);
    expect(res.counters.totalDiffItems).toBe(0);
    expect(res.counters.identical).toBe(1);
    expect(res.counters.modified).toBe(0);
  });

  it("R1.1: records per-pane original cellAddresses & colIndices across reordered columns and counts simultaneous value+formula+format+comment flags once", () => {
    const wbA = makeWorkbook("A.xlsx", ["Code", "Unit", "Price"], [
      [
        "A",
        "ton",
        {
          raw: 3000,
          display: "3,000.00",
          formula: "=10*300",
          numFmt: "#,##0.00",
          comment: "Base offer",
        },
      ],
    ]);
    const wbB = makeWorkbook("B.xlsx", ["Code", "Price", "Unit"], [
      [
        "A",
        {
          raw: 3500,
          display: "3500.0",
          formula: "=10*350",
          numFmt: "0.0",
          comment: "Revised offer",
        },
        "ton",
      ],
    ]);

    const res = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      ],
      0,
    );

    expect(res.diffItems).toHaveLength(1);
    expect(res.counters.totalDiffItems).toBe(1);

    const diff = res.diffItems[0]! as unknown as {
      cellAddresses: Array<string | null>;
      colIndices?: Array<number | null>;
      flags?: string[];
      formatChanged?: boolean;
      commentChanged?: boolean;
    };

    expect(diff.cellAddresses).toEqual(["C2", "B2"]);
    expect(diff.colIndices).toEqual([2, 1]);
    expect(diff.formatChanged).toBe(true);
    expect(diff.commentChanged).toBe(true);
    expect(diff.flags).toEqual(
      expect.arrayContaining(["value", "formula", "format", "comment"]),
    );
    expect(new Set(diff.flags).size).toBe(diff.flags?.length);
  });

  it("R1.1: distinguishes missingColumn vs blank vs 0 vs missingRow, and flags duplicate headers without silent merge", () => {
    const wbZero = makeWorkbook("Zero.xlsx", ["Code", "Price", "Notes"], [
      ["001", 0, "ok"],
    ]);
    const wbBlank = makeWorkbook("Blank.xlsx", ["Code", "Price", "Notes"], [
      ["001", "", ""],
    ]);
    const wbMissingCol = makeWorkbook("MissingCol.xlsx", ["Code", "Price"], [
      ["001", 0],
    ]);
    const wbMissingRow = makeWorkbook("MissingRow.xlsx", ["Code", "Price", "Notes"], [
      ["999", 50, "other"],
    ]);

    const distinctRes = buildMultiWorkbookAlignment(
      [
        { id: "zero", workbook: wbZero, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "blank", workbook: wbBlank, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "missingCol", workbook: wbMissingCol, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "missingRow", workbook: wbMissingRow, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      ],
      0,
    );

    const notesDiff = distinctRes.diffItems.find(
      (d) =>
        d.keyValue === "001" &&
        (d.colLabel.toLowerCase().includes("note") || d.colIndex === 2),
    );
    const priceDiff = distinctRes.diffItems.find(
      (d) =>
        d.keyValue === "001" &&
        (d.colLabel.toLowerCase().includes("price") || d.colIndex === 1),
    );

    expect(priceDiff).toBeDefined();
    expect(priceDiff!.displayValues[0]).toBe("0");
    expect(priceDiff!.displayValues[1]).toBe("فارغ");
    expect(priceDiff!.displayValues[3]).toBe("غائب");

    expect(notesDiff).toBeDefined();
    // Pane 0 ("ok"), Pane 1 ("فارغ" blank), Pane 2 (missingColumn - NOT "فارغ" and NOT "0"), Pane 3 ("غائب" missingRow)
    expect(notesDiff!.displayValues[1]).toBe("فارغ");
    expect(notesDiff!.displayValues[3]).toBe("غائب");
    expect(notesDiff!.displayValues[2]).not.toBe("فارغ");
    expect(notesDiff!.displayValues[2]).not.toBe("0");
    expect(notesDiff!.displayValues[2]).not.toBe("غائب");
    expect(notesDiff!.cellAddresses[2]).toBeNull();

    // Duplicate header disambiguation warning (confirmedDuplicateHeaders = false)
    const wbDupHeaders = makeWorkbook("DupHdr.xlsx", ["Code", "Rate", "Rate"], [
      ["001", 100, 200],
    ]);
    const wbSingleHeader = makeWorkbook("SingleHdr.xlsx", ["Code", "Rate"], [
      ["001", 100],
    ]);

    const dupRes = buildMultiWorkbookAlignment(
      [
        { id: "dup", workbook: wbDupHeaders, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
        { id: "single", workbook: wbSingleHeader, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      ],
      0,
    ) as unknown as {
      diffItems: Array<{ displayValues: string[]; fieldId?: string }>;
      warnings?: string[];
      duplicateHeaderWarnings?: string[];
      confirmedDuplicateHeaders?: boolean;
    };

    const hasDupWarning =
      dupRes.confirmedDuplicateHeaders === false ||
      (dupRes.duplicateHeaderWarnings?.length ?? 0) > 0 ||
      (dupRes.warnings?.some((w) => /duplicate|مكرر/i.test(w)) ?? false);
    expect(hasDupWarning).toBe(true);
    // Second "Rate" column (200) must remain preserved as an independent logical column rather than dropped/overwritten
    expect(dupRes.diffItems.some((d) => d.displayValues.includes("200"))).toBe(true);
  });

  it("R1.2: normalizes compatible units (3000 SAR/ton vs 4 SAR/kg -> 4000 SAR/ton) so Supplier A (ton) is lowest", () => {
    const supplierA = makeWorkbook("SupplierA.xlsx", ["Code", "Unit", "Unit Price"], [
      ["001", "ton", 3000],
    ]);
    const supplierB = makeWorkbook("SupplierB.xlsx", ["Code", "Unit", "Unit Price"], [
      ["001", "kg", 4],
    ]);

    const res = buildMultiWorkbookAlignment(
      [
        { id: "supA", workbook: supplierA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "supB", workbook: supplierB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );

    const slot = res.slots[0]! as unknown as {
      lowestPaneIdx: number | null;
      highestPaneIdx: number | null;
      normalizedPrices?: Array<number | null>;
      rankingBlockedReason?: string | null;
    };

    expect(slot.lowestPaneIdx).toBe(0);
    expect(slot.highestPaneIdx).toBe(1);
    expect(slot.normalizedPrices).toEqual([3000, 4000]);
    expect(slot.rankingBlockedReason ?? null).toBeNull();

    const priceDiff = res.diffItems.find((d) => d.colIndex === 2) as unknown as {
      lowestPaneIdx: number | null;
      highestPaneIdx: number | null;
      normalizedPrices?: Array<number | null>;
      rankingBlockedReason?: string | null;
    };
    expect(priceDiff).toBeDefined();
    expect(priceDiff.lowestPaneIdx).toBe(0);
    expect(priceDiff.highestPaneIdx).toBe(1);
    expect(priceDiff.normalizedPrices).toEqual([3000, 4000]);
  });

  it("R1.2: blocks lowest/highest price ranking when units are incompatible (m2 vs m3), missing, currencies mismatch (SAR vs USD), or keys are duplicate/ambiguous", () => {
    // 1) Incompatible units: m2 vs m3
    const wbM2 = makeWorkbook("M2.xlsx", ["Code", "Unit", "Price"], [["001", "m2", 100]]);
    const wbM3 = makeWorkbook("M3.xlsx", ["Code", "Unit", "Price"], [["001", "m3", 200]]);
    const resIncompatible = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbM2, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbM3, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );
    const slotIncompat = resIncompatible.slots[0]! as unknown as {
      lowestPaneIdx: number | null;
      highestPaneIdx: number | null;
      rankingBlockedReason?: string | null;
    };
    expect(slotIncompat.lowestPaneIdx).toBeNull();
    expect(slotIncompat.highestPaneIdx).toBeNull();
    expect(slotIncompat.rankingBlockedReason).toBeTruthy();

    // 2) Missing unit in one workbook
    const wbWithUnit = makeWorkbook("WithUnit.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 3000]]);
    const wbMissingUnit = makeWorkbook("NoUnit.xlsx", ["Code", "Unit", "Price"], [["001", "", 2500]]);
    const resMissingUnit = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbWithUnit, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbMissingUnit, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );
    const slotMissingUnit = resMissingUnit.slots[0]! as unknown as {
      lowestPaneIdx: number | null;
      highestPaneIdx: number | null;
      rankingBlockedReason?: string | null;
    };
    expect(slotMissingUnit.lowestPaneIdx).toBeNull();
    expect(slotMissingUnit.highestPaneIdx).toBeNull();
    expect(slotMissingUnit.rankingBlockedReason).toBeTruthy();

    // 3) Currency mismatch: SAR vs USD
    const wbSar = makeWorkbook("SAR.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 3000]]);
    const wbUsd = makeWorkbook("USD.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 900]]);
    const resCurrency = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbSar, sheetName: "BOQ", keyCols: [0], valueCol: 2, currency: "SAR" } as never,
        { id: "b", workbook: wbUsd, sheetName: "BOQ", keyCols: [0], valueCol: 2, currency: "USD" } as never,
      ],
      0,
    );
    const slotCurrency = resCurrency.slots[0]! as unknown as {
      lowestPaneIdx: number | null;
      highestPaneIdx: number | null;
      rankingBlockedReason?: string | null;
    };
    expect(slotCurrency.lowestPaneIdx).toBeNull();
    expect(slotCurrency.highestPaneIdx).toBeNull();
    expect(slotCurrency.rankingBlockedReason).toBeTruthy();

    // 4) Duplicate / ambiguous keys
    const wbDup = makeWorkbook("Dup.xlsx", ["Code", "Unit", "Price"], [
      ["001", "ton", 2800],
      ["001", "ton", 3200],
    ]);
    const wbRef = makeWorkbook("Ref.xlsx", ["Code", "Unit", "Price"], [["001", "ton", 3000]]);
    const resDup = buildMultiWorkbookAlignment(
      [
        { id: "a", workbook: wbRef, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbDup, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ],
      0,
    );
    expect(resDup.counters.ambiguous).toBe(3);
    for (const s of resDup.slots) {
      expect(s.lowestPaneIdx).toBeNull();
      expect(s.highestPaneIdx).toBeNull();
    }
  });
});
