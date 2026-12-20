/**
 * Unified Estimation & Pricing Calculation Engine
 * Platform: Taqdiri - BuildWise Saudi
 * Conforming to: PLATFORM_DEVELOPMENT_AUDIT.md & ESTIMATION_IMPLEMENTATION_PLAN.md
 */
import {
  decimalAdd,
  decimalDiv,
  decimalMul,
  decimalRoundHalfAway,
  decimalRoundUpInt,
  fromScaledDecimal,
  toScaledDecimal,
} from "./decimal-math";

export interface ResourceCostInput {
  resource_type: "material" | "labor" | "equipment" | "subcontractor" | "quality_control";
  quantity: number;
  unit_price: number;
  waste_pct?: number; // e.g. 5 for 5%
  is_waste_inclusive?: boolean; // When true, unit_price * quantity already includes waste_pct; net & waste are extracted from total
  reuse_cycles?: number; // Number of reuse cycles (e.g. 8 uses for formwork plywood); divides gross material consumption
  productivity?: number; // units per period
  material_category?: "primary" | "accessory"; // Subcategory for materials per Phase 2
  unit_conversion_factor?: number; // Purchase-to-consumption conversion applied before qty * price
  test_lot_size?: number; // QC batch lot size (e.g. 1 set per 50 m³)
  boq_quantity?: number; // BOQ item quantity for batch QC allocation per unit
  included_in_supplier?: boolean; // QC test covered inside supplier/subcontractor offer (0 direct addition)
}

export type PriceAnalysisItemRow = ResourceCostInput & {
  id?: string;
  boq_item_id?: string;
  description_ar?: string;
  unit?: string;
  cost_type?: "material" | "labor" | "equipment" | "subcontractor";
  cell_styles?: Record<string, unknown> | null;
};

export interface MarkupSettings {
  indirect_pct?: number; // % on direct cost (تكلفة غير مباشرة)
  overhead_pct?: number; // % on direct cost (مصاريف عامة)
  financing_pct?: number; // % financing cost (تكلفة التمويل)
  insurance_pct?: number; // % insurance / bonds (التأمين والضمانات)
  risk_pct?: number; // % risk margin (المخاطر)
  profit_pct?: number; // % profit margin (الربح)
  margin_mode?: "markup" | "margin"; // "markup" = cost-plus, "margin" = % of selling price
  custom_factor?: number; // optional direct factor e.g. 1.10
  round_up_rate?: boolean; // Phase 2 contract: ROUNDUP to integer
  pricing_policy?: "additive_v2" | "cascaded_v1" | "cascaded_sheet_v1";
}

export interface LineItemFinancials {
  materialCost: number;
  primaryMaterialCost?: number;
  accessoryMaterialCost?: number;
  laborCost: number;
  equipmentCost: number;
  subcontractorCost: number;
  directUnitCost: number;
  loadedUnitCost: number;
  rawUnitSellingPrice: number;
  unitSellingPrice: number;
  roundingDiffPerUnit: number;
  lineRoundingDiff: number;
  lineAdditions: number;
  lineManualAdjustment: number;
  effectiveMarkupPct: number;
  quantity: number;
  lineDirectCost: number;
  lineSellingPrice: number;
  isGroup: boolean;
  isManualPrice: boolean;
  isIncludedElsewhere: boolean;
  isUnpriced: boolean;
}

export interface ProjectFinancialSummary {
  materialTotal: number;
  laborTotal: number;
  equipmentTotal: number;
  subcontractorTotal: number;
  totalDirectCost: number;
  indirectTotal: number;
  overheadTotal: number;
  riskTotal: number;
  profitTotal: number;
  totalAdditions: number;
  totalRoundingDifference: number;
  totalManualAdjustment: number;
  netSellingPrice: number;
  totalMarkupAmount: number;
  totalMarkupPercentage: number;
  taxableAmount: number;
  vatRate: number;
  vatAmount: number;
  grandTotalWithVat: number;
  totalItemsCount: number;
  pricedItemsCount: number;
  unpricedItemsCount: number;
  missingPriceItems: Array<{ id: string; item_no: string; description_ar: string }>;
  canIssueTender: boolean;
}

export interface Phase2PricingResult {
  directUnitCost: number;
  indirectVal: number;
  overheadVal: number;
  financingVal: number;
  insuranceVal: number;
  riskVal: number;
  profitVal: number;
  totalAdditions: number;
  rawUnitSellingPrice: number;
  approvedUnitRate: number; // ROUNDUP(rawUnitSellingPrice, 0)
  roundingDifferencePerUnit: number;
  quantity: number;
  lineDirectCost: number;
  lineAdditions: number;
  lineRoundingDifference: number;
  lineManualAdjustment: number;
  lineSellingPrice: number;
}

/**
 * Convert Arabic/Indic digits and formatted numeric strings (e.g. "١٬٢٥٠٫٥٠" or "1,250.50") to a standard JavaScript number
 */
