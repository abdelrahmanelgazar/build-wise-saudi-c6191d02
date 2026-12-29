/**
 * Dedicated Web Worker for non-blocking local workbook diffing (3,000–20,000 rows).
 * Supports 2-workbook `compare`, multi-workbook `align_multi` with sessionId/generation
 * supersession, progress events, and SOFT_ROW_WARNING_LIMIT / HARD_ROW_TARGET_LIMIT /
 * MAX_SESSION_CELL_BUDGET diagnostics without silent truncation.
 */

import { runCompareEngine } from "../engine/diffEngine";
import {
  buildMultiWorkbookAlignment,
  type MultiWorkbookAlignment,
  type MultiWorkbookPaneConfig,
} from "../engine/multiWorkbookAlignment";
import {
  HARD_ROW_TARGET_LIMIT,
  MAX_SESSION_CELL_BUDGET,
  SOFT_ROW_WARNING_LIMIT,
  type CanonicalRow,
  type CanonicalWorkbook,
} from "../types/canonical";
import type { CompareConfig } from "../types/config";
import type { CompareResult } from "../types/diff";

export type CompareWorkerRequest =
  | {
      type: "compare";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
      leftWorkbook: CanonicalWorkbook;
      rightWorkbook: CanonicalWorkbook;
      config: CompareConfig;
    }
  | {
      type: "align_multi";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
      panes: MultiWorkbookPaneConfig[];
      referencePaneIdx?: number | undefined;
    }
  | {
      type: "cancel";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
    };

export type CompareWorkerResponse =
  | {
      type: "progress";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
      pct: number;
    }
  | {
      type: "done";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
      result: CompareResult;
    }
  | {
      type: "multi_done";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
      alignment: MultiWorkbookAlignment;
      warnings: string[];
    }
  | {
      type: "error";
      jobId: string;
      sessionId?: string | undefined;
      generation?: number | undefined;
      error: string;
      code?: "BUDGET_EXCEEDED" | "EXECUTION_ERROR" | undefined;
    };

let activeJobId: string | null = null;
let activeSessionId: string | undefined;
let activeGeneration: number | undefined;

function isSuperseded(jobId: string, sessionId?: string, generation?: number): boolean {
  if (activeJobId !== jobId) return true;
  if (sessionId !== undefined && activeSessionId !== sessionId) return true;
  if (generation !== undefined && activeGeneration !== generation) return true;
  return false;
}

export function evaluateMultiPaneBudget(panes: MultiWorkbookPaneConfig[]): {
  ok: boolean;
  totalCells: number;
  maxRows: number;
  warnings: string[];
  error?: string;
} {
  let totalCells = 0;
  let maxRows = 0;
  const warnings: string[] = [];

  for (const pane of panes) {
    const sh =
      pane.workbook.sheets.find((s) => s.name === pane.sheetName) ?? pane.workbook.sheets[0];
    if (!sh) continue;
    const rows = sh.rowCount || sh.rows.length;
    const cols = Math.max(1, sh.colCount || sh.headers.length);
    totalCells += rows * cols;
    if (rows > maxRows) maxRows = rows;
    if (rows >= SOFT_ROW_WARNING_LIMIT) {
      warnings.push(
        `تنبيه: الورقة «${sh.name}» في «${pane.workbook.fileName}» تحتوي على ${rows.toLocaleString()} صفاً (>= ${SOFT_ROW_WARNING_LIMIT.toLocaleString()}).`,
      );
    }
  }

  if (maxRows > HARD_ROW_TARGET_LIMIT) {
    return {
      ok: false,
      totalCells,
      maxRows,
      warnings,
      error: `تجاوز عدد الصفوف (${maxRows.toLocaleString()}) الحد الأقصى المستهدف (${HARD_ROW_TARGET_LIMIT.toLocaleString()} صف) — تم إيقاف التشغيل دون اقتطاع صامت.`,
    };
  }

  if (totalCells > MAX_SESSION_CELL_BUDGET) {
    return {
      ok: false,
      totalCells,
      maxRows,
      warnings,
      error: `تجاوز إجمالي الخلايا (${totalCells.toLocaleString()}) ميزانية الجلسة (${MAX_SESSION_CELL_BUDGET.toLocaleString()} خلية) — تم إيقاف التشغيل دون اقتطاع صامت.`,
    };
  }

  return { ok: true, totalCells, maxRows, warnings };
}

