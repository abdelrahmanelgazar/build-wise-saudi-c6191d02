export type CompareMode =
  | "file_vs_file"
  | "project_vs_file"
  | "revision_vs_revision"
  | "three_way";

export type FormulaCompareMode = "literal" | "r1c1";

export type CanonicalFieldRole =
  | "item_code"
  | "description_ar"
  | "description_en"
  | "unit"
  | "quantity"
  | "unit_price"
  | "total"
  | "section"
  | "notes"
  | "other";

export interface ColumnMappingEntry {
  canonicalRole: CanonicalFieldRole;
  label: string;
  leftColIndex: number | null;
  rightColIndex: number | null;
  leftHeader: string | null;
  rightHeader: string | null;
  moved: boolean;
}

export interface CompareConfig {
  mode: CompareMode;
  leftSheetName: string;
  rightSheetName: string;
  baseSheetName?: string; // for 3-way
  leftHeaderRow: number; // 0-based
  rightHeaderRow: number; // 0-based
  keyColIndicesLeft: number[];
  keyColIndicesRight: number[];
  columnMappings: ColumnMappingEntry[];
  numericTolerance: number; // default 0.001
  formulaMode: FormulaCompareMode;
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
  includeHiddenSheets: boolean;
  onlyMappedColumns: boolean;
}

export const DEFAULT_COMPARE_CONFIG: CompareConfig = {
  mode: "file_vs_file",
  leftSheetName: "",
  rightSheetName: "",
  leftHeaderRow: 0,
  rightHeaderRow: 0,
  keyColIndicesLeft: [0],
  keyColIndicesRight: [0],
  columnMappings: [],
  numericTolerance: 0.001,
  formulaMode: "r1c1",
  ignoreWhitespace: true,
  ignoreCase: true,
  includeHiddenSheets: true,
  onlyMappedColumns: false,
};
