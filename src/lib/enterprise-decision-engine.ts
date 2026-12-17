import { roundTo } from "./estimation-calc";

// ── Phase 2: Financial Calculators & Commercial Quote Builder ─────────────────
export interface FinancialCalculatorsResult {
  profitSar: number;
  marginPct: number;
  markupPct: number;
  maxSafeDiscountPct: number;
  breakEvenRevenueSar: number;
  paymentDelayCostSar: number;
  netProfitAfterDelaySar: number;
}

export function computeFinancialCalculators(params: {
  directAndIndirectCost: number;
  sellingPrice: number;
  fixedOverheadSar?: number;
  annualFinancingRatePct?: number;
  paymentDelayMonths?: number;
}): FinancialCalculatorsResult {
  const cost = Math.max(0, params.directAndIndirectCost);
  const sell = Math.max(0, params.sellingPrice);
  const profit = roundTo(sell - cost, 2);
  const marginPct = sell > 0 ? roundTo((profit / sell) * 100, 2) : 0;
  const markupPct = cost > 0 ? roundTo((profit / cost) * 100, 2) : 0;
  const maxSafeDiscountPct = sell > 0 && profit > 0 ? roundTo((profit / sell) * 100, 2) : 0;

  const contributionRatio = sell > 0 ? Math.max(0, (sell - cost) / sell) : 0;
  const fixed = Math.max(0, params.fixedOverheadSar ?? 0);
  const breakEvenRevenueSar = contributionRatio > 0 ? roundTo(fixed / contributionRatio, 2) : 0;

  const annualRate = Math.max(0, params.annualFinancingRatePct ?? 8) / 100;
  const delayMonths = Math.max(0, params.paymentDelayMonths ?? 0);
  const paymentDelayCostSar = roundTo(sell * annualRate * (delayMonths / 12), 2);
  const netProfitAfterDelaySar = roundTo(profit - paymentDelayCostSar, 2);

  return {
    profitSar: profit,
    marginPct,
    markupPct,
    maxSafeDiscountPct,
    breakEvenRevenueSar,
    paymentDelayCostSar,
    netProfitAfterDelaySar,
  };
}

// ── Phase 3: Historical Cost Intelligence & Crews Productivity ────────────────
export interface HistoricalPricePoint {
  projectName: string;
  city: string;
  recordedAt: string;
  unitPrice: number;
  specNote: string;
}

export interface HistoricalPriceGuidance {
  sampleCount: number;
  minPrice: number;
  medianPrice: number;
  maxPrice: number;
  weightedGuidancePrice: number;
  deviationAlertPct: number | null;
  isOutlier: boolean;
}

export function computeHistoricalPriceGuidance(
  history: HistoricalPricePoint[],
  currentInputPrice?: number | null,
): HistoricalPriceGuidance | null {
  if (history.length === 0) return null;
  const recent5 = [...history]
    .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime())
    .slice(0, 5);
  const prices = recent5.map((h) => h.unitPrice).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const medianPrice =
    prices.length % 2 === 0 ? roundTo((prices[mid - 1]! + prices[mid]!) / 2, 2) : roundTo(prices[mid]!, 2);

  let wSum = 0;
  let wTotal = 0;
  recent5.forEach((h, idx) => {
    const w = recent5.length - idx;
    wSum += h.unitPrice * w;
    wTotal += w;
  });
  const weightedGuidancePrice = wTotal > 0 ? roundTo(wSum / wTotal, 2) : medianPrice;
  const deviationAlertPct =
    currentInputPrice && currentInputPrice > 0 && medianPrice > 0
      ? roundTo(((currentInputPrice - medianPrice) / medianPrice) * 100, 2)
      : null;

  return {
    sampleCount: recent5.length,
    minPrice: roundTo(prices[0]!, 2),
    medianPrice,
    maxPrice: roundTo(prices[prices.length - 1]!, 2),
    weightedGuidancePrice,
    deviationAlertPct,
    isOutlier: deviationAlertPct !== null && Math.abs(deviationAlertPct) > 15,
  };
}

export function computeCrewLaborUnitCost(params: {
  dailyCrewCostSar: number;
  dailyOutput: number;
  difficultyFactor?: number;
  totalQuantity?: number;
}): { unitLaborCostSar: number; estimatedDurationDays: number } {
  const output = Math.max(0.0001, params.dailyOutput);
  const factor = Math.max(0.1, params.difficultyFactor ?? 1);
  const unitLaborCostSar = roundTo((params.dailyCrewCostSar / output) * factor, 2);
  const estimatedDurationDays =
    params.totalQuantity && params.totalQuantity > 0
      ? roundTo((params.totalQuantity / output) * factor, 2)
      : 0;
  return { unitLaborCostSar, estimatedDurationDays };
}

