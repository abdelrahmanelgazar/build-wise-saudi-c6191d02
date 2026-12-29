// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import ExcelJS from "exceljs";
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { MultiWorkbookWorkspace } from "../components/boq-compare/multi-workbook-workspace";
import {
  executeSendComparisonEmail,
  MAX_EMAIL_ATTACHMENT_BYTES,
  resetCompareEmailTestState,
} from "../lib/compare-email-fn";
import { parsePastedTextToWorkbook } from "../modules/boq-compare/adapters/csvPasteAdapter";
import { parseWorkbookArrayBuffer } from "../modules/boq-compare/adapters/excelAdapter";
import { compareCells } from "../modules/boq-compare/engine/cellDiff";
import {
  normalizeFormulaLiteral,
  normalizeFormulaToR1C1,
} from "../modules/boq-compare/engine/formulaNormalizer";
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
import type {
  CanonicalCell,
  CanonicalSheet,
  CanonicalWorkbook,
} from "../modules/boq-compare/types/canonical";
import type { CompareResult } from "../modules/boq-compare/types/diff";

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
    rows: rows.map((arr, r) => ({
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
    id: `wb-${fileName}`,
    sourceKind: "excel",
    fileName,
    sheets: [sheet],
    warnings: [],
    rowLimitWarning: false,
    createdAt: new Date().toISOString(),
  };
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  cleanup();
  resetCompareEmailTestState();
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Challenger Probe 1 — Formula Normalizer & Cell Diff Edge Cases", () => {
  it("handles escaped quotes, Arabic/space sheet names, quoted 3D refs, multi-range refs, lowercase refs, LOG10/ATAN2/SUMIFS", () => {
    // At C3 (rowIndex=2, colIndex=2): $A$1 is R1C1, B5 is relative row 4-2=+2, col 1-2=-1 -> R[2]C[-1]
    expect(
      normalizeFormulaToR1C1("='ورقة الأسعار'!$A$1:B5", 2, 2),
    ).toBe("='ورقة الأسعار'!R1C1:R[2]C[-1]");

    expect(
      normalizeFormulaLiteral("='ورقة الأسعار'!$a$1:b5"),
    ).toBe("='ورقة الأسعار'!$A$1:B5");

    // Quoted 3D sheet ref preserves sheet range prefix
    expect(
      normalizeFormulaToR1C1("=SUM('Sheet 1:Sheet 3'!$A$1:B2)", 0, 0),
    ).toBe("=SUM('Sheet 1:Sheet 3'!R1C1:R[1]C[1])");

    // Multi-range refs
    expect(
      normalizeFormulaToR1C1("=SUM(a1:a5,c1:c5)", 5, 0),
    ).toBe("=SUM(R[-5]C:R[-1]C,R[-5]C[2]:R[-1]C[2])");

    // Lowercase + LOG10 + ATAN2 + SUMIFS + escaped quotes
    expect(
      normalizeFormulaToR1C1(
        '=log10(a1)+atan2(b2,$c$1)+sumifs($d$2:$d$10,$a$2:$a$10,"Say ""OK""",b2:b10,">0")',
        1,
        3,
      ),
    ).toBe(
      '=LOG10(R[-1]C[-3])+ATAN2(RC[-2],R1C3)+SUMIFS(R2C4:R10C4,R2C1:R10C1,"Say ""OK""",RC[-2]:R[8]C[-2],">0")',
    );
  });

  it("PROBE BUG 1A: unquoted 3D ref Sheet1:Sheet3!A1 and quoted sheet with '!' ('Sheet!1'!A1)", () => {
    const unquoted3d = normalizeFormulaToR1C1("=SUM(Sheet1:Sheet3!A1)", 0, 0);
    const quotedBang = normalizeFormulaToR1C1("='Sheet!1'!$A$1:B5", 2, 2);
    console.log("PROBE_1A_UNQUOTED_3D:", unquoted3d);
    console.log("PROBE_1A_QUOTED_BANG:", quotedBang);
    expect(unquoted3d).toBe("=SUM(Sheet1:Sheet3!RC)");
    expect(quotedBang).toBe("='Sheet!1'!R1C1:R[2]C[-1]");
  });

  it("exposes stale formulaR1C1 poisoning immunity and equal-cached-result whitespace diffs in compareCells & multiWorkbookAlignment", () => {
    for (const cachedVal of [0, ""] as const) {
      const leftCell: CanonicalCell = {
        address: "C2",
        colIndex: 2,
        rowIndex: 1,
        kind: "formula",
        rawValue: cachedVal,
        displayText: String(cachedVal),
        formula: '=IF(EXACT(B2,"ALT A"),500,0)',
        formulaR1C1: '=IF(EXACT(RC[-1],"ALTA"),500,0)',
        cachedResultState: "cached",
      };
      const rightCell: CanonicalCell = {
        address: "C2",
        colIndex: 2,
        rowIndex: 1,
        kind: "formula",
        rawValue: cachedVal,
        displayText: String(cachedVal),
        formula: '=IF(EXACT(B2,"ALTA"),500,0)',
        formulaR1C1: '=IF(EXACT(RC[-1],"ALTA"),500,0)',
        cachedResultState: "cached",
      };

      for (const formulaMode of ["literal", "r1c1"] as const) {
        const diff = compareCells({
          canonicalRole: "total",
          colLabel: "Total",
          leftCell,
          rightCell,
          numericTolerance: 0.001,
          formulaMode,
          ignoreWhitespace: true,
          ignoreCase: true,
        });
        expect(diff.valueChanged).toBe(false);
        expect(diff.formulaEquivalentR1C1).toBe(false);
        expect(diff.formulaChanged).toBe(true);
        expect(diff.formulaState).toBe("formula_changed_same_value");
      }

      const wbA = makeWorkbook("A.xlsx", ["Code", "Opt", "Total"], [["001", "Other", 0]]);
      const wbB = makeWorkbook("B.xlsx", ["Code", "Opt", "Total"], [["001", "Other", 0]]);
      wbA.sheets[0]!.rows[0]!.cells[2] = leftCell;
      wbB.sheets[0]!.rows[0]!.cells[2] = rightCell;

      const multi = buildMultiWorkbookAlignment([
        { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ]);
      expect(multi.counters.formulaDiffs).toBe(1);
      expect(multi.diffItems).toHaveLength(1);
      expect(multi.diffItems[0]!.flags).toContain("formula");
      expect(multi.diffItems[0]!.formulas).toEqual([
        '=IF(EXACT(B2,"ALT A"),500,0)',
        '=IF(EXACT(B2,"ALTA"),500,0)',
      ]);
    }
  });
});

describe("Challenger Probe 2 — UTF-8 CSV, Formula Injection & CLI Edge Cases", () => {
  it("parses Arabic UTF-8 CSV with & without BOM and embedded commas/quotes/newlines via Excel adapter", () => {
    const csvBody =
      'رقم البند,بيان الأعمال,الكمية,السعر\r\n' +
      '03.01,"خرسانة مسلحة, درجة ""C40""\nللأساسات",100,350\r\n';
    const withBom = new TextEncoder().encode(`\uFEFF${csvBody}`).buffer;
    const withoutBom = new TextEncoder().encode(csvBody).buffer;

    const wbBom = parseWorkbookArrayBuffer({ buffer: withBom, fileName: "عربي_بوم.csv" });
    const wbNoBom = parseWorkbookArrayBuffer({ buffer: withoutBom, fileName: "عربي_بدون_بوم.csv" });

    for (const wb of [wbBom, wbNoBom]) {
      expect(wb.sheets[0]!.headers).toEqual(["رقم البند", "بيان الأعمال", "الكمية", "السعر"]);
      expect(wb.sheets[0]!.rows).toHaveLength(1);
      expect(wb.sheets[0]!.rows[0]!.cells[1]!.rawValue).toBe('خرسانة مسلحة, درجة "C40"\nللأساسات');
      expect(wb.sheets[0]!.rows[0]!.cells[2]!.rawValue).toBe(100);
      expect(wb.sheets[0]!.rows[0]!.cells[3]!.rawValue).toBe(350);
    }
  });

  it("PROBE BUG 2A: parsePastedTextToWorkbook with BOM and embedded CSV commas/quotes/newlines", () => {
    const pasted = parsePastedTextToWorkbook({
      text: '\uFEFFرقم البند,بيان الأعمال,الكمية\n03.01,"خرسانة, مسلحة\nأساسات",100\n',
      label: "pasted.csv",
    });
    console.log("PROBE_2A_PASTE_HEADERS:", JSON.stringify(pasted.sheets[0]!.headers));
    console.log("PROBE_2A_PASTE_ROWS:", pasted.sheets[0]!.rows.length);
    expect(pasted.sheets[0]!.headers[0]).toBe("رقم البند");
    expect(pasted.sheets[0]!.rows).toHaveLength(1);
  });

  it("neutralizes all formula-injection vectors (=, +, -, @, tab, cr, leading space) across CSV, XLSX, HTML & CLI CSV", async () => {
    const vectors = [
      "=1+1",
      "+1+1",
      "-1+1",
      "@SUM(1,1)",
      "\t=1+1",
      "\r=1+1",
      " =1+1",
    ];
    const wbA = makeWorkbook(
      "A.xlsx",
      ["Code", "Payload"],
      vectors.map((v, i) => [`K${i}`, v]),
    );
    const wbB = makeWorkbook(
      "B.xlsx",
      ["Code", "Payload"],
      vectors.map((_, i) => [`K${i}`, "safe"]),
    );
    const panes = [
      { id: "a", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
      { id: "b", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 1 },
    ];
    const alignment = buildMultiWorkbookAlignment(panes);

    const multiCsv = buildMultiDiffCsv(panes, alignment);
    expect(multiCsv.charCodeAt(0)).toBe(0xfeff);
    for (const v of vectors) {
      expect(multiCsv).toContain(`'${v}`);
    }

    const multiHtml = buildMultiDiffHtml(panes, alignment);
    expect(multiHtml).toContain('charset="utf-8"');

    const xlsxBuf = await buildMultiDiffXlsxBuffer(panes, alignment);
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(xlsxBuf);
    const ws = reopened.getWorksheet("Differences")!;
    vectors.forEach((v, idx) => {
      // XML 1.0 normalizes \r to \n inside text nodes
      const expected = `'${v.replace(/\r/g, "\n")}`;
      expect(ws.getCell(idx + 2, 7).value).toBe(expected);
    });

    const singleRes: CompareResult = {
      jobId: "inj-probe",
      leftFileName: "left.xlsx",
      rightFileName: "right.xlsx",
      leftSheetName: "BOQ",
      rightSheetName: "BOQ",
      elapsedMs: 1,
      counters: {
        totalGroups: vectors.length,
        unchangedRows: 0,
        addedRows: 0,
        deletedRows: 0,
        modifiedRows: vectors.length,
        formulaChangedRows: 0,
        movedRows: 0,
        ambiguousRows: 0,
        conflictRows: 0,
        changedCells: vectors.length,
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
      groups: vectors.map((v, i) => ({
        id: `g-${i}`,
        status: "modified",
        tags: [v],
        matchBasis: "exact_key",
        confidence: 1,
        leftRow: null,
        rightRow: null,
        keyValue: v,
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
    const singleCsv = buildDiffCsv(singleRes);
    for (const v of vectors) expect(singleCsv).toContain(`'${v}`);
    expect(exportStyledHtmlReport(singleRes)).toContain("<!DOCTYPE html>");
    const singleXlsx = await buildStyledExcelReportBuffer(singleRes);
    const reopenedSingle = new ExcelJS.Workbook();
    await reopenedSingle.xlsx.load(singleXlsx);
    vectors.forEach((v, idx) => {
      const expected = `'${v.replace(/\r/g, "\n")}`;
      expect(reopenedSingle.getWorksheet("Differences")!.getCell(idx + 2, 2).value).toBe(expected);
    });
  });

  it("verifies CLI with Arabic filenames, UTF-8 CSV with/without BOM, embedded commas/quotes/newlines, missing --key, duplicate keys, and json/csv/text formats", () => {
    const dir = makeTempDir("taqdiri-cli-challenger-");
    const fileA = join(dir, "مقايسة_أصلية.csv");
    const fileB = join(dir, "مقايسة_معدلة.csv");

    const csvA =
      "\uFEFFرقم البند,بيان الأعمال,الكمية,السعر\n" +
      '01.01,"حفر, وردم ""أساسي""\nموقع 1",10,100\n' +
      "01.02,خرسانة,20,300\n";
    const csvB =
      "رقم البند,بيان الأعمال,الكمية,السعر\n" +
      '01.01,"حفر, وردم ""أساسي""\nموقع 1",15,+1+1\n' +
      "01.02,خرسانة,20,300\n";

    writeFileSync(fileA, csvA, "utf8");
    writeFileSync(fileB, csvB, "utf8");

    const missingKey = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fileA, fileB, "--key", "عمود_غير_موجود"],
      { encoding: "utf8" },
    );
    expect(missingKey.status).toBe(2);
    expect(missingKey.stderr).toContain("must appear exactly once (found 0)");

    const jsonRun = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fileA, fileB, "--key", "رقم البند", "--format", "json"],
      { encoding: "utf8" },
    );
    expect(jsonRun.status).toBe(1);
    const parsedJson = JSON.parse(jsonRun.stdout) as {
      totalDiffs: number;
      diffs: Array<{ key: string; column: string; left: string; right: string }>;
    };
    expect(parsedJson.diffs.some((d) => d.key === "01.01" && d.column === "الكمية" && d.left === "10" && d.right === "15")).toBe(true);

    const csvRun = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fileA, fileB, "--key", "رقم البند", "--format", "csv"],
      { encoding: "utf8" },
    );
    expect(csvRun.status).toBe(1);
    expect(csvRun.stdout.charCodeAt(0)).toBe(0xfeff);
    expect(csvRun.stdout).toContain("'+1+1");

    const textRun = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fileA, fileB, "--key", "رقم البند", "--format", "text"],
      { encoding: "utf8" },
    );
    expect(textRun.status).toBe(1);
    expect(textRun.stdout).toContain("DIFF FOUND");

    const dupA = join(dir, "مكرر_أ.xlsx");
    const dupB = join(dir, "مكرر_ب.xlsx");
    const wb1 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb1,
      XLSX.utils.aoa_to_sheet([
        ["Code", "Price"],
        ["001", 100],
        ["001", 200],
      ]),
      "BOQ",
    );
    XLSX.writeFile(wb1, dupA);
    const wb2 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb2,
      XLSX.utils.aoa_to_sheet([
        ["Code", "Price"],
        ["001", 100],
      ]),
      "BOQ",
    );
    XLSX.writeFile(wb2, dupB);
    const dupRun = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", dupA, dupB, "--key", "Code"],
      { encoding: "utf8" },
    );
    expect(dupRun.status).toBe(2);
    expect(dupRun.stderr).toContain("duplicate key 001");

    const eqRun = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fileA, fileA, "--key", "رقم البند", "--format", "text"],
      { encoding: "utf8" },
    );
    expect(eqRun.status).toBe(0);
    expect(eqRun.stdout).toContain("IDENTICAL");
  });

  it("PROBE BUG 2B: CLI comparing CSV formula changes (=1+1 vs =2+2) with no cached result", () => {
    const dir = makeTempDir("taqdiri-cli-csv-fx-");
    const fA = join(dir, "fxA.csv");
    const fB = join(dir, "fxB.csv");
    writeFileSync(fA, "Code,Expr\n001,=1+1\n", "utf8");
    writeFileSync(fB, "Code,Expr\n001,=2+2\n", "utf8");
    const res = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fA, fB, "--key", "Code", "--format", "json"],
      { encoding: "utf8" },
    );
    console.log("PROBE_2B_CLI_CSV_FX_STATUS:", res.status, "STDOUT:", res.stdout);
    expect(res.status).toBe(1);
  });
});

