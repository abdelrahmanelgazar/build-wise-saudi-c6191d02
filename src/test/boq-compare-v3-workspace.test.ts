import { describe, expect, it } from "vitest";
import {
  buildAlignmentIndex,
  colIndexToLetter,
  filterUnifiedDiffs,
  parseCellAddress,
} from "../modules/boq-compare/engine/alignmentIndex";
import {
  applyMergeDecision,
  createEmptyChangeSet,
  getResolvedDiffIds,
  redoChangeSet,
  undoChangeSet,
} from "../modules/boq-compare/engine/changeSet";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";
import type { CanonicalCell, CanonicalRow, CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";

function makeCell(colIndex: number, rowIndex: number, raw: string | number, formula?: string): CanonicalCell {
  const addr = `${colIndexToLetter(colIndex)}${rowIndex + 1}`;
  return {
    address: addr,
    colIndex,
    rowIndex,
    kind: formula ? "formula" : typeof raw === "number" ? "number" : "string",
    rawValue: raw,
    displayText: String(raw),
    ...(formula ? { formula, cachedResultState: "cached" } : {}),
  };
}

function makeSheet(name: string, headers: string[], data: Array<Array<string | number>>): CanonicalSheet {
  const headerRow: CanonicalRow = {
    sourceRowIndex: 0,
    cells: Object.fromEntries(headers.map((h, c) => [c, makeCell(c, 0, h)])),
  };
  const dataRows: CanonicalRow[] = data.map((arr, r) => ({
    sourceRowIndex: r + 1,
    cells: Object.fromEntries(arr.map((v, c) => [c, makeCell(c, r + 1, v)])),
  }));
  return {
    name,
    orderIndex: 0,
    isHidden: false,
    rowCount: dataRows.length + 1,
    colCount: headers.length,
    headers,
    headerRowIndex: 0,
    rows: [headerRow, ...dataRows],
    mergedRanges: [],
    warnings: [],
  };
}

function makeWorkbook(fileName: string, sheet: CanonicalSheet): CanonicalWorkbook {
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

describe("Compare Center V3.0 — AlignmentIndex & ChangeSet", () => {
  it("converts column indices and parses Excel cell addresses like D2042", () => {
    expect(colIndexToLetter(0)).toBe("A");
    expect(colIndexToLetter(3)).toBe("D");
    expect(colIndexToLetter(25)).toBe("Z");
    expect(colIndexToLetter(26)).toBe("AA");
    expect(parseCellAddress("D2042")).toEqual({ colIndex: 3, rowIndex: 2041 });
    expect(parseCellAddress("E520")).toEqual({ colIndex: 4, rowIndex: 519 });
    expect(parseCellAddress("INVALID")).toBeNull();
  });

  it("keeps ALL rows visible with 0 diffs when workbooks are identical", () => {
    const sheet = makeSheet("Sheet1", ["Code", "Description", "Qty", "Rate"], [
      ["1", "Concrete", 10, 250],
      ["2", "Steel", 20, 2800],
    ]);
    const result = runCompareEngine({
      leftWorkbook: makeWorkbook("A.xlsx", sheet),
      rightWorkbook: makeWorkbook("B.xlsx", sheet),
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: sheet.name,
        rightSheetName: sheet.name,
        keyColIndicesLeft: [0],
        keyColIndicesRight: [0],
        columnMappings: [
          { canonicalRole: "item_code", label: "Code", leftColIndex: 0, rightColIndex: 0, leftHeader: "Code", rightHeader: "Code", moved: false },
          { canonicalRole: "description_en", label: "Description", leftColIndex: 1, rightColIndex: 1, leftHeader: "Description", rightHeader: "Description", moved: false },
          { canonicalRole: "quantity", label: "Qty", leftColIndex: 2, rightColIndex: 2, leftHeader: "Qty", rightHeader: "Qty", moved: false },
          { canonicalRole: "unit_price", label: "Rate", leftColIndex: 3, rightColIndex: 3, leftHeader: "Rate", rightHeader: "Rate", moved: false },
        ],
      },
    });
    const idx = buildAlignmentIndex(sheet, sheet, result);
    expect(idx.diffItems).toHaveLength(0);
    expect(idx.slots.length).toBeGreaterThanOrEqual(2);
  });

  it("aligns shifted rows, creates hatched placeholder slots for added/deleted rows, and tracks +500 financial impact", () => {
    const left = makeSheet("BOQ", ["Code", "Description", "Qty", "Rate"], [
      ["1", "Deleted Item", 5, 100],
      ["2", "Concrete", 10, 100],
    ]);
    const right = makeSheet("BOQ", ["Code", "Description", "Qty", "Rate"], [
      ["2", "Concrete", 15, 100],
      ["3", "Added Item", 2, 300],
    ]);
    const result = runCompareEngine({
      leftWorkbook: makeWorkbook("REV00.xlsx", left),
      rightWorkbook: makeWorkbook("REV01.xlsx", right),
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: left.name,
        rightSheetName: right.name,
        keyColIndicesLeft: [0],
        keyColIndicesRight: [0],
        columnMappings: [
          { canonicalRole: "item_code", label: "Code", leftColIndex: 0, rightColIndex: 0, leftHeader: "Code", rightHeader: "Code", moved: false },
          { canonicalRole: "description_en", label: "Description", leftColIndex: 1, rightColIndex: 1, leftHeader: "Description", rightHeader: "Description", moved: false },
          { canonicalRole: "quantity", label: "Qty", leftColIndex: 2, rightColIndex: 2, leftHeader: "Qty", rightHeader: "Qty", moved: false },
          { canonicalRole: "unit_price", label: "Rate", leftColIndex: 3, rightColIndex: 3, leftHeader: "Rate", rightHeader: "Rate", moved: false },
        ],
      },
    });
    const idx = buildAlignmentIndex(left, right, result);

    // Deleted row has rightPlaceholder=true; Added row has leftPlaceholder=true
    expect(idx.slots.some((s) => s.status === "deleted" && s.rightPlaceholder)).toBe(true);
    expect(idx.slots.some((s) => s.status === "added" && s.leftPlaceholder)).toBe(true);

    // Qty 10 -> 15 @ rate 100 => +500 SAR impact
    const qtySlot = idx.slots.find((s) => s.keyValue.toLowerCase() === "2");
    expect(qtySlot).toBeDefined();
    expect(qtySlot?.quantityImpact).toBe(500);
  });

  it("supports Pro Merge ChangeSet Undo/Redo without mutating original state", () => {
    let cs = createEmptyChangeSet();
    cs = applyMergeDecision(cs, {
      diffId: "d1",
      action: "accept_right",
      sheetName: "Sheet1",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 2,
      value: 15,
      formula: null,
    });
    expect(getResolvedDiffIds(cs).has("d1")).toBe(true);

    const undone = undoChangeSet(cs);
    expect(getResolvedDiffIds(undone).size).toBe(0);

    const redone = redoChangeSet(undone);
    expect(getResolvedDiffIds(redone).has("d1")).toBe(true);
  });

  it("exposes all 5,000 diffs in UnifiedDiffItem[] with zero 100-row truncation and accurate filters", () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({
      id: `diff-${i}`,
      groupId: `g-${i}`,
      slotIndex: i,
      sheetName: "Sheet1",
      cellAddress: `C${i + 2}`,
      leftAddress: `C${i + 2}`,
      rightAddress: `C${i + 2}`,
      itemLabel: `Item ${i}`,
      colLabel: "Rate",
      colIndex: 2,
      visualKind: (i % 10 === 0 ? "added" : "modified") as "added" | "modified",
      symbol: i % 10 === 0 ? "+" : "Δ",
      oldValue: "100",
      newValue: "120",
      oldFormula: null,
      newFormula: null,
      numericDelta: 20,
      percentDelta: 20,
      financialImpact: 200,
    }));

    expect(filterUnifiedDiffs(items, "all", new Set())).toHaveLength(5000);
    expect(filterUnifiedDiffs(items, "added_rows", new Set())).toHaveLength(500);
    expect(filterUnifiedDiffs(items, "resolved", new Set(["diff-0", "diff-1"]))).toHaveLength(2);
    expect(filterUnifiedDiffs(items, "unresolved", new Set(["diff-0", "diff-1"]))).toHaveLength(4998);
  });
});
