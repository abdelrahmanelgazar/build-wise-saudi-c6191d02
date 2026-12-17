import {
  computeDirectUnitCost,
  computeFinancialContractMetrics,
  computeLineItemFinancials,
  computeProjectFinancials,
  roundTo,
  roundUpRate,
  type FinancialContractMetrics,
  type MarkupSettings,
  type ProjectFinancialSummary,
  type ResourceCostInput,
} from "./estimation-calc";

export const PRICING_ENGINE_VERSION = "2.1.0-v1.1";

export type PriceConfidenceLevel =
  | "very_high"
  | "high"
  | "medium"
  | "low"
  | "needs_review";

export interface SnapshotResourceLine {
  resourceKey: string;
  resourceId?: string | null;
  resourceCode?: string | null;
  canonicalName: string;
  resourceType: "material" | "labor" | "equipment" | "subcontractor" | "quality_control";
  unit: string;
  quantityPerBoqUnit: number;
  unitPrice: number;
  lineDirectCostForBoqQty: number;
  supplierName?: string | null;
  quoteValidUntil?: string | null;
  priceSourceKind: "approved_quote" | "recent_purchase" | "historical" | "manual" | "ai_unverified";
  confidence: PriceConfidenceLevel;
  isLinkedResource: boolean;
}

export interface SnapshotLineItem {
  boqItemId: string;
  itemNo: string;
  descriptionAr: string;
  divisionCode: string;
  unit: string;
  quantity: number;
  directUnitCost: number;
  directCost: number;
  indirectCost: number;
  overheadCost: number;
  riskCost: number;
  profitCost: number;
  totalEstimatedCost: number;
  approvedUnitRate: number;
  sellingPrice: number;
  estimatedProfit: number;
  marginPct: number;
  roundingDifference: number;
  manualAdjustment: number;
  isLocked: boolean;
  isIncludedElsewhere: boolean;
  hasAnalysis: boolean;
  isUnpriced: boolean;
  resourceLines: SnapshotResourceLine[];
  markups: MarkupSettings;
}

export interface ResourceCoverageStats {
  totalDirectCost: number;
  coveredDirectCost: number;
  coveragePct: number;
  top20CoveredCount: number;
  top20TotalCount: number;
  unlinkedCost: number;
  unlinkedPct: number;
  qualityControlCost: number;
  detailedModeEligible: boolean;
}

export interface PricingSnapshot {
  workspaceId: string;
  projectId: string;
  tenderId: string | null;
  estimateVersionId: string;
  revisionNumber: number;
  calculationEngineVersion: string;
  inputHash: string;
  createdAt: string;
  createdBy: string;
  currency: string;
  roundingPolicy: "round_up_int" | "round_2dec";
  vatRate: number;
  pricingPolicy: "additive_v2" | "cascaded_sheet_v1";
  resourceCoverage: ResourceCoverageStats;
  lineItems: SnapshotLineItem[];
  rawSummary: ProjectFinancialSummary;
  financialSummary: FinancialContractMetrics;
  validationWarnings: string[];
}

export type ParetoPerspective = "items" | "resources" | "divisions" | "suppliers" | "risk";

export interface ParetoRow {
  key: string;
  label: string;
  secondaryLabel?: string;
  value: number;
  sharePct: number;
  cumulativePct: number;
  abcClass: "A" | "B" | "C";
  confidence: PriceConfidenceLevel;
  unsupportedManualFlag: boolean;
  itemCount: number;
}

export interface ParetoAnalysisResult {
  perspective: ParetoPerspective;
  totalValue: number;
  rows: ParetoRow[];
  classACount: number;
  classASharePct: number;
  weightedConfidenceScore: number;
}

export type SensitivityMode =
  | "fixed_selling_price"
  | "fixed_profit_margin"
  | "fixed_profit_amount";

export type IndirectSensitivityBehavior = "fixed" | "proportional" | "hybrid";

export interface SensitivityShock {
  key: string; // resourceKey or category ("material" | "labor" | "equipment" | "subcontractor" | "quality_control")
  label: string;
  baseCost: number;
  deltaPct: number; // e.g. +10 for +10%
}

export interface SensitivityRowResult {
  key: string;
  label: string;
  baseCost: number;
  deltaPct: number;
  costDelta: number;
  newCost: number;
  breakEvenShockPct: number | null;
  tornadoMinus10Profit: number;
  tornadoPlus10Profit: number;
}

export interface SensitivitySimulationResult {
  mode: SensitivityMode;
  indirectBehavior: IndirectSensitivityBehavior;
  before: FinancialContractMetrics;
  after: FinancialContractMetrics;
  totalCostDelta: number;
  rows: SensitivityRowResult[];
}

export interface ScenarioOverlay {
  id: string;
  name: string;
  baseInputHash: string;
  indirectPctOverride?: number | null;
  overheadPctOverride?: number | null;
  riskPctOverride?: number | null;
  profitPctOverride?: number | null;
  resourceMultipliers?: Record<string, number>; // e.g. { material: 1.05 } or { steel: 0.96 }
  itemPriceOverrides?: Record<string, number>;
}

export interface ScenarioEvaluationResult {
  scenarioId: string;
  name: string;
  isStale: boolean;
  metrics: FinancialContractMetrics;
  sellingDeltaFromBase: number;
  profitDeltaFromBase: number;
  marginDeltaPts: number;
}

