/**
 * Merge Plan Validator & Pre-Flight Contract (M1 — P0):
 * Separates merge validation & planning from XLSX file writing.
 * - Rejects modifying a row that is also marked `delete_row`.
 * - Rejects conflicting decisions targeting the exact same cell.
 * - Verifies workbook identity (fileName + SHA-256) and sheet identity before any write.
 * - Returns structured diagnostics so the UI can explain WHY an export is blocked.
 */

import type { CanonicalSheet } from "../types/canonical";
import type { ChangeSetState, MergeDecisionEntry } from "./changeSet";

export interface MergePlanIssue {
  code:
    | "IDENTITY_MISMATCH"
    | "SHA256_MISMATCH"
    | "SHEET_MISMATCH"
    | "UNRESOLVED_CONFLICT"
    | "EDIT_DELETED_ROW"
    | "CONFLICTING_CELL_DECISIONS";
  severity: "error" | "warning";
  message: string;
  diffId?: string;
  sheetName?: string;
  rowIndex?: number | null;
  colIndex?: number | null;
}

export interface MergePlanResult {
  valid: boolean;
  issues: MergePlanIssue[];
  deletes: number[]; // 1-based Excel row numbers, sorted descending
  cellEdits: MergeDecisionEntry[];
  addedRowIndices: number[]; // 0-based right sourceRowIndex values, sorted ascending
}

export function buildMergePlan(
  baseSheet: CanonicalSheet,
  state: ChangeSetState,
  options?: {
    expectedWorkbookFileName?: string | null;
    sourceWorkbookFileName?: string | null;
    expectedWorkbookSha256?: string | null;
    sourceWorkbookSha256?: string | null;
    unresolvedConflictIds?: string[];
  },
): MergePlanResult {
  const issues: MergePlanIssue[] = [];

  if (
    options?.expectedWorkbookFileName &&
    options?.sourceWorkbookFileName &&
    options.expectedWorkbookFileName !== options.sourceWorkbookFileName
  ) {
    issues.push({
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
    issues.push({
      code: "SHA256_MISMATCH",
      severity: "error",
      message: `بصمة محتوى المصنف الأصلي (SHA-256) تغيرت أو لا تطابق مصدر قرارات الدمج. تم إيقاف التصدير لحماية البيانات.`,
    });
  }

  for (const conflictId of options?.unresolvedConflictIds ?? []) {
    if (!Object.prototype.hasOwnProperty.call(state.decisions, conflictId)) {
      issues.push({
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
      issues.push({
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
        issues.push({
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
      issues.push({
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

  const hasError = issues.some((i) => i.severity === "error");
  return {
    valid: !hasError,
    issues,
    deletes: Array.from(deletes1).sort((a, b) => b - a),
    cellEdits,
    addedRowIndices: Array.from(addedRowIndices).sort((a, b) => a - b),
  };
}
