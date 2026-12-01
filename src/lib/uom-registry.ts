export type UomDimension =
  | "length"
  | "area"
  | "volume"
  | "weight"
  | "count"
  | "time"
  | "crew"
  | "package"
  | "compound"
  | "lump_sum";

export interface UomDefinition {
  id: string;
  code: string;
  dimension: UomDimension;
  nameAr: string;
  nameEn: string;
  symbolAr: string;
  symbolEn: string;
  /** Factor to canonical base unit within the same dimension (e.g. mm -> m = 0.001, ton -> kg = 1000). */
  toBaseFactor: number;
  synonyms: string[];
  isCustom?: boolean;
}

const CUSTOM_UOM_STORAGE_KEY = "taqdiri:custom_uoms:v1";

export const STANDARD_UOMS: UomDefinition[] = [
  // Length (base: m)
  { id: "uom-m", code: "m", dimension: "length", nameAr: "متر طولي", nameEn: "Linear Meter", symbolAr: "م", symbolEn: "m", toBaseFactor: 1, synonyms: ["متر", "م.ط", "م", "lm", "m", "meter", "metre"] },
  { id: "uom-cm", code: "cm", dimension: "length", nameAr: "سنتيمتر", nameEn: "Centimeter", symbolAr: "سم", symbolEn: "cm", toBaseFactor: 0.01, synonyms: ["سم", "cm", "centimeter"] },
  { id: "uom-mm", code: "mm", dimension: "length", nameAr: "ملليمتر", nameEn: "Millimeter", symbolAr: "مم", symbolEn: "mm", toBaseFactor: 0.001, synonyms: ["مم", "mm", "millimeter"] },

  // Area (base: m2)
  { id: "uom-m2", code: "m2", dimension: "area", nameAr: "متر مربع", nameEn: "Square Meter", symbolAr: "م²", symbolEn: "m²", toBaseFactor: 1, synonyms: ["م2", "م²", "متر مربع", "متر مسطح", "م2 مسطح", "m2", "m²", "sqm"] },

  // Volume (base: m3)
  { id: "uom-m3", code: "m3", dimension: "volume", nameAr: "متر مكعب", nameEn: "Cubic Meter", symbolAr: "م³", symbolEn: "m³", toBaseFactor: 1, synonyms: ["م3", "م³", "متر مكعب", "m3", "m³", "cum", "cbm"] },
  { id: "uom-liter", code: "L", dimension: "volume", nameAr: "لتر", nameEn: "Liter", symbolAr: "لتر", symbolEn: "L", toBaseFactor: 0.001, synonyms: ["لتر", "l", "ltr", "liter"] },

  // Weight (base: kg)
  { id: "uom-kg", code: "kg", dimension: "weight", nameAr: "كيلوجرام", nameEn: "Kilogram", symbolAr: "كجم", symbolEn: "kg", toBaseFactor: 1, synonyms: ["كجم", "كغ", "كيلو", "كيلوجرام", "kg", "kgs"] },
  { id: "uom-ton", code: "ton", dimension: "weight", nameAr: "طن", nameEn: "Metric Ton", symbolAr: "طن", symbolEn: "ton", toBaseFactor: 1000, synonyms: ["طن", "ton", "tons", "t", "mt"] },

  // Count (base: pc)
  { id: "uom-no", code: "No", dimension: "count", nameAr: "عدد", nameEn: "Number / Each", symbolAr: "عدد", symbolEn: "No", toBaseFactor: 1, synonyms: ["عدد", "قطعة", "حبة", "no", "nos", "ea", "each", "pc", "pcs", "وحدة"] },
  { id: "uom-sheet", code: "sheet", dimension: "count", nameAr: "لوح", nameEn: "Sheet / Panel", symbolAr: "لوح", symbolEn: "sheet", toBaseFactor: 1, synonyms: ["لوح", "ألواح", "sheet", "panel"] },

  // Time (base: hr)
  { id: "uom-hr", code: "hr", dimension: "time", nameAr: "ساعة", nameEn: "Hour", symbolAr: "ساعة", symbolEn: "hr", toBaseFactor: 1, synonyms: ["ساعة", "hr", "hrs", "hour"] },
  { id: "uom-day", code: "day", dimension: "time", nameAr: "يومية", nameEn: "Day", symbolAr: "يومية", symbolEn: "day", toBaseFactor: 8, synonyms: ["يوم", "يومية", "day", "md"] },
  { id: "uom-month", code: "month", dimension: "time", nameAr: "شهر", nameEn: "Month", symbolAr: "شهر", symbolEn: "month", toBaseFactor: 208, synonyms: ["شهر", "month", "mo"] },

  // Crew
  { id: "uom-crew-day", code: "crew-day", dimension: "crew", nameAr: "طاقم / يوم", nameEn: "Crew-Day", symbolAr: "طاقم/يوم", symbolEn: "crew-day", toBaseFactor: 1, synonyms: ["طاقم", "فرقة", "crew", "crew-day"] },

  // Package
  { id: "uom-bag", code: "bag", dimension: "package", nameAr: "كيس / شيكارة", nameEn: "Bag", symbolAr: "كيس", symbolEn: "bag", toBaseFactor: 1, synonyms: ["كيس", "شيكارة", "bag", "sack"] },
  { id: "uom-roll", code: "roll", dimension: "package", nameAr: "لفة / رول", nameEn: "Roll", symbolAr: "لفة", symbolEn: "roll", toBaseFactor: 1, synonyms: ["لفة", "رول", "roll"] },
  { id: "uom-drum", code: "drum", dimension: "package", nameAr: "برميل", nameEn: "Drum", symbolAr: "برميل", symbolEn: "drum", toBaseFactor: 1, synonyms: ["برميل", "drum", "barrel"] },

  // Compound
  { id: "uom-kg-m3", code: "kg/m3", dimension: "compound", nameAr: "كجم / م³", nameEn: "kg / m³", symbolAr: "كجم/م³", symbolEn: "kg/m³", toBaseFactor: 1, synonyms: ["كجم/م3", "kg/m3", "kg/m³"] },
  { id: "uom-m2-m3", code: "m2/m3", dimension: "compound", nameAr: "م² / م³", nameEn: "m² / m³", symbolAr: "م²/م³", symbolEn: "m²/m³", toBaseFactor: 1, synonyms: ["م2/م3", "m2/m3", "m²/m³"] },

  // Lump sum
  { id: "uom-ls", code: "LS", dimension: "lump_sum", nameAr: "مقطوعية", nameEn: "Lump Sum", symbolAr: "مقطوعية", symbolEn: "LS", toBaseFactor: 1, synonyms: ["مقطوعية", "مقطوع", "ls", "lump sum", "l.s"] },
];