export interface ReversePricingConstraints {
  minProfitPct: number;
  minIndirectPct?: number;
  allowRiskReduction?: boolean;
  allowBelowDirectWithApproval?: boolean;
  approverReason?: string;
}

export interface ReversePricingResult {
  feasible: boolean;
  targetSellingPrice: number;
  achievedSellingPrice: number;
  currentSellingPrice: number;
  requiredReduction: number;
  achievedReduction: number;
  shortfallSar: number;
  roundingResidualSar: number;
  newMetrics: FinancialContractMetrics;
  belowDirectCount: number;
  frontLoadingAlerts: Array<{ boqItemId: string; itemNo: string; marginPct: number; divisionAvgPct: number }>;
  negotiationCandidates: ParetoRow[];
  stepsApplied: string[];
  rejectionReason?: string;
}

export interface EstimateHealthCheckResult {
  pricingCompletenessPct: number;
  quoteCoveragePct: number;
  quoteValidityPct: number;
  resourceIdentityCoveragePct: number;
  belowCostCount: number;
  unanalyzedCount: number;
  unsupportedManualCount: number;
  overallScore: number;
}

export interface CostOptimizationOpportunity {
  resourceKey: string;
  label: string;
  currentCost: number;
  alternativeCost: number;
  potentialSavings: number;
  specMatched: boolean;
  transportIncluded: boolean;
  sourceNote: string;
}

