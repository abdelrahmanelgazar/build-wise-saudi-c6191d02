import type { CanonicalRow, CanonicalSheet } from "../types/canonical";
import type { ColumnMappingEntry } from "../types/config";

export type MergeDecisionAction = "accept_right" | "keep_left" | "delete_row" | "reject";

export interface MergeDecisionEntry {
  diffId: string;
  action: MergeDecisionAction;
  sheetName: string;
  /** Original 0-based Excel row index (matches CanonicalRow.sourceRowIndex). */
  leftRowIndex: number | null;
  /** Original 0-based Excel row index (matches CanonicalRow.sourceRowIndex). */
  rightRowIndex: number | null;
  /** Original 0-based Excel column index in LEFT workbook (target for writes). */
  colIndex: number | null;
  value: string | number | boolean | null;
  formula: string | null;
  timestamp: string;
}

export interface ChangeSetState {
  decisions: Record<string, MergeDecisionEntry>;
  past: Array<Record<string, MergeDecisionEntry>>;
  future: Array<Record<string, MergeDecisionEntry>>;
}

export function createEmptyChangeSet(): ChangeSetState {
  return { decisions: {}, past: [], future: [] };
}

export function applyMergeDecision(
  state: ChangeSetState,
  entry: Omit<MergeDecisionEntry, "timestamp">,
): ChangeSetState {
  const nextDecisions = {
    ...state.decisions,
    [entry.diffId]: { ...entry, timestamp: new Date().toISOString() },
  };
  return {
    decisions: nextDecisions,
    past: [...state.past.slice(-49), state.decisions],
    future: [],
  };
}

export function applyBatchMergeDecisions(
  state: ChangeSetState,
  entries: Array<Omit<MergeDecisionEntry, "timestamp">>,
): ChangeSetState {
  if (entries.length === 0) return state;
  const now = new Date().toISOString();
  const nextDecisions = { ...state.decisions };
  for (const entry of entries) {
    nextDecisions[entry.diffId] = { ...entry, timestamp: now };
  }
  return {
    decisions: nextDecisions,
    past: [...state.past.slice(-49), state.decisions],
    future: [],
  };
}

export function undoChangeSet(state: ChangeSetState): ChangeSetState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1]!;
  return {
    decisions: previous,
    past: state.past.slice(0, -1),
    future: [state.decisions, ...state.future],
  };
}

export function redoChangeSet(state: ChangeSetState): ChangeSetState {
  if (state.future.length === 0) return state;
  const next = state.future[0]!;
  return {
    decisions: next,
    past: [...state.past, state.decisions],
    future: state.future.slice(1),
  };
}

export function getResolvedDiffIds(state: ChangeSetState): Set<string> {
  return new Set(Object.keys(state.decisions));
}

/** Browser- and Node-safe SHA-256 hex digest using Web Crypto API. */
export async function computeBufferSha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

type ExcelCellWriteValue =
  | string
  | number
  | boolean
  | null
  | { formula: string; result?: string | number | boolean };

function toExcelJsValue(
  value: string | number | boolean | null | undefined,
  formula?: string | null,
): ExcelCellWriteValue {
  if (formula) {
    const clean = formula.replace(/^=/, "");
    // Never carry forward a potentially stale cached result for formulas when copying
    return { formula: clean };
  }
  return value ?? null;
}

const TOTAL_ROW_PATTERN = /^(?:total|grand\s*total|sub\s*total|subtotal|sum|الإجمالي|الاجمالي|المجموع|مجموع\s*كلي|إجمالي\s*عام|اجمالي\s*عام)\b/i;

function isExcelRowTotal(row: { getCell: (c: number) => { value: unknown } }, colCount: number): boolean {
  const limit = Math.min(Math.max(colCount, 1), 15);
  for (let c = 1; c <= limit; c += 1) {
    const v = row.getCell(c).value;
    if (typeof v === "string" && TOTAL_ROW_PATTERN.test(v.trim())) {
      return true;
    }
  }
  return false;
}

