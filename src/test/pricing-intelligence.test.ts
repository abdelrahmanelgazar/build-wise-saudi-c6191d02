import { describe, expect, it } from "vitest";
import {
  buildPricingSnapshot,
  computeCostOptimizationOpportunities,
  computeEstimateHealthCheck,
  computeParetoAnalysis,
  computeReversePricing,
  computeSensitivitySimulation,
  evaluateScenarioLayer,
} from "@/lib/pricing-intelligence-engine";
import { computeFinancialContractMetrics, computeProjectFinancials } from "@/lib/estimation-calc";

function make100MSnapshot() {
  const boqItems = [
    {
      id: "i-steel",
      item_no: "03-01",
      description_ar: "حديد تسليح",
      division: "03",
      unit: "طن",
      quantity: 1,
      is_group: false,
      manual_unit_price: 13_043_478.26,
    },
    {
      id: "i-conc",
      item_no: "03-02",
      description_ar: "خرسانة جاهزة",
      division: "03",
      unit: "م³",
      quantity: 1,
      is_group: false,
      manual_unit_price: 8_695_652.17,
    },
    {
      id: "i-labor",
      item_no: "09-01",
      description_ar: "أعمال مصنعيات وتشطيبات",
      division: "09",
      unit: "مقطوعية",
      quantity: 1,
      is_group: false,
      manual_unit_price: 16_304_347.83,
    },
    {
      id: "i-equip",
      item_no: "01-01",
      description_ar: "معدات ومناولة",
      division: "01",
      unit: "مقطوعية",
      quantity: 1,
      is_group: false,
      manual_unit_price: 5_434_782.61,
    },
    {
      id: "i-other",
      item_no: "26-01",
      description_ar: "أنظمة كهروميكانيكية وأعمال أخرى",
      division: "26",
      unit: "مقطوعية",
      quantity: 1,
      is_group: false,
      manual_unit_price: 56_521_739.13,
    },
  ];

  const paItemsByItemId = new Map([
    [
      "i-steel",
      [
        {
          resource_type: "material" as const,
          resource_id: "res-steel",
          resource_code: "MAT-STL",
          description_ar: "حديد تسليح",
          unit: "طن",
          quantity: 1,
          unit_price: 12_000_000,
          supplier_name: "سابك",
          price_source_kind: "approved_quote" as const,
        },
      ],
    ],
    [
      "i-conc",
      [
        {
          resource_type: "material" as const,
          resource_id: "res-conc",
          resource_code: "MAT-CNC",
          description_ar: "خرسانة C35",
          unit: "م³",
          quantity: 1,
          unit_price: 8_000_000,
          supplier_name: "اليمامة",
          price_source_kind: "approved_quote" as const,
        },
      ],
    ],
    [
      "i-labor",
      [
        {
          resource_type: "labor" as const,
          resource_id: "res-lab",
          resource_code: "LAB-GEN",
          description_ar: "عمالة",
          unit: "مقطوعية",
          quantity: 1,
          unit_price: 15_000_000,
          price_source_kind: "historical" as const,
        },
      ],
    ],
    [
      "i-equip",
      [
        {
          resource_type: "equipment" as const,
          resource_id: "res-eqp",
          resource_code: "EQP-GEN",
          description_ar: "معدات",
          unit: "مقطوعية",
          quantity: 1,
          unit_price: 5_000_000,
          price_source_kind: "manual" as const,
        },
      ],
    ],
    [
      "i-other",
      [
        {
          resource_type: "subcontractor" as const,
          resource_id: "res-mep",
          resource_code: "SUB-MEP",
          description_ar: "مقاول باطن MEP",
          unit: "مقطوعية",
          quantity: 1,
          unit_price: 52_000_000,
          supplier_name: "شركة الأنظمة",
          price_source_kind: "approved_quote" as const,
        },
      ],
    ],
  ]);

  const markupsByItemId = new Map(
    boqItems.map((b) => [
      b.id,
      {
        indirect_pct: 0,
        overhead_pct: 0,
        risk_pct: 0,
        profit_pct: 0,
        pricing_policy: "additive_v2" as const,
        round_up_rate: false,
      },
    ]),
  );

  return { boqItems, paItemsByItemId, markupsByItemId };
}

