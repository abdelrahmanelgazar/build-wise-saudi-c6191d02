import type { Workbook, Worksheet } from "exceljs";
import type { CanonicalRow, CanonicalSheet } from "../types/canonical";
import type { ColumnMappingEntry } from "../types/config";
import type {
  BuildMergedXlsxOptions,
  FinalIdentityMap,
  MergeDiagnostic,
} from "../types/merge";
import {
  colIndexToLetters,
  translateFormulaForColumnMapping,
  translateFormulaWithFinalIdentityMap,
} from "./formulaReferenceTranslator";
import {
  recalculateWorksheetWithGraph,
  type RecalculationReport,
} from "./formulaDependencyGraph";
import {
  buildFinalIdentityMap,
  buildMergePlan,
  createMergeGateError,
  evaluateMergeSafetyGate,
  isCandidateTotalRowCells,
  type MergePlanResult,
} from "./mergePlan";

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

function findCandidateTotalRowsOnWorksheet(
  ws: Worksheet,
  startDataRow: number,
  maxCols: number,
  deletedRows1: Set<number>,
  itemCodeCol1: number,
): number[] {
  const candidates: number[] = [];
  let sawDataRowBefore = false;
  const colLimit = Math.min(Math.max(maxCols, itemCodeCol1, 1), 30);

  for (let rNo = startDataRow; rNo <= ws.rowCount; rNo += 1) {
    if (deletedRows1.has(rNo)) continue;
    const row = ws.getRow(rNo);
    const cells: Array<{ colIndex: number; rawValue: unknown; formula?: string | null }> = [];
    for (let c = 1; c <= colLimit; c += 1) {
      const val = row.getCell(c).value;
      if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
        cells.push({
          colIndex: c - 1,
          rawValue: "result" in val ? val.result : null,
          formula: val.formula,
        });
      } else {
        cells.push({ colIndex: c - 1, rawValue: val, formula: null });
      }
    }
    const { isCandidate, isNonEmptyDataRow } = isCandidateTotalRowCells(cells, itemCodeCol1 - 1);
    if (isCandidate && sawDataRowBefore) {
      candidates.push(rNo);
    } else if (isNonEmptyDataRow) {
      sawDataRowBefore = true;
    }
  }
  return candidates;
}

/**
 * Maps an added row's cells AND translates any formulas from RIGHT workbook coordinates
 * into FINAL merged sheet coordinates using explicit `ColumnMappingEntry[]` and `FinalIdentityMap`.
 */
function mapAddedRowValues(params: {
  rRow: CanonicalRow;
  maxCols: number;
  targetRowNo: number;
  columnMappings?: ColumnMappingEntry[] | undefined;
  rightToFinalRow1?: Map<number, number> | undefined;
  strictRowMap: boolean;
  minDataRowNo: number;
  workbookName?: string | undefined;
  sheetName: string;
  sourceSheetName: string;
}): ExcelCellWriteValue[] {
  const {
    rRow,
    maxCols,
    targetRowNo,
    columnMappings,
    rightToFinalRow1,
    strictRowMap,
    minDataRowNo,
    workbookName,
    sheetName,
    sourceSheetName,
  } = params;

  const sourceRowNo = rRow.sourceRowIndex + 1;
  const vals: ExcelCellWriteValue[] = Array.from({ length: maxCols }, () => null);

  const translateCellFormula = (formula: string, leftColIndex: number): ExcelCellWriteValue => {
    const translated = translateFormulaForColumnMapping(
      formula,
      columnMappings,
      sourceRowNo,
      targetRowNo,
      rightToFinalRow1,
      {
        minDataRowNo,
        sourceSheetName,
        targetSheetName: sheetName,
        strictRowMap,
      },
    );
    const cellAddress = `${colIndexToLetters(leftColIndex)}${targetRowNo}`;
    if (translated.unmappedRef) {
      const msg = `تعذر نقل المعادلة (${formula}) لأنها تشير إلى عمود غير مربوط في خريطة الأعمدة. اربط جميع الأعمدة أو عدّلها يدويًا.`;
      throw createMergeGateError(msg, [
        {
          code: "UNMAPPED_COLUMN_REF",
          severity: "error",
          workbookName,
          sheetName,
          cellAddress,
          formula,
          reason: msg,
          suggestedAction: "اربط جميع الأعمدة المرجعية في خريطة الأعمدة أو عدّل المعادلة يدويًا.",
        },
      ]);
    }
    if (translated.unmappedRowRef) {
      const msg = `تعذر نقل المعادلة (${formula}) لأنها تشير إلى صف غير موجود أو غير مربوط في المصنف المستهدف (صف ${translated.missingSourceRows.join(", ")}). تم إيقاف التصدير لمنع استخدام سعر أو بند خاطئ.`;
      throw createMergeGateError(msg, [
        {
          code: "UNMAPPED_ROW_REF",
          severity: "error",
          workbookName,
          sheetName,
          cellAddress,
          formula,
          reason: msg,
          suggestedAction: "تأكد من قبول أو ربط جميع الصفوف المرجعية التي تشير إليها المعادلة.",
        },
      ]);
    }
    return { formula: translated.formula };
  };

  if (columnMappings && columnMappings.length > 0) {
    for (const mapping of columnMappings) {
      if (mapping.leftColIndex === null || mapping.rightColIndex === null) continue;
      if (mapping.leftColIndex < 0 || mapping.leftColIndex >= maxCols) continue;
      const cell = rRow.cells[mapping.rightColIndex];
      if (!cell) continue;
      if (cell.formula) {
        vals[mapping.leftColIndex] = translateCellFormula(cell.formula, mapping.leftColIndex);
      } else {
        vals[mapping.leftColIndex] = toExcelJsValue(cell.rawValue ?? cell.displayText, null);
      }
    }
    return vals;
  }

  for (let c = 0; c < maxCols; c += 1) {
    const cell = rRow.cells[c];
    if (!cell) {
      vals[c] = null;
    } else if (cell.formula) {
      vals[c] = translateCellFormula(cell.formula, c);
    } else {
      vals[c] = toExcelJsValue(cell.rawValue ?? cell.displayText, null);
    }
  }
  return vals;
}

