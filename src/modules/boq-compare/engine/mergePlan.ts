/**
 * Merge Plan Validator, FinalIdentityMap Builder & MergeSafetyGate (M1/M2 — P0):
 * Separates merge validation, identity mapping & safety gating from XLSX file writing.
 * - Rejects modifying a row that is also marked `delete_row`.
 * - Rejects conflicting decisions targeting the exact same cell.
 * - Verifies workbook identity (fileName + SHA-256) and sheet identity before any write.
 * - Detects candidate Total rows (`SUM(...)` or empty item code + Total keyword) and emits
 *   `AMBIGUOUS_INSERT_POSITION` when > 1 candidate Total row exists below data without explicit target.
 * - Builds complete `FinalIdentityMap` BEFORE any formula translation or cell write.
 * - Evaluates `MergeSafetyGate` with structured `MergeDiagnostic[]`.
 */

import type { CanonicalSheet } from "../types/canonical";
import type { ColumnMappingEntry } from "../types/config";
import type {
  BuildMergedXlsxOptions,
  FinalIdentityMap,
  MergeDiagnostic,
  MergeDiagnosticCode,
  MergeSafetyGate,
} from "../types/merge";
import type { ChangeSetState, MergeDecisionEntry } from "./changeSet";
import type { RecalculationReport } from "./formulaDependencyGraph";

export const TOTAL_ROW_PATTERN =
  /^(?:total|grand\s*total|sub\s*total|subtotal|sum|الإجمالي|الاجمالي|المجموع|مجموع\s*كلي|إجمالي\s*عام|اجمالي\s*عام)\b/i;

export interface MergePlanIssue {
  code:
    | "IDENTITY_MISMATCH"
    | "SHA256_MISMATCH"
    | "SHEET_MISMATCH"
    | "UNRESOLVED_CONFLICT"
    | "EDIT_DELETED_ROW"
    | "CONFLICTING_CELL_DECISIONS"
    | "AMBIGUOUS_INSERT_POSITION";
  severity: "error" | "warning";
  message: string;
  diffId?: string | undefined;
  sheetName?: string | undefined;
  rowIndex?: number | null | undefined;
  colIndex?: number | null | undefined;
}

export interface MergePlanResult {
  valid: boolean;
  sheetName: string;
  workbookName?: string | undefined;
  issues: MergePlanIssue[];
  diagnostics: MergeDiagnostic[];
  deletes: number[]; // 1-based Excel row numbers, sorted descending
  cellEdits: MergeDecisionEntry[];
  addedRowIndices: number[]; // 0-based right sourceRowIndex values, sorted ascending
  candidateTotalRows: number[]; // 1-based Excel row numbers below data
  insertBeforeRowNo: number | null; // 1-based original LEFT row number before which adds insert
}

export interface MergeGateError extends Error {
  diagnostics: MergeDiagnostic[];
}

export function createMergeGateError(
  message: string,
  diagnostics: MergeDiagnostic[],
): MergeGateError {
  const err = new Error(message) as MergeGateError;
  err.diagnostics = diagnostics;
  return err;
}

function defaultSuggestedAction(code: MergeDiagnosticCode): string {
  switch (code) {
    case "IDENTITY_MISMATCH":
    case "SHA256_MISMATCH":
      return "أعد تحميل المصنف الأصلي وأعد تشغيل المقارنة قبل التصدير.";
    case "SHEET_MISMATCH":
      return "تأكد من مطابقة اسم الورقة المستهدفة وأعد المقارنة.";
    case "UNRESOLVED_CONFLICT":
      return "احسم جميع التعارضات المفتوحة قبل تصدير المصنف المدمج.";
    case "EDIT_DELETED_ROW":
      return "ألغِ تعديل الخلية أو ألغِ قرار حذف الصف نفسه.";
    case "CONFLICTING_CELL_DECISIONS":
      return "احتفظ بقرار واحد فقط لكل خلية مستهدفة.";
    case "AMBIGUOUS_INSERT_POSITION":
      return "حدد صف الإجمالي المستهدف صراحة (insertBeforeRowNo) أو احذف صفوف الإجمالي الزائدة قبل الدمج.";
    case "UNMAPPED_COLUMN_REF":
      return "اربط جميع الأعمدة المرجعية في خريطة الأعمدة أو عدّل المعادلة يدويًا.";
    case "UNMAPPED_ROW_REF":
      return "تأكد من قبول أو ربط جميع الصفوف المرجعية التي تشير إليها المعادلة.";
    case "DELETED_ROW_REF":
      return "حدّث المعادلة لإزالة الإشارة إلى الصف المحذوف قبل التصدير.";
    case "CIRCULAR_FORMULA":
      return "اكسر المرجع الدائري بين المعادلات قبل تصدير المصنف المالي.";
    case "UNRESOLVED_FORMULA":
      return "استبدل الدوال غير المدعومة أو المراجع الخارجية بقيم/معادلات قابلة للحساب، أو صدّر تقرير الفروقات.";
    case "UNSAFE_MACRO_OR_SIGNATURE_STRIP":
      return "استخدم تقرير الفروقات لتجنب فقدان وحدات الماكرو (VBA) أو التوقيع الرقمي في ملف XLSX.";
    case "SPEC_CHANGE_UNREVIEWED":
      return "راجع واعتمد تغييرات المواصفات والسعر (spec_changed) قبل التصدير المالي.";
  }
}

