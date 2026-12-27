/**
 * Multi-Workbook Alignment Engine (V3.2.1):
 * Aligns 2, 3, 4, 5+ Excel workbooks side-by-side using single or composite keys per pane.
 * - Compares EVERY aligned cell across ALL workbooks: detects value changes, formula changes
 *   (even when cached results are equal, e.g. `=C2*D2` vs `=100*10`!), and blank vs 0 vs absent.
 * - Emits an independent `MultiWorkbookDiffItem` record for EACH changed cell with its ACTUAL
 *   cell address (`C2`, NOT a hardcoded `valueCol`), display value, and formula string.
 * - ZERO truncation: every single difference is returned in `diffItems`.
 * - NEVER silently merges or drops duplicate/blank keys (flags `needsManualReview: true`).
 */

import type { CanonicalCell, CanonicalRow, CanonicalSheet, CanonicalWorkbook } from "../types/canonical";
import { tokenizeFormula } from "./formulaReferenceTranslator";

export interface MultiWorkbookPaneConfig {
  id: string;
  workbook: CanonicalWorkbook;
  sheetName: string;
  keyCols: number[];
  valueCol: number;
}

export type MultiWorkbookSlotStatus =
  | "identical"
  | "modified"
  | "added"
  | "missing"
  | "ambiguous";

export type MultiWorkbookDiffKind =
  | "value"
  | "formula"
  | "added"
  | "missing"
  | "ambiguous";

export interface MultiWorkbookSlot {
  slotIndex: number;
  keyValue: string;
  itemLabel: string;
  status: MultiWorkbookSlotStatus;
  needsManualReview: boolean;
  rowsByPane: Array<CanonicalRow | null>;
  changedCols: Set<number>;
  formulaChangedCols: Set<number>;
  paneValues: Array<number | null>;
  lowestPaneIdx: number | null;
  highestPaneIdx: number | null;
}

export interface MultiWorkbookDiffItem {
  id: string;
  slotIndex: number;
  keyValue: string;
  itemLabel: string;
  status: MultiWorkbookSlotStatus;
  kind: MultiWorkbookDiffKind;
  /** Simultaneous change flags so a cell changing value+formula appears in BOTH filters yet counts ONCE. */
  flags?: Array<"value" | "formula" | "added" | "missing" | "ambiguous">;
  colIndex: number | null;
  colLabel: string;
  formulaChanged: boolean;
  cellAddresses: Array<string | null>;
  displayValues: string[];
  formulas: Array<string | null>;
  lowestPaneIdx: number | null;
  highestPaneIdx: number | null;
}

export interface MultiWorkbookAlignment {
  slots: MultiWorkbookSlot[];
  diffItems: MultiWorkbookDiffItem[];
  paneRowToSlot: Array<Map<number, number>>;
  maxColsPerPane: number[];
  counters: {
    totalSlots: number;
    identical: number;
    modified: number;
    added: number;
    missing: number;
    ambiguous: number;
    totalDiffItems: number;
    formulaDiffs: number;
  };
  elapsedMs: number;
}

function getPaneSheet(cfg: MultiWorkbookPaneConfig): CanonicalSheet | null {
  return cfg.workbook.sheets.find((s) => s.name === cfg.sheetName) ?? cfg.workbook.sheets[0] ?? null;
}

function buildRowKey(row: CanonicalRow, keyCols: number[]): { key: string; norm: string; isBlank: boolean } {
  const cols = keyCols.length > 0 ? keyCols : [0];
  const parts = cols.map((c) => String(row.cells[c]?.rawValue ?? row.cells[c]?.displayText ?? "").trim());
  const isBlank = parts.some((p) => p.length === 0);
  // Display label uses " | ", while collision-proof internal key uses JSON.stringify tuple!
  const key = parts.join(" | ");
  const norm = JSON.stringify(parts.map((p) => p.toLowerCase()));
  return { key, norm, isBlank };
}