describe("Challenger Probe 3 — Recycled DOM Row Pool & Canvas Grid Logic (jsdom)", () => {
  it("renders <= 200 rows, supports selection highlight, Shift+Click range, Ctrl+C TSV copy, and unmount cleanup", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const rowsA = Array.from({ length: 40 }, (_, i) => [`K-${i + 1}`, `Desc-${i + 1}`, (i + 1) * 10]);
    const rowsB = Array.from({ length: 40 }, (_, i) => [
      `K-${i + 1}`,
      `Desc-${i + 1}`,
      i === 0 ? 999 : (i + 1) * 10,
    ]);
    const wbA = makeWorkbook("Ref.xlsx", ["Code", "Desc", "Price"], rowsA);
    const wbB = makeWorkbook("Offer.xlsx", ["Code", "Desc", "Price"], rowsB);

    const panes = [
      { id: "p0", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    const { rerender, unmount } = render(
      React.createElement(MultiWorkbookWorkspace, {
        panes,
        referencePaneIdx: 0,
        onSetReferencePane: vi.fn(),
        onMovePane: vi.fn(),
        onRemovePane: vi.fn(),
        onChangePaneSheet: vi.fn(),
        onChangePaneKeyCols: vi.fn(),
        onChangePaneValueCol: vi.fn(),
        onAddFile: vi.fn(),
        onLoadThreeFileDemo: vi.fn(),
      }),
    );

    const cell00 = screen.getByTestId("grid-cell-0-0-0");
    const cell22 = screen.getByTestId("grid-cell-0-2-2");

    fireEvent.click(cell00);
    expect(cell00.className).toContain("ring-primary");

    fireEvent.click(cell22, { shiftKey: true });
    expect(screen.getByTestId("grid-cell-0-1-1").className).toContain("bg-primary/20");
    expect(cell22.className).toContain("bg-primary/20");

    const paneEl = screen.getByTestId("grid-pane-0");
    fireEvent.keyDown(paneEl, { key: "c", ctrlKey: true });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("K-1\tDesc-1\t10\nK-2\tDesc-2\t20\nK-3\tDesc-3\t30");

    rerender(
      React.createElement(MultiWorkbookWorkspace, {
        panes: [],
        referencePaneIdx: 0,
        onSetReferencePane: vi.fn(),
        onMovePane: vi.fn(),
        onRemovePane: vi.fn(),
        onChangePaneSheet: vi.fn(),
        onChangePaneKeyCols: vi.fn(),
        onChangePaneValueCol: vi.fn(),
        onAddFile: vi.fn(),
        onLoadThreeFileDemo: vi.fn(),
      }),
    );
    expect(screen.getByTestId("multi-workbook-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("grid-scroll-0")).toBeNull();
    unmount();
  });

  it("PROBE BUG 3A: > 200 rows active-scroll canvas fallback in jsdom when canvas.getContext('2d') is null hides poolBodyRef during active scroll", () => {
    vi.useFakeTimers();
    const rowsA = Array.from({ length: 240 }, (_, i) => [`K-${i + 1}`, `Item-${i + 1}`, i + 100]);
    const rowsB = Array.from({ length: 240 }, (_, i) => [`K-${i + 1}`, `Item-${i + 1}`, i + 101]);
    const panes = [
      { id: "p0", workbook: makeWorkbook("A240.xlsx", ["Code", "Desc", "Price"], rowsA), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: makeWorkbook("B240.xlsx", ["Code", "Desc", "Price"], rowsB), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    render(
      React.createElement(MultiWorkbookWorkspace, {
        panes,
        referencePaneIdx: 0,
        onSetReferencePane: vi.fn(),
        onMovePane: vi.fn(),
        onRemovePane: vi.fn(),
        onChangePaneSheet: vi.fn(),
        onChangePaneKeyCols: vi.fn(),
        onChangePaneValueCol: vi.fn(),
        onAddFile: vi.fn(),
        onLoadThreeFileDemo: vi.fn(),
      }),
    );

    const scrollEl = screen.getByTestId("grid-scroll-0") as HTMLDivElement;
    const poolBody = scrollEl.querySelector('[role="rowgroup"]:not(.sticky)') as HTMLDivElement;
    expect(poolBody).toBeTruthy();

    scrollEl.scrollTop = 1400;
    act(() => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: false }));
      vi.advanceTimersByTime(16);
    });
    console.log("PROBE_3A_ACTIVE_SCROLL_POOL_DISPLAY:", poolBody.style.display);
    // In jsdom where canvas.getContext('2d') === null, hiding poolBody drops all visible cells!
    expect(poolBody.style.display).not.toBe("none");

    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(poolBody.style.display).toBe("");
    const visibleCells = Array.from(poolBody.querySelectorAll('[data-col-index="0"]')).map(
      (el) => el.textContent,
    );
    expect(visibleCells.length).toBeGreaterThan(0);
    expect(visibleCells.some((t) => t !== "K-1")).toBe(true);
  });

  it("verifies > 200 rows selection highlight, Shift+Click range, and Ctrl+C TSV copy in recycled DOM pool", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const rowsA = Array.from({ length: 240 }, (_, i) => [`K-${i + 1}`, `Item-${i + 1}`, i + 100]);
    const rowsB = Array.from({ length: 240 }, (_, i) => [`K-${i + 1}`, `Item-${i + 1}`, i + 101]);
    const panes = [
      { id: "p0", workbook: makeWorkbook("A240.xlsx", ["Code", "Desc", "Price"], rowsA), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: makeWorkbook("B240.xlsx", ["Code", "Desc", "Price"], rowsB), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    render(
      React.createElement(MultiWorkbookWorkspace, {
        panes,
        referencePaneIdx: 0,
        onSetReferencePane: vi.fn(),
        onMovePane: vi.fn(),
        onRemovePane: vi.fn(),
        onChangePaneSheet: vi.fn(),
        onChangePaneKeyCols: vi.fn(),
        onChangePaneValueCol: vi.fn(),
        onAddFile: vi.fn(),
        onLoadThreeFileDemo: vi.fn(),
      }),
    );

    const c00 = screen.getByTestId("grid-cell-0-0-0");
    const c21 = screen.getByTestId("grid-cell-0-2-1");
    fireEvent.click(c00);
    expect(c00.className).toContain("ring-primary");
    fireEvent.click(c21, { shiftKey: true });
    expect(screen.getByTestId("grid-cell-0-1-1").className).toContain("bg-primary/20");

    fireEvent.keyDown(screen.getByTestId("grid-pane-0"), { key: "c", ctrlKey: true });
    expect(writeText).toHaveBeenCalledWith("K-1\tItem-1\nK-2\tItem-2\nK-3\tItem-3");
  });

  it("restores selection highlight in DOM pool after scroll idle timer", () => {
    vi.useFakeTimers();
    const rowsA = Array.from({ length: 240 }, (_, i) => [`K-${i + 1}`, `Item-${i + 1}`, i + 100]);
    const rowsB = Array.from({ length: 240 }, (_, i) => [`K-${i + 1}`, `Item-${i + 1}`, i + 101]);
    const panes = [
      { id: "p0", workbook: makeWorkbook("A240.xlsx", ["Code", "Desc", "Price"], rowsA), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: makeWorkbook("B240.xlsx", ["Code", "Desc", "Price"], rowsB), sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];

    render(
      React.createElement(MultiWorkbookWorkspace, {
        panes,
        referencePaneIdx: 0,
        onSetReferencePane: vi.fn(),
        onMovePane: vi.fn(),
        onRemovePane: vi.fn(),
        onChangePaneSheet: vi.fn(),
        onChangePaneKeyCols: vi.fn(),
        onChangePaneValueCol: vi.fn(),
        onAddFile: vi.fn(),
        onLoadThreeFileDemo: vi.fn(),
      }),
    );

    // First select diff #0 (slot 0), then scroll within bucket 0 and advance to diff #1 (slot 1)
    fireEvent.click(screen.getByTestId("next-diff-btn"));
    const scrollEl = screen.getByTestId("grid-scroll-0") as HTMLDivElement;
    // Scroll within same bucket (scrollTop = 10 -> bucket 0, same start/end!)
    scrollEl.scrollTop = 10;
    act(() => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: false }));
      vi.advanceTimersByTime(16);
    });

    // Change selection to slot 1 via "next diff" button while active scroll is ongoing
    act(() => {
      fireEvent.click(screen.getByTestId("next-diff-btn"));
    });

    // Wait for 140ms idle timer -> poolBody restores, must reflect new selectedSlot = 1!
    act(() => {
      vi.advanceTimersByTime(160);
    });

    const row0 = screen.getByTestId("grid-cell-0-0-0").parentElement!;
    const row1 = screen.getByTestId("grid-cell-0-1-0").parentElement!;
    console.log("PROBE_3B_ROW0_CLASS:", row0.className, "ROW1_CLASS:", row1.className);
    expect(row1.className).toContain("bg-primary/10");
    expect(row0.className).not.toContain("bg-primary/10");
  });
});