/**
 * Maps an added row's cells from RIGHT workbook coordinates into LEFT workbook coordinates
 * using explicit `ColumnMapping[]`. Unmapped columns are NEVER copied blindly.
 */
function mapAddedRowValues(
  rRow: CanonicalRow,
  maxCols: number,
  columnMappings?: ColumnMappingEntry[] | undefined,
): ExcelCellWriteValue[] {
  const vals: ExcelCellWriteValue[] = Array.from({ length: maxCols }, () => null);
  if (columnMappings && columnMappings.length > 0) {
    for (const mapping of columnMappings) {
      if (mapping.leftColIndex === null || mapping.rightColIndex === null) continue;
      if (mapping.leftColIndex < 0 || mapping.leftColIndex >= maxCols) continue;
      const cell = rRow.cells[mapping.rightColIndex];
      vals[mapping.leftColIndex] = cell
        ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula)
        : null;
    }
    return vals;
  }
  // Fallback when caller did not supply ColumnMappings (same column order assumed)
  for (let c = 0; c < maxCols; c += 1) {
    const cell = rRow.cells[c];
    vals[c] = cell ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula) : null;
  }
  return vals;
}

const AGG_FN_PATTERN = /\b(SUM|AVERAGE|MIN|MAX)\(([^()]+)\)/gi;
const RANGE_REF_PATTERN = /(\$?[A-Z]+\$?)(\d+)\s*:\s*(\$?[A-Z]+\$?)(\d+)/gi;
const SINGLE_CELL_REF_PATTERN = /^\$?([A-Z]+)\$?(\d+)$/i;

function colLettersToNumber(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.toUpperCase().charCodeAt(i) - 64);
  }
  return n;
}

/**
 * Adjusts same-sheet aggregate formula ranges (`SUM`, `AVERAGE`, `MIN`, `MAX`, including
 * multi-range calls and absolute `$` references) when a row is inserted at `insertRowNo` (1-based).
 */
function adjustFormulaForInsert(formula: string, insertRowNo: number): string {
  return formula.replace(AGG_FN_PATTERN, (_m, fnName: string, args: string) => {
    const nextArgs = args.replace(
      RANGE_REF_PATTERN,
      (match, c1: string, r1Str: string, c2: string, r2Str: string) => {
        const r1 = Number.parseInt(r1Str, 10);
        const r2 = Number.parseInt(r2Str, 10);
        if (!Number.isFinite(r1) || !Number.isFinite(r2)) return match;
        if (r1 <= insertRowNo && insertRowNo <= r2 + 1) {
          return `${c1}${r1}:${c2}${r2 + 1}`;
        }
        if (r1 >= insertRowNo) {
          return `${c1}${r1 + 1}:${c2}${r2 + 1}`;
        }
        return match;
      },
    );
    return `${fnName}(${nextArgs})`;
  });
}

/**
 * Adjusts same-sheet aggregate formula ranges when a row is deleted at `deletedRowNo` (1-based).
 */
function adjustFormulaForDelete(formula: string, deletedRowNo: number): string {
  return formula.replace(AGG_FN_PATTERN, (_m, fnName: string, args: string) => {
    const nextArgs = args.replace(
      RANGE_REF_PATTERN,
      (match, c1: string, r1Str: string, c2: string, r2Str: string) => {
        const r1 = Number.parseInt(r1Str, 10);
        const r2 = Number.parseInt(r2Str, 10);
        if (!Number.isFinite(r1) || !Number.isFinite(r2)) return match;
        if (deletedRowNo < r1) {
          return `${c1}${r1 - 1}:${c2}${r2 - 1}`;
        }
        if (deletedRowNo >= r1 && deletedRowNo <= r2) {
          if (r1 === r2) return "0";
          return `${c1}${r1}:${c2}${r2 - 1}`;
        }
        return match;
      },
    );
    return `${fnName}(${nextArgs})`;
  });
}

