import type { CanonicalCell, CanonicalRow, CanonicalSheet } from "../types/canonical";
import type { CellDiff, CompareResult, DiffGroup, RowDiffStatus } from "../types/diff";

export type V3DiffVisualKind =
  | "unchanged"
  | "added"
  | "deleted"
  | "modified"
  | "formula"
  | "format"
  | "conflict";

export type V3DiffFilter =
  | "all"
  | "changed_cells"
  | "added_rows"
  | "deleted_rows"
  | "changed_formulas"
  | "formatting"
  | "identical"
  | "unresolved"
  | "resolved"
  | "conflicts";

export interface AlignedRowSlot {
  slotIndex: number;
  groupId: string | null;
  status: RowDiffStatus;
  visualKind: V3DiffVisualKind;
  leftRow: CanonicalRow | null;
  rightRow: CanonicalRow | null;
  /** True when one side has no corresponding row (renders hatched placeholder). */
  leftPlaceholder: boolean;
  rightPlaceholder: boolean;
  keyValue: string;
  quantityImpact: number;
  priceImpact: number;
  netDelta: number;
}

export interface CellDiffBadge {
  slotIndex: number;
  groupId: string;
  visualKind: V3DiffVisualKind;
  symbol: string;
  label: string;
  leftAddress: string | null;
  rightAddress: string | null;
  leftCell: CanonicalCell | null;
  rightCell: CanonicalCell | null;
  colLabel: string;
  numericDelta: number | null;
  percentDelta: number | null;
  financialImpact: number | null;
  formulaChanged: boolean;
  formatChanged: boolean;
}

export interface UnifiedDiffItem {
  id: string;
  groupId: string;
  slotIndex: number;
  sheetName: string;
  cellAddress: string;
  leftAddress: string | null;
  rightAddress: string | null;
  itemLabel: string;
  colLabel: string;
  /** Target column index in LEFT workbook (0-based Excel column). */
  colIndex: number | null;
  /** Explicit 0-based Excel column index in LEFT workbook for column-order-invariant merge. */
  leftColIndex?: number | null;
  /** Explicit 0-based Excel column index in RIGHT workbook for reading the new value. */
  rightColIndex?: number | null;
  visualKind: V3DiffVisualKind;
  symbol: string;
  oldValue: string;
  newValue: string;
  oldFormula: string | null;
  newFormula: string | null;
  numericDelta: number | null;
  percentDelta: number | null;
  financialImpact: number | null;
}

export interface AlignmentIndex {
  slots: AlignedRowSlot[];
  /** Maps original 0-based left rowIndex -> aligned slotIndex */
  leftRowToSlot: Map<number, number>;
  /** Maps original 0-based right rowIndex -> aligned slotIndex */
  rightRowToSlot: Map<number, number>;
  /** Maps "left:<sourceRowIndex>:<colIndex>" or "right:<sourceRowIndex>:<colIndex>" -> badge */
  cellBadges: Map<string, CellDiffBadge>;
  /** All differences flattened across the compared sheets without truncation */
  diffItems: UnifiedDiffItem[];
  /** Total columns to render across both panes */
  maxCols: number;
}

export const V3_DIFF_SYMBOL: Record<V3DiffVisualKind, string> = {
  unchanged: "",
  added: "+",
  deleted: "−",
  modified: "Δ",
  formula: "fx",
  format: "◆",
  conflict: "!",
};

export const V3_DIFF_LABEL_AR: Record<V3DiffVisualKind, string> = {
  unchanged: "متطابق",
  added: "مضاف",
  deleted: "محذوف",
  modified: "معدل",
  formula: "معادلة معدلة",
  format: "اختلاف تنسيق",
  conflict: "تعارض",
};

/** Converts 0-based column index to Excel column letter(s): 0->A, 25->Z, 26->AA */
export function colIndexToLetter(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let result = "";
  do {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return result;
}

/** Parses Excel cell address like "D2042" into 0-based { colIndex, rowIndex }. */
export function parseCellAddress(address: string): { colIndex: number; rowIndex: number } | null {
  const m = address.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!m || !m[1] || !m[2]) return null;
  let col = 0;
  for (let i = 0; i < m[1].length; i += 1) {
    col = col * 26 + (m[1].charCodeAt(i) - 64);
  }
  const row = Number.parseInt(m[2], 10);
  if (!Number.isFinite(row) || row < 1) return null;
  return { colIndex: col - 1, rowIndex: row - 1 };
}

function classifyRowVisual(group: DiffGroup): V3DiffVisualKind {
  if (group.status === "added") return "added";
  if (group.status === "deleted") return "deleted";
  if (group.status === "conflict" || group.status === "ambiguous") return "conflict";
  if (group.status === "formula_changed") return "formula";
  if (group.status === "modified" || group.status === "moved") {
    if (group.cellDiffs.some((c) => c.formulaChanged)) return "formula";
    if (group.cellDiffs.every((c) => !c.valueChanged && c.formatChanged) && group.cellDiffs.length > 0) {
      return "format";
    }
    return "modified";
  }
  return "unchanged";
}

