import type { CanonicalRow, CanonicalSheet } from "../types/canonical";
import type { ColumnMappingEntry } from "../types/config";
import {
  translateCrossSheetRefsForRowDelete,
  translateCrossSheetRefsForRowInsert,
  translateFormulaForColumnMapping,
  translateFormulaForRowDelete,
  translateFormulaForRowInsert,
} from "./formulaReferenceTranslator";
import { recalculateWorksheetWithGraph } from "./formulaDependencyGraph";
import { buildMergePlan } from "./mergePlan";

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
 * Maps an added row's cells AND translates any formulas from RIGHT workbook coordinates
 * into LEFT workbook coordinates using explicit `ColumnMappingEntry[]`.
 */
function mapAddedRowValues(
  rRow: CanonicalRow,
  maxCols: number,
  targetRowNo: number,
  columnMappings?: ColumnMappingEntry[] | undefined,
  rightToLeftRowMap?: Map<number, number> | undefined,
  minDataRowNo?: number,
): ExcelCellWriteValue[] {
  const sourceRowNo = rRow.sourceRowIndex + 1;
  const vals: ExcelCellWriteValue[] = Array.from({ length: maxCols }, () => null);

  if (columnMappings && columnMappings.length > 0) {
    for (const mapping of columnMappings) {
      if (mapping.leftColIndex === null || mapping.rightColIndex === null) continue;
      if (mapping.leftColIndex < 0 || mapping.leftColIndex >= maxCols) continue;
      const cell = rRow.cells[mapping.rightColIndex];
      if (!cell) continue;
      if (cell.formula) {
        const translated = translateFormulaForColumnMapping(
          cell.formula,
          columnMappings,
          sourceRowNo,
          targetRowNo,
          rightToLeftRowMap,
          minDataRowNo !== undefined ? { minDataRowNo } : undefined,
        );
        if (translated.unmappedRef) {
          throw new Error(
            `تعذر نقل المعادلة (${cell.formula}) لأنها تشير إلى عمود غير مربوط في خريطة الأعمدة. اربط جميع الأعمدة أو عدّلها يدويًا.`,
          );
        }
        if (translated.unmappedRowRef) {
          throw new Error(
            `تعذر نقل المعادلة (${cell.formula}) لأنها تشير إلى صف غير موجود أو غير مربوط في المصنف المستهدف (صف ${translated.missingSourceRows.join(", ")}). تم إيقاف التصدير لمنع استخدام سعر أو بند خاطئ.`,
          );
        }
        vals[mapping.leftColIndex] = { formula: translated.formula };
      } else {
        vals[mapping.leftColIndex] = toExcelJsValue(cell.rawValue ?? cell.displayText, null);
      }
    }
    return vals;
  }

  for (let c = 0; c < maxCols; c += 1) {
    const cell = rRow.cells[c];
    vals[c] = cell ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula) : null;
  }
  return vals;
}