describe("Challenger Probe 4 — Email & SQL Guardrails", () => {
  it("blocks CRLF header injection, invalid Base64, >10MB attachments, and isolates operationId per userId", async () => {
    const validBase64 = btoa("hello");
    const baseInput = {
      recipient: "review@example.com",
      subject: "BOQ Comparison",
      bodySummary: "Summary",
      attachmentName: "report.csv",
      attachmentMimeType: "text/csv",
      attachmentBase64: validBase64,
      operationId: "op-1",
      providerMode: "mock" as const,
    };

    const badRecipient = await executeSendComparisonEmail({
      ...baseInput,
      recipient: "review@example.com\r\nBcc: attacker@evil.com",
    });
    expect(badRecipient.ok).toBe(false);
    expect(badRecipient.status).toBe("failed");

    const badSubject = await executeSendComparisonEmail({
      ...baseInput,
      subject: "BOQ\r\nX-Injected: true",
    });
    expect(badSubject.ok).toBe(false);
    expect(badSubject.status).toBe("failed");

    for (const badB64 of ["abc", "AA=A", "====", "!@#$", "A="]) {
      const res = await executeSendComparisonEmail({
        ...baseInput,
        attachmentBase64: badB64,
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe("failed");
    }

    const over10MbChars = Math.ceil((MAX_EMAIL_ATTACHMENT_BYTES + 3) / 3) * 4;
    const over10Mb = await executeSendComparisonEmail({
      ...baseInput,
      attachmentBase64: "A".repeat(over10MbChars),
      operationId: "op-over-10mb",
    });
    expect(over10Mb.ok).toBe(false);
    expect(over10Mb.status).toBe("failed");

    const exact10MbB64 = "A".repeat(Math.floor(MAX_EMAIL_ATTACHMENT_BYTES / 3) * 4) + "AA==";
    const exact10Mb = await executeSendComparisonEmail(
      {
        ...baseInput,
        attachmentBase64: exact10MbB64,
        operationId: "op-exact-10mb",
      },
      { userId: "user-1" },
    );
    expect(exact10Mb.ok).toBe(true);
    expect(exact10Mb.status).toBe("sent_mock");

    const u1First = await executeSendComparisonEmail(baseInput, { userId: "user-1" });
    expect(u1First.ok).toBe(true);
    expect(u1First.deduplicated).toBe(false);

    const u1Dup = await executeSendComparisonEmail(baseInput, { userId: "user-1" });
    expect(u1Dup.ok).toBe(true);
    expect(u1Dup.deduplicated).toBe(true);
    expect(u1Dup.messageId).toBe(u1First.messageId);

    const u1Conflict = await executeSendComparisonEmail(
      { ...baseInput, subject: "Different Subject" },
      { userId: "user-1" },
    );
    expect(u1Conflict.ok).toBe(false);
    expect(u1Conflict.status).toBe("failed");

    const u2First = await executeSendComparisonEmail(baseInput, { userId: "user-2" });
    expect(u2First.ok).toBe(true);
    expect(u2First.deduplicated).toBe(false);
    expect(u2First.messageId).not.toBe(u1First.messageId);
  });

  it("PROBE BUG 4A: same userId + same operationId + different attachment content of identical Base64 length falsely deduplicates", async () => {
    const first = await executeSendComparisonEmail(
      {
        recipient: "review@example.com",
        subject: "BOQ Comparison",
        bodySummary: "Summary",
        attachmentName: "report.csv",
        attachmentMimeType: "text/csv",
        attachmentBase64: "AAAA",
        operationId: "op-same-len",
        providerMode: "mock",
      },
      { userId: "user-1" },
    );
    expect(first.ok).toBe(true);

    const secondDifferentContent = await executeSendComparisonEmail(
      {
        recipient: "review@example.com",
        subject: "BOQ Comparison",
        bodySummary: "Summary",
        attachmentName: "report.csv",
        attachmentMimeType: "text/csv",
        attachmentBase64: "BBBB",
        operationId: "op-same-len",
        providerMode: "mock",
      },
      { userId: "user-1" },
    );
    console.log("PROBE_4A_SAME_LEN_CONFLICT:", JSON.stringify(secondDifferentContent));
    expect(secondDifferentContent.ok).toBe(false);
    expect(secondDifferentContent.status).toBe("failed");
  });

  it("verifies approve_boq_addendum SQL migration contains auth, project/company isolation, hash guard, and row locking", () => {
    const sql = readFileSync(
      "supabase/migrations/20261228000035_approve_boq_addendum_integrity.sql",
      "utf8",
    );
    expect(sql).toContain("SECURITY DEFINER");
    expect(sql).toContain("SET search_path = public");
    expect(sql).toContain("IF v_uid IS NULL THEN");
    expect(sql).toContain("public.can_access_project(v_uid, project_id, true)");
    expect(sql).toContain("FOR UPDATE;");
    expect(sql).toContain("SOURCE_HASH_MISMATCH");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.approve_boq_addendum");
    expect(sql).toContain("TO authenticated;");
  });
});