function classifyCellVisual(diff: CellDiff, rowStatus: RowDiffStatus): V3DiffVisualKind {
  if (rowStatus === "added") return "added";
  if (rowStatus === "deleted") return "deleted";
  if (rowStatus === "conflict" || rowStatus === "ambiguous") return "conflict";
  if (diff.formulaChanged) return "formula";
  if (diff.valueChanged || diff.typeChanged) return "modified";
  if (diff.formatChanged) return "format";
  return "unchanged";
}

function computePercentDelta(oldCell: CanonicalCell | null, delta: number | null): number | null {
  if (delta === null || !oldCell || typeof oldCell.rawValue !== "number" || oldCell.rawValue === 0) {
    return null;
  }
  return (delta / Math.abs(oldCell.rawValue)) * 100;
}

function getRowLabel(row: CanonicalRow | null, keyValue: string): string {
  if (keyValue) return keyValue;
  if (!row) return "—";
  const firstNonEmpty = Object.values(row.cells).find((c) => c.displayText.trim().length > 0);
  return firstNonEmpty ? firstNonEmpty.displayText.slice(0, 60) : `Row ${row.sourceRowIndex + 1}`;
}

/**
 * Builds the bidirectional AlignmentIndex between Left and Right canonical sheets
 * using CompareResult.groups while preserving ALL original rows (including identical rows)
 * and generating hatched placeholder slots for added/deleted rows.
 */