/**
 * Generates a brand-new merged XLSX ArrayBuffer using ExcelJS without ever mutating
 * the original workbooks.
 *
 * V3.1.3 P0 Guarantees:
 * - Validates fileName + SHA-256 content fingerprint + strict sheet identity.
 * - Uses tokenizer-based `formulaReferenceTranslator`:
 *   - Translates ALL formulas when deleting rows (`=C4*D4` -> `=C3*D3`, `SUM(E2:E4)` -> `SUM(E2:E3)`).
 *   - Translates ALL formulas when inserting rows before Total rows.
 *   - Translates added-row formulas across DIFFERENT column orders (`=A3*D3` -> `=C3*D3`).
 * - Uses `formulaDependencyGraph`:
 *   - Topologically sorts formulas so Totals ABOVE data rows still calculate accurately.
 *   - Supports `SUM`, `AVERAGE`, `MIN`, `MAX`, `ROUND`, `IF`, comparisons, and arithmetic.
 *   - Detects circular references explicitly.
 *   - Poisons/invalidates dependent totals if ANY input formula cannot be evaluated (never emits silent partial totals!).
 * - Sets `workbook.calcProperties.fullCalcOnLoad = true`.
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
    /** Optional 1-based RIGHT rowNo -> 1-based LEFT rowNo map for cross-row formula references. */
    rightToLeftRowMap?: Map<number, number> | undefined;
    unresolvedConflictIds?: string[];
  },
): Promise<ArrayBuffer> {
  // M1 Pre-flight merge plan validation (identity, SHA-256, conflicts, sheet, edit-deleted-row)
  const plan = buildMergePlan(baseSheet, state, options);
  if (!plan.valid) {
    throw new Error(plan.issues.map((i) => i.message).join(" | "));
  }

  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();

  // Lossless path: load entire original workbook buffer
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
        if (decision.formula) {
          const translated = translateFormulaForColumnMapping(
            decision.formula,
            options?.columnMappings,
            (decision.rightRowIndex ?? decision.leftRowIndex) + 1,
            decision.leftRowIndex + 1,
            options?.rightToLeftRowMap,
            { minDataRowNo: (baseSheet.headerRowIndex ?? 0) + 2 },
          );
          if (translated.unmappedRef) {
            throw new Error(
              `تعذر نقل المعادلة (${decision.formula}) لأنها تشير إلى عمود غير مربوط في خريطة الأعمدة.`,
            );
          }
          if (translated.unmappedRowRef) {
            throw new Error(
              `تعذر نقل المعادلة (${decision.formula}) لأنها تشير إلى صف غير مربوط في المصنف المستهدف (صف ${translated.missingSourceRows.join(", ")}).`,
            );
          }
          cell.value = { formula: translated.formula };
        } else {
          cell.value = toExcelJsValue(decision.value, null);
        }
      } else if (decision.leftRowIndex === null && decision.rightRowIndex !== null) {
        rowsToAdd.push(decision.rightRowIndex);
      }
    }

    // 1) Apply row deletions in descending order and translate ALL remaining formulas (same + cross-sheet!)
    const sortedDeletes = Array.from(rowDeletes).sort((a, b) => b - a);
    for (const excelRowNo of sortedDeletes) {
      ws.spliceRows(excelRowNo, 1);
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          const val = cell.value;
          if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
            const tr = translateFormulaForRowDelete(val.formula, excelRowNo);
            if (tr.hadDeletedRef) {
              throw new Error(
                `المعادلة (${val.formula}) تشير مباشرة إلى الصف المحذوف (${excelRowNo}). تم إيقاف التصدير لحماية المراجع.`,
              );
            }
            if (tr.formula !== val.formula) {
              cell.value = { formula: tr.formula };
            }
          }
        });
      });
      // Translate cross-sheet references on ALL other worksheets pointing to ws.name
      for (const otherWs of workbook.worksheets) {
        if (otherWs.name === ws.name) continue;
        otherWs.eachRow((row) => {
          row.eachCell((cell) => {
            const val = cell.value;
            if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
              const tr = translateCrossSheetRefsForRowDelete(val.formula, ws.name, excelRowNo);
              if (tr.hadDeletedRef) {
                throw new Error(
                  `المعادلة (${val.formula}) في ورقة "${otherWs.name}" تشير إلى الصف المحذوف (${excelRowNo}) في "${ws.name}". تم إيقاف التصدير.`,
                );
              }
              if (tr.formula !== val.formula) {
                cell.value = { formula: tr.formula };
              }
            }
          });
        });
      }
    }

    // 2) Insert accepted added rows BEFORE Total row using explicit ColumnMapping + row/col formula translation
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

      const effectiveRowMap = new Map<number, number>(options?.rightToLeftRowMap ?? []);
      for (const [sourceRow, targetRow] of effectiveRowMap) {
        if (rowDeletes.has(targetRow)) {
          effectiveRowMap.delete(sourceRow);
          continue;
        }
        const deletedBefore = sortedDeletes.filter((row) => row < targetRow).length;
        const afterDeletes = targetRow - deletedBefore;
        const insertedBefore = totalRowNo !== null && afterDeletes >= totalRowNo ? uniqueAdds.length : 0;
        effectiveRowMap.set(sourceRow, afterDeletes + insertedBefore);
      }
      const minDataRowNo = startDataRow;
      let plannedTotalRowNo = totalRowNo;
      let plannedAppendRowNo = ws.rowCount + 1;

      // Pre-register ALL newly added rows in the same batch so formulas between added rows resolve cleanly
      const addedFormulas: Array<{ row: number; col: number; value: ExcelCellWriteValue }> = [];
      for (const srcRowIdx of uniqueAdds) {
        if (plannedTotalRowNo !== null) {
          effectiveRowMap.set(srcRowIdx + 1, plannedTotalRowNo);
          plannedTotalRowNo += 1;
        } else {
          effectiveRowMap.set(srcRowIdx + 1, plannedAppendRowNo);
          plannedAppendRowNo += 1;
        }
      }

      for (const srcRowIdx of uniqueAdds) {
        const rRow = rightBySourceRow.get(srcRowIdx);
        if (!rRow) continue;

        if (totalRowNo !== null) {
          const insertAt = totalRowNo;
          const vals = mapAddedRowValues(
            rRow,
            maxCols,
            insertAt,
            options?.columnMappings,
            effectiveRowMap,
            minDataRowNo,
          );
          vals.forEach((value, index) => {
            if (value && typeof value === "object" && "formula" in value) {
              addedFormulas.push({ row: insertAt, col: index + 1, value });
              vals[index] = null;
            }
          });
          ws.spliceRows(insertAt, 0, vals);
          ws.eachRow((row) => {
            if (row.number === insertAt) return;
            row.eachCell((cell) => {
              const val = cell.value;
              if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
                const nextFormula = translateFormulaForRowInsert(val.formula, insertAt);
                if (nextFormula !== val.formula) {
                  cell.value = { formula: nextFormula };
                }
              }
            });
          });
          // Translate cross-sheet references on ALL other worksheets pointing to ws.name
          for (const otherWs of workbook.worksheets) {
            if (otherWs.name === ws.name) continue;
            otherWs.eachRow((row) => {
              row.eachCell((cell) => {
                const val = cell.value;
                if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
                  const nextFormula = translateCrossSheetRefsForRowInsert(val.formula, ws.name, insertAt);
                  if (nextFormula !== val.formula) {
                    cell.value = { formula: nextFormula };
                  }
                }
              });
            });
          }
          totalRowNo += 1;
        } else {
          const targetRowNo = ws.rowCount + 1;
          const vals = mapAddedRowValues(
            rRow,
            maxCols,
            targetRowNo,
            options?.columnMappings,
            effectiveRowMap,
            minDataRowNo,
          );
          vals.forEach((value, index) => {
            if (value && typeof value === "object" && "formula" in value) {
              addedFormulas.push({ row: targetRowNo, col: index + 1, value });
              vals[index] = null;
            }
          });
          ws.addRow(vals);
        }
      }
      for (const added of addedFormulas) {
        ws.getCell(added.row, added.col).value = added.value;
      }
    }

    // 3) Dependency-graph topological recalculation on ALL sheets
    const mainReport = recalculateWorksheetWithGraph(ws);
    if (mainReport.circularCells.length > 0) {
      throw new Error(
        `تم اكتشاف مرجع دائري في المعادلات (${mainReport.circularCells.join(", ")}). تم إيقاف التصدير لحماية سلامة الحسابات المالية.`,
      );
    }
    for (const otherWs of workbook.worksheets) {
      if (otherWs.name !== ws.name) {
        recalculateWorksheetWithGraph(otherWs);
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
        const totalIdx = mergedRows.findIndex(
          (mr) => !mr.deleted && mr.values.some((v) => typeof v === "string" && TOTAL_ROW_PATTERN.test(v.trim())),
        );
        const targetRowNo = totalIdx >= 0 ? totalIdx + 1 : mergedRows.length + 1;
        const values = mapAddedRowValues(
          rRow,
          maxCols,
          targetRowNo,
          options?.columnMappings,
          options?.rightToLeftRowMap,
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

  const fbReport = recalculateWorksheetWithGraph(ws);
  if (fbReport.circularCells.length > 0) {
    throw new Error(
      `تم اكتشاف مرجع دائري في المعادلات (${fbReport.circularCells.join(", ")}). تم إيقاف التصدير.`,
    );
  }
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
