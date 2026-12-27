/**
 * Multi-Workbook Alignment Engine (V3.2):
 * Aligns 2, 3, 4+ Excel workbooks side-by-side using single or composite keys per pane.
 * - Preserves ALL original row indices & cell addresses per pane.
 * - NEVER silently merges or drops duplicate/blank keys (flags `needsManualReview: true`).
 * - Enables instant cross-pane selection sync even when items sit at different row numbers.
 */

import type { CanonicalRow, CanonicalSheet, CanonicalWorkbook } from "../types/canonical";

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

export interface MultiWorkbookSlot {
  slotIndex: number;
  keyValue: string;
  itemLabel: string;
  status: MultiWorkbookSlotStatus;
  needsManualReview: boolean;
  rowsByPane: Array<CanonicalRow | null>;
  changedCols: Set<number>;
  paneValues: Array<number | null>;
  lowestPaneIdx: number | null;
  highestPaneIdx: number | null;
}

export interface MultiWorkbookDiffItem {
  slotIndex: number;
  keyValue: string;
  itemLabel: string;
  status: MultiWorkbookSlotStatus;
  cellAddresses: Array<string | null>;
  displayValues: string[];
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
  const key = parts.join(" | ");
  return { key, norm: key.toLowerCase(), isBlank };
}

