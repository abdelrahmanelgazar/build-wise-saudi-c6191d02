/**
 * Engineering BOQ Matching & Template Recall Engine
 * Implements QUOTE_SCAN_TRANSLATION_AND_BOQ_MATCHING_PLAN.md (§5):
 * - Excludes headings (is_group) and total/summary rows
 * - Extracts element type, concrete grade (MPa), finish (fair-faced), scope (supply_only vs supply_and_install), and exclusions
 * - Evaluates UOM compatibility using uom-registry
 * - Distinguishes Retaining Wall (40 MPa fair-faced) vs Raft (40 MPa) vs Ready-Mix Concrete Supply (40 MPa)
 * - Returns top-3 candidates with reasons, conflicts, and library-gap detection
 * - Protects manual analyses on BOQ re-import
 */

import { getAllBreakdownTemplates, type BreakdownTemplate } from "./breakdown-library";
import { csiDivisionCode } from "./csi-divisions";
import { normalizeArabicNumerals } from "./quote-document-extractor";
import { previewUomConversion, resolveCanonicalUom } from "./uom-registry";

export type EngineeringElementType =
  | "retaining_wall"
  | "raft_foundation"
  | "column"
  | "slab"
  | "beam"
  | "footing"
  | "concrete_supply_only"
  | "masonry"
  | "waterproofing"
  | "finishing"
  | "mep"
  | "unknown";

export type ExecutionScope = "supply_and_install" | "supply_only" | "install_only";

export interface BoqEngineeringProfile {
  elementType: EngineeringElementType;
  concreteGradeMpa: number | null;
  finishType: "fair_faced" | "standard" | null;
  scope: ExecutionScope;
  explicitExclusions: string[];
  canonicalUom: string | null;
}

export interface BoqMatchCandidate {
  templateId: string;
  templateCode: string;
  titleAr: string;
  titleEn: string;
  unit: string;
  matchScore: number;
  reasons: string[];
  conflicts: string[];
  uomConversionFactor: number | null;
  rebarExcludedInTemplate: boolean;
}

export type BoqMatchDecisionStatus =
  | "auto_recalled_ready"
  | "needs_review"
  | "library_gap"
  | "preserved_manual";

export interface BoqItemMatchResult {
  boqItemId: string;
  itemNo: string;
  descriptionAr: string;
  profile: BoqEngineeringProfile;
  decisionStatus: BoqMatchDecisionStatus;
  topCandidates: BoqMatchCandidate[];
  selectedCandidate: BoqMatchCandidate | null;
  summaryReason: string;
}

export function isEligibleForBoqMatching(item: {
  is_group?: boolean | null;
  description_ar?: string | null;
  quantity?: number | null;
}): boolean {
  if (item.is_group) return false;
  const desc = normalizeArabicNumerals(String(item.description_ar ?? "")).trim();
  if (!desc) return false;
  if (/^(الإجمالي|المجموع|total|sub\s*total|grand\s*total)/i.test(desc)) return false;
  return true;
}

