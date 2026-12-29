export type MergeIdentityDecision =
  | "pending"
  | "accept_new"
  | "keep_old"
  | "review_rate"
  | "mark_unpriced"
  | "exclude_deleted"
  | "manual_conflict";

export interface MergeDecisionRecord {
  groupId: string;
  identityDecision: MergeIdentityDecision;
  rateTransferApproved: boolean;
  reason?: string;
  decidedBy: string;
  decidedAt: string;
}

export interface FinalIdentityEntry {
  sourceSide: "left" | "right";
  sheetName: string;
  originalRow0: number;
  originalCol0: number;
  finalRow1: number;
  finalCol1: number;
  deleted: boolean;
}

export interface FinalIdentityMap {
  /** Keyed by `${sourceSide}:${sheetName}:${originalRow0}` -> final 1-based Excel row (null if deleted). */
  rowMap: Map<string, number | null>;
  /** Keyed by `${sourceSide}:${sheetName}:${originalCol0}` -> final 1-based Excel col. */
  colMap: Map<string, number>;
  /** 1-based RIGHT rowNo -> 1-based FINAL target rowNo (including newly accepted added rows). */
  rightToFinalRow1: Map<number, number>;
  /** 1-based LEFT rowNo -> 1-based FINAL target rowNo (or null if deleted). */
  leftToFinalRow1: Map<number, number | null>;
  /** 1-based insertion row numbers in final sheet for each accepted rightRowIndex. */
  insertRowByRightRow0: Map<number, number>;
}

export type MergeDiagnosticCode =
  | "IDENTITY_MISMATCH"
  | "SHA256_MISMATCH"
  | "SHEET_MISMATCH"
  | "UNRESOLVED_CONFLICT"
  | "EDIT_DELETED_ROW"
  | "CONFLICTING_CELL_DECISIONS"
  | "AMBIGUOUS_INSERT_POSITION"
  | "UNMAPPED_COLUMN_REF"
  | "UNMAPPED_ROW_REF"
  | "DELETED_ROW_REF"
  | "CIRCULAR_FORMULA"
  | "UNRESOLVED_FORMULA"
  | "UNSAFE_MACRO_OR_SIGNATURE_STRIP"
  | "SPEC_CHANGE_UNREVIEWED";

export interface MergeDiagnostic {
  code: MergeDiagnosticCode;
  severity: "error" | "warning";
  workbookName?: string | undefined;
  sheetName?: string | undefined;
  cellAddress?: string | null | undefined;
  formula?: string | null | undefined;
  reason: string;
  suggestedAction: string;
  diffId?: string | undefined;
  rowIndex?: number | null | undefined;
  colIndex?: number | null | undefined;
}

export interface MergeSafetyGate {
  safeToExportFinancialWorkbook: boolean;
  diagnostics: MergeDiagnostic[];
  /** Report export remains available even when financial merge export is blocked. */
  diffReportAvailable: boolean;
}

export interface BuildMergedXlsxOptions {
  originalWorkbookBuffer?: ArrayBuffer | null | undefined;
  expectedWorkbookFileName?: string | null | undefined;
  sourceWorkbookFileName?: string | null | undefined;
  expectedWorkbookSha256?: string | null | undefined;
  sourceWorkbookSha256?: string | null | undefined;
  columnMappings?: import("./config").ColumnMappingEntry[] | undefined;
  /** Optional 1-based RIGHT rowNo -> 1-based LEFT rowNo map for cross-row formula references. */
  rightToLeftRowMap?: Map<number, number> | undefined;
  unresolvedConflictIds?: string[] | undefined;
  /** When true, enforces MergeSafetyGate (blocks unresolvedCells, macro/signature loss, ambiguous inserts). Default false preserves V3.1 Tests 15 & 21 cache-stripping behavior. */
  strictFinancialGate?: boolean | undefined;
  sourceHasVbaProject?: boolean | undefined;
  sourceHasDigitalSignature?: boolean | undefined;
  /** Optional explicit 1-based LEFT row before which accepted added rows should be inserted. */
  insertBeforeRowNo?: number | null | undefined;
  /** Optional diff IDs for unreviewed `spec_changed` rate transfers. */
  unreviewedSpecChangedIds?: string[] | undefined;
}