interface SnapshotFormula {
  row1: number;
  col1: number;
  formula: string;
}

function snapshotWorksheetFormulas(ws: Worksheet): SnapshotFormula[] {
  const result: SnapshotFormula[] = [];
  ws.eachRow((row, rowNumber) => {
    row.eachCell((cell, colNumber) => {
      const val = cell.value;
      if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
        result.push({
          row1: Number(rowNumber),
          col1: Number(colNumber),
          formula: val.formula,
        });
      }
    });
  });
  return result;
}

async function applyTwoPhaseMergeToWorkbook(params: {
  workbook: Workbook;
  ws: Worksheet;
  baseSheet: CanonicalSheet;
  targetSheet: CanonicalSheet;
  plan: MergePlanResult;
  options?: BuildMergedXlsxOptions | undefined;
}): Promise<ArrayBuffer> {
  const { workbook, ws, baseSheet, targetSheet, plan, options } = params;
  const workbookName =
    options?.sourceWorkbookFileName ?? options?.expectedWorkbookFileName ?? plan.workbookName;
  const startDataRow = (baseSheet.headerRowIndex ?? 0) + 2;
  const maxCols = Math.max(baseSheet.colCount, ws.columnCount || 1);
  const deletedLeftRows1 = new Set<number>(plan.deletes);
  const uniqueAdds = plan.addedRowIndices;

  // Detect candidate Total rows on the actual worksheet below data
  const itemCodeCol0 =
    options?.columnMappings?.find((m) => m.canonicalRole === "item_code")?.leftColIndex ??
    baseSheet.originColIndex ??
    0;
  const candidateTotalRows = findCandidateTotalRowsOnWorksheet(
    ws,
    startDataRow,
    maxCols,
    deletedLeftRows1,
    itemCodeCol0 + 1,
  );

  let insertBeforeOriginalRow1: number | null = options?.insertBeforeRowNo ?? null;
  if (uniqueAdds.length > 0 && insertBeforeOriginalRow1 === null) {
    if (candidateTotalRows.length > 1) {
      const alreadyHasAmbiguous = plan.diagnostics.some(
        (d) => d.code === "AMBIGUOUS_INSERT_POSITION",
      );
      if (!alreadyHasAmbiguous) {
        const diag: MergeDiagnostic = {
          code: "AMBIGUOUS_INSERT_POSITION",
          severity: options?.strictFinancialGate ? "error" : "warning",
          workbookName,
          sheetName: ws.name,
          cellAddress: candidateTotalRows.map((r) => `Row${r}`).join(","),
          formula: null,
          reason: `تعدد صفوف الإجمالي المرشحة أسفل البيانات (${candidateTotalRows.join("، ")}) يجعل موضع إدراج الصفوف المضافة غامضًا (AMBIGUOUS_INSERT_POSITION).`,
          suggestedAction:
            "حدد صف الإجمالي المستهدف صراحة (insertBeforeRowNo) أو احذف صفوف الإجمالي الزائدة قبل الدمج.",
        };
        plan.diagnostics.push(diag);
        plan.issues.push({
          code: "AMBIGUOUS_INSERT_POSITION",
          severity: diag.severity,
          sheetName: ws.name,
          message: diag.reason,
        });
      }
      if (options?.strictFinancialGate) {
        const errDiag = plan.diagnostics.find((d) => d.code === "AMBIGUOUS_INSERT_POSITION")!;
        throw createMergeGateError(errDiag.reason, [errDiag]);
      }
    }
    insertBeforeOriginalRow1 = candidateTotalRows.length >= 1 ? candidateTotalRows[0]! : null;
  }

  // =========================================================================
  // PHASE 1: Snapshot original formulas & build complete FinalIdentityMap
  // BEFORE any formula translation or cell mutation!
  // =========================================================================
  const origMainFormulas = snapshotWorksheetFormulas(ws);
  const origOtherFormulas = new Map<string, SnapshotFormula[]>();
  for (const otherWs of workbook.worksheets) {
    if (otherWs.name !== ws.name) {
      origOtherFormulas.set(otherWs.name, snapshotWorksheetFormulas(otherWs));
    }
  }

  const maxLeftRow1 = Math.max(
    ws.rowCount,
    baseSheet.rows.reduce((m, r) => Math.max(m, r.sourceRowIndex + 1), 1),
  );
  const insertBeforePostDeleteRow1 =
    insertBeforeOriginalRow1 !== null
      ? insertBeforeOriginalRow1 -
        plan.deletes.filter((d) => d < insertBeforeOriginalRow1).length
      : null;

  const finalIdentityMap: FinalIdentityMap = buildFinalIdentityMap({
    sheetName: ws.name,
    maxLeftRow1,
    deletedLeftRows1,
    addedRightRows0: uniqueAdds,
    insertBeforePostDeleteRow1,
    rightToLeftRowMap: options?.rightToLeftRowMap,
    colCount: maxCols,
    columnMappings: options?.columnMappings,
  });

  const insertedFinalRows1 = Array.from(finalIdentityMap.insertRowByRightRow0.values()).sort(
    (a, b) => a - b,
  );
  const totalRowDelta = uniqueAdds.length - deletedLeftRows1.size;

  // Build row map used when translating RIGHT-authored formulas
  const addedOnlyRowMap = new Map<number, number>();
  for (const [rightRow0, finalRow1] of finalIdentityMap.insertRowByRightRow0.entries()) {
    addedOnlyRowMap.set(rightRow0 + 1, finalRow1);
  }
  const hasExplicitRightToLeftMap = Boolean(options?.rightToLeftRowMap);
  const effectiveRightRowMap = hasExplicitRightToLeftMap
    ? finalIdentityMap.rightToFinalRow1
    : addedOnlyRowMap.size > 0
      ? addedOnlyRowMap
      : undefined;

  // =========================================================================
  // PHASE 2: Apply structural deletes & inserts, then translate ALL formulas
  // ONCE from their original expressions using FinalIdentityMap.
  // =========================================================================

  // 2a) Structural row deletions (descending) without premature per-splice formula translation
  for (const excelRowNo of plan.deletes) {
    ws.spliceRows(excelRowNo, 1);
  }

  // 2b) Insert accepted added rows at their FinalIdentityMap coordinates
  if (uniqueAdds.length > 0) {
    const rightBySourceRow = new Map(targetSheet.rows.map((r) => [r.sourceRowIndex, r]));
    for (const srcRowIdx of uniqueAdds) {
      const rRow = rightBySourceRow.get(srcRowIdx);
      if (!rRow) continue;
      const targetRowNo = finalIdentityMap.insertRowByRightRow0.get(srcRowIdx)!;
      const vals = mapAddedRowValues({
        rRow,
        maxCols,
        targetRowNo,
        columnMappings: options?.columnMappings,
        rightToFinalRow1: effectiveRightRowMap,
        strictRowMap: hasExplicitRightToLeftMap,
        minDataRowNo: startDataRow,
        workbookName,
        sheetName: ws.name,
        sourceSheetName: targetSheet.name,
      });

      if (insertBeforePostDeleteRow1 !== null) {
        ws.spliceRows(targetRowNo, 0, vals);
      } else {
        while (ws.rowCount + 1 < targetRowNo) {
          ws.addRow([]);
        }
        ws.addRow(vals);
      }
    }
  }

  // 2c) Write `accept_right` cell edits at their FinalIdentityMap row coordinates
  const overwrittenFinalCells = new Set<string>();
  for (const edit of plan.cellEdits) {
    if (edit.leftRowIndex === null || edit.colIndex === null) continue;
    const origRow1 = edit.leftRowIndex + 1;
    const finalRow1 = finalIdentityMap.leftToFinalRow1.get(origRow1);
    if (finalRow1 === null || finalRow1 === undefined) continue;
    const col1 = edit.colIndex + 1;
    overwrittenFinalCells.add(`${finalRow1}:${col1}`);
    const cell = ws.getCell(finalRow1, col1);

    if (edit.formula) {
      const useRightMap = edit.rightRowIndex !== null || hasExplicitRightToLeftMap;
      const sourceRowNo = (edit.rightRowIndex ?? edit.leftRowIndex) + 1;
      const translated = translateFormulaForColumnMapping(
        edit.formula,
        options?.columnMappings,
        sourceRowNo,
        finalRow1,
        useRightMap ? effectiveRightRowMap : undefined,
        {
          minDataRowNo: startDataRow,
          sourceSheetName: targetSheet.name,
          targetSheetName: ws.name,
          strictRowMap: hasExplicitRightToLeftMap,
        },
      );
      const cellAddress = `${colIndexToLetters(col1 - 1)}${finalRow1}`;
      if (translated.unmappedRef) {
        const msg = `تعذر نقل المعادلة (${edit.formula}) لأنها تشير إلى عمود غير مربوط في خريطة الأعمدة.`;
        throw createMergeGateError(msg, [
          {
            code: "UNMAPPED_COLUMN_REF",
            severity: "error",
            workbookName,
            sheetName: ws.name,
            cellAddress,
            formula: edit.formula,
            reason: msg,
            suggestedAction: "اربط جميع الأعمدة المرجعية في خريطة الأعمدة أو عدّل المعادلة يدويًا.",
          },
        ]);
      }
      if (translated.unmappedRowRef) {
        const msg = `تعذر نقل المعادلة (${edit.formula}) لأنها تشير إلى صف غير مربوط في المصنف المستهدف (صف ${translated.missingSourceRows.join(", ")}).`;
        throw createMergeGateError(msg, [
          {
            code: "UNMAPPED_ROW_REF",
            severity: "error",
            workbookName,
            sheetName: ws.name,
            cellAddress,
            formula: edit.formula,
            reason: msg,
            suggestedAction: "تأكد من قبول أو ربط جميع الصفوف المرجعية التي تشير إليها المعادلة.",
          },
        ]);
      }
      cell.value = { formula: translated.formula };
    } else {
      cell.value = toExcelJsValue(edit.value, null);
    }
  }

  // 2d) Translate ALL surviving original LEFT formulas ONCE from original expressions
  for (const snap of origMainFormulas) {
    const finalRow1 = finalIdentityMap.leftToFinalRow1.get(snap.row1);
    if (finalRow1 === null || finalRow1 === undefined) continue;
    if (overwrittenFinalCells.has(`${finalRow1}:${snap.col1}`)) continue;

    const origAddr = `${colIndexToLetters(snap.col1 - 1)}${snap.row1}`;
    const tr = translateFormulaWithFinalIdentityMap(snap.formula, {
      leftToFinalRow1: finalIdentityMap.leftToFinalRow1,
      insertedFinalRows1,
      totalRowDelta,
      maxMappedRow1: maxLeftRow1,
      sameSheetName: ws.name,
    });
    if (tr.hadDeletedRef) {
      const msg = `المعادلة (${snap.formula}) في الخلية (${origAddr}) تشير مباشرة إلى الصف المحذوف. تم إيقاف التصدير لحماية المراجع.`;
      throw createMergeGateError(msg, [
        {
          code: "DELETED_ROW_REF",
          severity: "error",
          workbookName,
          sheetName: ws.name,
          cellAddress: origAddr,
          formula: snap.formula,
          reason: msg,
          suggestedAction: "حدّث المعادلة لإزالة الإشارة إلى الصف المحذوف أو ألغِ حذف الصف المرجعي.",
        },
      ]);
    }
    if (tr.formula !== snap.formula) {
      ws.getCell(finalRow1, snap.col1).value = { formula: tr.formula };
    }
  }

  // 2e) Translate ALL cross-sheet references on ALL other worksheets ONCE from original expressions
  for (const otherWs of workbook.worksheets) {
    if (otherWs.name === ws.name) continue;
    const snaps = origOtherFormulas.get(otherWs.name) ?? [];
    for (const snap of snaps) {
      const origAddr = `${colIndexToLetters(snap.col1 - 1)}${snap.row1}`;
      const tr = translateFormulaWithFinalIdentityMap(snap.formula, {
        leftToFinalRow1: finalIdentityMap.leftToFinalRow1,
        insertedFinalRows1,
        totalRowDelta,
        maxMappedRow1: maxLeftRow1,
        targetSheetName: ws.name,
      });
      if (tr.hadDeletedRef) {
        const msg = `المعادلة (${snap.formula}) في ورقة "${otherWs.name}" خلية (${origAddr}) تشير إلى الصف المحذوف في "${ws.name}". تم إيقاف التصدير.`;
        throw createMergeGateError(msg, [
          {
            code: "DELETED_ROW_REF",
            severity: "error",
            workbookName,
            sheetName: otherWs.name,
            cellAddress: origAddr,
            formula: snap.formula,
            reason: msg,
            suggestedAction: `حدّث المرجع إلى "${ws.name}" في الخلية (${origAddr}) قبل التصدير.`,
          },
        ]);
      }
      if (tr.formula !== snap.formula) {
        otherWs.getCell(snap.row1, snap.col1).value = { formula: tr.formula };
      }
    }
  }

  // =========================================================================
  // PHASE 3: Recalculate ALL worksheets & enforce MergeSafetyGate
  // =========================================================================
  const resolvedBySheet = new Map<string, Map<string, number | null>>();
  const resolveSheet = (name: string) =>
    workbook.worksheets.find((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase());

  const reportsBySheet = new Map<string, RecalculationReport & { sheetName: string }>();
  const orderedSheets = [ws, ...workbook.worksheets.filter((s) => s.name !== ws.name)];

  for (const sheet of orderedSheets) {
    const rep = recalculateWorksheetWithGraph(sheet, {
      sheetName: sheet.name,
      resolveSheet,
      resolvedBySheet,
    });
    reportsBySheet.set(sheet.name, { ...rep, sheetName: sheet.name });
  }

  // Optional second pass when a sheet had cross-sheet unresolved refs that a later sheet just computed
  if (orderedSheets.length > 1) {
    for (const sheet of orderedSheets) {
      const prev = reportsBySheet.get(sheet.name)!;
      if (prev.unresolvedCells.length > 0) {
        const rep = recalculateWorksheetWithGraph(sheet, {
          sheetName: sheet.name,
          resolveSheet,
          resolvedBySheet,
        });
        reportsBySheet.set(sheet.name, { ...rep, sheetName: sheet.name });
      }
    }
  }

  const recalcReports = orderedSheets.map((s) => reportsBySheet.get(s.name)!);

  if (options?.strictFinancialGate) {
    const gate = evaluateMergeSafetyGate(plan, recalcReports, options);
    if (!gate.safeToExportFinancialWorkbook) {
      throw createMergeGateError(
        gate.diagnostics.map((d) => d.reason).join(" | "),
        gate.diagnostics,
      );
    }
  } else {
    // Backward-compatible default: throw on circular references on ANY worksheet,
    // while keeping unresolvedCells with stripped cached results (`undefined`).
    const circularDiagnostics: MergeDiagnostic[] = [];
    for (const rep of recalcReports) {
      for (const addr of rep.circularCells) {
        circularDiagnostics.push({
          code: "CIRCULAR_FORMULA",
          severity: "error",
          workbookName,
          sheetName: rep.sheetName,
          cellAddress: addr,
          formula: rep.cellFormulas?.[addr] ?? null,
          reason: `تم اكتشاف مرجع دائري في المعادلات (${addr}) بورقة "${rep.sheetName}".`,
          suggestedAction: "اكسر المرجع الدائري بين المعادلات قبل التصدير.",
        });
      }
    }
    if (circularDiagnostics.length > 0) {
      const cellsText = circularDiagnostics.map((d) => d.cellAddress).join(", ");
      throw createMergeGateError(
        `تم اكتشاف مرجع دائري في المعادلات (${cellsText}). تم إيقاف التصدير لحماية سلامة الحسابات المالية.`,
        circularDiagnostics,
      );
    }
  }

  workbook.calcProperties.fullCalcOnLoad = true;

  const out = await workbook.xlsx.writeBuffer();
  return out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).slice().buffer;
}