export function extractBoqEngineeringProfile(params: {
  descriptionAr?: string | null;
  descriptionEn?: string | null;
  unit?: string | null;
  parentDescription?: string | null;
}): BoqEngineeringProfile {
  const combined = normalizeArabicNumerals(
    `${params.descriptionAr ?? ""} ${params.descriptionEn ?? ""} ${params.parentDescription ?? ""}`,
  ).toLowerCase();

  let elementType: EngineeringElementType = "unknown";
  if (/(توريد\s*خرسانة|خرسانة\s*جاهزة\s*فقط|supply\s*only.*concrete|ready\s*mix\s*supply|concrete\s*supply)/i.test(combined)) {
    elementType = "concrete_supply_only";
  } else if (/(حائط\s*استنادي|جدار\s*استنادي|حائط\s*خرساني|جدار\s*خرساني|retaining\s*wall|shear\s*wall|concrete\s*wall)/i.test(combined)) {
    elementType = "retaining_wall";
  } else if (/(لبشة|حصيرة|raft|mat\s*foundation)/i.test(combined)) {
    elementType = "raft_foundation";
  } else if (/(عمود|أعمدة|column)/i.test(combined)) {
    elementType = "column";
  } else if (/(بلاطة|سقف|slab)/i.test(combined)) {
    elementType = "slab";
  } else if (/(ميدة|كمرة|جسر|beam|grade\s*beam)/i.test(combined)) {
    elementType = "beam";
  } else if (/(قاعدة|قواعد|footing)/i.test(combined)) {
    elementType = "footing";
  } else if (/(طوب|بلوك|مباني|masonry|cmu|blockwork)/i.test(combined)) {
    elementType = "masonry";
  } else if (/(عزل|بيتومين|waterproof|membrane)/i.test(combined)) {
    elementType = "waterproofing";
  } else if (/(بلاط|سيراميك|دهان|لياسة|جبس|plaster|paint|tile|ceramic)/i.test(combined)) {
    elementType = "finishing";
  }

  let scope: ExecutionScope = "supply_and_install";
  if (
    elementType === "concrete_supply_only" ||
    /(توريد\s*فقط|supply\s*only|material\s*only)/i.test(combined)
  ) {
    scope = "supply_only";
  } else if (/(مصنعية\s*فقط|تركيب\s*فقط|workmanship\s*only|install\s*only|labor\s*only)/i.test(combined)) {
    scope = "install_only";
  }

  const mpaMatch = combined.match(/\b(\d{2,3})\s*(?:mpa|ميجا|n\/mm2|c(\d{2}))/i) ?? combined.match(/\bc(\d{2})\b/i);
  const concreteGradeMpa = mpaMatch ? Number(mpaMatch[1]) : null;

  const finishType = /(وجه\s*ظاهر|خرسانة\s*ظاهرة|fair[- ]?faced|architectural\s*concrete)/i.test(combined)
    ? "fair_faced"
    : null;

  const explicitExclusions: string[] = [];
  if (/(بدون\s*حديد|غير\s*شامل\s*(?:ال)?حديد|استثناء\s*(?:ال)?تسليح|rebar\s*excluded|without\s*rebar|excl(?:uding)?\s*rebar)/i.test(combined)) {
    explicitExclusions.push("rebar_excluded");
  }

  const canonicalUom = resolveCanonicalUom(params.unit ?? "")?.code ?? null;

  return {
    elementType,
    concreteGradeMpa,
    finishType,
    scope,
    explicitExclusions,
    canonicalUom,
  };
}

function templateHasRebar(tpl: BreakdownTemplate): boolean {
  return tpl.items.some((i) =>
    /(حديد|تسليح|rebar|steel|reinforcement)/i.test(`${i.description_ar} ${i.description_en}`),
  );
}

