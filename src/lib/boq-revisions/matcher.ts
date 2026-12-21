/**
 * Multi-Signal BOQ Revision Matcher & Diff Classifier (BOQ_REVISION_MANAGEMENT_AR V1.0 §4)
 * - Matches by: lineageId -> ownerKey -> itemCode + context -> AR/EN text similarity.
 * - Never matches by row number or price similarity alone.
 * - Preserves technical spec tokens (e.g. C35 vs C40, 20cm vs 25cm, owner-supplied).
 * - Separates ITEM IDENTITY from RATE TRANSFER ELIGIBILITY.
 * - Emits multiple simultaneous DiffTags per group (never hides zero-cost technical changes).
 */

import {
  aggregateVarianceBreakdown,
  computeItemSellingTotal,
  decomposePairVariance,
} from "./variance-engine";
import type {
  BoqDiffTag,
  BoqMatchGroup,
  BoqRevisionComparisonResult,
  BoqRevisionItemSnapshot,
  BoqRevisionRecord,
} from "./types";

const UNIT_ALIASES: Record<string, { canonical: string; toBaseFactor: number }> = {
  ton: { canonical: "ton", toBaseFactor: 1 },
  "طن": { canonical: "ton", toBaseFactor: 1 },
  t: { canonical: "ton", toBaseFactor: 1 },
  kg: { canonical: "ton", toBaseFactor: 0.001 },
  "كجم": { canonical: "ton", toBaseFactor: 0.001 },
  "كيلو": { canonical: "ton", toBaseFactor: 0.001 },
  m2: { canonical: "m2", toBaseFactor: 1 },
  "م2": { canonical: "m2", toBaseFactor: 1 },
  "م²": { canonical: "m2", toBaseFactor: 1 },
  sqm: { canonical: "m2", toBaseFactor: 1 },
  m3: { canonical: "m3", toBaseFactor: 1 },
  "م3": { canonical: "m3", toBaseFactor: 1 },
  "م³": { canonical: "m3", toBaseFactor: 1 },
  cum: { canonical: "m3", toBaseFactor: 1 },
  m: { canonical: "m", toBaseFactor: 1 },
  "م": { canonical: "m", toBaseFactor: 1 },
  "م.ط": { canonical: "m", toBaseFactor: 1 },
  lm: { canonical: "m", toBaseFactor: 1 },
  no: { canonical: "no", toBaseFactor: 1 },
  nr: { canonical: "no", toBaseFactor: 1 },
  "عدد": { canonical: "no", toBaseFactor: 1 },
  ls: { canonical: "ls", toBaseFactor: 1 },
  "مقطوع": { canonical: "ls", toBaseFactor: 1 },
};