function parseNumericCell(row: CanonicalRow | null, colIdx: number): number | null {
  if (!row) return null;
  const raw = row.cells[colIdx]?.rawValue;
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const n = Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function normalizeFormula(cell: CanonicalCell | undefined): string {
  if (!cell?.formula) return "";
  return tokenizeFormula(cell.formula.trim())
    .map((token) => token.kind === "string" ? token.raw : token.raw.replace(/\s+/g, "").toUpperCase())
    .join("");
}

/**
 * Distinct token for value comparison so blank (""), zero (0), and absent (undefined) NEVER collide!
 */
function valueSignature(cell: CanonicalCell | undefined): string {
  if (!cell) return "__ABSENT__";
  if (cell.rawValue === null || cell.rawValue === undefined || cell.rawValue === "") return "__EMPTY__";
  if (typeof cell.rawValue === "number") return `N:${cell.rawValue}`;
  if (typeof cell.rawValue === "boolean") return `B:${cell.rawValue}`;
  return `S:${cell.rawValue.trim()}`;
}

function formatCellDisplay(cell: CanonicalCell | undefined): string {
  if (!cell) return "غائب";
  if (cell.rawValue === null || cell.rawValue === undefined || cell.rawValue === "") {
    return cell.formula ? cell.formula : "فارغ";
  }
  return cell.displayText;
}

function pickRowLabel(row: CanonicalRow | null, keyValue: string): string {
  if (!row) return keyValue || "—";
  const textCell = Object.values(row.cells).find(
    (c) => c && typeof c.rawValue === "string" && c.rawValue.trim().length > 1 && c.rawValue.trim() !== keyValue,
  );
  return textCell ? textCell.displayText.slice(0, 50) : keyValue || `Row ${row.sourceRowIndex + 1}`;
}

function colIndexToLetterLocal(idx: number): string {
  let n = idx;
  let result = "";
  do {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return result;
}

export function buildMultiWorkbookAlignment(
  panes: MultiWorkbookPaneConfig[],
  referencePaneIdx = 0,
): MultiWorkbookAlignment {
  const t0 = performance.now();
  const paneCount = panes.length;
  const paneRowToSlot: Array<Map<number, number>> = Array.from({ length: paneCount }, () => new Map());
  const sheets = panes.map((p) => getPaneSheet(p));
  const maxColsPerPane = sheets.map((sh) => sh?.colCount ?? 1);

  if (paneCount === 0) {
    return {
      slots: [],
      diffItems: [],
      paneRowToSlot,
      maxColsPerPane,
      counters: {
        totalSlots: 0,
        identical: 0,
        modified: 0,
        added: 0,
        missing: 0,
        ambiguous: 0,
        totalDiffItems: 0,
        formulaDiffs: 0,
      },
      elapsedMs: 0,
    };
  }

  const refIdx = Math.max(0, Math.min(paneCount - 1, referencePaneIdx));
  const refSheet = sheets[refIdx];

  const paneUniqueMaps: Array<Map<string, { key: string; row: CanonicalRow }>> = [];
  const paneDuplicates: Array<Set<string>> = [];
  const paneAmbiguousRows: Array<Array<{ key: string; row: CanonicalRow; isBlank: boolean }>> = [];
  const orderedUniqueKeys: string[] = [];
  const seenUniqueKeys = new Set<string>();

  for (let p = 0; p < paneCount; p += 1) {
    const cfg = panes[p]!;
    const sh = sheets[p];
    const counts = new Map<string, number>();
    const entries: Array<{ key: string; norm: string; isBlank: boolean; row: CanonicalRow }> = [];

    for (const row of sh?.rows ?? []) {
      const { key, norm, isBlank } = buildRowKey(row, cfg.keyCols);
      if (!isBlank) counts.set(norm, (counts.get(norm) ?? 0) + 1);
      entries.push({ key, norm, isBlank, row });
    }

    const dupSet = new Set<string>();
    for (const [norm, cnt] of counts.entries()) {
      if (cnt > 1) dupSet.add(norm);
    }

    const uniqueMap = new Map<string, { key: string; row: CanonicalRow }>();
    const ambigRows: Array<{ key: string; row: CanonicalRow; isBlank: boolean }> = [];

    for (const e of entries) {
      if (e.isBlank || dupSet.has(e.norm)) {
        ambigRows.push({
          key: e.isBlank ? `(فارغ — صف ${e.row.sourceRowIndex + 1})` : e.key,
          row: e.row,
          isBlank: e.isBlank,
        });
      } else {
        uniqueMap.set(e.norm, { key: e.key, row: e.row });
        if (!seenUniqueKeys.has(e.norm)) {
          seenUniqueKeys.add(e.norm);
          orderedUniqueKeys.push(e.norm);
        }
      }
    }

    paneUniqueMaps.push(uniqueMap);
    paneDuplicates.push(dupSet);
    paneAmbiguousRows.push(ambigRows);
  }

  const globalDuplicateNorms = new Set<string>();
  for (const s of paneDuplicates) for (const k of s) globalDuplicateNorms.add(k);

  const slots: MultiWorkbookSlot[] = [];
  const diffItems: MultiWorkbookDiffItem[] = [];
  const counters = {
    totalSlots: 0,
    identical: 0,
    modified: 0,
    added: 0,
    missing: 0,
    ambiguous: 0,
    totalDiffItems: 0,
    formulaDiffs: 0,
  };

  // 1) Safely aligned unique keys
  for (const norm of orderedUniqueKeys) {
    if (globalDuplicateNorms.has(norm)) continue;
    const rowsByPane: Array<CanonicalRow | null> = panes.map(
      (_, pIdx) => paneUniqueMaps[pIdx]!.get(norm)?.row ?? null,
    );
    const keyValue =
      panes.map((_, pIdx) => paneUniqueMaps[pIdx]!.get(norm)?.key).find(Boolean) ?? norm;
    const firstRow = rowsByPane[refIdx] ?? rowsByPane.find(Boolean) ?? null;
    const itemLabel = pickRowLabel(firstRow, keyValue);

    const paneValues = rowsByPane.map((r, pIdx) => parseNumericCell(r, panes[pIdx]!.valueCol));
    const presentNums = paneValues
      .map((v, idx) => ({ v, idx }))
      .filter((x): x is { v: number; idx: number } => x.v !== null);

    let lowestPaneIdx: number | null = null;
    let highestPaneIdx: number | null = null;
    if (presentNums.length >= 2) {
      const minV = Math.min(...presentNums.map((x) => x.v));
      const maxV = Math.max(...presentNums.map((x) => x.v));
      if (Math.abs(maxV - minV) > 1e-6) {
        lowestPaneIdx = presentNums.find((x) => x.v === minV)?.idx ?? null;
        highestPaneIdx = presentNums.find((x) => x.v === maxV)?.idx ?? null;
      }
    }

    const refRow = rowsByPane[refIdx];
    const hasAll = rowsByPane.every(Boolean);
    const changedCols = new Set<number>();
    const formulaChangedCols = new Set<number>();
    const slotIndex = slots.length;

    let status: MultiWorkbookSlotStatus = "identical";
    if (!refRow && rowsByPane.some(Boolean)) {
      status = "added";
      diffItems.push({
        id: `s${slotIndex}:added`,
        slotIndex,
        keyValue,
        itemLabel,
        status: "added",
        kind: "added",
        colIndex: null,
        colLabel: "صف كامل",
        formulaChanged: false,
        cellAddresses: rowsByPane.map((r) => (r ? `R${r.sourceRowIndex + 1}` : null)),
        displayValues: rowsByPane.map((r, pIdx) =>
          r ? r.cells[panes[pIdx]!.valueCol]?.displayText ?? "موجود" : "غائب",
        ),
        formulas: rowsByPane.map(() => null),
        lowestPaneIdx,
        highestPaneIdx,
      });
    } else if (refRow && !hasAll) {
      status = "missing";
      diffItems.push({
        id: `s${slotIndex}:missing`,
        slotIndex,
        keyValue,
        itemLabel,
        status: "missing",
        kind: "missing",
        colIndex: null,
        colLabel: "صف كامل",
        formulaChanged: false,
        cellAddresses: rowsByPane.map((r) => (r ? `R${r.sourceRowIndex + 1}` : null)),
        displayValues: rowsByPane.map((r, pIdx) =>
          r ? r.cells[panes[pIdx]!.valueCol]?.displayText ?? "موجود" : "مفقود",
        ),
        formulas: rowsByPane.map(() => null),
        lowestPaneIdx,
        highestPaneIdx,
      });
    }
    if (rowsByPane.filter(Boolean).length >= 2) {
      // Compare the sources where this row exists.
      const maxC = Math.max(...maxColsPerPane);
      for (let c = 0; c < maxC; c += 1) {
        const cells = rowsByPane.map((r) => r?.cells[c]);
        const presentCells = cells.filter((_, index) => rowsByPane[index] !== null);
        const valueSigs = presentCells.map(valueSignature);
        const formulaSigs = presentCells.map(normalizeFormula);
        const valueDiff = valueSigs.some((sig) => sig !== valueSigs[0]);
        const formulaDiff = formulaSigs.some((f) => f !== formulaSigs[0]);
        if (!valueDiff && !formulaDiff) continue;

        changedCols.add(c);
        if (formulaDiff) {
          formulaChangedCols.add(c);
          counters.formulaDiffs += 1;
        }

        const isValCol = c === panes[refIdx]!.valueCol;
        const colLabel = refSheet?.headers[c] ?? colIndexToLetterLocal(c);
        const flags: Array<"value" | "formula"> = [];
        if (valueDiff) flags.push("value");
        if (formulaDiff) flags.push("formula");
        diffItems.push({
          id: `s${slotIndex}:c${c}`,
          slotIndex,
          keyValue,
          itemLabel,
          status: "modified",
          kind: formulaDiff ? "formula" : "value",
          flags,
          colIndex: c,
          colLabel,
          formulaChanged: formulaDiff,
          cellAddresses: rowsByPane.map((r) =>
            r ? r.cells[c]?.address ?? `${colIndexToLetterLocal(c)}${r.sourceRowIndex + 1}` : null,
          ),
          displayValues: cells.map(formatCellDisplay),
          formulas: cells.map((cell) => cell?.formula ?? null),
          lowestPaneIdx: isValCol ? lowestPaneIdx : null,
          highestPaneIdx: isValCol ? highestPaneIdx : null,
        });
      }

      if (status === "identical" && (changedCols.size > 0 || formulaChangedCols.size > 0)) {
        status = "modified";
      }
    }

    const slot: MultiWorkbookSlot = {
      slotIndex,
      keyValue,
      itemLabel,
      status,
      needsManualReview: false,
      rowsByPane,
      changedCols,
      formulaChangedCols,
      paneValues,
      lowestPaneIdx,
      highestPaneIdx,
    };
    slots.push(slot);
    counters.totalSlots += 1;
    counters[slot.status] += 1;
    slot.rowsByPane.forEach((r, pIdx) => {
      if (r) paneRowToSlot[pIdx]!.set(r.sourceRowIndex, slot.slotIndex);
    });
  }

  // 2) Ambiguous duplicate / blank keys — NEVER auto-merged!
  const emitAmbiguous = (pIdx: number, keyLabel: string, row: CanonicalRow) => {
    const slotIndex = slots.length;
    const rowsByPane: Array<CanonicalRow | null> = Array.from({ length: paneCount }, () => null);
    rowsByPane[pIdx] = row;
    const slot: MultiWorkbookSlot = {
      slotIndex,
      keyValue: `${keyLabel} [${panes[pIdx]!.workbook.fileName} صف ${row.sourceRowIndex + 1}]`,
      itemLabel: pickRowLabel(row, keyLabel),
      status: "ambiguous",
      needsManualReview: true,
      rowsByPane,
      changedCols: new Set(),
      formulaChangedCols: new Set(),
      paneValues: rowsByPane.map((r, i) => parseNumericCell(r, panes[i]!.valueCol)),
      lowestPaneIdx: null,
      highestPaneIdx: null,
    };
    slots.push(slot);
    counters.totalSlots += 1;
    counters.ambiguous += 1;
    paneRowToSlot[pIdx]!.set(row.sourceRowIndex, slotIndex);
    diffItems.push({
      id: `s${slotIndex}:ambig`,
      slotIndex,
      keyValue: slot.keyValue,
      itemLabel: slot.itemLabel,
      status: "ambiguous",
      kind: "ambiguous",
      colIndex: null,
      colLabel: "مراجعة يدوية",
      formulaChanged: false,
      cellAddresses: rowsByPane.map((r) => (r ? `R${r.sourceRowIndex + 1}` : null)),
      displayValues: rowsByPane.map((r, i) =>
        r ? r.cells[panes[i]!.valueCol]?.displayText ?? "—" : "—",
      ),
      formulas: rowsByPane.map(() => null),
      lowestPaneIdx: null,
      highestPaneIdx: null,
    });
  };

  for (let pIdx = 0; pIdx < paneCount; pIdx += 1) {
    for (const [norm, entry] of paneUniqueMaps[pIdx]!.entries()) {
      if (globalDuplicateNorms.has(norm)) {
        emitAmbiguous(pIdx, entry.key, entry.row);
      }
    }
    for (const amb of paneAmbiguousRows[pIdx]!) {
      emitAmbiguous(pIdx, amb.key, amb.row);
    }
  }

  counters.totalDiffItems = diffItems.length;

  return {
    slots,
    diffItems,
    paneRowToSlot,
    maxColsPerPane,
    counters,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}
