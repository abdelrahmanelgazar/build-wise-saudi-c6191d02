import { describe, expect, it } from "vitest";
import {
  computeTemplateDraftCosts,
  convertTemplateToDraft,
  diffTemplateDrafts,
  loadSavedTemplateDraft,
  mergeSubAssemblyIntoDraft,
  saveTemplateDraftAtomic,
  type TemplateResourceDraftLine,
} from "@/lib/template-draft-engine";
import { computePricingPhase2 } from "@/lib/estimation-calc";
import type { BreakdownTemplate } from "@/lib/breakdown-library";

function makeLine(partial: Partial<TemplateResourceDraftLine>): TemplateResourceDraftLine {
  return {
    resourceLineId: partial.resourceLineId ?? `rl-${Math.random().toString(36).slice(2, 7)}`,
    sortOrder: partial.sortOrder ?? 1,
    resource_type: partial.resource_type ?? "material",
    material_category: partial.material_category ?? "primary",
    description_ar: partial.description_ar ?? "مورد",
    description_en: partial.description_en ?? "Resource",
    unit: partial.unit ?? "وحدة",
    quantity: partial.quantity ?? 1,
    unit_price: partial.unit_price === undefined ? 0 : partial.unit_price,
    waste_pct: partial.waste_pct ?? 0,
    is_waste_inclusive: partial.is_waste_inclusive ?? false,
    reuse_cycles: partial.reuse_cycles ?? 1,
    productivity: partial.productivity ?? null,
    priceSource: partial.priceSource ?? { sourceKind: "manual" },
  };
}

