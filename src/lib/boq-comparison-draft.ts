import {
  computeDirectUnitCost,
  computePricingPhase2,
  roundTo,
  type MarkupSettings,
  type ResourceCostInput,
} from "./estimation-calc";

export type ComparisonDraftRow = ResourceCostInput & {
  resourceLineId?: string | undefined;
  quoteLineId?: string | null | undefined;
  quoteVersion?: string | null | undefined;
  currency?: string | undefined;
  priceSourceKind?: "supplier_quote" | "template_default" | "manual" | "missing" | undefined;
  manualPriceReason?: string | undefined;
  requiresManualSourceSelection?: boolean | undefined;
  description_ar: string;
  unit: string;
  notes?: string;
};

export interface ComparisonDraft {
  rows: ComparisonDraftRow[];
  boqUpdatedAt: string;
  analysisRevision: number;
  scopeNote: string;
  templateVersionId?: string | null | undefined;
}

export interface LegacyPriceSourceRef {
  resourceLineId?: string | undefined;
  quoteLineId?: string | null | undefined;
  quoteVersion?: string | null | undefined;
  currency?: string | undefined;
  unit?: string | undefined;
  resourceName: string;
  supplierName: string | null;
  unitPrice: number | null;
  sourceKind: "supplier_quote" | "template_default" | "missing";
}

export const comparisonResourceTypes = [
  "material",
  "equipment",
  "labor",
  "subcontractor",
  "quality_control",
] as const;

export const comparisonRowCost = (row: ComparisonDraftRow) =>
  computeDirectUnitCost([row]).directUnitCost;

export function priceComparisonDraft(
  rows: ComparisonDraftRow[],
  quantity: number,
  markups: MarkupSettings,
) {
  return computePricingPhase2({
    directUnitCost: computeDirectUnitCost(rows).directUnitCost,
    quantity,
    markups,
  });
}

export function computeDraftLineDelta(params: {
  rows: ComparisonDraftRow[];
  ownerQuantity: number;
  markups: MarkupSettings;
  existingUnitRate: number | null;
}) {
  const pricing = priceComparisonDraft(params.rows, params.ownerQuantity, params.markups);
  const currentRate = params.existingUnitRate ?? 0;
  const proposedRate = pricing.approvedUnitRate;
  const unitRateDelta = roundTo(proposedRate - currentRate, 2);
  const lineValueDelta = roundTo(unitRateDelta * params.ownerQuantity, 2);
  return {
    ...pricing,
    currentRate,
    proposedRate,
    unitRateDelta,
    lineValueDelta,
  };
}

/**
 * Binds template items to price sources using stable `resourceLineId` first.
 * For legacy records without `resourceLineId`, falls back to `(resourceName, unit)`
 * ONLY when there is a unique match; duplicate same-name sources are flagged with
 * `requiresManualSourceSelection = true` and `unit_price = 0` so the engineer chooses explicitly.
 */
export function bindTemplateRowsToPriceSources(params: {
  templateItems: Array<{
    id?: string;
    description_ar: string;
    unit: string;
    resource_type: ResourceCostInput["resource_type"];
    material_category?: "primary" | "accessory";
    waste_pct?: number;
    quantity: number;
  }>;
  priceSources: LegacyPriceSourceRef[];
  conversionFactor?: number;
}): ComparisonDraftRow[] {
  const factor = params.conversionFactor && params.conversionFactor > 0 ? params.conversionFactor : 1;

  return params.templateItems.map((row) => {
    const byId = row.id
      ? params.priceSources.find((src) => src.resourceLineId && src.resourceLineId === row.id)
      : undefined;

    if (byId) {
      return {
        resourceLineId: row.id,
        quoteLineId: byId.quoteLineId ?? null,
        quoteVersion: byId.quoteVersion ?? null,
        currency: byId.currency ?? "SAR",
        priceSourceKind: byId.unitPrice && byId.unitPrice > 0 ? byId.sourceKind : "missing",
        requiresManualSourceSelection: false,
        description_ar: row.description_ar,
        unit: row.unit,
        resource_type: row.resource_type,
        material_category: row.material_category ?? "primary",
        waste_pct: row.waste_pct ?? 0,
        quantity: row.quantity / factor,
        unit_price: byId.unitPrice ?? 0,
      };
    }

    // Legacy fallback: match by (name + unit) ONLY if unique
    const nameKey = row.description_ar.trim();
    const unitKey = row.unit.trim();
    const sameNameAndUnit = params.priceSources.filter(
      (src) =>
        src.resourceName.trim() === nameKey &&
        (!src.unit || src.unit.trim() === unitKey),
    );

    if (sameNameAndUnit.length === 1) {
      const unique = sameNameAndUnit[0]!;
      return {
        resourceLineId: row.id,
        quoteLineId: unique.quoteLineId ?? null,
        quoteVersion: unique.quoteVersion ?? null,
        currency: unique.currency ?? "SAR",
        priceSourceKind: unique.unitPrice && unique.unitPrice > 0 ? unique.sourceKind : "missing",
        requiresManualSourceSelection: false,
        description_ar: row.description_ar,
        unit: row.unit,
        resource_type: row.resource_type,
        material_category: row.material_category ?? "primary",
        waste_pct: row.waste_pct ?? 0,
        quantity: row.quantity / factor,
        unit_price: unique.unitPrice ?? 0,
      };
    }

    // Duplicate or missing source -> leave unbound and require explicit engineer selection
    return {
      resourceLineId: row.id,
      quoteLineId: null,
      quoteVersion: null,
      currency: "SAR",
      priceSourceKind: "missing",
      requiresManualSourceSelection: sameNameAndUnit.length > 1,
      description_ar: row.description_ar,
      unit: row.unit,
      resource_type: row.resource_type,
      material_category: row.material_category ?? "primary",
      waste_pct: row.waste_pct ?? 0,
      quantity: row.quantity / factor,
      unit_price: 0,
    };
  });
}

export function validComparisonRows(rows: ComparisonDraftRow[]) {
  return (
    rows.length > 0 &&
    rows.every(
      (row) =>
        comparisonResourceTypes.includes(row.resource_type) &&
        row.description_ar.trim() &&
        row.unit.trim() &&
        !row.requiresManualSourceSelection &&
        Number.isFinite(row.quantity) &&
        row.quantity > 0 &&
        Number.isFinite(row.unit_price) &&
        row.unit_price > 0 &&
        Number.isFinite(row.waste_pct ?? 0) &&
        (row.waste_pct ?? 0) >= 0 &&
        (row.resource_type === "material" || !row.waste_pct),
    )
  );
}