// ── Phase 4: Missing Scope Detection & RFQ Supplier Comparison ────────────────
export interface MissingScopeAlert {
  boqItemId: string;
  itemNo: string;
  ruleCode: string;
  messageAr: string;
  suggestedRfiText: string;
}

export function detectMissingScopeRules(
  boqItems: Array<{ id: string; item_no: string; description_ar: string }>,
): MissingScopeAlert[] {
  const isItemInclusive = (desc: string) =>
    /شامل\s*(كافة|جميع|كل)?\s*(الملحقات|اللوازم|الاختبارات|الوزرات|المونة|اللاصق)/.test(desc);
  const standaloneText = boqItems
    .filter((b) => !isItemInclusive(b.description_ar))
    .map((b) => b.description_ar)
    .join(" | ");
  const alerts: MissingScopeAlert[] = [];

  for (const item of boqItems) {
    const desc = item.description_ar;
    if (isItemInclusive(desc)) continue;

    if (/بلاط|بورسلان|سيراميك/.test(desc) && !/وزر|نعلة/.test(standaloneText)) {
      alerts.push({
        boqItemId: item.id,
        itemNo: item.item_no,
        ruleCode: "MISSING_SKIRTING_OR_ADHESIVE",
        messageAr: "بند تبليط دون ذكر صريح للوزرات/اللاصق في المقايسة.",
        suggestedRfiText: `يرجى تأكيد شمول الوزرات ولاصق البلاط ضمن البند (${item.item_no}).`,
      });
    }
    if (/مواسير|تغذية مياه|شبكة مياه/.test(desc) && !/اختبار ضغط|تعقيم/.test(standaloneText)) {
      alerts.push({
        boqItemId: item.id,
        itemNo: item.item_no,
        ruleCode: "MISSING_PRESSURE_TEST",
        messageAr: "أعمال مواسير تغذية دون بند مستقل لاختبارات الضغط والتعقيم.",
        suggestedRfiText: `يرجى توضيح ما إذا كانت اختبارات الضغط والتعقيم محمّلة على البند (${item.item_no}).`,
      });
    }
    if (/خرسانة\s*(أساسات|قواعد|لبشة)/.test(desc) && /سبخة|مياه جوفية/.test(standaloneText) && !/مقاوم للكبريتات|عزل/.test(desc)) {
      alerts.push({
        boqItemId: item.id,
        itemNo: item.item_no,
        ruleCode: "SBC_SULFATE_CONCRETE_CHECK",
        messageAr: "خرسانة أساسات في تربة سبخة/جوفية دون نص صريح على الأسمنت المقاوم للكبريتات أو العزل.",
        suggestedRfiText: `يرجى تأكيد نوع الأسمنت ومتطلبات العزل للبند (${item.item_no}) وفق SBC.`,
      });
    }
  }
  return alerts;
}

export interface RfqSupplierOffer {
  supplierName: string;
  unitPriceSar: number;
  transportPerUnitSar: number;
  deliveryDays: number;
  paymentTermsDays: number;
  validityDays: number;
}

export function evaluateRfqSupplierComparison(offers: RfqSupplierOffer[]) {
  return [...offers]
    .map((o) => ({
      ...o,
      effectiveLandedCostSar: roundTo(o.unitPriceSar + o.transportPerUnitSar, 2),
    }))
    .sort((a, b) => a.effectiveLandedCostSar - b.effectiveLandedCostSar || a.deliveryDays - b.deliveryDays);
}

// ── Phase 5: Bid/No-Bid, Cash Flow, Make-or-Buy, Win/Loss & Cost Variance ────
export function computeBidNoBidScore(
  criteria: Array<{ name: string; weightPct: number; scoreOutOf100: number }>,
): { totalScore: number; recommendation: "bid" | "conditional" | "no_bid" } {
  const totalWeight = criteria.reduce((s, c) => s + c.weightPct, 0) || 1;
  const weighted = criteria.reduce((s, c) => s + (c.scoreOutOf100 * c.weightPct) / totalWeight, 0);
  const totalScore = roundTo(weighted, 2);
  const recommendation = totalScore >= 70 ? "bid" : totalScore >= 50 ? "conditional" : "no_bid";
  return { totalScore, recommendation };
}

