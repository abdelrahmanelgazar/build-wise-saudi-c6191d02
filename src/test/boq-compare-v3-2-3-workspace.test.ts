// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FileDropZone } from "../components/ui/file-drop-zone";
import { MultiWorkbookWorkspace } from "../components/boq-compare/multi-workbook-workspace";
import { ExcelCompareWorkspace } from "../components/boq-compare/excel-workspace";
import { colIndexToLetter } from "../modules/boq-compare/engine/alignmentIndex";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";
import type { MultiWorkbookPaneConfig } from "../modules/boq-compare/engine/multiWorkbookAlignment";
import type {
  CanonicalCell,
  CanonicalRow,
  CanonicalSheet,
  CanonicalWorkbook,
} from "../modules/boq-compare/types/canonical";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.DOMRect === "undefined") {
    globalThis.DOMRect = class DOMRect {
      x: number;
      y: number;
      width: number;
      height: number;
      top: number;
      right: number;
      bottom: number;
      left: number;
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
        this.top = y;
        this.left = x;
        this.right = x + width;
        this.bottom = y + height;
      }
      toJSON() {
        return {
          x: this.x,
          y: this.y,
          width: this.width,
          height: this.height,
          top: this.top,
          right: this.right,
          bottom: this.bottom,
          left: this.left,
        };
      }
      static fromRect(other?: DOMRectInit) {
        return new DOMRect(other?.x ?? 0, other?.y ?? 0, other?.width ?? 0, other?.height ?? 0);
      }
    } as unknown as typeof DOMRect;
  }
  if (typeof HTMLElement.prototype.scrollIntoView === "undefined") {
    HTMLElement.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeCell(
  colIndex: number,
  rowIndex: number,
  raw: string | number | null,
  options?: { formula?: string; comment?: string; numFmt?: string },
): CanonicalCell {
  const addr = `${colIndexToLetter(colIndex)}${rowIndex + 1}`;
  return {
    address: addr,
    colIndex,
    rowIndex,
    kind: options?.formula
      ? "formula"
      : raw === null || raw === ""
        ? "empty"
        : typeof raw === "number"
          ? "number"
          : "string",
    rawValue: raw,
    displayText: raw === null ? "" : String(raw),
    ...(options?.numFmt ? { numFmt: options.numFmt, style: { numFmt: options.numFmt } } : {}),
    ...(options?.comment ? { comment: options.comment } : {}),
    ...(options?.formula ? { formula: options.formula, cachedResultState: "cached" as const } : {}),
  };
}

function makeSheet(
  name: string,
  headers: string[],
  data: Array<Array<string | number | null>>,
  cellOptions?: Record<string, { formula?: string; comment?: string; numFmt?: string }>,
): CanonicalSheet {
  const rows: CanonicalRow[] = data.map((arr, r) => {
    const rowIdx = r + 1;
    const cells: Record<number, CanonicalCell> = {};
    arr.forEach((v, c) => {
      const opt = cellOptions?.[`${r}:${c}`];
      if (v === null && !opt?.formula && !opt?.comment) return;
      cells[c] = makeCell(c, rowIdx, v, opt);
    });
    return { sourceRowIndex: rowIdx, cells };
  });
  return {
    name,
    orderIndex: 0,
    isHidden: false,
    rowCount: rows.length,
    colCount: headers.length,
    headers,
    headerRowIndex: 0,
    rows,
    mergedRanges: [],
    warnings: [],
  };
}

function makeWorkbook(id: string, fileName: string, sheet: CanonicalSheet): CanonicalWorkbook {
  return {
    id,
    sourceKind: "excel",
    fileName,
    sheets: [sheet],
    warnings: [],
    rowLimitWarning: false,
    createdAt: "2026-12-28T00:00:00.000Z",
  };
}

function makeBasePaneProps(panes: MultiWorkbookPaneConfig[], overrides?: Partial<React.ComponentProps<typeof MultiWorkbookWorkspace>>) {
  return {
    panes,
    referencePaneIdx: 0,
    onSetReferencePane: vi.fn(),
    onMovePane: vi.fn(),
    onRemovePane: vi.fn(),
    onChangePaneSheet: vi.fn(),
    onChangePaneKeyCols: vi.fn(),
    onChangePaneValueCol: vi.fn(),
    onChangePaneMapping: vi.fn(),
    onAddFile: vi.fn(),
    onLoadThreeFileDemo: vi.fn(),
    parseMs: 12.5,
    ...overrides,
  };
}

describe("V3.2.3 M3 — P1 Complete Excel Workspace, FileDropZone Parity & Merge Gate UI", () => {
  it("opens Column Mapping modal, syncs WorkbookColumnMapping with keyCols/valueCol/unitCol, and handles duplicate-header confirmation", async () => {
    const shA = makeSheet("BOQ", ["Code", "Unit", "Rate"], [
      ["A1", "ton", 3000],
      ["A2", "m3", 250],
    ]);
    const shB = makeSheet("BOQ", ["Code", "Rate", "Rate"], [
      ["A1", 3000, 3100],
      ["A2", 250, 260],
    ]);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "pA", workbook: makeWorkbook("pA", "A.xlsx", shA), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "pB", workbook: makeWorkbook("pB", "B.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ];
    const props = makeBasePaneProps(panes);
    render(React.createElement(MultiWorkbookWorkspace, props));

    // Duplicate header warning surfaced initially for B.xlsx
    expect(screen.getByTestId("pane-dup-warning-1")).toBeInTheDocument();

    // Open Column Mapping modal for pane 1 (B.xlsx)
    fireEvent.click(screen.getByTestId("open-mapping-btn-1"));
    const dialog = await screen.findByTestId("column-mapping-dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByTestId("mapping-duplicate-warning")).toBeInTheDocument();

    // Confirm duplicate headers, change headerRow0, currency, and unit_price column -> col 2
    fireEvent.click(screen.getByTestId("mapping-confirm-duplicates"));
    fireEvent.change(screen.getByTestId("mapping-header-row"), { target: { value: "0" } });
    fireEvent.change(screen.getByTestId("mapping-currency"), { target: { value: "USD" } });
    fireEvent.change(screen.getByTestId("mapping-field-unit_price"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("mapping-save-btn"));

    await waitFor(() => {
      expect(props.onChangePaneMapping).toHaveBeenCalledWith(
        "pB",
        expect.objectContaining({
          paneId: "pB",
          sheetName: "BOQ",
          currency: "USD",
          confirmedDuplicateHeaders: true,
          byField: expect.objectContaining({ unit_price: 2 }),
        }),
      );
    });
    expect(props.onChangePaneValueCol).toHaveBeenCalledWith("pB", 2);
    expect(props.onChangePaneKeyCols).toHaveBeenCalledWith("pB", [0]);
  });

  it("pins reference pane across 5+ workbooks and auto-reveals hidden 5th workbook when clicking or stepping (F8) to its diff", async () => {
    const baseData: Array<Array<string | number>> = [
      ["S1", "Item 1", 100],
      ["S2", "Item 2", 200],
    ];
    const wb5Data: Array<Array<string | number>> = [
      ["S1", "Item 1", 100],
      ["S2", "Item 2", 999], // Only 5th workbook differs on S2!
    ];
    const headers = ["Code", "Desc", "Price"];
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "WB1-Ref.xlsx", makeSheet("BOQ", headers, baseData)), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p2", workbook: makeWorkbook("p2", "WB2.xlsx", makeSheet("BOQ", headers, baseData)), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p3", workbook: makeWorkbook("p3", "WB3.xlsx", makeSheet("BOQ", headers, baseData)), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p4", workbook: makeWorkbook("p4", "WB4.xlsx", makeSheet("BOQ", headers, baseData)), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p5", workbook: makeWorkbook("p5", "WB5-Hidden.xlsx", makeSheet("BOQ", headers, wb5Data)), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));

    expect(screen.getByTestId("five-plus-switcher")).toBeInTheDocument();
    expect(screen.getByTestId("grid-pane-0")).toBeInTheDocument();
    expect(screen.queryByTestId("grid-pane-4")).not.toBeInTheDocument();

    // Press F8 on active pane to step to the diff in WB5
    fireEvent.keyDown(screen.getByTestId("grid-pane-0"), { key: "F8" });

    await waitFor(() => {
      expect(screen.getByTestId("grid-pane-4")).toBeInTheDocument();
    });
    expect(screen.getByTestId("grid-pane-0")).toBeInTheDocument(); // Reference pane stays pinned!
  });

  it("supports mouse drag range selection, Shift+Click, and Ctrl+C TSV copy in visual display order preserving empty cells", () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const shA = makeSheet("BOQ", ["Code", "Desc", "Price"], [
      ["S1", null, 100], // middle cell empty
      ["S2", "Steel", 200],
    ]);
    const shB = makeSheet("BOQ", ["Code", "Desc", "Price"], [
      ["S1", "Concrete", 100],
      ["S2", "Steel", 250],
    ]);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "A.xlsx", shA), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p2", workbook: makeWorkbook("p2", "B.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));

    // Mouse drag from cell (0,0) to cell (1,2) on pane 0
    const startCell = screen.getByTestId("grid-cell-0-0-0");
    const endCell = screen.getByTestId("grid-cell-0-1-2");
    fireEvent.mouseDown(startCell, { button: 0 });
    fireEvent.mouseEnter(endCell);
    fireEvent.mouseUp(window);

    fireEvent.keyDown(screen.getByTestId("grid-pane-0"), { key: "c", ctrlKey: true });

    expect(writeTextMock).toHaveBeenCalledWith("S1\t\t100\nS2\tSteel\t200");

    // Also verify Shift+Click range selection on pane 0
    writeTextMock.mockClear();
    fireEvent.click(screen.getByTestId("grid-cell-0-0-1"));
    fireEvent.click(screen.getByTestId("grid-cell-0-1-2"), { shiftKey: true });
    fireEvent.keyDown(screen.getByTestId("grid-pane-0"), { key: "c", ctrlKey: true });
    expect(writeTextMock).toHaveBeenCalledWith("\t100\nSteel\t200");
  });

  it("supports Home/End/Ctrl+Home/Ctrl+End keyboard navigation and guards against hijacking input/select focus", () => {
    const shA = makeSheet("BOQ", ["Code", "Desc", "Price"], [
      ["S1", "Item 1", 100],
      ["S2", "Item 2", 200],
      ["S3", "Item 3", 300],
    ]);
    const shB = makeSheet("BOQ", ["Code", "Desc", "Price"], [
      ["S1", "Item 1", 100],
      ["S2", "Item 2", 210],
      ["S3", "Item 3", 300],
    ]);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "A.xlsx", shA), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p2", workbook: makeWorkbook("p2", "B.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));
    const pane = screen.getByTestId("grid-pane-0");

    // Ctrl+End jumps to last row, last col (C4)
    fireEvent.keyDown(pane, { key: "End", ctrlKey: true });
    expect(screen.getByTestId("formula-bar-0")).toHaveTextContent("C4");

    // Ctrl+Home jumps back to first row, first col (A2)
    fireEvent.keyDown(pane, { key: "Home", ctrlKey: true });
    expect(screen.getByTestId("formula-bar-0")).toHaveTextContent("A2");

    // End jumps to last col on current row (C2)
    fireEvent.keyDown(pane, { key: "End" });
    expect(screen.getByTestId("formula-bar-0")).toHaveTextContent("C2");

    // Focus guard: pressing ArrowDown/End inside search <input> or <select> must NOT change grid focus!
    const searchInput = screen.getByTestId("workspace-search-input");
    fireEvent.keyDown(searchInput, { key: "Home", ctrlKey: true });
    expect(screen.getByTestId("formula-bar-0")).toHaveTextContent("C2");

    const valSelect = screen.getByTestId("pane-value-select-0");
    fireEvent.keyDown(valSelect, { key: "ArrowDown" });
    expect(screen.getByTestId("formula-bar-0")).toHaveTextContent("C2");
  });

  it("virtualizes 5,000+ diffs without 500-cap, exposes telemetry hooks, and displays rankingBlockedReason on incompatible units", () => {
    const rowCount = 5005;
    const rowsA: Array<Array<string | number>> = [];
    const rowsB: Array<Array<string | number>> = [];
    for (let i = 0; i < rowCount; i += 1) {
      rowsA.push([`K-${i}`, "m2", 100 + i]);
      rowsB.push([`K-${i}`, "m3", 120 + i]);
    }
    const shA = makeSheet("BOQ", ["Code", "Unit", "Price"], rowsA, {
      "0:2": { comment: "Rate note", numFmt: "#,##0.00" },
    });
    const shB = makeSheet("BOQ", ["Code", "Unit", "Price"], rowsB);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "A.xlsx", shA), sheetName: "BOQ", keyCols: [0], valueCol: 2, unitCol: 1 },
      { id: "p2", workbook: makeWorkbook("p2", "B.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 2, unitCol: 1 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));

    // SOFT_ROW_WARNING_LIMIT (5,000) warning rendered non-silently
    expect(screen.getByTestId("budget-warning-banner")).toBeInTheDocument();

    // Virtualized diff list exposes ALL diffs (2 per row: Unit + Price => 10,010 diffs) with zero 500-cap
    const diffList = screen.getByTestId("multi-diff-list");
    expect(Number(diffList.getAttribute("data-total-diffs"))).toBe(rowCount * 2);
    expect(screen.getByTestId("shown-total-counter")).toHaveTextContent(`${rowCount * 2} / ${rowCount * 2}`);

    // Virtualization keeps DOM light (far fewer than 5,000 rendered <tr> items)
    const renderedDiffRows = diffList.querySelectorAll('tbody tr[data-testid^="diff-item-"]');
    expect(renderedDiffRows.length).toBeGreaterThan(0);
    expect(renderedDiffRows.length).toBeLessThan(60);

    // Cell comparison card displays incompatible-unit rankingBlockedReason
    expect(screen.getByTestId("cell-comparison-card")).toBeInTheDocument();
    expect(screen.getByTestId("ranking-blocked-banner")).toBeInTheDocument();

    // Telemetry hooks present
    const root = screen.getByTestId("multi-workbook-workspace");
    expect(root.getAttribute("data-perf-parse-ms")).toBe("12.5");
    expect(root.hasAttribute("data-perf-align-ms")).toBe(true);
    expect(window.__comparePerf).toBeDefined();
  });

  it("rejects HARD_ROW_TARGET_LIMIT (> 20,000 rows) non-silently with budget-error-banner", () => {
    const shBig = makeSheet("BOQ", ["Code", "Price"], [["K1", 100]]);
    shBig.rowCount = 20001;
    const shB = makeSheet("BOQ", ["Code", "Price"], [["K1", 100]]);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "Big.xlsx", shBig), sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "p2", workbook: makeWorkbook("p2", "B.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));
    expect(screen.getByTestId("budget-error-banner")).toBeInTheDocument();
  });

  it("enforces FileDropZone multi-file rejection, batch accepted/rejected summary + retry, and overwrite confirmation", () => {
    const onFilesSelected = vi.fn();

    // 1) multiple={false} rejects 2 files
    const { rerender } = render(
      React.createElement(FileDropZone, {
        multiple: false,
        accept: ".xlsx,.csv",
        onFilesSelected,
      }),
    );
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const f1 = new File(["a"], "one.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const f2 = new File(["b"], "two.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    fireEvent.change(input, { target: { files: [f1, f2] } });

    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId("dropzone-error")).toBeInTheDocument();

    // 2) multiple={false} with already-loaded file prompts overwrite confirmation
    rerender(
      React.createElement(FileDropZone, {
        multiple: false,
        accept: ".xlsx,.csv",
        selectedFiles: [{ name: "existing.xlsx" }],
        onFilesSelected,
      }),
    );
    fireEvent.change(input, { target: { files: [f1] } });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId("dropzone-overwrite-warning")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("dropzone-overwrite-cancel"));
    expect(screen.queryByTestId("dropzone-overwrite-warning")).not.toBeInTheDocument();
    expect(onFilesSelected).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { files: [f1] } });
    fireEvent.click(screen.getByTestId("dropzone-overwrite-confirm"));
    expect(onFilesSelected).toHaveBeenCalledWith([f1]);

    // 3) multiple={true} shows accepted + rejected summary + retry button
    onFilesSelected.mockClear();
    rerender(
      React.createElement(FileDropZone, {
        multiple: true,
        accept: ".xlsx,.csv",
        onFilesSelected,
      }),
    );
    const badFile = new File(["x"], "malware.exe");
    fireEvent.change(input, { target: { files: [f1, badFile] } });
    expect(onFilesSelected).toHaveBeenCalledWith([f1]);
    expect(screen.getByTestId("dropzone-batch-summary")).toHaveTextContent("مقبول: 1");
    expect(screen.getByTestId("dropzone-batch-summary")).toHaveTextContent("مرفوض: 1");
    expect(screen.getByTestId("dropzone-retry-btn")).toBeInTheDocument();
  });

  it("blocks unsafe financial export via strictFinancialGate in ExcelCompareWorkspace and shows structured MergeDiagnostic banner", async () => {
    const leftSheet = makeSheet("BOQ", ["Code", "Desc", "Qty", "Rate"], [
      ["1", "Concrete", 10, 100],
    ]);
    const rightSheet = makeSheet("BOQ", ["Code", "Desc", "Qty", "Rate"], [
      ["1", "Concrete", 12, 100],
    ]);
    const leftWb = makeWorkbook("l1", "Left.xlsm", leftSheet);
    const rightWb = makeWorkbook("r1", "Right.xlsx", rightSheet);
    const compareResult = runCompareEngine({
      leftWorkbook: leftWb,
      rightWorkbook: rightWb,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        keyColIndicesLeft: [0],
        keyColIndicesRight: [0],
        columnMappings: [
          { canonicalRole: "item_code", label: "Code", leftColIndex: 0, rightColIndex: 0, leftHeader: "Code", rightHeader: "Code", moved: false },
          { canonicalRole: "description_ar", label: "Desc", leftColIndex: 1, rightColIndex: 1, leftHeader: "Desc", rightHeader: "Desc", moved: false },
          { canonicalRole: "quantity", label: "Qty", leftColIndex: 2, rightColIndex: 2, leftHeader: "Qty", rightHeader: "Qty", moved: false },
          { canonicalRole: "unit_price", label: "Rate", leftColIndex: 3, rightColIndex: 3, leftHeader: "Rate", rightHeader: "Rate", moved: false },
        ],
      },
    });

    const onFallback = vi.fn();
    render(
      React.createElement(ExcelCompareWorkspace, {
        leftWorkbook: leftWb,
        rightWorkbook: rightWb,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        compareResult,
        strictFinancialGate: true,
        sourceHasVbaProject: true,
        onExportDiffReportFallback: onFallback,
      }),
    );

    fireEvent.click(screen.getByTestId("export-merged-xlsx-btn"));

    const banner = await screen.findByTestId("merge-safety-gate-banner");
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent("UNSAFE_MACRO_OR_SIGNATURE_STRIP");

    fireEvent.click(screen.getByTestId("merge-gate-fallback-report-btn"));
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("blocks financial export with SPEC_CHANGE_UNREVIEWED when unreviewedSpecChangedIds are present under strictFinancialGate", async () => {
    const leftSheet = makeSheet("BOQ", ["Code", "Desc", "Qty", "Rate"], [
      ["1", "Concrete C35", 10, 100],
    ]);
    const rightSheet = makeSheet("BOQ", ["Code", "Desc", "Qty", "Rate"], [
      ["1", "Concrete C40", 10, 120],
    ]);
    const leftWb = makeWorkbook("l-spec", "Left.xlsx", leftSheet);
    const rightWb = makeWorkbook("r-spec", "Right.xlsx", rightSheet);
    const compareResult = runCompareEngine({
      leftWorkbook: leftWb,
      rightWorkbook: rightWb,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        keyColIndicesLeft: [0],
        keyColIndicesRight: [0],
        columnMappings: [
          { canonicalRole: "item_code", label: "Code", leftColIndex: 0, rightColIndex: 0, leftHeader: "Code", rightHeader: "Code", moved: false },
          { canonicalRole: "description_ar", label: "Desc", leftColIndex: 1, rightColIndex: 1, leftHeader: "Desc", rightHeader: "Desc", moved: false },
          { canonicalRole: "quantity", label: "Qty", leftColIndex: 2, rightColIndex: 2, leftHeader: "Qty", rightHeader: "Qty", moved: false },
          { canonicalRole: "unit_price", label: "Rate", leftColIndex: 3, rightColIndex: 3, leftHeader: "Rate", rightHeader: "Rate", moved: false },
        ],
      },
    });

    const unreviewedIds = compareResult.groups
      .filter((g) => g.tags.includes("spec_changed") || !g.rateTransferAllowed)
      .map((g) => g.id);
    expect(unreviewedIds.length).toBeGreaterThan(0);

    render(
      React.createElement(ExcelCompareWorkspace, {
        leftWorkbook: leftWb,
        rightWorkbook: rightWb,
        leftSheetName: "BOQ",
        rightSheetName: "BOQ",
        compareResult,
        strictFinancialGate: true,
        unreviewedSpecChangedIds: unreviewedIds,
      }),
    );

    fireEvent.click(screen.getByTestId("export-merged-xlsx-btn"));

    const banner = await screen.findByTestId("merge-safety-gate-banner");
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent("SPEC_CHANGE_UNREVIEWED");
  });

  it("aligns reordered columns with 0 false diffs, syncs logical selection across panes, and supports freeze/original-order/filter controls", () => {
    const shA = makeSheet("BOQ", ["Code", "Unit", "Rate"], [
      ["S1", "ton", 3000],
      ["S2", "m3", 250],
    ], {
      "1:2": { comment: "Checked", numFmt: "#,##0" },
    });
    const shB = makeSheet("BOQ", ["Code", "Rate", "Unit"], [
      ["S2", 260, "m3"],
      ["S1", 3000, "ton"],
    ]);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "A.xlsx", shA), sheetName: "BOQ", keyCols: [0], valueCol: 2, unitCol: 1 },
      { id: "p2", workbook: makeWorkbook("p2", "B.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 1, unitCol: 2 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));

    // Only S2 Rate differs (250 vs 260) + comment/format on S2 Rate => 1 diff item!
    expect(screen.getByTestId("shown-total-counter")).toHaveTextContent("1 / 1");

    // Click Rate cell on pane 0 (col 2) -> pane 1 formula bar highlights its mapped Rate col (B2)
    fireEvent.click(screen.getByTestId("grid-cell-0-0-2"));
    expect(screen.getByTestId("formula-bar-0")).toHaveTextContent("C2");
    expect(screen.getByTestId("formula-bar-1")).toHaveTextContent("B3");

    // Filter pills & review filter & freeze & original row order
    fireEvent.click(screen.getByTestId("filter-pill-comment"));
    expect(screen.getByTestId("shown-total-counter")).toHaveTextContent("1 / 1");

    fireEvent.click(screen.getByTestId("filter-pill-formula"));
    expect(screen.getByTestId("shown-total-counter")).toHaveTextContent("0 / 1");

    fireEvent.click(screen.getByTestId("filter-pill-all"));
    fireEvent.change(screen.getByTestId("freeze-rows-select"), { target: { value: "1" } });
    fireEvent.change(screen.getByTestId("freeze-cols-select"), { target: { value: "1" } });
    fireEvent.click(screen.getByTestId("toggle-original-row-order"));
    expect(screen.getByTestId("toggle-original-row-order")).toHaveTextContent("ترتيب أصلي");
  });

  it("displays normalized unit price ranking on price cells only and syncs scroll imperatively via rAF", async () => {
    const shA = makeSheet("BOQ", ["Item Code", "Unit", "Quantity", "Unit Price", "Total"], [
      ["04-01-01", "ton", 10, 3000, 30000],
    ]);
    const shB = makeSheet("BOQ", ["Item Code", "Unit Price", "Unit", "Quantity", "Total"], [
      ["04-01-01", 4, "kg", 10000, 40000],
    ]);
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p1", workbook: makeWorkbook("p1", "Ref.xlsx", shA), sheetName: "BOQ", keyCols: [0], valueCol: 3, unitCol: 1 },
      { id: "p2", workbook: makeWorkbook("p2", "OfferA.xlsx", shB), sheetName: "BOQ", keyCols: [0], valueCol: 1, unitCol: 2 },
    ];

    render(React.createElement(MultiWorkbookWorkspace, makeBasePaneProps(panes)));

    // Click the Unit Price diff item -> card displays 3,000 (lowest) vs 4,000 (highest)
    const priceDiff = screen.getByTestId("diff-item-s0:f3");
    fireEvent.click(priceDiff);

    expect(screen.getByTestId("comparison-card-pane-0")).toHaveTextContent(/3,?000/);
    expect(screen.getByTestId("comparison-card-pane-0")).toHaveTextContent("أقل سعر");
    expect(screen.getByTestId("comparison-card-pane-1")).toHaveTextContent(/4,?000/);
    expect(screen.getByTestId("comparison-card-pane-1")).toHaveTextContent("أعلى سعر");

    // Clicking a non-price cell (Quantity) should NOT badge price ranking
    fireEvent.click(screen.getByTestId("grid-cell-0-0-2"));
    expect(screen.getByTestId("comparison-card-pane-0")).not.toHaveTextContent("أقل سعر");

    // Verify imperative scroll sync across panes
    const scroll0 = screen.getByTestId("grid-scroll-0") as HTMLDivElement;
    const scroll1 = screen.getByTestId("grid-scroll-1") as HTMLDivElement;
    scroll0.scrollTop = 180;
    fireEvent.scroll(scroll0);
    await waitFor(() => {
      expect(scroll1.scrollTop).toBe(180);
    });
  });
});
