import { estimationClient } from "./estimation-client";
import { computeDirectUnitCost, computePricingPhase2, type MarkupSettings, type ResourceCostInput } from "./estimation-calc";
import { getAllBreakdownTemplates, type BreakdownTemplate } from "./breakdown-library";
import { matchBoqItemToTemplates, type BoqMatchCandidate } from "./boq-matching-engine";
import { previewUomConversion, resolveCanonicalUom } from "./uom-registry";
import type { InspectedSupplierQuoteOffer } from "./ai-chat-tools";

export const BOQ_MATCHING_SYSTEM_PROMPT =
  "Compare each BOQ item only with its supplied candidates. Check element, scope, UOM, finish, grade and exclusions. Cite input field IDs. Return one decision per item using the response schema. Explain differences in Arabic. Return null for missing evidence. Never invent a template, conversion factor or price.";

export type BoqComparisonMatchStatus =
  | "EXACT_MATCH"
  | "PARTIAL_MATCH"
  | "UNIT_MISMATCH"
  | "NO_MATCH_FOUND";

export type BoqComparisonReviewDecision =
  | "pending_decision"
  | "approved"
  | "rejected"
  | "deferred";

export interface BoqMatchSchemaDecision {
  item_id: string;
  status: BoqComparisonMatchStatus;
  candidate_version_id: string | null;
  evidence: string[] | null;
  differences_ar: string[];
  requires_review: boolean;
}

