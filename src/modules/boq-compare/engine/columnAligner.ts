import { inferCanonicalRole } from "./headerDetector";
import type { CanonicalSheet } from "../types/canonical";
import type { CanonicalFieldRole, ColumnMappingEntry } from "../types/config";

const ROLE_LABELS: Record<CanonicalFieldRole, string> = {
  item_code: "رقم البند",
  description_ar: "الوصف",
  description_en: "الوصف الإنجليزي",
  unit: "الوحدة",
  quantity: "الكمية",
  unit_price: "سعر الوحدة",
  total: "الإجمالي",
  section: "القسم",
  notes: "ملاحظات",
  other: "عمود إضافي",
};

export function autoMapColumns(leftSheet: CanonicalSheet, rightSheet: CanonicalSheet): ColumnMappingEntry[] {
  const usedRight = new Set<number>();
  const mappings: ColumnMappingEntry[] = [];

  leftSheet.headers.forEach((lh, lIdx) => {
    const lRole = inferCanonicalRole(lh);
    const lNorm = lh.trim().toLowerCase();

    // 1. Exact header match
    let rIdx = rightSheet.headers.findIndex(
      (rh, idx) => !usedRight.has(idx) && rh.trim().toLowerCase() === lNorm && lNorm !== "",
    );
    // 2. Canonical role match (e.g. "Unit Rate" <-> "الفئة")
    if (rIdx < 0 && lRole !== "other") {
      rIdx = rightSheet.headers.findIndex(
        (rh, idx) => !usedRight.has(idx) && inferCanonicalRole(rh) === lRole,
      );
    }

    if (rIdx >= 0) {
      usedRight.add(rIdx);
      mappings.push({
        canonicalRole: lRole,
        label: lRole !== "other" ? ROLE_LABELS[lRole] : lh || `Col ${lIdx + 1}`,
        leftColIndex: lIdx,
        rightColIndex: rIdx,
        leftHeader: lh,
        rightHeader: rightSheet.headers[rIdx] ?? null,
        moved: lIdx !== rIdx,
      });
    } else {
      mappings.push({
        canonicalRole: lRole,
        label: lRole !== "other" ? ROLE_LABELS[lRole] : lh || `Col ${lIdx + 1}`,
        leftColIndex: lIdx,
        rightColIndex: null,
        leftHeader: lh,
        rightHeader: null,
        moved: false,
      });
    }
  });

  rightSheet.headers.forEach((rh, rIdx) => {
    if (usedRight.has(rIdx)) return;
    const rRole = inferCanonicalRole(rh);
    mappings.push({
      canonicalRole: rRole,
      label: rRole !== "other" ? ROLE_LABELS[rRole] : rh || `Col ${rIdx + 1}`,
      leftColIndex: null,
      rightColIndex: rIdx,
      leftHeader: null,
      rightHeader: rh,
      moved: false,
    });
  });

  return mappings;
}
