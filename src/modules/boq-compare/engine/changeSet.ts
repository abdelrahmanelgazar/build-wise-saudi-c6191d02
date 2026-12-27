import type { CanonicalSheet } from "../types/canonical";

export type MergeDecisionAction = "accept_right" | "keep_left" | "reject";

export interface MergeDecisionEntry {
  diffId: string;
  action: MergeDecisionAction;
  sheetName: string;
  leftRowIndex: number | null;
  rightRowIndex: number | null;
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

/**
 * Generates a brand-new merged XLSX ArrayBuffer using ExcelJS without ever mutating
 * the original left/right CanonicalSheet objects.
 */
export async function buildMergedXlsxBuffer(
  baseSheet: CanonicalSheet,
  targetSheet: CanonicalSheet,
  state: ChangeSetState,
): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet(baseSheet.name || "Merged");

  // Clone rows from baseSheet (immutable copy)
  const mergedRows: Array<Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }>> =
    baseSheet.rows.map((row) => {
      const arr: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }> = [];
      for (let c = 0; c < Math.max(baseSheet.colCount, targetSheet.colCount); c += 1) {
        const cell = row.cells[c];
        if (!cell) {
          arr.push("");
        } else if (cell.formula) {
          arr.push({
            formula: cell.formula.replace(/^=/, ""),
            ...(cell.rawValue !== null ? { result: cell.rawValue } : {}),
          });
        } else {
          arr.push(cell.rawValue ?? cell.displayText);
        }
      }
      return arr;
    });

  // Apply accepted right-side decisions onto the draft clone
  for (const decision of Object.values(state.decisions)) {
    if (decision.action !== "accept_right") continue;
    if (decision.leftRowIndex !== null && decision.colIndex !== null) {
      const targetRow = mergedRows[decision.leftRowIndex];
      if (targetRow) {
        targetRow[decision.colIndex] = decision.formula
          ? {
              formula: decision.formula.replace(/^=/, ""),
              ...(decision.value !== null ? { result: decision.value } : {}),
            }
          : decision.value;
      }
    } else if (decision.leftRowIndex === null && decision.rightRowIndex !== null) {
      // Added row transferred from right sheet
      const rRow = targetSheet.rows.find((r) => r.sourceRowIndex === decision.rightRowIndex);
      if (rRow) {
        const arr: Array<string | number | boolean | null | { formula: string; result?: string | number | boolean }> = [];
        for (let c = 0; c < Math.max(baseSheet.colCount, targetSheet.colCount); c += 1) {
          const cell = rRow.cells[c];
          if (!cell) arr.push("");
          else if (cell.formula) {
            arr.push({
              formula: cell.formula.replace(/^=/, ""),
              ...(cell.rawValue !== null ? { result: cell.rawValue } : {}),
            });
          } else {
            arr.push(cell.rawValue ?? cell.displayText);
          }
        }
        mergedRows.push(arr);
      }
    }
  }

  for (const rowVals of mergedRows) {
    ws.addRow(rowVals);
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