export function handleCompareWorkerMessage(
  msg: CompareWorkerRequest,
  emit: (payload: CompareWorkerResponse) => void,
): void {
  if (msg.type === "cancel") {
    if (activeJobId === msg.jobId) activeJobId = null;
    return;
  }

  activeJobId = msg.jobId;
  activeSessionId = msg.sessionId;
  activeGeneration = msg.generation;

  if (msg.type === "compare" && msg.leftWorkbook && msg.rightWorkbook && msg.config) {
    try {
      const result = runCompareEngine({
        leftWorkbook: msg.leftWorkbook,
        rightWorkbook: msg.rightWorkbook,
        config: msg.config,
        jobId: msg.jobId,
      });
      if (isSuperseded(msg.jobId, msg.sessionId, msg.generation)) return;
      emit({
        type: "done",
        jobId: msg.jobId,
        sessionId: msg.sessionId,
        generation: msg.generation,
        result,
      });
    } catch (err: unknown) {
      if (isSuperseded(msg.jobId, msg.sessionId, msg.generation)) return;
      const message = err instanceof Error ? err.message : "فشل تنفيذ المقارنة";
      emit({
        type: "error",
        jobId: msg.jobId,
        sessionId: msg.sessionId,
        generation: msg.generation,
        error: message,
        code: "EXECUTION_ERROR",
      });
    }
    return;
  }

  if (msg.type === "align_multi") {
    try {
      const budget = evaluateMultiPaneBudget(msg.panes);
      if (!budget.ok) {
        if (isSuperseded(msg.jobId, msg.sessionId, msg.generation)) return;
        emit({
          type: "error",
          jobId: msg.jobId,
          sessionId: msg.sessionId,
          generation: msg.generation,
          error: budget.error ?? "تجاوز حدود الجلسة",
          code: "BUDGET_EXCEEDED",
        });
        return;
      }

      emit({
        type: "progress",
        jobId: msg.jobId,
        sessionId: msg.sessionId,
        generation: msg.generation,
        pct: 15,
      });

      const alignment = buildMultiWorkbookAlignment(msg.panes, msg.referencePaneIdx ?? 0);
      if (isSuperseded(msg.jobId, msg.sessionId, msg.generation)) return;

      // Dehydrate CanonicalRow/CanonicalCell objects before structuredClone postMessage
      // so main thread hydrates rowsByPane in O(1) via rowIndicesByPane without cloning ~480k cells.
      const rowToIdxMaps = msg.panes.map((pane) => {
        const sh =
          pane.workbook.sheets.find((s) => s.name === pane.sheetName) ?? pane.workbook.sheets[0];
        const map = new Map<CanonicalRow, number>();
        if (sh) {
          for (let idx = 0; idx < sh.rows.length; idx += 1) {
            map.set(sh.rows[idx]!, idx);
          }
        }
        return map;
      });
      const paneCount = msg.panes.length;
      for (let i = 0; i < alignment.slots.length; i += 1) {
        const slot = alignment.slots[i]!;
        const indices: Array<number | null> = new Array(paneCount);
        for (let p = 0; p < paneCount; p += 1) {
          const row = slot.rowsByPane[p];
          indices[p] = row ? (rowToIdxMaps[p]!.get(row) ?? null) : null;
        }
        slot.rowIndicesByPane = indices;
        slot.rowsByPane = [];
      }

      emit({
        type: "progress",
        jobId: msg.jobId,
        sessionId: msg.sessionId,
        generation: msg.generation,
        pct: 100,
      });

      const warnings = [...budget.warnings, ...alignment.warnings];
      emit({
        type: "multi_done",
        jobId: msg.jobId,
        sessionId: msg.sessionId,
        generation: msg.generation,
        alignment,
        warnings,
      });
    } catch (err: unknown) {
      if (isSuperseded(msg.jobId, msg.sessionId, msg.generation)) return;
      const message = err instanceof Error ? err.message : "فشل محاذاة المصنفات المتعددة";
      emit({
        type: "error",
        jobId: msg.jobId,
        sessionId: msg.sessionId,
        generation: msg.generation,
        error: message,
        code: "EXECUTION_ERROR",
      });
    }
  }
}

if (typeof self !== "undefined" && typeof (self as unknown as { postMessage?: unknown }).postMessage === "function") {
  self.onmessage = (event: MessageEvent<CompareWorkerRequest>) => {
    handleCompareWorkerMessage(event.data, (payload) => {
      (self as unknown as { postMessage: (p: CompareWorkerResponse) => void }).postMessage(payload);
    });
  };
}
