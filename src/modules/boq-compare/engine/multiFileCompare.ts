/**
 * Multi-File Comparison Engine (V3.1.1):
 * - One-to-Many (1 reference BOQ/sheet vs N supplier quote files)
 * - All-to-All pairwise comparison matrix
 * - Composite keys (`keyCols: number[]`), sheet selection (`sheetName`)
 * - Strict duplicate-key safety: NEVER silently drops duplicate rows AND NEVER
 *   auto-matches duplicate occurrences by position (`#2`, `#3`) across files!
 *   Ambiguous duplicates are flagged with `needsManualReview: true` and `status: "ambiguous"`.
 */

import type { CanonicalWorkbook } from "../types/canonical";

export interface MultiFileOfferCell {
  sourceName: string;
  value: number | null;
  status: "lowest" | "highest" | "equal" | "normal" | "missing" | "ambiguous";
  deltaFromRef: number | null;
}

export interface MultiFileComparisonRow {
  key: string;
  /** Raw key before any disambiguation label. */
  baseKey?: string;
  /** True when the same key appeared more than once in ANY source. */
  isDuplicateKey?: boolean;
  /** True when auto-matching is unsafe (duplicate or blank key) — requires manual review. */
  needsManualReview?: boolean;
  description: string;
  refValue: number | null;
  offers: MultiFileOfferCell[];
  lowestSource: string | null;
  lowestValue: number | null;
}

function buildCompositeKey(
  cells: Record<number, { rawValue: string | number | boolean | null; displayText: string } | undefined>,
  keyCols: number[],
): { key: string; isBlank: boolean } {
  if (keyCols.length <= 1) {
    const c = keyCols[0] ?? 0;
    const raw = String(cells[c]?.rawValue ?? cells[c]?.displayText ?? "").trim();
    return { key: raw, isBlank: raw.length === 0 };
  }
  const parts = keyCols.map((c) => String(cells[c]?.rawValue ?? cells[c]?.displayText ?? "").trim());
  const isBlank = parts.some((p) => p.length === 0);
  return { key: parts.join(" | "), isBlank };
}

interface SourceRowEntry {
  baseKey: string;
  normKey: string;
  desc: string;
  value: number | null;
  isBlank: boolean;
  sourceName: string;
  sourceRowIndex: number;
}

interface ExtractedSource {
  name: string;
  rows: SourceRowEntry[];
  uniqueMap: Map<string, SourceRowEntry>;
  duplicateNormKeys: Set<string>;
}

