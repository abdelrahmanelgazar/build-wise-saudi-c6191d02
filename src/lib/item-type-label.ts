/**
 * Returns a concise short label ("نوع الصنف") shown before the item description
 * across all quotation & resource tabs (e.g. "HPL & فينوليك", "نقل ومبيت", "خرسانة جاهزة").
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
  [/تيرازو|terrazzo/i, "تيرازو"],
  [/خرسان[ةه]|concrete|\bsrc\b|\bopc\b/i, "خرسانة جاهزة"],
  [/حديد\s*تسليح|rebar|deformed\s*bar|steel\s*bar/i, "حديد تسليح"],
  [/معدني[ةه]|ستينلس|stainless|steel\s*work|handrail|درابزين/i, "أعمال معدنية"],
  [/جبس|gypsum|قواطيع\s*جبس|أسقف\s*جبس/i, "جبس بورد"],
  [/عزل|waterproof|bitumen|membrane|insulat/i, "عزل مائي وحراري"],
  [/دهان|بويه|paint|primer|epoxy/i, "دهانات"],
  [/ألمنيوم|المونيوم|زجاج|aluminum|aluminium|glass|curtain\s*wall/i, "ألمنيوم وزجاج"],
  [/رخام|جرانيت|marble|granite/i, "رخام وجرانيت"],
  [/سيراميك|بورسلان|بلاط|ceramic|porcelain|tile/i, "بلاط وسيراميك"],
  [/بلوك|مباني|masonry|block/i, "مباني بلوك"],
  [/سباك[ةه]|مواسير|صحي[ةه]|plumb|pvc|upvc|ppr|pipe/i, "سباكة وصحي"],
  [/كهربا|كابل|إنار[ةه]|electric|cable|switchgear|lighting/i, "كهرباء"],
  [/تكييف|تهوي[ةه]|دكت|hvac|duct|chiller/i, "تكييف وتهوية"],
  [/حفر|ردم|إحلال|excavat|backfill/i, "حفر وردم"],
  [/تسوير|plywood|سياج|لافت[ةه]|fence|signage/i, "تسوير وتجهيز"],
  [/زراع|نبات|لاندسكيب|softscape|landscape|irrigat/i, "زراعة ولاندسكيب"],
];

export function getShortItemTypeLabel(input: {
  explicitType?: string | null;
  text?: string | null;
  workType?: string | null;
  resourceType?: string | null;
}): string {
  const explicit = input.explicitType?.trim();
  if (explicit) return explicit;

  const text = `${input.text ?? ""}`.trim();
  if (text) {
    for (const [pattern, label] of KEYWORD_RULES) {
      if (pattern.test(text)) return label;
    }
  }

  const workType = input.workType?.trim();
  if (workType) return workType;

  const rType = input.resourceType?.trim();
  if (rType && RESOURCE_TYPE_SHORT_AR[rType]) return RESOURCE_TYPE_SHORT_AR[rType];

  return "عام";
}
