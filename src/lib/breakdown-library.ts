import { estimationClient } from "@/lib/estimation-client";
import catalog from "./breakdown-catalog.json";
import { readWorkspaceSetting, writeWorkspaceSetting } from "./workspace-settings";
import { computeDirectUnitCost, computePricingPhase2, type ResourceCostInput } from "./estimation-calc";
import { CSI_01_10_ASSEMBLIES } from "./csi-01-10-assemblies";
import { CSI_REMAINING_WORKS_ASSEMBLIES } from "./csi-remaining-works-assemblies";
import { CSI_V2_EXPANSION_ASSEMBLIES } from "./csi-v2-expansion-assemblies";
import { CSI_CONCRETE_ELEMENTS_ASSEMBLIES } from "./csi-concrete-elements-assemblies";
import { CSI_MULTI_TRADE_EXPANSION_ASSEMBLIES } from "./csi-multi-trade-expansion-assemblies";
import { CSI_CIVIL_ARCH_EXPANSION_ASSEMBLIES } from "./csi-civil-arch-expansion-assemblies";
import type { Database } from "@/integrations/supabase/types";

export type BreakdownResourceType = "material" | "labor" | "equipment" | "subcontractor" | "quality_control";

export interface BreakdownResourceItem {
  id: string;
  resource_type: BreakdownResourceType;
  material_category?: "primary" | "accessory";
  description_ar: string;
  description_en: string;
  unit: string;
  quantity: number;
  waste_pct?: number;
  unit_price: number;
  scope_tag?: string;
  rate_kind?: string;
  notes?: string;
}

export interface BreakdownTemplate {
  id: string;
  code: string;
  division: string;
  title_ar: string;
  title_en: string;
  description_ar: string;
  description_en: string;
  unit: string;
  basis?: "direct_cost" | "needs_review";
  category_type?: "section_item" | "project_item" | "indirect_cost" | "typical_assembly";
  scope?: "project" | "company";
  approval_status?: "draft" | "pending_review" | "approved" | "archived";
  source_project_id?: string | null;
  source_project_name?: string | null;
  source_owner_name?: string | null;
  source_tender_id?: string | null;
  source_tender_title?: string | null;
  source_estimate_version?: number | null;
  source_boq_item_id?: string | null;
  price_date?: string | null;
  /** @deprecated Library templates own direct cost only; tender markups live on price_analysis_markup. */
  recommended_indirect_pct?: number; // Legacy field kept only for backwards compatibility on bundled fixtures
  recommended_overhead_pct: number;
  recommended_profit_pct: number;
  recommended_risk_pct: number;
  items: BreakdownResourceItem[];
  assembly_kind?: "executable" | "reference_composite";
  rate_kind?: "supply" | "install" | "composite" | "reference";
  execution_method?: string;
  included_scopes?: string[];
  excluded_scopes?: string[];
  provenance_note?: string;
  legacy_id?: string;
  csi_standard?: string;
  version_no?: number;
  is_custom?: boolean;
  created_at?: string;
}

const STORAGE_KEY = "taqdiri:item_breakdown_library:custom";