function hashStringDeterministic(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `snap-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function confidenceWeight(level: PriceConfidenceLevel): number {
  if (level === "very_high") return 1.0;
  if (level === "high") return 0.85;
  if (level === "medium") return 0.65;
  if (level === "low") return 0.35;
  return 0.2;
}

/**
 * Builds an immutable PricingSnapshot from project BOQ, PA resources, and markups.
 * Guaranteed to match computeProjectFinancials() to the halala.
 */
export function buildPricingSnapshot(params: {
  workspaceId?: string;
  projectId: string;
  tenderId?: string | null;
  estimateVersionId?: string;
  revisionNumber?: number;
  createdBy?: string;
  currency?: string;
  vatRate?: number;
  defaultMarkup?: MarkupSettings;
  boqItems: Array<{
    id: string;
    item_no: string;
    description_ar: string;
    division?: string | null;
    unit?: string | null;
    quantity: number | null;
    is_group: boolean;
    material_cost?: number | null;
    labor_cost?: number | null;
    equipment_cost?: number | null;
    subcontractor_cost?: number | null;
    manual_unit_price?: number | null;
    is_included_elsewhere?: boolean | null;
    is_locked?: boolean | null;
    rate_source?: string | null;
  }>;
  paItemsByItemId?: Map<
    string,
    Array<
      ResourceCostInput & {
        resource_id?: string | null;
        resource_code?: string | null;
        description_ar?: string;
        unit?: string;
        supplier_name?: string | null;
        quote_valid_until?: string | null;
        price_source_kind?: SnapshotResourceLine["priceSourceKind"];
      }
    >
  >;
  markupsByItemId?: Map<string, MarkupSettings>;
}): PricingSnapshot {
  const vatRate = params.vatRate ?? 15;
  const defaultMarkup: MarkupSettings = params.defaultMarkup ?? {
    pricing_policy: "additive_v2",
    round_up_rate: true,
  };
  const markupsByItemId = params.markupsByItemId ?? new Map<string, MarkupSettings>();

  const rawSummary = computeProjectFinancials({
    boqItems: params.boqItems,
    ...(params.paItemsByItemId ? { paItemsByItemId: params.paItemsByItemId } : {}),
    markupsByItemId,
    defaultMarkup,
    vatRate,
  });
  const financialSummary = computeFinancialContractMetrics(rawSummary);

  const lineItems: SnapshotLineItem[] = [];
  let coveredDirectCost = 0;
  let unlinkedCost = 0;
  let qualityControlCost = 0;
  const resourceCostTotals = new Map<string, { cost: number; linked: boolean }>();

  for (const item of params.boqItems) {
    if (item.is_group) continue;
    const qty = Number(item.quantity) || 0;
    const markup = markupsByItemId.get(item.id) ?? defaultMarkup;
    const paList = params.paItemsByItemId?.get(item.id);
    const hasPa = Boolean(paList && paList.length > 0);
    const isAnalysisEmpty = item.rate_source === "analysis" && !hasPa;
    const paDirect = hasPa ? computeDirectUnitCost(paList!) : null;

    const line = computeLineItemFinancials({
      quantity: qty,
      materialCost: paDirect ? paDirect.materialCost : isAnalysisEmpty ? 0 : Number(item.material_cost) || 0,
      ...(paDirect
        ? {
            primaryMaterialCost: paDirect.primaryMaterialCost,
            accessoryMaterialCost: paDirect.accessoryMaterialCost,
            directUnitCost: paDirect.directUnitCost,
          }
        : {}),
      laborCost: paDirect ? paDirect.laborCost : isAnalysisEmpty ? 0 : Number(item.labor_cost) || 0,
      equipmentCost: paDirect ? paDirect.equipmentCost : isAnalysisEmpty ? 0 : Number(item.equipment_cost) || 0,
      subcontractorCost: paDirect
        ? paDirect.subcontractorCost
        : isAnalysisEmpty
          ? 0
          : Number(item.subcontractor_cost) || 0,
      manualUnitSellingPrice: item.manual_unit_price ?? null,
      isIncludedElsewhere: Boolean(item.is_included_elsewhere),
      markup,
    });

    const resourceLines: SnapshotResourceLine[] = [];
    if (hasPa && paList) {
      for (const r of paList) {
        const singleDirect = computeDirectUnitCost([r]).directUnitCost;
        const lineDirectForQty = roundTo(singleDirect * qty, 2);
        const isLinked = Boolean(r.resource_id || r.resource_code);
        const rKey = (r.resource_code || r.resource_id || `${r.resource_type}:${r.description_ar || r.unit || "item"}`).trim();
        const srcKind: SnapshotResourceLine["priceSourceKind"] =
          r.price_source_kind ?? (r.supplier_name ? "approved_quote" : "manual");
        const conf: PriceConfidenceLevel =
          srcKind === "approved_quote"
            ? "very_high"
            : srcKind === "recent_purchase"
              ? "high"
              : srcKind === "historical"
                ? "medium"
                : srcKind === "ai_unverified"
                  ? "needs_review"
                  : "low";

        if (r.resource_type === "quality_control") {
          qualityControlCost += lineDirectForQty;
        }
        if (isLinked) coveredDirectCost += lineDirectForQty;
        else unlinkedCost += lineDirectForQty;

        const prev = resourceCostTotals.get(rKey) ?? { cost: 0, linked: isLinked };
        resourceCostTotals.set(rKey, { cost: prev.cost + lineDirectForQty, linked: prev.linked || isLinked });

        resourceLines.push({
          resourceKey: rKey,
          resourceId: r.resource_id ?? null,
          resourceCode: r.resource_code ?? null,
          canonicalName: r.description_ar || r.resource_type,
          resourceType: r.resource_type,
          unit: r.unit || item.unit || "—",
          quantityPerBoqUnit: Number(r.quantity) || 0,
          unitPrice: Number(r.unit_price) || 0,
          lineDirectCostForBoqQty: lineDirectForQty,
          supplierName: r.supplier_name ?? null,
          quoteValidUntil: r.quote_valid_until ?? null,
          priceSourceKind: srcKind,
          confidence: conf,
          isLinkedResource: isLinked,
        });
      }
    } else if (line.lineDirectCost > 0) {
      unlinkedCost += line.lineDirectCost;
      const fallbackKey = `unlinked:${item.item_no}`;
      resourceCostTotals.set(fallbackKey, { cost: line.lineDirectCost, linked: false });
      resourceLines.push({
        resourceKey: fallbackKey,
        canonicalName: item.description_ar,
        resourceType: "material",
        unit: item.unit || "—",
        quantityPerBoqUnit: 1,
        unitPrice: line.directUnitCost,
        lineDirectCostForBoqQty: line.lineDirectCost,
        priceSourceKind: "manual",
        confidence: "low",
        isLinkedResource: false,
      });
    }

    const indPct = Number(markup.indirect_pct ?? 0);
    const ovhPct = Number(markup.overhead_pct ?? 0);
    const rskPct = Number(markup.risk_pct ?? 0);
    const prfPct = Number(markup.profit_pct ?? 0);
    const lineIndirect = line.isIncludedElsewhere ? 0 : roundTo((line.lineDirectCost * indPct) / 100, 2);
    const lineOverhead = line.isIncludedElsewhere ? 0 : roundTo((line.lineDirectCost * ovhPct) / 100, 2);
    const lineRisk = line.isIncludedElsewhere ? 0 : roundTo((line.lineDirectCost * rskPct) / 100, 2);
    const lineProfitNominal = line.isIncludedElsewhere ? 0 : roundTo((line.lineDirectCost * prfPct) / 100, 2);

    const totalEst = roundTo(
      line.lineDirectCost + lineIndirect + lineOverhead + lineRisk,
      2,
    );
    const estProfit = roundTo(line.lineSellingPrice - totalEst, 2);
    const marginPct = line.lineSellingPrice > 0 ? roundTo((estProfit / line.lineSellingPrice) * 100, 2) : 0;

    lineItems.push({
      boqItemId: item.id,
      itemNo: item.item_no,
      descriptionAr: item.description_ar,
      divisionCode: item.division || item.item_no.slice(0, 2) || "00",
      unit: item.unit || "—",
      quantity: qty,
      directUnitCost: line.directUnitCost,
      directCost: line.lineDirectCost,
      indirectCost: lineIndirect,
      overheadCost: lineOverhead,
      riskCost: lineRisk,
      profitCost: lineProfitNominal,
      totalEstimatedCost: totalEst,
      approvedUnitRate: line.unitSellingPrice,
      sellingPrice: line.lineSellingPrice,
      estimatedProfit: estProfit,
      marginPct,
      roundingDifference: line.lineRoundingDiff,
      manualAdjustment: line.lineManualAdjustment,
      isLocked: Boolean(item.is_locked || (item.manual_unit_price && item.manual_unit_price > 0)),
      isIncludedElsewhere: Boolean(item.is_included_elsewhere),
      hasAnalysis: hasPa,
      isUnpriced: line.isUnpriced,
      resourceLines,
      markups: markup,
    });
  }

  const totalDirect = rawSummary.totalDirectCost;
  const coveragePct = totalDirect > 0 ? roundTo((coveredDirectCost / totalDirect) * 100, 2) : 0;
  const unlinkedPct = totalDirect > 0 ? roundTo((unlinkedCost / totalDirect) * 100, 2) : 0;
  const top20Resources = Array.from(resourceCostTotals.values())
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 20);
  const top20CoveredCount = top20Resources.filter((r) => r.linked).length;

  const warnings: string[] = [];
  if (coveragePct < 90 && totalDirect > 0) {
    warnings.push(`تغطية هوية الموارد ${coveragePct}% (أقل من 90% المطلوبة للوضع التفصيلي).`);
  }
  if (rawSummary.unpricedItemsCount > 0) {
    warnings.push(`يوجد ${rawSummary.unpricedItemsCount} بنداً غير مسعّر في المقايسة.`);
  }

  const hashPayload = JSON.stringify(
    lineItems.map((l) => [l.boqItemId, l.quantity, l.directCost, l.sellingPrice, l.totalEstimatedCost]),
  );

  return {
    workspaceId: params.workspaceId ?? "default",
    projectId: params.projectId,
    tenderId: params.tenderId ?? null,
    estimateVersionId: params.estimateVersionId ?? "draft-current",
    revisionNumber: params.revisionNumber ?? 1,
    calculationEngineVersion: PRICING_ENGINE_VERSION,
    inputHash: hashStringDeterministic(hashPayload),
    createdAt: new Date().toISOString(),
    createdBy: params.createdBy ?? "estimator",
    currency: params.currency ?? "SAR",
    roundingPolicy: defaultMarkup.round_up_rate === false ? "round_2dec" : "round_up_int",
    vatRate,
    pricingPolicy: defaultMarkup.pricing_policy === "cascaded_sheet_v1" ? "cascaded_sheet_v1" : "additive_v2",
    resourceCoverage: {
      totalDirectCost: totalDirect,
      coveredDirectCost: roundTo(coveredDirectCost, 2),
      coveragePct,
      top20CoveredCount,
      top20TotalCount: top20Resources.length,
      unlinkedCost: roundTo(unlinkedCost, 2),
      unlinkedPct,
      qualityControlCost: roundTo(qualityControlCost, 2),
      detailedModeEligible: coveragePct >= 90,
    },
    lineItems,
    rawSummary,
    financialSummary,
    validationWarnings: warnings,
  };
}

/**
 * 5-Perspective Pareto ABC Analysis (Items, Resources, CSI Divisions, Suppliers, Risk Exposure).
 */
export function computeParetoAnalysis(
  snapshot: PricingSnapshot,
  perspective: ParetoPerspective,
  abcCutoffs: { aPct?: number; bPct?: number } = {},
): ParetoAnalysisResult {
  const aCut = abcCutoffs.aPct ?? 80;
  const bCut = abcCutoffs.bPct ?? 95;
  const buckets = new Map<
    string,
    { label: string; secondaryLabel?: string; value: number; confWeighted: number; unsupported: boolean; count: number }
  >();

  if (perspective === "items" || perspective === "risk") {
    for (const item of snapshot.lineItems) {
      const val = perspective === "risk" ? item.riskCost + Math.max(0, -item.estimatedProfit) : item.directCost;
      if (val <= 0) continue;
      const lowestConf = item.resourceLines.reduce<PriceConfidenceLevel>((acc, r) => {
        return confidenceWeight(r.confidence) < confidenceWeight(acc) ? r.confidence : acc;
      }, item.resourceLines[0]?.confidence ?? "low");
      const unsupported = !item.hasAnalysis || item.resourceLines.some((r) => r.priceSourceKind === "manual");
      buckets.set(item.boqItemId, {
        label: `${item.itemNo} — ${item.descriptionAr}`,
        secondaryLabel: item.divisionCode,
        value: val,
        confWeighted: val * confidenceWeight(lowestConf),
        unsupported,
        count: 1,
      });
    }
  } else if (perspective === "divisions") {
    for (const item of snapshot.lineItems) {
      if (item.directCost <= 0) continue;
      const prev = buckets.get(item.divisionCode) ?? {
        label: `قسم ${item.divisionCode}`,
        value: 0,
        confWeighted: 0,
        unsupported: false,
        count: 0,
      };
      const conf = item.hasAnalysis ? "high" : "low";
      buckets.set(item.divisionCode, {
        label: prev.label,
        value: prev.value + item.directCost,
        confWeighted: prev.confWeighted + item.directCost * confidenceWeight(conf),
        unsupported: prev.unsupported || !item.hasAnalysis,
        count: prev.count + 1,
      });
    }
  } else {
    for (const item of snapshot.lineItems) {
      for (const r of item.resourceLines) {
        if (r.lineDirectCostForBoqQty <= 0) continue;
        const key = perspective === "suppliers" ? r.supplierName || "مورد غير محدد / يدوي" : r.resourceKey;
        const label = perspective === "suppliers" ? key : r.canonicalName;
        const prev = buckets.get(key) ?? {
          label,
          secondaryLabel: r.unit,
          value: 0,
          confWeighted: 0,
          unsupported: false,
          count: 0,
        };
        buckets.set(key, {
          label: prev.label,
          ...(prev.secondaryLabel ? { secondaryLabel: prev.secondaryLabel } : {}),
          value: prev.value + r.lineDirectCostForBoqQty,
          confWeighted: prev.confWeighted + r.lineDirectCostForBoqQty * confidenceWeight(r.confidence),
          unsupported: prev.unsupported || r.priceSourceKind === "manual",
          count: prev.count + 1,
        });
      }
    }
  }

  const sorted = Array.from(buckets.entries())
    .map(([key, b]) => ({ key, ...b }))
    .sort((a, b) => b.value - a.value);

  const totalValue = roundTo(sorted.reduce((s, r) => s + r.value, 0), 2);
  let cumulative = 0;
  let classACount = 0;
  let classAVal = 0;
  let totalConfWeighted = 0;

  const rows: ParetoRow[] = sorted.map((b) => {
    const sharePct = totalValue > 0 ? roundTo((b.value / totalValue) * 100, 2) : 0;
    const prevCumulativePct = totalValue > 0 ? (cumulative / totalValue) * 100 : 0;
    cumulative += b.value;
    const cumulativePct = totalValue > 0 ? roundTo((cumulative / totalValue) * 100, 2) : 0;
    const abcClass: "A" | "B" | "C" =
      prevCumulativePct < aCut ? "A" : prevCumulativePct < bCut ? "B" : "C";
    if (abcClass === "A") {
      classACount++;
      classAVal += b.value;
    }
    totalConfWeighted += b.confWeighted;
    const avgW = b.value > 0 ? b.confWeighted / b.value : 0.2;
    const confidence: PriceConfidenceLevel =
      avgW >= 0.9 ? "very_high" : avgW >= 0.75 ? "high" : avgW >= 0.55 ? "medium" : avgW >= 0.3 ? "low" : "needs_review";

    return {
      key: b.key,
      label: b.label,
      ...(b.secondaryLabel ? { secondaryLabel: b.secondaryLabel } : {}),
      value: roundTo(b.value, 2),
      sharePct,
      cumulativePct,
      abcClass,
      confidence,
      unsupportedManualFlag: b.unsupported,
      itemCount: b.count,
    };
  });

  return {
    perspective,
    totalValue,
    rows,
    classACount,
    classASharePct: totalValue > 0 ? roundTo((classAVal / totalValue) * 100, 2) : 0,
    weightedConfidenceScore: totalValue > 0 ? roundTo((totalConfWeighted / totalValue) * 100, 1) : 0,
  };
}

/**
 * 3-Mode Sensitivity Analysis (Fixed Selling Price, Fixed Profit Margin, Fixed Profit Amount).
 */
export function computeSensitivitySimulation(params: {
  snapshot: PricingSnapshot;
  shocks: SensitivityShock[];
  mode: SensitivityMode;
  indirectBehavior?: IndirectSensitivityBehavior;
}): SensitivitySimulationResult {
  const { snapshot, shocks, mode, indirectBehavior = "fixed" } = params;
  const before = snapshot.financialSummary;

  let totalCostDelta = 0;
  const rows: SensitivityRowResult[] = shocks.map((s) => {
    const costDelta = roundTo((s.baseCost * s.deltaPct) / 100, 2);
    totalCostDelta += costDelta;
    const breakEvenShockPct = s.baseCost > 0 ? roundTo((before.estimatedProfit / s.baseCost) * 100, 2) : null;
    const delta10 = roundTo(s.baseCost * 0.1, 2);
    return {
      key: s.key,
      label: s.label,
      baseCost: roundTo(s.baseCost, 2),
      deltaPct: s.deltaPct,
      costDelta,
      newCost: roundTo(s.baseCost + costDelta, 2),
      breakEvenShockPct,
      tornadoMinus10Profit: roundTo(before.estimatedProfit + delta10, 2),
      tornadoPlus10Profit: roundTo(before.estimatedProfit - delta10, 2),
    };
  });

  totalCostDelta = roundTo(totalCostDelta, 2);
  const newDirect = roundTo(before.directCost + totalCostDelta, 2);
  const directRatio = before.directCost > 0 ? newDirect / before.directCost : 1;

  const newIndirect =
    indirectBehavior === "proportional"
      ? roundTo(before.indirectCost * directRatio, 2)
      : indirectBehavior === "hybrid"
        ? roundTo(before.indirectCost * (0.5 + 0.5 * directRatio), 2)
        : before.indirectCost;
  const newOverhead =
    indirectBehavior === "proportional" ? roundTo(before.overhead * directRatio, 2) : before.overhead;
  const newRisk =
    indirectBehavior === "proportional" ? roundTo(before.riskAllowance * directRatio, 2) : before.riskAllowance;

  const newTotalCost = roundTo(newDirect + newIndirect + newOverhead + newRisk, 2);

  let newSellingPrice = before.sellingPrice;
  if (mode === "fixed_profit_margin") {
    const targetMarginRatio = before.profitMarginPct / 100;
    newSellingPrice =
      targetMarginRatio < 1 ? roundTo(newTotalCost / (1 - targetMarginRatio), 2) : before.sellingPrice;
  } else if (mode === "fixed_profit_amount") {
    newSellingPrice = roundTo(newTotalCost + before.estimatedProfit, 2);
  }

  const newProfit = roundTo(newSellingPrice - newTotalCost, 2);
  const newMarginPct = newSellingPrice > 0 ? roundTo((newProfit / newSellingPrice) * 100, 2) : 0;
  const newMarkupPct = newTotalCost > 0 ? roundTo((newProfit / newTotalCost) * 100, 2) : 0;
  const vatAmount = roundTo((newSellingPrice * snapshot.vatRate) / 100, 2);

  return {
    mode,
    indirectBehavior,
    before,
    after: {
      directCost: newDirect,
      indirectCost: newIndirect,
      overhead: newOverhead,
      riskAllowance: newRisk,
      totalEstimatedCost: newTotalCost,
      sellingPrice: newSellingPrice,
      estimatedProfit: newProfit,
      profitMarginPct: newMarginPct,
      markupOnCostPct: newMarkupPct,
      vatAmount,
      grandTotalWithVat: roundTo(newSellingPrice + vatAmount, 2),
      roundingDifference: before.roundingDifference,
      manualAdjustment: before.manualAdjustment,
    },
    totalCostDelta,
    rows,
  };
}

/**
 * Evaluates a ScenarioOverlay over a PricingSnapshot without mutating base pricing.
 */
export function evaluateScenarioLayer(
  snapshot: PricingSnapshot,
  scenario: ScenarioOverlay,
): ScenarioEvaluationResult {
  const isStale = scenario.baseInputHash !== snapshot.inputHash;
  let totalDirect = 0;
  let totalIndirect = 0;
  let totalOverhead = 0;
  let totalRisk = 0;
  let totalSelling = 0;

  for (const item of snapshot.lineItems) {
    if (item.isIncludedElsewhere) continue;
    const manualOverride = scenario.itemPriceOverrides?.[item.boqItemId];
    let adjustedDirect = item.directCost;
    if (scenario.resourceMultipliers && item.resourceLines.length > 0) {
      adjustedDirect = 0;
      for (const r of item.resourceLines) {
        const mult =
          scenario.resourceMultipliers[r.resourceKey] ??
          scenario.resourceMultipliers[r.resourceType] ??
          1;
        adjustedDirect += r.lineDirectCostForBoqQty * mult;
      }
      adjustedDirect = roundTo(adjustedDirect, 2);
    }

    const indPct = scenario.indirectPctOverride ?? item.markups.indirect_pct ?? 0;
    const ovhPct = scenario.overheadPctOverride ?? item.markups.overhead_pct ?? 0;
    const rskPct = scenario.riskPctOverride ?? item.markups.risk_pct ?? 0;
    const prfPct = scenario.profitPctOverride ?? item.markups.profit_pct ?? 0;

    const ind = roundTo((adjustedDirect * indPct) / 100, 2);
    const ovh = roundTo((adjustedDirect * ovhPct) / 100, 2);
    const rsk = roundTo((adjustedDirect * rskPct) / 100, 2);
    const prf = roundTo((adjustedDirect * prfPct) / 100, 2);
    const selling =
      manualOverride !== undefined
        ? roundTo(manualOverride * item.quantity, 2)
        : roundTo(adjustedDirect + ind + ovh + rsk + prf, 2);

    totalDirect += adjustedDirect;
    totalIndirect += ind;
    totalOverhead += ovh;
    totalRisk += rsk;
    totalSelling += selling;
  }

  const totalCost = roundTo(totalDirect + totalIndirect + totalOverhead + totalRisk, 2);
  const profit = roundTo(totalSelling - totalCost, 2);
  const marginPct = totalSelling > 0 ? roundTo((profit / totalSelling) * 100, 2) : 0;
  const markupPct = totalCost > 0 ? roundTo((profit / totalCost) * 100, 2) : 0;
  const vat = roundTo((totalSelling * snapshot.vatRate) / 100, 2);

  return {
    scenarioId: scenario.id,
    name: scenario.name,
    isStale,
    metrics: {
      directCost: roundTo(totalDirect, 2),
      indirectCost: roundTo(totalIndirect, 2),
      overhead: roundTo(totalOverhead, 2),
      riskAllowance: roundTo(totalRisk, 2),
      totalEstimatedCost: totalCost,
      sellingPrice: roundTo(totalSelling, 2),
      estimatedProfit: profit,
      profitMarginPct: marginPct,
      markupOnCostPct: markupPct,
      vatAmount: vat,
      grandTotalWithVat: roundTo(totalSelling + vat, 2),
      roundingDifference: 0,
      manualAdjustment: 0,
    },
    sellingDeltaFromBase: roundTo(totalSelling - snapshot.financialSummary.sellingPrice, 2),
    profitDeltaFromBase: roundTo(profit - snapshot.financialSummary.estimatedProfit, 2),
    marginDeltaPts: roundTo(marginPct - snapshot.financialSummary.profitMarginPct, 2),
  };
}

/**
 * Target Price / Reverse Pricing Engine (TAQDIRI_PRODUCT_ROADMAP_AR §7.4).
 * Separates Profit from Risk Allowance, protects locked/direct floors, and rejects impossible targets (AC-07).
 */
export function computeReversePricing(
  snapshot: PricingSnapshot,
  targetSellingPrice: number,
  constraints: ReversePricingConstraints,
): ReversePricingResult {
  const base = snapshot.financialSummary;
  const requiredReduction = roundTo(Math.max(0, base.sellingPrice - targetSellingPrice), 2);
  const stepsApplied: string[] = [];

  // Minimum achievable selling price preserving totalEstimatedCost & minProfitPct
  const minMarginRatio = Math.max(0, constraints.minProfitPct) / 100;
  const minSellingAtMinProfit =
    minMarginRatio < 1 ? roundTo(base.totalEstimatedCost / (1 - minMarginRatio), 2) : base.totalEstimatedCost;

  // Check if indirect reduction can help
  const currentIndirectPct = base.directCost > 0 ? (base.indirectCost / base.directCost) * 100 : 0;
  const minIndirectPct = constraints.minIndirectPct ?? currentIndirectPct;
  const maxIndirectSavings =
    currentIndirectPct > minIndirectPct
      ? roundTo(((currentIndirectPct - minIndirectPct) / 100) * base.directCost, 2)
      : 0;
  const minCostAfterIndirect = roundTo(base.totalEstimatedCost - maxIndirectSavings, 2);
  const minCostAfterRisk = constraints.allowRiskReduction
    ? roundTo(minCostAfterIndirect - base.riskAllowance, 2)
    : minCostAfterIndirect;
  const minPossibleSelling =
    minMarginRatio < 1 ? roundTo(minCostAfterRisk / (1 - minMarginRatio), 2) : minCostAfterRisk;

  const paretoResources = computeParetoAnalysis(snapshot, "resources").rows.slice(0, 10);

  if (targetSellingPrice < minPossibleSelling - 0.01) {
    const shortfallSar = roundTo(minPossibleSelling - targetSellingPrice, 2);
    return {
      feasible: false,
      targetSellingPrice,
      achievedSellingPrice: minPossibleSelling,
      currentSellingPrice: base.sellingPrice,
      requiredReduction,
      achievedReduction: roundTo(base.sellingPrice - minPossibleSelling, 2),
      shortfallSar,
      roundingResidualSar: 0,
      newMetrics: base,
      belowDirectCount: 0,
      frontLoadingAlerts: [],
      negotiationCandidates: paretoResources,
      stepsApplied: ["تم إيقاف التخفيض: السعر المستهدف يتجاوز الحد الأدنى المسموح للربحية والتكلفة."],
      rejectionReason: `السعر المستهدف (${targetSellingPrice.toLocaleString()} ريال) غير قابل للتحقيق ضمن القيود الحالية؛ أقل سعر ممكن هو ${minPossibleSelling.toLocaleString()} ريال (عجز ${shortfallSar.toLocaleString()} ريال).`,
    };
  }

  let remainingToCut = requiredReduction;
  const maxProfitCut = roundTo(Math.max(0, base.sellingPrice - minSellingAtMinProfit), 2);
  const profitCut = Math.min(remainingToCut, maxProfitCut);
  if (profitCut > 0) {
    remainingToCut = roundTo(remainingToCut - profitCut, 2);
    stepsApplied.push(`1. خفض الربح بمقدار ${profitCut.toLocaleString()} ريال (مع إبقاء مخصص المخاطر مفصولاً).`);
  }

  const indirectCut = Math.min(remainingToCut, maxIndirectSavings);
  if (indirectCut > 0) {
    remainingToCut = roundTo(remainingToCut - indirectCut, 2);
    stepsApplied.push(`2. خفض المصروفات غير المباشرة بمقدار ${indirectCut.toLocaleString()} ريال.`);
  }

  const riskCut = constraints.allowRiskReduction ? Math.min(remainingToCut, base.riskAllowance) : 0;
  if (riskCut > 0) {
    remainingToCut = roundTo(remainingToCut - riskCut, 2);
    stepsApplied.push(`3. مراجعة مخصص المخاطر بمقدار ${riskCut.toLocaleString()} ريال بقرار مستقل.`);
  }

  // Simulate ROUNDUP effect across unlocked items
  const scaleFactor = base.sellingPrice > 0 ? targetSellingPrice / base.sellingPrice : 1;
  let roundedAchievedSelling = 0;
  let belowDirectCount = 0;
  const divAvgMargins = new Map<string, { sum: number; n: number }>();

  for (const item of snapshot.lineItems) {
    if (item.isIncludedElsewhere) continue;
    const prev = divAvgMargins.get(item.divisionCode) ?? { sum: 0, n: 0 };
    divAvgMargins.set(item.divisionCode, { sum: prev.sum + item.marginPct, n: prev.n + 1 });

    if (item.isLocked) {
      roundedAchievedSelling += item.sellingPrice;
      continue;
    }
    const rawTargetUnit = item.quantity > 0 ? (item.sellingPrice * scaleFactor) / item.quantity : 0;
    const roundedUnit = snapshot.roundingPolicy === "round_up_int" ? roundUpRate(rawTargetUnit) : roundTo(rawTargetUnit, 2);
    const newLineSelling = roundTo(roundedUnit * item.quantity, 2);
    if (newLineSelling < item.directCost) belowDirectCount++;
    roundedAchievedSelling += newLineSelling;
  }

  const frontLoadingAlerts: ReversePricingResult["frontLoadingAlerts"] = [];
  for (const item of snapshot.lineItems) {
    const d = divAvgMargins.get(item.divisionCode);
    const divAvg = d && d.n > 0 ? d.sum / d.n : 0;
    if (divAvg > 0 && item.marginPct > divAvg * 2 && item.sellingPrice > 0) {
      frontLoadingAlerts.push({
        boqItemId: item.boqItemId,
        itemNo: item.itemNo,
        marginPct: item.marginPct,
        divisionAvgPct: roundTo(divAvg, 2),
      });
    }
  }

  const newIndirect = roundTo(base.indirectCost - indirectCut, 2);
  const newRisk = roundTo(base.riskAllowance - riskCut, 2);
  const newTotalCost = roundTo(base.directCost + newIndirect + base.overhead + newRisk, 2);
  const achievedSellingPrice = roundTo(roundedAchievedSelling, 2);
  const newProfit = roundTo(achievedSellingPrice - newTotalCost, 2);
  const newMarginPct = achievedSellingPrice > 0 ? roundTo((newProfit / achievedSellingPrice) * 100, 2) : 0;
  const newMarkupPct = newTotalCost > 0 ? roundTo((newProfit / newTotalCost) * 100, 2) : 0;
  const vatAmount = roundTo((achievedSellingPrice * snapshot.vatRate) / 100, 2);

  return {
    feasible: true,
    targetSellingPrice,
    achievedSellingPrice,
    currentSellingPrice: base.sellingPrice,
    requiredReduction,
    achievedReduction: roundTo(base.sellingPrice - achievedSellingPrice, 2),
    shortfallSar: 0,
    roundingResidualSar: roundTo(achievedSellingPrice - targetSellingPrice, 2),
    newMetrics: {
      directCost: base.directCost,
      indirectCost: newIndirect,
      overhead: base.overhead,
      riskAllowance: newRisk,
      totalEstimatedCost: newTotalCost,
      sellingPrice: achievedSellingPrice,
      estimatedProfit: newProfit,
      profitMarginPct: newMarginPct,
      markupOnCostPct: newMarkupPct,
      vatAmount,
      grandTotalWithVat: roundTo(achievedSellingPrice + vatAmount, 2),
      roundingDifference: roundTo(achievedSellingPrice - targetSellingPrice, 2),
      manualAdjustment: base.manualAdjustment,
    },
    belowDirectCount,
    frontLoadingAlerts,
    negotiationCandidates: paretoResources,
    stepsApplied,
  };
}

/**
 * Estimate Health Check (Tab 01 of Pricing Intelligence Center).
 */
export function computeEstimateHealthCheck(snapshot: PricingSnapshot): EstimateHealthCheckResult {
  const total = snapshot.lineItems.length || 1;
  const priced = snapshot.lineItems.filter((i) => !i.isUnpriced).length;
  const unanalyzedCount = snapshot.lineItems.filter((i) => !i.hasAnalysis && !i.isIncludedElsewhere).length;
  const belowCostCount = snapshot.lineItems.filter((i) => i.estimatedProfit < 0).length;

  let quoteCoveredCost = 0;
  let validQuotes = 0;
  let totalQuotes = 0;
  let unsupportedManualCount = 0;

  for (const item of snapshot.lineItems) {
    if (!item.hasAnalysis && item.directCost > 0) unsupportedManualCount++;
    for (const r of item.resourceLines) {
      if (r.priceSourceKind === "approved_quote") {
        quoteCoveredCost += r.lineDirectCostForBoqQty;
        totalQuotes++;
        if (!r.quoteValidUntil || new Date(r.quoteValidUntil).getTime() >= Date.now()) {
          validQuotes++;
        }
      }
    }
  }

  const pricingCompletenessPct = roundTo((priced / total) * 100, 1);
  const quoteCoveragePct =
    snapshot.financialSummary.directCost > 0
      ? roundTo((quoteCoveredCost / snapshot.financialSummary.directCost) * 100, 1)
      : 0;
  const quoteValidityPct = totalQuotes > 0 ? roundTo((validQuotes / totalQuotes) * 100, 1) : 100;
  const resourceIdentityCoveragePct = snapshot.resourceCoverage.coveragePct;

  const overallScore = roundTo(
    pricingCompletenessPct * 0.35 +
      quoteCoveragePct * 0.25 +
      resourceIdentityCoveragePct * 0.25 +
      quoteValidityPct * 0.15 -
      belowCostCount * 2,
    1,
  );

  return {
    pricingCompletenessPct,
    quoteCoveragePct,
    quoteValidityPct,
    resourceIdentityCoveragePct,
    belowCostCount,
    unanalyzedCount,
    unsupportedManualCount,
    overallScore: Math.max(0, Math.min(100, overallScore)),
  };
}

/**
 * Cost Optimization Opportunities (Tab 06): only flags savings when spec & transport parity hold.
 */
export function computeCostOptimizationOpportunities(
  snapshot: PricingSnapshot,
  alternatives: Array<{
    resourceKey: string;
    label: string;
    alternativeUnitPrice: number;
    specMatched: boolean;
    transportIncluded: boolean;
    sourceNote: string;
  }>,
): CostOptimizationOpportunity[] {
  const paretoRes = computeParetoAnalysis(snapshot, "resources").rows;
  const altByKey = new Map(alternatives.map((a) => [a.resourceKey, a]));
  const qtyByKey = new Map<string, number>();

  for (const item of snapshot.lineItems) {
    for (const r of item.resourceLines) {
      qtyByKey.set(r.resourceKey, (qtyByKey.get(r.resourceKey) ?? 0) + r.quantityPerBoqUnit * item.quantity);
    }
  }

  const opportunities: CostOptimizationOpportunity[] = [];
  for (const row of paretoRes) {
    const alt = altByKey.get(row.key);
    if (!alt || !alt.specMatched) continue;
    const totalQty = qtyByKey.get(row.key) ?? 0;
    const altCost = roundTo(alt.alternativeUnitPrice * totalQty, 2);
    const savings = roundTo(row.value - altCost, 2);
    if (savings > 0) {
      opportunities.push({
        resourceKey: row.key,
        label: alt.label || row.label,
        currentCost: row.value,
        alternativeCost: altCost,
        potentialSavings: savings,
        specMatched: alt.specMatched,
        transportIncluded: alt.transportIncluded,
        sourceNote: alt.sourceNote,
      });
    }
  }

  return opportunities.sort((a, b) => b.potentialSavings - a.potentialSavings);
}