export function isCandidateTotalRowCells(
  cells: Array<{ colIndex: number; rawValue: unknown; formula?: string | null }>,
  itemCodeColIndex: number,
): { isCandidate: boolean; isNonEmptyDataRow: boolean } {
  let hasSumFormula = false;
  let hasTotalKeyword = false;
  let hasAnyContent = false;
  let itemCodeValue: unknown = null;

  for (const cell of cells) {
    if (cell.formula && /\bSUM\s*\(/i.test(cell.formula)) {
      hasSumFormula = true;
    }
    if (cell.rawValue !== null && cell.rawValue !== undefined && String(cell.rawValue).trim() !== "") {
      hasAnyContent = true;
    }
    if (cell.colIndex === itemCodeColIndex) {
      itemCodeValue = cell.rawValue;
    }
    if (typeof cell.rawValue === "string" && TOTAL_ROW_PATTERN.test(cell.rawValue.trim())) {
      hasTotalKeyword = true;
    }
  }

  const itemCodeEmpty =
    itemCodeValue === null || itemCodeValue === undefined || String(itemCodeValue).trim() === "";
  const isCandidate = hasSumFormula || (itemCodeEmpty && hasTotalKeyword);
  return {
    isCandidate,
    isNonEmptyDataRow: hasAnyContent && !isCandidate,
  };
}

export function findCandidateTotalRowsInCanonicalSheet(
  baseSheet: CanonicalSheet,
  deletedRows0: Set<number>,
  itemCodeColIndex: number,
): number[] {
  const candidates: number[] = [];
  let sawDataRowBefore = false;
  const sortedRows = [...baseSheet.rows].sort((a, b) => a.sourceRowIndex - b.sourceRowIndex);

  for (const row of sortedRows) {
    if (deletedRows0.has(row.sourceRowIndex)) continue;
    const cellList = Object.values(row.cells).map((c) => ({
      colIndex: c.colIndex,
      rawValue: c.rawValue ?? (c.displayText !== "" ? c.displayText : null),
      formula: c.formula ?? null,
    }));
    const { isCandidate, isNonEmptyDataRow } = isCandidateTotalRowCells(cellList, itemCodeColIndex);
    if (isCandidate && sawDataRowBefore) {
      candidates.push(row.sourceRowIndex + 1);
    } else if (isNonEmptyDataRow) {
      sawDataRowBefore = true;
    }
  }
  return candidates;
}

export function buildMergePlan(
  baseSheet: CanonicalSheet,
  state: ChangeSetState,
  options?: {
    expectedWorkbookFileName?: string | null | undefined;
    sourceWorkbookFileName?: string | null | undefined;
    expectedWorkbookSha256?: string | null | undefined;
    sourceWorkbookSha256?: string | null | undefined;
    unresolvedConflictIds?: string[] | undefined;
    columnMappings?: ColumnMappingEntry[] | undefined;
    insertBeforeRowNo?: number | null | undefined;
    strictFinancialGate?: boolean | undefined;
  },
): MergePlanResult {
  const issues: MergePlanIssue[] = [];
  const diagnostics: MergeDiagnostic[] = [];
  const workbookName =
    options?.sourceWorkbookFileName ?? options?.expectedWorkbookFileName ?? undefined;
  const sheetName = baseSheet.name || "BOQ";

  const pushIssue = (issue: MergePlanIssue, extra?: Partial<MergeDiagnostic>) => {
    issues.push(issue);
    diagnostics.push({
      code: issue.code,
      severity: issue.severity,
      workbookName,
      sheetName: issue.sheetName ?? sheetName,
      cellAddress: extra?.cellAddress ?? null,
      formula: extra?.formula ?? null,
      reason: issue.message,
      suggestedAction: extra?.suggestedAction ?? defaultSuggestedAction(issue.code),
      diffId: issue.diffId,
      rowIndex: issue.rowIndex,
      colIndex: issue.colIndex,
    });
  };

  if (
    options?.expectedWorkbookFileName &&
    options?.sourceWorkbookFileName &&
    options.expectedWorkbookFileName !== options.sourceWorkbookFileName
  ) {
    pushIssue({
      code: "IDENTITY_MISMATCH",
      severity: "error",
      message: `عدم تطابق هوية المصنف الأصلي (${options.sourceWorkbookFileName}) مع مصدر المقارنة (${options.expectedWorkbookFileName}). أعد تحميل الملف.`,
    });
  }

  if (
    options?.expectedWorkbookSha256 &&
    options?.sourceWorkbookSha256 &&
    options.expectedWorkbookSha256 !== options.sourceWorkbookSha256
  ) {
    pushIssue({
      code: "SHA256_MISMATCH",
      severity: "error",
      message: `بصمة محتوى المصنف الأصلي (SHA-256) تغيرت أو لا تطابق مصدر قرارات الدمج. تم إيقاف التصدير لحماية البيانات.`,
    });
  }

  for (const conflictId of options?.unresolvedConflictIds ?? []) {
    if (!Object.prototype.hasOwnProperty.call(state.decisions, conflictId)) {
      pushIssue({
        code: "UNRESOLVED_CONFLICT",
        severity: "error",
        diffId: conflictId,
        message: `لا يمكن تصدير المصنف المدمج لوجود تعارضات غير محسومة: (${conflictId}). احسم جميع التعارضات قبل التصدير.`,
      });
    }
  }

  const deletedRows0 = new Set<number>();
  const deletes1 = new Set<number>();
  const cellEdits: MergeDecisionEntry[] = [];
  const addedRowIndices = new Set<number>();
  const cellTargets = new Map<string, MergeDecisionEntry>();

  for (const decision of Object.values(state.decisions)) {
    if (decision.sheetName && baseSheet.name && decision.sheetName !== baseSheet.name) {
      pushIssue({
        code: "SHEET_MISMATCH",
        severity: "error",
        diffId: decision.diffId,
        sheetName: decision.sheetName,
        message: `قرار الدمج (${decision.diffId}) مرتبط بورقة "${decision.sheetName}" بينما الورقة المستهدفة "${baseSheet.name}". أعد المقارنة قبل التصدير.`,
      });
      continue;
    }

    if (decision.action === "delete_row" && decision.leftRowIndex !== null) {
      deletedRows0.add(decision.leftRowIndex);
      deletes1.add(decision.leftRowIndex + 1);
      continue;
    }

    if (decision.action !== "accept_right") continue;

    if (decision.leftRowIndex !== null && decision.colIndex !== null) {
      const key = `${decision.leftRowIndex}:${decision.colIndex}`;
      const prev = cellTargets.get(key);
      if (prev && (prev.value !== decision.value || prev.formula !== decision.formula)) {
        pushIssue({
          code: "CONFLICTING_CELL_DECISIONS",
          severity: "error",
          diffId: decision.diffId,
          sheetName: decision.sheetName,
          rowIndex: decision.leftRowIndex,
          colIndex: decision.colIndex,
          message: `تعارض قرارَين مختلفَين على نفس الخلية (صف ${decision.leftRowIndex + 1}، عمود ${decision.colIndex + 1}).`,
        });
      }
      cellTargets.set(key, decision);
      cellEdits.push(decision);
    } else if (decision.leftRowIndex === null && decision.rightRowIndex !== null) {
      addedRowIndices.add(decision.rightRowIndex);
    }
  }

  // Prevent editing any row that is also scheduled for deletion
  for (const edit of cellEdits) {
    if (edit.leftRowIndex !== null && deletedRows0.has(edit.leftRowIndex)) {
      pushIssue({
        code: "EDIT_DELETED_ROW",
        severity: "error",
        diffId: edit.diffId,
        sheetName: edit.sheetName,
        rowIndex: edit.leftRowIndex,
        colIndex: edit.colIndex,
        message: `لا يمكن تعديل خلية داخل الصف (${edit.leftRowIndex + 1}) المقرر حذفه في نفس عملية الدمج.`,
      });
    }
  }

  const itemCodeCol =
    options?.columnMappings?.find((m) => m.canonicalRole === "item_code")?.leftColIndex ??
    baseSheet.originColIndex ??
    0;
  const candidateTotalRows = findCandidateTotalRowsInCanonicalSheet(
    baseSheet,
    deletedRows0,
    itemCodeCol,
  );

  let insertBeforeRowNo: number | null = options?.insertBeforeRowNo ?? null;
  if (addedRowIndices.size > 0 && insertBeforeRowNo === null) {
    if (candidateTotalRows.length > 1) {
      pushIssue(
        {
          code: "AMBIGUOUS_INSERT_POSITION",
          severity: options?.strictFinancialGate ? "error" : "warning",
          sheetName,
          message: `تعدد صفوف الإجمالي المرشحة أسفل البيانات (${candidateTotalRows.join("، ")}) يجعل موضع إدراج الصفوف المضافة غامضًا (AMBIGUOUS_INSERT_POSITION).`,
        },
        { cellAddress: candidateTotalRows.map((r) => `Row${r}`).join(",") },
      );
    }
    insertBeforeRowNo = candidateTotalRows.length >= 1 ? candidateTotalRows[0]! : null;
  }

  const hasError = issues.some((i) => i.severity === "error");
  return {
    valid: !hasError,
    sheetName,
    workbookName,
    issues,
    diagnostics,
    deletes: Array.from(deletes1).sort((a, b) => b - a),
    cellEdits,
    addedRowIndices: Array.from(addedRowIndices).sort((a, b) => a - b),
    candidateTotalRows,
    insertBeforeRowNo,
  };
}

export function buildFinalIdentityMap(params: {
  sheetName: string;
  maxLeftRow1: number;
  deletedLeftRows1: Set<number>;
  addedRightRows0: number[];
  insertBeforePostDeleteRow1: number | null;
  rightToLeftRowMap?: Map<number, number> | undefined;
  colCount: number;
  columnMappings?: ColumnMappingEntry[] | undefined;
}): FinalIdentityMap {
  const {
    sheetName,
    maxLeftRow1,
    deletedLeftRows1,
    addedRightRows0,
    insertBeforePostDeleteRow1,
    rightToLeftRowMap,
    colCount,
    columnMappings,
  } = params;

  const rowMap = new Map<string, number | null>();
  const colMap = new Map<string, number>();
  const rightToFinalRow1 = new Map<number, number>();
  const leftToFinalRow1 = new Map<number, number | null>();
  const insertRowByRightRow0 = new Map<number, number>();

  const postDeleteByLeft1 = new Map<number, number | null>();
  let postDelCount = 0;
  for (let r1 = 1; r1 <= maxLeftRow1; r1 += 1) {
    if (deletedLeftRows1.has(r1)) {
      postDeleteByLeft1.set(r1, null);
    } else {
      postDelCount += 1;
      postDeleteByLeft1.set(r1, postDelCount);
    }
  }

  const insertCount = addedRightRows0.length;
  for (let r1 = 1; r1 <= maxLeftRow1; r1 += 1) {
    const postDel = postDeleteByLeft1.get(r1) ?? null;
    if (postDel === null) {
      leftToFinalRow1.set(r1, null);
      rowMap.set(`left:${sheetName}:${r1 - 1}`, null);
    } else {
      const shifted =
        insertBeforePostDeleteRow1 !== null && postDel >= insertBeforePostDeleteRow1
          ? postDel + insertCount
          : postDel;
      leftToFinalRow1.set(r1, shifted);
      rowMap.set(`left:${sheetName}:${r1 - 1}`, shifted);
    }
  }

  const sortedAdds = [...addedRightRows0].sort((a, b) => a - b);
  sortedAdds.forEach((rightRow0, idx) => {
    const finalRow1 =
      insertBeforePostDeleteRow1 !== null
        ? insertBeforePostDeleteRow1 + idx
        : postDelCount + 1 + idx;
    insertRowByRightRow0.set(rightRow0, finalRow1);
    rightToFinalRow1.set(rightRow0 + 1, finalRow1);
    rowMap.set(`right:${sheetName}:${rightRow0}`, finalRow1);
  });

  if (rightToLeftRowMap) {
    for (const [rightRow1, leftRow1] of rightToLeftRowMap.entries()) {
      const finalLeft1 = leftToFinalRow1.get(leftRow1);
      if (finalLeft1 !== null && finalLeft1 !== undefined) {
        rightToFinalRow1.set(rightRow1, finalLeft1);
        rowMap.set(`right:${sheetName}:${rightRow1 - 1}`, finalLeft1);
      }
    }
  }

  for (let c = 0; c < colCount; c += 1) {
    colMap.set(`left:${sheetName}:${c}`, c + 1);
  }
  for (const m of columnMappings ?? []) {
    if (m.rightColIndex !== null && m.leftColIndex !== null) {
      colMap.set(`right:${sheetName}:${m.rightColIndex}`, m.leftColIndex + 1);
    }
  }

  return {
    rowMap,
    colMap,
    rightToFinalRow1,
    leftToFinalRow1,
    insertRowByRightRow0,
  };
}

export function evaluateMergeSafetyGate(
  plan: MergePlanResult,
  recalcReports:
    | Array<RecalculationReport & { sheetName?: string }>
    | (RecalculationReport & { sheetName?: string }),
  options?: BuildMergedXlsxOptions,
): MergeSafetyGate {
  const reports = Array.isArray(recalcReports) ? recalcReports : [recalcReports];
  const workbookName =
    options?.sourceWorkbookFileName ?? options?.expectedWorkbookFileName ?? plan.workbookName;
  const diagnostics: MergeDiagnostic[] = [];

  for (const diag of plan.diagnostics) {
    if (diag.severity === "error" || diag.code === "AMBIGUOUS_INSERT_POSITION") {
      diagnostics.push({
        ...diag,
        severity: "error",
        workbookName: diag.workbookName ?? workbookName,
      });
    }
  }

  for (const report of reports) {
    const sheetName = report.sheetName ?? plan.sheetName;
    const circSet = new Set(report.circularCells);
    for (const cellAddr of report.circularCells) {
      diagnostics.push({
        code: "CIRCULAR_FORMULA",
        severity: "error",
        workbookName,
        sheetName,
        cellAddress: cellAddr,
        formula: report.cellFormulas?.[cellAddr] ?? null,
        reason: `تم اكتشاف مرجع دائري في الخلية (${cellAddr}) بورقة "${sheetName}".`,
        suggestedAction: defaultSuggestedAction("CIRCULAR_FORMULA"),
      });
    }
    for (const cellAddr of report.unresolvedCells) {
      if (circSet.has(cellAddr)) continue;
      diagnostics.push({
        code: "UNRESOLVED_FORMULA",
        severity: "error",
        workbookName,
        sheetName,
        cellAddress: cellAddr,
        formula: report.cellFormulas?.[cellAddr] ?? null,
        reason: `تعذر التحقق من حساب المعادلة في الخلية (${cellAddr}) بورقة "${sheetName}"؛ تم إيقاف التصدير المالي لمنع إجماليات غير مكتملة.`,
        suggestedAction: defaultSuggestedAction("UNRESOLVED_FORMULA"),
      });
    }
  }

  if (options?.sourceHasVbaProject || options?.sourceHasDigitalSignature) {
    diagnostics.push({
      code: "UNSAFE_MACRO_OR_SIGNATURE_STRIP",
      severity: "error",
      workbookName,
      sheetName: plan.sheetName,
      cellAddress: null,
      formula: null,
      reason:
        "المصنف الأصلي يحتوي على وحدات ماكرو (VBA) أو توقيع رقمي سيتم فقده عند التصدير بصيغة XLSX القياسية.",
      suggestedAction: defaultSuggestedAction("UNSAFE_MACRO_OR_SIGNATURE_STRIP"),
    });
  }

  for (const diffId of options?.unreviewedSpecChangedIds ?? []) {
    diagnostics.push({
      code: "SPEC_CHANGE_UNREVIEWED",
      severity: "error",
      workbookName,
      sheetName: plan.sheetName,
      diffId,
      cellAddress: null,
      formula: null,
      reason: `يوجد تغيير في المواصفات مع السعر (${diffId}) لم تتم مراجعته واعتماده بعد.`,
      suggestedAction: defaultSuggestedAction("SPEC_CHANGE_UNREVIEWED"),
    });
  }

  return {
    safeToExportFinancialWorkbook: !diagnostics.some((d) => d.severity === "error"),
    diagnostics,
    diffReportAvailable: true,
  };
}
