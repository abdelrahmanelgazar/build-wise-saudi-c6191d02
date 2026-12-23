import type { CanonicalCell, CanonicalRow } from "./canonical";

export type RowDiffStatus =
  | "unchanged"
  | "added"
  | "deleted"
  | "modified"
  | "formula_changed"
  | "moved"
  | "ambiguous"
  | "conflict";

export interface CellDiff {
  canonicalRole: string;
  colLabel: string;
  leftAddress: string | null;
  rightAddress: string | null;
  leftCell: CanonicalCell | null;
  rightCell: CanonicalCell | null;
  valueChanged: boolean;
  typeChanged: boolean;
  formulaChanged: boolean;
  formulaEquivalentR1C1: boolean;
  formulaState:
    | "identical"
    | "formula_changed_same_value"
    | "value_changed_same_formula"
    | "formula_to_constant"
    | "constant_to_formula"
    | "formula_deleted"
    | "formula_missing_cache"
    | "both_changed"
    | "none";
  formatChanged: boolean;
  numericDelta: number | null;
}

export interface DiffGroup {
  id: string;
  status: RowDiffStatus;
  tags: string[];
  matchBasis: "lineage" | "exact_key" | "fuzzy" | "lcs" | "none";
  confidence: number;
  leftRow: CanonicalRow | null;
  rightRow: CanonicalRow | null;
  keyValue: string;
  moved: boolean;
  cellDiffs: CellDiff[];
  specDiffs: Array<{ field: string; before: string; after: string }>;
  rateTransferAllowed: boolean;
  rateTransferBlockReason?: string;
  quantityImpact: number;
  priceImpact: number;
  additionImpact: number;
  deletionImpact: number;
  scopeChangeImpact: number;
  netDelta: number;
}

export interface DiffSummaryCounters {
  totalGroups: number;
  unchangedRows: number;
  addedRows: number;
  deletedRows: number;
  modifiedRows: number;
  formulaChangedRows: number;
  movedRows: number;
  ambiguousRows: number;
  conflictRows: number;
  changedCells: number;
  baseTotal: number;
  newTotal: number;
  quantityImpact: number;
  priceImpact: number;
  additionImpact: number;
  deletionImpact: number;
  scopeChangeImpact: number;
  netVariance: number;
  variancePct: number | null;
  reconciled: boolean;
}

export interface ThreeWayDiffEntry {
  key: string;
  description: string;
  resolution:
    | "unchanged"
    | "take_company"
    | "take_owner"
    | "agreed"
    | "conflict_both_modified"
    | "conflict_delete_vs_modify"
    | "conflict_spec_vs_price";
  baseValue: number | string | null;
  companyValue: number | string | null;
  ownerValue: number | string | null;
  note: string;
}

export interface CompareResult {
  jobId: string;
  leftFileName: string;
  rightFileName: string;
  leftSheetName: string;
  rightSheetName: string;
  elapsedMs: number;
  counters: DiffSummaryCounters;
  groups: DiffGroup[];
  threeWayEntries?: ThreeWayDiffEntry[];
  warnings: string[];
}
