import type { CanonicalSheet } from "../types/canonical";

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

function toExcelJsValue(
  value: string | number | boolean | null | undefined,
  formula?: string | null,
): string | number | boolean | null | { formula: string; result?: string | number | boolean } {
  if (formula) {
    const clean = formula.replace(/^=/, "");
    return value !== null && value !== undefined
      ? { formula: clean, result: value }
      : { formula: clean };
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
 * Adjusts same-sheet `SUM(A15:A17)` formula ranges when a row is inserted at `insertRowNo`
 * (1-based). Ranges spanning or ending immediately before `insertRowNo` expand by +1 so
 * newly added rows inserted before a Total row are INCLUDED in the sum.
 */
function adjustFormulaForInsert(formula: string, insertRowNo: number): string {
  return formula.replace(
    /\bSUM\(\s*(\$?[A-Z]+\$?)(\d+)\s*:\s*(\$?[A-Z]+\$?)(\d+)\s*\)/gi,
    (match, c1: string, r1Str: string, c2: string, r2Str: string) => {
      const r1 = Number.parseInt(r1Str, 10);
      const r2 = Number.parseInt(r2Str, 10);
      if (!Number.isFinite(r1) || !Number.isFinite(r2)) return match;
      if (r1 <= insertRowNo && insertRowNo <= r2 + 1) {
        return `SUM(${c1}${r1}:${c2}${r2 + 1})`;
      }
      if (r1 >= insertRowNo) {
        return `SUM(${c1}${r1 + 1}:${c2}${r2 + 1})`;
      }
      return match;
    },
  );
}

/**
 * Adjusts same-sheet `SUM(A15:A17)` formula ranges when a row is deleted at `deletedRowNo`
 * (1-based). Ranges containing `deletedRowNo` shrink by -1; ranges strictly below shift up by -1.
 */
function adjustFormulaForDelete(formula: string, deletedRowNo: number): string {
  return formula.replace(
    /\bSUM\(\s*(\$?[A-Z]+\$?)(\d+)\s*:\s*(\$?[A-Z]+\$?)(\d+)\s*\)/gi,
    (match, c1: string, r1Str: string, c2: string, r2Str: string) => {
      const r1 = Number.parseInt(r1Str, 10);
      const r2 = Number.parseInt(r2Str, 10);
      if (!Number.isFinite(r1) || !Number.isFinite(r2)) return match;
      if (deletedRowNo < r1) {
        return `SUM(${c1}${r1 - 1}:${c2}${r2 - 1})`;
      }
      if (deletedRowNo >= r1 && deletedRowNo <= r2) {
        if (r1 === r2) return "0";
        return `SUM(${c1}${r1}:${c2}${r2 - 1})`;
      }
      return match;
    },
  );
}

/**
 * Generates a brand-new merged XLSX ArrayBuffer using ExcelJS without ever mutating
 * the original workbooks.
 *
 * P0 Fixes (V3.1.1):
 * - Validates sheet identity strictly (NEVER silently falls back to worksheets[0]).
 * - Validates every decision's sheetName matches `baseSheet.name`.
 * - Maps `sourceRowIndex` & `colIndex` using TRUE 0-based Excel coordinates preserved from `!ref`.
 * - When `originalWorkbookBuffer` is supplied, loads the FULL original workbook (preserving ALL
 *   worksheets, header rows, styles, borders, merged cells, defined names, and print settings).
 * - Supports `delete_row` in descending order AND updates same-sheet `SUM(...)` formulas.
 * - Inserts accepted added rows BEFORE any detected Total/Summary row (never after totals!)
 *   and expands same-sheet `SUM(...)` ranges to include the new row.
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

  const unresolvedConflicts = (options?.unresolvedConflictIds ?? []).filter(
    (id) => !Object.prototype.hasOwnProperty.call(state.decisions, id),
  );
  if (unresolvedConflicts.length > 0) {
    throw new Error(
      `لا يمكن تصدير المصنف المدمج لوجود (${unresolvedConflicts.length}) تعارضات غير محسومة. احسم التعارضات أولاً.`,
    );
  }

  // Strictly validate every decision belongs to the target baseSheet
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
        // Exact 1-based Excel cell coordinate from preserved !ref sourceRowIndex & colIndex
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
      // Adjust same-sheet SUM(...) formulas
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

    // 2) Insert accepted added rows BEFORE the first Total/Summary row (or append if none)
    const uniqueAdds = Array.from(new Set(rowsToAdd)).sort((a, b) => a - b);
    if (uniqueAdds.length > 0) {
      const rightBySourceRow = new Map(targetSheet.rows.map((r) => [r.sourceRowIndex, r]));
      const maxCols = Math.max(baseSheet.colCount, targetSheet.colCount, ws.columnCount || 1);

      let totalRowNo: number | null = null;
      const startDataRow = (baseSheet.headerRowIndex ?? 0) + 2; // 1-based first row after header
      for (let rNo = startDataRow; rNo <= ws.rowCount; rNo += 1) {
        if (isExcelRowTotal(ws.getRow(rNo), maxCols)) {
          totalRowNo = rNo;
          break;
        }
      }

      for (const srcRowIdx of uniqueAdds) {
        const rRow = rightBySourceRow.get(srcRowIdx);
        if (!rRow) continue;
        const vals: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }> = [];
        for (let c = 0; c < maxCols; c += 1) {
          const cell = rRow.cells[c];
          vals.push(cell ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula) : null);
        }

        if (totalRowNo !== null) {
          const insertAt = totalRowNo;
          ws.spliceRows(insertAt, 0, vals);
          // Expand same-sheet SUM(...) formulas to include newly inserted row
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

    const out = await workbook.xlsx.writeBuffer();
    return out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).slice().buffer;
  }

  // Fallback path (pasted/synthetic workbooks without raw XLSX bytes):
  // Build an explicit sourceRowIndex -> arrayIndex map so edits ALWAYS hit the right item!
  const ws = workbook.addWorksheet(baseSheet.name || "Merged");
  const maxCols = Math.max(baseSheet.colCount, targetSheet.colCount);

  const sourceRowToArrayIdx = new Map<number, number>();
  const mergedRows: Array<{
    sourceRowIndex: number;
    values: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }>;
    deleted: boolean;
  }> = baseSheet.rows.map((row, idx) => {
    sourceRowToArrayIdx.set(row.sourceRowIndex, idx);
    const values: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }> = [];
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
        const values: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }> = [];
        for (let c = 0; c < maxCols; c += 1) {
          const cell = rRow.cells[c];
          values.push(cell ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula) : "");
        }
        // Insert before detected total row if present in fallback path too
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