const originalTemplates: BreakdownTemplate[] = [
  {
    id: "tmpl-rc-foundations",
    code: "CONC-RC-FDN",
    division: "Div. 03 - Concrete Works",
    title_ar: "خرسانة مسلحة للأساسات — م³",
    title_en: "Reinforced Concrete for Foundations — m³",
    description_ar: "توريد وصب خرسانة مسلحة للأساسات والقواعد شاملة خرسانة جاهزة C35 وحديد تسليح 100 كجم/م³، ومضخة خرسانة بوم وطاقم صب معتمد وشدات خشبية.",
    description_en: "Supply and cast reinforced concrete for foundations including C35 ready-mix, 100 kg/m³ high tensile steel rebar, concrete boom pump, pouring crew and formwork.",
    unit: "m3",
    recommended_overhead_pct: 10,
    recommended_profit_pct: 10,
    recommended_risk_pct: 2,
    items: [
      {
        id: "res-rc-mat-conc",
        resource_type: "material",
        description_ar: "خرسانة جاهزة SRC رتبة C35 محطة خلط معتمدة",
        description_en: "Ready-mix SRC concrete C35 from approved batching plant",
        unit: "m3",
        quantity: 1.05,
        unit_price: 245.00,
      },
      {
        id: "res-rc-mat-steel",
        resource_type: "material",
        description_ar: "حديد تسليح عالي المقاومة مشكل ومربوط (100 كجم/م³)",
        description_en: "High tensile deformed steel rebar fabricated & fixed (100 kg/m³)",
        unit: "kg",
        quantity: 100,
        unit_price: 3.00,
        notes: "معامل الاستهلاك المرجعي 100 كجم/م³ بسعر 3 ر.س/كجم",
      },
      {
        id: "res-rc-eq-pump",
        resource_type: "equipment",
        description_ar: "مضخة خرسانة بوم 42 م وهزازات ميكانيكية",
        description_en: "Concrete boom pump 42m and mechanical vibrators",
        unit: "m3",
        quantity: 1,
        unit_price: 25.00,
      },
      {
        id: "res-rc-lab-crew",
        resource_type: "labor",
        description_ar: "طاقم صب ودمك وتسوية الخرسانة (فورمن + 4 عمال)",
        description_en: "Pouring and finishing labor crew (foreman + 4 laborers)",
        unit: "m3",
        quantity: 1,
        unit_price: 30.00,
      },
      {
        id: "res-rc-sub-form",
        resource_type: "subcontractor",
        description_ar: "مصنعية شدات خشبية للأساسات وفك الشدات",
        description_en: "Subcontractor formwork carpentry for foundations",
        unit: "m3",
        quantity: 1,
        unit_price: 35.00,
      },
    ],
  },
  {
    id: "tmpl-blk-153c",
    code: "BLK-153C",
    division: "Div. 04 - Masonry",
    title_ar: "مباني بلوك مصمت سماكة 150 مم مقاوم للحريق 1 ساعة",
    title_en: "Concrete Masonry Solid Blockwork, 150 mm, 1 hour fire rated, Type BLK-153C",
    description_ar: "توريد وبناء بلوك أسمنتي مصمت سماكة 150 مم مع المونة الإسمنتية المقاومة والشبوك والزوايا المعدنية حسب الكود السعودي.",
    description_en: "Supply and install 150mm solid concrete blockwork with cement mortar, wire mesh reinforcement and ties conforming to SBC.",
    unit: "m2",
    recommended_overhead_pct: 10,
    recommended_profit_pct: 8,
    recommended_risk_pct: 2,
    items: [
      {
        id: "res-blk-150-mat",
        resource_type: "material",
        description_ar: "بلوك أسمنتي مصمت 150 مم ومونة لاصقة إسمنتية وشبوك ربط",
        description_en: "Solid concrete blocks 150mm, cement mortar and wall ties",
        unit: "m2",
        quantity: 1,
        unit_price: 28.60,
      },
      {
        id: "res-blk-150-sub",
        resource_type: "subcontractor",
        description_ar: "مصنعية مقاول باطن لأعمال بناء البلوك والسقالات والنقل الداخلي",
        description_en: "Subcontractor masonry labor, scaffolding and internal handling",
        unit: "m2",
        quantity: 1,
        unit_price: 16.00,
      },
    ],
  },
  {
    id: "tmpl-blk-100a",
    code: "BLK-100A",
    division: "Div. 04 - Masonry",
    title_ar: "مباني بلوك مصمت سماكة 100 مم غير مقاوم للحريق",
    title_en: "Concrete Masonry Solid Blockwork, 100 mm, non fire rated, Type BLK-100A",
    description_ar: "توريد وبناء قواطع بلوك أسمنتي مصمت 100 مم للقواطع الداخلية مع المونة والمثبتات.",
    description_en: "Supply and install 100mm solid concrete blockwork for partition walls including mortar and accessories.",
    unit: "m2",
    recommended_overhead_pct: 10,
    recommended_profit_pct: 8,
    recommended_risk_pct: 2,
    items: [
      {
        id: "res-blk-100-mat",
        resource_type: "material",
        description_ar: "بلوك أسمنتي مصمت 100 مم ومونة إسمنتية وشبوك",
        description_en: "Solid concrete blocks 100mm and cement mortar",
        unit: "m2",
        quantity: 1,
        unit_price: 22.40,
      },
      {
        id: "res-blk-100-sub",
        resource_type: "subcontractor",
        description_ar: "مصنعية مقاول باطن لأعمال بناء القواطع والسقالات",
        description_en: "Subcontractor partition masonry labor and scaffolding",
        unit: "m2",
        quantity: 1,
        unit_price: 14.00,
      },
    ],
  },
  {
    id: "tmpl-blk-203c",
    code: "BLK-203C",
    division: "Div. 04 - Masonry",
    title_ar: "مباني بلوك مصمت سماكة 200 مم مقاوم للحريق 1 ساعة",
    title_en: "Concrete Masonry Solid Blockwork, 200 mm, 1 hour fire rated, Type BLK-203C",
    description_ar: "توريد وبناء جدران بلوك أسمنتي مصمت 200 مم للواجهات والقواطع الحاملة.",
    description_en: "Supply and install 200mm solid concrete blockwork for external and load bearing walls.",
    unit: "m2",
    recommended_overhead_pct: 10,
    recommended_profit_pct: 8,
    recommended_risk_pct: 2,
    items: [
      {
        id: "res-blk-200-mat",
        resource_type: "material",
        description_ar: "بلوك أسمنتي مصمت 200 مم ومونة إسمنتية وحديد تسليح شريطي",
        description_en: "Solid concrete blocks 200mm, mortar and ladder reinforcement",
        unit: "m2",
        quantity: 1,
        unit_price: 35.80,
      },
      {
        id: "res-blk-200-sub",
        resource_type: "subcontractor",
        description_ar: "مصنعية مقاول باطن لبناء جدران 200 مم شاملة السقالات",
        description_en: "Subcontractor masonry labor for 200mm walls with scaffolding",
        unit: "m2",
        quantity: 1,
        unit_price: 18.50,
      },
    ],
  },
  {
    id: "tmpl-conc-c35",
    legacy_id: "tmpl-conc-c35",
    code: "CONC-C35-REF",
    division: "Div. 03 - Concrete Works",
    title_ar: "مرجع تقديري مركّب: توريد وضخ وصب خرسانة C35 (بدون حديد أو شدة)",
    title_en: "Composite Budget Reference: C35 Concrete Supply, Pump & Pour (Excl. Rebar/Formwork)",
    description_ar: "مرجع تاريخي مركّب لتوريد وضخ وصب خرسانة C35 مقاومة للكبريتات SRC. تنبيه: لا يشمل حديد التسليح أو الشدات؛ استبدله بقوالب القسم 03 المفرغة النطاق أو اربطه بعروض الموردين قبل التقديم.",
    description_en: "Historical composite budget reference (supply + pump + pour crew only). Excludes rebar and formwork; do not auto-apply as bare supply or full RC element rate.",
    unit: "m3",
    recommended_overhead_pct: 8,
    recommended_profit_pct: 10,
    recommended_risk_pct: 2,
    assembly_kind: "reference_composite",
    rate_kind: "reference",
    execution_method: "مرجع تاريخي مركّب — يتطلب التحقق من عروض الموردين قبل التقديم",
    included_scopes: ["concrete_supply", "pumping", "pouring_compaction"],
    excluded_scopes: ["rebar_supply_fix", "formwork", "curing"],
    provenance_note: "قالب موروث مُصحّح النطاق (§1): تم توثيق استبعاد الحديد والشدة ومنع اعتماده كسعر مادة خام فقط.",
    csi_standard: "CSI MasterFormat 2020",
    version_no: 2,
    items: [
      {
        id: "res-conc-mat-1",
        resource_type: "material",
        material_category: "primary",
        description_ar: "خرسانة جاهزة SRC رتبة C35 محطة خلط معتمدة (مرجع مركّب — صافي 1 م³ + هالك 5%)",
        description_en: "Ready-mix SRC concrete C35 from approved batching plant",
        unit: "m3",
        quantity: 1.05,
        unit_price: 245.00,
        scope_tag: "concrete_supply",
        rate_kind: "reference",
      },
      {
        id: "res-conc-eq-1",
        resource_type: "equipment",
        description_ar: "مضخة خرسانة بوم 42 م وهزازات ميكانيكية",
        description_en: "Concrete boom pump 42m and mechanical vibrators",
        unit: "m3",
        quantity: 1,
        unit_price: 25.00,
        scope_tag: "pumping",
        rate_kind: "reference",
      },
      {
        id: "res-conc-lab-1",
        resource_type: "labor",
        description_ar: "فريق صب ودمك وتسوية الخرسانة (فورمن + 4 عمال)",
        description_en: "Pouring and finishing labor crew (foreman + 4 laborers)",
        unit: "m3",
        quantity: 1,
        unit_price: 30.00,
        scope_tag: "pouring_compaction",
        rate_kind: "reference",
      },
    ],
  },
  {
    id: "tmpl-plaster-int",
    code: "PLAST-INT-20",
    division: "Div. 09 - Finishes",
    title_ar: "لياسة إسمنتية داخلية سماكة 15-20 مم مع الطرطشة والأوتار",
    title_en: "Internal Cement Plastering 15-20mm including rush coat & guides",
    description_ar: "أعمال لياسة داخلية ناعمة للجدران والأسقف مع الشبوك المعدنية وزوايا الحماية ومعالجة الشقوق.",
    description_en: "Internal smooth cement plaster for walls and ceilings with corner beads, wire mesh and curing.",
    unit: "m2",
    recommended_overhead_pct: 10,
    recommended_profit_pct: 10,
    recommended_risk_pct: 2,
    items: [
      {
        id: "res-plaster-mat",
        resource_type: "material",
        description_ar: "إسمنت بورتلاندي ورمل مغسول وشبوك وزوايا معدنية وبوند لاصق",
        description_en: "Portland cement, washed sand, mesh, corner beads and bonding agent",
        unit: "m2",
        quantity: 1,
        unit_price: 11.50,
      },
      {
        id: "res-plaster-sub",
        resource_type: "subcontractor",
        description_ar: "مصنعية مقاول باطن لأعمال اللياسة الداخلية الموزونة بالقدة والميزان",
        description_en: "Subcontractor plastering labor with level and straightedge finishing",
        unit: "m2",
        quantity: 1,
        unit_price: 18.00,
      },
    ],
  },
  {
    id: "tmpl-waterproof-roof",
    code: "WP-ROOF-4MM",
    division: "Div. 07 - Thermal & Moisture",
    title_ar: "عزل مائي لفائف بيتومينية 4 مم للأسطح",
    title_en: "Bituminous Waterproofing Membrane 4mm for Roofs",
    description_ar: "توريد وتركيب عزل مائي لفائف SBS بيتومينية معدلة بالبوليستر سماكة 4 مم مع البرايمر والرقاب واختبار الغمر.",
    description_en: "Supply and torch-apply 4mm SBS bituminous polyester reinforced membrane with primer, cant strips and flood test.",
    unit: "m2",
    recommended_overhead_pct: 10,
    recommended_profit_pct: 12,
    recommended_risk_pct: 3,
    items: [
      {
        id: "res-wp-mat-1",
        resource_type: "material",
        description_ar: "لفائف بيتومينية 4 مم وبرايمر ومعجون فواصل معتمد",
        description_en: "Bituminous membrane 4mm, primer and mastic sealant",
        unit: "m2",
        quantity: 1.15,
        unit_price: 24.00,
      },
      {
        id: "res-wp-sub-1",
        resource_type: "subcontractor",
        description_ar: "مصنعية مقاول عزل متخصص شاملة مشاعل الغاز واختبار المياه 48 ساعة",
        description_en: "Specialist waterproofing contractor labor including torching and 48hr flood test",
        unit: "m2",
        quantity: 1,
        unit_price: 14.00,
      },
    ],
  },
];

