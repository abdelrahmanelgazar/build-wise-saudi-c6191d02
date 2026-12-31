/**
 * Returns a concise, canonical, deduplicated short label ("نوع الصنف")
 * shown before the item description across all quotation & resource tabs.
 * Prevents duplicate variants such as:
 *   "خرسانة جاهزة" vs "خرسانة جاهزة (Ready-Mix Concrete)"
 */
const RESOURCE_TYPE_SHORT_AR: Record<string, string> = {
  material: "مواد",
  labor: "عمالة",
  equipment: "معدات",
  subcontractor: "مقاول باطن",
  quality_control: "ضبط جودة",
  general: "عام",
};

const KEYWORD_RULES: Array<[RegExp, string]> = [
  [/فينوليك|phenolic|\bhpl\b|compact\s*laminate/i, "HPL & فينوليك"],
  [/نقل\s*ومبيت|أجور\s*النقل|mobiliz|transport/i, "نقل ومبيت"],
  [/installation\s*fees.*joint|تركيب\s*فواصل\s*تمدد/i, "تركيب فواصل تمدد"],
  [/expansion\s*joint|expanison\s*joint|فواصل\s*تمدد|فاصل\s*تمدد/i, "فواصل تمدد"],
  [/رافعة\s*برجية|tower\s*crane|ساعة\s*عمل\s*إضافية.*رافعة|الأنكر.*رافعة|anchor.*crane/i, "رافعات برجية"],
  [/مضخة|placing\s*boom|spider\s*pump|static\s*pump|\bpump\b/i, "مضخات خرسانة"],
  [/تيرازو|terrazzo/i, "تيرازو"],
  [/خرسان[ةه]|concrete|ready[\s-]*mix|\bsrc\b|\bopc\b|microsilica|flyash|fly\s*ash|temperature\s*control|screed/i, "خرسانة جاهزة"],
  [/حديد\s*تسليح|rebar|deformed\s*bar|steel\s*bar/i, "حديد تسليح"],
  [/معدني[ةه]|ستينلس|stainless|steel\s*work|handrail|درابزين/i, "أعمال معدنية"],
  [/جبس|gypsum|قواطيع\s*جبس|أسقف\s*جبس/i, "جبس بورد"],
  [/عزل|waterproof|bitumen|membrane|insulat/i, "عزل مائي وحراري"],
  [/دهان|بويه|paint|primer|epoxy/i, "دهانات"],
  [/ألمنيوم|المونيوم|زجاج|aluminum|aluminium|glass|curtain\s*wall/i, "ألمنيوم وزجاج"],
  [/رخام|جرانيت|marble|granite/i, "رخام وجرانيت"],
  [/سيراميك|بورسلان|بلاط|ceramic|porcelain|tile/i, "بلاط وسيراميك"],
  [/كرافان|وحدة جاهزة|مباني جاهزة|portacabin|caravan/i, "كرافانات ومباني جاهزة"],
  [/بلوك|مباني|masonry|block/i, "مباني بلوك"],
  [/سباك[ةه]|مواسير|صحي[ةه]|plumb|pvc|upvc|ppr|pipe/i, "سباكة وصحي"],
  [/كهربا|كابل|إنار[ةه]|electric|cable|switchgear|lighting/i, "كهرباء"],
  [/تكييف|تهوي[ةه]|دكت|hvac|duct|chiller/i, "تكييف وتهوية"],
  [/تكسير|هدم|demolit/i, "تكسير وهدم"],
  [/حفر|ردم|إحلال|excavat|backfill/i, "حفر وردم"],
  [/تسوير|plywood|سياج|لافت[ةه]|fence|signage/i, "تسوير وتجهيز"],
  [/زراع|نبات|لاندسكيب|softscape|landscape|irrigat/i, "زراعة ولاندسكيب"],
];

/** Strip trailing parenthetical translations like "(Ready-Mix Concrete)" and collapse spaces. */
function canonicalizeTypeLabel(raw: string): string {
  return raw
    .replace(/\s*\([^)]*[A-Za-z][^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function getShortItemTypeLabel(input: {
  explicitType?: string | null;
  text?: string | null;
  workType?: string | null;
  resourceType?: string | null;
}): string {
  const explicit = input.explicitType?.trim();
  if (explicit) return canonicalizeTypeLabel(explicit);

  // 1) Try smart keyword matching on item description first
  const text = `${input.text ?? ""}`.trim();
  if (text) {
    for (const [pattern, label] of KEYWORD_RULES) {
      if (pattern.test(text)) return label;
    }
  }

  // 2) Try smart keyword matching on workType, then return canonicalized Arabic label
  const workType = input.workType?.trim();
  if (workType) {
    for (const [pattern, label] of KEYWORD_RULES) {
      if (pattern.test(workType)) return label;
    }
    const cleaned = canonicalizeTypeLabel(workType);
    if (cleaned) return cleaned;
  }

  // 3) Fallback to resource type
  const rType = input.resourceType?.trim();
  if (rType && RESOURCE_TYPE_SHORT_AR[rType]) return RESOURCE_TYPE_SHORT_AR[rType];

  return "عام";
}
