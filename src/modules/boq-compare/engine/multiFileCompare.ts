/**
 * Multi-File Comparison Engine (V3.2.3 R1.1 + R1.2):
 * - One-to-Many (1 reference BOQ/sheet vs N supplier quote files)
 * - All-to-All pairwise comparison matrix
 * - Composite keys (`keyCols: number[]`), sheet selection (`sheetName`)
 * - R1.1: Logical column resolution (`WorkbookColumnMapping` or auto-inferred from headers)
 *   so reordered columns across supplier workbooks align accurately.
 * - R1.2: Unit-aware and currency-aware price normalization via `resolveUnitConversion()`,
 *   blocking lowest/highest ranking when units are missing/incompatible, currencies mismatch,
 *   or keys are duplicate/ambiguous.
 * - Strict duplicate-key safety: NEVER silently drops duplicate rows AND NEVER
 *   auto-matches duplicate occurrences by position (`#2`, `#3`) across files!
 */

import { resolveUnitConversion } from "../../../lib/boq-revisions/matcher";
import type { CanonicalSheet, CanonicalWorkbook } from "../types/canonical";
import type { WorkbookColumnMapping } from "../types/config";
import { inferCanonicalRole } from "./headerDetector";

export interface MultiFileOfferCell {
  sourceName: string;
  value: number | null;
  unit?: string | null;
  normalizedValue?: number | null;
  rankingBlockedReason?: string | null;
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
  refUnit?: string | null;
  rankingBlockedReason?: string | null;
  offers: MultiFileOfferCell[];
  lowestSource: string | null;
  lowestValue: number | null;
}

function buildCompositeKey(
  cells: Record<number, { rawValue: string | number | boolean | null; displayText: string } | undefined>,
  keyCols: number[],
): { key: string; normKey: string; isBlank: boolean } {
  if (keyCols.length <= 1) {
    const c = keyCols[0] ?? 0;
    const raw = String(cells[c]?.rawValue ?? cells[c]?.displayText ?? "").trim();
    return {
      key: raw,
      normKey: JSON.stringify([raw.toLowerCase()]),
      isBlank: raw.length === 0,
    };
  }
  const parts = keyCols.map((c) => String(cells[c]?.rawValue ?? cells[c]?.displayText ?? "").trim());
  const isBlank = parts.some((p) => p.length === 0);
  return {
    key: parts.join(" | "),
    normKey: JSON.stringify(parts.map((p) => p.toLowerCase())),
    isBlank,
  };
}

interface SourceRowEntry {
  baseKey: string;
  normKey: string;
  desc: string;
  unit: string | null;
  value: number | null;
  isBlank: boolean;
  sourceName: string;
  sourceRowIndex: number;
}

interface ExtractedSource {
  name: string;
  currency: string | null;
  hasUnitCol: boolean;
  rows: SourceRowEntry[];
  uniqueMap: Map<string, SourceRowEntry>;
  duplicateNormKeys: Set<string>;
}

function findHeaderMatch(
  sheet: CanonicalSheet | undefined,
  desiredHeader: string | null,
  desiredRole: string,
): number | null {
  if (!sheet || sheet.headers.length === 0) return null;
  const normDesired = desiredHeader?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
  if (normDesired) {
    const exactIdx = sheet.headers.findIndex(
      (h) => h.trim().toLowerCase().replace(/\s+/g, " ") === normDesired,
    );
    if (exactIdx >= 0) return exactIdx;
  }
  if (desiredRole && desiredRole !== "other") {
    const roleIdx = sheet.headers.findIndex((h) => inferCanonicalRole(h) === desiredRole);
    if (roleIdx >= 0) return roleIdx;
  }
  return null;
}