export const DEFAULT_BREAKDOWN_TEMPLATES: BreakdownTemplate[] = [
  ...CSI_01_10_ASSEMBLIES,
  ...CSI_REMAINING_WORKS_ASSEMBLIES,
  ...CSI_V2_EXPANSION_ASSEMBLIES,
  ...CSI_CONCRETE_ELEMENTS_ASSEMBLIES,
  ...CSI_MULTI_TRADE_EXPANSION_ASSEMBLIES,
  ...CSI_CIVIL_ARCH_EXPANSION_ASSEMBLIES,
  ...originalTemplates.map(template => ({
    ...template,
    items: template.items.map(item => ({
      ...item,
      notes: [item.notes, "سعر استرشادي من مكتبة تقديري السابقة (SAR). الكمية تشمل السماحات الواردة بالنموذج. Legacy library budget allowance."].filter(Boolean).join(" "),
    })),
  })),
  ...(catalog as BreakdownTemplate[]),
];

export function getCustomTemplates(): BreakdownTemplate[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = readWorkspaceSetting(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as BreakdownTemplate[];
  } catch {
    return [];
  }
}

export function getAllBreakdownTemplates(): BreakdownTemplate[] {
  const custom = getCustomTemplates();
  const customIds = new Set(custom.map(({ id }) => id));
  return [...custom, ...DEFAULT_BREAKDOWN_TEMPLATES.filter(({ id }) => !customIds.has(id))];
}

