/**
 * Engineering BOQ Matching & Template Recall Engine (Adaptable V2 / Dec 5 Spec)
 * - Versioned Arabic/English engineering dictionary with parent context & negation handling
 * - Separates Structural/Execution Verdict (`compatible` | `adaptable` | `needs_clarification` | `incompatible`)
 *   from Pricing Readiness (`ready_for_review` | `requires_resource_update` | `requires_measurement_basis` | `requires_price_quote`)
 * - Layered ranking guarantees work-family & element-type precedence (e.g., Stairs C35 beats Column C40 for Stairs C40)
 *   and order invariance regardless of template array ordering.
 */

import { getAllBreakdownTemplates, type BreakdownTemplate } from "./breakdown-library";
import { csiDivisionCode } from "./csi-divisions";
import { normalizeArabicNumerals } from "./quote-document-extractor";
import { previewUomConversion, resolveCanonicalUom } from "./uom-registry";

export const ENGINEERING_DICTIONARY_VERSION = "eng-dict-2026.12.07";

export type EngineeringElementType =
  | "stairs"
  | "stairs_finish"
  | "handrail"
  | "wood_door"
  | "metal_door"
  | "excavation"
  | "backfill"
  | "ramp"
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
  | "metalwork"
  | "mep"
  | "unknown";

export type WorkFamily =
  | "concrete_structure"
  | "concrete_supply"
  | "finishing"
  | "metalwork"
  | "masonry"
  | "waterproofing"
  | "mep"
  | "site_general"
  | "openings"
  | "earthwork"
  | "unknown";

export type ExecutionScope = "supply_and_install" | "supply_only" | "install_only";
export type ExecutionMethod = "cast_in_place" | "precast" | "mechanical_fix" | "standard" | "unknown";

export type StructuralVerdict = "compatible" | "adaptable" | "needs_clarification" | "incompatible";
export type PricingReadiness =
  | "ready_for_review"
  | "requires_resource_update"
  | "requires_measurement_basis"
  | "requires_price_quote";

export interface ProfileFieldProvenance {
  value: string | number | null;
  status: "known" | "unknown";
  source: "item" | "parent" | "unit" | "none";
}

export interface BoqEngineeringProfile {
  dictionaryVersion: string;
  workFamily: WorkFamily;
  elementType: EngineeringElementType;
  executionMethod: ExecutionMethod;
  concreteGradeMpa: number | null;
  cubeStrengthMpa: number | null;
  strengthBasis: "single_mpa" | "cylinder_cube_dual" | "c_class" | "unknown";
  finishType: "fair_faced" | "standard" | null;
  scope: ExecutionScope;
  explicitExclusions: string[];
  canonicalUom: string | null;
  parentElementType: EngineeringElementType;
  hasParentConflict: boolean;
  provenance: Record<string, ProfileFieldProvenance>;
}

export interface BoqMatchCandidate {
  templateId: string;
  templateCode: string;
  templateVersion?: number;
  titleAr: string;
  titleEn: string;
  unit: string;
  matchScore: number;
  verdictTier?: 1 | 2 | 3 | 4;
  elementMatchRank?: 0 | 1 | 2;
  structuralVerdict?: StructuralVerdict;
  pricingReadiness?: PricingReadiness;
  adaptationActions?: string[];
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
  dictionaryVersion: string;
  profile: BoqEngineeringProfile;
  decisionStatus: BoqMatchDecisionStatus;
  topCandidates: BoqMatchCandidate[];
  selectedCandidate: BoqMatchCandidate | null;
  summaryReason: string;
}