function resolveSourceCols(params: {
  sheet: CanonicalSheet | undefined;
  refSheet: CanonicalSheet | undefined;
  baseKeyCols: number[];
  baseDescCol: number;
  baseValueCol: number;
  baseUnitCol: number | null | undefined;
  mapping?: WorkbookColumnMapping | undefined;
  isRef: boolean;
}): { keyCols: number[]; descCol: number; valueCol: number | null; unitCol: number | null } {
  const { sheet, refSheet, baseKeyCols, baseDescCol, baseValueCol, baseUnitCol, mapping, isRef } = params;

  if (mapping) {
    const mappedKeys = mapping.keyFields
      .map((f) => mapping.byField[f])
      .filter((c): c is number => typeof c === "number" && c >= 0);
    const keyCols = mappedKeys.length > 0 ? mappedKeys : baseKeyCols;
    const descCol =
      mapping.byField["description_ar"] ??
      mapping.byField["description_en"] ??
      baseDescCol;
    const priceField = mapping.priceField ?? "unit_price";
    const explicitPriceCol = mapping.byField[priceField];
    const valueCol: number | null =
      explicitPriceCol !== undefined
        ? (typeof explicitPriceCol === "number" && explicitPriceCol >= 0 ? explicitPriceCol : null)
        : baseValueCol;
    const unitField = mapping.unitField ?? "unit";
    const unitCol =
      mapping.byField[unitField] !== undefined
        ? mapping.byField[unitField] ?? null
        : baseUnitCol ?? null;
    return { keyCols, descCol, valueCol, unitCol };
  }

  if (isRef || !refSheet || !sheet || sheet.headers.length === 0 || refSheet.headers.length === 0) {
    const inferredUnit =
      baseUnitCol !== undefined
        ? baseUnitCol
        : sheet?.headers.findIndex((h) => inferCanonicalRole(h) === "unit") ?? -1;
    return {
      keyCols: baseKeyCols,
      descCol: baseDescCol,
      valueCol: baseValueCol,
      unitCol: inferredUnit !== null && inferredUnit >= 0 ? inferredUnit : null,
    };
  }

  const keyCols = baseKeyCols.map((kc) => {
    const refHdr = refSheet.headers[kc] ?? null;
    const refRole = refHdr ? inferCanonicalRole(refHdr) : "other";
    return findHeaderMatch(sheet, refHdr, refRole) ?? kc;
  });

  const refDescHdr = refSheet.headers[baseDescCol] ?? null;
  const refDescRole = refDescHdr ? inferCanonicalRole(refDescHdr) : "description_ar";
  const descCol = findHeaderMatch(sheet, refDescHdr, refDescRole) ?? baseDescCol;

  const refValHdr = refSheet.headers[baseValueCol] ?? null;
  const refValRole = refValHdr ? inferCanonicalRole(refValHdr) : "unit_price";
  const valueCol = findHeaderMatch(sheet, refValHdr, refValRole) ?? baseValueCol;

  let unitCol: number | null = null;
  if (baseUnitCol !== undefined && baseUnitCol !== null) {
    const refUnitHdr = refSheet.headers[baseUnitCol] ?? null;
    unitCol = findHeaderMatch(sheet, refUnitHdr, "unit") ?? baseUnitCol;
  } else {
    const uIdx = sheet.headers.findIndex((h) => inferCanonicalRole(h) === "unit");
    unitCol = uIdx >= 0 ? uIdx : null;
  }

  return { keyCols, descCol, valueCol, unitCol };
}