export function buildAlignmentIndex(
  leftSheet: CanonicalSheet | null,
  rightSheet: CanonicalSheet | null,
  result: CompareResult | null,
): AlignmentIndex {
  const leftRowToSlot = new Map<number, number>();
  const rightRowToSlot = new Map<number, number>();
  const cellBadges = new Map<string, CellDiffBadge>();
  const diffItems: UnifiedDiffItem[] = [];
  const slots: AlignedRowSlot[] = [];

  const maxCols = Math.max(leftSheet?.colCount ?? 0, rightSheet?.colCount ?? 0, 1);

  if (!result || result.groups.length === 0) {
    // No diff result yet or identical empty: show raw sheets side-by-side by row index
    const maxRows = Math.max(leftSheet?.rows.length ?? 0, rightSheet?.rows.length ?? 0);
    for (let i = 0; i < maxRows; i += 1) {
      const l = leftSheet?.rows[i] ?? null;
      const r = rightSheet?.rows[i] ?? null;
      if (l) leftRowToSlot.set(l.sourceRowIndex, i);
      if (r) rightRowToSlot.set(r.sourceRowIndex, i);
      slots.push({
        slotIndex: i,
        groupId: null,
        status: "unchanged",
        visualKind: "unchanged",
        leftRow: l,
        rightRow: r,
        leftPlaceholder: !l && Boolean(r),
        rightPlaceholder: Boolean(l) && !r,
        keyValue: "",
        quantityImpact: 0,
        priceImpact: 0,
        netDelta: 0,
      });
    }
    return { slots, leftRowToSlot, rightRowToSlot, cellBadges, diffItems, maxCols };
  }

  const sheetName = result.leftSheetName || leftSheet?.name || rightSheet?.name || "Sheet1";

  // Sort groups primarily by left sourceRowIndex when present, otherwise right sourceRowIndex
  const orderedGroups = [...result.groups].sort((a, b) => {
    const aPos = a.leftRow?.sourceRowIndex ?? a.rightRow?.sourceRowIndex ?? 0;
    const bPos = b.leftRow?.sourceRowIndex ?? b.rightRow?.sourceRowIndex ?? 0;
    if (aPos !== bPos) return aPos - bPos;
    return (a.rightRow?.sourceRowIndex ?? 0) - (b.rightRow?.sourceRowIndex ?? 0);
  });

  orderedGroups.forEach((group, slotIndex) => {
    const visualKind = classifyRowVisual(group);
    if (group.leftRow) leftRowToSlot.set(group.leftRow.sourceRowIndex, slotIndex);
    if (group.rightRow) rightRowToSlot.set(group.rightRow.sourceRowIndex, slotIndex);

    slots.push({
      slotIndex,
      groupId: group.id,
      status: group.status,
      visualKind,
      leftRow: group.leftRow,
      rightRow: group.rightRow,
      leftPlaceholder: !group.leftRow && Boolean(group.rightRow),
      rightPlaceholder: Boolean(group.leftRow) && !group.rightRow,
      keyValue: group.keyValue,
      quantityImpact: group.quantityImpact,
      priceImpact: group.priceImpact,
      netDelta: group.netDelta,
    });

    const itemLabel = getRowLabel(group.leftRow ?? group.rightRow, group.keyValue);

    if (group.status === "added" && group.rightRow) {
      diffItems.push({
        id: `${group.id}:row:added`,
        groupId: group.id,
        slotIndex,
        sheetName,
        cellAddress: `R${group.rightRow.sourceRowIndex + 1}`,
        leftAddress: null,
        rightAddress: `R${group.rightRow.sourceRowIndex + 1}`,
        itemLabel,
        colLabel: "صف كامل",
        colIndex: null,
        visualKind: "added",
        symbol: V3_DIFF_SYMBOL.added,
        oldValue: "—",
        newValue: "مضاف",
        oldFormula: null,
        newFormula: null,
        numericDelta: null,
        percentDelta: null,
        financialImpact: group.additionImpact || group.netDelta || null,
      });
      return;
    }

    if (group.status === "deleted" && group.leftRow) {
      diffItems.push({
        id: `${group.id}:row:deleted`,
        groupId: group.id,
        slotIndex,
        sheetName,
        cellAddress: `R${group.leftRow.sourceRowIndex + 1}`,
        leftAddress: `R${group.leftRow.sourceRowIndex + 1}`,
        rightAddress: null,
        itemLabel,
        colLabel: "صف كامل",
        colIndex: null,
        visualKind: "deleted",
        symbol: V3_DIFF_SYMBOL.deleted,
        oldValue: "موجود",
        newValue: "محذوف",
        oldFormula: null,
        newFormula: null,
        numericDelta: null,
        percentDelta: null,
        financialImpact: group.deletionImpact || group.netDelta || null,
      });
      return;
    }

    // Cell-level diffs
    group.cellDiffs.forEach((cd, idx) => {
      const cKind = classifyCellVisual(cd, group.status);
      if (cKind === "unchanged") return;
      const percentDelta = computePercentDelta(cd.leftCell, cd.numericDelta);
      const badge: CellDiffBadge = {
        slotIndex,
        groupId: group.id,
        visualKind: cKind,
        symbol: V3_DIFF_SYMBOL[cKind],
        label: V3_DIFF_LABEL_AR[cKind],
        leftAddress: cd.leftAddress,
        rightAddress: cd.rightAddress,
        leftCell: cd.leftCell,
        rightCell: cd.rightCell,
        colLabel: cd.colLabel,
        numericDelta: cd.numericDelta,
        percentDelta,
        financialImpact: group.netDelta !== 0 ? group.netDelta : null,
        formulaChanged: cd.formulaChanged,
        formatChanged: cd.formatChanged,
      };

      if (group.leftRow && cd.leftCell) {
        cellBadges.set(`left:${group.leftRow.sourceRowIndex}:${cd.leftCell.colIndex}`, badge);
      }
      if (group.rightRow && cd.rightCell) {
        cellBadges.set(`right:${group.rightRow.sourceRowIndex}:${cd.rightCell.colIndex}`, badge);
      }

      const leftColIndex = cd.leftCell?.colIndex ?? null;
      const rightColIndex = cd.rightCell?.colIndex ?? null;
      const colIndex = leftColIndex ?? rightColIndex ?? null;
      diffItems.push({
        id: `${group.id}:cell:${idx}:${cd.leftAddress ?? cd.rightAddress ?? idx}`,
        groupId: group.id,
        slotIndex,
        sheetName,
        cellAddress: cd.leftAddress ?? cd.rightAddress ?? "—",
        leftAddress: cd.leftAddress,
        rightAddress: cd.rightAddress,
        itemLabel,
        colLabel: cd.colLabel,
        colIndex,
        leftColIndex,
        rightColIndex,
        visualKind: cKind,
        symbol: V3_DIFF_SYMBOL[cKind],
        oldValue: cd.leftCell?.displayText ?? "",
        newValue: cd.rightCell?.displayText ?? "",
        oldFormula: cd.leftCell?.formula ?? null,
        newFormula: cd.rightCell?.formula ?? null,
        numericDelta: cd.numericDelta,
        percentDelta,
        financialImpact: group.netDelta !== 0 ? group.netDelta : null,
      });
    });
  });

  return { slots, leftRowToSlot, rightRowToSlot, cellBadges, diffItems, maxCols };
}

/** Filters UnifiedDiffItem[] across all 10 V3 navigator filters with zero truncation. */
export function filterUnifiedDiffs(
  items: UnifiedDiffItem[],
  filter: V3DiffFilter,
  resolvedIds: Set<string>,
  searchTerm = "",
): UnifiedDiffItem[] {
  const q = searchTerm.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === "changed_cells" && item.visualKind !== "modified") return false;
    if (filter === "added_rows" && item.visualKind !== "added") return false;
    if (filter === "deleted_rows" && item.visualKind !== "deleted") return false;
    if (filter === "changed_formulas" && item.visualKind !== "formula") return false;
    if (filter === "formatting" && item.visualKind !== "format") return false;
    if (filter === "identical" && item.visualKind !== "unchanged") return false;
    if (filter === "conflicts" && item.visualKind !== "conflict") return false;
    if (filter === "unresolved" && resolvedIds.has(item.id)) return false;
    if (filter === "resolved" && !resolvedIds.has(item.id)) return false;

    if (q) {
      const hay = `${item.sheetName} ${item.cellAddress} ${item.itemLabel} ${item.colLabel} ${item.oldValue} ${item.newValue}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