/**
 * Enforces the Direct-Cost Library Contract (TENDER_KNOWLEDGE_IMPLEMENTATION_PLAN.md §1):
 * - Rejects records attempting to import selling prices or tender markups as direct cost.
 * - Normalizes custom templates so saved/copied/imported templates store ONLY direct cost (0% markups).
 */
export function assertDirectCostTemplatePayload(raw: Record<string, unknown>): void {
  const basis = String(raw["basis"] ?? "direct_cost");
  if (basis === "selling_price" || basis === "selling_rate") {
    throw new Error("مرفوض: المكتبة تقبل التكلفة المباشرة فقط ولا يجوز استيراد سعر بيع المنافسة كسعر مباشر.");
  }
  if (
    raw["selling_unit_price"] !== undefined ||
    raw["approvedUnitRate"] !== undefined ||
    raw["unitSellingPrice"] !== undefined
  ) {
    throw new Error("مرفوض: بيانات النموذج القابلة للاستدعاء لا يجوز أن تحتوي على حقول سعر البيع.");
  }
  if (raw["strictDirectCostOnly"] === true) {
    const pctSum =
      Number(raw["recommended_indirect_pct"] ?? 0) +
      Number(raw["recommended_overhead_pct"] ?? 0) +
      Number(raw["recommended_profit_pct"] ?? 0) +
      Number(raw["recommended_risk_pct"] ?? 0);
    if (pctSum > 0) {
      throw new Error("مرفوض: حقول تحميل المنافسة ممنوعة في بيانات النموذج القابلة للاستدعاء.");
    }
  }
}

