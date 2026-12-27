/**
 * Multi-File Comparison Engine (V3.1):
 * - One-to-Many (1 reference BOQ/sheet vs N supplier quote files)
 * - All-to-All pairwise comparison matrix
 * - Composite keys (`keyCols: number[]`), sheet selection (`sheetName`), and
 *   duplicate-key occurrence preservation (NEVER silently drops duplicate rows!).
 */

import type { CanonicalWorkbook } from "../types/canonical";

export interface MultiFileOfferCell {
  sourceName: string;
  value: number | null;
  status: "lowest" | "highest" | "equal" | "normal" | "missing";
  deltaFromRef: number | null;
}

export interface MultiFileComparisonRow {
  key: string;
  /** True when the same key appeared more than once in any source (suffixed `#2`, `#3`, ...). */
  isDuplicateKey?: boolean;
  description: string;
  refValue: number | null;
  offers: MultiFileOfferCell[];
  lowestSource: string | null;
  lowestValue: number | null;
}

function buildCompositeKey(
  cells: Record<number, { rawValue: string | number | boolean | null; displayText: string } | undefined>,
  keyCols: number[],
): string {
  if (keyCols.length <= 1) {
    const c = keyCols[0] ?? 0;
    return String(cells[c]?.rawValue ?? cells[c]?.displayText ?? "").trim();
  }
  const parts = keyCols.map((c) => String(cells[c]?.rawValue ?? cells[c]?.displayText ?? "").trim());
  if (parts.every((p) => !p)) return "";
  return parts.join(" | ");
}

function extractSafeOfferMap(
  wb: CanonicalWorkbook,
  keyCols: number[],
  descCol: number,
  valueCol: number,
  sheetName?: string,
) {
  const map = new Map<string, { desc: string; value: number | null; isDuplicate: boolean }>();
  const occurrenceCounts = new Map<string, number>();
  const sh = sheetName ? wb.sheets.find((s) => s.name === sheetName) ?? wb.sheets[0] : wb.sheets[0];
  if (!sh) return map;

  for (const r of sh.rows) {
    const baseKey = buildCompositeKey(r.cells, keyCols);
    if (!baseKey) continue;
    const normKey = baseKey.toLowerCase();
    const nextCount = (occurrenceCounts.get(normKey) ?? 0) + 1;
    occurrenceCounts.set(normKey, nextCount);

    // Preserve every row even when item code repeats across sections
    const uniqueKey = nextCount === 1 ? baseKey : `${baseKey} #${nextCount}`;
    const desc = String(r.cells[descCol]?.rawValue ?? r.cells[descCol]?.displayText ?? "");
    const rawV = r.cells[valueCol]?.rawValue;
    const num =
      rawV === null || rawV === undefined || rawV === ""
        ? null
        : typeof rawV === "number"
          ? rawV
          : Number(String(rawV).replace(/,/g, ""));

    map.set(uniqueKey, {
      desc,
      value: num !== null && Number.isFinite(num) ? num : null,
      isDuplicate: nextCount > 1,
    });
  }
  return map;
}

export function compareOneToMany(params: {
  reference: CanonicalWorkbook;
  targets: CanonicalWorkbook[];
  keyCol?: number;
  keyCols?: number[];
  descCol?: number;
  valueCol?: number;
  sheetName?: string;
}): MultiFileComparisonRow[] {
  const keyCols = params.keyCols && params.keyCols.length > 0 ? params.keyCols : [params.keyCol ?? 0];
  const descCol = params.descCol ?? 1;
  const valueCol = params.valueCol ?? 4;

  const refMap = extractSafeOfferMap(params.reference, keyCols, descCol, valueCol, params.sheetName);
  const targetMaps = params.targets.map((t) => ({
    name: t.fileName,
    map: extractSafeOfferMap(t, keyCols, descCol, valueCol, params.sheetName),
  }));

  const allKeys = new Set<string>([...refMap.keys()]);
  for (const tm of targetMaps) for (const k of tm.map.keys()) allKeys.add(k);

  const rows: MultiFileComparisonRow[] = [];
  for (const key of allKeys) {
    const refEntry = refMap.get(key);
    const refValue = refEntry?.value ?? null;
    let desc = refEntry?.desc ?? "";
    let isDuplicateKey = Boolean(refEntry?.isDuplicate);

    const vals = targetMaps.map((tm) => {
      const e = tm.map.get(key);
      if (e?.isDuplicate) isDuplicateKey = true;
      if (!desc && e?.desc) desc = e.desc;
      return { name: tm.name, value: e?.value ?? null };
    });

    const numericVals = vals.filter((v): v is { name: string; value: number } => v.value !== null);
    const minVal = numericVals.length > 0 ? Math.min(...numericVals.map((v) => v.value)) : null;
    const maxVal = numericVals.length > 0 ? Math.max(...numericVals.map((v) => v.value)) : null;
    const lowestEntry = minVal !== null ? numericVals.find((v) => v.value === minVal) ?? null : null;

    const offers: MultiFileOfferCell[] = vals.map((v) => {
      if (v.value === null) {
        return { sourceName: v.name, value: null, status: "missing", deltaFromRef: null };
      }
      const deltaFromRef =
        refValue !== null ? Math.round((v.value - refValue + Number.EPSILON) * 100) / 100 : null;
      let status: MultiFileOfferCell["status"] = "normal";
      if (refValue !== null && Math.abs(v.value - refValue) < 1e-6) status = "equal";
      else if (minVal !== null && v.value === minVal && minVal !== maxVal) status = "lowest";
      else if (maxVal !== null && v.value === maxVal && minVal !== maxVal) status = "highest";
      return { sourceName: v.name, value: v.value, status, deltaFromRef };
    });

    rows.push({
      key,
      isDuplicateKey,
      description: desc || key,
      refValue,
      offers,
      lowestSource: lowestEntry?.name ?? null,
      lowestValue: lowestEntry?.value ?? null,
    });
  }
  return rows;
}

export interface AllToAllPairSummary {
  leftName: string;
  rightName: string;
  sharedKeys: number;
  differentKeys: number;
}

export function computeAllToAllMatrix(
  workbooks: CanonicalWorkbook[],
  keyCol = 0,
  valueCol = 4,
  options?: { keyCols?: number[]; sheetName?: string },
): AllToAllPairSummary[] {
  const keyCols = options?.keyCols && options.keyCols.length > 0 ? options.keyCols : [keyCol];
  const summaries: AllToAllPairSummary[] = [];
  const maps = workbooks.map((wb) => ({
    name: wb.fileName,
    map: extractSafeOfferMap(wb, keyCols, 1, valueCol, options?.sheetName),
  }));

  for (let i = 0; i < maps.length; i++) {
    for (let j = i + 1; j < maps.length; j++) {
      let sharedKeys = 0;
      let differentKeys = 0;
      for (const [k, lv] of maps[i]!.map) {
        const rv = maps[j]!.map.get(k);
        if (!rv) continue;
        sharedKeys++;
        if (lv.value !== rv.value) differentKeys++;
      }
      summaries.push({
        leftName: maps[i]!.name,
        rightName: maps[j]!.name,
        sharedKeys,
        differentKeys,
      });
    }
  }
  return summaries;
}
