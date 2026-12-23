/**
 * Multi-File Comparison Engine (V2.0):
 * - One-to-Many (1 reference BOQ/sheet vs N supplier quote files)
 * - All-to-All pairwise comparison matrix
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
  description: string;
  refValue: number | null;
  offers: MultiFileOfferCell[];
  lowestSource: string | null;
  lowestValue: number | null;
}

export function compareOneToMany(params: {
  reference: CanonicalWorkbook;
  targets: CanonicalWorkbook[];
  keyCol?: number;
  descCol?: number;
  valueCol?: number;
}): MultiFileComparisonRow[] {
  const keyCol = params.keyCol ?? 0;
  const descCol = params.descCol ?? 1;
  const valueCol = params.valueCol ?? 4;

  const extractMap = (wb: CanonicalWorkbook) => {
    const map = new Map<string, { desc: string; value: number | null }>();
    const sh = wb.sheets[0];
    if (!sh) return map;
    for (const r of sh.rows) {
      const k = String(r.cells[keyCol]?.rawValue ?? "").trim();
      if (!k) continue;
      const desc = String(r.cells[descCol]?.rawValue ?? "");
      const rawV = r.cells[valueCol]?.rawValue;
      const num =
        rawV === null || rawV === undefined || rawV === ""
          ? null
          : typeof rawV === "number"
            ? rawV
            : Number(String(rawV).replace(/,/g, ""));
      map.set(k, { desc, value: num !== null && Number.isFinite(num) ? num : null });
    }
    return map;
  };

  const refMap = extractMap(params.reference);
  const targetMaps = params.targets.map((t) => ({ name: t.fileName, map: extractMap(t) }));
  const allKeys = new Set<string>([...refMap.keys()]);
  for (const tm of targetMaps) for (const k of tm.map.keys()) allKeys.add(k);

  const rows: MultiFileComparisonRow[] = [];
  for (const key of allKeys) {
    const refEntry = refMap.get(key);
    const refValue = refEntry?.value ?? null;
    let desc = refEntry?.desc ?? "";
    const vals = targetMaps.map((tm) => {
      const e = tm.map.get(key);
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

export function computeAllToAllMatrix(workbooks: CanonicalWorkbook[], keyCol = 0, valueCol = 4): AllToAllPairSummary[] {
  const summaries: AllToAllPairSummary[] = [];
  const maps = workbooks.map((wb) => {
    const m = new Map<string, number | null>();
    for (const r of wb.sheets[0]?.rows ?? []) {
      const k = String(r.cells[keyCol]?.rawValue ?? "").trim();
      if (!k) continue;
      const v = r.cells[valueCol]?.rawValue;
      m.set(k, typeof v === "number" ? v : v == null || v === "" ? null : Number(v));
    }
    return { name: wb.fileName, map: m };
  });

  for (let i = 0; i < maps.length; i++) {
    for (let j = i + 1; j < maps.length; j++) {
      let sharedKeys = 0;
      let differentKeys = 0;
      for (const [k, lv] of maps[i]!.map) {
        if (!maps[j]!.map.has(k)) continue;
        sharedKeys++;
        if (lv !== maps[j]!.map.get(k)) differentKeys++;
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