export function sanitizeTemplateToDirectCost(template: BreakdownTemplate): BreakdownTemplate {
  assertDirectCostTemplatePayload(template as unknown as Record<string, unknown>);
  return {
    ...template,
    basis: template.basis === "needs_review" ? "needs_review" : "direct_cost",
    recommended_indirect_pct: 0,
    recommended_overhead_pct: 0,
    recommended_profit_pct: 0,
    recommended_risk_pct: 0,
  };
}

export function calculateLibraryDirectCost(template: BreakdownTemplate) {
  const mappedInputs: ResourceCostInput[] = template.items.map((item) => {
    const matCat = (item as any).material_category || (item as any).cell_styles?.material_category;
    const wastePct = Number(item.waste_pct ?? 0);
    return {
      resource_type: (item.resource_type || (item as any).cost_type) as ResourceCostInput["resource_type"],
      quantity: Number(item.quantity) || 0,
      unit_price: Number(item.unit_price) || 0,
      ...(wastePct > 0 ? { waste_pct: wastePct } : {}),
      ...(matCat ? { material_category: matCat as "primary" | "accessory" } : {}),
    };
  });
  return computeDirectUnitCost(mappedInputs);
}

export async function saveCustomTemplate(template: BreakdownTemplate) {
  const cleanTemplate = sanitizeTemplateToDirectCost(template);
  if (typeof window === "undefined") return;
  const list = getCustomTemplates();
  const idx = list.findIndex((t) => t.id === cleanTemplate.id);
  if (idx >= 0) {
    list[idx] = { ...cleanTemplate, is_custom: true };
  } else {
    list.unshift({ ...cleanTemplate, is_custom: true, created_at: new Date().toISOString() });
  }
  await writeWorkspaceSetting(STORAGE_KEY, JSON.stringify(list));
}

export async function deleteCustomTemplate(id: string) {
  if (typeof window === "undefined") return;
  const list = getCustomTemplates().filter((t) => t.id !== id);
  await writeWorkspaceSetting(STORAGE_KEY, JSON.stringify(list));
}