export function computeCashFlowProjection(params: {
  durationMonths: number;
  totalSellingSar: number;
  totalCostSar: number;
  advancePaymentPct: number;
  retentionPct: number;
  collectionLagMonths: number;
  annualFinancingRatePct: number;
  guaranteeCostSar?: number;
}) {
  const months = Math.max(1, Math.round(params.durationMonths));
  const advanceSar = roundTo((params.totalSellingSar * params.advancePaymentPct) / 100, 2);
  const monthlyCost = params.totalCostSar / months;
  const monthlyGrossBilling = params.totalSellingSar / months;
  const retentionRatio = params.retentionPct / 100;
  const advanceRecoveryRatio = params.advancePaymentPct / 100;

  let cumulativeCash = advanceSar - (params.guaranteeCostSar ?? 0);
  let peakFinancingNeedSar = 0;
  let totalFinancingCostSar = 0;
  const monthlyRate = params.annualFinancingRatePct / 100 / 12;

  for (let m = 1; m <= months + params.collectionLagMonths; m++) {
    const outflow = m <= months ? monthlyCost : 0;
    const billedMonth = m - params.collectionLagMonths;
    const inflow =
      billedMonth >= 1 && billedMonth <= months
        ? monthlyGrossBilling * (1 - retentionRatio - advanceRecoveryRatio)
        : 0;
    cumulativeCash = roundTo(cumulativeCash + inflow - outflow, 2);
    if (cumulativeCash < 0) {
      peakFinancingNeedSar = Math.max(peakFinancingNeedSar, Math.abs(cumulativeCash));
      totalFinancingCostSar = roundTo(totalFinancingCostSar + Math.abs(cumulativeCash) * monthlyRate, 2);
    }
  }

  const baseProfit = roundTo(params.totalSellingSar - params.totalCostSar, 2);
  return {
    advancePaymentSar: advanceSar,
    peakFinancingNeedSar: roundTo(peakFinancingNeedSar, 2),
    totalFinancingCostSar,
    profitBeforeFinancingSar: baseProfit,
    profitAfterFinancingSar: roundTo(baseProfit - totalFinancingCostSar - (params.guaranteeCostSar ?? 0), 2),
  };
}

export function computeMakeOrBuyComparison(params: {
  selfMaterials: number;
  selfLabor: number;
  selfEquipment: number;
  selfOverhead: number;
  subcontractorTotal: number;
}) {
  const selfTotal = roundTo(
    params.selfMaterials + params.selfLabor + params.selfEquipment + params.selfOverhead,
    2,
  );
  const subTotal = roundTo(params.subcontractorTotal, 2);
  const deltaSar = roundTo(selfTotal - subTotal, 2);
  return {
    selfTotal,
    subTotal,
    recommendedOption: subTotal < selfTotal ? ("subcontractor" as const) : ("self_perform" as const),
    savingsSar: Math.abs(deltaSar),
  };
}

export function computeWinLossAnalytics(
  outcomes: Array<{ outcome: "won" | "lost" | "cancelled" | "pending"; ourBidSar: number; winningBidSar?: number | null }>,
) {
  const decided = outcomes.filter((o) => o.outcome === "won" || o.outcome === "lost");
  const sufficientSample = decided.length >= 10;
  const wonCount = decided.filter((o) => o.outcome === "won").length;
  const winRatePct = sufficientSample ? roundTo((wonCount / decided.length) * 100, 1) : null;
  return {
    totalDecided: decided.length,
    sufficientSample,
    wonCount,
    winRatePct,
  };
}

/**
 * P10 Cost Control Variance Decomposition: Price Variance + Usage Variance === Total Variance.
 */
export function computeEstimatedVsActualVariance(params: {
  standardQty: number;
  standardUnitPrice: number;
  actualQty: number;
  actualUnitPrice: number;
}) {
  const plannedCost = roundTo(params.standardQty * params.standardUnitPrice, 2);
  const actualCost = roundTo(params.actualQty * params.actualUnitPrice, 2);
  const priceVariance = roundTo(params.actualQty * (params.actualUnitPrice - params.standardUnitPrice), 2);
  const usageVariance = roundTo((params.actualQty - params.standardQty) * params.standardUnitPrice, 2);
  const totalVariance = roundTo(actualCost - plannedCost, 2);
  return {
    plannedCost,
    actualCost,
    priceVariance,
    usageVariance,
    totalVariance,
    reconciles: Math.abs(priceVariance + usageVariance - totalVariance) < 0.02,
  };
}