export function parseArabicNumber(val: unknown): number {
  if (val === null || val === undefined || val === "") return 0;
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  let str = String(val).trim();
  // Arabic-Indic digits conversion (٠١٢٣٤٥٦٧٨٩ -> 0123456789)
  str = str.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  // Arabic decimal separator (٫) -> dot, Arabic thousands separator (٬) -> empty
  str = str.replace(/٫/g, ".").replace(/٬/g, "").replace(/,/g, "").replace(/\s+/g, "");
  const num = Number(str);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Round a number to specified decimal places using standard commercial rounding (half away from zero)
 */
export function roundTo(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function roundCurrency(value: number): number {
  return roundTo(value, 2);
}

/**
 * Compute unit direct cost from a list of resource breakdown lines
 */
export function computeDirectUnitCost(items: ResourceCostInput[]): {
  materialCost: number;
  primaryMaterialCost: number;
  accessoryMaterialCost: number;
  laborCost: number;
  equipmentCost: number;
  subcontractorCost: number;
  qualityControlCost: number;
  directUnitCost: number;
} {
  let materialCost = 0;
  let primaryMaterialCost = 0;
  let accessoryMaterialCost = 0;
  let laborCost = 0;
  let equipmentCost = 0;
  let subcontractorCost = 0;
  let qualityControlCost = 0;

  for (const item of items) {
    const conv = Number(item.unit_conversion_factor) > 0 ? Number(item.unit_conversion_factor) : 1;
    const qty = (Number(item.quantity) || 0) * conv;
    const price = Number(item.unit_price) || 0;
    const waste = Number(item.waste_pct) || 0;
    const productivity = Number(item.productivity) || 0;
    const resType = item.resource_type || (item as any).cost_type;
    const cs = ((item as any).cell_styles ?? {}) as Record<string, unknown>;
    const cat = item.material_category || cs["material_category"];

    let cost = 0;
    if (resType === "material") {
      const split = computeMaterialSplitCosts({
        quantity: Number(item.quantity) || 0,
        unitPrice: price,
        wastePct: waste,
        isWasteInclusive: Boolean(item.is_waste_inclusive ?? cs["is_waste_inclusive"]),
        reuseCycles: Number(item.reuse_cycles ?? cs["reuse_cycles"] ?? 1),
        unitConversionFactor: conv,
      });
      cost = split.totalCost;
      materialCost += cost;
      if (cat === "accessory") {
        accessoryMaterialCost += cost;
      } else {
        primaryMaterialCost += cost;
      }
    } else if (resType === "labor" || resType === "equipment") {
      if (productivity > 0) {
        cost = (price / productivity) * conv;
      } else {
        cost = qty * price;
      }
      if (resType === "labor") laborCost += cost;
      else equipmentCost += cost;
    } else if (resType === "subcontractor") {
      cost = qty * price;
      subcontractorCost += cost;
    } else if (resType === "quality_control") {
      const includedInSupplier = Boolean(item.included_in_supplier ?? cs["included_in_supplier"]);
      if (includedInSupplier) {
        cost = 0;
      } else {
        const lotSize = Number(item.test_lot_size ?? cs["test_lot_size"] ?? 0);
        const boqQty = Number(item.boq_quantity ?? cs["boq_quantity"] ?? 0);
        if (lotSize > 0 && boqQty > 0) {
          const setsCount = Math.ceil(boqQty / lotSize);
          cost = (setsCount * price) / boqQty;
        } else {
          cost = qty * price;
        }
      }
      qualityControlCost += cost;
    }
  }

  const directUnitCost =
    materialCost + laborCost + equipmentCost + subcontractorCost + qualityControlCost;

  return {
    materialCost: roundTo(materialCost, 4),
    primaryMaterialCost: roundTo(primaryMaterialCost, 4),
    accessoryMaterialCost: roundTo(accessoryMaterialCost, 4),
    laborCost: roundTo(laborCost, 4),
    equipmentCost: roundTo(equipmentCost, 4),
    subcontractorCost: roundTo(subcontractorCost, 4),
    qualityControlCost: roundTo(qualityControlCost, 4),
    directUnitCost: roundTo(directUnitCost, 4),
  };
}

/**
 * Computes explicit split Net & Waste parts from a single material record (Lines 191 & 298 of plan).
 * - Exclusive (`isWasteInclusive = false`): netCost = (Q * P) / N, wasteCost = (Q * w * P) / N.
 * - Inclusive (`isWasteInclusive = true`): total = (Q * P) / N, netCost = total / (1 + w), wasteCost = total - netCost.
 */
export function computeMaterialSplitCosts(params: {
  quantity: number;
  unitPrice: number;
  wastePct?: number;
  isWasteInclusive?: boolean;
  reuseCycles?: number;
  unitConversionFactor?: number;
}): {
  netQty: number;
  wasteQty: number;
  loadedQty: number;
  netCost: number;
  wasteCost: number;
  totalCost: number;
  reuseCycles: number;
} {
  const conv = Number(params.unitConversionFactor ?? 1) > 0 ? Number(params.unitConversionFactor ?? 1) : 1;
  const rawCycles = Number(params.reuseCycles ?? 1);
  const reuseCycles = Number.isFinite(rawCycles) && rawCycles > 1 ? rawCycles : 1;
  const q = (Number(params.quantity) || 0) * conv;
  const p = Number(params.unitPrice) || 0;
  const w = Math.max(0, Number(params.wastePct ?? 0)) / 100;

  if (params.isWasteInclusive && w > 0) {
    const totalCost = (q * p) / reuseCycles;
    const netCost = totalCost / (1 + w);
    const wasteCost = totalCost - netCost;
    const loadedQty = q / reuseCycles;
    const netQty = loadedQty / (1 + w);
    const wasteQty = loadedQty - netQty;
    return {
      netQty,
      wasteQty,
      loadedQty,
      netCost,
      wasteCost,
      totalCost,
      reuseCycles,
    };
  }

  const netQty = q / reuseCycles;
  const wasteQty = (q * w) / reuseCycles;
  const loadedQty = netQty + wasteQty;
  const netCost = (q * p) / reuseCycles;
  const wasteCost = (q * w * p) / reuseCycles;

  return {
    netQty,
    wasteQty,
    loadedQty,
    netCost,
    wasteCost,
    totalCost: netCost + wasteCost,
    reuseCycles,
  };
}

/**
 * Phase 2 Rounding Contract: ROUNDUP to the next whole integer rate.
 * Standard boundary checks:
 * 6.25 -> 7
 * 6.0001 -> 7
 * 7 -> 7
 * 0 -> 0
 */
export function roundUpRate(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  const rounded = Math.round(val);
  if (Math.abs(val - rounded) < 1e-9) return rounded;
  return Math.ceil(val);
}

/**
 * Phase 2 Unified Pricing Engine Contract (§2 & §7 of TENDER_PRICING_PHASE_2_PLAN.md)
 * 1. 4 independent markups calculated on direct unit cost:
 *    indirect = direct * indirect_pct / 100
 *    overhead = direct * overhead_pct / 100
 *    risk     = direct * risk_pct / 100
 *    profit   = direct * profit_pct / 100
 * 2. Total Additions = indirect + overhead + risk + profit
 * 3. Raw Unit Selling Price = direct + Total Additions
 * 4. Approved Unit Selling Rate = ROUNDUP(raw, 0)
 * 5. Rounding difference = approved - raw
 * 6. Financial Reconciliation: direct + additions + roundingDiff + manualAdjustment === sellingPrice
 */
export function computePricingPhase2(
  paramsOrDirect:
    | {
      directUnitCost: number;
      quantity?: number;
      markups?: MarkupSettings;
      manualSellingPrice?: number | null;
    }
    | number,
  maybeMarkups?: MarkupSettings,
  maybeQty?: number,
  maybeManual?: number | null
): Phase2PricingResult {
  let directUnitCost = 0;
  let qty = 1;
  let m: MarkupSettings | undefined = undefined;
  let manualSellingPrice: number | null | undefined = undefined;

  if (typeof paramsOrDirect === "number") {
    directUnitCost = Math.max(0, paramsOrDirect || 0);
    m = maybeMarkups;
    qty = Number(maybeQty ?? 1);
    manualSellingPrice = maybeManual ?? (m as any)?.manual_unit_price;
  } else {
    directUnitCost = Math.max(0, paramsOrDirect.directUnitCost || 0);
    qty = Number(paramsOrDirect.quantity ?? 1);
    m = paramsOrDirect.markups;
    manualSellingPrice = paramsOrDirect.manualSellingPrice ?? (m as any)?.manual_unit_price;
  }

  const indirect_pct = Number(m?.indirect_pct ?? 0);
  const overhead_pct = Number(m?.overhead_pct ?? 0);
  const financing_pct = Number(m?.financing_pct ?? 0);
  const insurance_pct = Number(m?.insurance_pct ?? 0);
  const risk_pct = Number(m?.risk_pct ?? 0);
  const profit_pct = Number(m?.profit_pct ?? 0);

  const dDirect = toScaledDecimal(directUnitCost);
  const dQty = toScaledDecimal(qty);
  const d100 = toScaledDecimal(100);

  const indirectValScaled = decimalDiv(decimalMul(dDirect, toScaledDecimal(indirect_pct)), d100);
  const overheadValScaled = decimalDiv(decimalMul(dDirect, toScaledDecimal(overhead_pct)), d100);
  const financingValScaled = decimalDiv(decimalMul(dDirect, toScaledDecimal(financing_pct)), d100);
  const insuranceValScaled = decimalDiv(decimalMul(dDirect, toScaledDecimal(insurance_pct)), d100);

  const loadedBaseScaled =
    m?.pricing_policy === "cascaded_sheet_v1"
      ? decimalAdd(
          decimalAdd(decimalAdd(dDirect, indirectValScaled), overheadValScaled),
          decimalAdd(financingValScaled, insuranceValScaled),
        )
      : dDirect;

  const riskValScaled = decimalDiv(decimalMul(loadedBaseScaled, toScaledDecimal(risk_pct)), d100);
  const profitValScaled = decimalDiv(decimalMul(loadedBaseScaled, toScaledDecimal(profit_pct)), d100);
  const totalAdditionsScaled = decimalAdd(
    decimalAdd(decimalAdd(indirectValScaled, overheadValScaled), decimalAdd(financingValScaled, insuranceValScaled)),
    decimalAdd(riskValScaled, profitValScaled),
  );

  const rawUnitSellingScaled = decimalAdd(dDirect, totalAdditionsScaled);
  const rawUnitSellingPrice = fromScaledDecimal(rawUnitSellingScaled);

  const indirectVal = fromScaledDecimal(indirectValScaled);
  const overheadVal = fromScaledDecimal(overheadValScaled);
  const financingVal = fromScaledDecimal(financingValScaled);
  const insuranceVal = fromScaledDecimal(insuranceValScaled);
  const riskVal = fromScaledDecimal(riskValScaled);
  const profitVal = fromScaledDecimal(profitValScaled);
  const totalAdditions = fromScaledDecimal(totalAdditionsScaled);

  let approvedUnitRate = 0;
  let roundingDifferencePerUnit = 0;
  let lineManualAdjustment = 0;

  const hasManual =
    manualSellingPrice !== null &&
    manualSellingPrice !== undefined &&
    manualSellingPrice > 0;

  if (hasManual) {
    const dManual = toScaledDecimal(Number(manualSellingPrice));
    approvedUnitRate = m?.round_up_rate === false ? decimalRoundHalfAway(dManual, 2) : decimalRoundUpInt(dManual);
    roundingDifferencePerUnit = roundTo(approvedUnitRate - Number(manualSellingPrice), 4);
    lineManualAdjustment = decimalRoundHalfAway(decimalMul(dQty, dManual - rawUnitSellingScaled), 2);
  } else {
    approvedUnitRate =
      m?.round_up_rate === false
        ? decimalRoundHalfAway(rawUnitSellingScaled, 2)
        : decimalRoundUpInt(rawUnitSellingScaled);
    roundingDifferencePerUnit = roundTo(approvedUnitRate - rawUnitSellingPrice, 4);
  }

  const dApproved = toScaledDecimal(approvedUnitRate);
  const lineDirectCost = decimalRoundHalfAway(decimalMul(dQty, dDirect), 2);
  const lineAdditions = decimalRoundHalfAway(decimalMul(dQty, totalAdditionsScaled), 2);
  const lineRoundingDifference = decimalRoundHalfAway(decimalMul(dQty, toScaledDecimal(roundingDifferencePerUnit)), 2);
  const lineSellingPrice = decimalRoundHalfAway(decimalMul(dQty, dApproved), 2);

  return {
    directUnitCost: roundTo(directUnitCost, 4),
    indirectVal: roundTo(indirectVal, 4),
    overheadVal: roundTo(overheadVal, 4),
    financingVal: roundTo(financingVal, 4),
    insuranceVal: roundTo(insuranceVal, 4),
    riskVal: roundTo(riskVal, 4),
    profitVal: roundTo(profitVal, 4),
    totalAdditions: roundTo(totalAdditions, 4),
    rawUnitSellingPrice: roundTo(rawUnitSellingPrice, 12),
    approvedUnitRate,
    roundingDifferencePerUnit,
    quantity: qty,
    lineDirectCost,
    lineAdditions,
    lineRoundingDifference,
    lineManualAdjustment,
    lineSellingPrice,
  };
}

/**
 * Compute unit selling price from direct unit cost and markup configuration
 */
export function computeUnitSellingPrice(
  directUnitCost: number,
  markup?: MarkupSettings,
  tenderDecimals = 2
): {
  loadedUnitCost: number;
  unitSellingPrice: number;
  rawUnitSellingPrice?: number;
  roundingDifference?: number;
  effectiveMarkupPct: number;
} {
  if (directUnitCost <= 0) {
    return { loadedUnitCost: 0, unitSellingPrice: 0, rawUnitSellingPrice: 0, roundingDifference: 0, effectiveMarkupPct: 0 };
  }

  // If a simple direct factor is supplied (e.g. 1.10)
  if (markup?.custom_factor !== undefined && markup.custom_factor > 0) {
    const unitSellingPrice = roundTo(directUnitCost * markup.custom_factor, tenderDecimals);
    const effectiveMarkupPct = roundTo((markup.custom_factor - 1) * 100, 2);
    return { loadedUnitCost: directUnitCost, unitSellingPrice, rawUnitSellingPrice: unitSellingPrice, roundingDifference: 0, effectiveMarkupPct };
  }

  // Phase 2 additive contract if round_up_rate is explicitly requested or policy is additive_v2
  if (markup?.round_up_rate || markup?.pricing_policy === "additive_v2") {
    const p2 = computePricingPhase2({ directUnitCost, markups: markup });
    const effectiveMarkupPct = directUnitCost > 0 ? roundTo(((p2.approvedUnitRate - directUnitCost) / directUnitCost) * 100, 2) : 0;
    return {
      loadedUnitCost: p2.rawUnitSellingPrice,
      rawUnitSellingPrice: p2.rawUnitSellingPrice,
      unitSellingPrice: p2.approvedUnitRate,
      roundingDifference: p2.roundingDifferencePerUnit,
      effectiveMarkupPct,
    };
  }

  const indirect = Number(markup?.indirect_pct ?? 0);
  const overhead = Number(markup?.overhead_pct ?? 0);
  const risk = Number(markup?.risk_pct ?? 0);
  const profit = Number(markup?.profit_pct ?? 0);
  const mode = markup?.margin_mode ?? "markup";

  // 1. Indirect costs
  const indirectVal = (directUnitCost * indirect) / 100;
  const s1 = directUnitCost + indirectVal;

  // 2. Overhead costs
  const overheadVal = (s1 * overhead) / 100;
  const s2 = s1 + overheadVal;

  // 3. Risk margin
  const riskVal = (s2 * risk) / 100;
  const loadedCost = s2 + riskVal;

  let unitSellingPrice = 0;
  if (mode === "margin") {
    // Selling Price = Loaded Cost / (1 - margin%)
    // margin must be strictly less than 100%
    if (profit >= 100) {
      throw new Error("هامش الربح كنسبة من سعر البيع يجب أن يكون أقل قطعيًا من 100%");
    }
    unitSellingPrice = loadedCost / (1 - profit / 100);
  } else {
    // Standard Cost-Plus: Profit added onto loaded cost
    const profitVal = (loadedCost * profit) / 100;
    unitSellingPrice = loadedCost + profitVal;
  }

  const roundedSellingPrice = roundTo(unitSellingPrice, tenderDecimals);
  const effectiveMarkupPct =
    directUnitCost > 0
      ? roundTo(((roundedSellingPrice - directUnitCost) / directUnitCost) * 100, 2)
      : 0;

  return {
    loadedUnitCost: roundTo(loadedCost, tenderDecimals),
    unitSellingPrice: roundedSellingPrice,
    rawUnitSellingPrice: roundedSellingPrice,
    roundingDifference: 0,
    effectiveMarkupPct,
  };
}

export type CanonicalPricingSource = "included" | "manual" | "analysis" | "imported" | "unpriced";

export interface BoqItemPricingInput {
  id: string;
  quantity?: number | null;
  is_group?: boolean;
  is_included_elsewhere?: boolean | null;
  manual_unit_price?: number | null;
  rate_source?: string | null;
  material_cost?: number | null;
  labor_cost?: number | null;
  equipment_cost?: number | null;
  subcontractor_cost?: number | null;
}

export interface CanonicalBoqItemPricing {
  source: CanonicalPricingSource;
  directUnitCost: number;
  rawUnitSellingPrice: number;
  approvedUnitRate: number;
  roundingDifferencePerUnit: number;
  lineDirectCost: number;
  lineAdditions: number;
  lineRoundingDifference: number;
  lineManualAdjustment: number;
  lineSellingPrice: number;
  isUnpriced: boolean;
}

/**
 * Single canonical source-of-truth pricing resolver used identically across BOQ UI,
 * original Excel writeback, standard Excel/CSV export, Financial Review, Reports, and Tender Submission.
 *
 * Priority order:
 * 1. Group parent -> 0
 * 2. Included elsewhere -> 0 ("included")
 * 3. Active manual unit price > 0 -> rounded UP via Phase 2 ROUNDUP contract ("manual")
 * 4. Analysis lines (or rate_source === 'analysis' -> 0 if last line deleted) -> Phase 2 pricing ("analysis" / "unpriced")
 * 5. Stored / imported unit cost fallback -> Phase 2 pricing ("imported" / "unpriced")
 */
export function resolveBoqItemPricing(params: {
  item: BoqItemPricingInput;
  paLines?: ResourceCostInput[];
  hasAnalysisFlag?: boolean;
  markup?: MarkupSettings;
  defaultMarkup?: MarkupSettings;
}): CanonicalBoqItemPricing {
  const { item, paLines, hasAnalysisFlag = false, markup, defaultMarkup } = params;
  const qty = Number(item.quantity ?? 0) || 0;

  if (item.is_group) {
    return {
      source: "unpriced",
      directUnitCost: 0,
      rawUnitSellingPrice: 0,
      approvedUnitRate: 0,
      roundingDifferencePerUnit: 0,
      lineDirectCost: 0,
      lineAdditions: 0,
      lineRoundingDifference: 0,
      lineManualAdjustment: 0,
      lineSellingPrice: 0,
      isUnpriced: false,
    };
  }

  if (item.is_included_elsewhere) {
    return {
      source: "included",
      directUnitCost: 0,
      rawUnitSellingPrice: 0,
      approvedUnitRate: 0,
      roundingDifferencePerUnit: 0,
      lineDirectCost: 0,
      lineAdditions: 0,
      lineRoundingDifference: 0,
      lineManualAdjustment: 0,
      lineSellingPrice: 0,
      isUnpriced: false,
    };
  }

  const hasPaLines = Boolean(paLines && paLines.length > 0);
  const isAnalysisMode = item.rate_source === "analysis" || hasAnalysisFlag || hasPaLines;
  const directUnitCost = hasPaLines
    ? computeDirectUnitCost(paLines!).directUnitCost
    : isAnalysisMode
      ? 0
      : roundTo(
        Number(item.material_cost ?? 0) +
        Number(item.labor_cost ?? 0) +
        Number(item.equipment_cost ?? 0) +
        Number(item.subcontractor_cost ?? 0),
        4,
      );

  const effectiveMarkup: MarkupSettings = {
    ...(defaultMarkup ?? {}),
    ...(markup ?? {}),
    pricing_policy: markup?.pricing_policy ?? defaultMarkup?.pricing_policy ?? "additive_v2",
    round_up_rate: markup?.round_up_rate ?? defaultMarkup?.round_up_rate ?? true,
  };

  const manualRaw = item.manual_unit_price ?? (markup as any)?.manual_unit_price ?? null;
  const hasManual = manualRaw !== null && manualRaw !== undefined && Number(manualRaw) > 0;

  if (hasManual) {
    const p2 = computePricingPhase2({
      directUnitCost,
      quantity: qty,
      markups: effectiveMarkup,
      manualSellingPrice: Number(manualRaw),
    });
    return {
      source: "manual",
      directUnitCost: p2.directUnitCost,
      rawUnitSellingPrice: p2.rawUnitSellingPrice,
      approvedUnitRate: p2.approvedUnitRate,
      roundingDifferencePerUnit: p2.roundingDifferencePerUnit,
      lineDirectCost: p2.lineDirectCost,
      lineAdditions: p2.lineAdditions,
      lineRoundingDifference: p2.lineRoundingDifference,
      lineManualAdjustment: p2.lineManualAdjustment,
      lineSellingPrice: p2.lineSellingPrice,
      isUnpriced: false,
    };
  }

  if (directUnitCost > 0) {
    const p2 = computePricingPhase2({
      directUnitCost,
      quantity: qty,
      markups: effectiveMarkup,
    });
    return {
      source: isAnalysisMode ? "analysis" : "imported",
      directUnitCost: p2.directUnitCost,
      rawUnitSellingPrice: p2.rawUnitSellingPrice,
      approvedUnitRate: p2.approvedUnitRate,
      roundingDifferencePerUnit: p2.roundingDifferencePerUnit,
      lineDirectCost: p2.lineDirectCost,
      lineAdditions: p2.lineAdditions,
      lineRoundingDifference: p2.lineRoundingDifference,
      lineManualAdjustment: p2.lineManualAdjustment,
      lineSellingPrice: p2.lineSellingPrice,
      isUnpriced: p2.approvedUnitRate <= 0,
    };
  }

  return {
    source: "unpriced",
    directUnitCost: 0,
    rawUnitSellingPrice: 0,
    approvedUnitRate: 0,
    roundingDifferencePerUnit: 0,
    lineDirectCost: 0,
    lineAdditions: 0,
    lineRoundingDifference: 0,
    lineManualAdjustment: 0,
    lineSellingPrice: 0,
    isUnpriced: true,
  };
}

/**
 * Compute line item financials for a BOQ item
 */
export function computeLineItemFinancials(params: {
  quantity: number;
  directUnitCost?: number;
  manualUnitSellingPrice?: number | null;
  materialCost?: number;
  primaryMaterialCost?: number;
  accessoryMaterialCost?: number;
  laborCost?: number;
  equipmentCost?: number;
  subcontractorCost?: number;
  markup?: MarkupSettings;
  isGroup?: boolean;
  isIncludedElsewhere?: boolean;
  tenderDecimals?: number;
  currencyDecimals?: number;
}): LineItemFinancials {
  const {
    quantity = 0,
    isGroup = false,
    isIncludedElsewhere = false,
    manualUnitSellingPrice = null,
    tenderDecimals = 2,
    currencyDecimals = 2,
  } = params;

  if (isGroup) {
    return {
      materialCost: 0,
      primaryMaterialCost: 0,
      accessoryMaterialCost: 0,
      laborCost: 0,
      equipmentCost: 0,
      subcontractorCost: 0,
      directUnitCost: 0,
      loadedUnitCost: 0,
      rawUnitSellingPrice: 0,
      unitSellingPrice: 0,
      roundingDiffPerUnit: 0,
      lineRoundingDiff: 0,
      lineAdditions: 0,
      lineManualAdjustment: 0,
      effectiveMarkupPct: 0,
      quantity: 0,
      lineDirectCost: 0,
      lineSellingPrice: 0,
      isGroup: true,
      isManualPrice: false,
      isIncludedElsewhere: false,
      isUnpriced: false,
    };
  }

  if (isIncludedElsewhere) {
    return {
      materialCost: 0,
      primaryMaterialCost: 0,
      accessoryMaterialCost: 0,
      laborCost: 0,
      equipmentCost: 0,
      subcontractorCost: 0,
      directUnitCost: 0,
      loadedUnitCost: 0,
      rawUnitSellingPrice: 0,
      unitSellingPrice: 0,
      roundingDiffPerUnit: 0,
      lineRoundingDiff: 0,
      lineAdditions: 0,
      lineManualAdjustment: 0,
      effectiveMarkupPct: 0,
      quantity,
      lineDirectCost: 0,
      lineSellingPrice: 0,
      isGroup: false,
      isManualPrice: false,
      isIncludedElsewhere: true,
      isUnpriced: false,
    };
  }

  const isManualPrice =
    manualUnitSellingPrice !== null &&
    manualUnitSellingPrice !== undefined &&
    manualUnitSellingPrice > 0;

  let directUnitCost = params.directUnitCost ?? 0;
  if (!directUnitCost) {
    directUnitCost =
      (params.materialCost ?? 0) +
      (params.laborCost ?? 0) +
      (params.equipmentCost ?? 0) +
      (params.subcontractorCost ?? 0);
  }

  let unitSellingPrice = 0;
  let rawUnitSellingPrice = directUnitCost;
  let loadedUnitCost = directUnitCost;
  let effectiveMarkupPct = 0;
  let roundingDiffPerUnit = 0;
  let lineAdditions = 0;
  let lineManualAdjustment = 0;

  if (params.markup?.round_up_rate || params.markup?.pricing_policy === "additive_v2") {
    const p2 = computePricingPhase2({
      directUnitCost,
      quantity,
      markups: params.markup,
      manualSellingPrice: isManualPrice ? manualUnitSellingPrice : null,
    });
    unitSellingPrice = p2.approvedUnitRate;
    rawUnitSellingPrice = p2.rawUnitSellingPrice;
    loadedUnitCost = p2.rawUnitSellingPrice;
    roundingDiffPerUnit = p2.roundingDifferencePerUnit;
    lineAdditions = p2.lineAdditions;
    lineManualAdjustment = p2.lineManualAdjustment;
    effectiveMarkupPct = directUnitCost > 0 ? roundTo(((unitSellingPrice - directUnitCost) / directUnitCost) * 100, 2) : 0;
  } else if (isManualPrice) {
    unitSellingPrice = roundTo(manualUnitSellingPrice!, tenderDecimals);
    rawUnitSellingPrice = unitSellingPrice;
    roundingDiffPerUnit = 0;
    lineManualAdjustment = roundTo(quantity * (unitSellingPrice - directUnitCost), currencyDecimals);
    effectiveMarkupPct =
      directUnitCost > 0
        ? roundTo(((unitSellingPrice - directUnitCost) / directUnitCost) * 100, 2)
        : 0;
  } else {
    const calc = computeUnitSellingPrice(directUnitCost, params.markup, tenderDecimals);
    unitSellingPrice = calc.unitSellingPrice;
    rawUnitSellingPrice = calc.rawUnitSellingPrice ?? unitSellingPrice;
    loadedUnitCost = calc.loadedUnitCost;
    roundingDiffPerUnit = calc.roundingDifference ?? 0;
    effectiveMarkupPct = calc.effectiveMarkupPct;
    lineAdditions = roundTo(quantity * (rawUnitSellingPrice - directUnitCost), currencyDecimals);
  }

  const isUnpriced = directUnitCost <= 0 && unitSellingPrice <= 0;
  const lineDirectCost = roundTo(quantity * directUnitCost, currencyDecimals);
  const lineSellingPrice = roundTo(quantity * unitSellingPrice, currencyDecimals);
  const lineRoundingDiff = roundTo(quantity * roundingDiffPerUnit, currencyDecimals);

  return {
    materialCost: params.materialCost ?? 0,
    primaryMaterialCost: params.primaryMaterialCost ?? params.materialCost ?? 0,
    accessoryMaterialCost: params.accessoryMaterialCost ?? 0,
    laborCost: params.laborCost ?? 0,
    equipmentCost: params.equipmentCost ?? 0,
    subcontractorCost: params.subcontractorCost ?? 0,
    directUnitCost: roundTo(directUnitCost, tenderDecimals),
    loadedUnitCost: roundTo(loadedUnitCost, tenderDecimals),
    rawUnitSellingPrice: roundTo(rawUnitSellingPrice, tenderDecimals),
    unitSellingPrice: roundTo(unitSellingPrice, tenderDecimals),
    roundingDiffPerUnit: roundTo(roundingDiffPerUnit, 4),
    lineRoundingDiff,
    lineAdditions,
    lineManualAdjustment,
    effectiveMarkupPct,
    quantity,
    lineDirectCost,
    lineSellingPrice,
    isGroup: false,
    isManualPrice,
    isIncludedElsewhere: false,
    isUnpriced,
  };
}

/**
 * Compute the comprehensive project-level financial summary
 */
export function computeProjectFinancials(params: {
  boqItems: Array<{
    id: string;
    item_no: string;
    description_ar: string;
    quantity: number | null;
    is_group: boolean;
    material_cost?: number | null;
    labor_cost?: number | null;
    equipment_cost?: number | null;
    subcontractor_cost?: number | null;
    manual_unit_price?: number | null;
    is_included_elsewhere?: boolean | null;
  }>;
  paItemsByItemId?: Map<string, ResourceCostInput[]>;
  markupsByItemId?: Map<string, MarkupSettings>;
  defaultMarkup?: MarkupSettings;
  vatRate?: number; // e.g. 15 for 15%
  tenderDecimals?: number;
  currencyDecimals?: number;
}): ProjectFinancialSummary {
  const {
    boqItems,
    paItemsByItemId,
    markupsByItemId = new Map(),
    defaultMarkup,
    vatRate = 15,
    tenderDecimals = 2,
    currencyDecimals = 2,
  } = params;

  let materialTotal = 0;
  let laborTotal = 0;
  let equipmentTotal = 0;
  let subcontractorTotal = 0;
  let totalDirectCost = 0;
  let indirectTotal = 0;
  let overheadTotal = 0;
  let riskTotal = 0;
  let profitTotal = 0;
  let totalAdditions = 0;
  let totalRoundingDifference = 0;
  let totalManualAdjustment = 0;
  let netSellingPrice = 0;

  const missingPriceItems: Array<{ id: string; item_no: string; description_ar: string }> = [];
  let totalItemsCount = 0;
  let pricedItemsCount = 0;
  let unpricedItemsCount = 0;

  for (const item of boqItems) {
    if (item.is_group) continue; // Skip group parents in totals

    totalItemsCount++;
    const qty = Number(item.quantity) || 0;
    const markup = markupsByItemId.get(item.id) ?? defaultMarkup;
    const paList = paItemsByItemId?.get(item.id);
    const hasPa = Boolean(paList && paList.length > 0);
    const isAnalysisEmpty = (item as any).rate_source === "analysis" && !hasPa;
    const paDirect = hasPa ? computeDirectUnitCost(paList!) : null;

    const line = computeLineItemFinancials({
      quantity: qty,
      materialCost: paDirect ? paDirect.materialCost : isAnalysisEmpty ? 0 : Number(item.material_cost) || 0,
      ...(paDirect
        ? {
          primaryMaterialCost: paDirect.primaryMaterialCost,
          accessoryMaterialCost: paDirect.accessoryMaterialCost,
          directUnitCost: paDirect.directUnitCost,
        }
        : isAnalysisEmpty
          ? { directUnitCost: 0 }
          : {}),
      laborCost: paDirect ? paDirect.laborCost : isAnalysisEmpty ? 0 : Number(item.labor_cost) || 0,
      equipmentCost: paDirect ? paDirect.equipmentCost : isAnalysisEmpty ? 0 : Number(item.equipment_cost) || 0,
      subcontractorCost: paDirect ? paDirect.subcontractorCost : isAnalysisEmpty ? 0 : Number(item.subcontractor_cost) || 0,
      manualUnitSellingPrice: item.manual_unit_price ?? (markup as any)?.manual_unit_price,
      isIncludedElsewhere: !!item.is_included_elsewhere,
      markup,
      tenderDecimals,
      currencyDecimals,
    });

    if (line.isUnpriced) {
      unpricedItemsCount++;
      missingPriceItems.push({
        id: item.id,
        item_no: item.item_no || "—",
        description_ar: item.description_ar || "—",
      });
    } else {
      pricedItemsCount++;
    }

    materialTotal += roundTo(qty * line.materialCost, currencyDecimals);
    laborTotal += roundTo(qty * line.laborCost, currencyDecimals);
    equipmentTotal += roundTo(qty * line.equipmentCost, currencyDecimals);
    subcontractorTotal += roundTo(qty * line.subcontractorCost, currencyDecimals);

    // Track loadings breakdown
    if (!line.isGroup && !line.isIncludedElsewhere && line.directUnitCost > 0) {
      if (markup?.custom_factor !== undefined && markup.custom_factor > 0) {
        profitTotal += roundTo(line.lineSellingPrice - line.lineDirectCost, currencyDecimals);
        totalAdditions += roundTo(line.lineSellingPrice - line.lineDirectCost, currencyDecimals);
      } else {
        const directU = line.directUnitCost;
        if (markup?.pricing_policy === "additive_v2" || markup?.round_up_rate) {
          const indVal = (directU * Number(markup?.indirect_pct ?? 0)) / 100;
          const ovVal = (directU * Number(markup?.overhead_pct ?? 0)) / 100;
          const rskVal = (directU * Number(markup?.risk_pct ?? 0)) / 100;
          const prfVal = (directU * Number(markup?.profit_pct ?? 0)) / 100;

          indirectTotal += roundTo(qty * indVal, currencyDecimals);
          overheadTotal += roundTo(qty * ovVal, currencyDecimals);
          riskTotal += roundTo(qty * rskVal, currencyDecimals);
          profitTotal += roundTo(qty * prfVal, currencyDecimals);

          totalAdditions += roundTo(qty * (indVal + ovVal + rskVal + prfVal), currencyDecimals);
          totalRoundingDifference += line.lineRoundingDiff;
          totalManualAdjustment += line.lineManualAdjustment;
        } else {
          const indVal = (directU * Number(markup?.indirect_pct ?? 0)) / 100;
          const s1 = directU + indVal;
          const ovVal = (s1 * Number(markup?.overhead_pct ?? 0)) / 100;
          const s2 = s1 + ovVal;
          const rskVal = (s2 * Number(markup?.risk_pct ?? 0)) / 100;
          const loadedU = s2 + rskVal;
          const profitU = line.unitSellingPrice - loadedU;

          indirectTotal += roundTo(qty * indVal, currencyDecimals);
          overheadTotal += roundTo(qty * ovVal, currencyDecimals);
          riskTotal += roundTo(qty * rskVal, currencyDecimals);
          profitTotal += roundTo(qty * profitU, currencyDecimals);
          totalAdditions += roundTo(line.lineSellingPrice - line.lineDirectCost, currencyDecimals);
        }
      }
    }

    totalDirectCost += line.lineDirectCost;
    netSellingPrice += line.lineSellingPrice;
  }

  totalDirectCost = roundTo(totalDirectCost, currencyDecimals);
  indirectTotal = roundTo(indirectTotal, currencyDecimals);
  overheadTotal = roundTo(overheadTotal, currencyDecimals);
  riskTotal = roundTo(riskTotal, currencyDecimals);
  profitTotal = roundTo(profitTotal, currencyDecimals);
  totalAdditions = roundTo(totalAdditions, currencyDecimals);
  totalRoundingDifference = roundTo(totalRoundingDifference, currencyDecimals);
  totalManualAdjustment = roundTo(totalManualAdjustment, currencyDecimals);
  netSellingPrice = roundTo(netSellingPrice, currencyDecimals);

  const totalMarkupAmount = roundTo(netSellingPrice - totalDirectCost, currencyDecimals);
  const totalMarkupPercentage =
    totalDirectCost > 0 ? roundTo((totalMarkupAmount / totalDirectCost) * 100, 2) : 0;

  const taxableAmount = netSellingPrice;
  const vatAmount = roundTo((taxableAmount * (vatRate || 0)) / 100, currencyDecimals);
  const grandTotalWithVat = roundTo(taxableAmount + vatAmount, currencyDecimals);

  const canIssueTender = unpricedItemsCount === 0 && totalItemsCount > 0;

  return {
    materialTotal: roundTo(materialTotal, currencyDecimals),
    laborTotal: roundTo(laborTotal, currencyDecimals),
    equipmentTotal: roundTo(equipmentTotal, currencyDecimals),
    subcontractorTotal: roundTo(subcontractorTotal, currencyDecimals),
    totalDirectCost,
    indirectTotal,
    overheadTotal,
    riskTotal,
    profitTotal,
    totalAdditions,
    totalRoundingDifference,
    totalManualAdjustment,
    netSellingPrice,
    totalMarkupAmount,
    totalMarkupPercentage,
    taxableAmount,
    vatRate,
    vatAmount,
    grandTotalWithVat,
    totalItemsCount,
    pricedItemsCount,
    unpricedItemsCount,
    missingPriceItems,
    canIssueTender,
  };
}

/** Canonical Pricing Policy Metadata persisted on Estimate Versions & Submissions (§2) */
export const CANONICAL_PRICING_POLICY = {
  policyCode: "additive_v2" as const,
  roundingPolicy: "roundup_integer_sar" as const,
  directCostDecimals: 4,
  currencyDecimals: 2,
  vatDefaultPct: 15,
};

export interface CanonicalReferenceCaseResult {
  caseKey: string;
  label_ar: string;
  pricing: CanonicalBoqItemPricing;
}

/**
 * Chief Estimator Calibration Suite (§2 & Ordering Matrix):
 * Produces deterministic reference evaluations covering lump-sum, fractional quantity,
 * manual selling override (direct 4, manual 6.25, qty 2.5 -> direct 10.00, rate 7, sell 17.50),
 * included-elsewhere zero, last-resource deleted (unpriced), steel ton->kg conversion,
 * and concrete with pump included. Identical math runs in SQL `submit_tender_version` and Excel verifier.
 */
export function evaluateCanonicalReferenceCases(): CanonicalReferenceCaseResult[] {
  const mk10: MarkupSettings = {
    indirect_pct: 10,
    pricing_policy: "additive_v2",
    round_up_rate: true,
  };

  return [
    {
      caseKey: "lump_sum",
      label_ar: "بند مقطوع (LS)",
      pricing: resolveBoqItemPricing({
        item: { id: "ref-ls", quantity: 1, rate_source: "analysis" },
        paLines: [{ resource_type: "subcontractor", quantity: 1, unit_price: 25000 }],
        markup: { indirect_pct: 5, profit_pct: 10, pricing_policy: "additive_v2", round_up_rate: true },
      }),
    },
    {
      caseKey: "manual_fractional",
      label_ar: "سعر يدوي وكمية كسرية (4 -> يدوي 6.25 × 2.5 = 17.50)",
      pricing: resolveBoqItemPricing({
        item: { id: "ref-man", quantity: 2.5, manual_unit_price: 6.25, rate_source: "analysis" },
        paLines: [{ resource_type: "material", quantity: 1, unit_price: 4 }],
        markup: mk10,
      }),
    },
    {
      caseKey: "included_elsewhere",
      label_ar: "بند مشمول في غيره",
      pricing: resolveBoqItemPricing({
        item: { id: "ref-inc", quantity: 50, is_included_elsewhere: true, manual_unit_price: 99 },
        markup: mk10,
      }),
    },
    {
      caseKey: "deleted_last_resource",
      label_ar: "حذف آخر مورد من التحليل (يجب أن يعود 0 غير مسعّر)",
      pricing: resolveBoqItemPricing({
        item: {
          id: "ref-del",
          quantity: 10,
          rate_source: "analysis",
          material_cost: 500,
        },
        paLines: [],
        hasAnalysisFlag: true,
        markup: mk10,
      }),
    },
    {
      caseKey: "steel_ton_to_kg",
      label_ar: "حديد توريد بالطن واستهلاك بالكيلوجرام + هالك 5%",
      pricing: resolveBoqItemPricing({
        item: { id: "ref-steel", quantity: 120, rate_source: "analysis" },
        paLines: [
          // 120 kg/m3 consumption sourced from 2,850 SAR/ton -> 2.85 SAR/kg with 5% waste
          { resource_type: "material", quantity: 120, waste_pct: 5, unit_price: 2850 / 1000 },
        ],
        markup: mk10,
      }),
    },
    {
      caseKey: "concrete_with_pump",
      label_ar: "خرسانة جاهزة شامل الضخ (بلا ازدواج)",
      pricing: resolveBoqItemPricing({
        item: { id: "ref-conc", quantity: 800, rate_source: "analysis" },
        paLines: [
          { resource_type: "material", quantity: 1.03, unit_price: 260 },
          { resource_type: "labor", quantity: 1, productivity: 40, unit_price: 600 },
        ],
        markup: mk10,
      }),
    },
  ];
}

const REUSABLE_MATERIAL_PATTERN =
  /شدات|شدة|أبلكاش|ابلكاش|خشب|قوالب|قالب|فرم|سقالات|سقالة|تدعيم|جكات|بروبس|formwork|plywood|timber|shuttering|scaffolding|mold|mould|prop|strut/i;

/**
 * Returns true only for materials that can be reused across multiple pours/cycles
 * (e.g., plywood formwork, timber, steel formwork, plastic molds, scaffolding).
 * Non-reusable items (concrete, rebar, water, labor, equipment, subcontractor, QC) stay locked at 1.
 */
export function isReusableMaterialResource(params: {
  resource_type?: string | null;
  description_ar?: string | null;
  description_en?: string | null;
  reuse_cycles?: number | null;
}): boolean {
  if (params.resource_type !== "material") return false;
  if (Number(params.reuse_cycles ?? 1) > 1) return true;
  const text = `${params.description_ar ?? ""} ${params.description_en ?? ""}`;
  return REUSABLE_MATERIAL_PATTERN.test(text);
}

export interface FinancialContractMetrics {
  directCost: number;
  indirectCost: number;
  overhead: number;
  riskAllowance: number;
  totalEstimatedCost: number;
  sellingPrice: number;
  estimatedProfit: number;
  profitMarginPct: number;
  markupOnCostPct: number;
  vatAmount: number;
  grandTotalWithVat: number;
  roundingDifference: number;
  manualAdjustment: number;
}

/**
 * Canonical Financial Calculation Contract (TAQDIRI_PRODUCT_ROADMAP_AR §2).
 * Preserves zero and negative profit, separates Margin on Selling Price vs Markup on Cost,
 * and guards against division by zero.
 */
export function computeFinancialContractMetrics(
  summary: ProjectFinancialSummary,
  currencyDecimals = 2,
): FinancialContractMetrics {
  const directCost = roundTo(summary.totalDirectCost, currencyDecimals);
  const indirectCost = roundTo(summary.indirectTotal, currencyDecimals);
  const overhead = roundTo(summary.overheadTotal, currencyDecimals);
  const riskAllowance = roundTo(summary.riskTotal, currencyDecimals);
  const totalEstimatedCost = roundTo(
    directCost + indirectCost + overhead + riskAllowance,
    currencyDecimals,
  );
  const sellingPrice = roundTo(summary.netSellingPrice, currencyDecimals);
  const estimatedProfit = roundTo(sellingPrice - totalEstimatedCost, currencyDecimals);
  const profitMarginPct =
    sellingPrice > 0 ? roundTo((estimatedProfit / sellingPrice) * 100, 2) : 0;
  const markupOnCostPct =
    totalEstimatedCost > 0 ? roundTo((estimatedProfit / totalEstimatedCost) * 100, 2) : 0;

  return {
    directCost,
    indirectCost,
    overhead,
    riskAllowance,
    totalEstimatedCost,
    sellingPrice,
    estimatedProfit,
    profitMarginPct,
    markupOnCostPct,
    vatAmount: roundTo(summary.vatAmount, currencyDecimals),
    grandTotalWithVat: roundTo(summary.grandTotalWithVat, currencyDecimals),
    roundingDifference: roundTo(summary.totalRoundingDifference, currencyDecimals),
    manualAdjustment: roundTo(summary.totalManualAdjustment, currencyDecimals),
  };
}