/** Imports a reviewed batch of custom CSI assemblies from JSON into workspace storage (direct cost only). */
export async function importCustomTemplatesBatch(templates: BreakdownTemplate[]): Promise<number> {
  if (typeof window === "undefined") return 0;
  const list = getCustomTemplates();
  const byId = new Map(list.map((t) => [t.id, t]));
  let count = 0;
  for (const tpl of templates) {
    assertDirectCostTemplatePayload(tpl as unknown as Record<string, unknown>);
    const titleAr = tpl.title_ar || (tpl as any).name_ar;
    if (!tpl.code || !titleAr || !Array.isArray(tpl.items)) continue;
    const id = tpl.id || `custom-${tpl.code}-${Date.now()}-${count}`;
    byId.set(
      id,
      sanitizeTemplateToDirectCost({
        ...tpl,
        title_ar: titleAr,
        title_en: tpl.title_en || (tpl as any).name_en || titleAr,
        id,
        is_custom: true,
        created_at: tpl.created_at || new Date().toISOString(),
      }),
    );
    count++;
  }
  await writeWorkspaceSetting(STORAGE_KEY, JSON.stringify(Array.from(byId.values())));
  return count;
}

export function calculateBreakdownCost(
  template: BreakdownTemplate,
  markups?: {
    indirect_pct?: number;
    overhead_pct?: number;
    profit_pct?: number;
    risk_pct?: number;
  }
) {
  const mappedInputs: ResourceCostInput[] = template.items.map((item) => {
    const matCat = (item as any).material_category || (item as any).cell_styles?.material_category;
    const wastePct = Number(item.waste_pct ?? 0);
    return {
      resource_type: (item.resource_type || (item as any).cost_type) as ResourceCostInput["resource_type"],
      quantity: Number(item.quantity) || 0,
      unit_price: Number(item.unit_price) || 0,
      ...(wastePct > 0 ? { waste_pct: wastePct } : {}),
      ...(matCat ? { material_category: matCat as "primary" | "accessory" } : {}),
    };
  });

  const direct = computeDirectUnitCost(mappedInputs);

  const indirectPct = markups?.indirect_pct ?? template.recommended_indirect_pct ?? 0;
  const overheadPct = markups?.overhead_pct ?? template.recommended_overhead_pct ?? 0;
  const profitPct = markups?.profit_pct ?? template.recommended_profit_pct ?? 0;
  const riskPct = markups?.risk_pct ?? template.recommended_risk_pct ?? 0;

  const p2 = computePricingPhase2({
    directUnitCost: direct.directUnitCost,
    quantity: 1,
    markups: {
      indirect_pct: indirectPct,
      overhead_pct: overheadPct,
      risk_pct: riskPct,
      profit_pct: profitPct,
      pricing_policy: "additive_v2",
      round_up_rate: true,
    },
  });

  const totalMarkupPct = indirectPct + overheadPct + profitPct + riskPct;

  return {
    materialCost: direct.materialCost,
    primaryMaterialCost: direct.primaryMaterialCost,
    accessoryMaterialCost: direct.accessoryMaterialCost,
    laborCost: direct.laborCost,
    equipmentCost: direct.equipmentCost,
    subcontractorCost: direct.subcontractorCost,
    directUnitCost: p2.directUnitCost,
    indirectPct,
    overheadPct,
    profitPct,
    riskPct,
    totalMarkupPct,
    rawSellingPrice: p2.rawUnitSellingPrice,
    rawUnitSellingRate: p2.rawUnitSellingPrice,
    unitSellingPrice: p2.approvedUnitRate,
    unitSellingRate: p2.approvedUnitRate,
    roundingDifference: p2.roundingDifferencePerUnit,
  };
}

export const calculateTemplatePreview = calculateBreakdownCost;

// In-flight guard to prevent duplicate concurrent applications (e.g. double-click)
const inFlightApplications = new Set<string>();