function getNumericCellValue(ws: { getCell: (r: number, c: number) => { value: unknown } }, r: number, c: number): number | null {
  const v = ws.getCell(r, c).value;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object" && "result" in v) {
    const res = (v as { result: unknown }).result;
    if (typeof res === "number" && Number.isFinite(res)) return res;
  }
  return null;
}

function collectRangeNumbers(
  ws: { getCell: (r: number, c: number) => { value: unknown } },
  rawArg: string,
): number[] | null {
  const trimmed = rawArg.trim();
  const rangeMatch = trimmed.match(/^\$?([A-Z]+)\$?(\d+)\s*:\s*\$?([A-Z]+)\$?(\d+)$/i);
  if (rangeMatch && rangeMatch[1] && rangeMatch[2] && rangeMatch[3] && rangeMatch[4]) {
    const c1 = colLettersToNumber(rangeMatch[1]);
    const r1 = Number.parseInt(rangeMatch[2], 10);
    const c2 = colLettersToNumber(rangeMatch[3]);
    const r2 = Number.parseInt(rangeMatch[4], 10);
    const minC = Math.min(c1, c2);
    const maxC = Math.max(c1, c2);
    const minR = Math.min(r1, r2);
    const maxR = Math.max(r1, r2);
    const nums: number[] = [];
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const n = getNumericCellValue(ws, r, c);
        if (n !== null) nums.push(n);
      }
    }
    return nums;
  }
  const singleMatch = trimmed.match(SINGLE_CELL_REF_PATTERN);
  if (singleMatch && singleMatch[1] && singleMatch[2]) {
    const n = getNumericCellValue(ws, Number.parseInt(singleMatch[2], 10), colLettersToNumber(singleMatch[1]));
    return n !== null ? [n] : [];
  }
  const num = Number(trimmed);
  if (Number.isFinite(num)) return [num];
  return null;
}

function tryEvaluateFormula(
  ws: { getCell: (r: number, c: number) => { value: unknown } },
  rawFormula: string,
): number | null {
  const f = rawFormula.trim().replace(/^=/, "");
  // Unsupported cross-sheet references (`Sheet2!A1`) -> return null so stale cache is invalidated
  if (f.includes("!")) return null;

  // ROUND(inner, digits)
  const roundMatch = f.match(/^ROUND\((.+),\s*(-?\d+)\)$/i);
  if (roundMatch && roundMatch[1] && roundMatch[2]) {
    const inner = tryEvaluateFormula(ws, roundMatch[1]);
    const digits = Number.parseInt(roundMatch[2], 10);
    if (inner === null || !Number.isFinite(digits)) return null;
    const factor = 10 ** digits;
    return Math.round((inner + Number.EPSILON) * factor) / factor;
  }

  // SUM / AVERAGE / MIN / MAX (supports multiple comma-separated ranges)
  const aggMatch = f.match(/^(SUM|AVERAGE|MIN|MAX)\(([^()]+)\)$/i);
  if (aggMatch && aggMatch[1] && aggMatch[2]) {
    const fn = aggMatch[1].toUpperCase();
    const parts = aggMatch[2].split(",");
    const allNums: number[] = [];
    for (const part of parts) {
      const nums = collectRangeNumbers(ws, part);
      if (nums === null) return null;
      allNums.push(...nums);
    }
    if (fn === "SUM") return allNums.reduce((acc, x) => acc + x, 0);
    if (fn === "AVERAGE") return allNums.length > 0 ? allNums.reduce((acc, x) => acc + x, 0) / allNums.length : 0;
    if (fn === "MIN") return allNums.length > 0 ? Math.min(...allNums) : 0;
    if (fn === "MAX") return allNums.length > 0 ? Math.max(...allNums) : 0;
  }

  // Simple binary cell arithmetic: e.g. C2*D2, C2+C3, C2-C3, C2/D2
  const binMatch = f.match(/^(\$?[A-Z]+\$?\d+|\d+(?:\.\d+)?)\s*([+\-*/])\s*(\$?[A-Z]+\$?\d+|\d+(?:\.\d+)?)$/i);
  if (binMatch && binMatch[1] && binMatch[2] && binMatch[3]) {
    const lhsNums = collectRangeNumbers(ws, binMatch[1]);
    const rhsNums = collectRangeNumbers(ws, binMatch[3]);
    if (!lhsNums || !rhsNums || lhsNums.length !== 1 || rhsNums.length !== 1) return null;
    const a = lhsNums[0]!;
    const b = rhsNums[0]!;
    switch (binMatch[2]) {
      case "+": return a + b;
      case "-": return a - b;
      case "*": return a * b;
      case "/": return b === 0 ? null : a / b;
    }
  }

  return null;
}

