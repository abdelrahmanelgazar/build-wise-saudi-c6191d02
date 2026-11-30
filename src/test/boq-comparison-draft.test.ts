import { describe, expect, it } from "vitest";
import { applyLocalDraft } from "../../scripts/local-estimation-query";

const date = "2026-11-30T01:00:00.000Z";
const draft = {
  boqUpdatedAt: date,
  analysisRevision: 1,
  scopeNote: "Owner scope verified",
  rows: [
    {
      resource_type: "material",
      description_ar: "Concrete",
      unit: "m3",
      quantity: 1,
      unit_price: 248,
      waste_pct: 5,
      is_waste_inclusive: true,
    },
  ],
};

function workspace(revision = 1, decision = "approved") {
  return JSON.stringify({
    boq_items: [
      { id: "boq", project_id: "project", updated_at: date, analysis_revision: revision },
    ],
    boq_comparison_items: [
      {
        id: "proposal",
        batch_id: "batch",
        project_id: "project",
        boq_item_id: "boq",
        review_decision: decision,
        updated_at: date,
        apply_status: "not_applied",
        match_status: "PARTIAL_MATCH",
        comparison_draft: draft,
      },
    ],
  });
}

describe("Applying an edited BOQ comparison item", () => {
  it("writes the approved rows and syncs direct cost without counting inclusive waste twice", () => {
    const applied = applyLocalDraft(workspace(), "proposal", date);
    const result = JSON.parse(applied);
    expect(result.boq_items[0]).toMatchObject({ material_cost: 248, analysis_revision: 2 });
    expect(result.price_analysis_items).toHaveLength(1);
    expect(result.boq_comparison_items[0].apply_status).toBe("applied");
    expect(applyLocalDraft(applied, "proposal", date)).toBe(applied);
  });
  it("rejects stale owner data and unapproved edits", () => {
    expect(() => applyLocalDraft(workspace(2), "proposal", date)).toThrow("BOQ item changed");
    expect(() => applyLocalDraft(workspace(1, "pending_decision"), "proposal", date)).toThrow(
      "approval changed",
    );
  });
});
