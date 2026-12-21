import { describe, it, expect } from "vitest";
import {
  BoqRevisionStore,
  buildOwnerAllowlistedExport,
  compareBoqRevisionsV2,
  resolveUnitConversion,
  type BoqRevisionItemSnapshot,
} from "../lib/boq-revisions";

function baseItem(overrides: Partial<Omit<BoqRevisionItemSnapshot, "id" | "boqRevisionId" | "lineageId">> = {}) {
  return {
    itemCode: "03-02-01",
    section: "Structural",
    descriptionAr: "توريد وتركيب حديد تسليح",
    descriptionEn: "Supply and fix deformed rebar",
    unit: "ton",
    quantity: 100,
    unitPrice: 2800,
    directUnitCost: 2450,
    pricingMethod: "analyzed" as const,
    ...overrides,
  };
}

describe("BOQ Revision Management Acceptance Suite (R01–R18)", () => {
  it("R01: cloning REV.00 without edits produces zero variance across all items", () => {
    const store = new BoqRevisionStore();
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-1",
      projectId: "proj-1",
      tenderId: null,
      actorId: "u1",
      items: [baseItem()],
    });
    const rev1 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "reprice_same",
      reason: "clone",
      actorId: "u1",
      actorWorkspaceId: "ws-1",
      operationId: "op-r01",
    });
    const cmp = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1.id,
      actorWorkspaceId: "ws-1",
    });
    expect(cmp.variance.netVariance).toBe(0);
    expect(cmp.variance.reconciled).toBe(true);
    expect(cmp.groups[0]?.diffTags).toContain("unchanged");
    expect(rev1.items[0]?.id).not.toBe(rev0.items[0]?.id);
  });

  it("R02 & R03: isolates price-only, qty-only, and combined reference iron case (+56k / -12k / +44k)", () => {
    const store = new BoqRevisionStore();
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-1",
      projectId: "proj-1",
      tenderId: "t1",
      actorId: "u1",
      items: [baseItem({ quantity: 100, unitPrice: 2800 })],
    });
    const rev1 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "reprice_same",
      reason: "price only",
      actorId: "u1",
      actorWorkspaceId: "ws-1",
      operationId: "op-r02a",
    });
    store.updateDraftItem({
      revisionId: rev1.id,
      itemCode: "03-02-01",
      patch: { unitPrice: 2700 },
      actorId: "u1",
      actorWorkspaceId: "ws-1",
    });
    const cmpPriceOnly = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1.id,
      actorWorkspaceId: "ws-1",
    });
    expect(cmpPriceOnly.groups[0]?.diffTags).toContain("price_changed");
    expect(cmpPriceOnly.groups[0]?.diffTags).not.toContain("quantity_changed");

    store.updateDraftItem({
      revisionId: rev1.id,
      itemCode: "03-02-01",
      patch: { quantity: 120, unitPrice: 2700 },
      actorId: "u1",
      actorWorkspaceId: "ws-1",
    });
    const cmpBoth = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1.id,
      actorWorkspaceId: "ws-1",
    });
    expect(cmpBoth.variance.quantityImpact).toBe(56000);
    expect(cmpBoth.variance.priceImpact).toBe(-12000);
    expect(cmpBoth.variance.netVariance).toBe(44000);
    expect(cmpBoth.variance.reconciled).toBe(true);
    expect(cmpBoth.groups[0]?.diffTags).toEqual(
      expect.arrayContaining(["quantity_changed", "price_changed"]),
    );
  });

  it("R04 & R15: flags C35->C40, 20cm->25cm, owner-supplied, EN text & general condition changes with zero price delta", () => {
    const store = new BoqRevisionStore();
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-1",
      projectId: "proj-1",
      tenderId: null,
      actorId: "u1",
      items: [
        baseItem({
          itemCode: "03-01-01",
          descriptionAr: "توريد وصب خرسانة C35 بسماكة 20 سم",
          descriptionEn: "Supply and pour concrete C35 20cm",
          generalCondition: "Standard curing 7 days",
          unit: "m3",
          quantity: 100,
          unitPrice: 500,
        }),
      ],
    });
    const rev1 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "reprice_same",
      reason: "owner technical update",
      actorId: "u1",
      actorWorkspaceId: "ws-1",
      operationId: "op-r04",
    });
    store.updateDraftItem({
      revisionId: rev1.id,
      itemCode: "03-01-01",
      patch: {
        descriptionAr: "صب خرسانة C40 بسماكة 25 سم والخرسانة مقدمة من المالك",
        descriptionEn: "Pour owner-supplied concrete C40 25cm",
        generalCondition: "Chilled curing 14 days",
      },
      actorId: "u1",
      actorWorkspaceId: "ws-1",
    });
    const cmp = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1.id,
      actorWorkspaceId: "ws-1",
    });
    const g = cmp.groups[0]!;
    expect(g.rateTransferAllowed).toBe(false);
    expect(g.specDiffs.length).toBeGreaterThanOrEqual(3);
    expect(g.diffTags).toEqual(
      expect.arrayContaining([
        "spec_changed",
        "scope_boundary_changed",
        "description_en_changed",
        "general_condition_changed",
        "needs_review",
      ]),
    );
  });

  it("R05: marks ambiguous duplicate descriptions for manual review instead of picking first candidate", () => {
    const store = new BoqRevisionStore();
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-1",
      projectId: "proj-1",
      tenderId: null,
      actorId: "u1",
      items: [baseItem({ itemCode: "A1", descriptionAr: "توريد وتركيب باب خشبي قياسي مع الإكسسوارات" })],
    });
    const rev1 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "owner_modified",
      reason: "ambiguous renumber",
      actorId: "u1",
      actorWorkspaceId: "ws-1",
      operationId: "op-r05",
      newOwnerItems: [
        baseItem({ itemCode: "B1", descriptionAr: "توريد وتركيب باب خشبي قياسي مع الإكسسوارات" }),
        baseItem({ itemCode: "B2", descriptionAr: "توريد وتركيب باب خشبي قياسي مع الإكسسوارات" }),
      ],
    });
    const cmp = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1.id,
      actorWorkspaceId: "ws-1",
    });
    expect(cmp.variance.ambiguousCount).toBe(1);
    expect(cmp.groups.some((g) => g.groupType === "ambiguous")).toBe(true);
  });

  it("R06: handles ton <-> kg unit conversion with zero price impact and blocks m2 <-> m3", () => {
    expect(resolveUnitConversion("ton", "kg")).toEqual({
      compatible: true,
      converted: true,
      factor: 0.001,
    });
    expect(resolveUnitConversion("m2", "m3").compatible).toBe(false);
  });

  it("R07 & R08: handles split (100 -> 60+50 = +10, reversed -10) and iron + add 10k - del 36k = +18k", () => {
    const store = new BoqRevisionStore();
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-1",
      projectId: "proj-1",
      tenderId: null,
      actorId: "u1",
      items: [baseItem({ itemCode: "S1", quantity: 1, unitPrice: 100 })],
    });
    const rev1 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "owner_modified",
      reason: "split",
      actorId: "u1",
      actorWorkspaceId: "ws-1",
      operationId: "op-r07",
      newOwnerItems: [
        baseItem({ itemCode: "S1-A", quantity: 1, unitPrice: 60 }),
        baseItem({ itemCode: "S1-B", quantity: 1, unitPrice: 50 }),
      ],
    });
    const fwd = compareBoqRevisionsV2({
      baseRevision: rev0,
      newRevision: rev1,
      manualGroups: [{ baseIds: [rev0.items[0]!.id], newIds: rev1.items.map((i) => i.id) }],
    });
    const rev = compareBoqRevisionsV2({
      baseRevision: rev1,
      newRevision: rev0,
      manualGroups: [{ baseIds: rev1.items.map((i) => i.id), newIds: [rev0.items[0]!.id] }],
    });
    expect(fwd.variance.netVariance).toBe(10);
    expect(rev.variance.netVariance).toBe(-10);

    // R08: iron (+44,000) + added (10,000) - deleted (36,000) = +18,000
    const s2 = new BoqRevisionStore();
    const r0 = s2.createBaselineRevision({
      workspaceId: "ws-1",
      projectId: "p2",
      tenderId: null,
      actorId: "u1",
      items: [
        baseItem({ itemCode: "IRON", quantity: 100, unitPrice: 2800 }),
        baseItem({ itemCode: "DEL", descriptionAr: "توريد وتركيب مظلة سيارات", descriptionEn: "Car park shade", quantity: 1, unitPrice: 36000 }),
      ],
    });
    const r1 = s2.createRevision({
      sourceRevisionId: r0.id,
      mode: "owner_modified",
      reason: "r08",
      actorId: "u1",
      actorWorkspaceId: "ws-1",
      operationId: "op-r08",
      newOwnerItems: [
        baseItem({ itemCode: "IRON", quantity: 120, unitPrice: 2700 }),
        baseItem({ itemCode: "ADD", descriptionAr: "لوحة تحكم كهربائية رئيسية", descriptionEn: "Main electrical panel", quantity: 1, unitPrice: 10000 }),
      ],
    });
    const c8 = s2.compareRevisions({ baseRevisionId: r0.id, newRevisionId: r1.id, actorWorkspaceId: "ws-1" });
    expect(c8.variance.quantityImpact).toBe(56000);
    expect(c8.variance.priceImpact).toBe(-12000);
    expect(c8.variance.additionImpact).toBe(10000);
    expect(c8.variance.deletionImpact).toBe(-36000);
    expect(c8.variance.netVariance).toBe(18000);
    expect(c8.variance.reconciled).toBe(true);
  });

  it("R09, R11, R12, R13, R14, R16, R18: enforces zero/unpriced, idempotency, concurrency, immutability, isolation, allowlisted owner export & restore", () => {
    const store = new BoqRevisionStore();
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-a",
      projectId: "p1",
      tenderId: "t1",
      actorId: "u1",
      items: [
        baseItem({ itemCode: "I1", quantity: 10, unitPrice: 100, directUnitCost: 70, notesInternal: "SECRET MARGIN" }),
        baseItem({ itemCode: "OPT", quantity: 1, unitPrice: 5000, isOptional: true }),
      ],
    });

    // R13: cross-workspace denied
    expect(() => store.getRevision(rev0.id, "ws-b")).toThrow(/PERMISSION_DENIED/);

    // R12: cannot mutate frozen REV.00
    expect(() =>
      store.updateDraftItem({
        revisionId: rev0.id,
        itemCode: "I1",
        patch: { unitPrice: 999 },
        actorId: "u1",
        actorWorkspaceId: "ws-a",
      }),
    ).toThrow(/FROZEN_REVISION_IMMUTABLE/);

    // R11: idempotent createRevision returns identical revision on retry
    const rev1a = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "fresh_zero",
      reason: "re-estimate",
      actorId: "u1",
      actorWorkspaceId: "ws-a",
      operationId: "op-idemp-1",
    });
    const rev1b = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "fresh_zero",
      reason: "re-estimate",
      actorId: "u1",
      actorWorkspaceId: "ws-a",
      operationId: "op-idemp-1",
    });
    expect(rev1a.id).toBe(rev1b.id);
    // fresh_zero sets unitPrice to null (unpriced), NOT 0
    expect(rev1a.items[0]?.unitPrice).toBeNull();

    // R11: different payload with same operationId rejected
    expect(() =>
      store.createRevision({
        sourceRevisionId: rev0.id,
        mode: "reprice_same",
        reason: "tampered",
        actorId: "u1",
        actorWorkspaceId: "ws-a",
        operationId: "op-idemp-1",
      }),
    ).toThrow(/IDEMPOTENCY_CONFLICT/);

    // R11: single active draft policy enforced
    expect(() =>
      store.createRevision({
        sourceRevisionId: rev0.id,
        mode: "reprice_same",
        reason: "second draft",
        actorId: "u1",
        actorWorkspaceId: "ws-a",
        operationId: "op-second",
      }),
    ).toThrow(/ACTIVE_DRAFT_EXISTS/);

    // R14: comparison becomes stale when draft mutates
    const cmpBefore = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1a.id,
      actorWorkspaceId: "ws-a",
    });
    store.updateDraftItem({
      revisionId: rev1a.id,
      itemCode: "I1",
      patch: { unitPrice: 120 },
      actorId: "u1",
      actorWorkspaceId: "ws-a",
    });
    expect(store.getComparison(cmpBefore.id)?.status).toBe("stale");

    // R16: allowlisted owner export strips cost, profit, formulas & internal notes
    const ownerExport = buildOwnerAllowlistedExport(rev0);
    const json = JSON.stringify(ownerExport);
    expect(json).not.toContain("directUnitCost");
    expect(json).not.toContain("SECRET MARGIN");
    expect(json).not.toContain("notesInternal");

    // R18: freeze REV.01, then restore REV.00 as REV.02 without overwriting REV.01
    store.freezeRevision({ revisionId: rev1a.id, actorId: "u1", actorWorkspaceId: "ws-a" });
    const rev2 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "restore",
      reason: "restore from REV.00",
      actorId: "u1",
      actorWorkspaceId: "ws-a",
      operationId: "op-restore",
    });
    expect(rev2.revLabel).toBe("REV.02");
    expect(rev2.parentRevisionId).toBe(rev0.id);
    expect(store.getRevision(rev1a.id)?.state).toBe("approved");
  });

  it("R17: compares 1,500 items cleanly well under 300ms", () => {
    const store = new BoqRevisionStore();
    const items = Array.from({ length: 1500 }, (_, i) =>
      baseItem({ itemCode: `IT-${i + 1}`, quantity: 10 + (i % 5), unitPrice: 100 + (i % 20) }),
    );
    const rev0 = store.createBaselineRevision({
      workspaceId: "ws-perf",
      projectId: "p-perf",
      tenderId: null,
      actorId: "u1",
      items,
    });
    const rev1 = store.createRevision({
      sourceRevisionId: rev0.id,
      mode: "reprice_same",
      reason: "perf",
      actorId: "u1",
      actorWorkspaceId: "ws-perf",
      operationId: "op-perf",
    });
    const t0 = performance.now();
    const cmp = store.compareRevisions({
      baseRevisionId: rev0.id,
      newRevisionId: rev1.id,
      actorWorkspaceId: "ws-perf",
    });
    const elapsed = performance.now() - t0;
    expect(cmp.variance.reconciled).toBe(true);
    expect(elapsed).toBeLessThan(300);
  });
});