/**
 * Recalculates supported formulas in-place after merge edits. Any formula that cannot be
 * evaluated deterministically has its stale cached `result` STRIPPED (never left outdated!).
 */
function recalculateOrInvalidateFormulas(ws: {
  eachRow: (cb: (row: { eachCell: (cb2: (cell: { value: unknown }) => void) => void }) => void) => void;
  getCell: (r: number, c: number) => { value: unknown };
}): { recalculatedCount: number; invalidatedCount: number } {
  let recalculatedCount = 0;
  let invalidatedCount = 0;

  ws.eachRow((row) => {
    row.eachCell((cell) => {
      const val = cell.value;
      if (!val || typeof val !== "object" || !("formula" in val) || typeof (val as { formula: unknown }).formula !== "string") {
        return;
      }
      const formula = (val as { formula: string }).formula;
      const computed = tryEvaluateFormula(ws, formula);
      if (computed !== null && Number.isFinite(computed)) {
        cell.value = { formula, result: Math.round((computed + Number.EPSILON) * 1e6) / 1e6 };
        recalculatedCount += 1;
      } else {
        // Strip stale cached result so readers never consume an outdated financial total
        cell.value = { formula };
        invalidatedCount += 1;
      }
    });
  });

  return { recalculatedCount, invalidatedCount };
}

/**
 * Generates a brand-new merged XLSX ArrayBuffer using ExcelJS without ever mutating
 * the original workbooks.
 *
 * V3.1.2 P0 Guarantees:
 * - Validates BOTH fileName AND SHA-256 content fingerprint when provided.
 * - Validates sheet identity strictly (NEVER silently falls back to worksheets[0]).
 * - Validates every decision's sheetName matches `baseSheet.name`.
 * - Applies explicit `ColumnMapping[]` when inserting added rows (column-order invariant!).
 * - Inserts accepted added rows BEFORE any detected Total/Summary row and expands ranges.
 * - Applies `delete_row` in descending order and shrinks ranges.
 * - Recalculates supported formulas (`SUM`, `AVERAGE`, `MIN`, `MAX`, `ROUND`, arithmetic),
 *   strips stale cached results on unsupported formulas, and sets `calcProperties.fullCalcOnLoad = true`.
 * - Blocks export when unresolved conflict diff IDs exist.
 */
