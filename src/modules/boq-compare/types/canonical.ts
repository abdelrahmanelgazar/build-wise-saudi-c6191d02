/**
 * Canonical Workbook contracts for Unified BOQ Compare & Merge Center.
 * Keeps raw values, display values, formulas, types, and source coordinates distinct.
 */

export type CanonicalCellKind =
  | "absent"
  | "empty"
  | "number"
  | "string"
  | "boolean"
  | "date"
  | "error"
  | "formula";

export interface CellStyleSnapshot {
  numFmt?: string;
  fillHex?: string;
  fontHex?: string;
  bold?: boolean;
  borderStyle?: string;
  alignment?: string;
}

export interface CanonicalCell {
  /** 1-based column letter + 1-based row number, e.g. "D10". */
  address: string;
  colIndex: number; // 0-based
  rowIndex: number; // 0-based
  kind: CanonicalCellKind;
  rawValue: string | number | boolean | null;
  displayText: string;
  numFmt?: string | undefined;
  formula?: string | null | undefined;
  /** Relative R1C1 representation for row-shift invariant comparison. */
  formulaR1C1?: string | null | undefined;
  cachedResultState?: "cached" | "missing" | "error" | "not_formula" | undefined;
  mergedWith?: string | null | undefined;
  comment?: string | null | undefined;
  style?: CellStyleSnapshot | null | undefined;
}

export interface CanonicalRow {
  /** Original 0-based row index in source sheet (preserved across sort/dedup/filter). */
  sourceRowIndex: number;
  cells: Record<number, CanonicalCell>;
  isHidden?: boolean;
  isEmpty?: boolean;
  lineageId?: string | null;
  boqItemId?: string | null;
  section?: string | null;
}

export interface CanonicalSheet {
  name: string;
  orderIndex: number;
  isHidden: boolean;
  rowCount: number;
  colCount: number;
  headers: string[];
  headerRowIndex: number;
  /** Original 0-based Excel start row of ws["!ref"] (0 when starting at A1). */
  originRowIndex?: number;
  /** Original 0-based Excel start column of ws["!ref"] (0 when starting at A1). */
  originColIndex?: number;
  rows: CanonicalRow[];
  mergedRanges: string[];
  warnings: string[];
}

export interface CanonicalWorkbook {
  id: string;
  sourceKind: "excel" | "csv" | "paste" | "revision" | "example";
  fileName: string;
  sha256?: string | null;
  revisionId?: string | null;
  revisionLabel?: string | null;
  sheets: CanonicalSheet[];
  warnings: string[];
  rowLimitWarning: boolean;
  createdAt: string;
}

export const SOFT_ROW_WARNING_LIMIT = 5000;
export const HARD_ROW_TARGET_LIMIT = 20000;
export const MAX_SESSION_CELL_BUDGET = 1_000_000;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