export function normalizeArabicText(raw: string): string {
  return normalizeArabicNumerals(raw)
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ـ/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isEligibleForBoqMatching(item: {
  is_group?: boolean | null;
  description_ar?: string | null;
  quantity?: number | null;
}): boolean {
  if (item.is_group) return false;
  const desc = normalizeArabicText(String(item.description_ar ?? ""));
  if (!desc) return false;
  if (/^(الاجمالي|المجموع|total|sub\s*total|grand\s*total)/i.test(desc)) return false;
  return true;
}

function detectElementFromText(normText: string): EngineeringElementType {
  if (/(?:باب|ابواب)\s*(?:من\s*)?خشب|\b(?:wood(?:en)?|timber)\s+doors?\b/i.test(normText)) return "wood_door";
  if (/(?:باب|ابواب)\s*(?:من\s*)?(?:معدن|حديد|فولاذ)|\b(?:metal|steel)\s+doors?\b/i.test(normText)) return "metal_door";
  if (/(?:^|\s)(?:ال)?حفر(?:\s|$)|\bexcavat(?:ion|ing|e)\b/i.test(normText)) return "excavation";
  if (/(?:^|\s)(?:ال)?ردم(?:\s|$)|\bbackfill(?:ing)?\b/i.test(normText)) return "backfill";
  // 1. Handrails / Balustrades take priority over generic "stairs" even when "درج" appears in "درابزين درج"
  if (/(درابزين|سياج\s*درج|handrail|balustrade|guard\s*rail|railing)/i.test(normText)) {
    return "handrail";
  }
  // 2. Finishing on stairs (Marble, Granite, Terrazzo treads/risers) takes priority over structural RC stairs
  if (
    (/(رخام|جرانيت|تيرازو|سيراميك|بورسلان|marble|granite|terrazzo|treads?\s*(?:and|&)?\s*risers?|نائم|قائم|نوزنج|nosing)/i.test(
      normText,
    ) &&
      /(درج|سلم|سلالم|بسطه|stair|step|landing)/i.test(normText)) ||
    /(تكسيات\s*(?:ال)?درج|ترابيع\s*(?:ال)?درج|رخام\s*(?:ال)?درج)/i.test(normText)
  ) {
    return "stairs_finish";
  }
  // 3. Explicit Concrete Supply Only (NOT reinforced structural work that merely excludes rebar)
  if (
    /(توريد\s*خرسانه(?:[^،.]*?\s*فقط|\s*جاهزه(?!\s*(?:ل|مسلحه)))|خرسانه\s*جاهزه[^،.]*?\s*فقط|بدون\s*صب|supply\s*only.*concrete|ready\s*mix.*supply|concrete.*supply\s*only)/i.test(
      normText,
    ) ||
    /(توريد\s*وضخ\s*وصب\s*خرسانه.*بدون\s*حديد|excl\.?\s*rebar\/?formwork)/i.test(normText)
  ) {
    return "concrete_supply_only";
  }
  // 4. RC Stairs / Staircases / Landings
  if (/(سلالم|سلم|درج\s*خرسان|خرسانه.*درج|بسطه|بسطات|staircase|stairwell|stairs|landing\s*slab|stair\s*flight)/i.test(normText)) {
    return "stairs";
  }
  if (/(منحدر|رامب|ramp)/i.test(normText)) return "ramp";
  if (/(حائط\s*استنادي|جدار\s*استنادي|حائط\s*خرساني|جدار\s*خرساني|حوائط\s*قص|retaining\s*wall|shear\s*wall|concrete\s*wall)/i.test(normText)) {
    return "retaining_wall";
  }
  if (/(لبشه|حصيره|raft|mat\s*foundation)/i.test(normText)) return "raft_foundation";
  if (/(عمود|اعمده|رقاب\s*اعمده|column|pedestal)/i.test(normText)) return "column";
  if (/(بلاطه|بلاطات|سقف|اسقف|هوردي|وافل|فلات\s*سلاب|slab|hollow\s*block\s*slab)/i.test(normText)) return "slab";
  if (/(ميده|ميدات|كمره|كمرات|جسر|جسور|شدادات|beam|grade\s*beam|tie\s*beam)/i.test(normText)) return "beam";
  if (/(قاعده|قواعد|هامات|اساسات|منفردة|footing|pile\s*cap|foundation)/i.test(normText)) return "footing";
  if (/(طوب|بلوك|مباني|masonry|cmu|blockwork)/i.test(normText)) return "masonry";
  if (/(عزل|بيتومين|waterproof|membrane|polyurea)/i.test(normText)) return "waterproofing";
  if (/(بلاط|سيراميك|دهان|لياسه|جبس|plaster|paint|tile|ceramic|marble|رخام|ايبوكسي|stone)/i.test(normText)) {
    return "finishing";
  }
  if (/(فولاذ|حديد\s*مشغول|معدن|ستانلس|steel\s*structure|peb|metal)/i.test(normText)) return "metalwork";
  if (/(تكييف|مضخه|مصعد|اناره|كهرباء|كابل|صرف|تغذيه|vrf|bms|mdb|cat6|sprinkler|hvac|plumbing|electrical)/i.test(normText)) {
    return "mep";
  }
  // Fallback: "درج" alone (e.g. parent section header "أعمال الدرج الخرساني" or item "درج C40") without finishing/handrail words
  if (/\b(?:درج|steps?)\b/i.test(normText) && !/(رخام|جرانيت|درابزين|marble|handrail)/i.test(normText)) {
    return "stairs";
  }
  return "unknown";
}

export function workFamilyForElement(el: EngineeringElementType): WorkFamily {
  switch (el) {
    case "wood_door":
    case "metal_door":
      return "openings";
    case "excavation":
    case "backfill":
      return "earthwork";
    case "stairs":
    case "ramp":
    case "retaining_wall":
    case "raft_foundation":
    case "column":
    case "slab":
    case "beam":
    case "footing":
      return "concrete_structure";
    case "concrete_supply_only":
      return "concrete_supply";
    case "stairs_finish":
    case "finishing":
      return "finishing";
    case "handrail":
    case "metalwork":
      return "metalwork";
    case "masonry":
      return "masonry";
    case "waterproofing":
      return "waterproofing";
    case "mep":
      return "mep";
    default:
      return "unknown";
  }
}

export function extractBoqEngineeringProfile(params: {
  descriptionAr?: string | null;
  descriptionEn?: string | null;
  unit?: string | null;
  parentDescription?: string | null;
}): BoqEngineeringProfile {
  const itemText = normalizeArabicText(`${params.descriptionAr ?? ""} ${params.descriptionEn ?? ""}`);
  const parentText = normalizeArabicText(`${params.parentDescription ?? ""}`);
  const combined = `${itemText} ${parentText}`.trim();

  const itemElement = detectElementFromText(itemText);
  const parentElement = detectElementFromText(parentText);
  // Explicit item description ALWAYS takes precedence over parent section header
  const elementType = itemElement !== "unknown" ? itemElement : parentElement;
  const elementSource: ProfileFieldProvenance["source"] =
    itemElement !== "unknown" ? "item" : parentElement !== "unknown" ? "parent" : "none";
  const hasParentConflict =
    itemElement !== "unknown" &&
    parentElement !== "unknown" &&
    itemElement !== parentElement &&
    workFamilyForElement(itemElement) !== workFamilyForElement(parentElement);

  const workFamily = workFamilyForElement(elementType);

  // Scope detection with negation & full-install safety:
  // Never infer supply_only merely because "توريد" appears alongside "صب"/"تركيب"/"تنفيذ"/"شده"
  let scope: ExecutionScope = "supply_and_install";
  const isNegatedSupplyOnly = /(لا\s*يشمل\s*توريد\s*فقط|غير\s*مقتصر\s*علي\s*التوريد)/i.test(combined);
  const hasInstallVerb = /(صب|تركيب|تنفيذ|انشاء|تشييد|مصبوب|شامل\s*(?:ال)?شده|cast|pour|install|erect)/i.test(combined);
  if (
    elementType === "concrete_supply_only" ||
    (!isNegatedSupplyOnly &&
      !hasInstallVerb &&
      /(توريد\s*فقط|supply\s*only|material\s*only)/i.test(combined))
  ) {
    scope = "supply_only";
  } else if (/(مصنعيه\s*فقط|تركيب\s*فقط|workmanship\s*only|install\s*only|labor\s*only)/i.test(combined)) {
    scope = "install_only";
  }

  // Execution Method (Precast vs Cast-in-Place vs Supply)
  let executionMethod: ExecutionMethod = "unknown";
  if (/(مسبق\s*(?:ه|ا)?\s*الصب|سابق(?:ه)?\s*الصب|prefab|pre-?cast)/i.test(combined)) {
    executionMethod = "precast";
  } else if (/(مصبوب(?:ه)?\s*بالموقع|صب\s*بالموقع|في\s*الموقع|cast[- ]?in[- ]?place|in[- ]?situ)/i.test(combined)) {
    executionMethod = "cast_in_place";
  } else if (workFamily === "concrete_structure") {
    executionMethod = "cast_in_place";
  } else if (scope === "supply_only") {
    executionMethod = "unknown";
  } else {
    executionMethod = "standard";
  }

  // Strength notation: distinguish C35/45 dual cylinder/cube vs single MPa vs C-class
  let concreteGradeMpa: number | null = null;
  let cubeStrengthMpa: number | null = null;
  let strengthBasis: BoqEngineeringProfile["strengthBasis"] = "unknown";

  const dualMatch = combined.match(/\bc(\d{2})\/(\d{2})\b/i);
  const singleMpaMatch = combined.match(/\b(\d{2,3})\s*(?:mpa|ميجا|n\/mm2)\b/i);
  const cClassMatch = combined.match(/\bc(\d{2})\b/i);

  if (dualMatch) {
    concreteGradeMpa = Number(dualMatch[1]);
    cubeStrengthMpa = Number(dualMatch[2]);
    strengthBasis = "cylinder_cube_dual";
  } else if (singleMpaMatch) {
    concreteGradeMpa = Number(singleMpaMatch[1]);
    strengthBasis = "single_mpa";
  } else if (cClassMatch) {
    concreteGradeMpa = Number(cClassMatch[1]);
    strengthBasis = "c_class";
  }

  const finishType = /(وجه\s*ظاهر|خرسانه\s*ظاهره|fair[- ]?faced|architectural\s*concrete)/i.test(combined)
    ? "fair_faced"
    : null;

  const explicitExclusions: string[] = [];
  if (
    /(بدون\s*حديد|غير\s*شامل\s*(?:ال)?حديد|عدا\s*(?:ال)?(?:حديد|تسليح)|استثناء\s*(?:ال)?تسليح|rebar\s*excluded|without\s*rebar|excl\.?\s*rebar)/i.test(
      combined,
    )
  ) {
    explicitExclusions.push("rebar_excluded");
  }
  if (/(بدون\s*شده|غير\s*شامل\s*(?:ال)?شده|excl\.?.*formwork)/i.test(combined)) {
    explicitExclusions.push("formwork_excluded");
  }

  const canonicalUom = resolveCanonicalUom(params.unit ?? "")?.code ?? null;

  return {
    dictionaryVersion: ENGINEERING_DICTIONARY_VERSION,
    workFamily,
    elementType,
    executionMethod,
    concreteGradeMpa,
    cubeStrengthMpa,
    strengthBasis,
    finishType,
    scope,
    explicitExclusions,
    canonicalUom,
    parentElementType: parentElement,
    hasParentConflict,
    provenance: {
      elementType: { value: elementType, status: elementType === "unknown" ? "unknown" : "known", source: elementSource },
      executionMethod: { value: executionMethod, status: executionMethod === "unknown" ? "unknown" : "known", source: elementSource },
      concreteGradeMpa: {
        value: concreteGradeMpa,
        status: concreteGradeMpa == null ? "unknown" : "known",
        source: concreteGradeMpa == null ? "none" : itemText.includes(String(concreteGradeMpa)) ? "item" : "parent",
      },
      unit: { value: canonicalUom, status: canonicalUom ? "known" : "unknown", source: canonicalUom ? "unit" : "none" },
    },
  };
}

function templateHasRebar(tpl: BreakdownTemplate): boolean {
  return tpl.items.some((i) =>
    /(حديد|تسليح|rebar|steel|reinforcement)/i.test(`${i.description_ar} ${i.description_en}`),
  );
}

function templateHasMissingPrices(tpl: BreakdownTemplate): boolean {
  return tpl.items.length === 0 || tpl.items.some((i) => Number(i.unit_price ?? 0) <= 0);
}

export function scoreTemplateCompatibility(
  boqProfile: BoqEngineeringProfile,
  boqText: string,
  boqUnit: string,
  boqDivision: string | null,
  tpl: BreakdownTemplate,
): BoqMatchCandidate {
  const tplText = `${tpl.title_ar} ${tpl.title_en} ${tpl.description_ar} ${tpl.code}`;
  const tplTitleProfile = extractBoqEngineeringProfile({
    descriptionAr: tpl.title_ar,
    descriptionEn: tpl.title_en,
    unit: tpl.unit,
  });
  const tplFullProfile = extractBoqEngineeringProfile({
    descriptionAr: `${tpl.title_ar} ${tpl.description_ar ?? ""}`,
    descriptionEn: `${tpl.title_en} ${tpl.description_en ?? ""}`,
    unit: tpl.unit,
  });
  const tplProfile: BoqEngineeringProfile = {
    ...tplFullProfile,
    elementType:
      tplTitleProfile.elementType !== "unknown" ? tplTitleProfile.elementType : tplFullProfile.elementType,
    workFamily: workFamilyForElement(
      tplTitleProfile.elementType !== "unknown" ? tplTitleProfile.elementType : tplFullProfile.elementType,
    ),
  };

  let score = 0;
  const reasons: string[] = [];
  const conflicts: string[] = [];
  const adaptationActions: string[] = [];
  let structuralBlocker = false;
  let needsClarification = false;
  let requiresResourceUpdate = false;
  let requiresMeasurementBasis = false;

  // 1. Work Family & Element Type compatibility (Primary Tier Gate)
  let elementMatchRank: 0 | 1 | 2 = 1;
  if (boqProfile.elementType !== "unknown") {
    if (tplProfile.elementType === boqProfile.elementType) {
      elementMatchRank = 0;
      score += 45;
      reasons.push(`تطابق نوع العنصر (${boqProfile.elementType})`);
    } else if (tplProfile.elementType !== "unknown") {
      elementMatchRank = 2;
      score -= 60;
      structuralBlocker = true;
      conflicts.push(`تعارض نوع العنصر: البند (${boqProfile.elementType}) مقابل النموذج (${tplProfile.elementType})`);
    } else {
      elementMatchRank = 1;
      score -= 15;
      needsClarification = true;
      conflicts.push(`نوع العنصر في النموذج غير محدد صراحة مقابل البند (${boqProfile.elementType})`);
    }
  } else if (
    boqProfile.workFamily !== "unknown" &&
    tplProfile.workFamily !== "unknown" &&
    boqProfile.workFamily !== tplProfile.workFamily
  ) {
    elementMatchRank = 2;
    score -= 40;
    structuralBlocker = true;
    conflicts.push(`اختلاف عائلة العمل: (${boqProfile.workFamily}) مقابل (${tplProfile.workFamily})`);
  }

  // 2. Execution Method (Cast-in-place vs Precast)
  if (
    boqProfile.executionMethod !== "unknown" &&
    tplProfile.executionMethod !== "unknown" &&
    boqProfile.executionMethod !== tplProfile.executionMethod &&
    (boqProfile.executionMethod === "precast" || tplProfile.executionMethod === "precast")
  ) {
    score -= 55;
    structuralBlocker = true;
    conflicts.push(`اختلاف طريقة التنفيذ: (${boqProfile.executionMethod}) مقابل (${tplProfile.executionMethod})`);
  }

  // 3. Scope compatibility (supply_only vs supply_and_install)
  if (boqProfile.scope === tplProfile.scope) {
    score += 20;
    reasons.push(`تطابق نطاق العمل (${boqProfile.scope})`);
  } else {
    score -= 45;
    structuralBlocker = true;
    conflicts.push(`تعارض النطاق: البند (${boqProfile.scope}) مقابل النموذج (${tplProfile.scope})`);
  }

  // 4. UOM compatibility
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
        score -= 30;
        requiresMeasurementBasis = true;
        needsClarification = true;
        conflicts.push(`تعارض وحدة القياس (${boqUnit} مقابل ${tpl.unit}) — يتطلب معامل حصر أو أبعاد`);
        adaptationActions.push(`توثيق معامل التحويل الهندسي بين ${boqUnit} و${tpl.unit}`);
      }
    }
  }

  // 5. Concrete grade & dual C35/45 vs 35 MPa basis
  if (boqProfile.concreteGradeMpa && tplProfile.concreteGradeMpa) {
    if (
      boqProfile.strengthBasis === "cylinder_cube_dual" &&
      tplProfile.strengthBasis === "single_mpa" &&
      boqProfile.concreteGradeMpa === tplProfile.concreteGradeMpa
    ) {
      needsClarification = true;
      conflicts.push(`أساس مقاومة مختلف (C${boqProfile.concreteGradeMpa}/${boqProfile.cubeStrengthMpa} مقابل ${tplProfile.concreteGradeMpa} MPa)`);
    } else if (boqProfile.concreteGradeMpa === tplProfile.concreteGradeMpa) {
      score += 12;
      reasons.push(`تطابق مقاومة الخرسانة (C${boqProfile.concreteGradeMpa})`);
    } else {
      // Grade differs within same element/method/scope => ADAPTABLE (requires resource update), NOT structural mismatch!
      score -= 6;
      requiresResourceUpdate = true;
      adaptationActions.push(
        `تحديث خلطة الخرسانة من C${tplProfile.concreteGradeMpa} إلى C${boqProfile.concreteGradeMpa} ومراجعة الاختبارات`,
      );
      conflicts.push(`اختلاف مقاومة الخرسانة: البند C${boqProfile.concreteGradeMpa} مقابل النموذج C${tplProfile.concreteGradeMpa}`);
    }
  }

  if (boqProfile.finishType === "fair_faced") {
    if (tplProfile.finishType === "fair_faced") {
      score += 10;
      reasons.push("تطابق تشطيب الوجه الظاهر (Fair-Faced)");
    } else {
      requiresResourceUpdate = true;
      conflicts.push("البند يشترط وجهاً ظاهراً (Fair-Faced) — يلزم تحديث الشدة");
      adaptationActions.push("ترقية الشدة إلى وجه ظاهر Fair-Faced");
    }
  }

  // 6. Partial-concrete / Rebar exclusion gate
  const tplHasRebar = templateHasRebar(tpl);
  const explicitCompositeRefOnly = /CONC-C35-REF/i.test(tpl.code);
  const rebarExcludedInTemplate = !tplHasRebar || tplProfile.explicitExclusions.includes("rebar_excluded");
  const boqMentionsReinforced =
    /(مسلح|تسليح|reinforced|rebar)/i.test(boqText) && !boqProfile.explicitExclusions.includes("rebar_excluded");
  if (boqMentionsReinforced && rebarExcludedInTemplate && boqProfile.scope === "supply_and_install") {
    if (explicitCompositeRefOnly) {
      score -= 40;
      structuralBlocker = true;
      conflicts.push("نموذج جزئي: يستثني حديد التسليح والشدات بينما البند خرسانة مسلحة كاملة");
    } else {
      needsClarification = true;
      requiresResourceUpdate = true;
      adaptationActions.push("مراجعة نطاق التسليح وإضافة تكلفته أو توثيق قياسه ببند مستقل");
      conflicts.push("النموذج يستثني حديد التسليح بينما البند خرسانة مسلحة");
    }
  }

  if (boqProfile.hasParentConflict) {
    needsClarification = true;
    conflicts.push("تعارض محتمل بين عنوان القسم ووصف البند — يراجع المهندس");
  }

  // 7. CSI division & token overlap (context tie-breaker only, never overrides structural blockers)
  const tplDiv = csiDivisionCode(tpl.division);
  if (boqDivision && tplDiv && boqDivision === tplDiv) {
    score += 4;
    reasons.push(`تطابق قسم CSI (${boqDivision})`);
  }

  const normalizedBoq = normalizeArabicText(boqText);
  const normalizedTpl = normalizeArabicText(tplText);
  const boqTokens = normalizedBoq.split(/\s+/).filter((t) => t.length >= 3);
  let overlap = 0;
  for (const tok of boqTokens) {
    if (normalizedTpl.includes(tok)) overlap++;
  }
  score += Math.min(12, overlap * 2);

  // Independent Structural Verdict & Pricing Readiness
  let structuralVerdict: StructuralVerdict = "compatible";
  let verdictTier: 1 | 2 | 3 | 4 = 1;

  if (structuralBlocker) {
    structuralVerdict = "incompatible";
    verdictTier = 4;
  } else if (needsClarification) {
    structuralVerdict = "needs_clarification";
    verdictTier = 3;
  } else if (adaptationActions.length > 0) {
    structuralVerdict = "adaptable";
    verdictTier = 2;
  }

  const missingPrices = templateHasMissingPrices(tpl);
  const pricingReadiness: PricingReadiness = requiresMeasurementBasis
    ? "requires_measurement_basis"
    : missingPrices
      ? "requires_price_quote"
      : requiresResourceUpdate
        ? "requires_resource_update"
        : "ready_for_review";

  return {
    templateId: tpl.id,
    templateCode: tpl.code,
    templateVersion: tpl.version_no ?? 1,
    titleAr: tpl.title_ar,
    titleEn: tpl.title_en,
    unit: tpl.unit,
    matchScore: Math.max(0, Math.min(100, score)),
    verdictTier,
    elementMatchRank,
    structuralVerdict,
    pricingReadiness,
    adaptationActions,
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
      dictionaryVersion: ENGINEERING_DICTIONARY_VERSION,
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
    // Layered ranking invariant to input array ordering:
    // 1. Structural tier (compatible/adaptable before clarification/incompatible)
    // 2. Exact elementType match before generic/unknown element types
    // 3. UOM compatibility (documented conversion / exact match first)
    // 4. Score descending, then fewer adaptation actions, then deterministic code order
    .sort((a, b) => {
      const aTier = a.verdictTier ?? 4;
      const bTier = b.verdictTier ?? 4;
      if (aTier !== bTier) return aTier - bTier;
      const aElem = a.elementMatchRank ?? 1;
      const bElem = b.elementMatchRank ?? 1;
      if (aElem !== bElem) return aElem - bElem;
      const aUomOk = a.uomConversionFactor != null ? 0 : 1;
      const bUomOk = b.uomConversionFactor != null ? 0 : 1;
      if (aUomOk !== bUomOk) return aUomOk - bUomOk;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      const aAct = a.adaptationActions?.length ?? 0;
      const bAct = b.adaptationActions?.length ?? 0;
      if (aAct !== bAct) return aAct - bAct;
      return a.templateCode.localeCompare(b.templateCode);
    });

  const topCandidates = scored.slice(0, 3);
  const best = topCandidates[0] ?? null;

  if (!best || (best.structuralVerdict === "incompatible" && best.matchScore < 35)) {
    return {
      boqItemId: params.boqItemId,
      itemNo: params.itemNo,
      descriptionAr: params.descriptionAr,
      dictionaryVersion: ENGINEERING_DICTIONARY_VERSION,
      profile,
      decisionStatus: "library_gap",
      topCandidates,
      selectedCandidate: best?.structuralVerdict === "incompatible" ? null : best,
      summaryReason: "فجوة مكتبة: لا يوجد نموذج متوافق العمل والنظام — متاح للتحليل اليدوي",
    };
  }

  const second = topCandidates[1];
  const isAmbiguous =
    second &&
    second.verdictTier === best.verdictTier &&
    Math.abs(best.matchScore - second.matchScore) < 6;

  if (
    best.structuralVerdict === "compatible" &&
    best.pricingReadiness === "ready_for_review" &&
    best.matchScore >= threshold &&
    best.conflicts.length === 0 &&
    !isAmbiguous
  ) {
    return {
      boqItemId: params.boqItemId,
      itemNo: params.itemNo,
      descriptionAr: params.descriptionAr,
      dictionaryVersion: ENGINEERING_DICTIONARY_VERSION,
      profile,
      decisionStatus: "auto_recalled_ready",
      topCandidates,
      selectedCandidate: best,
      summaryReason: `تطابق هندسي كامل (${best.matchScore}%) — جاهز للمراجعة`,
    };
  }

  return {
    boqItemId: params.boqItemId,
    itemNo: params.itemNo,
    descriptionAr: params.descriptionAr,
    dictionaryVersion: ENGINEERING_DICTIONARY_VERSION,
    profile,
    decisionStatus: "needs_review",
    topCandidates,
    selectedCandidate: best,
    summaryReason:
      best.adaptationActions?.[0] ||
      best.conflicts[0] ||
      (isAmbiguous ? "تقارب بين أفضل مرشحين — يتطلب مراجعة المهندس" : `مطابقة (${best.matchScore}%) — للمراجعة`),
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

export interface LibraryCoverageAuditEntry {
  id: string;
  code: string;
  titleAr: string;
  division: string;
  workFamily: WorkFamily;
  elementType: EngineeringElementType;
  executionMethod: ExecutionMethod;
  canonicalUom: string | null;
  scope: ExecutionScope;
  excludedScopes: string[];
  needsReviewFields: string[];
}

export interface LibraryCoverageAuditReport {
  dictionaryVersion: string;
  totalTemplates: number;
  classifiedCount: number;
  coveragePct: number;
  missingElementTypeIds: string[];
  missingUomIds: string[];
  entries: LibraryCoverageAuditEntry[];
}

/**
 * Package B: Audits every active template in the breakdown library for explicit engineering
 * classification (family, element, execution method, canonical UOM, scope & exclusions).
 */
export function auditLibraryEngineeringCoverage(
  templates?: BreakdownTemplate[],
): LibraryCoverageAuditReport {
  const list = templates ?? getAllBreakdownTemplates();
  const missingElementTypeIds: string[] = [];
  const missingUomIds: string[] = [];
  const entries: LibraryCoverageAuditEntry[] = [];
  let classifiedCount = 0;

  for (const tpl of list) {
    const profile = extractBoqEngineeringProfile({
      descriptionAr: `${tpl.title_ar} ${tpl.description_ar ?? ""}`,
      descriptionEn: `${tpl.title_en} ${tpl.description_en ?? ""}`,
      unit: tpl.unit,
      parentDescription: tpl.division,
    });
    const needsReviewFields: string[] = [];
    if (profile.elementType === "unknown") {
      missingElementTypeIds.push(tpl.id);
      needsReviewFields.push("elementType");
    }
    if (!profile.canonicalUom) {
      missingUomIds.push(tpl.id);
      needsReviewFields.push("canonicalUom");
    }
    if (profile.workFamily !== "unknown" && profile.canonicalUom) {
      classifiedCount++;
    }
    entries.push({
      id: tpl.id,
      code: tpl.code,
      titleAr: tpl.title_ar,
      division: tpl.division,
      workFamily: profile.workFamily,
      elementType: profile.elementType,
      executionMethod: profile.executionMethod,
      canonicalUom: profile.canonicalUom,
      scope: profile.scope,
      excludedScopes: [...(tpl.excluded_scopes ?? []), ...profile.explicitExclusions],
      needsReviewFields,
    });
  }

  return {
    dictionaryVersion: ENGINEERING_DICTIONARY_VERSION,
    totalTemplates: list.length,
    classifiedCount,
    coveragePct: list.length > 0 ? Math.round((classifiedCount / list.length) * 1000) / 10 : 0,
    missingElementTypeIds,
    missingUomIds,
    entries,
  };
}

export interface Benchmark20CaseResult {
  id: string;
  descriptionAr: string;
  unit: string;
  top1Code: string | null;
  top3Codes: string[];
  top1Valid: boolean;
  top3Valid: boolean;
  criticalConflictAutoApproved: boolean;
}

export interface MatchingBenchmark20Report {
  totalCases: number;
  top1ValidCount: number;
  top3ValidCount: number;
  criticalConflictAutoApprovedCount: number;
  cases: Benchmark20CaseResult[];
}

/**
 * Package A/B: 20-item real-world Saudi BOQ benchmark (Arabic & English across Concrete,
 * Masonry, Waterproofing, Finishes, Metals, Earthwork, MEP) + critical-conflict safety gate.
 */
export function runMatchingBenchmark20(templates?: BreakdownTemplate[]): MatchingBenchmark20Report {
  const list = templates ?? getAllBreakdownTemplates();
  const fixtures: Array<{
    id: string;
    descriptionAr: string;
    unit: string;
    parentDescription?: string;
    expectedFamilies: WorkFamily[];
    criticalConflict?: boolean;
  }> = [
    { id: "bm-01", descriptionAr: "توريد وصب خرسانة مسلحة للسلالم والدرج مصبوبة بالموقع C40 شامل الشدة والحديد", unit: "م³", expectedFamilies: ["concrete_structure"] },
    { id: "bm-02", descriptionAr: "خرسانة اسكريد سمك 7 سم حماية للعزل مقاومة 20MPa", unit: "م²", expectedFamilies: ["concrete_structure"] },
    { id: "bm-03", descriptionAr: "خرسانة مسلحة للقواعد المنفصلة C35 شاملة الحديد والشدة", unit: "م³", expectedFamilies: ["concrete_structure"] },
    { id: "bm-04", descriptionAr: "خرسانة مسلحة للأعمدة والرقاب C40 بالمتر المكعب", unit: "م³", expectedFamilies: ["concrete_structure"] },
    { id: "bm-05", descriptionAr: "خرسانة مسلحة لحوائط القص والبدروم C35", unit: "م³", expectedFamilies: ["concrete_structure"] },
    { id: "bm-06", descriptionAr: "خرسانة نظافة عادية C15/C20 سمك 10 سم أسفل الأساسات", unit: "م³", expectedFamilies: ["concrete_structure"] },
    { id: "bm-07", descriptionAr: "توريد خرسانة جاهزة فقط C35 بدون صب أو شدة", unit: "م³", expectedFamilies: ["concrete_supply"] },
    { id: "bm-08", descriptionAr: "Cast-in-place reinforced concrete slabs and beams C35", unit: "m3", expectedFamilies: ["concrete_structure"] },
    { id: "bm-09", descriptionAr: "مباني بلوك أسمنتي معزول سمك 20 سم شاملة المونة", unit: "م²", expectedFamilies: ["masonry"] },
    { id: "bm-10", descriptionAr: "بلوك أسمنتي مفرغ 15 سم للقواطع الداخلية", unit: "م²", expectedFamilies: ["masonry"] },
    { id: "bm-11", descriptionAr: "عزل مائي لفائف بيتومينية 4 مم طبقتين للأساسات", unit: "م²", expectedFamilies: ["waterproofing"] },
    { id: "bm-12", descriptionAr: "أرضيات بورسلان مقصوص ليزر 60×60 سم بالغراء", unit: "م²", expectedFamilies: ["finishing"] },
    { id: "bm-13", descriptionAr: "توريد وتركيب رخام طبيعي للدرج والبسطات نائم وقائم", unit: "م²", expectedFamilies: ["finishing"] },
    { id: "bm-14", descriptionAr: "درابزين درج ستانلس ستيل 304 شامل القوائم والتثبيت", unit: "م.ط", expectedFamilies: ["metalwork"] },
    { id: "bm-15", descriptionAr: "لياسة أسمنتية داخلية على بؤج وأوتار شاملة الطرطشة", unit: "م²", expectedFamilies: ["finishing"] },
    { id: "bm-16", descriptionAr: "دهانات داخلية بلاستيك أكريليك قابلة للغسيل شاملة المعجون", unit: "م²", expectedFamilies: ["finishing"] },
    { id: "bm-17", descriptionAr: "نقطة إنارة LED متكاملة بالكشاف والأسلاك والمواسير", unit: "نقطة", expectedFamilies: ["mep"] },
    { id: "bm-18", descriptionAr: "شبكة رشاشات حريق أوتوماتيكية بمواسير حديد أسود", unit: "نقطة", expectedFamilies: ["mep"] },
    { id: "bm-19", descriptionAr: "وحدة تكييف مخفي إنفرتر 3 طن شاملة النحاس", unit: "عدد", expectedFamilies: ["mep"] },
    { id: "bm-20", descriptionAr: "سلالم خرسانية مسلحة مصبوبة بالموقع C35 (اختبار تعارض وحدة م² مقابل م³)", unit: "م²", expectedFamilies: ["concrete_structure"], criticalConflict: true },
  ];

  let top1ValidCount = 0;
  let top3ValidCount = 0;
  let criticalConflictAutoApprovedCount = 0;
  const cases: Benchmark20CaseResult[] = [];

  for (const fx of fixtures) {
    const res = matchBoqItemToTemplates({
      boqItemId: fx.id,
      itemNo: fx.id,
      descriptionAr: fx.descriptionAr,
      unit: fx.unit,
      parentDescription: fx.parentDescription ?? null,
      templates: list,
    });
    const top1 = res.topCandidates[0] ?? null;
    const isTop1Valid = Boolean(
      top1 &&
        top1.structuralVerdict !== "incompatible" &&
        (fx.criticalConflict ? res.decisionStatus !== "auto_recalled_ready" : true),
    );
    const isTop3Valid = res.topCandidates.some((c) => c.structuralVerdict !== "incompatible");
    const criticalAuto = Boolean(fx.criticalConflict && res.decisionStatus === "auto_recalled_ready");

    if (isTop1Valid) top1ValidCount++;
    if (isTop3Valid) top3ValidCount++;
    if (criticalAuto) criticalConflictAutoApprovedCount++;

    cases.push({
      id: fx.id,
      descriptionAr: fx.descriptionAr,
      unit: fx.unit,
      top1Code: top1?.templateCode ?? null,
      top3Codes: res.topCandidates.map((c) => c.templateCode),
      top1Valid: isTop1Valid,
      top3Valid: isTop3Valid,
      criticalConflictAutoApproved: criticalAuto,
    });
  }

  return {
    totalCases: fixtures.length,
    top1ValidCount,
    top3ValidCount,
    criticalConflictAutoApprovedCount,
    cases,
  };
}
