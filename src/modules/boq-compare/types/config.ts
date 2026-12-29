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

export type LogicalFieldId =
  | "item_code"
  | "section"
  | "description_ar"
  | "description_en"
  | "unit"
  | "quantity"
  | "unit_price"
  | "total"
  | "notes"
  | `custom:${string}`;

export interface WorkbookColumnMapping {
  paneId: string;
  sheetName: string;
  headerRow0: number;
  /** Maps logical fieldId -> 0-based physical Excel colIndex (null = unmapped in this workbook). */
  byField: Record<string, number | null>;
  /** Ordered logical key fields for this workbook. */
  keyFields: LogicalFieldId[];
  unitField?: LogicalFieldId;
  priceField?: LogicalFieldId;
  currency?: string;
  confirmedDuplicateHeaders?: boolean;
}

export interface UnitConversionResult {
  compatible: boolean;
  converted: boolean;
  /** Multiplier converting candidate quantity -> reference unit basis (candidateRate / factor = rate in ref unit). */
  factor: number | null;
  baseUnit: string;
  candidateUnit: string;
  reason?: string;
}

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
