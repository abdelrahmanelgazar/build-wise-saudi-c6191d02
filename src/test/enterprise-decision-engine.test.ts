import { describe, expect, it } from "vitest";
import {
  computeBidNoBidScore,
  computeCashFlowProjection,
  computeCrewLaborUnitCost,
  computeEstimatedVsActualVariance,
  computeFinancialCalculators,
  computeHistoricalPriceGuidance,
  computeMakeOrBuyComparison,
  computeWinLossAnalytics,
  detectMissingScopeRules,
  evaluateRfqSupplierComparison,
} from "@/lib/enterprise-decision-engine";

describe("Enterprise Decision Engine (Phases 2-5)", () => {
  it("Phase 2: separates Margin (10%) vs Markup (11.11%) and computes Break-Even & delay cost", () => {
    const res = computeFinancialCalculators({
      directAndIndirectCost: 90_000_000,
      sellingPrice: 100_000_000,
      fixedOverheadSar: 2_000_000,
      annualFinancingRatePct: 8,
      paymentDelayMonths: 3,
    });
    expect(res.profitSar).toBe(10_000_000);
    expect(res.marginPct).toBe(10);
    expect(res.markupPct).toBe(11.11);
    expect(res.breakEvenRevenueSar).toBe(20_000_000);
    expect(res.paymentDelayCostSar).toBe(2_000_000);
  });

  it("Phase 3: computes historical price guidance with outlier flag and crew labor unit cost", () => {
    const guidance = computeHistoricalPriceGuidance(
      [
        { projectName: "A", city: "الرياض", recordedAt: "2026-01-10", unitPrice: 245, specNote: "C35" },
        { projectName: "B", city: "جدة", recordedAt: "2026-03-10", unitPrice: 258, specNote: "C35" },
        { projectName: "C", city: "الرياض", recordedAt: "2026-05-10", unitPrice: 252, specNote: "C35" },
      ],
      320,
    );
    expect(guidance?.medianPrice).toBe(252);
    expect(guidance?.isOutlier).toBe(true);

    const crew = computeCrewLaborUnitCost({ dailyCrewCostSar: 750, dailyOutput: 25, totalQuantity: 500 });
    expect(crew.unitLaborCostSar).toBe(30);
    expect(crew.estimatedDurationDays).toBe(20);
  });

  it("Phase 4: detects missing scope only when not inclusive and ranks RFQ landed cost", () => {
    const alerts = detectMissingScopeRules([
      { id: "1", item_no: "09-01", description_ar: "توريد وتركيب بلاط بورسلان للأرضيات" },
      { id: "2", item_no: "09-02", description_ar: "توريد وتركيب بلاط سيراميك شامل كافة الملحقات والوزرات" },
    ]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.itemNo).toBe("09-01");

    const rfq = evaluateRfqSupplierComparison([
      { supplierName: "A", unitPriceSar: 2600, transportPerUnitSar: 80, deliveryDays: 7, paymentTermsDays: 0, validityDays: 15 },
      { supplierName: "B", unitPriceSar: 2550, transportPerUnitSar: 150, deliveryDays: 15, paymentTermsDays: 30, validityDays: 10 },
      { supplierName: "C", unitPriceSar: 2630, transportPerUnitSar: 0, deliveryDays: 5, paymentTermsDays: 60, validityDays: 30 },
    ]);
    expect(rfq[0]?.supplierName).toBe("C");
    expect(rfq[0]?.effectiveLandedCostSar).toBe(2630);
  });

  it("Phase 5: Bid/No-Bid, Cash Flow, Make-or-Buy, Win/Loss >= 10 threshold, and P10 Variance reconciliation", () => {
    const bnb = computeBidNoBidScore([
      { name: "الخبرة", weightPct: 20, scoreOutOf100: 90 },
      { name: "القدرة المالية", weightPct: 20, scoreOutOf100: 75 },
      { name: "الموارد", weightPct: 15, scoreOutOf100: 80 },
      { name: "العلاقة", weightPct: 10, scoreOutOf100: 80 },
      { name: "المنافسة", weightPct: 15, scoreOutOf100: 60 },
      { name: "مخاطر العقد", weightPct: 20, scoreOutOf100: 60 },
    ]);
    expect(bnb.totalScore).toBe(74);
    expect(bnb.recommendation).toBe("bid");

    const cf = computeCashFlowProjection({
      durationMonths: 12,
      totalSellingSar: 100_000_000,
      totalCostSar: 90_000_000,
      advancePaymentPct: 10,
      retentionPct: 10,
      collectionLagMonths: 2,
      annualFinancingRatePct: 8,
    });
    expect(cf.profitBeforeFinancingSar).toBe(10_000_000);
    expect(cf.profitAfterFinancingSar).toBeLessThan(10_000_000);

    const mob = computeMakeOrBuyComparison({
      selfMaterials: 500_000,
      selfLabor: 250_000,
      selfEquipment: 100_000,
      selfOverhead: 50_000,
      subcontractorTotal: 850_000,
    });
    expect(mob.recommendedOption).toBe("subcontractor");
    expect(mob.savingsSar).toBe(50_000);

    const winSmall = computeWinLossAnalytics([
      { outcome: "won", ourBidSar: 100 },
      { outcome: "lost", ourBidSar: 110, winningBidSar: 98 },
    ]);
    expect(winSmall.sufficientSample).toBe(false);
    expect(winSmall.winRatePct).toBeNull();

    const p10 = computeEstimatedVsActualVariance({
      standardQty: 100,
      standardUnitPrice: 250,
      actualQty: 108,
      actualUnitPrice: 260,
    });
    expect(p10.reconciles).toBe(true);
    expect(p10.priceVariance + p10.usageVariance).toBe(p10.totalVariance);
  });
});