export interface ComparisonBatchRecord {
  id: string;
  projectId: string;
  tenderId: string | null;
  estimateVersionNo: number;
  source: "chat" | "boq_import";
  taskPolicyId: string | null;
  taskPolicyVersion: number;
  pinnedProvider: string;
  pinnedModelId: string;
  executionModelId: string | null;
  status: "running" | "awaiting_review" | "partially_applied" | "applied" | "paused_quota" | "failed";
  totalItems: number;
  requestsPlanned: number;
  requestsCompleted: number;
  quotaRemainingHint: string | null;
  parentBatchId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComparisonCandidateFinancials {
  directUnitCost: number | null;
  proposedUnitRate: number | null;
  lineTotalSelling: number | null;
  missingPriceCount: number;
  incompletePricing: boolean;
  priceSources: Array<{
    resourceName: string;
    supplierName: string | null;
    unitPrice: number | null;
    sourceKind: "supplier_quote" | "template_default" | "missing";
  }>;
  uomConflict: boolean;
  scopeConflict: boolean;
}

export interface ComparisonItemRecord {
  id: string;
  batchId: string;
  projectId: string;
  boqItemId: string;
  sheetOrder: number;
  itemNo: string;
  ownerDescription: string;
  ownerUnit: string;
  ownerQuantity: number;
  ownerSpec: string;
  sectionName: string;
  matchStatus: BoqComparisonMatchStatus;
  proposedCandidateId: string | null;
  proposedCandidateVersionId: string | null;
  proposedCandidateCode: string | null;
  proposedCandidateTitle: string | null;
  alternatives: BoqMatchCandidate[];
  evidenceIds: string[];
  differencesAr: string[];
  confidenceScore: number;
  uomConflict: boolean;
  scopeConflict: boolean;
  directUnitCost: number | null;
  proposedUnitRate: number | null;
  lineTotalSelling: number | null;
  existingDirectUnitCost: number | null;
  existingUnitRate: number | null;
  existingLineTotal: number | null;
  missingPriceCount: number;
  incompletePricing: boolean;
  priceSources: Array<{
    resourceName: string;
    supplierName: string | null;
    unitPrice: number | null;
    sourceKind: "supplier_quote" | "template_default" | "missing";
  }>;
  snapshotHash: string;
  reviewDecision: BoqComparisonReviewDecision;
  selectedCandidateId: string | null;
  selectedCandidateVersionId: string | null;
  replaceExistingAnalysis: boolean;
  allowIncompletePricing: boolean;
  decidedBy: string | null;
  decidedAt: string | null;
  applyStatus: "not_applied" | "applied" | "stale_needs_re_review" | "failed";
  applyIdempotencyKey: string | null;
  appliedRecallBatchId: string | null;
  appliedAt: string | null;
  applyError: string | null;
}

export interface ComparisonReviewSummary {
  batch: ComparisonBatchRecord;
  items: ComparisonItemRecord[];
  counts: {
    total: number;
    approved: number;
    rejected: number;
    deferred: number;
    pending: number;
    conflicts: number;
    applied: number;
    stale: number;
  };
}

export function calculateDynamicBatchSize(params: {
  baseBatchSize?: number;
  avgCandidatesPerItem?: number;
  nearOutputLimit?: boolean;
}): number {
  let size = Math.min(25, Math.max(15, params.baseBatchSize ?? 20));
  if ((params.avgCandidatesPerItem ?? 0) > 3 || params.nearOutputLimit) {
    size = Math.max(8, Math.floor(size / 2));
  }
  return size;
}

export function estimateMatchingRequests(totalItems: number, batchSize = 20): number {
  if (totalItems <= 0) return 0;
  return Math.ceil(totalItems / Math.max(1, batchSize));
}

export function classifyBatchRecoveryAction(params: {
  statusCode: number;
  retryAfterSeconds?: number | null;
  attempt?: number;
  maxRetries?: number;
  fallbackAllowed?: boolean;
}): {
  action: "retry_after_delay" | "refresh_catalog_and_review" | "stop_auth_or_permission" | "create_fallback_sub_batch" | "pause_batch";
  waitMs: number;
  reasonAr: string;
} {
  if (params.statusCode === 429) {
    const waitMs = Math.max(1000, Number(params.retryAfterSeconds ?? 15) * 1000);
    return {
      action: params.attempt && params.attempt >= (params.maxRetries ?? 2) ? "pause_batch" : "retry_after_delay",
      waitMs,
      reasonAr: `تجاوز الحصة المؤقت (HTTP 429) — الانتظار ${Math.round(waitMs / 1000)} ث وجدولة المتبقي.`,
    };
  }
  if (params.statusCode === 404) {
    return {
      action: "refresh_catalog_and_review",
      waitMs: 0,
      reasonAr: "النموذج غير موجود أو مسحوب (HTTP 404) — يلزم تحديث الكتالوج ومراجعة اختيار النموذج.",
    };
  }
  if (params.statusCode === 401 || params.statusCode === 403) {
    return {
      action: "stop_auth_or_permission",
      waitMs: 0,
      reasonAr: "فشل الاعتماد أو الصلاحية (HTTP 401/403) — يجب فحص المفتاح وصلاحيات المشروع.",
    };
  }
  if (params.fallbackAllowed && (params.attempt ?? 1) >= (params.maxRetries ?? 2)) {
    return {
      action: "create_fallback_sub_batch",
      waitMs: 0,
      reasonAr: "انقطاع المزود الأساسي — إنشاء دفعة فرعية بالنموذج الاحتياطي المؤهل.",
    };
  }
  return {
    action: "pause_batch",
    waitMs: 0,
    reasonAr: "تعذّر الإكمال مؤقتاً — تم حفظ التقدم لكل بند ويمكن الاستئناف دون تكرار.",
  };
}

/**
 * Validates model matching output strictly against supplied candidates, field citations,
 * UOM consistency, and single-decision-per-item guarantees.
 */
export function validateAiBoqMatchDecision(params: {
  rawDecision: Partial<BoqMatchSchemaDecision>;
  suppliedCandidateIds: string[];
  allowedEvidenceIds: string[];
  ownerUnit?: string | null;
  candidateUnitById?: Record<string, string>;
}): { valid: boolean; sanitized: BoqMatchSchemaDecision; errors: string[] } {
  const errors: string[] = [];
  const itemId = String(params.rawDecision.item_id ?? "").trim();
  const status = params.rawDecision.status;
  const validStatuses: BoqComparisonMatchStatus[] = [
    "EXACT_MATCH",
    "PARTIAL_MATCH",
    "UNIT_MISMATCH",
    "NO_MATCH_FOUND",
  ];
  if (!itemId) errors.push("Missing item_id");
  if (!status || !validStatuses.includes(status)) {
    errors.push(`Invalid match status: ${String(status)}`);
  }

  let candidateId = params.rawDecision.candidate_version_id ?? null;
  if (status === "NO_MATCH_FOUND") {
    candidateId = null;
  } else if (candidateId !== null && !params.suppliedCandidateIds.includes(candidateId)) {
    errors.push(`Invented or out-of-scope candidate_version_id: ${candidateId}`);
    candidateId = null;
  }

  const rawEvidence = Array.isArray(params.rawDecision.evidence) ? params.rawDecision.evidence : [];
  const allowedSet = new Set(params.allowedEvidenceIds);
  const validEvidence: string[] = [];
  for (const ev of rawEvidence) {
    if (allowedSet.has(ev) || ev.startsWith("boq.")) {
      validEvidence.push(ev);
    } else {
      errors.push(`Invalid invented evidence field ID: ${ev}`);
    }
  }

  let effectiveStatus: BoqComparisonMatchStatus =
    status && validStatuses.includes(status) ? status : "NO_MATCH_FOUND";
  let requiresReview = Boolean(params.rawDecision.requires_review);
  const diffs = Array.isArray(params.rawDecision.differences_ar)
    ? params.rawDecision.differences_ar.map(String)
    : [];

  if (candidateId && params.ownerUnit && params.candidateUnitById?.[candidateId]) {
    const candidateUnit = params.candidateUnitById[candidateId]!;
    const conv = previewUomConversion({
      fromUom: candidateUnit,
      toUom: params.ownerUnit,
      quantity: 1,
      unitPrice: 1,
    });
    if (!conv.compatible) {
      effectiveStatus = "UNIT_MISMATCH";
      requiresReview = true;
      if (!diffs.some((d) => d.includes("وحدة"))) {
        diffs.push(`تعارض وحدة القياس (${params.ownerUnit} مقابل ${candidateUnit})`);
      }
    }
  }

  if (effectiveStatus !== "EXACT_MATCH") {
    requiresReview = true;
  }

  return {
    valid: errors.length === 0,
    sanitized: {
      item_id: itemId,
      status: candidateId === null && effectiveStatus !== "UNIT_MISMATCH" ? "NO_MATCH_FOUND" : effectiveStatus,
      candidate_version_id: candidateId,
      evidence: validEvidence.length > 0 ? validEvidence : null,
      differences_ar: diffs,
      requires_review: requiresReview,
    },
    errors,
  };
}

export function validateBoqMatchBatchResponse(params: {
  decisions: Array<Partial<BoqMatchSchemaDecision>>;
  expectedItemIds: string[];
  candidatesByItemId: Record<string, { candidateIds: string[]; evidenceIds: string[]; unitById: Record<string, string>; ownerUnit: string }>;
}): { valid: boolean; decisionsByItemId: Map<string, BoqMatchSchemaDecision>; errors: string[] } {
  const decisionsByItemId = new Map<string, BoqMatchSchemaDecision>();
  const errors: string[] = [];

  for (const raw of params.decisions) {
    const id = String(raw.item_id ?? "").trim();
    if (!id || !params.candidatesByItemId[id]) {
      errors.push(`Unknown item_id in response: ${id}`);
      continue;
    }
    if (decisionsByItemId.has(id)) {
      errors.push(`Duplicate decision for item_id: ${id}`);
      continue;
    }
    const meta = params.candidatesByItemId[id]!;
    const check = validateAiBoqMatchDecision({
      rawDecision: raw,
      suppliedCandidateIds: meta.candidateIds,
      allowedEvidenceIds: meta.evidenceIds,
      ownerUnit: meta.ownerUnit,
      candidateUnitById: meta.unitById,
    });
    if (!check.valid) errors.push(...check.errors);
    decisionsByItemId.set(id, check.sanitized);
  }

  for (const expectedId of params.expectedItemIds) {
    if (!decisionsByItemId.has(expectedId)) {
      errors.push(`Missing decision for item_id: ${expectedId}`);
    }
  }

  return {
    valid: errors.length === 0,
    decisionsByItemId,
    errors,
  };
}

export function buildComparisonSnapshotHash(params: {
  candidateCode: string | null;
  candidateVersionId?: string | null;
  ownerUnit: string;
  ownerQuantity: number;
  directUnitCost: number | null;
  proposedUnitRate: number | null;
  missingPriceCount: number;
}): string {
  return [
    params.candidateCode ?? "none",
    params.candidateVersionId ?? "v1",
    resolveCanonicalUom(params.ownerUnit)?.code ?? params.ownerUnit.trim(),
    Number(params.ownerQuantity || 0).toFixed(4),
    params.directUnitCost === null ? "missing" : params.directUnitCost.toFixed(4),
    params.proposedUnitRate === null ? "missing" : params.proposedUnitRate.toFixed(2),
    String(params.missingPriceCount),
  ].join("|");
}

function findMatchingSupplierRate(
  resourceDesc: string,
  offers: InspectedSupplierQuoteOffer[],
): { unitPrice: number | null; supplierName: string | null } {
  const lower = resourceDesc.toLowerCase();
  const wantReadyMix = lower.includes("خرسانة") || lower.includes("concrete") || lower.includes("ready-mix");
  const matched = offers.find((o) => {
    const d = `${o.specification} ${o.supplierName}`.toLowerCase();
    if (wantReadyMix && (d.includes("خرسانة") || d.includes("concrete") || d.includes("جلف") || d.includes("ready"))) {
      return o.originalUnitPrice > 0;
    }
    return lower.split(/\s+/).some((w) => w.length >= 4 && d.includes(w)) && o.originalUnitPrice > 0;
  });
  return matched ? { unitPrice: matched.originalUnitPrice, supplierName: matched.supplierName } : { unitPrice: null, supplierName: null };
}

export function evaluateCandidateFinancialPreview(params: {
  candidate: BoqMatchCandidate | null;
  template: BreakdownTemplate | undefined;
  ownerUnit: string;
  ownerQuantity: number;
  markups: MarkupSettings;
  quoteOffers?: InspectedSupplierQuoteOffer[] | undefined;
  includePumping?: boolean | undefined;
}): ComparisonCandidateFinancials {
  if (!params.candidate || !params.template) {
    return {
      directUnitCost: null,
      proposedUnitRate: null,
      lineTotalSelling: null,
      missingPriceCount: 1,
      incompletePricing: true,
      priceSources: [],
      uomConflict: false,
      scopeConflict: false,
    };
  }

  const uomConv = previewUomConversion({
    fromUom: params.template.unit,
    toUom: params.ownerUnit,
    quantity: 1,
    unitPrice: 1,
  });
  const uomConflict = !uomConv.compatible;
  const scopeConflict = params.candidate.conflicts.length > 0 || params.candidate.rebarExcludedInTemplate;

  const paInputs: ResourceCostInput[] = [];
  const priceSources: ComparisonCandidateFinancials["priceSources"] = [];
  let missingPriceCount = 0;

  for (const row of params.template.items) {
    const qMatch = findMatchingSupplierRate(row.description_ar || row.description_en || "", params.quoteOffers ?? []);
    const fallbackPrice = row.unit_price > 0 ? row.unit_price : null;
    const resolvedPrice = qMatch.unitPrice ?? fallbackPrice;
    if (resolvedPrice === null || resolvedPrice <= 0) {
      missingPriceCount += 1;
      priceSources.push({
        resourceName: row.description_ar,
        supplierName: null,
        unitPrice: null,
        sourceKind: "missing",
      });
      continue;
    }

    priceSources.push({
      resourceName: row.description_ar,
      supplierName: qMatch.supplierName,
      unitPrice: resolvedPrice,
      sourceKind: qMatch.unitPrice !== null ? "supplier_quote" : "template_default",
    });

    paInputs.push({
      resource_type: row.resource_type,
      material_category: row.material_category ?? "primary",
      quantity: row.quantity * (uomConv.compatible ? uomConv.conversionFactor : 1),
      unit_price: resolvedPrice,
      waste_pct: row.waste_pct ?? 0,
    });
  }

  if (params.includePumping) {
    paInputs.push({
      resource_type: "equipment",
      quantity: 1,
      unit_price: 35,
      waste_pct: 0,
    });
    priceSources.push({
      resourceName: "ضخ خرسانة (مضخة)",
      supplierName: null,
      unitPrice: 35,
      sourceKind: "template_default",
    });
  }

  if (paInputs.length === 0) {
    return {
      directUnitCost: null,
      proposedUnitRate: null,
      lineTotalSelling: null,
      missingPriceCount: Math.max(1, missingPriceCount),
      incompletePricing: true,
      priceSources,
      uomConflict,
      scopeConflict,
    };
  }

  const direct = computeDirectUnitCost(paInputs);
  const phase2 = computePricingPhase2({
    directUnitCost: direct.directUnitCost,
    quantity: params.ownerQuantity,
    markups: params.markups,
  });

  return {
    directUnitCost: direct.directUnitCost,
    proposedUnitRate: phase2.approvedUnitRate,
    lineTotalSelling: phase2.lineSellingPrice,
    missingPriceCount,
    incompletePricing: missingPriceCount > 0,
    priceSources,
    uomConflict,
    scopeConflict,
  };
}

export interface CreateComparisonBatchInput {
  projectId: string;
  tenderId?: string | null;
  estimateVersionNo?: number;
  source: "chat" | "boq_import";
  userId: string;
  taskPolicyId?: string | null;
  taskPolicyVersion?: number;
  pinnedProvider?: string;
  pinnedModelId?: string;
  boqItems: Array<{
    id: string;
    item_no?: string | null;
    description_ar?: string | null;
    description_en?: string | null;
    unit?: string | null;
    quantity?: number | null;
    section_name?: string | null;
    is_group?: boolean | null;
    material_cost?: number | null;
    labor_cost?: number | null;
    equipment_cost?: number | null;
    subcontractor_cost?: number | null;
    quality_control_cost?: number | null;
    selling_unit_price?: number | null;
  }>;
  paAnalyzedIds?: Set<string>;
  markups?: MarkupSettings;
  quoteOffers?: InspectedSupplierQuoteOffer[];
  templates?: BreakdownTemplate[];
}

export async function createBoqComparisonBatch(input: CreateComparisonBatchInput): Promise<ComparisonReviewSummary> {
  const templates = input.templates ?? getAllBreakdownTemplates();
  const templatesByCode = new Map(templates.map((t) => [t.code, t]));
  const markups: MarkupSettings = input.markups ?? {
    indirect_pct: 1,
    overhead_pct: 1,
    risk_pct: 1,
    profit_pct: 1,
    pricing_policy: "additive_v2",
    round_up_rate: true,
  };

  const billable = input.boqItems.filter((b) => !b.is_group && String(b.description_ar ?? b.description_en ?? "").trim());
  const batchSize = calculateDynamicBatchSize({ baseBatchSize: 20 });
  const plannedRequests = estimateMatchingRequests(billable.length, batchSize);
  const now = new Date().toISOString();

  const { data: batchRow, error: batchErr } = await estimationClient
    .from("boq_comparison_batches")
    .insert({
      project_id: input.projectId,
      tender_id: input.tenderId ?? null,
      estimate_version_no: input.estimateVersionNo ?? 1,
      source: input.source,
      task_policy_id: input.taskPolicyId ?? null,
      task_policy_version: input.taskPolicyVersion ?? 1,
      pinned_provider: input.pinnedProvider ?? "taqdiri-server-engine",
      pinned_model_id: input.pinnedModelId ?? "deterministic-matcher-v1",
      execution_model_id: input.pinnedModelId ?? "deterministic-matcher-v1",
      status: "awaiting_review",
      total_items: billable.length,
      requests_planned: plannedRequests,
      requests_completed: plannedRequests,
      created_by: input.userId,
      created_at: now,
      updated_at: now,
    } as any)
    .select("*")
    .single();

  if (batchErr || !batchRow) {
    throw new Error(batchErr?.message || "تعذر إنشاء دفعة مقارنة المقايسة.");
  }

  const batchId = (batchRow as any).id as string;
  const itemRowsToInsert: any[] = [];

  billable.forEach((row, idx) => {
    const qty = Number(row.quantity ?? 0);
    const unit = String(row.unit ?? "");
    const matchRes = matchBoqItemToTemplates({
      boqItemId: row.id,
      itemNo: row.item_no ?? `${idx + 1}`,
      descriptionAr: row.description_ar ?? row.description_en ?? "",
      descriptionEn: row.description_en ?? null,
      unit,
      templates,
    });

    const top = matchRes.topCandidates[0] ?? null;
    const tpl = top ? templatesByCode.get(top.templateCode) : undefined;
    const fin = evaluateCandidateFinancialPreview({
      candidate: top,
      template: tpl,
      ownerUnit: unit,
      ownerQuantity: qty,
      markups,
      quoteOffers: input.quoteOffers,
    });

    const matchStatus: BoqComparisonMatchStatus = !top || matchRes.decisionStatus === "library_gap"
      ? "NO_MATCH_FOUND"
      : fin.uomConflict
        ? "UNIT_MISMATCH"
        : !fin.scopeConflict && top.matchScore >= 85
          ? "EXACT_MATCH"
          : "PARTIAL_MATCH";

    const existingDirect =
      Number(row.material_cost ?? 0) +
      Number(row.labor_cost ?? 0) +
      Number(row.equipment_cost ?? 0) +
      Number(row.subcontractor_cost ?? 0) +
      Number(row.quality_control_cost ?? 0);
    const hasExisting = input.paAnalyzedIds?.has(row.id) || existingDirect > 0;
    const existingRate = hasExisting
      ? Number(row.selling_unit_price ?? computePricingPhase2({ directUnitCost: existingDirect, quantity: qty, markups }).approvedUnitRate)
      : null;

    const snapHash = buildComparisonSnapshotHash({
      candidateCode: top?.templateCode ?? null,
      candidateVersionId: top ? `${top.templateCode}@v1` : null,
      ownerUnit: unit,
      ownerQuantity: qty,
      directUnitCost: fin.directUnitCost,
      proposedUnitRate: fin.proposedUnitRate,
      missingPriceCount: fin.missingPriceCount,
    });

    // MANDATORY PLAN INVARIANT: Every item begins as "pending_decision" even on EXACT_MATCH!
    itemRowsToInsert.push({
      batch_id: batchId,
      project_id: input.projectId,
      boq_item_id: row.id,
      sheet_order: idx + 1,
      item_no: row.item_no ?? `${idx + 1}`,
      owner_description: row.description_ar ?? row.description_en ?? "",
      owner_unit: unit,
      owner_quantity: qty,
      owner_spec: matchRes.profile.finishType === "fair_faced" ? "خرسانة وجه أملس (Fair-Faced)" : matchRes.profile.scope,
      section_name: row.section_name ?? "عام",
      match_status: matchStatus,
      proposed_candidate_id: top?.templateId ?? null,
      proposed_candidate_version_id: top ? `${top.templateCode}@v1` : null,
      proposed_candidate_code: top?.templateCode ?? null,
      proposed_candidate_title: top?.titleAr ?? null,
      alternatives: matchRes.topCandidates,
      evidence_ids: top ? [`boq.description`, `${top.templateCode}.scope`] : [],
      differences_ar: top?.conflicts.length ? top.conflicts : matchStatus === "NO_MATCH_FOUND" ? ["لا يوجد قالب مطابق في المكتبة — متاح للتسعير اليدوي"] : [],
      confidence_score: top?.matchScore ?? 0,
      uom_conflict: fin.uomConflict,
      scope_conflict: fin.scopeConflict,
      direct_unit_cost: fin.directUnitCost,
      proposed_unit_rate: fin.proposedUnitRate,
      line_total_selling: fin.lineTotalSelling,
      existing_direct_unit_cost: hasExisting ? existingDirect : null,
      existing_unit_rate: existingRate,
      existing_line_total: existingRate !== null ? +(existingRate * qty).toFixed(2) : null,
      missing_price_count: fin.missingPriceCount,
      incomplete_pricing: fin.incompletePricing,
      price_sources: fin.priceSources,
      snapshot_hash: snapHash,
      review_decision: "pending_decision",
      selected_candidate_id: top?.templateId ?? null,
      selected_candidate_version_id: top ? `${top.templateCode}@v1` : null,
      replace_existing_analysis: false,
      allow_incomplete_pricing: false,
      apply_status: "not_applied",
      created_at: now,
      updated_at: now,
    });
  });

  if (itemRowsToInsert.length > 0) {
    const { error: itemsErr } = await estimationClient
      .from("boq_comparison_items")
      .insert(itemRowsToInsert);
    if (itemsErr) throw new Error(itemsErr.message);
  }

  return loadBoqComparisonBatch(batchId, { allowedProjectIds: [input.projectId] });
}

function mapBatchRow(r: any): ComparisonBatchRecord {
  return {
    id: r.id,
    projectId: r.project_id,
    tenderId: r.tender_id ?? null,
    estimateVersionNo: Number(r.estimate_version_no ?? 1),
    source: r.source ?? "chat",
    taskPolicyId: r.task_policy_id ?? null,
    taskPolicyVersion: Number(r.task_policy_version ?? 1),
    pinnedProvider: r.pinned_provider ?? "taqdiri-server-engine",
    pinnedModelId: r.pinned_model_id ?? "deterministic-matcher-v1",
    executionModelId: r.execution_model_id ?? null,
    status: r.status ?? "awaiting_review",
    totalItems: Number(r.total_items ?? 0),
    requestsPlanned: Number(r.requests_planned ?? 0),
    requestsCompleted: Number(r.requests_completed ?? 0),
    quotaRemainingHint: r.quota_remaining_hint ?? null,
    parentBatchId: r.parent_batch_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapItemRow(r: any): ComparisonItemRecord {
  return {
    id: r.id,
    batchId: r.batch_id,
    projectId: r.project_id,
    boqItemId: r.boq_item_id,
    sheetOrder: Number(r.sheet_order ?? 0),
    itemNo: r.item_no ?? "",
    ownerDescription: r.owner_description ?? "",
    ownerUnit: r.owner_unit ?? "",
    ownerQuantity: Number(r.owner_quantity ?? 0),
    ownerSpec: r.owner_spec ?? "",
    sectionName: r.section_name ?? "",
    matchStatus: r.match_status ?? "NO_MATCH_FOUND",
    proposedCandidateId: r.proposed_candidate_id ?? null,
    proposedCandidateVersionId: r.proposed_candidate_version_id ?? null,
    proposedCandidateCode: r.proposed_candidate_code ?? null,
    proposedCandidateTitle: r.proposed_candidate_title ?? null,
    alternatives: Array.isArray(r.alternatives) ? r.alternatives : [],
    evidenceIds: Array.isArray(r.evidence_ids) ? r.evidence_ids : [],
    differencesAr: Array.isArray(r.differences_ar) ? r.differences_ar : [],
    confidenceScore: Number(r.confidence_score ?? 0),
    uomConflict: Boolean(r.uom_conflict),
    scopeConflict: Boolean(r.scope_conflict),
    directUnitCost: r.direct_unit_cost !== null && r.direct_unit_cost !== undefined ? Number(r.direct_unit_cost) : null,
    proposedUnitRate: r.proposed_unit_rate !== null && r.proposed_unit_rate !== undefined ? Number(r.proposed_unit_rate) : null,
    lineTotalSelling: r.line_total_selling !== null && r.line_total_selling !== undefined ? Number(r.line_total_selling) : null,
    existingDirectUnitCost: r.existing_direct_unit_cost !== null && r.existing_direct_unit_cost !== undefined ? Number(r.existing_direct_unit_cost) : null,
    existingUnitRate: r.existing_unit_rate !== null && r.existing_unit_rate !== undefined ? Number(r.existing_unit_rate) : null,
    existingLineTotal: r.existing_line_total !== null && r.existing_line_total !== undefined ? Number(r.existing_line_total) : null,
    missingPriceCount: Number(r.missing_price_count ?? 0),
    incompletePricing: Boolean(r.incomplete_pricing),
    priceSources: Array.isArray(r.price_sources) ? r.price_sources : [],
    snapshotHash: r.snapshot_hash ?? "",
    reviewDecision: r.review_decision ?? "pending_decision",
    selectedCandidateId: r.selected_candidate_id ?? null,
    selectedCandidateVersionId: r.selected_candidate_version_id ?? null,
    replaceExistingAnalysis: Boolean(r.replace_existing_analysis),
    allowIncompletePricing: Boolean(r.allow_incomplete_pricing),
    decidedBy: r.decided_by ?? null,
    decidedAt: r.decided_at ?? null,
    applyStatus: r.apply_status ?? "not_applied",
    applyIdempotencyKey: r.apply_idempotency_key ?? null,
    appliedRecallBatchId: r.applied_recall_batch_id ?? null,
    appliedAt: r.applied_at ?? null,
    applyError: r.apply_error ?? null,
  };
}

export async function loadBoqComparisonBatch(
  batchId: string,
  opts?: { allowedProjectIds?: string[] },
): Promise<ComparisonReviewSummary> {
  const { data: batchRow, error: batchErr } = await estimationClient
    .from("boq_comparison_batches")
    .select("*")
    .eq("id", batchId)
    .maybeSingle();

  if (batchErr || !batchRow) {
    throw new Error("دفعة مقارنة المقايسة غير موجودة.");
  }

  const batch = mapBatchRow(batchRow);
  if (opts?.allowedProjectIds && !opts.allowedProjectIds.includes(batch.projectId)) {
    throw new Error("Forbidden: ليس لديك صلاحية الوصول إلى دفعة المقارنة لهذا المشروع.");
  }

  const { data: itemRows, error: itemErr } = await estimationClient
    .from("boq_comparison_items")
    .select("*")
    .eq("batch_id", batchId)
    .order("sheet_order", { ascending: true });

  if (itemErr) throw new Error(itemErr.message);

  const items = (itemRows ?? []).map(mapItemRow);
  return {
    batch,
    items,
    counts: {
      total: items.length,
      approved: items.filter((i) => i.reviewDecision === "approved").length,
      rejected: items.filter((i) => i.reviewDecision === "rejected").length,
      deferred: items.filter((i) => i.reviewDecision === "deferred").length,
      pending: items.filter((i) => i.reviewDecision === "pending_decision").length,
      conflicts: items.filter((i) => i.uomConflict || i.scopeConflict).length,
      applied: items.filter((i) => i.applyStatus === "applied").length,
      stale: items.filter((i) => i.applyStatus === "stale_needs_re_review").length,
    },
  };
}

export async function updateComparisonItemDecision(params: {
  itemId: string;
  batchId: string;
  decision: BoqComparisonReviewDecision;
  userId: string;
  replaceExistingAnalysis?: boolean;
  allowIncompletePricing?: boolean;
}): Promise<void> {
  const now = new Date().toISOString();
  const patch: Record<string, any> = {
    review_decision: params.decision,
    decided_by: params.userId,
    decided_at: now,
    updated_at: now,
  };
  if (params.replaceExistingAnalysis !== undefined) {
    patch["replace_existing_analysis"] = params.replaceExistingAnalysis;
  }
  if (params.allowIncompletePricing !== undefined) {
    patch["allow_incomplete_pricing"] = params.allowIncompletePricing;
  }
  if (params.decision === "approved") {
    patch["apply_status"] = "not_applied";
    patch["apply_error"] = null;
  }

  const { error } = await estimationClient
    .from("boq_comparison_items")
    .update(patch as any)
    .eq("id", params.itemId)
    .eq("batch_id", params.batchId);

  if (error) throw new Error(error.message);
}

export async function switchComparisonItemAlternative(params: {
  itemId: string;
  batchId: string;
  candidate: BoqMatchCandidate;
  ownerUnit: string;
  ownerQuantity: number;
  markups: MarkupSettings;
  quoteOffers?: InspectedSupplierQuoteOffer[] | undefined;
  templates?: BreakdownTemplate[] | undefined;
}): Promise<void> {
  const templates = params.templates ?? getAllBreakdownTemplates();
  const tpl = templates.find((t) => t.code === params.candidate.templateCode);
  const fin = evaluateCandidateFinancialPreview({
    candidate: params.candidate,
    template: tpl,
    ownerUnit: params.ownerUnit,
    ownerQuantity: params.ownerQuantity,
    markups: params.markups,
    quoteOffers: params.quoteOffers,
  });

  const snapHash = buildComparisonSnapshotHash({
    candidateCode: params.candidate.templateCode,
    candidateVersionId: `${params.candidate.templateCode}@v1`,
    ownerUnit: params.ownerUnit,
    ownerQuantity: params.ownerQuantity,
    directUnitCost: fin.directUnitCost,
    proposedUnitRate: fin.proposedUnitRate,
    missingPriceCount: fin.missingPriceCount,
  });

  const { error } = await estimationClient
    .from("boq_comparison_items")
    .update({
      selected_candidate_id: params.candidate.templateId,
      selected_candidate_version_id: `${params.candidate.templateCode}@v1`,
      proposed_candidate_id: params.candidate.templateId,
      proposed_candidate_code: params.candidate.templateCode,
      proposed_candidate_title: params.candidate.titleAr,
      uom_conflict: fin.uomConflict,
      scope_conflict: fin.scopeConflict,
      direct_unit_cost: fin.directUnitCost,
      proposed_unit_rate: fin.proposedUnitRate,
      line_total_selling: fin.lineTotalSelling,
      missing_price_count: fin.missingPriceCount,
      incomplete_pricing: fin.incompletePricing,
      price_sources: fin.priceSources,
      snapshot_hash: snapHash,
      review_decision: "pending_decision",
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", params.itemId)
    .eq("batch_id", params.batchId);

  if (error) throw new Error(error.message);
}

export async function bulkApproveSelectedComparisonItems(params: {
  batchId: string;
  selectedItemIds: string[];
  userId: string;
}): Promise<{ approvedCount: number; excludedConflictsCount: number }> {
  const summary = await loadBoqComparisonBatch(params.batchId);
  const selectedSet = new Set(params.selectedItemIds);
  let approvedCount = 0;
  let excludedConflictsCount = 0;

  for (const item of summary.items) {
    if (!selectedSet.has(item.id)) continue;
    if (item.uomConflict || item.scopeConflict || item.matchStatus === "NO_MATCH_FOUND") {
      excludedConflictsCount += 1;
      continue;
    }
    await updateComparisonItemDecision({
      itemId: item.id,
      batchId: params.batchId,
      decision: "approved",
      userId: params.userId,
    });
    approvedCount += 1;
  }

  return { approvedCount, excludedConflictsCount };
}

export async function applyApprovedComparisonBatch(params: {
  batchId: string;
  projectId: string;
  userId: string;
  allowedProjectIds?: string[];
  markups?: MarkupSettings | undefined;
  latestQuoteOffers?: InspectedSupplierQuoteOffer[] | undefined;
  templates?: BreakdownTemplate[] | undefined;
}): Promise<{
  appliedCount: number;
  skippedIdempotentCount: number;
  staleReturnedCount: number;
  blockedConflictOrMissingCount: number;
  staleItemIds: string[];
}> {
  const summary = await loadBoqComparisonBatch(params.batchId, {
    allowedProjectIds: params.allowedProjectIds ?? [params.projectId],
  });

  if (summary.batch.projectId !== params.projectId) {
    throw new Error("Forbidden: الدفعة لا تنتمي إلى المشروع المحدد.");
  }

  const templates = params.templates ?? getAllBreakdownTemplates();
  const markups: MarkupSettings = params.markups ?? {
    indirect_pct: 1,
    overhead_pct: 1,
    risk_pct: 1,
    profit_pct: 1,
    pricing_policy: "additive_v2",
    round_up_rate: true,
  };

  let appliedCount = 0;
  let skippedIdempotentCount = 0;
  let staleReturnedCount = 0;
  let blockedConflictOrMissingCount = 0;
  const staleItemIds: string[] = [];

  for (const item of summary.items) {
    // Only apply rows explicitly approved by the pricing engineer!
    if (item.reviewDecision !== "approved") continue;

    // Idempotency guard: never re-apply an already-applied row
    const idempotencyKey = `${params.batchId}:${item.boqItemId}`;
    if (item.applyStatus === "applied" && item.applyIdempotencyKey === idempotencyKey) {
      skippedIdempotentCount += 1;
      continue;
    }

    // Conflict / explicit replacement checks
    if (item.uomConflict || (item.existingDirectUnitCost !== null && !item.replaceExistingAnalysis)) {
      blockedConflictOrMissingCount += 1;
      continue;
    }

    const cand =
      item.alternatives.find((a) => a.templateId === (item.selectedCandidateId ?? item.proposedCandidateId)) ??
      item.alternatives[0] ??
      null;
    const tpl = cand ? templates.find((t) => t.code === cand.templateCode) : undefined;
    if (!cand || !tpl) {
      blockedConflictOrMissingCount += 1;
      continue;
    }

    // Freshness check against current supplier quote prices / template / qty before write
    const freshFin = evaluateCandidateFinancialPreview({
      candidate: cand,
      template: tpl,
      ownerUnit: item.ownerUnit,
      ownerQuantity: item.ownerQuantity,
      markups,
      quoteOffers: params.latestQuoteOffers,
    });
    const freshHash = buildComparisonSnapshotHash({
      candidateCode: cand.templateCode,
      candidateVersionId: `${cand.templateCode}@v1`,
      ownerUnit: item.ownerUnit,
      ownerQuantity: item.ownerQuantity,
      directUnitCost: freshFin.directUnitCost,
      proposedUnitRate: freshFin.proposedUnitRate,
      missingPriceCount: freshFin.missingPriceCount,
    });

    if (item.snapshotHash && freshHash !== item.snapshotHash) {
      staleReturnedCount += 1;
      staleItemIds.push(item.boqItemId);
      const oldRate = item.proposedUnitRate ?? 0;
      const newRate = freshFin.proposedUnitRate ?? 0;
      await estimationClient
        .from("boq_comparison_items")
        .update({
          apply_status: "stale_needs_re_review",
          review_decision: "pending_decision",
          direct_unit_cost: freshFin.directUnitCost,
          proposed_unit_rate: freshFin.proposedUnitRate,
          line_total_selling: freshFin.lineTotalSelling,
          missing_price_count: freshFin.missingPriceCount,
          incomplete_pricing: freshFin.incompletePricing,
          price_sources: freshFin.priceSources,
          snapshot_hash: freshHash,
          apply_error: `تغيّر سعر المورد أو المعطيات من ${oldRate.toFixed(2)} إلى ${newRate.toFixed(2)} ر.س — يلزم اعتماد المعاينة المحدّثة.`,
          updated_at: new Date().toISOString(),
        } as any)
        .eq("id", item.id);
      continue;
    }

    if (freshFin.incompletePricing && !item.allowIncompletePricing) {
      blockedConflictOrMissingCount += 1;
      continue;
    }

    // Prevent duplicate PA rows if an earlier attempt inserted them
    const { data: existingPaRows } = await estimationClient
      .from("price_analysis_items")
      .select("id, recall_batch_id")
      .eq("project_id", params.projectId)
      .eq("boq_item_id", item.boqItemId);

    if ((existingPaRows ?? []).some((r: any) => r.recall_batch_id === idempotencyKey)) {
      skippedIdempotentCount += 1;
      continue;
    }

    if ((existingPaRows ?? []).length > 0 && item.replaceExistingAnalysis) {
      await estimationClient
        .from("price_analysis_items")
        .delete()
        .eq("project_id", params.projectId)
        .eq("boq_item_id", item.boqItemId);
    }

    const conv = previewUomConversion({
      fromUom: tpl.unit,
      toUom: item.ownerUnit,
      quantity: 1,
      unitPrice: 1,
    });
    const rowsToInsert = tpl.items
      .filter((r) => freshFin.priceSources.some((ps) => ps.resourceName === r.description_ar && ps.unitPrice !== null))
      .map((r) => {
        const ps = freshFin.priceSources.find((p) => p.resourceName === r.description_ar)!;
        const unitPrice = ps.unitPrice ?? r.unit_price;
        const netQty = r.quantity * (conv.compatible ? conv.conversionFactor : 1);
        const grossQty = netQty * (1 + (r.waste_pct || 0) / 100);
        return {
          project_id: params.projectId,
          boq_item_id: item.boqItemId,
          user_id: params.userId,
          resource_type: r.resource_type,
          material_category: r.material_category ?? "primary",
          description_ar: r.description_ar,
          unit: r.unit,
          quantity: netQty,
          waste_pct: r.waste_pct ?? 0,
          unit_price: unitPrice,
          total_cost: +(grossQty * unitPrice).toFixed(4),
          recall_batch_id: idempotencyKey,
          manually_modified_after_recall: false,
        };
      });

    if (rowsToInsert.length > 0) {
      const { error: paErr } = await estimationClient.from("price_analysis_items").insert(rowsToInsert as any);
      if (paErr) throw new Error(paErr.message);
    }

    await estimationClient
      .from("boq_items")
      .update({
        pricing_status: freshFin.incompletePricing ? "incomplete" : "draft",
        rate_source: freshFin.incompletePricing ? "incomplete_template" : "comparison_review_batch",
        updated_at: new Date().toISOString(),
      } as any)
      .eq("id", item.boqItemId);

    await estimationClient
      .from("boq_comparison_items")
      .update({
        apply_status: "applied",
        apply_idempotency_key: idempotencyKey,
        applied_recall_batch_id: params.batchId,
        applied_at: new Date().toISOString(),
        apply_error: null,
        updated_at: new Date().toISOString(),
      } as any)
      .eq("id", item.id);

    appliedCount += 1;
  }

  const nextStatus =
    staleReturnedCount > 0 || blockedConflictOrMissingCount > 0
      ? "partially_applied"
      : appliedCount > 0 || skippedIdempotentCount > 0
        ? "applied"
        : "awaiting_review";

  await estimationClient
    .from("boq_comparison_batches")
    .update({ status: nextStatus, updated_at: new Date().toISOString() } as any)
    .eq("id", params.batchId);

  return {
    appliedCount,
    skippedIdempotentCount,
    staleReturnedCount,
    blockedConflictOrMissingCount,
    staleItemIds,
  };
}
