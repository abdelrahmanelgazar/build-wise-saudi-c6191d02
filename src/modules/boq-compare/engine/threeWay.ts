/**
 * Three-Way Comparison Engine (A = Baseline, B = Company Pricing, C = Owner Addendum).
 * Detects unambiguous single-branch edits, agreed edits, and mandatory conflicts.
 */

import type { ThreeWayDiffEntry } from "../types/diff";

export interface ThreeWayRowInput {
  key: string;
  description: string;
  value: number | string | null;
  spec?: string;
}

export function compareThreeWayRows(params: {
  baseRows: ThreeWayRowInput[];
  companyRows: ThreeWayRowInput[];
  ownerRows: ThreeWayRowInput[];
}): ThreeWayDiffEntry[] {
  const bMap = new Map(params.baseRows.map((r) => [r.key, r]));
  const cMap = new Map(params.companyRows.map((r) => [r.key, r]));
  const oMap = new Map(params.ownerRows.map((r) => [r.key, r]));
  const keys = new Set([...bMap.keys(), ...cMap.keys(), ...oMap.keys()]);

  const entries: ThreeWayDiffEntry[] = [];
  for (const key of keys) {
    const b = bMap.get(key) ?? null;
    const c = cMap.get(key) ?? null;
    const o = oMap.get(key) ?? null;

    const bv = b?.value ?? null;
    const cv = c?.value ?? null;
    const ov = o?.value ?? null;
    const desc = o?.description || c?.description || b?.description || key;

    const specChangedInOwner = Boolean(b && o && (b.spec ?? "") !== (o.spec ?? ""));
    const cChanged = bv !== cv || Boolean(c && !b) || Boolean(b && !c);
    const oChanged = bv !== ov || Boolean(o && !b) || Boolean(b && !o) || specChangedInOwner;

    if (!cChanged && !oChanged) {
      entries.push({ key, description: desc, resolution: "unchanged", baseValue: bv, companyValue: cv, ownerValue: ov, note: "متطابق في الثلاثة" });
    } else if (cChanged && !oChanged) {
      entries.push({ key, description: desc, resolution: "take_company", baseValue: bv, companyValue: cv, ownerValue: ov, note: "تعديل الشركة فقط" });
    } else if (!cChanged && oChanged) {
      entries.push({ key, description: desc, resolution: "take_owner", baseValue: bv, companyValue: cv, ownerValue: ov, note: "تعديل المالك فقط" });
    } else if (cv === ov && Boolean(c) === Boolean(o)) {
      entries.push({ key, description: desc, resolution: "agreed", baseValue: bv, companyValue: cv, ownerValue: ov, note: "اتفاق الطرفين على نفس التعديل" });
    } else if ((c && !o) || (!c && o)) {
      entries.push({ key, description: desc, resolution: "conflict_delete_vs_modify", baseValue: bv, companyValue: cv, ownerValue: ov, note: "تعارض: حذف مقابل تعديل" });
    } else if (specChangedInOwner && cChanged) {
      entries.push({ key, description: desc, resolution: "conflict_spec_vs_price", baseValue: bv, companyValue: cv, ownerValue: ov, note: "تعارض: تغير مواصفة المالك وسعر الشركة" });
    } else {
      entries.push({ key, description: desc, resolution: "conflict_both_modified", baseValue: bv, companyValue: cv, ownerValue: ov, note: "تعارض: كلا الطرفين عدّلا نفس الحقل" });
    }
  }
  return entries;
}
