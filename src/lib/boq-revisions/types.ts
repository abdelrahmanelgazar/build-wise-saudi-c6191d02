/**
 * Core contracts for Taqdiri BOQ Revision Management & Re-Pricing Comparison (V1.0).
 */

export type BoqRevisionState =
  | "draft"
  | "in_review"
  | "approved"
  | "submitted"
  | "archived";

export type BoqRevisionCreationMode =
  | "baseline"
  | "reprice_same"
  | "owner_modified"
  | "fresh_zero"
  | "from_scenario"
  | "restore";

export type BoqMatchGroupType =
  | "one_to_one"
  | "one_to_many"
  | "many_to_one"
  | "added"
  | "deleted"
  | "ambiguous";

export type BoqMatchDecision =
  | "pending"
  | "confirm_identity"
  | "transfer_full"
  | "transfer_selected"
  | "transfer_analysis_only"
  | "reprice"
  | "split"
  | "merge"
  | "new_item"
  | "deleted"
  | "request_rfi";

export type BoqDiffTag =
  | "unchanged"
  | "description_changed"
  | "description_en_changed"
  | "spec_changed"
  | "scope_boundary_changed"
  | "general_condition_changed"
  | "unit_changed"
  | "unit_converted"
  | "quantity_changed"
  | "price_changed"
  | "pricing_method_changed"
  | "analysis_changed"
  | "supplier_changed"
  | "markup_changed"
  | "section_moved"
  | "renumbered"
  | "added"
  | "deleted"
  | "zero_quantity"
  | "unpriced"
  | "included_in_other"
  | "optional_item"
  | "ambiguous_match"
  | "needs_review";

export interface BoqRevisionAnalysisComponent {
  id: string;
  resourceKey?: string;
  resourceType: "material" | "labor" | "equipment" | "subcontractor" | "quality_control";
  nameAr: string;
  nameEn?: string;
  unit: string;
  quantity: number;
  wastePct: number;
  isWasteInclusive?: boolean;
  reuseCycles: number;
  unitPrice: number | null;
  formula?: string | null;
  supplierName?: string | null;
  quoteRef?: string | null;
  quoteDate?: string | null;
  currency?: string;
}

export interface BoqRevisionItemSnapshot {
  id: string;
  boqRevisionId: string;
  lineageId: string;
  sourceItemId?: string | null;
  ownerKey?: string | null;
  itemCode: string;
  csiCode?: string | null;
  sheetName?: string;
  rowNo?: number;
  section?: string;
  parentId?: string | null;
  descriptionAr: string;
  descriptionEn?: string;
  generalCondition?: string;
  unit: string;
  quantity: number;
  /** Approved selling unit rate before VAT; null means unpriced (never silently coerced to 0). */
  unitPrice: number | null;
  directUnitCost: number | null;
  pricingMethod?: "analyzed" | "manual" | "locked" | "included_in_other" | "unpriced" | "optional";
  isOptional?: boolean;
  includedInItemCode?: string | null;
  specs?: Record<string, string | number>;
  analysisComponents?: BoqRevisionAnalysisComponent[];
  markupPct?: number;
  indirectPct?: number;
  overheadPct?: number;
  riskPct?: number;
  notesInternal?: string;
}

export interface BoqRevisionRecord {
  id: string;
  scopeId: string;
  workspaceId: string;
  projectId: string;
  tenderId: string | null;
  revNo: number;
  revLabel: string;
  parentRevisionId: string | null;
  creationMode: BoqRevisionCreationMode;
  reason: string;
  ownerRef?: string | null;
  ownerRefDate?: string | null;
  state: BoqRevisionState;
  rowVersion: number;
  contentHash: string;
  calcEngineVersion: string;
  currency: string;
  vatRate: number;
  roundingPolicy: "round_2" | "round_up_1" | "exact";
  sourceScenarioId?: string | null;
  ownerFileSha256?: string | null;
  ownerFileName?: string | null;
  totalDirectCost: number;
  totalSellingPrice: number;
  totalVat: number;
  totalGrossPrice: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  frozenAt?: string | null;
  submittedAt?: string | null;
  items: BoqRevisionItemSnapshot[];
}

export interface BoqRevisionScopeRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  tenderId: string | null;
  nextRevNo: number;
}

export interface BoqRevisionEvent {
  id: string;
  revisionId: string;
  actorId: string;
  eventType:
    | "created"
    | "updated"
    | "frozen"
    | "submitted"
    | "archived"
    | "reopened_to_draft"
    | "restored_as_new"
    | "import_finalized"
    | "match_reviewed";
  reason?: string;
  createdAt: string;
  beforeSummary?: Record<string, unknown>;
  afterSummary?: Record<string, unknown>;
  attachmentSha256?: string | null;
}

export interface BoqVarianceBreakdown {
  baseTotal: number;
  newTotal: number;
  quantityImpact: number;
  priceImpact: number;
  additionImpact: number;
  deletionImpact: number;
  scopeChangeImpact: number;
  roundingAdjustment: number;
  netVariance: number;
  vatVariance: number;
  grossVariance: number;
  /** True when unexplained residual is <= 0.01 SAR (closing reconciliation check). */
  reconciled: boolean;
  residual: number;
  isPartial: boolean;
  unpricedCount: number;
  ambiguousCount: number;
  currencyMismatch: boolean;
}

export interface BoqMatchGroup {
  id: string;
  groupType: BoqMatchGroupType;
  decision: BoqMatchDecision;
  rateTransferAllowed: boolean;
  rateTransferBlockReason?: string;
  matchBasis: "lineage" | "owner_key" | "item_code_context" | "text_similarity" | "manual" | "none";
  confidenceScore: number;
  diffTags: BoqDiffTag[];
  baseItems: BoqRevisionItemSnapshot[];
  newItems: BoqRevisionItemSnapshot[];
  baseTotal: number;
  newTotal: number;
  quantityImpact: number;
  priceImpact: number;
  additionImpact: number;
  deletionImpact: number;
  scopeChangeImpact: number;
  roundingAdjustment: number;
  netDelta: number;
  specDiffs: Array<{ field: string; before: string; after: string }>;
  unitConversionFactor?: number | null;
  decisionReason?: string;
  decidedBy?: string;
  decidedAt?: string;
}

export interface BoqRevisionComparisonResult {
  id: string;
  scopeId: string;
  baseRevisionId: string;
  newRevisionId: string;
  baseRevLabel: string;
  newRevLabel: string;
  baseContentHash: string;
  newContentHash: string;
  matcherVersion: string;
  currency: string;
  status: "computed" | "reviewed" | "stale";
  variance: BoqVarianceBreakdown;
  groups: BoqMatchGroup[];
  tagCounts: Record<string, number>;
  createdAt: string;
}

export interface BoqRevisionReceipt {
  scopeId: string;
  operationId: string;
  requestHash: string;
  result: unknown;
  createdAt: string;
}
