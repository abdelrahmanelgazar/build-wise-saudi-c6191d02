/**
 * 3-Tier Row Alignment & Full Diff Orchestrator (Zero React/DOM dependencies).
 * Tier 1: Trusted lineageId or Exact single/composite KEY match.
 * Tier 2: Context-aware fuzzy description match (flags ambiguity instead of first match).
 * Tier 3: Positional/bounded LCS pairing for unmatched segments when keys are absent.
 */

import { detectTechnicalSpecDiffs, resolveUnitConversion } from "../domain/boqClassifier";
import { computeRowFinancialImpact } from "../domain/financialImpact";
import { compareCells } from "./cellDiff";
import { autoMapColumns } from "./columnAligner";
import { buildRowKey } from "./hygiene";
import type { CanonicalRow, CanonicalSheet, CanonicalWorkbook } from "../types/canonical";
import type { CompareConfig, ColumnMappingEntry } from "../types/config";
import type { CellDiff, CompareResult, DiffGroup, DiffSummaryCounters } from "../types/diff";

function normArabicTokens(raw: string): Set<string> {
  const cleaned = raw
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return new Set(cleaned.split(" ").filter((t) => t.length > 1));
}

function jaccard(a: string, b: string): number {
  const sa = normArabicTokens(a);
  const sb = normArabicTokens(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

function r2(n: number): number {
  const v = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

function cellNum(row: CanonicalRow | null, colIdx: number | null): number | null {
  if (!row || colIdx === null) return null;
  const raw = row.cells[colIdx]?.rawValue;
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function cellText(row: CanonicalRow | null, colIdx: number | null): string {
  if (!row || colIdx === null) return "";
  return String(row.cells[colIdx]?.rawValue ?? "");
}

function buildGroupFromPair(params: {
  id: string;
  leftRow: CanonicalRow | null;
  rightRow: CanonicalRow | null;
  keyValue: string;
  matchBasis: DiffGroup["matchBasis"];
  confidence: number;
  mappings: ColumnMappingEntry[];
  config: CompareConfig;
  moved: boolean;
  forcedStatus?: DiffGroup["status"];
}): DiffGroup {
  const { id, leftRow, rightRow, keyValue, matchBasis, confidence, mappings, config, moved, forcedStatus } = params;

  const descMap = mappings.find((m) => m.canonicalRole === "description_ar") ?? null;
  const unitMap = mappings.find((m) => m.canonicalRole === "unit") ?? null;
  const qtyMap = mappings.find((m) => m.canonicalRole === "quantity") ?? null;
  const rateMap = mappings.find((m) => m.canonicalRole === "unit_price") ?? null;

  const activeMappings = config.onlyMappedColumns
    ? mappings.filter((m) => m.leftColIndex !== null && m.rightColIndex !== null)
    : mappings;

  const cellDiffs: CellDiff[] = activeMappings.map((m) =>
    compareCells({
      canonicalRole: m.canonicalRole,
      colLabel: m.label,
      leftCell: leftRow && m.leftColIndex !== null ? (leftRow.cells[m.leftColIndex] ?? null) : null,
      rightCell: rightRow && m.rightColIndex !== null ? (rightRow.cells[m.rightColIndex] ?? null) : null,
      numericTolerance: config.numericTolerance,
      formulaMode: config.formulaMode,
      ignoreWhitespace: config.ignoreWhitespace,
      ignoreCase: config.ignoreCase,
    }),
  );

  const lDesc = cellText(leftRow, descMap?.leftColIndex ?? null);
  const rDesc = cellText(rightRow, descMap?.rightColIndex ?? null);
  const lUnit = cellText(leftRow, unitMap?.leftColIndex ?? null);
  const rUnit = cellText(rightRow, unitMap?.rightColIndex ?? null);
  const q0 = cellNum(leftRow, qtyMap?.leftColIndex ?? null);
  const p0 = cellNum(leftRow, rateMap?.leftColIndex ?? null);
  const q1 = cellNum(rightRow, qtyMap?.rightColIndex ?? null);
  const p1 = cellNum(rightRow, rateMap?.rightColIndex ?? null);

  if (forcedStatus === "ambiguous") {
    const bTot = r2((q0 ?? 0) * (p0 ?? 0));
    return {
      id,
      status: "ambiguous",
      tags: ["ambiguous", "needs_review"],
      matchBasis: "none",
      confidence,
      leftRow,
      rightRow,
      keyValue,
      moved: false,
      cellDiffs,
      specDiffs: [],
      rateTransferAllowed: false,
      rateTransferBlockReason: "تطابق ملتبس بين أكثر من صف — يحتاج قراراً يدوياً",
      quantityImpact: 0,
      priceImpact: 0,
      additionImpact: 0,
      deletionImpact: 0,
      scopeChangeImpact: -bTot,
      netDelta: -bTot,
    };
  }

  // Added row
  if (!leftRow && rightRow) {
    const addTot = r2((q1 ?? 0) * (p1 ?? 0));
    return {
      id,
      status: "added",
      tags: ["added", ...(p1 === null ? ["unpriced"] : [])],
      matchBasis: "none",
      confidence: 1,
      leftRow: null,
      rightRow,
      keyValue,
      moved: false,
      cellDiffs,
      specDiffs: [],
      rateTransferAllowed: false,
      quantityImpact: 0,
      priceImpact: 0,
      additionImpact: addTot,
      deletionImpact: 0,
      scopeChangeImpact: 0,
      netDelta: addTot,
    };
  }

  // Deleted row
  if (leftRow && !rightRow) {
    const delTot = r2((q0 ?? 0) * (p0 ?? 0));
    return {
      id,
      status: "deleted",
      tags: ["deleted"],
      matchBasis: "none",
      confidence: 1,
      leftRow,
      rightRow: null,
      keyValue,
      moved: false,
      cellDiffs,
      specDiffs: [],
      rateTransferAllowed: false,
      quantityImpact: 0,
      priceImpact: 0,
      additionImpact: 0,
      deletionImpact: -delTot,
      scopeChangeImpact: 0,
      netDelta: -delTot,
    };
  }

  const specDiffs = detectTechnicalSpecDiffs(lDesc, rDesc);
  const unitCheck = lUnit || rUnit ? resolveUnitConversion(lUnit, rUnit) : { compatible: true, converted: false, factor: 1 };
  const hasFormulaChange = cellDiffs.some((c) => c.formulaChanged);
  const hasValueChange = cellDiffs.some((c) => c.valueChanged);
  const tags: string[] = [];
  if (moved) tags.push("moved");
  if (specDiffs.length > 0) tags.push("spec_changed", "needs_review");
  if (!unitCheck.compatible) tags.push("unit_changed", "needs_review");
  else if (unitCheck.converted) tags.push("unit_converted");
  if (hasFormulaChange) tags.push("formula_changed");
  if (hasValueChange) tags.push("modified");

  const rateTransferAllowed = specDiffs.length === 0 && unitCheck.compatible;
  const rateTransferBlockReason = !unitCheck.compatible
    ? `وحدة القياس غير متوافقة (${lUnit} ← ${rUnit})`
    : specDiffs.length > 0
      ? `تغير فني (${specDiffs.map((d) => `${d.field}: ${d.before}←${d.after}`).join("، ")})`
      : undefined;

  const impact = computeRowFinancialImpact({
    q0,
    p0,
    q1,
    p1,
    isEquivalent: rateTransferAllowed,
    unitConversionFactor: unitCheck.factor,
  });

  let status: DiffGroup["status"] = "unchanged";
  if (hasFormulaChange && !hasValueChange) status = "formula_changed";
  else if (hasValueChange || specDiffs.length > 0 || !unitCheck.compatible) status = "modified";
  else if (moved) status = "moved";
  else tags.push("unchanged");

  return {
    id,
    status,
    tags: Array.from(new Set(tags)),
    matchBasis,
    confidence,
    leftRow,
    rightRow,
    keyValue,
    moved,
    cellDiffs,
    specDiffs,
    rateTransferAllowed,
    ...(rateTransferBlockReason ? { rateTransferBlockReason } : {}),
    quantityImpact: impact.quantityImpact,
    priceImpact: impact.priceImpact,
    additionImpact: 0,
    deletionImpact: 0,
    scopeChangeImpact: impact.scopeChangeImpact,
    netDelta: impact.netDelta,
  };
}

export function runCompareEngine(params: {
  leftWorkbook: CanonicalWorkbook;
  rightWorkbook: CanonicalWorkbook;
  config: CompareConfig;
  jobId?: string;
}): CompareResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const { leftWorkbook, rightWorkbook, config } = params;
  const leftSheet: CanonicalSheet | undefined =
    leftWorkbook.sheets.find((s) => s.name === config.leftSheetName) ?? leftWorkbook.sheets[0];
  const rightSheet: CanonicalSheet | undefined =
    rightWorkbook.sheets.find((s) => s.name === config.rightSheetName) ?? rightWorkbook.sheets[0];

  if (!leftSheet || !rightSheet) {
    throw new Error("تعذر العثور على ورقة العمل المحددة للمقارنة.");
  }

  const mappings =
    config.columnMappings.length > 0
      ? config.columnMappings
      : autoMapColumns(leftSheet, rightSheet);
  const descMap = mappings.find((m) => m.canonicalRole === "description_ar") ?? null;

  const usedLeft = new Set<number>();
  const usedRight = new Set<number>();
  const groups: DiffGroup[] = [];
  let seq = 1;

  // Tier 1a: Trusted lineageId
  const rightByLineage = new Map<string, CanonicalRow>();
  for (const r of rightSheet.rows) {
    if (r.lineageId) rightByLineage.set(r.lineageId, r);
  }
  for (let li = 0; li < leftSheet.rows.length; li++) {
    const lr = leftSheet.rows[li]!;
    if (!lr.lineageId) continue;
    const rr = rightByLineage.get(lr.lineageId);
    if (!rr || usedRight.has(rr.sourceRowIndex)) continue;
    const ri = rightSheet.rows.indexOf(rr);
    usedLeft.add(lr.sourceRowIndex);
    usedRight.add(rr.sourceRowIndex);
    groups.push(
      buildGroupFromPair({
        id: `cmp-${seq++}`,
        leftRow: lr,
        rightRow: rr,
        keyValue: buildRowKey(lr, config.keyColIndicesLeft) || lr.lineageId,
        matchBasis: "lineage",
        confidence: 1,
        mappings,
        config,
        moved: li !== ri,
      }),
    );
  }

  // Tier 1b: Exact unique key index (O(N) fast path for 3,000–20,000 rows!)
  const rightKeyBuckets = new Map<string, Array<{ row: CanonicalRow; pos: number }>>();
  rightSheet.rows.forEach((r, pos) => {
    if (usedRight.has(r.sourceRowIndex)) return;
    const k = buildRowKey(r, config.keyColIndicesRight);
    if (!k) return;
    const arr = rightKeyBuckets.get(k) ?? [];
    arr.push({ row: r, pos });
    rightKeyBuckets.set(k, arr);
  });

  leftSheet.rows.forEach((lr, li) => {
    if (usedLeft.has(lr.sourceRowIndex)) return;
    const k = buildRowKey(lr, config.keyColIndicesLeft);
    if (!k) return;
    const bucket = rightKeyBuckets.get(k);
    if (bucket && bucket.length === 1 && !usedRight.has(bucket[0]!.row.sourceRowIndex)) {
      usedLeft.add(lr.sourceRowIndex);
      usedRight.add(bucket[0]!.row.sourceRowIndex);
      groups.push(
        buildGroupFromPair({
          id: `cmp-${seq++}`,
          leftRow: lr,
          rightRow: bucket[0]!.row,
          keyValue: k,
          matchBasis: "exact_key",
          confidence: 1,
          mappings,
          config,
          moved: li !== bucket[0]!.pos,
        }),
      );
    }
  });

  // Tier 1c: Exact duplicate-key & keyless row matching by full row signature (same row index first, then FIFO).
  // Prevents identical repeated rows (e.g. repeated "NEW", "A.1.1" across ENTRANCE A/C/D, or Sub Total rows)
  // from falling into fuzzy matching and becoming false "ambiguous" / "deleted" / "added" diffs.
  const activeMappingsForSig = config.onlyMappedColumns
    ? mappings.filter((m) => m.leftColIndex !== null && m.rightColIndex !== null)
    : mappings;

  const rowContentSignature = (row: CanonicalRow, side: "left" | "right"): string =>
    activeMappingsForSig
      .map((m) => {
        const ci = side === "left" ? m.leftColIndex : m.rightColIndex;
        const c = ci !== null ? row.cells[ci] : undefined;
        if (!c) return "__ABSENT__";
        const raw = c.rawValue;
        let valTok: string;
        if (raw === null || raw === undefined || raw === "") {
          valTok = "";
        } else if (typeof raw === "number") {
          valTok = `N:${Number(raw.toFixed(6))}`;
        } else if (typeof raw === "boolean") {
          valTok = `B:${raw}`;
        } else {
          let s = String(raw);
          if (config.ignoreWhitespace) s = s.replace(/\s+/g, " ").trim();
          if (config.ignoreCase) s = s.toLowerCase();
          valTok = `S:${s}`;
        }
        const fTok = c.formula ? c.formula.trim().toUpperCase().replace(/\s+/g, "") : "";
        return `${valTok}|F:${fTok}`;
      })
      .join("\u001f");

  const rightExactBySig = new Map<string, Array<{ row: CanonicalRow; pos: number }>>();
  rightSheet.rows.forEach((rr, ri) => {
    if (usedRight.has(rr.sourceRowIndex)) return;
    const sig = rowContentSignature(rr, "right");
    const list = rightExactBySig.get(sig) ?? [];
    list.push({ row: rr, pos: ri });
    rightExactBySig.set(sig, list);
  });

  leftSheet.rows.forEach((lr, li) => {
    if (usedLeft.has(lr.sourceRowIndex)) return;
    const sig = rowContentSignature(lr, "left");
    const bucket = rightExactBySig.get(sig);
    if (!bucket || bucket.length === 0) return;
    let pickIdx = bucket.findIndex(
      (b) => !usedRight.has(b.row.sourceRowIndex) && b.row.sourceRowIndex === lr.sourceRowIndex,
    );
    if (pickIdx < 0) {
      pickIdx = bucket.findIndex((b) => !usedRight.has(b.row.sourceRowIndex));
    }
    if (pickIdx < 0) return;
    const picked = bucket[pickIdx]!;
    bucket.splice(pickIdx, 1);
    usedLeft.add(lr.sourceRowIndex);
    usedRight.add(picked.row.sourceRowIndex);
    const k = buildRowKey(lr, config.keyColIndicesLeft);
    groups.push(
      buildGroupFromPair({
        id: `cmp-${seq++}`,
        leftRow: lr,
        rightRow: picked.row,
        keyValue: k || `Row ${lr.sourceRowIndex + 1}`,
        matchBasis: k ? "exact_key" : "lcs",
        confidence: 1,
        mappings,
        config,
        moved: li !== picked.pos,
      }),
    );
  });

  // Tier 2: Context-aware fuzzy matching (only on remaining unmatched rows)
  const remLeft = leftSheet.rows.filter((r) => !usedLeft.has(r.sourceRowIndex));
  const remRightPool = () => rightSheet.rows.filter((r) => !usedRight.has(r.sourceRowIndex));

  if (descMap && remLeft.length <= 400) {
    for (const lr of remLeft) {
      const lText = cellText(lr, descMap.leftColIndex);
      if (!lText.trim()) continue;
      const scored = remRightPool()
        .map((rr) => ({
          row: rr,
          score: jaccard(lText, cellText(rr, descMap.rightColIndex)),
        }))
        .filter((x) => x.score >= 0.55)
        .sort((a, b) => b.score - a.score);

      if (scored.length === 1 && scored[0]!.score >= 0.72) {
        usedLeft.add(lr.sourceRowIndex);
        usedRight.add(scored[0]!.row.sourceRowIndex);
        groups.push(
          buildGroupFromPair({
            id: `cmp-${seq++}`,
            leftRow: lr,
            rightRow: scored[0]!.row,
            keyValue: buildRowKey(lr, config.keyColIndicesLeft) || lText.slice(0, 24),
            matchBasis: "fuzzy",
            confidence: Number(scored[0]!.score.toFixed(2)),
            mappings,
            config,
            moved: true,
          }),
        );
      } else if (scored.length >= 2 && Math.abs(scored[0]!.score - scored[1]!.score) < 0.15) {
        usedLeft.add(lr.sourceRowIndex);
        groups.push(
          buildGroupFromPair({
            id: `cmp-${seq++}`,
            leftRow: lr,
            rightRow: null,
            keyValue: buildRowKey(lr, config.keyColIndicesLeft) || lText.slice(0, 24),
            matchBasis: "none",
            confidence: Number(scored[0]!.score.toFixed(2)),
            mappings,
            config,
            moved: false,
            forcedStatus: "ambiguous",
          }),
        );
      }
    }
  }

  // Remaining deleted rows
  for (const lr of leftSheet.rows) {
    if (usedLeft.has(lr.sourceRowIndex)) continue;
    groups.push(
      buildGroupFromPair({
        id: `cmp-${seq++}`,
        leftRow: lr,
        rightRow: null,
        keyValue: buildRowKey(lr, config.keyColIndicesLeft) || `Row ${lr.sourceRowIndex + 1}`,
        matchBasis: "none",
        confidence: 1,
        mappings,
        config,
        moved: false,
      }),
    );
  }

  // Remaining added rows
  for (const rr of rightSheet.rows) {
    if (usedRight.has(rr.sourceRowIndex)) continue;
    groups.push(
      buildGroupFromPair({
        id: `cmp-${seq++}`,
        leftRow: null,
        rightRow: rr,
        keyValue: buildRowKey(rr, config.keyColIndicesRight) || `Row ${rr.sourceRowIndex + 1}`,
        matchBasis: "none",
        confidence: 1,
        mappings,
        config,
        moved: false,
      }),
    );
  }

  // Aggregate counters
  let unchangedRows = 0;
  let addedRows = 0;
  let deletedRows = 0;
  let modifiedRows = 0;
  let formulaChangedRows = 0;
  let movedRows = 0;
  let ambiguousRows = 0;
  let conflictRows = 0;
  let changedCells = 0;
  let baseTotal = 0;
  let newTotal = 0;
  let quantityImpact = 0;
  let priceImpact = 0;
  let additionImpact = 0;
  let deletionImpact = 0;
  let scopeChangeImpact = 0;

  const qtyMap = mappings.find((m) => m.canonicalRole === "quantity");
  const rateMap = mappings.find((m) => m.canonicalRole === "unit_price");

  for (const g of groups) {
    if (g.status === "unchanged") unchangedRows++;
    else if (g.status === "added") addedRows++;
    else if (g.status === "deleted") deletedRows++;
    else if (g.status === "formula_changed") formulaChangedRows++;
    else if (g.status === "moved") movedRows++;
    else if (g.status === "ambiguous") ambiguousRows++;
    else if (g.status === "conflict") conflictRows++;
    else modifiedRows++;

    changedCells += g.cellDiffs.filter((c) => c.valueChanged || c.formulaChanged).length;

    const lq = cellNum(g.leftRow, qtyMap?.leftColIndex ?? null);
    const lp = cellNum(g.leftRow, rateMap?.leftColIndex ?? null);
    const rq = cellNum(g.rightRow, qtyMap?.rightColIndex ?? null);
    const rp = cellNum(g.rightRow, rateMap?.rightColIndex ?? null);
    if (lq !== null && lp !== null) baseTotal += r2(lq * lp);
    if (rq !== null && rp !== null) newTotal += r2(rq * rp);

    quantityImpact += g.quantityImpact;
    priceImpact += g.priceImpact;
    additionImpact += g.additionImpact;
    deletionImpact += g.deletionImpact;
    scopeChangeImpact += g.scopeChangeImpact;
  }

  baseTotal = r2(baseTotal);
  newTotal = r2(newTotal);
  quantityImpact = r2(quantityImpact);
  priceImpact = r2(priceImpact);
  additionImpact = r2(additionImpact);
  deletionImpact = r2(deletionImpact);
  scopeChangeImpact = r2(scopeChangeImpact);
  const netVariance = r2(newTotal - baseTotal);
  const explained = r2(quantityImpact + priceImpact + additionImpact + deletionImpact + scopeChangeImpact);

  const counters: DiffSummaryCounters = {
    totalGroups: groups.length,
    unchangedRows,
    addedRows,
    deletedRows,
    modifiedRows,
    formulaChangedRows,
    movedRows,
    ambiguousRows,
    conflictRows,
    changedCells,
    baseTotal,
    newTotal,
    quantityImpact,
    priceImpact,
    additionImpact,
    deletionImpact,
    scopeChangeImpact,
    netVariance,
    variancePct: baseTotal > 0 ? r2((netVariance / baseTotal) * 100) : null,
    reconciled: Math.abs(netVariance - explained) <= 0.01,
  };

  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    jobId: params.jobId || `job-${Date.now()}`,
    leftFileName: leftWorkbook.fileName,
    rightFileName: rightWorkbook.fileName,
    leftSheetName: leftSheet.name,
    rightSheetName: rightSheet.name,
    elapsedMs: Math.round(t1 - t0),
    counters,
    groups,
    warnings: [...leftWorkbook.warnings, ...rightWorkbook.warnings],
  };
}