export async function applyTemplateToBoqItem({
  template,
  boqItemId,
  projectId,
  userId,
  tenderId,
  replaceExisting = true,
  tenderMarkups,
  client = estimationClient,
}: {
  template: BreakdownTemplate;
  boqItemId: string;
  projectId: string;
  userId: string;
  tenderId?: string | null;
  replaceExisting?: boolean;
  tenderMarkups?: {
    indirect_pct?: number;
    overhead_pct?: number;
    profit_pct?: number;
    risk_pct?: number;
  };
  client?: typeof estimationClient;
}): Promise<void> {
  // Prevent double-click or concurrent duplicate requests for the same item
  if (inFlightApplications.has(boqItemId)) {
    throw new Error("جاري تطبيق النموذج بالفعل، يرجى الانتظار...");
  }
  inFlightApplications.add(boqItemId);

  // Backup previous state for atomic rollback in case of any failure
  let previousItems: any[] = [];
  let previousMarkup: any = null;
  let previousBoqItem: any = null;

  try {
    const [prevItemsRes, prevMarkupRes, prevBoqRes] = await Promise.all([
      client
        .from("price_analysis_items")
        .select("*")
        .eq("boq_item_id", boqItemId),
      client
        .from("price_analysis_markup")
        .select("*")
        .eq("boq_item_id", boqItemId)
        .maybeSingle(),
      client
        .from("boq_items")
        .select("material_cost, labor_cost, equipment_cost, subcontractor_cost, updated_at, tender_id")
        .eq("id", boqItemId)
        .maybeSingle(),
    ]);

    previousItems = (prevItemsRes.data as any[]) ?? [];
    previousMarkup = prevMarkupRes.data;
    previousBoqItem = prevBoqRes.data;
    const effectiveTenderId = tenderId ?? previousBoqItem?.tender_id ?? null;

    // 1. If replacing existing, delete existing price analysis items
    if (replaceExisting && previousItems.length > 0) {
      const { error: delErr } = await client
        .from("price_analysis_items")
        .delete()
        .eq("boq_item_id", boqItemId);
      if (delErr) throw delErr;
    }

    const baseSortOrder = replaceExisting
      ? 0
      : previousItems.reduce((max, item) => Math.max(max, Number(item.sort_order ?? 0)), 0);

    // 2. Insert template resource rows into price_analysis_items (copy-on-use at direct cost)
    const inserts = template.items.map((item, index) => ({
      boq_item_id: boqItemId,
      user_id: userId,
      project_id: projectId,
      ...(effectiveTenderId ? { tender_id: effectiveTenderId } : {}),
      resource_type: item.resource_type,
      description_ar: item.description_ar,
      description_en: item.description_en || null,
      unit: item.unit,
      quantity: item.quantity,
      waste_pct: Number(item.waste_pct ?? 0),
      unit_price: item.unit_price,
      sort_order: baseSortOrder + index + 1,
      material_category: (item as any).material_category || "primary",
      scope_tag: item.scope_tag || null,
      rate_kind: item.rate_kind || template.rate_kind || "reference",
      execution_method: template.execution_method || null,
      line_note: item.notes || null,
      cell_styles: {
        notes: item.notes || null,
        material_category: (item as any).material_category || "primary",
        scope_tag: item.scope_tag || null,
        rate_kind: item.rate_kind || template.rate_kind || "reference",
        assembly_id: template.id,
        assembly_code: template.code,
        assembly_version: template.version_no ?? 1,
        source_project_name: template.source_project_name ?? null,
        price_date: template.price_date ?? null,
        reuse_cycles: Number((item as any).reuse_cycles ?? 1) > 1 ? Number((item as any).reuse_cycles) : 1,
      },
    }));

    if (inserts.length > 0) {
      const { error: insErr } = await client.from("price_analysis_items").insert(inserts);
      if (insErr) throw insErr;
    }

    // 2b. Persist assembly lineage & coverage record for CSI 01-10 reporting
    await client
      .from("assembly_coverage_records")
      .upsert(
        {
          project_id: projectId,
          boq_item_id: boqItemId,
          user_id: userId,
          ...(effectiveTenderId ? { tender_id: effectiveTenderId } : {}),
          assembly_id: template.id,
          assembly_code: template.code,
          assembly_version: template.version_no ?? 1,
          csi_division: template.division,
          coverage_status: template.assembly_kind === "reference_composite" ? "reference_only" : "matched",
          included_scopes: template.included_scopes ?? [],
          excluded_scopes: template.excluded_scopes ?? [],
          evidence_note: template.provenance_note || null,
        },
        { onConflict: "project_id,boq_item_id" },
      );

    // 3. Recompute direct unit cost strictly from actual price_analysis_items after copy/merge
    const activeLinesForCalc = replaceExisting
      ? template.items
      : [
          ...previousItems.map((it) => ({
            resource_type: it.resource_type,
            material_category: it.material_category ?? it.cell_styles?.material_category,
            quantity: Number(it.quantity) || 0,
            waste_pct: Number(it.waste_pct ?? 0),
            reuse_cycles: Number(it.cell_styles?.reuse_cycles ?? 1) || 1,
            unit_price: Number(it.unit_price) || 0,
          })),
          ...template.items,
        ];
    const direct = computeDirectUnitCost(
      activeLinesForCalc.map((item) => ({
        resource_type: item.resource_type as ResourceCostInput["resource_type"],
        quantity: Number(item.quantity) || 0,
        unit_price: Number(item.unit_price) || 0,
        ...(Number(item.waste_pct ?? 0) > 0 ? { waste_pct: Number(item.waste_pct ?? 0) } : {}),
        ...(Number((item as any).reuse_cycles ?? 1) > 1 ? { reuse_cycles: Number((item as any).reuse_cycles) } : {}),
        ...((item as any).material_category
          ? { material_category: (item as any).material_category as "primary" | "accessory" }
          : {}),
      })),
    );

    // 4. Update boq_item cached direct cost values + explicit rate_source
    // BOQ IDENTITY PROTECTION (Line 203): Never overwrite item_no, description_ar, description_en, or unit from a template!
    const { error: boqUpdErr } = await client
      .from("boq_items")
      .update({
        material_cost: direct.materialCost,
        labor_cost: direct.laborCost,
        equipment_cost: direct.equipmentCost,
        subcontractor_cost: direct.subcontractorCost,
        rate_source: "analysis",
        pricing_status: direct.directUnitCost > 0 ? "priced" : "unpriced",
      })
      .eq("id", boqItemId);

    if (boqUpdErr) throw boqUpdErr;

    // 5. CONTRACT (§TENDER_KNOWLEDGE_IMPLEMENTATION_PLAN): Library owns direct cost; tender owns markups.
    // Never overwrite an existing item's markups with template.recommended_*_pct!
    // Only initialize markups if the target item has NO markup row yet, using explicit tenderMarkups (or 0%).
    if (!previousMarkup) {
      const { error: markupInsErr } = await client.from("price_analysis_markup").insert({
        boq_item_id: boqItemId,
        project_id: projectId,
        ...(effectiveTenderId ? { tender_id: effectiveTenderId } : {}),
        user_id: userId,
        indirect_pct: Number(tenderMarkups?.indirect_pct ?? 0),
        overhead_pct: Number(tenderMarkups?.overhead_pct ?? 0),
        profit_pct: Number(tenderMarkups?.profit_pct ?? 0),
        risk_pct: Number(tenderMarkups?.risk_pct ?? 0),
      });
      if (markupInsErr) throw markupInsErr;
    }
  } catch (error) {
    // ATOMIC ROLLBACK: Restore previous state if an error occurred during the operation
    console.error("Apply template failed, executing atomic rollback...", error);
    try {
      // Clean up whatever partial inserts may have happened
      await client.from("price_analysis_items").delete().eq("boq_item_id", boqItemId);

      // Restore previous items
      if (previousItems.length > 0) {
        await client.from("price_analysis_items").insert(previousItems);
      }

      // Restore previous boq item cost columns
      if (previousBoqItem) {
        await client
          .from("boq_items")
          .update({
            material_cost: previousBoqItem.material_cost,
            labor_cost: previousBoqItem.labor_cost,
            equipment_cost: previousBoqItem.equipment_cost,
            subcontractor_cost: previousBoqItem.subcontractor_cost,
          })
          .eq("id", boqItemId);
      }

      // Restore previous markup
      if (previousMarkup) {
        await client
          .from("price_analysis_markup")
          .upsert(previousMarkup, { onConflict: "boq_item_id" });
      }
    } catch (rollbackErr) {
      console.error("Atomic rollback error:", rollbackErr);
    }
    throw error;
  } finally {
    inFlightApplications.delete(boqItemId);
  }
}
