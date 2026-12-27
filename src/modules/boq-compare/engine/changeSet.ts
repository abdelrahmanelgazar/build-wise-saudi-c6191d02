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
  /** Original 0-based Excel column index. */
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

/**
 * Generates a brand-new merged XLSX ArrayBuffer using ExcelJS without ever mutating
 * the original workbooks.
 *
 * P0 Fixes (V3.1):
 * - Maps `sourceRowIndex` via an explicit Map (never indexes `mergedRows[sourceRowIndex]` blindly!).
 * - When `originalWorkbookBuffer` is supplied, loads the FULL original workbook (preserving ALL
 *   worksheets, header rows, styles, borders, merged cells, defined names, and print settings)
 *   and patches only the targeted cells/rows.
 * - Supports `delete_row` actions (applied in descending row order so coordinates stay accurate).
 * - Blocks export when unresolved conflict diff IDs exist (unless caller explicitly overrides).
 */
export async function buildMergedXlsxBuffer(
  baseSheet: CanonicalSheet,
  targetSheet: CanonicalSheet,
  state: ChangeSetState,
  options?: {
    originalWorkbookBuffer?: ArrayBuffer | null;
    unresolvedConflictIds?: string[];
  },
): Promise<ArrayBuffer> {
  const unresolvedConflicts = (options?.unresolvedConflictIds ?? []).filter(
    (id) => !Object.prototype.hasOwnProperty.call(state.decisions, id),
  );
  if (unresolvedConflicts.length > 0) {
    throw new Error(
      `لا يمكن تصدير المصنف المدمج لوجود (${unresolvedConflicts.length}) تعارضات غير محسومة. احسم التعارضات أولاً.`,
    );
  }

  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();

  // Lossless path: load entire original workbook buffer so all sheets, headers & formatting survive
  if (options?.originalWorkbookBuffer) {
    await workbook.xlsx.load(options.originalWorkbookBuffer);
    const ws = workbook.getWorksheet(baseSheet.name) ?? workbook.worksheets[0];
    if (!ws) {
      throw new Error(`تعذر العثور على ورقة العمل "${baseSheet.name}" داخل المصنف الأصلي.`);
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
        // Exact 1-based Excel cell coordinate from preserved sourceRowIndex
        const cell = ws.getCell(decision.leftRowIndex + 1, decision.colIndex + 1);
        cell.value = toExcelJsValue(decision.value, decision.formula);
      } else if (decision.leftRowIndex === null && decision.rightRowIndex !== null) {
        rowsToAdd.push(decision.rightRowIndex);
      }
    }

    // Apply row deletions in descending order so earlier indices never shift
    const sortedDeletes = Array.from(rowDeletes).sort((a, b) => b - a);
    for (const excelRowNo of sortedDeletes) {
      ws.spliceRows(excelRowNo, 1);
    }

    // Append accepted added rows from targetSheet (deduplicated)
    const uniqueAdds = Array.from(new Set(rowsToAdd)).sort((a, b) => a - b);
    const rightBySourceRow = new Map(targetSheet.rows.map((r) => [r.sourceRowIndex, r]));
    const maxCols = Math.max(baseSheet.colCount, targetSheet.colCount);
    for (const srcRowIdx of uniqueAdds) {
      const rRow = rightBySourceRow.get(srcRowIdx);
      if (!rRow) continue;
      const vals: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }> = [];
      for (let c = 0; c < maxCols; c += 1) {
        const cell = rRow.cells[c];
        vals.push(cell ? toExcelJsValue(cell.rawValue ?? cell.displayText, cell.formula) : "");
      }
      ws.addRow(vals);
    }

    const out = await workbook.xlsx.writeBuffer();
    return out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).slice().buffer;
  }

  // Fallback path (e.g. pasted/synthetic workbooks without raw XLSX bytes):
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
        mergedRows.push({ sourceRowIndex: rRow.sourceRowIndex, values, deleted: false });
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