/**
 * Generates a brand-new merged XLSX ArrayBuffer using ExcelJS without ever mutating
 * the original workbooks.
 *
 * V3.2.3 R2 Guarantees:
 * - Two-phase merge: builds complete `FinalIdentityMap` BEFORE translating or writing any formula.
 * - Supports forward references from surviving LEFT rows to newly added RIGHT rows,
 *   interdependent added rows, prior row deletions, and column reordering.
 * - Preserves exact `$` absolute/mixed anchors and detects deleted row references (`#REF!`)
 *   with structured `MergeDiagnostic[]`.
 * - Detects ambiguous Total-row insertion positions (`AMBIGUOUS_INSERT_POSITION`).
 * - Recalculates ALL worksheets with `recalculateWorksheetWithGraph`.
 * - Backward-compatible default (`strictFinancialGate !== true`) preserves V3.1 cache-stripping
 *   on `unresolvedCells`, while `strictFinancialGate: true` enforces `evaluateMergeSafetyGate`.
 */
export async function buildMergedXlsxBuffer(
  baseSheet: CanonicalSheet,
  targetSheet: CanonicalSheet,
  state: ChangeSetState,
  options?: BuildMergedXlsxOptions,
): Promise<ArrayBuffer> {
  // M1/M2 Pre-flight merge plan validation (identity, SHA-256, conflicts, sheet, edit-deleted-row)
  const plan = buildMergePlan(baseSheet, state, options);
  if (!plan.valid) {
    throw createMergeGateError(
      plan.issues.map((i) => i.message).join(" | "),
      plan.diagnostics,
    );
  }

  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();

  // Lossless path: load entire original workbook buffer
  if (options?.originalWorkbookBuffer) {
    await workbook.xlsx.load(options.originalWorkbookBuffer);
    const ws = workbook.getWorksheet(baseSheet.name);
    if (!ws) {
      const msg = `تعذر العثور على ورقة العمل "${baseSheet.name}" داخل المصنف الأصلي. تم إيقاف التصدير لمنع تعديل ورقة خاطئة.`;
      throw createMergeGateError(msg, [
        {
          code: "SHEET_MISMATCH",
          severity: "error",
          workbookName:
            options.sourceWorkbookFileName ?? options.expectedWorkbookFileName ?? undefined,
          sheetName: baseSheet.name,
          cellAddress: null,
          formula: null,
          reason: msg,
          suggestedAction: "تأكد من مطابقة اسم الورقة المستهدفة مع المصنف الأصلي.",
        },
      ]);
    }

    return applyTwoPhaseMergeToWorkbook({
      workbook,
      ws,
      baseSheet,
      targetSheet,
      plan,
      options,
    });
  }

  // Fallback path (pasted/synthetic workbooks without raw XLSX bytes):
  // Materialize into an ExcelJS worksheet preserving original row indices, then run the exact
  // same two-phase merge, FinalIdentityMap translation, and MergeSafetyGate!
  const ws = workbook.addWorksheet(baseSheet.name || "Merged");
  const maxCols = Math.max(baseSheet.colCount, 1);

  if (baseSheet.headers.length > 0) {
    const headerRow1 = (baseSheet.headerRowIndex ?? 0) + 1;
    const hRow = ws.getRow(headerRow1);
    baseSheet.headers.forEach((h, cIdx) => {
      hRow.getCell(cIdx + 1).value = h;
    });
  }

  for (const row of baseSheet.rows) {
    const row1 = row.sourceRowIndex + 1;
    const xRow = ws.getRow(row1);
    for (let c = 0; c < maxCols; c += 1) {
      const cell = row.cells[c];
      if (!cell) continue;
      xRow.getCell(c + 1).value = toExcelJsValue(
        cell.rawValue ?? cell.displayText,
        cell.formula,
      );
    }
  }

  return applyTwoPhaseMergeToWorkbook({
    workbook,
    ws,
    baseSheet,
    targetSheet,
    plan,
    options,
  });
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