export function scoreTemplateCompatibility(
  boqProfile: BoqEngineeringProfile,
  boqText: string,
  boqUnit: string,
  boqDivision: string | null,
  tpl: BreakdownTemplate,
): BoqMatchCandidate {
  const tplText = `${tpl.title_ar} ${tpl.title_en} ${tpl.description_ar} ${tpl.code}`;
  const tplProfile = extractBoqEngineeringProfile({
    descriptionAr: tpl.title_ar,
    descriptionEn: `${tpl.title_en} ${tpl.description_ar}`,
    unit: tpl.unit,
  });

  let score = 0;
  const reasons: string[] = [];
  const conflicts: string[] = [];

  // 1. Element type compatibility (Critical gate)
  if (boqProfile.elementType !== "unknown" && tplProfile.elementType !== "unknown") {
    if (boqProfile.elementType === tplProfile.elementType) {
      score += 45;
      reasons.push(`تطابق نوع العنصر (${boqProfile.elementType})`);
    } else {
      score -= 45;
      conflicts.push(`تعارض نوع العنصر: البند (${boqProfile.elementType}) مقابل النموذج (${tplProfile.elementType})`);
    }
  }

  // 2. Scope compatibility (supply_only vs supply_and_install)
  if (boqProfile.scope === tplProfile.scope) {
    score += 20;
    reasons.push(`تطابق نطاق العمل (${boqProfile.scope})`);
  } else {
    score -= 40;
    conflicts.push(`تعارض النطاق: البند (${boqProfile.scope}) مقابل النموذج (${tplProfile.scope})`);
  }

  // 3. UOM compatibility
  let uomFactor: number | null = 1;
  const boqUom = resolveCanonicalUom(boqUnit);
  const tplUom = resolveCanonicalUom(tpl.unit);
  if (boqUom && tplUom) {
    if (boqUom.code === tplUom.code) {
      score += 15;
      reasons.push(`تطابق وحدة القياس (${boqUom.code})`);
    } else {
      const conv = previewUomConversion({
        quantity: 1,
        unitPrice: 1,
        fromUom: boqUom.code,
        toUom: tplUom.code,
      });
      if (conv.compatible && conv.conversionFactor) {
        uomFactor = conv.conversionFactor;
        score += 10;
        reasons.push(`تحويل وحدة موثّق (${boqUom.code} -> ${tplUom.code} × ${conv.conversionFactor})`);
      } else {
        uomFactor = null;
        score -= 25;
        conflicts.push(`تعارض وحدة القياس: ${boqUnit} مقابل ${tpl.unit}`);
      }
    }
  }

  // 4. Concrete grade & finish
  if (boqProfile.concreteGradeMpa && tplProfile.concreteGradeMpa) {
    if (boqProfile.concreteGradeMpa === tplProfile.concreteGradeMpa) {
      score += 10;
      reasons.push(`تطابق مقاومة الخرسانة (${boqProfile.concreteGradeMpa} MPa)`);
    } else {
      score -= 10;
      conflicts.push(`اختلاف مقاومة الخرسانة (${boqProfile.concreteGradeMpa} مقابل ${tplProfile.concreteGradeMpa} MPa)`);
    }
  }

  if (boqProfile.finishType === "fair_faced") {
    if (tplProfile.finishType === "fair_faced") {
      score += 10;
      reasons.push("تطابق تشطيب الوجه الظاهر (Fair-Faced)");
    } else {
      conflicts.push("البند يشترط وجهاً ظاهراً (Fair-Faced) غير مؤكد في النموذج");
    }
  }

  // 5. Rebar exclusion verification (§5 distinction test)
  const tplHasRebar = templateHasRebar(tpl);
  const rebarExcludedInTemplate = !tplHasRebar || tplProfile.explicitExclusions.includes("rebar_excluded");
  const boqMentionsReinforced = /(مسلح|تسليح|reinforced|rebar)/i.test(boqText) && !boqProfile.explicitExclusions.includes("rebar_excluded");
  if (boqMentionsReinforced && rebarExcludedInTemplate && boqProfile.scope === "supply_and_install") {
    conflicts.push("النموذج يستثني حديد التسليح بينما البند خرسانة مسلحة");
  }

  // 6. CSI / keyword bonus
  const tplDiv = csiDivisionCode(tpl.division);
  if (boqDivision && tplDiv && boqDivision === tplDiv) {
    score += 5;
    reasons.push(`تطابق قسم CSI (${boqDivision})`);
  }

  const normalizedBoq = normalizeArabicNumerals(boqText).toLowerCase();
  const normalizedTpl = normalizeArabicNumerals(tplText).toLowerCase();
  const boqTokens = normalizedBoq.split(/\s+/).filter((t) => t.length >= 3);
  let overlap = 0;
  for (const tok of boqTokens) {
    if (normalizedTpl.includes(tok)) overlap++;
  }
  score += Math.min(15, overlap * 3);

  return {
    templateId: tpl.id,
    templateCode: tpl.code,
    titleAr: tpl.title_ar,
    titleEn: tpl.title_en,
    unit: tpl.unit,
    matchScore: Math.max(0, Math.min(100, score)),
    reasons,
    conflicts,
    uomConversionFactor: uomFactor,
    rebarExcludedInTemplate,
  };
}

