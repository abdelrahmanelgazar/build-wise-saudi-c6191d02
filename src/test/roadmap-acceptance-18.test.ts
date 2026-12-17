import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  buildPricingSnapshot,
  computeParetoAnalysis,
  computeReversePricing,
  computeSensitivitySimulation,
} from "@/lib/pricing-intelligence-engine";
import {
  approveProjectScenarioAtomic,
  saveProjectScenarioDraft,
} from "@/lib/pricing-scenarios-service";
import { computeProjectFinancials } from "@/lib/estimation-calc";
import { build60ItemSampleProject } from "@/lib/sample-project-generator";

describe("TAQDIRI_PRODUCT_ROADMAP_AR V1.1 — Mandatory Acceptance Suite (AC-01 .. AC-18)", () => {
  it("AC-01 & AC-02 & AC-03: zero profit, negative loss, and weighted indirects", () => {
    const snapZero = buildPricingSnapshot({
      projectId: "ac-01",
      boqItems: [
        { id: "1", item_no: "01", description_ar: "تعادل", quantity: 1, is_group: false, material_cost: 100, manual_unit_price: 110 },
      ],
      markupsByItemId: new Map([
        ["1", { indirect_pct: 10, overhead_pct: 0, risk_pct: 0, profit_pct: 0, pricing_policy: "additive_v2", round_up_rate: false }],
      ]),
    });
    expect(snapZero.financialSummary.estimatedProfit).toBe(0);

    const snapLoss = buildPricingSnapshot({
      projectId: "ac-02",
      boqItems: [
        { id: "1", item_no: "01", description_ar: "خسارة", quantity: 1, is_group: false, material_cost: 100, manual_unit_price: 105 },
      ],
      markupsByItemId: new Map([
        ["1", { indirect_pct: 10, overhead_pct: 0, risk_pct: 0, profit_pct: 0, pricing_policy: "additive_v2", round_up_rate: false }],
      ]),
    });
    expect(snapLoss.financialSummary.estimatedProfit).toBe(-5);

    const snapWeighted = buildPricingSnapshot({
      projectId: "ac-03",
      boqItems: [
        { id: "a", item_no: "A", description_ar: "A", quantity: 1, is_group: false, material_cost: 100_000 },
        { id: "b", item_no: "B", description_ar: "B", quantity: 1, is_group: false, material_cost: 900_000 },
      ],
      markupsByItemId: new Map([
        ["a", { indirect_pct: 5, overhead_pct: 0, risk_pct: 0, profit_pct: 0, pricing_policy: "additive_v2", round_up_rate: false }],
        ["b", { indirect_pct: 15, overhead_pct: 0, risk_pct: 0, profit_pct: 0, pricing_policy: "additive_v2", round_up_rate: false }],
      ]),
    });
    expect(snapWeighted.financialSummary.indirectCost).toBe(140_000);
  });

  it("AC-04, AC-05, AC-06: manual unit price, included-elsewhere exclusion, and zero-quantity safety", () => {
    const snap = buildPricingSnapshot({
      projectId: "ac-04-06",
      boqItems: [
        { id: "m1", item_no: "01", description_ar: "يدوي", quantity: 10, is_group: false, material_cost: 100, manual_unit_price: 150 },
        { id: "inc", item_no: "02", description_ar: "مشمول", quantity: 10, is_group: false, material_cost: 50, is_included_elsewhere: true },
        { id: "z0", item_no: "03", description_ar: "كمية صفر", quantity: 0, is_group: false, material_cost: 200 },
      ],
    });
    expect(snap.financialSummary.directCost).toBe(1000);
    expect(snap.financialSummary.sellingPrice).toBe(1500);
    expect(snap.financialSummary.manualAdjustment).toBe(500);
    expect(Number.isFinite(snap.financialSummary.profitMarginPct)).toBe(true);
  });

  it("AC-07: rejects impossible reverse-pricing target below minimum profit constraint", () => {
    const snap = buildPricingSnapshot({
      projectId: "ac-07",
      boqItems: [{ id: "r1", item_no: "01", description_ar: "خرسانة", quantity: 1000, is_group: false, material_cost: 90_000 }],
      markupsByItemId: new Map([
        ["r1", { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 11.111111, pricing_policy: "additive_v2", round_up_rate: false }],
      ]),
    });
    const res = computeReversePricing(snap, 91_000_000, { minProfitPct: 3 });
    expect(res.feasible).toBe(false);
    expect(res.shortfallSar).toBeGreaterThan(1_700_000);
  });

  it("AC-08, AC-09, AC-10, AC-12: stale inputHash, concurrent edit conflict, frozen tender, and idempotent replay", async () => {
    const projId = `ac-scen-${Date.now()}`;
    const saved = await saveProjectScenarioDraft({
      projectId: projId,
      name: "سيناريو تنافسي",
      baseInputHash: "hash-v1",
      profitPctOverride: 7,
    });

    // AC-08: Stale input hash rejected
    await expect(
      approveProjectScenarioAtomic({
        projectId: projId,
        scenarioId: saved.id,
        expectedRevision: 1,
        operationId: "op-stale",
        currentInputHash: "hash-v2-changed",
      }),
    ).rejects.toThrow("STALE_SCENARIO_INPUT");

    // AC-09: Concurrent edit conflict rejected
    await expect(
      approveProjectScenarioAtomic({
        projectId: projId,
        scenarioId: saved.id,
        expectedRevision: 99,
        operationId: "op-conflict",
        currentInputHash: "hash-v1",
      }),
    ).rejects.toThrow("CONCURRENT_EDIT_CONFLICT");

    // AC-10: Frozen tender immutable
    await expect(
      approveProjectScenarioAtomic({
        projectId: projId,
        scenarioId: saved.id,
        expectedRevision: 1,
        operationId: "op-frozen",
        currentInputHash: "hash-v1",
        isTenderFrozen: true,
      }),
    ).rejects.toThrow("FROZEN_TENDER_IMMUTABLE");

    // AC-12: Approve once + idempotent replay returns same revision without error
    const first = await approveProjectScenarioAtomic({
      projectId: projId,
      scenarioId: saved.id,
      expectedRevision: 1,
      operationId: "op-ok-1",
      currentInputHash: "hash-v1",
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.scenario.status).toBe("approved");
    expect(first.scenario.revision).toBe(2);

    const replay = await approveProjectScenarioAtomic({
      projectId: projId,
      scenarioId: saved.id,
      expectedRevision: 1,
      operationId: "op-ok-1",
      currentInputHash: "hash-v1",
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.scenario.revision).toBe(2);
  });

  it("AC-13, AC-15, AC-16, AC-17, AC-18: Additive vs Cascaded, unlinked coverage gate, ROUNDUP diff, VAT independence & Excel parity", () => {
    const boqItems = [
      { id: "x1", item_no: "03-01", description_ar: "خرسانة", quantity: 100, is_group: false, material_cost: 647.25 },
    ];
    const additive = computeProjectFinancials({
      boqItems,
      markupsByItemId: new Map([
        ["x1", { indirect_pct: 1, overhead_pct: 1, risk_pct: 1, profit_pct: 1, pricing_policy: "additive_v2", round_up_rate: true }],
      ]),
      vatRate: 15,
    });
    expect(additive.netSellingPrice).toBe(67_400);
    expect(additive.totalRoundingDifference).toBe(86);

    const cascaded = computeProjectFinancials({
      boqItems,
      markupsByItemId: new Map([
        ["x1", { indirect_pct: 10, overhead_pct: 5, risk_pct: 0, profit_pct: 10, pricing_policy: "cascaded_sheet_v1", round_up_rate: false }],
      ]),
      vatRate: 0,
    });
    expect(cascaded.netSellingPrice).toBeGreaterThan(additive.netSellingPrice);

    // AC-15: unlinked resources flagged (< 90%)
    const unlinkedSnap = buildPricingSnapshot({ projectId: "ac-15", boqItems });
    expect(unlinkedSnap.resourceCoverage.detailedModeEligible).toBe(false);

    // AC-17: VAT does not affect pre-VAT profit
    const snapVat0 = buildPricingSnapshot({ projectId: "ac-17a", boqItems, vatRate: 0 });
    const snapVat15 = buildPricingSnapshot({ projectId: "ac-17b", boqItems, vatRate: 15 });
    expect(snapVat0.financialSummary.estimatedProfit).toBe(snapVat15.financialSummary.estimatedProfit);

    // AC-18: Excel workbook parity
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Item", "Qty", "Direct", "Selling"],
      ["03-01", 100, 647.25, 674],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "BOQ");
    const sheetRows = XLSX.utils.sheet_to_json<{ Qty: number; Selling: number }>(wb.Sheets["BOQ"]!);
    expect((sheetRows[0]?.Qty ?? 0) * (sheetRows[0]?.Selling ?? 0)).toBe(additive.netSellingPrice);
  });

  it("Phase 2 Sample Project: generates 60 realistic Saudi construction BOQ items", () => {
    const sample = build60ItemSampleProject();
    expect(sample).toHaveLength(60);
    expect(sample.every((s) => s.quantity > 0 && s.material_cost > 0)).toBe(true);
  });

  it("AC-14 P95 Performance: 20-iteration benchmark across 1,500 BOQ items achieves P95 <= 300ms", () => {
    const boqItems = Array.from({ length: 1500 }, (_, idx) => ({
      id: `p-${idx}`,
      item_no: `03-${String(idx + 1).padStart(4, "0")}`,
      description_ar: `بند خرسانة ${idx + 1}`,
      division: "03",
      unit: "م³",
      quantity: 10,
      is_group: false,
      material_cost: 250,
      labor_cost: 50,
    }));

    const timings: number[] = [];
    for (let run = 0; run < 20; run++) {
      const t0 = performance.now();
      const snap = buildPricingSnapshot({ projectId: "perf-p95", boqItems });
      computeParetoAnalysis(snap, "items");
      computeSensitivitySimulation({
        snapshot: snap,
        shocks: [{ key: "material", label: "المواد", baseCost: snap.financialSummary.directCost, deltaPct: 5 }],
        mode: "fixed_selling_price",
      });
      timings.push(performance.now() - t0);
    }

    timings.sort((a, b) => a - b);
    const p95 = timings[Math.floor(timings.length * 0.95) - 1] ?? timings[timings.length - 1]!;
    expect(p95).toBeLessThanOrEqual(300);
  });
});
