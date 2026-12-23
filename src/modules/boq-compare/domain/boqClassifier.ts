/**
 * Reuses `src/lib/boq-revisions/matcher.ts` so technical spec extraction
 * and unit conversion have a single source of truth across the platform.
 */

import { extractTechnicalTokens, resolveUnitConversion } from "@/lib/boq-revisions/matcher";

export { resolveUnitConversion };

export function detectTechnicalSpecDiffs(
  leftDesc: string,
  rightDesc: string,
): Array<{ field: string; before: string; after: string }> {
  const lt = extractTechnicalTokens(leftDesc);
  const rt = extractTechnicalTokens(rightDesc);
  const keys = new Set([...Object.keys(lt), ...Object.keys(rt)]);
  const diffs: Array<{ field: string; before: string; after: string }> = [];
  for (const k of keys) {
    const bv = lt[k] ?? "";
    const av = rt[k] ?? "";
    if (bv !== av) diffs.push({ field: k, before: bv || "—", after: av || "—" });
  }
  return diffs;
}