export function matchBoqItemToTemplates(params: {
  boqItemId: string;
  itemNo: string;
  descriptionAr: string;
  descriptionEn?: string | null;
  unit: string;
  parentDescription?: string | null;
  csiDivision?: string | null;
  hasExistingManualAnalysis?: boolean;
  templates?: BreakdownTemplate[];
  autoRecallThreshold?: number;
}): BoqItemMatchResult {
  const threshold = params.autoRecallThreshold ?? 80;
  const templates = params.templates ?? getAllBreakdownTemplates();
  const profile = extractBoqEngineeringProfile({
    descriptionAr: params.descriptionAr,
    descriptionEn: params.descriptionEn ?? null,
    unit: params.unit,
    parentDescription: params.parentDescription ?? null,
  });

  if (params.hasExistingManualAnalysis) {
    return {
      boqItemId: params.boqItemId,
      itemNo: params.itemNo,
      descriptionAr: params.descriptionAr,
      profile,
      decisionStatus: "preserved_manual",
      topCandidates: [],
      selectedCandidate: null,
      summaryReason: "تحليل يدوي قائم — محمي من الاستبدال التلقائي عند إعادة الاستيراد",
    };
  }

  const fullText = `${params.descriptionAr} ${params.descriptionEn ?? ""}`;
  const scored = templates
    .map((tpl) =>
      scoreTemplateCompatibility(
        profile,
        fullText,
        params.unit,
        params.csiDivision ? csiDivisionCode(params.csiDivision) ?? null : null,
        tpl,
      ),
    )
    .sort((a, b) => b.matchScore - a.matchScore);

  const topCandidates = scored.slice(0, 3);
  const best = topCandidates[0] ?? null;

  if (!best || best.matchScore < 35) {
    return {
      boqItemId: params.boqItemId,
      itemNo: params.itemNo,
      descriptionAr: params.descriptionAr,
      profile,
      decisionStatus: "library_gap",
      topCandidates,
      selectedCandidate: null,
      summaryReason: "فجوة مكتبة: لا يوجد نموذج مطابق كافٍ — متاح للتحليل اليدوي",
    };
  }

  const second = topCandidates[1];
  const isAmbiguous = second && best.matchScore - second.matchScore < 8;
  const hasConflicts = best.conflicts.length > 0;

  if (best.matchScore >= threshold && !hasConflicts && !isAmbiguous) {
    return {
      boqItemId: params.boqItemId,
      itemNo: params.itemNo,
      descriptionAr: params.descriptionAr,
      profile,
      decisionStatus: "auto_recalled_ready",
      topCandidates,
      selectedCandidate: best,
      summaryReason: `تطابق هندسي عالٍ (${best.matchScore}%) — جاهز للاستدعاء التلقائي`,
    };
  }

  return {
    boqItemId: params.boqItemId,
    itemNo: params.itemNo,
    descriptionAr: params.descriptionAr,
    profile,
    decisionStatus: "needs_review",
    topCandidates,
    selectedCandidate: best,
    summaryReason: hasConflicts
      ? best.conflicts[0]!
      : isAmbiguous
        ? "تقارب بين أفضل مرشحين — يتطلب مراجعة المهندس"
        : `تطابق متوسط (${best.matchScore}%) — للمراجعة`,
  };
}

export function matchImportedBoqBatch(
  items: Array<{
    id: string;
    item_no: string;
    description_ar: string;
    description_en?: string | null;
    unit: string;
    is_group?: boolean | null;
    quantity?: number | null;
    parent_description?: string | null;
    csi_division?: string | null;
    hasExistingManualAnalysis?: boolean;
  }>,
  templates?: BreakdownTemplate[],
): BoqItemMatchResult[] {
  return items
    .filter((i) => isEligibleForBoqMatching(i))
    .map((i) =>
      matchBoqItemToTemplates({
        boqItemId: i.id,
        itemNo: i.item_no,
        descriptionAr: i.description_ar,
        descriptionEn: i.description_en ?? null,
        unit: i.unit || "وحدة",
        parentDescription: i.parent_description ?? null,
        csiDivision: i.csi_division ?? null,
        hasExistingManualAnalysis: Boolean(i.hasExistingManualAnalysis),
        ...(templates ? { templates } : {}),
      }),
    );
}