export async function buildMergedXlsxBuffer(
  baseSheet: CanonicalSheet,
  targetSheet: CanonicalSheet,
  state: ChangeSetState,
  options?: {
    originalWorkbookBuffer?: ArrayBuffer | null;
    expectedWorkbookFileName?: string | null;
    sourceWorkbookFileName?: string | null;
    expectedWorkbookSha256?: string | null;
    sourceWorkbookSha256?: string | null;
    columnMappings?: ColumnMappingEntry[] | undefined;
    unresolvedConflictIds?: string[];
  },
): Promise<ArrayBuffer> {
  if (
    options?.expectedWorkbookFileName &&
    options?.sourceWorkbookFileName &&
    options.expectedWorkbookFileName !== options.sourceWorkbookFileName
  ) {
    throw new Error(
      `عدم تطابق هوية المصنف الأصلي (${options.sourceWorkbookFileName}) مع مصدر المقارنة (${options.expectedWorkbookFileName}). أعد تحميل الملف.`,
    );
  }

  if (
    options?.expectedWorkbookSha256 &&
    options?.sourceWorkbookSha256 &&
    options.expectedWorkbookSha256 !== options.sourceWorkbookSha256
  ) {
    throw new Error(
      `بصمة محتوى المصنف الأصلي (SHA-256) تغيرت أو لا تطابق مصدر قرارات الدمج. تم إيقاف التصدير لحماية البيانات.`,
    );
  }

  const unresolvedConflicts = (options?.unresolvedConflictIds ?? []).filter(
    (id) => !Object.prototype.hasOwnProperty.call(state.decisions, id),
  );
  if (unresolvedConflicts.length > 0) {
    throw new Error(
      `لا يمكن تصدير المصنف المدمج لوجود (${unresolvedConflicts.length}) تعارضات غير محسومة. احسم التعارضات أولاً.`,
    );
  }

  for (const decision of Object.values(state.decisions)) {
    if (decision.sheetName && baseSheet.name && decision.sheetName !== baseSheet.name) {
      throw new Error(
        `قرار الدمج (${decision.diffId}) مرتبط بورقة "${decision.sheetName}" بينما الورقة المستهدفة "${baseSheet.name}". أعد المقارنة قبل التصدير.`,
      );
    }
  }

  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();

  // Lossless path: load entire original workbook buffer so all sheets, headers & formatting survive
  if (options?.originalWorkbookBuffer) {
    await workbook.xlsx.load(options.originalWorkbookBuffer);
    const ws = workbook.getWorksheet(baseSheet.name);
    if (!ws) {
      throw new Error(
        `تعذر العثور على ورقة العمل "${baseSheet.name}" داخل المصنف الأصلي. تم إيقاف التصدير لمنع تعديل ورقة خاطئة.`,
      );
    }

    const rowDeletes = new Set<number>();
    const rowsToAdd: number[] = [];

    for (const decision of Object.values(state.decisions)) {
      if (decision.action === "delete_row" && decision.leftRowIndex !== null) {
        rowDeletes.add(decision.leftRowIndex + 1); // ExcelJS is 1-based
        continue;
      }
      if (decision.action !== "accept_right") continue;

      if (decision.leftRowIndex !== null && decision.colIndex !== null) {
        const cell = ws.getCell(decision.leftRowIndex + 1, decision.colIndex + 1);
        cell.value = toExcelJsValue(decision.value, decision.formula);
      } else if (decision.leftRowIndex === null && decision.rightRowIndex !== null) {
        rowsToAdd.push(decision.rightRowIndex);
      }
    }

    // 1) Apply row deletions in descending order so earlier indices never shift
    const sortedDeletes = Array.from(rowDeletes).sort((a, b) => b - a);
    for (const excelRowNo of sortedDeletes) {
      ws.spliceRows(excelRowNo, 1);
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          const val = cell.value;
          if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
            const nextFormula = adjustFormulaForDelete(val.formula, excelRowNo);
            if (nextFormula !== val.formula) {
              cell.value = { formula: nextFormula };
            }
          }
        });
      });
    }

    // 2) Insert accepted added rows BEFORE Total row using explicit ColumnMapping
    const uniqueAdds = Array.from(new Set(rowsToAdd)).sort((a, b) => a - b);
    if (uniqueAdds.length > 0) {
      const rightBySourceRow = new Map(targetSheet.rows.map((r) => [r.sourceRowIndex, r]));
      const maxCols = Math.max(baseSheet.colCount, ws.columnCount || 1);

      let totalRowNo: number | null = null;
      const startDataRow = (baseSheet.headerRowIndex ?? 0) + 2;
      for (let rNo = startDataRow; rNo <= ws.rowCount; rNo += 1) {
        if (isExcelRowTotal(ws.getRow(rNo), maxCols)) {
          totalRowNo = rNo;
          break;
        }
      }

      for (const srcRowIdx of uniqueAdds) {
        const rRow = rightBySourceRow.get(srcRowIdx);
        if (!rRow) continue;
        const vals = mapAddedRowValues(rRow, maxCols, options?.columnMappings);

        if (totalRowNo !== null) {
          const insertAt = totalRowNo;
          ws.spliceRows(insertAt, 0, vals);
          ws.eachRow((row) => {
            row.eachCell((cell) => {
              const val = cell.value;
              if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
                const nextFormula = adjustFormulaForInsert(val.formula, insertAt);
                if (nextFormula !== val.formula) {
                  cell.value = { formula: nextFormula };
                }
              }
            });
          });
          totalRowNo += 1;
        } else {
          ws.addRow(vals);
        }
      }
    }

    // 3) Recalculate supported formulas & strip stale cached results on unsupported formulas
    recalculateOrInvalidateFormulas(ws);
    // Invalidate cross-sheet stale cached results on other sheets too
    for (const otherWs of workbook.worksheets) {
      if (otherWs.name !== ws.name) {
        recalculateOrInvalidateFormulas(otherWs);
      }
    }
    workbook.calcProperties.fullCalcOnLoad = true;

    const out = await workbook.xlsx.writeBuffer();
    return out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).slice().buffer;
  }

  // Fallback path (pasted/synthetic workbooks without raw XLSX bytes):
  const ws = workbook.addWorksheet(baseSheet.name || "Merged");
  const maxCols = baseSheet.colCount;

  const sourceRowToArrayIdx = new Map<number, number>();
  const mergedRows: Array<{
    sourceRowIndex: number;
    values: ExcelCellWriteValue[];
    deleted: boolean;
  }> = baseSheet.rows.map((row, idx) => {
    sourceRowToArrayIdx.set(row.sourceRowIndex, idx);
    const values: ExcelCellWriteValue[] = [];
    for (let c = 0; c < maxCols; c += 1) {
      const cell = row.cells[c];
      values.push(cell ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula) : "");
    }
    return { sourceRowIndex: row.sourceRowIndex, values, deleted: false };
  });

  const rightBySourceRow = new Map(targetSheet.rows.map((r) => [r.sourceRowIndex, r]));
  const addedSeen = new Set<number>();

  for (const decision of Object.values(state.decisions)) {
    if (decision.action === "delete_row" && decision.leftRowIndex !== null) {
      const arrIdx = sourceRowToArrayIdx.get(decision.leftRowIndex);
      if (arrIdx !== undefined && mergedRows[arrIdx]) {
        mergedRows[arrIdx]!.deleted = true;
      }
      continue;
    }

    if (decision.action !== "accept_right") continue;

    if (decision.leftRowIndex !== null && decision.colIndex !== null) {
      const arrIdx = sourceRowToArrayIdx.get(decision.leftRowIndex);
      if (arrIdx === undefined) continue;
      const targetRow = mergedRows[arrIdx];
      if (targetRow && !targetRow.deleted) {
        targetRow.values[decision.colIndex] = toExcelJsValue(decision.value, decision.formula);
      }
    } else if (
      decision.leftRowIndex === null &&
      decision.rightRowIndex !== null &&
      !addedSeen.has(decision.rightRowIndex)
    ) {
      addedSeen.add(decision.rightRowIndex);
      const rRow = rightBySourceRow.get(decision.rightRowIndex);
      if (rRow) {
        const values = mapAddedRowValues(rRow, maxCols, options?.columnMappings);
        const totalIdx = mergedRows.findIndex(
          (mr) => !mr.deleted && mr.values.some((v) => typeof v === "string" && TOTAL_ROW_PATTERN.test(v.trim())),
        );
        const newEntry = { sourceRowIndex: rRow.sourceRowIndex, values, deleted: false };
        if (totalIdx >= 0) mergedRows.splice(totalIdx, 0, newEntry);
        else mergedRows.push(newEntry);
      }
    }
  }

  for (const row of mergedRows) {
    if (!row.deleted) {
      ws.addRow(row.values);
    }
  }

  recalculateOrInvalidateFormulas(ws);
  workbook.calcProperties.fullCalcOnLoad = true;

  const out = await workbook.xlsx.writeBuffer();
  return out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).slice().buffer;
}

export function downloadMergedWorkbook(buffer: ArrayBuffer, fileName = "Taqdiri-Merged.xlsx") {
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