function parseNumericCell(row: CanonicalRow | null, colIdx: number): number | null {
  if (!row) return null;
  const raw = row.cells[colIdx]?.rawValue;
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const n = Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function pickRowLabel(row: CanonicalRow | null, keyValue: string): string {
  if (!row) return keyValue || "—";
  const textCell = Object.values(row.cells).find(
    (c) => c && typeof c.rawValue === "string" && c.rawValue.trim().length > 1 && c.rawValue.trim() !== keyValue,
  );
  return textCell ? textCell.displayText.slice(0, 50) : keyValue || `Row ${row.sourceRowIndex + 1}`;
}

export function buildMultiWorkbookAlignment(
  panes: MultiWorkbookPaneConfig[],
  referencePaneIdx = 0,
): MultiWorkbookAlignment {
  const t0 = performance.now();
  const paneCount = panes.length;
  const paneRowToSlot: Array<Map<number, number>> = Array.from({ length: paneCount }, () => new Map());
  const maxColsPerPane = panes.map((p) => getPaneSheet(p)?.colCount ?? 1);

  if (paneCount === 0) {
    return {
      slots: [],
      diffItems: [],
      paneRowToSlot,
      maxColsPerPane,
      counters: { totalSlots: 0, identical: 0, modified: 0, added: 0, missing: 0, ambiguous: 0 },
      elapsedMs: 0,
    };
  }

  const refIdx = Math.max(0, Math.min(paneCount - 1, referencePaneIdx));

  // Extract unique maps + detect duplicate/blank keys per pane
  const paneUniqueMaps: Array<Map<string, { key: string; row: CanonicalRow }>> = [];
  const paneDuplicates: Array<Set<string>> = [];
  const paneAmbiguousRows: Array<Array<{ key: string; row: CanonicalRow; isBlank: boolean }>> = [];
  const orderedUniqueKeys: string[] = [];
  const seenUniqueKeys = new Set<string>();

  for (let p = 0; p < paneCount; p += 1) {
    const cfg = panes[p]!;
    const sh = getPaneSheet(cfg);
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

  // Union of any keys duplicated in ANY pane — must NEVER auto-align across panes!
  const globalDuplicateNorms = new Set<string>();
  for (const s of paneDuplicates) for (const k of s) globalDuplicateNorms.add(k);

  const slots: MultiWorkbookSlot[] = [];
  const diffItems: MultiWorkbookDiffItem[] = [];
  const counters = { totalSlots: 0, identical: 0, modified: 0, added: 0, missing: 0, ambiguous: 0 };

  const pushSlot = (slot: MultiWorkbookSlot) => {
    slots.push(slot);
    counters.totalSlots += 1;
    counters[slot.status] += 1;
    slot.rowsByPane.forEach((r, pIdx) => {
      if (r) paneRowToSlot[pIdx]!.set(r.sourceRowIndex, slot.slotIndex);
    });
    if (slot.status !== "identical") {
      diffItems.push({
        slotIndex: slot.slotIndex,
        keyValue: slot.keyValue,
        itemLabel: slot.itemLabel,
        status: slot.status,
        cellAddresses: slot.rowsByPane.map((r, pIdx) => {
          if (!r) return null;
          const vCol = panes[pIdx]!.valueCol;
          return r.cells[vCol]?.address ?? `R${r.sourceRowIndex + 1}`;
        }),
        displayValues: slot.rowsByPane.map((r, pIdx) => {
          if (!r) return "—";
          const vCol = panes[pIdx]!.valueCol;
          return r.cells[vCol]?.displayText ?? "—";
        }),
        lowestPaneIdx: slot.lowestPaneIdx,
        highestPaneIdx: slot.highestPaneIdx,
      });
    }
  };

  // 1) Safely aligned unique keys
  for (const norm of orderedUniqueKeys) {
    if (globalDuplicateNorms.has(norm)) continue;
    const rowsByPane: Array<CanonicalRow | null> = panes.map((_, pIdx) => paneUniqueMaps[pIdx]!.get(norm)?.row ?? null);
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

    let status: MultiWorkbookSlotStatus = "identical";
    if (!refRow && rowsByPane.some(Boolean)) {
      status = "added";
    } else if (refRow && !hasAll) {
      status = "missing";
    } else {
      // Check value column & other columns across panes
      const maxC = Math.max(...maxColsPerPane);
      for (let c = 0; c < maxC; c += 1) {
        const vals = rowsByPane.map((r) => String(r?.cells[c]?.rawValue ?? "").trim());
        if (vals.some((v) => v !== vals[0])) {
          changedCols.add(c);
        }
      }
      if (changedCols.size > 0 || lowestPaneIdx !== null) {
        status = "modified";
      }
    }

    pushSlot({
      slotIndex: slots.length,
      keyValue,
      itemLabel,
      status,
      needsManualReview: false,
      rowsByPane,
      changedCols,
      paneValues,
      lowestPaneIdx,
      highestPaneIdx,
    });
  }

  // 2) Emit any globally duplicated unique entries + ambiguous rows as manual-review slots
  for (const pIdx of Array.from({ length: paneCount }, (_, i) => i)) {
    for (const [norm, entry] of paneUniqueMaps[pIdx]!.entries()) {
      if (!globalDuplicateNorms.has(norm)) continue;
      const rowsByPane: Array<CanonicalRow | null> = Array.from({ length: paneCount }, () => null);
      rowsByPane[pIdx] = entry.row;
      pushSlot({
        slotIndex: slots.length,
        keyValue: `${entry.key} [${panes[pIdx]!.workbook.fileName} صف ${entry.row.sourceRowIndex + 1}]`,
        itemLabel: pickRowLabel(entry.row, entry.key),
        status: "ambiguous",
        needsManualReview: true,
        rowsByPane,
        changedCols: new Set(),
        paneValues: rowsByPane.map((r, i) => parseNumericCell(r, panes[i]!.valueCol)),
        lowestPaneIdx: null,
        highestPaneIdx: null,
      });
    }
    for (const amb of paneAmbiguousRows[pIdx]!) {
      const rowsByPane: Array<CanonicalRow | null> = Array.from({ length: paneCount }, () => null);
      rowsByPane[pIdx] = amb.row;
      pushSlot({
        slotIndex: slots.length,
        keyValue: `${amb.key} [${panes[pIdx]!.workbook.fileName} صف ${amb.row.sourceRowIndex + 1}]`,
        itemLabel: pickRowLabel(amb.row, amb.key),
        status: "ambiguous",
        needsManualReview: true,
        rowsByPane,
        changedCols: new Set(),
        paneValues: rowsByPane.map((r, i) => parseNumericCell(r, panes[i]!.valueCol)),
        lowestPaneIdx: null,
        highestPaneIdx: null,
      });
    }
  }

  return {
    slots,
    diffItems,
    paneRowToSlot,
    maxColsPerPane,
    counters,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}