describe("Unified Library Template Editor Acceptance Suite (6 Critical Cases)", () => {
  it("1. Waste: net 202 + 5% + 10 acc = 222.10; waste-inclusive 202 + 10 acc = 212.00", () => {
    const exclusive = computeTemplateDraftCosts([
      makeLine({ resource_type: "material", material_category: "primary", quantity: 1, unit_price: 202, waste_pct: 5, is_waste_inclusive: false }),
      makeLine({ resource_type: "material", material_category: "accessory", quantity: 1, unit_price: 10 }),
    ]);
    expect(exclusive.materialTotalCost).toBeCloseTo(222.1, 2);

    const inclusive = computeTemplateDraftCosts([
      makeLine({ resource_type: "material", material_category: "primary", quantity: 1, unit_price: 202, waste_pct: 5, is_waste_inclusive: true }),
      makeLine({ resource_type: "material", material_category: "accessory", quantity: 1, unit_price: 10 }),
    ]);
    expect(inclusive.materialTotalCost).toBeCloseTo(212.0, 2);
  });

  it("2. Reuse cycles: 8 m2 formwork @ 40 SAR over 8 uses = 40.00; changing to 4 uses = 80.00", () => {
    const uses8 = computeTemplateDraftCosts([
      makeLine({ resource_type: "material", quantity: 8, unit_price: 40, reuse_cycles: 8 }),
    ]);
    expect(uses8.directUnitCost).toBeCloseTo(40, 2);

    const uses4 = computeTemplateDraftCosts([
      makeLine({ resource_type: "material", quantity: 8, unit_price: 40, reuse_cycles: 4 }),
    ]);
    expect(uses4.directUnitCost).toBeCloseTo(80, 2);
  });

  it("3. Display & Recall parity: 222.10 + 20 + 30 + 15 + 5 = 292.10/unit and 29,210 for qty 100", () => {
    const summary = computeTemplateDraftCosts(
      [
        makeLine({ resource_type: "material", material_category: "primary", quantity: 1, unit_price: 202, waste_pct: 5 }),
        makeLine({ resource_type: "material", material_category: "accessory", quantity: 1, unit_price: 10 }),
        makeLine({ resource_type: "equipment", quantity: 1, unit_price: 20 }),
        makeLine({ resource_type: "labor", quantity: 1, unit_price: 30 }),
        makeLine({ resource_type: "subcontractor", quantity: 1, unit_price: 15 }),
        makeLine({ resource_type: "quality_control", quantity: 1, unit_price: 5 }),
      ],
      100,
    );
    expect(summary.directUnitCost).toBeCloseTo(292.1, 2);
    expect(summary.trialTotalCost).toBeCloseTo(29210, 2);

    const projectPhase2 = computePricingPhase2({
      directUnitCost: summary.directUnitCost,
      quantity: 100,
      markups: { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 0, round_up_rate: false },
    });
    expect(projectPhase2.lineDirectCost).toBeCloseTo(29210, 2);
  });

  it("4. Impact delta: +10 SAR at qty 1.05 raises direct by +10.50/unit (+1,050 for qty 100)", () => {
    const base = [makeLine({ resourceLineId: "conc-1", quantity: 1.05, unit_price: 245 })];
    const updated = [makeLine({ resourceLineId: "conc-1", quantity: 1.05, unit_price: 255 })];
    const diff = diffTemplateDrafts(base, updated);
    expect(diff.deltaSar).toBeCloseTo(10.5, 2);
    expect(diff.deltaSar * 100).toBeCloseTo(1050, 2);
  });

  it("5. Security & Recovery: idempotent retry, concurrent edit conflict, cross-tenant denial & markup rejection", async () => {
    const tpl: BreakdownTemplate = {
      id: `ut-sec-${Date.now()}`,
      code: "UT-SEC-01",
      division: "Div. 03 - Concrete Works",
      title_ar: "نموذج اختبار أمان",
      title_en: "Security Test Template",
      description_ar: "",
      description_en: "",
      unit: "م³",
      recommended_overhead_pct: 0,
      recommended_profit_pct: 0,
      recommended_risk_pct: 0,
      items: [
        { id: "l1", resource_type: "material", description_ar: "خرسانة", description_en: "Concrete", unit: "م³", quantity: 1, unit_price: 250 },
      ],
    };
    const draft = convertTemplateToDraft({ template: tpl, mode: "edit", updatedBy: "company-A-user" });

    // Save + idempotent replay
    const opId = `op-${tpl.id}-1`;
    const first = await saveTemplateDraftAtomic({ draft, expectedRevision: 1, operationId: opId, approve: false });
    const replay = await saveTemplateDraftAtomic({ draft, expectedRevision: 1, operationId: opId, approve: false });
    expect(first.idempotentReplay).toBe(false);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.savedDraft.revision).toBe(first.savedDraft.revision);

    // Concurrent edit conflict with stale revision 1
    await expect(
      saveTemplateDraftAtomic({ draft, expectedRevision: 1, operationId: `${opId}-stale`, approve: false }),
    ).rejects.toThrow("CONCURRENT_EDIT_CONFLICT");

    // Cross-tenant draft access blocked
    expect(() => loadSavedTemplateDraft(tpl.id, "company-B-user")).toThrow("ACCESS_DENIED");

    // Selling/markup injection blocked
    await expect(
      saveTemplateDraftAtomic({
        draft: first.savedDraft,
        expectedRevision: first.savedDraft.revision,
        operationId: `${opId}-bad`,
        rawPayloadCheck: { selling_unit_price: 300 },
      }),
    ).rejects.toThrow("مرفوض");
  });

  it("6. Sub-assembly merge blocks circular refs and skips duplicate resources", () => {
    const sourceTpl: BreakdownTemplate = {
      id: "sub-tpl-1",
      code: "SUB-01",
      division: "Div. 03 - Concrete Works",
      title_ar: "فرعي",
      title_en: "Sub",
      description_ar: "",
      description_en: "",
      unit: "م²",
      recommended_overhead_pct: 0,
      recommended_profit_pct: 0,
      recommended_risk_pct: 0,
      items: [
        { id: "s1", resource_type: "material", description_ar: "حديد", description_en: "Rebar", unit: "كجم", quantity: 10, unit_price: 3 },
      ],
    };

    const circular = mergeSubAssemblyIntoDraft({
      currentTemplateId: "sub-tpl-1",
      targetUnit: "م²",
      currentLines: [],
      sourceTemplate: sourceTpl,
    });
    expect(circular.ok).toBe(false);

    const okMerge = mergeSubAssemblyIntoDraft({
      currentTemplateId: "parent-tpl",
      targetUnit: "م²",
      currentLines: [makeLine({ resource_type: "material", description_ar: "حديد" })],
      sourceTemplate: sourceTpl,
    });
    expect(okMerge.ok).toBe(true);
    expect(okMerge.skippedDuplicates).toBe(1);
  });
});