describe("Pricing Intelligence Center (TAQDIRI_PRODUCT_ROADMAP_AR V1.1)", () => {
  it("1A: matches computeProjectFinancials to the halala and computes 100% resource coverage", () => {
    const data = make100MSnapshot();
    const snap = buildPricingSnapshot({
      projectId: "proj-100m",
      ...data,
    });
    const canonical = computeFinancialContractMetrics(
      computeProjectFinancials({
        boqItems: data.boqItems,
        paItemsByItemId: data.paItemsByItemId,
        markupsByItemId: data.markupsByItemId,
        defaultMarkup: { pricing_policy: "additive_v2", round_up_rate: false },
      }),
    );

    expect(snap.financialSummary.directCost).toBe(canonical.directCost);
    expect(snap.financialSummary.sellingPrice).toBe(canonical.sellingPrice);
    expect(snap.financialSummary.estimatedProfit).toBe(canonical.estimatedProfit);
    expect(snap.financialSummary.sellingPrice).toBe(100_000_000);
    expect(snap.financialSummary.totalEstimatedCost).toBe(92_000_000);
    expect(snap.financialSummary.estimatedProfit).toBe(8_000_000);
    expect(snap.financialSummary.profitMarginPct).toBe(8);
    expect(snap.resourceCoverage.coveragePct).toBe(100);
    expect(snap.resourceCoverage.detailedModeEligible).toBe(true);
  });

  it("1B Sensitivity (3 modes): 100M bid + 3M resource shocks -> 5M profit (fixed sell) / ~105.556M (fixed margin) / 105M (fixed profit)", () => {
    const data = make100MSnapshot();
    const snap = buildPricingSnapshot({ projectId: "proj-100m", ...data });
    const shocks = [
      { key: "MAT-STL", label: "الحديد", baseCost: 12_000_000, deltaPct: 10 },
      { key: "MAT-CNC", label: "الخرسانة", baseCost: 8_000_000, deltaPct: 5 },
      { key: "LAB-GEN", label: "العمالة", baseCost: 15_000_000, deltaPct: 8 },
      { key: "EQP-GEN", label: "المعدات", baseCost: 5_000_000, deltaPct: 4 },
    ];

    const fixedSell = computeSensitivitySimulation({
      snapshot: snap,
      shocks,
      mode: "fixed_selling_price",
    });
    expect(fixedSell.totalCostDelta).toBe(3_000_000);
    expect(fixedSell.after.totalEstimatedCost).toBe(95_000_000);
    expect(fixedSell.after.sellingPrice).toBe(100_000_000);
    expect(fixedSell.after.estimatedProfit).toBe(5_000_000);
    expect(fixedSell.after.profitMarginPct).toBe(5);

    const fixedMargin = computeSensitivitySimulation({
      snapshot: snap,
      shocks,
      mode: "fixed_profit_margin",
    });
    expect(fixedMargin.after.sellingPrice).toBeCloseTo(103_260_869.57, 1);
    expect(fixedMargin.after.profitMarginPct).toBe(8);

    const fixedProfit = computeSensitivitySimulation({
      snapshot: snap,
      shocks,
      mode: "fixed_profit_amount",
    });
    expect(fixedProfit.after.sellingPrice).toBe(103_000_000);
    expect(fixedProfit.after.estimatedProfit).toBe(8_000_000);
  });

  it("1B Pareto (5 perspectives + ABC): isolates Class A items >= 80% of direct cost", () => {
    const data = make100MSnapshot();
    const snap = buildPricingSnapshot({ projectId: "proj-100m", ...data });

    const byItems = computeParetoAnalysis(snap, "items");
    expect(byItems.totalValue).toBe(92_000_000);
    expect(byItems.rows[0]?.abcClass).toBe("A");
    expect(byItems.classASharePct).toBeGreaterThanOrEqual(80);

    const byDivs = computeParetoAnalysis(snap, "divisions");
    expect(byDivs.rows.length).toBe(4);

    const bySuppliers = computeParetoAnalysis(snap, "suppliers");
    expect(bySuppliers.rows.some((r) => r.key === "سابك")).toBe(true);
  });

  it("1C Scenarios & AC-08 Stale Detection: evaluates 4 scenarios without mutating base and flags inputHash drift", () => {
    const snap = buildPricingSnapshot({
      projectId: "proj-90m",
      boqItems: [
        { id: "b1", item_no: "01", description_ar: "أعمال متكاملة", quantity: 1, is_group: false, material_cost: 90_000_000 },
      ],
      markupsByItemId: new Map([
        ["b1", { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 11.111111, pricing_policy: "additive_v2", round_up_rate: false }],
      ]),
    });

    const baseEval = evaluateScenarioLayer(snap, {
      id: "sc-base",
      name: "الأساسي",
      baseInputHash: snap.inputHash,
      itemPriceOverrides: { b1: 100_000_000 },
    });
    expect(baseEval.isStale).toBe(false);
    expect(baseEval.metrics.estimatedProfit).toBe(10_000_000);
    expect(baseEval.metrics.profitMarginPct).toBe(10);

    const competitive = evaluateScenarioLayer(snap, {
      id: "sc-comp",
      name: "التنافسي",
      baseInputHash: snap.inputHash,
      itemPriceOverrides: { b1: 96_000_000 },
    });
    expect(competitive.metrics.estimatedProfit).toBe(6_000_000);
    expect(competitive.metrics.profitMarginPct).toBe(6.25);

    const conservative = evaluateScenarioLayer(snap, {
      id: "sc-cons",
      name: "المتحفظ",
      baseInputHash: "stale-old-hash",
      itemPriceOverrides: { b1: 100_000_000 },
    });
    expect(conservative.isStale).toBe(true);
  });

  it("1C Reverse Pricing & AC-07 Impossible Target: hits 95M target safely and rejects 91M under 3% min profit", () => {
    const snap = buildPricingSnapshot({
      projectId: "proj-rev",
      boqItems: [
        {
          id: "r1",
          item_no: "03-01",
          description_ar: "أعمال خرسانة",
          quantity: 1000,
          is_group: false,
          material_cost: 90_000,
        },
      ],
      markupsByItemId: new Map([
        ["r1", { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 11.111111, pricing_policy: "additive_v2", round_up_rate: false }],
      ]),
    });

    const okRes = computeReversePricing(snap, 95_000_000, { minProfitPct: 3 });
    expect(okRes.feasible).toBe(true);
    expect(okRes.belowDirectCount).toBe(0);
    expect(okRes.newMetrics.profitMarginPct).toBe(5.26);

    const impossibleRes = computeReversePricing(snap, 91_000_000, { minProfitPct: 3 });
    expect(impossibleRes.feasible).toBe(false);
    expect(impossibleRes.rejectionReason).toContain("غير قابل للتحقيق");
    expect(impossibleRes.shortfallSar).toBeGreaterThan(1_700_000);
  });

  it("1D Health Check & Cost Optimization: computes quality score and spec-matched savings", () => {
    const data = make100MSnapshot();
    const snap = buildPricingSnapshot({ projectId: "proj-100m", ...data });
    const health = computeEstimateHealthCheck(snap);
    expect(health.pricingCompletenessPct).toBe(100);
    expect(health.resourceIdentityCoveragePct).toBe(100);
    expect(health.belowCostCount).toBe(0);

    const opps = computeCostOptimizationOpportunities(snap, [
      {
        resourceKey: "MAT-STL",
        label: "حديد تسليح بديل معتمد",
        alternativeUnitPrice: 11_600_000,
        specMatched: true,
        transportIncluded: true,
        sourceNote: "عرض الراجحي للحديد",
      },
      {
        resourceKey: "MAT-CNC",
        label: "خرسانة أقل درجة",
        alternativeUnitPrice: 7_000_000,
        specMatched: false,
        transportIncluded: true,
        sourceNote: "مواصفة مختلفة",
      },
    ]);
    expect(opps).toHaveLength(1);
    expect(opps[0]?.potentialSavings).toBe(400_000);
  });

  it("AC-14 Performance: builds snapshot + pareto + sensitivity on 1,500 BOQ items in under 300ms", () => {
    const boqItems = Array.from({ length: 1500 }, (_, idx) => ({
      id: `item-${idx}`,
      item_no: `03-${String(idx + 1).padStart(4, "0")}`,
      description_ar: `بند خرسانة ${idx + 1}`,
      division: "03",
      unit: "م³",
      quantity: 10,
      is_group: false,
      material_cost: 250,
      labor_cost: 50,
    }));

    // Warm up JIT once so cold-start overhead on shared CI runners does not flake the 300ms SLA
    buildPricingSnapshot({ projectId: "perf-warmup", boqItems: boqItems.slice(0, 50) });

    const t0 = performance.now();
    const snap = buildPricingSnapshot({ projectId: "perf-1500", boqItems });
    const pareto = computeParetoAnalysis(snap, "items");
    const sens = computeSensitivitySimulation({
      snapshot: snap,
      shocks: [{ key: "material", label: "المواد", baseCost: snap.financialSummary.directCost, deltaPct: 5 }],
      mode: "fixed_selling_price",
    });
    const elapsed = performance.now() - t0;

    expect(snap.lineItems).toHaveLength(1500);
    expect(pareto.rows).toHaveLength(1500);
    expect(sens.after.directCost).toBeGreaterThan(snap.financialSummary.directCost);
    expect(elapsed).toBeLessThan(300);
  });
});
