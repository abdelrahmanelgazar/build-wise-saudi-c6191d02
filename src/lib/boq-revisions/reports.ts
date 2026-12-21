/**
 * Revision Comparison Reports & Allowlisted Owner Export (BOQ_REVISION_MANAGEMENT_AR V1.0 §6)
 * Owner export strictly allowlists ONLY public owner-facing columns — zero cost,
 * profit, supplier quotes, formulas, or internal notes can ever leak.
 */

import type {
  BoqRevisionComparisonResult,
  BoqRevisionRecord,
} from "./types";

export interface OwnerSafeBoqRow {
  itemCode: string;
  descriptionAr: string;
  descriptionEn: string;
  unit: string;
  quantity: number;
  unitPrice: number | null;
  lineTotal: number | null;
}

export function buildOwnerAllowlistedExport(revision: BoqRevisionRecord): {
  revLabel: string;
  currency: string;
  vatRate: number;
  totalSellingPrice: number;
  totalVat: number;
  totalGrossPrice: number;
  rows: OwnerSafeBoqRow[];
} {
  return {
    revLabel: revision.revLabel,
    currency: revision.currency,
    vatRate: revision.vatRate,
    totalSellingPrice: revision.totalSellingPrice,
    totalVat: revision.totalVat,
    totalGrossPrice: revision.totalGrossPrice,
    rows: revision.items.map((item) => ({
      itemCode: item.itemCode,
      descriptionAr: item.descriptionAr,
      descriptionEn: item.descriptionEn ?? "",
      unit: item.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineTotal:
        item.unitPrice !== null
          ? Math.round((item.quantity * item.unitPrice + Number.EPSILON) * 100) / 100
          : null,
    })),
  };
}

export function buildInternalComparisonSummary(comparison: BoqRevisionComparisonResult) {
  return {
    comparisonId: comparison.id,
    pair: `${comparison.baseRevLabel} → ${comparison.newRevLabel}`,
    status: comparison.status,
    reconciled: comparison.variance.reconciled,
    isPartial: comparison.variance.isPartial,
    currency: comparison.currency,
    variance: comparison.variance,
    tagCounts: comparison.tagCounts,
    groupCount: comparison.groups.length,
    needsReviewCount: comparison.groups.filter((g) => g.diffTags.includes("needs_review")).length,
    generatedAt: comparison.createdAt,
  };
}