export function getAllUoms(): UomDefinition[] {
  let custom: UomDefinition[] = [];
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(CUSTOM_UOM_STORAGE_KEY);
      if (raw) custom = JSON.parse(raw) as UomDefinition[];
    } catch {
      custom = [];
    }
  }
  return [...STANDARD_UOMS, ...custom];
}

export function registerCustomProjectUom(input: {
  code: string;
  nameAr: string;
  nameEn?: string;
  dimension?: UomDimension;
}): UomDefinition {
  const cleanCode = input.code.trim();
  const def: UomDefinition = {
    id: `uom-custom-${cleanCode.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
    code: cleanCode,
    dimension: input.dimension ?? "count",
    nameAr: input.nameAr.trim() || cleanCode,
    nameEn: (input.nameEn ?? input.nameAr).trim() || cleanCode,
    symbolAr: cleanCode,
    symbolEn: cleanCode,
    toBaseFactor: 1,
    synonyms: [cleanCode.toLowerCase(), input.nameAr.trim().toLowerCase()],
    isCustom: true,
  };
  if (typeof window !== "undefined") {
    try {
      const existing = JSON.parse(localStorage.getItem(CUSTOM_UOM_STORAGE_KEY) ?? "[]") as UomDefinition[];
      const next = [...existing.filter((u) => u.code !== def.code), def];
      localStorage.setItem(CUSTOM_UOM_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return def;
}

function normUomText(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .replace(/³|٣/g, "3")
    .replace(/²|٢/g, "2")
    .replace(/\s+/g, " ");
}

export function resolveCanonicalUom(input: string | null | undefined): UomDefinition | null {
  if (!input || !input.trim()) return null;
  const q = normUomText(input);
  const all = getAllUoms();
  return (
    all.find(
      (u) =>
        normUomText(u.code) === q ||
        normUomText(u.symbolAr) === q ||
        normUomText(u.symbolEn) === q ||
        normUomText(u.nameAr) === q ||
        normUomText(u.nameEn) === q ||
        u.synonyms.some((s) => normUomText(s) === q),
    ) ?? null
  );
}

export function searchUoms(query: string): UomDefinition[] {
  const q = normUomText(query);
  const all = getAllUoms();
  if (!q) return all;
  return all.filter(
    (u) =>
      normUomText(u.code).includes(q) ||
      normUomText(u.nameAr).includes(q) ||
      normUomText(u.nameEn).includes(q) ||
      normUomText(u.symbolAr).includes(q) ||
      u.synonyms.some((s) => normUomText(s).includes(q)),
  );
}

/**
 * Computes unit-change conversion preview between two UOMs.
 * When dimensions match (e.g. ton <-> kg, m <-> cm), converts qty and unitPrice automatically so cost stays invariant!
 * When converting a package (e.g. bag -> kg), accepts explicit packWeightKg.
 */
export function previewUomConversion(params: {
  fromUom: string;
  toUom: string;
  quantity: number;
  unitPrice: number;
  packWeight?: number;
}): {
  compatible: boolean;
  requiresPackWeight: boolean;
  conversionFactor: number;
  newQuantity: number;
  newUnitPrice: number;
  costBefore: number;
  costAfter: number;
} {
  const fromDef = resolveCanonicalUom(params.fromUom);
  const toDef = resolveCanonicalUom(params.toUom);
  const costBefore = params.quantity * params.unitPrice;

  if (fromDef && toDef && fromDef.dimension === toDef.dimension && fromDef.toBaseFactor > 0 && toDef.toBaseFactor > 0) {
    // Example: 1 ton -> kg: factor = 1000 / 1 = 1000; newQty = 1 * 1000 = 1000 kg; newPrice = price / 1000
    const conversionFactor = fromDef.toBaseFactor / toDef.toBaseFactor;
    const newQuantity = params.quantity * conversionFactor;
    const newUnitPrice = conversionFactor > 0 ? params.unitPrice / conversionFactor : params.unitPrice;
    return {
      compatible: true,
      requiresPackWeight: false,
      conversionFactor,
      newQuantity,
      newUnitPrice,
      costBefore,
      costAfter: newQuantity * newUnitPrice,
    };
  }

  if (
    ((fromDef?.dimension === "package" && toDef?.dimension === "weight") ||
      (fromDef?.dimension === "weight" && toDef?.dimension === "package")) &&
    params.packWeight &&
    params.packWeight > 0
  ) {
    const conversionFactor = fromDef?.dimension === "package" ? params.packWeight : 1 / params.packWeight;
    const newQuantity = params.quantity * conversionFactor;
    const newUnitPrice = params.unitPrice / conversionFactor;
    return {
      compatible: true,
      requiresPackWeight: true,
      conversionFactor,
      newQuantity,
      newUnitPrice,
      costBefore,
      costAfter: newQuantity * newUnitPrice,
    };
  }

  return {
    compatible: false,
    requiresPackWeight: fromDef?.dimension === "package" || toDef?.dimension === "package",
    conversionFactor: 1,
    newQuantity: params.quantity,
    newUnitPrice: params.unitPrice,
    costBefore,
    costAfter: costBefore,
  };
}