function normalizeSearchText(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .replace(/[\u064B-\u065F\u0670]/g, "") // strip diacritics only
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function resolveUnitConversion(
  baseUnit: string,
  newUnit: string,
): { compatible: boolean; converted: boolean; factor: number | null } {
  const bKey = baseUnit.trim().toLowerCase();
  const nKey = newUnit.trim().toLowerCase();
  if (bKey === nKey) return { compatible: true, converted: false, factor: 1 };
  const bInfo = UNIT_ALIASES[bKey];
  const nInfo = UNIT_ALIASES[nKey];
  if (!bInfo || !nInfo) return { compatible: false, converted: false, factor: null };
  if (bInfo.canonical !== nInfo.canonical) return { compatible: false, converted: false, factor: null };
  return {
    compatible: true,
    converted: true,
    factor: nInfo.toBaseFactor / bInfo.toBaseFactor,
  };
}

/** Extracts critical technical specification tokens (grades, thicknesses, supply scope). */
export function extractTechnicalTokens(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const concrete = text.match(/\bC\s*(\d{2})\b/i);
  if (concrete) out["concrete_grade"] = `C${concrete[1]}`;

  const thickCm = text.match(/(?:سماك[ةه]|سمك|thickness)?\s*(\d+(?:\.\d+)?)\s*(?:سم|cm)\b/i);
  if (thickCm) out["thickness_cm"] = `${thickCm[1]}cm`;

  const diaMm = text.match(/(?:قطر|dia|Ø|φ)?\s*(\d+(?:\.\d+)?)\s*(?:مم|mm)\b/i);
  if (diaMm) out["diameter_mm"] = `${diaMm[1]}mm`;

  if (/مقدم[ةه]?\s+من\s+المالك|supplied\s+by\s+owner|owner[- ]supplied|free\s+issue/i.test(text)) {
    out["supply_scope"] = "owner_supplied";
  } else if (/توريد\s*و\s*(?:صب|تركيب|تنفيذ)|supply\s+and\s+(?:install|pour|apply)/i.test(text)) {
    out["supply_scope"] = "supply_and_install";
  } else if (/توريد\s+فقط|supply\s+only/i.test(text)) {
    out["supply_scope"] = "supply_only";
  } else if (/(?:صب|تركيب|تنفيذ)\s+فقط|install\s+only|labor\s+only/i.test(text)) {
    out["supply_scope"] = "install_only";
  }
  return out;
}

function tokenJaccard(a: string, b: string): number {
  const sa = new Set(normalizeSearchText(a).split(" ").filter((t) => t.length > 1));
  const sb = new Set(normalizeSearchText(b).split(" ").filter((t) => t.length > 1));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

function compareSpecs(
  baseItem: BoqRevisionItemSnapshot,
  newItem: BoqRevisionItemSnapshot,
): Array<{ field: string; before: string; after: string }> {
  const bTokens = {
    ...extractTechnicalTokens(`${baseItem.descriptionAr} ${baseItem.descriptionEn ?? ""}`),
    ...(baseItem.specs
      ? Object.fromEntries(Object.entries(baseItem.specs).map(([k, v]) => [k, String(v)]))
      : {}),
  };
  const nTokens = {
    ...extractTechnicalTokens(`${newItem.descriptionAr} ${newItem.descriptionEn ?? ""}`),
    ...(newItem.specs
      ? Object.fromEntries(Object.entries(newItem.specs).map(([k, v]) => [k, String(v)]))
      : {}),
  };
  const keys = new Set([...Object.keys(bTokens), ...Object.keys(nTokens)]);
  const diffs: Array<{ field: string; before: string; after: string }> = [];
  for (const k of keys) {
    const bv = bTokens[k] ?? "";
    const nv = nTokens[k] ?? "";
    if (bv !== nv) diffs.push({ field: k, before: bv || "—", after: nv || "—" });
  }
  return diffs;
}

function makeGroupId(prefix: string, idx: number): string {
  return `${prefix}-${idx}`;
}

/**
 * Classifies a matched 1:1 pair with all simultaneous diff tags and financial impacts.
 */
function buildMatchedGroup(params: {
  id: string;
  base: BoqRevisionItemSnapshot;
  next: BoqRevisionItemSnapshot;
  matchBasis: BoqMatchGroup["matchBasis"];
  confidence: number;
}): BoqMatchGroup {
  const { id, base, next, matchBasis, confidence } = params;
  const tags: BoqDiffTag[] = [];
  const specDiffs = compareSpecs(base, next);

  const unitCheck = resolveUnitConversion(base.unit, next.unit);
  if (unitCheck.converted) tags.push("unit_converted", "unit_changed");
  else if (!unitCheck.compatible) tags.push("unit_changed", "needs_review");

  if (normalizeSearchText(base.descriptionAr) !== normalizeSearchText(next.descriptionAr)) {
    tags.push("description_changed");
  }
  if (normalizeSearchText(base.descriptionEn) !== normalizeSearchText(next.descriptionEn)) {
    tags.push("description_en_changed");
  }
  if ((base.generalCondition ?? "") !== (next.generalCondition ?? "")) {
    tags.push("general_condition_changed", "needs_review");
  }
  if (specDiffs.length > 0) {
    tags.push("spec_changed", "needs_review");
    if (specDiffs.some((d) => d.field === "supply_scope")) {
      tags.push("scope_boundary_changed");
    }
  }
  if ((base.section ?? "") !== (next.section ?? "") || (base.sheetName ?? "") !== (next.sheetName ?? "")) {
    tags.push("section_moved");
  }
  if (base.itemCode !== next.itemCode) tags.push("renumbered");

  const qChanged = Math.abs(base.quantity - next.quantity * (unitCheck.factor ?? 1)) > 1e-6;
  if (qChanged && unitCheck.compatible) tags.push("quantity_changed");
  if (next.quantity === 0) tags.push("zero_quantity");
  if (next.isOptional) tags.push("optional_item");
  if (next.pricingMethod === "included_in_other") tags.push("included_in_other");

  const pChanged =
    base.unitPrice !== null &&
    next.unitPrice !== null &&
    Math.abs(
      base.unitPrice -
        (unitCheck.factor && unitCheck.factor > 0 ? next.unitPrice / unitCheck.factor : next.unitPrice),
    ) > 1e-6;
  if (pChanged && unitCheck.compatible) tags.push("price_changed");
  if (next.unitPrice === null && !next.isOptional && next.pricingMethod !== "included_in_other") {
    tags.push("unpriced");
  }
  if ((base.pricingMethod ?? "manual") !== (next.pricingMethod ?? "manual")) {
    tags.push("pricing_method_changed");
  }

  // Analysis / supplier / markup comparison
  const baseComps = JSON.stringify(
    (base.analysisComponents ?? []).map((c) => [
      c.resourceType, c.nameAr, c.quantity, c.wastePct, c.reuseCycles, c.unitPrice, c.formula ?? "",
    ]),
  );
  const newComps = JSON.stringify(
    (next.analysisComponents ?? []).map((c) => [
      c.resourceType, c.nameAr, c.quantity, c.wastePct, c.reuseCycles, c.unitPrice, c.formula ?? "",
    ]),
  );
  if (baseComps !== newComps) tags.push("analysis_changed");

  const baseSup = JSON.stringify((base.analysisComponents ?? []).map((c) => [c.supplierName ?? "", c.quoteRef ?? ""]));
  const newSup = JSON.stringify((next.analysisComponents ?? []).map((c) => [c.supplierName ?? "", c.quoteRef ?? ""]));
  if (baseSup !== newSup) tags.push("supplier_changed");

  if (
    (base.markupPct ?? 0) !== (next.markupPct ?? 0) ||
    (base.indirectPct ?? 0) !== (next.indirectPct ?? 0) ||
    (base.overheadPct ?? 0) !== (next.overheadPct ?? 0) ||
    (base.riskPct ?? 0) !== (next.riskPct ?? 0)
  ) {
    tags.push("markup_changed");
  }

  const rateTransferAllowed =
    unitCheck.compatible &&
    specDiffs.length === 0 &&
    !tags.includes("general_condition_changed") &&
    !tags.includes("scope_boundary_changed");

  let rateTransferBlockReason: string | undefined;
  if (!unitCheck.compatible) {
    rateTransferBlockReason = `وحدة القياس غير متوافقة (${base.unit} ← ${next.unit})`;
  } else if (specDiffs.length > 0) {
    rateTransferBlockReason = `تغير فني يتطلب مراجعة (${specDiffs.map((d) => `${d.field}: ${d.before}←${d.after}`).join("، ")})`;
  } else if (tags.includes("general_condition_changed")) {
    rateTransferBlockReason = "تغير الشرط العام للقسم يتطلب مراجعة المهندس";
  }

  if (tags.length === 0) tags.push("unchanged");

  const isEquivalent = unitCheck.compatible && specDiffs.length === 0;
  const variance = decomposePairVariance({
    q0: base.quantity,
    p0: base.unitPrice,
    q1: next.quantity,
    p1: next.unitPrice,
    unitConversionFactor: unitCheck.factor,
    isEquivalent,
  });

  return {
    id,
    groupType: "one_to_one",
    decision: rateTransferAllowed ? "confirm_identity" : "pending",
    rateTransferAllowed,
    ...(rateTransferBlockReason ? { rateTransferBlockReason } : {}),
    matchBasis,
    confidenceScore: confidence,
    diffTags: Array.from(new Set(tags)),
    baseItems: [base],
    newItems: [next],
    baseTotal: variance.baseTotal,
    newTotal: variance.newTotal,
    quantityImpact: variance.quantityImpact,
    priceImpact: variance.priceImpact,
    additionImpact: 0,
    deletionImpact: 0,
    scopeChangeImpact: variance.scopeChangeImpact,
    roundingAdjustment: variance.roundingAdjustment,
    netDelta: variance.netDelta,
    specDiffs,
    unitConversionFactor: unitCheck.factor,
  };
}

/**
 * Compares two revisions cleanly without mutating either side.
 */
export function compareBoqRevisionsV2(params: {
  baseRevision: BoqRevisionRecord;
  newRevision: BoqRevisionRecord;
  manualGroups?: Array<{ baseIds: string[]; newIds: string[]; reason?: string }>;
}): BoqRevisionComparisonResult {
  const { baseRevision, newRevision, manualGroups = [] } = params;
  const usedBase = new Set<string>();
  const usedNew = new Set<string>();
  const groups: BoqMatchGroup[] = [];
  let seq = 1;

  // 0. Explicit manual split / merge / link groups take precedence
  for (const mg of manualGroups) {
    const bItems = baseRevision.items.filter((i) => mg.baseIds.includes(i.id));
    const nItems = newRevision.items.filter((i) => mg.newIds.includes(i.id));
    if (bItems.length === 0 && nItems.length === 0) continue;
    bItems.forEach((i) => usedBase.add(i.id));
    nItems.forEach((i) => usedNew.add(i.id));
    const bTot = bItems.reduce((s, i) => s + computeItemSellingTotal(i), 0);
    const nTot = nItems.reduce((s, i) => s + computeItemSellingTotal(i), 0);
    const delta = Math.round((nTot - bTot + Number.EPSILON) * 100) / 100;
    const gType =
      bItems.length === 1 && nItems.length > 1
        ? "one_to_many"
        : bItems.length > 1 && nItems.length === 1
          ? "many_to_one"
          : "one_to_one";
    groups.push({
      id: makeGroupId("grp", seq++),
      groupType: gType,
      decision: gType === "one_to_many" ? "split" : gType === "many_to_one" ? "merge" : "confirm_identity",
      rateTransferAllowed: false,
      matchBasis: "manual",
      confidenceScore: 1,
      diffTags: [gType === "one_to_many" ? "scope_boundary_changed" : "needs_review"],
      baseItems: bItems,
      newItems: nItems,
      baseTotal: Math.round((bTot + Number.EPSILON) * 100) / 100,
      newTotal: Math.round((nTot + Number.EPSILON) * 100) / 100,
      quantityImpact: 0,
      priceImpact: 0,
      additionImpact: 0,
      deletionImpact: 0,
      scopeChangeImpact: delta,
      roundingAdjustment: 0,
      netDelta: delta,
      specDiffs: [],
      ...(mg.reason ? { decisionReason: mg.reason } : {}),
    });
  }

  // 1. Trusted lineageId matching (1:1 unique)
  const baseByLineage = new Map<string, BoqRevisionItemSnapshot[]>();
  const newByLineage = new Map<string, BoqRevisionItemSnapshot[]>();
  for (const b of baseRevision.items) {
    if (usedBase.has(b.id)) continue;
    const arr = baseByLineage.get(b.lineageId) ?? [];
    arr.push(b);
    baseByLineage.set(b.lineageId, arr);
  }
  for (const n of newRevision.items) {
    if (usedNew.has(n.id)) continue;
    const arr = newByLineage.get(n.lineageId) ?? [];
    arr.push(n);
    newByLineage.set(n.lineageId, arr);
  }
  for (const [lineage, bArr] of baseByLineage) {
    const nArr = newByLineage.get(lineage);
    if (bArr.length === 1 && nArr && nArr.length === 1) {
      usedBase.add(bArr[0]!.id);
      usedNew.add(nArr[0]!.id);
      groups.push(
        buildMatchedGroup({
          id: makeGroupId("grp", seq++),
          base: bArr[0]!,
          next: nArr[0]!,
          matchBasis: "lineage",
          confidence: 1,
        }),
      );
    }
  }

  // 2. Owner unique key matching
  const remBase = () => baseRevision.items.filter((i) => !usedBase.has(i.id));
  const remNew = () => newRevision.items.filter((i) => !usedNew.has(i.id));
  for (const b of remBase()) {
    if (!b.ownerKey) continue;
    const candidates = remNew().filter((n) => n.ownerKey && n.ownerKey === b.ownerKey);
    if (candidates.length === 1) {
      usedBase.add(b.id);
      usedNew.add(candidates[0]!.id);
      groups.push(
        buildMatchedGroup({
          id: makeGroupId("grp", seq++),
          base: b,
          next: candidates[0]!,
          matchBasis: "owner_key",
          confidence: 0.98,
        }),
      );
    }
  }

  // 3. Item code + unique context matching
  for (const b of remBase()) {
    const sameCode = remNew().filter((n) => n.itemCode && n.itemCode === b.itemCode);
    if (sameCode.length === 1) {
      usedBase.add(b.id);
      usedNew.add(sameCode[0]!.id);
      groups.push(
        buildMatchedGroup({
          id: makeGroupId("grp", seq++),
          base: b,
          next: sameCode[0]!,
          matchBasis: "item_code_context",
          confidence: 0.92,
        }),
      );
    }
  }

  // 4. Text similarity (evaluate all candidates; flag ambiguity instead of grabbing first!)
  for (const b of remBase()) {
    const scored = remNew()
      .map((n) => ({
        item: n,
        score: tokenJaccard(
          `${b.descriptionAr} ${b.descriptionEn ?? ""}`,
          `${n.descriptionAr} ${n.descriptionEn ?? ""}`,
        ),
      }))
      .filter((x) => x.score >= 0.55)
      .sort((a, b2) => b2.score - a.score);

    if (scored.length === 1 && scored[0]!.score >= 0.72) {
      usedBase.add(b.id);
      usedNew.add(scored[0]!.item.id);
      groups.push(
        buildMatchedGroup({
          id: makeGroupId("grp", seq++),
          base: b,
          next: scored[0]!.item,
          matchBasis: "text_similarity",
          confidence: Number(scored[0]!.score.toFixed(2)),
        }),
      );
    } else if (scored.length >= 2 && Math.abs(scored[0]!.score - scored[1]!.score) < 0.15) {
      // Mark ambiguous — do NOT arbitrarily match first candidate!
      usedBase.add(b.id);
      const bTot = computeItemSellingTotal(b);
      groups.push({
        id: makeGroupId("grp", seq++),
        groupType: "ambiguous",
        decision: "pending",
        rateTransferAllowed: false,
        rateTransferBlockReason: "أكثر من بند مرشح متقارب في التشابه — يحتاج مراجعة يدوية",
        matchBasis: "none",
        confidenceScore: Number(scored[0]!.score.toFixed(2)),
        diffTags: ["ambiguous_match", "needs_review"],
        baseItems: [b],
        newItems: [],
        baseTotal: bTot,
        newTotal: 0,
        quantityImpact: 0,
        priceImpact: 0,
        additionImpact: 0,
        deletionImpact: 0,
        scopeChangeImpact: -bTot,
        roundingAdjustment: 0,
        netDelta: -bTot,
        specDiffs: [],
      });
    }
  }

  // 5. Remaining deleted items (in base only)
  for (const b of remBase()) {
    const bTot = computeItemSellingTotal(b);
    groups.push({
      id: makeGroupId("grp", seq++),
      groupType: "deleted",
      decision: "deleted",
      rateTransferAllowed: false,
      matchBasis: "none",
      confidenceScore: 1,
      diffTags: ["deleted"],
      baseItems: [b],
      newItems: [],
      baseTotal: bTot,
      newTotal: 0,
      quantityImpact: 0,
      priceImpact: 0,
      additionImpact: 0,
      deletionImpact: -bTot,
      scopeChangeImpact: 0,
      roundingAdjustment: 0,
      netDelta: -bTot,
      specDiffs: [],
    });
  }

  // 6. Remaining added items (in new only)
  for (const n of remNew()) {
    const nTot = computeItemSellingTotal(n);
    const addTags: BoqDiffTag[] = ["added"];
    if (n.unitPrice === null && !n.isOptional && n.pricingMethod !== "included_in_other") {
      addTags.push("unpriced");
    }
    if (n.isOptional) addTags.push("optional_item");
    groups.push({
      id: makeGroupId("grp", seq++),
      groupType: "added",
      decision: "new_item",
      rateTransferAllowed: false,
      matchBasis: "none",
      confidenceScore: 1,
      diffTags: addTags,
      baseItems: [],
      newItems: [n],
      baseTotal: 0,
      newTotal: nTot,
      quantityImpact: 0,
      priceImpact: 0,
      additionImpact: nTot,
      deletionImpact: 0,
      scopeChangeImpact: 0,
      roundingAdjustment: 0,
      netDelta: nTot,
      specDiffs: [],
    });
  }

  const variance = aggregateVarianceBreakdown({
    groups,
    baseVatRate: baseRevision.vatRate,
    newVatRate: newRevision.vatRate,
    baseCurrency: baseRevision.currency,
    newCurrency: newRevision.currency,
  });

  const tagCounts: Record<string, number> = {};
  for (const g of groups) {
    for (const tag of g.diffTags) {
      tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    }
  }

  return {
    id: `cmp-${baseRevision.id}-${newRevision.id}`,
    scopeId: newRevision.scopeId,
    baseRevisionId: baseRevision.id,
    newRevisionId: newRevision.id,
    baseRevLabel: baseRevision.revLabel,
    newRevLabel: newRevision.revLabel,
    baseContentHash: baseRevision.contentHash,
    newContentHash: newRevision.contentHash,
    matcherVersion: "v2",
    currency: newRevision.currency,
    status: variance.ambiguousCount === 0 ? "computed" : "computed",
    variance,
    groups,
    tagCounts,
    createdAt: new Date().toISOString(),
  };
}