function extractSourceRows(
  wb: CanonicalWorkbook,
  keyCols: number[],
  descCol: number,
  valueCol: number,
  sheetName?: string,
): ExtractedSource {
  const sh = sheetName ? wb.sheets.find((s) => s.name === sheetName) ?? wb.sheets[0] : wb.sheets[0];
  const rows: SourceRowEntry[] = [];
  const counts = new Map<string, number>();

  if (sh) {
    for (const r of sh.rows) {
      const { key, isBlank } = buildCompositeKey(r.cells, keyCols);
      const normKey = key.toLowerCase();
      if (!isBlank) counts.set(normKey, (counts.get(normKey) ?? 0) + 1);
      const desc = String(r.cells[descCol]?.rawValue ?? r.cells[descCol]?.displayText ?? "");
      const rawV = r.cells[valueCol]?.rawValue;
      const num =
        rawV === null || rawV === undefined || rawV === ""
          ? null
          : typeof rawV === "number"
            ? rawV
            : Number(String(rawV).replace(/,/g, ""));

      rows.push({
        baseKey: key || `(فارغ — صف ${r.sourceRowIndex + 1})`,
        normKey,
        desc,
        value: num !== null && Number.isFinite(num) ? num : null,
        isBlank,
        sourceName: wb.fileName,
        sourceRowIndex: r.sourceRowIndex,
      });
    }
  }

  const duplicateNormKeys = new Set<string>();
  for (const [k, cnt] of counts.entries()) {
    if (cnt > 1) duplicateNormKeys.add(k);
  }

  const uniqueMap = new Map<string, SourceRowEntry>();
  for (const entry of rows) {
    if (!entry.isBlank && !duplicateNormKeys.has(entry.normKey)) {
      uniqueMap.set(entry.normKey, entry);
    }
  }

  return { name: wb.fileName, rows, uniqueMap, duplicateNormKeys };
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

  const refSrc = extractSourceRows(params.reference, keyCols, descCol, valueCol, params.sheetName);
  const targetSrcs = params.targets.map((t) =>
    extractSourceRows(t, keyCols, descCol, valueCol, params.sheetName),
  );

  // Union of any duplicate normalized keys across reference + ALL targets
  const globalDuplicateKeys = new Set<string>(refSrc.duplicateNormKeys);
  for (const ts of targetSrcs) {
    for (const k of ts.duplicateNormKeys) globalDuplicateKeys.add(k);
  }

  const rows: MultiFileComparisonRow[] = [];

  // 1) Safely matched UNIQUE keys (no duplicates anywhere)
  const uniqueNormKeys = new Set<string>();
  for (const k of refSrc.uniqueMap.keys()) if (!globalDuplicateKeys.has(k)) uniqueNormKeys.add(k);
  for (const ts of targetSrcs) {
    for (const k of ts.uniqueMap.keys()) if (!globalDuplicateKeys.has(k)) uniqueNormKeys.add(k);
  }

  for (const normKey of uniqueNormKeys) {
    const refEntry = refSrc.uniqueMap.get(normKey);
    const refValue = refEntry?.value ?? null;
    let baseKey = refEntry?.baseKey ?? "";
    let desc = refEntry?.desc ?? "";

    const vals = targetSrcs.map((ts) => {
      const e = ts.uniqueMap.get(normKey);
      if (!baseKey && e?.baseKey) baseKey = e.baseKey;
      if (!desc && e?.desc) desc = e.desc;
      return { name: ts.name, value: e?.value ?? null };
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
      key: baseKey || normKey,
      baseKey: baseKey || normKey,
      isDuplicateKey: false,
      needsManualReview: false,
      description: desc || baseKey || normKey,
      refValue,
      offers,
      lowestSource: lowestEntry?.name ?? null,
      lowestValue: lowestEntry?.value ?? null,
    });
  }

  // 2) Ambiguous duplicate or blank rows: NEVER auto-match by `#2`/`#3` position!
  const emitAmbiguous = (src: SourceRowEntry, isRef: boolean, targetIdx: number) => {
    const label = src.isBlank
      ? src.baseKey
      : `${src.baseKey} [مراجعة يدوية — ${src.sourceName} صف ${src.sourceRowIndex + 1}]`;
    rows.push({
      key: label,
      baseKey: src.baseKey,
      isDuplicateKey: !src.isBlank,
      needsManualReview: true,
      description: src.desc || src.baseKey,
      refValue: isRef ? src.value : null,
      offers: targetSrcs.map((ts, idx) =>
        !isRef && idx === targetIdx
          ? { sourceName: ts.name, value: src.value, status: "ambiguous", deltaFromRef: null }
          : { sourceName: ts.name, value: null, status: "ambiguous", deltaFromRef: null },
      ),
      lowestSource: null,
      lowestValue: null,
    });
  };

  for (const r of refSrc.rows) {
    if (r.isBlank || globalDuplicateKeys.has(r.normKey)) {
      emitAmbiguous(r, true, -1);
    }
  }
  targetSrcs.forEach((ts, tIdx) => {
    for (const r of ts.rows) {
      if (r.isBlank || globalDuplicateKeys.has(r.normKey)) {
        emitAmbiguous(r, false, tIdx);
      }
    }
  });

  return rows;
}

export interface AllToAllPairSummary {
  leftName: string;
  rightName: string;
  sharedKeys: number;
  differentKeys: number;
  ambiguousKeys: number;
}

export function computeAllToAllMatrix(
  workbooks: CanonicalWorkbook[],
  keyCol = 0,
  valueCol = 4,
  options?: { keyCols?: number[]; sheetName?: string },
): AllToAllPairSummary[] {
  const keyCols = options?.keyCols && options.keyCols.length > 0 ? options.keyCols : [keyCol];
  const summaries: AllToAllPairSummary[] = [];
  const sources = workbooks.map((wb) =>
    extractSourceRows(wb, keyCols, 1, valueCol, options?.sheetName),
  );

  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const left = sources[i]!;
      const right = sources[j]!;
      let sharedKeys = 0;
      let differentKeys = 0;
      let ambiguousKeys = 0;

      const pairDuplicates = new Set<string>([
        ...left.duplicateNormKeys,
        ...right.duplicateNormKeys,
      ]);
      ambiguousKeys = pairDuplicates.size;

      for (const [k, lv] of left.uniqueMap) {
        if (pairDuplicates.has(k)) continue;
        const rv = right.uniqueMap.get(k);
        if (!rv) continue;
        sharedKeys++;
        if (lv.value !== rv.value) differentKeys++;
      }
      summaries.push({
        leftName: left.name,
        rightName: right.name,
        sharedKeys,
        differentKeys,
        ambiguousKeys,
      });
    }
  }
  return summaries;
}
