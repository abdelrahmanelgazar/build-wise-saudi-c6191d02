import {
  computeDirectUnitCost,
  computePricingPhase2,
  type MarkupSettings,
  type ResourceCostInput,
} from "./estimation-calc";

export type ComparisonDraftRow = ResourceCostInput & {
  description_ar: string;
  unit: string;
  notes?: string;
};

export interface ComparisonDraft {
  rows: ComparisonDraftRow[];
  boqUpdatedAt: string;
  analysisRevision: number;
  scopeNote: string;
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

export function validComparisonRows(rows: ComparisonDraftRow[]) {
  return (
    rows.length > 0 &&
    rows.every(
      (row) =>
        comparisonResourceTypes.includes(row.resource_type) &&
        row.description_ar.trim() &&
        row.unit.trim() &&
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