function extractSourceRows(
  wb: CanonicalWorkbook,
  keyCols: number[],
  descCol: number,
  valueCol: number | null,
  unitCol: number | null,
  currency: string | null,
  sheetName?: string,
): ExtractedSource {
  const sh = sheetName ? wb.sheets.find((s) => s.name === sheetName) ?? wb.sheets[0] : wb.sheets[0];
  const rows: SourceRowEntry[] = [];
  const counts = new Map<string, number>();

  if (sh) {
    for (const r of sh.rows) {
      const { key, normKey, isBlank } = buildCompositeKey(r.cells, keyCols);
      if (!isBlank) counts.set(normKey, (counts.get(normKey) ?? 0) + 1);
      const desc = String(r.cells[descCol]?.rawValue ?? r.cells[descCol]?.displayText ?? "");
      const rawUnit =
        unitCol !== null && unitCol >= 0
          ? String(r.cells[unitCol]?.rawValue ?? r.cells[unitCol]?.displayText ?? "").trim()
          : "";
      const rawV = valueCol !== null && valueCol >= 0 ? r.cells[valueCol]?.rawValue : null;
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
        unit: rawUnit.length > 0 ? rawUnit : null,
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

  return {
    name: wb.fileName,
    currency,
    hasUnitCol: unitCol !== null && unitCol >= 0,
    rows,
    uniqueMap,
    duplicateNormKeys,
  };
}

export function compareOneToMany(params: {
  reference: CanonicalWorkbook;
  targets: CanonicalWorkbook[];
  keyCol?: number;
  keyCols?: number[];
  descCol?: number;
  valueCol?: number;
  unitCol?: number | null;
  sheetName?: string;
  referenceMapping?: WorkbookColumnMapping;
  targetMappings?: WorkbookColumnMapping[];
  referenceCurrency?: string;
  targetCurrencies?: Array<string | undefined>;
}): MultiFileComparisonRow[] {
  const baseKeyCols = params.keyCols && params.keyCols.length > 0 ? params.keyCols : [params.keyCol ?? 0];
  const baseDescCol = params.descCol ?? 1;
  const baseValueCol = params.valueCol ?? 4;

  const refSheet = params.sheetName
    ? params.reference.sheets.find((s) => s.name === params.sheetName) ?? params.reference.sheets[0]
    : params.reference.sheets[0];

  const refCols = resolveSourceCols({
    sheet: refSheet,
    refSheet,
    baseKeyCols,
    baseDescCol,
    baseValueCol,
    baseUnitCol: params.unitCol,
    mapping: params.referenceMapping,
    isRef: true,
  });

  const refCurrency =
    params.referenceCurrency?.trim().toUpperCase() ||
    params.referenceMapping?.currency?.trim().toUpperCase() ||
    null;

  const refSrc = extractSourceRows(
    params.reference,
    refCols.keyCols,
    refCols.descCol,
    refCols.valueCol,
    refCols.unitCol,
    refCurrency,
    params.sheetName,
  );

  const targetSrcs = params.targets.map((t, idx) => {
    const tSheet = params.sheetName
      ? t.sheets.find((s) => s.name === params.sheetName) ?? t.sheets[0]
      : t.sheets[0];
    const tMapping = params.targetMappings?.[idx];
    const tCols = resolveSourceCols({
      sheet: tSheet,
      refSheet,
      baseKeyCols,
      baseDescCol,
      baseValueCol,
      baseUnitCol: params.unitCol,
      mapping: tMapping,
      isRef: false,
    });
    const tCurrency =
      params.targetCurrencies?.[idx]?.trim().toUpperCase() ||
      tMapping?.currency?.trim().toUpperCase() ||
      null;
    return extractSourceRows(
      t,
      tCols.keyCols,
      tCols.descCol,
      tCols.valueCol,
      tCols.unitCol,
      tCurrency,
      params.sheetName,
    );
  });

  const hasAnyUnitCol = refSrc.hasUnitCol || targetSrcs.some((ts) => ts.hasUnitCol);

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
    const refUnit = refEntry?.unit ?? null;
    let baseKey = refEntry?.baseKey ?? "";
    let desc = refEntry?.desc ?? "";

    const vals = targetSrcs.map((ts) => {
      const e = ts.uniqueMap.get(normKey);
      if (!baseKey && e?.baseKey) baseKey = e.baseKey;
      if (!desc && e?.desc) desc = e.desc;
      return {
        name: ts.name,
        currency: ts.currency,
        value: e?.value ?? null,
        unit: e?.unit ?? null,
      };
    });

    // R1.2 Unit & Currency integrity check
    let rankingBlockedReason: string | null = null;
    const pricedEntries = vals.filter((v) => v.value !== null);

    const currencies = new Set<string>();
    if (refValue !== null && refSrc.currency) currencies.add(refSrc.currency);
    for (const v of pricedEntries) {
      if (v.currency) currencies.add(v.currency);
    }
    if (currencies.size > 1) {
      rankingBlockedReason = `اختلاف العملة بين العروض (${Array.from(currencies).join(" ↔ ")})`;
    }

    const basisUnit = refUnit ?? pricedEntries.find((v) => v.unit)?.unit ?? null;
    const normalizedByIdx: Array<number | null> = vals.map((v) => v.value);

    if (!rankingBlockedReason && hasAnyUnitCol && pricedEntries.length > 0) {
      if ((refValue !== null && !refUnit) || pricedEntries.some((v) => !v.unit)) {
        rankingBlockedReason = "وحدة القياس مفقودة في أحد العروض المسعّرة";
      } else if (basisUnit) {
        for (let i = 0; i < vals.length; i += 1) {
          const v = vals[i]!;
          if (v.value === null) {
            normalizedByIdx[i] = null;
            continue;
          }
          const conv = resolveUnitConversion(basisUnit, v.unit!);
          if (!conv.compatible || conv.factor === null || conv.factor <= 0) {
            rankingBlockedReason = `وحدات القياس غير متوافقة (${basisUnit} ↔ ${v.unit})`;
            break;
          }
          normalizedByIdx[i] =
            Math.round(((v.value / conv.factor) + Number.EPSILON) * 1_000_000) / 1_000_000;
        }
      }
    }

    if (rankingBlockedReason) {
      const offers: MultiFileOfferCell[] = vals.map((v) => ({
        sourceName: v.name,
        value: v.value,
        unit: v.unit,
        normalizedValue: null,
        rankingBlockedReason,
        status: v.value === null ? "missing" : "normal",
        deltaFromRef: null,
      }));
      rows.push({
        key: baseKey || normKey,
        baseKey: baseKey || normKey,
        isDuplicateKey: false,
        needsManualReview: false,
        description: desc || baseKey || normKey,
        refValue,
        refUnit,
        rankingBlockedReason,
        offers,
        lowestSource: null,
        lowestValue: null,
      });
      continue;
    }

    const numericNorms = vals
      .map((v, idx) => ({ name: v.name, norm: normalizedByIdx[idx] ?? null }))
      .filter((x): x is { name: string; norm: number } => x.norm !== null);
    const minVal = numericNorms.length > 0 ? Math.min(...numericNorms.map((v) => v.norm)) : null;
    const maxVal = numericNorms.length > 0 ? Math.max(...numericNorms.map((v) => v.norm)) : null;
    const lowestEntry = minVal !== null ? numericNorms.find((v) => v.norm === minVal) ?? null : null;

    const offers: MultiFileOfferCell[] = vals.map((v, idx) => {
      const normV = normalizedByIdx[idx] ?? null;
      if (v.value === null || normV === null) {
        return {
          sourceName: v.name,
          value: null,
          unit: v.unit,
          normalizedValue: null,
          rankingBlockedReason: null,
          status: "missing",
          deltaFromRef: null,
        };
      }
      const deltaFromRef =
        refValue !== null ? Math.round((normV - refValue + Number.EPSILON) * 100) / 100 : null;
      let status: MultiFileOfferCell["status"] = "normal";
      if (refValue !== null && Math.abs(normV - refValue) < 1e-6) status = "equal";
      else if (minVal !== null && normV === minVal && minVal !== maxVal) status = "lowest";
      else if (maxVal !== null && normV === maxVal && minVal !== maxVal) status = "highest";
      return {
        sourceName: v.name,
        value: v.value,
        unit: v.unit,
        normalizedValue: normV,
        rankingBlockedReason: null,
        status,
        deltaFromRef,
      };
    });

    rows.push({
      key: baseKey || normKey,
      baseKey: baseKey || normKey,
      isDuplicateKey: false,
      needsManualReview: false,
      description: desc || baseKey || normKey,
      refValue,
      refUnit,
      rankingBlockedReason: null,
      offers,
      lowestSource: lowestEntry?.name ?? null,
      lowestValue: lowestEntry?.norm ?? null,
    });
  }

  // 2) Ambiguous duplicate or blank rows: NEVER auto-match by `#2`/`#3` position!
  const blockedReason = "مفتاح مكرر أو فارغ — يتطلب مراجعة يدوية";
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
      refUnit: isRef ? src.unit : null,
      rankingBlockedReason: blockedReason,
      offers: targetSrcs.map((ts, idx) =>
        !isRef && idx === targetIdx
          ? {
              sourceName: ts.name,
              value: src.value,
              unit: src.unit,
              normalizedValue: null,
              rankingBlockedReason: blockedReason,
              status: "ambiguous",
              deltaFromRef: null,
            }
          : {
              sourceName: ts.name,
              value: null,
              unit: null,
              normalizedValue: null,
              rankingBlockedReason: blockedReason,
              status: "ambiguous",
              deltaFromRef: null,
            },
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
  options?: { keyCols?: number[]; sheetName?: string; unitCol?: number | null },
): AllToAllPairSummary[] {
  const keyCols = options?.keyCols && options.keyCols.length > 0 ? options.keyCols : [keyCol];
  const summaries: AllToAllPairSummary[] = [];
  const sources = workbooks.map((wb) =>
    extractSourceRows(wb, keyCols, 1, valueCol, options?.unitCol ?? null, null, options?.sheetName),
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
