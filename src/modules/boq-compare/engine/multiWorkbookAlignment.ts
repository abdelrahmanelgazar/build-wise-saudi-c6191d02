/**
 * Multi-Workbook Alignment Engine (V3.2.3 R1.1 + R1.2):
 * Aligns 2, 3, 4, 5+ Excel workbooks side-by-side using single or composite keys per pane.
 * - R1.1: Compares across the UNION of logical fields (`WorkbookColumnMapping` or auto-inferred
 *   from sheet headers + `inferCanonicalRole`), never physical `colIndex` alone, so reordered
 *   columns emit 0 false differences and preserve each pane's original `colIndices` & `cellAddresses`.
 * - Tracks simultaneous `flags` (`value`, `formula`, `format`, `comment`, `added`, `missing`, `ambiguous`)
 *   and distinct cell states (`present`, `blank`, `missingRow`, `missingColumn`, `missingCell`, `unknown`).
 * - Disambiguates duplicate headers as `custom:<normHeader>#<occurrence>` with explicit warnings.
 * - R1.2: Unit-aware and currency-aware price normalization via `resolveUnitConversion()`,
 *   blocking lowest/highest ranking when units are missing/incompatible, currencies mismatch,
 *   or keys are duplicate/ambiguous.
 * - ZERO truncation: every single difference is returned in `diffItems`.
 */

import { resolveUnitConversion } from "../../../lib/boq-revisions/matcher";
import type { CanonicalCell, CanonicalRow, CanonicalSheet, CanonicalWorkbook } from "../types/canonical";
import type { LogicalFieldId, WorkbookColumnMapping } from "../types/config";
import { normalizeFormulaLiteral } from "./formulaNormalizer";
import { inferCanonicalRole } from "./headerDetector";

export interface MultiWorkbookPaneConfig {
  id: string;
  workbook: CanonicalWorkbook;
  sheetName: string;
  keyCols: number[];
  valueCol: number;
  /** Optional R1.1/R1.2 logical mapping; when omitted, inferred from headers without colliding reordered columns. */
  columnMapping?: WorkbookColumnMapping;
  unitCol?: number | null;
  currency?: string;
}

export type MultiWorkbookSlotStatus =
  | "identical"
  | "modified"
  | "added"
  | "missing"
  | "ambiguous";

export type MultiWorkbookDiffKind =
  | "value"
  | "formula"
  | "format"
  | "comment"
  | "added"
  | "missing"
  | "ambiguous";

export type MultiWorkbookDiffFlag =
  | "value"
  | "formula"
  | "format"
  | "comment"
  | "added"
  | "missing"
  | "ambiguous";

export type MultiWorkbookCellState =
  | "present"
  | "blank"
  | "missingRow"
  | "missingColumn"
  | "missingCell"
  | "unknown";

export interface MultiWorkbookSlot {
  slotIndex: number;
  keyValue: string;
  itemLabel: string;
  status: MultiWorkbookSlotStatus;
  needsManualReview: boolean;
  rowsByPane: Array<CanonicalRow | null>;
  /** Optional 0-based index into each pane's active `sheet.rows` (populated when dehydrated by Web Worker). */
  rowIndicesByPane?: Array<number | null> | undefined;
  changedCols: Set<number>;
  formulaChangedCols: Set<number>;
  changedFields: Set<string>;
  paneValues: Array<number | null>;
  normalizedPrices: Array<number | null>;
  units: Array<string | null>;
  rankingBlockedReason: string | null;
  lowestPaneIdx: number | null;
  highestPaneIdx: number | null;
}

export interface MultiWorkbookDiffItem {
  id: string;
  slotIndex: number;
  keyValue: string;
  itemLabel: string;
  status: MultiWorkbookSlotStatus;
  kind: MultiWorkbookDiffKind;
  /** Simultaneous change flags so a cell changing value+formula+format+comment appears in ALL filters yet counts ONCE. */
  flags: MultiWorkbookDiffFlag[];
  /** Logical field identifier when aligned by columnMapping (e.g. "unit_price", "unit", "custom:notes"). */
  fieldId: string;
  /** Physical 0-based colIndex in reference pane (backward compatibility). */
  colIndex: number | null;
  /** Per-pane 0-based physical colIndex so reordered columns jump to the exact original column per pane. */
  colIndices: Array<number | null>;
  colLabel: string;
  formulaChanged: boolean;
  formatChanged: boolean;
  commentChanged: boolean;
  cellAddresses: Array<string | null>;
  displayValues: string[];
  rawValues: Array<string | number | boolean | null>;
  formulas: Array<string | null>;
  formats: Array<string | null>;
  comments: Array<string | null>;
  cellStates: MultiWorkbookCellState[];
  units: Array<string | null>;
  normalizedPrices: Array<number | null>;
  rankingBlockedReason: string | null;
  lowestPaneIdx: number | null;
  highestPaneIdx: number | null;
}

export interface MultiWorkbookAlignment {
  slots: MultiWorkbookSlot[];
  diffItems: MultiWorkbookDiffItem[];
  paneRowToSlot: Array<Map<number, number>>;
  maxColsPerPane: number[];
  logicalFields: Array<{ fieldId: string; label: string; colIndices: Array<number | null> }>;
  resolvedMappings: WorkbookColumnMapping[];
  confirmedDuplicateHeaders: boolean;
  duplicateHeaderWarnings: string[];
  warnings: string[];
  counters: {
    totalSlots: number;
    identical: number;
    modified: number;
    added: number;
    missing: number;
    ambiguous: number;
    totalDiffItems: number;
    formulaDiffs: number;
    formatDiffs: number;
    commentDiffs: number;
  };
  elapsedMs: number;
}

interface ResolvedPaneMapping {
  mapping: WorkbookColumnMapping;
  fieldToCol: Map<string, number>;
  colToField: Map<number, string>;
  fieldOrder: string[];
  fieldLabels: Map<string, string>;
  keyCols: number[];
  valueCol: number | null;
  priceFieldId: string | null;
  unitCol: number | null;
  currency: string | null;
  duplicateHeaderWarnings: string[];
  confirmedDuplicateHeaders: boolean;
}

function getPaneSheet(cfg: MultiWorkbookPaneConfig): CanonicalSheet | null {
  return cfg.workbook.sheets.find((s) => s.name === cfg.sheetName) ?? cfg.workbook.sheets[0] ?? null;
}

function colIndexToLetterLocal(idx: number): string {
  let n = idx;
  let result = "";
  do {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return result;
}

function normalizeHeaderText(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function resolvePaneMapping(
  pane: MultiWorkbookPaneConfig,
  sheet: CanonicalSheet | null,
): ResolvedPaneMapping {
  const fieldToCol = new Map<string, number>();
  const colToField = new Map<number, string>();
  const fieldOrder: string[] = [];
  const fieldLabels = new Map<string, string>();
  const duplicateHeaderWarnings: string[] = [];
  let confirmedDuplicateHeaders = true;

  const explicit = pane.columnMapping;

  // Scan sheet headers to detect unconfirmed duplicate headers regardless of mapping mode
  const rawHeaders = sheet?.headers ?? [];
  const headerOcc = new Map<string, number[]>();
  const originCol = sheet?.originColIndex ?? 0;

  if (explicit) {
    const byFieldEntries = Object.entries(explicit.byField);
    for (const [fId, cIdx] of byFieldEntries) {
      if (cIdx === null || cIdx === undefined || cIdx < 0) continue;
      fieldToCol.set(fId, cIdx);
      if (!colToField.has(cIdx)) colToField.set(cIdx, fId);
      fieldOrder.push(fId);
      fieldLabels.set(fId, rawHeaders[cIdx]?.trim() || fId);
    }

    // Check duplicate normalized headers among mapped columns unless explicitly confirmed
    for (let c = 0; c < rawHeaders.length; c += 1) {
      const norm = normalizeHeaderText(rawHeaders[c] ?? "");
      if (!norm) continue;
      const arr = headerOcc.get(norm) ?? [];
      arr.push(c);
      headerOcc.set(norm, arr);
    }
    if (explicit.confirmedDuplicateHeaders !== true) {
      for (const [, cols] of headerOcc.entries()) {
        if (cols.length > 1) {
          confirmedDuplicateHeaders = false;
          const label = rawHeaders[cols[0]!]?.trim() || "";
          duplicateHeaderWarnings.push(
            `عمود مكرر «${label}» في «${pane.workbook.fileName}» (الأعمدة ${cols.map((x) => colIndexToLetterLocal(x)).join("، ")}) — يتطلب تأكيد التعيين.`,
          );
        }
      }
      if (explicit.confirmedDuplicateHeaders === false) {
        confirmedDuplicateHeaders = false;
      }
    }

    const mappedKeyCols = explicit.keyFields
      .map((f) => explicit.byField[f])
      .filter((c): c is number => typeof c === "number" && c >= 0);
    const keyCols = mappedKeyCols.length > 0 ? mappedKeyCols : pane.keyCols.length > 0 ? pane.keyCols : [0];
    const priceField = explicit.priceField ?? "unit_price";
    const explicitPriceCol = explicit.byField[priceField];
    const valueCol: number | null =
      explicitPriceCol !== undefined
        ? (typeof explicitPriceCol === "number" && explicitPriceCol >= 0 ? explicitPriceCol : null)
        : pane.valueCol;
    const unitField = explicit.unitField ?? "unit";
    const unitCol =
      explicit.byField[unitField] !== undefined
        ? explicit.byField[unitField] ?? null
        : pane.unitCol !== undefined
          ? pane.unitCol
          : fieldToCol.get("unit") ?? null;
    const priceFieldId =
      valueCol !== null ? (colToField.get(valueCol) ?? priceField) : priceField;
    const currency =
      explicit.currency?.trim().toUpperCase() || pane.currency?.trim().toUpperCase() || null;

    return {
      mapping: explicit,
      fieldToCol,
      colToField,
      fieldOrder,
      fieldLabels,
      keyCols,
      valueCol,
      priceFieldId,
      unitCol,
      currency,
      duplicateHeaderWarnings,
      confirmedDuplicateHeaders,
    };
  }

  // Auto-infer logical mapping from sheet.headers + inferCanonicalRole
  const maxC = Math.max(
    rawHeaders.length,
    sheet?.colCount ?? 0,
    ...pane.keyCols.map((c) => c + 1),
    pane.valueCol + 1,
    (pane.unitCol ?? -1) + 1,
    1,
  );

  // Determine which columns actually exist (avoid phantom pre-origin columns with no cells)
  const activeCols: number[] = [];
  for (let c = 0; c < maxC; c += 1) {
    const isPreOrigin = originCol > 0 && c < originCol;
    const isTrailingBeyondHeaders = c >= rawHeaders.length;
    if (isPreOrigin || isTrailingBeyondHeaders) {
      const referenced =
        pane.keyCols.includes(c) ||
        pane.valueCol === c ||
        pane.unitCol === c ||
        (sheet?.rows.some((r) => r.cells[c] !== undefined) ?? false);
      if (!referenced) continue;
    }
    activeCols.push(c);
  }

  const headerCounts = new Map<string, number>();
  for (const c of activeCols) {
    const norm = normalizeHeaderText(rawHeaders[c] ?? "");
    if (!norm) continue;
    headerCounts.set(norm, (headerCounts.get(norm) ?? 0) + 1);
  }

  const seenNormOcc = new Map<string, number>();
  const usedFields = new Set<string>();

  for (const c of activeCols) {
    const rawHeader = (rawHeaders[c] ?? "").trim();
    const norm = normalizeHeaderText(rawHeader);
    const occ = norm ? (seenNormOcc.get(norm) ?? 0) + 1 : 1;
    if (norm) seenNormOcc.set(norm, occ);

    const totalDupCount = norm ? (headerCounts.get(norm) ?? 1) : 1;
    const role = rawHeader ? inferCanonicalRole(rawHeader) : "other";

    let fieldId: string;
    if (occ > 1 && norm) {
      fieldId = `custom:${norm}#${occ}`;
    } else if (role !== "other" && !usedFields.has(role)) {
      fieldId = role;
    } else if (norm) {
      const baseCustom = `custom:${norm}`;
      fieldId = usedFields.has(baseCustom) ? `custom:${norm}#${occ}` : baseCustom;
    } else {
      fieldId = `col:${c}`;
    }

    while (usedFields.has(fieldId)) {
      fieldId = `${fieldId}#${c}`;
    }

    if (totalDupCount > 1 && occ === 2 && norm) {
      confirmedDuplicateHeaders = false;
      duplicateHeaderWarnings.push(
        `تم اكتشاف عمود مكرر «${rawHeader}» في «${pane.workbook.fileName}» (${totalDupCount} مرات) — تم فصله إلى «${fieldId}» دون دمج صامت.`,
      );
    }

    usedFields.add(fieldId);
    fieldToCol.set(fieldId, c);
    colToField.set(c, fieldId);
    fieldOrder.push(fieldId);
    fieldLabels.set(fieldId, rawHeader || colIndexToLetterLocal(c));
  }

  const keyCols = pane.keyCols.length > 0 ? pane.keyCols : [0];
  const keyFields: LogicalFieldId[] = keyCols.map(
    (c) => (colToField.get(c) ?? `custom:col_${c}`) as LogicalFieldId,
  );
  const valueCol = pane.valueCol;
  const priceFieldId = colToField.get(valueCol) ?? null;
  const unitCol =
    pane.unitCol !== undefined ? pane.unitCol : fieldToCol.get("unit") ?? null;
  const currency = pane.currency?.trim().toUpperCase() || null;

  const byField: Record<string, number | null> = {};
  for (const [fId, cIdx] of fieldToCol.entries()) {
    byField[fId] = cIdx;
  }

  const mapping: WorkbookColumnMapping = {
    paneId: pane.id,
    sheetName: sheet?.name ?? pane.sheetName,
    headerRow0: sheet?.headerRowIndex ?? 0,
    byField,
    keyFields,
    ...(unitCol !== null && colToField.get(unitCol)
      ? { unitField: colToField.get(unitCol) as LogicalFieldId }
      : {}),
    ...(priceFieldId ? { priceField: priceFieldId as LogicalFieldId } : {}),
    ...(currency ? { currency } : {}),
    confirmedDuplicateHeaders,
  };

  return {
    mapping,
    fieldToCol,
    colToField,
    fieldOrder,
    fieldLabels,
    keyCols,
    valueCol,
    priceFieldId,
    unitCol,
    currency,
    duplicateHeaderWarnings,
    confirmedDuplicateHeaders,
  };
}

function buildRowKey(row: CanonicalRow, keyCols: number[]): { key: string; norm: string; isBlank: boolean } {
  const cols = keyCols.length > 0 ? keyCols : [0];
  const parts = cols.map((c) => String(row.cells[c]?.rawValue ?? row.cells[c]?.displayText ?? "").trim());
  const isBlank = parts.some((p) => p.length === 0);
  // Display label uses " | ", while collision-proof internal key uses JSON.stringify tuple!
  const key = parts.join(" | ");
  const norm = JSON.stringify(parts.map((p) => p.toLowerCase()));
  return { key, norm, isBlank };
}

function parseNumericCell(row: CanonicalRow | null, colIdx: number | null): number | null {
  if (!row || colIdx === null || colIdx < 0) return null;
  const raw = row.cells[colIdx]?.rawValue;
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const n = Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function extractUnitCell(row: CanonicalRow | null, unitCol: number | null): string | null {
  if (!row || unitCol === null || unitCol < 0) return null;
  const cell = row.cells[unitCol];
  if (!cell) return null;
  const raw = String(cell.rawValue ?? cell.displayText ?? "").trim();
  return raw.length > 0 ? raw : null;
}

function normalizeFormula(cell: CanonicalCell | undefined): string {
  if (!cell?.formula) return "";
  return normalizeFormulaLiteral(cell.formula) ?? "";
}

function formatSignature(cell: CanonicalCell | undefined): string {
  if (!cell) return "";
  const nf = (cell.numFmt ?? cell.style?.numFmt ?? "").trim();
  const s = cell.style;
  if (!s) return nf;
  const sig = `${nf}|${s.fillHex ?? ""}|${s.fontHex ?? ""}|${s.bold ? "1" : ""}|${s.borderStyle ?? ""}|${s.alignment ?? ""}`;
  return sig === "|||||" ? "" : sig;
}

function formatDisplay(cell: CanonicalCell | undefined): string | null {
  if (!cell) return null;
  const parts: string[] = [];
  const nf = (cell.numFmt ?? cell.style?.numFmt ?? "").trim();
  if (nf) parts.push(nf);
  if (cell.style?.bold) parts.push("bold");
  if (cell.style?.fillHex) parts.push(`fill:${cell.style.fillHex}`);
  if (cell.style?.fontHex) parts.push(`font:${cell.style.fontHex}`);
  if (cell.style?.borderStyle) parts.push(`border:${cell.style.borderStyle}`);
  if (cell.style?.alignment) parts.push(`align:${cell.style.alignment}`);
  return parts.length > 0 ? parts.join(" | ") : null;
}

function commentSignature(cell: CanonicalCell | undefined): string {
  return (cell?.comment ?? "").trim();
}

/**
 * Distinct token for value comparison so missingColumn, absent (missingCell), blank (""), and zero (0) NEVER collide!
 */
function valueSignature(cell: CanonicalCell | undefined, colMapped: boolean): string {
  if (!colMapped) return "__MISSING_COL__";
  if (!cell) return "__ABSENT__";
  if (cell.rawValue === null || cell.rawValue === undefined || cell.rawValue === "") return "__EMPTY__";
  if (typeof cell.rawValue === "number") return `N:${cell.rawValue}`;
  if (typeof cell.rawValue === "boolean") return `B:${cell.rawValue}`;
  return `S:${cell.rawValue.trim()}`;
}

function classifyCellState(
  row: CanonicalRow | null,
  colIdx: number | null,
  cell: CanonicalCell | undefined,
): MultiWorkbookCellState {
  if (!row) return "missingRow";
  if (colIdx === null) return "missingColumn";
  if (!cell) return "missingCell";
  if (
    (cell.rawValue === null || cell.rawValue === undefined || cell.rawValue === "") &&
    !cell.formula
  ) {
    return "blank";
  }
  return "present";
}

function formatCellDisplay(
  row: CanonicalRow | null,
  colIdx: number | null,
  cell: CanonicalCell | undefined,
): string {
  if (!row) return "غائب";
  if (colIdx === null) return "عمود غير موجود";
  if (!cell) return "غائب";
  if (cell.rawValue === null || cell.rawValue === undefined || cell.rawValue === "") {
    return cell.formula ? cell.formula : "فارغ";
  }
  return cell.displayText;
}

function pickRowLabel(row: CanonicalRow | null, keyValue: string): string {
  if (!row) return keyValue || "—";
  const textCell = Object.values(row.cells).find(
    (c) => c && typeof c.rawValue === "string" && c.rawValue.trim().length > 1 && c.rawValue.trim() !== keyValue,
  );
  return textCell ? textCell.displayText.slice(0, 50) : keyValue || `Row ${row.sourceRowIndex + 1}`;
}

function evaluateSlotPricing(params: {
  rowsByPane: Array<CanonicalRow | null>;
  resolvedMappings: ResolvedPaneMapping[];
  refIdx: number;
  hasAnyUnitCol: boolean;
}): {
  paneValues: Array<number | null>;
  normalizedPrices: Array<number | null>;
  units: Array<string | null>;
  lowestPaneIdx: number | null;
  highestPaneIdx: number | null;
  rankingBlockedReason: string | null;
} {
  const { rowsByPane, resolvedMappings, refIdx, hasAnyUnitCol } = params;
  const paneCount = rowsByPane.length;
  const paneValues = rowsByPane.map((r, pIdx) =>
    parseNumericCell(r, resolvedMappings[pIdx]!.valueCol),
  );
  const units = rowsByPane.map((r, pIdx) =>
    extractUnitCell(r, resolvedMappings[pIdx]!.unitCol),
  );
  const normalizedPrices: Array<number | null> = Array.from({ length: paneCount }, () => null);

  const pricedIndices: number[] = [];
  for (let p = 0; p < paneCount; p += 1) {
    if (paneValues[p] !== null) pricedIndices.push(p);
  }

  if (pricedIndices.length < 2) {
    for (const p of pricedIndices) normalizedPrices[p] = paneValues[p]!;
    return {
      paneValues,
      normalizedPrices,
      units,
      lowestPaneIdx: null,
      highestPaneIdx: null,
      rankingBlockedReason: null,
    };
  }

  // 1) Currency integrity check across priced panes
  const currencies = new Set<string>();
  for (const p of pricedIndices) {
    const cur = resolvedMappings[p]!.currency;
    if (cur) currencies.add(cur);
  }
  if (currencies.size > 1) {
    return {
      paneValues,
      normalizedPrices,
      units,
      lowestPaneIdx: null,
      highestPaneIdx: null,
      rankingBlockedReason: `اختلاف العملة بين العروض (${Array.from(currencies).join(" ↔ ")})`,
    };
  }

  // 2) Unit integrity & normalization when unit columns exist in any pane
  if (hasAnyUnitCol) {
    const missingUnitPanes = pricedIndices.filter((p) => !units[p]);
    if (missingUnitPanes.length > 0) {
      return {
        paneValues,
        normalizedPrices,
        units,
        lowestPaneIdx: null,
        highestPaneIdx: null,
        rankingBlockedReason: "وحدة القياس مفقودة في أحد العروض المسعّرة",
      };
    }

    const basisIdx = pricedIndices.includes(refIdx) ? refIdx : pricedIndices[0]!;
    const basisUnit = units[basisIdx]!;

    for (const p of pricedIndices) {
      const candidateUnit = units[p]!;
      const conv = resolveUnitConversion(basisUnit, candidateUnit);
      if (!conv.compatible || conv.factor === null || conv.factor <= 0) {
        return {
          paneValues,
          normalizedPrices: Array.from({ length: paneCount }, () => null),
          units,
          lowestPaneIdx: null,
          highestPaneIdx: null,
          rankingBlockedReason: `وحدات القياس غير متوافقة (${basisUnit} ↔ ${candidateUnit})`,
        };
      }
      const norm = paneValues[p]! / conv.factor;
      normalizedPrices[p] = Math.round((norm + Number.EPSILON) * 1_000_000) / 1_000_000;
    }
  } else {
    for (const p of pricedIndices) {
      normalizedPrices[p] = paneValues[p]!;
    }
  }

  const presentNorms = pricedIndices.map((idx) => ({ v: normalizedPrices[idx]!, idx }));
  const minV = Math.min(...presentNorms.map((x) => x.v));
  const maxV = Math.max(...presentNorms.map((x) => x.v));
  let lowestPaneIdx: number | null = null;
  let highestPaneIdx: number | null = null;
  if (Math.abs(maxV - minV) > 1e-6) {
    lowestPaneIdx = presentNorms.find((x) => x.v === minV)?.idx ?? null;
    highestPaneIdx = presentNorms.find((x) => x.v === maxV)?.idx ?? null;
  }

  return {
    paneValues,
    normalizedPrices,
    units,
    lowestPaneIdx,
    highestPaneIdx,
    rankingBlockedReason: null,
  };
}

export function buildMultiWorkbookAlignment(
  panes: MultiWorkbookPaneConfig[],
  referencePaneIdx = 0,
): MultiWorkbookAlignment {
  const t0 = performance.now();
  const paneCount = panes.length;
  const paneRowToSlot: Array<Map<number, number>> = Array.from({ length: paneCount }, () => new Map());
  const sheets = panes.map((p) => getPaneSheet(p));
  const maxColsPerPane = sheets.map((sh) => sh?.colCount ?? 1);

  if (paneCount === 0) {
    return {
      slots: [],
      diffItems: [],
      paneRowToSlot,
      maxColsPerPane,
      logicalFields: [],
      resolvedMappings: [],
      confirmedDuplicateHeaders: true,
      duplicateHeaderWarnings: [],
      warnings: [],
      counters: {
        totalSlots: 0,
        identical: 0,
        modified: 0,
        added: 0,
        missing: 0,
        ambiguous: 0,
        totalDiffItems: 0,
        formulaDiffs: 0,
        formatDiffs: 0,
        commentDiffs: 0,
      },
      elapsedMs: 0,
    };
  }

  const refIdx = Math.max(0, Math.min(paneCount - 1, referencePaneIdx));
  const resolvedMappings = panes.map((p, idx) => resolvePaneMapping(p, sheets[idx] ?? null));
  const hasAnyUnitCol = resolvedMappings.some((m) => m.unitCol !== null);

  const duplicateHeaderWarnings: string[] = [];
  let confirmedDuplicateHeaders = true;
  for (const rm of resolvedMappings) {
    if (!rm.confirmedDuplicateHeaders) confirmedDuplicateHeaders = false;
    for (const w of rm.duplicateHeaderWarnings) duplicateHeaderWarnings.push(w);
  }
  const warnings = [...duplicateHeaderWarnings];

  // Build union of logical fields ordered reference-first, then remaining panes
  const logicalFieldIds: string[] = [];
  const seenFieldIds = new Set<string>();
  const addPaneFields = (rm: ResolvedPaneMapping) => {
    for (const fId of rm.fieldOrder) {
      if (!seenFieldIds.has(fId)) {
        seenFieldIds.add(fId);
        logicalFieldIds.push(fId);
      }
    }
  };
  addPaneFields(resolvedMappings[refIdx]!);
  for (let p = 0; p < paneCount; p += 1) {
    if (p !== refIdx) addPaneFields(resolvedMappings[p]!);
  }

  const logicalFields = logicalFieldIds.map((fieldId) => {
    const colIndices = resolvedMappings.map((rm) => {
      const c = rm.fieldToCol.get(fieldId);
      return c !== undefined ? c : null;
    });
    const label =
      resolvedMappings[refIdx]!.fieldLabels.get(fieldId) ??
      resolvedMappings.map((rm) => rm.fieldLabels.get(fieldId)).find(Boolean) ??
      fieldId;
    return { fieldId, label, colIndices };
  });

  const fieldCount = logicalFields.length;
  const fieldColMatrix: Array<Array<number | null>> = logicalFields.map((lf) => lf.colIndices);
  const refPriceFieldId = resolvedMappings[refIdx]!.priceFieldId;

  const paneUniqueMaps: Array<Map<string, { key: string; row: CanonicalRow }>> = [];
  const paneDuplicates: Array<Set<string>> = [];
  const paneAmbiguousRows: Array<Array<{ key: string; row: CanonicalRow; isBlank: boolean }>> = [];
  const orderedUniqueKeys: string[] = [];
  const seenUniqueKeys = new Set<string>();

  for (let p = 0; p < paneCount; p += 1) {
    const sh = sheets[p];
    const keyCols = resolvedMappings[p]!.keyCols;
    const counts = new Map<string, number>();
    const entries: Array<{ key: string; norm: string; isBlank: boolean; row: CanonicalRow }> = [];

    for (const row of sh?.rows ?? []) {
      const { key, norm, isBlank } = buildRowKey(row, keyCols);
      if (!isBlank) counts.set(norm, (counts.get(norm) ?? 0) + 1);
      entries.push({ key, norm, isBlank, row });
    }

    const dupSet = new Set<string>();
    for (const [norm, cnt] of counts.entries()) {
      if (cnt > 1) dupSet.add(norm);
    }

    const uniqueMap = new Map<string, { key: string; row: CanonicalRow }>();
    const ambigRows: Array<{ key: string; row: CanonicalRow; isBlank: boolean }> = [];

    for (const e of entries) {
      if (e.isBlank || dupSet.has(e.norm)) {
        ambigRows.push({
          key: e.isBlank ? `(فارغ — صف ${e.row.sourceRowIndex + 1})` : e.key,
          row: e.row,
          isBlank: e.isBlank,
        });
      } else {
        uniqueMap.set(e.norm, { key: e.key, row: e.row });
        if (!seenUniqueKeys.has(e.norm)) {
          seenUniqueKeys.add(e.norm);
          orderedUniqueKeys.push(e.norm);
        }
      }
    }

    paneUniqueMaps.push(uniqueMap);
    paneDuplicates.push(dupSet);
    paneAmbiguousRows.push(ambigRows);
  }

  const globalDuplicateNorms = new Set<string>();
  for (const s of paneDuplicates) for (const k of s) globalDuplicateNorms.add(k);

  const slots: MultiWorkbookSlot[] = [];
  const diffItems: MultiWorkbookDiffItem[] = [];
  const counters = {
    totalSlots: 0,
    identical: 0,
    modified: 0,
    added: 0,
    missing: 0,
    ambiguous: 0,
    totalDiffItems: 0,
    formulaDiffs: 0,
    formatDiffs: 0,
    commentDiffs: 0,
  };

  // 1) Safely aligned unique keys
  for (const norm of orderedUniqueKeys) {
    if (globalDuplicateNorms.has(norm)) continue;
    const rowsByPane: Array<CanonicalRow | null> = panes.map(
      (_, pIdx) => paneUniqueMaps[pIdx]!.get(norm)?.row ?? null,
    );
    const keyValue =
      panes.map((_, pIdx) => paneUniqueMaps[pIdx]!.get(norm)?.key).find(Boolean) ?? norm;
    const firstRow = rowsByPane[refIdx] ?? rowsByPane.find(Boolean) ?? null;
    const itemLabel = pickRowLabel(firstRow, keyValue);

    const pricing = evaluateSlotPricing({
      rowsByPane,
      resolvedMappings,
      refIdx,
      hasAnyUnitCol,
    });

    const refRow = rowsByPane[refIdx];
    const hasAll = rowsByPane.every(Boolean);
    const changedCols = new Set<number>();
    const formulaChangedCols = new Set<number>();
    const changedFields = new Set<string>();
    const slotIndex = slots.length;

    let status: MultiWorkbookSlotStatus = "identical";
    if (!refRow && rowsByPane.some(Boolean)) {
      status = "added";
      const valFieldColIndices = resolvedMappings.map((rm) => rm.valueCol);
      diffItems.push({
        id: `s${slotIndex}:added`,
        slotIndex,
        keyValue,
        itemLabel,
        status: "added",
        kind: "added",
        flags: ["added"],
        fieldId: refPriceFieldId ?? "__row__",
        colIndex: null,
        colIndices: valFieldColIndices,
        colLabel: "صف كامل",
        formulaChanged: false,
        formatChanged: false,
        commentChanged: false,
        cellAddresses: rowsByPane.map((r) => (r ? `R${r.sourceRowIndex + 1}` : null)),
        displayValues: rowsByPane.map((r, pIdx) => {
          const vc = resolvedMappings[pIdx]!.valueCol;
          return r ? (vc !== null ? r.cells[vc]?.displayText ?? "موجود" : "موجود") : "غائب";
        }),
        rawValues: rowsByPane.map((r, pIdx) => {
          const vc = resolvedMappings[pIdx]!.valueCol;
          return r && vc !== null ? r.cells[vc]?.rawValue ?? null : null;
        }),
        formulas: rowsByPane.map(() => null),
        formats: rowsByPane.map(() => null),
        comments: rowsByPane.map(() => null),
        cellStates: rowsByPane.map((r) => (r ? "present" : "missingRow")),
        units: pricing.units,
        normalizedPrices: pricing.normalizedPrices,
        rankingBlockedReason: pricing.rankingBlockedReason,
        lowestPaneIdx: pricing.lowestPaneIdx,
        highestPaneIdx: pricing.highestPaneIdx,
      });
    } else if (refRow && !hasAll) {
      status = "missing";
      const valFieldColIndices = resolvedMappings.map((rm) => rm.valueCol);
      diffItems.push({
        id: `s${slotIndex}:missing`,
        slotIndex,
        keyValue,
        itemLabel,
        status: "missing",
        kind: "missing",
        flags: ["missing"],
        fieldId: refPriceFieldId ?? "__row__",
        colIndex: null,
        colIndices: valFieldColIndices,
        colLabel: "صف كامل",
        formulaChanged: false,
        formatChanged: false,
        commentChanged: false,
        cellAddresses: rowsByPane.map((r) => (r ? `R${r.sourceRowIndex + 1}` : null)),
        displayValues: rowsByPane.map((r, pIdx) => {
          const vc = resolvedMappings[pIdx]!.valueCol;
          return r ? (vc !== null ? r.cells[vc]?.displayText ?? "موجود" : "موجود") : "مفقود";
        }),
        rawValues: rowsByPane.map((r, pIdx) => {
          const vc = resolvedMappings[pIdx]!.valueCol;
          return r && vc !== null ? r.cells[vc]?.rawValue ?? null : null;
        }),
        formulas: rowsByPane.map(() => null),
        formats: rowsByPane.map(() => null),
        comments: rowsByPane.map(() => null),
        cellStates: rowsByPane.map((r) => (r ? "present" : "missingRow")),
        units: pricing.units,
        normalizedPrices: pricing.normalizedPrices,
        rankingBlockedReason: pricing.rankingBlockedReason,
        lowestPaneIdx: pricing.lowestPaneIdx,
        highestPaneIdx: pricing.highestPaneIdx,
      });
    }

    // Count how many panes have this row
    let presentRowCount = 0;
    for (let p = 0; p < paneCount; p += 1) {
      if (rowsByPane[p] !== null) presentRowCount += 1;
    }

    if (presentRowCount >= 2) {
      // Compare across the UNION of logical fields (never physical colIndex alone!)
      for (let fIdx = 0; fIdx < fieldCount; fIdx += 1) {
        const colIndices = fieldColMatrix[fIdx]!;
        let firstValSig: string | undefined;
        let valueDiff = false;

        let firstFxSig: string | undefined;
        let formulaDiff = false;

        let firstFmtSig: string | undefined;
        let formatDiff = false;

        let firstCmtSig: string | undefined;
        let commentDiff = false;

        for (let p = 0; p < paneCount; p += 1) {
          const row = rowsByPane[p];
          if (!row) continue;
          const cIdx = colIndices[p]!;
          const colMapped = cIdx !== null;
          const cell = colMapped ? row.cells[cIdx] : undefined;

          const vSig = valueSignature(cell, colMapped);
          if (firstValSig === undefined) firstValSig = vSig;
          else if (vSig !== firstValSig) valueDiff = true;

          if (colMapped) {
            const fxSig = normalizeFormula(cell);
            if (firstFxSig === undefined) firstFxSig = fxSig;
            else if (fxSig !== firstFxSig) formulaDiff = true;

            const fmtSig = formatSignature(cell);
            if (firstFmtSig === undefined) firstFmtSig = fmtSig;
            else if (fmtSig !== firstFmtSig) formatDiff = true;

            const cmtSig = commentSignature(cell);
            if (firstCmtSig === undefined) firstCmtSig = cmtSig;
            else if (cmtSig !== firstCmtSig) commentDiff = true;
          }
        }

        if (!valueDiff && !formulaDiff && !formatDiff && !commentDiff) continue;

        const lf = logicalFields[fIdx]!;
        const refColIdx = colIndices[refIdx] ?? colIndices.find((c) => c !== null) ?? null;
        if (refColIdx !== null) changedCols.add(refColIdx);
        changedFields.add(lf.fieldId);

        if (formulaDiff) {
          if (refColIdx !== null) formulaChangedCols.add(refColIdx);
          counters.formulaDiffs += 1;
        }
        if (formatDiff) counters.formatDiffs += 1;
        if (commentDiff) counters.commentDiffs += 1;

        const flags: MultiWorkbookDiffFlag[] = [];
        if (valueDiff) flags.push("value");
        if (formulaDiff) flags.push("formula");
        if (formatDiff) flags.push("format");
        if (commentDiff) flags.push("comment");

        const kind: MultiWorkbookDiffKind = formulaDiff
          ? "formula"
          : valueDiff
            ? "value"
            : formatDiff
              ? "format"
              : "comment";

        const isPriceField =
          (refPriceFieldId !== null && lf.fieldId === refPriceFieldId) ||
          colIndices[refIdx] === resolvedMappings[refIdx]!.valueCol;

        const cellAddresses: Array<string | null> = new Array(paneCount);
        const displayValues: string[] = new Array(paneCount);
        const rawValues: Array<string | number | boolean | null> = new Array(paneCount);
        const formulas: Array<string | null> = new Array(paneCount);
        const formats: Array<string | null> = new Array(paneCount);
        const comments: Array<string | null> = new Array(paneCount);
        const cellStates: MultiWorkbookCellState[] = new Array(paneCount);

        for (let p = 0; p < paneCount; p += 1) {
          const r = rowsByPane[p]!;
          const c = colIndices[p]!;
          const cell = r && c !== null ? r.cells[c] : undefined;
          cellStates[p] = classifyCellState(r, c, cell);
          cellAddresses[p] =
            r && c !== null
              ? cell?.address ?? `${colIndexToLetterLocal(c)}${r.sourceRowIndex + 1}`
              : null;
          displayValues[p] = formatCellDisplay(r, c, cell);
          rawValues[p] = cell?.rawValue ?? null;
          formulas[p] = cell?.formula ?? null;
          formats[p] = formatDisplay(cell);
          comments[p] = cell?.comment ?? null;
        }

        diffItems.push({
          id: `s${slotIndex}:f${fIdx}`,
          slotIndex,
          keyValue,
          itemLabel,
          status: "modified",
          kind,
          flags,
          fieldId: lf.fieldId,
          colIndex: refColIdx,
          colIndices: [...colIndices],
          colLabel: lf.label,
          formulaChanged: formulaDiff,
          formatChanged: formatDiff,
          commentChanged: commentDiff,
          cellAddresses,
          displayValues,
          rawValues,
          formulas,
          formats,
          comments,
          cellStates,
          units: pricing.units,
          normalizedPrices: isPriceField ? pricing.normalizedPrices : Array.from({ length: paneCount }, () => null),
          rankingBlockedReason: isPriceField ? pricing.rankingBlockedReason : null,
          lowestPaneIdx: isPriceField ? pricing.lowestPaneIdx : null,
          highestPaneIdx: isPriceField ? pricing.highestPaneIdx : null,
        });
      }

      if (status === "identical" && changedFields.size > 0) {
        status = "modified";
      }
    }

    const slot: MultiWorkbookSlot = {
      slotIndex,
      keyValue,
      itemLabel,
      status,
      needsManualReview: false,
      rowsByPane,
      changedCols,
      formulaChangedCols,
      changedFields,
      paneValues: pricing.paneValues,
      normalizedPrices: pricing.normalizedPrices,
      units: pricing.units,
      rankingBlockedReason: pricing.rankingBlockedReason,
      lowestPaneIdx: pricing.lowestPaneIdx,
      highestPaneIdx: pricing.highestPaneIdx,
    };
    slots.push(slot);
    counters.totalSlots += 1;
    counters[slot.status] += 1;
    slot.rowsByPane.forEach((r, pIdx) => {
      if (r) paneRowToSlot[pIdx]!.set(r.sourceRowIndex, slot.slotIndex);
    });
  }

  // 2) Ambiguous duplicate / blank keys — NEVER auto-merged and NEVER price-ranked!
  const emitAmbiguous = (pIdx: number, keyLabel: string, row: CanonicalRow) => {
    const slotIndex = slots.length;
    const rowsByPane: Array<CanonicalRow | null> = Array.from({ length: paneCount }, () => null);
    rowsByPane[pIdx] = row;
    const paneValues = rowsByPane.map((r, i) => parseNumericCell(r, resolvedMappings[i]!.valueCol));
    const units = rowsByPane.map((r, i) => extractUnitCell(r, resolvedMappings[i]!.unitCol));
    const blockedReason = "مفتاح مكرر أو فارغ — يتطلب مراجعة يدوية";

    const slot: MultiWorkbookSlot = {
      slotIndex,
      keyValue: `${keyLabel} [${panes[pIdx]!.workbook.fileName} صف ${row.sourceRowIndex + 1}]`,
      itemLabel: pickRowLabel(row, keyLabel),
      status: "ambiguous",
      needsManualReview: true,
      rowsByPane,
      changedCols: new Set(),
      formulaChangedCols: new Set(),
      changedFields: new Set(),
      paneValues,
      normalizedPrices: Array.from({ length: paneCount }, () => null),
      units,
      rankingBlockedReason: blockedReason,
      lowestPaneIdx: null,
      highestPaneIdx: null,
    };
    slots.push(slot);
    counters.totalSlots += 1;
    counters.ambiguous += 1;
    paneRowToSlot[pIdx]!.set(row.sourceRowIndex, slotIndex);
    diffItems.push({
      id: `s${slotIndex}:ambig`,
      slotIndex,
      keyValue: slot.keyValue,
      itemLabel: slot.itemLabel,
      status: "ambiguous",
      kind: "ambiguous",
      flags: ["ambiguous"],
      fieldId: "__ambiguous__",
      colIndex: null,
      colIndices: resolvedMappings.map((rm) => rm.valueCol),
      colLabel: "مراجعة يدوية",
      formulaChanged: false,
      formatChanged: false,
      commentChanged: false,
      cellAddresses: rowsByPane.map((r) => (r ? `R${r.sourceRowIndex + 1}` : null)),
      displayValues: rowsByPane.map((r, i) => {
        const vc = resolvedMappings[i]!.valueCol;
        return r ? (vc !== null ? r.cells[vc]?.displayText ?? "—" : "—") : "—";
      }),
      rawValues: rowsByPane.map((r, i) => {
        const vc = resolvedMappings[i]!.valueCol;
        return r && vc !== null ? r.cells[vc]?.rawValue ?? null : null;
      }),
      formulas: rowsByPane.map(() => null),
      formats: rowsByPane.map(() => null),
      comments: rowsByPane.map(() => null),
      cellStates: rowsByPane.map((r) => (r ? "present" : "missingRow")),
      units,
      normalizedPrices: Array.from({ length: paneCount }, () => null),
      rankingBlockedReason: blockedReason,
      lowestPaneIdx: null,
      highestPaneIdx: null,
    });
  };

  for (let pIdx = 0; pIdx < paneCount; pIdx += 1) {
    for (const [norm, entry] of paneUniqueMaps[pIdx]!.entries()) {
      if (globalDuplicateNorms.has(norm)) {
        emitAmbiguous(pIdx, entry.key, entry.row);
      }
    }
    for (const amb of paneAmbiguousRows[pIdx]!) {
      emitAmbiguous(pIdx, amb.key, amb.row);
    }
  }

  counters.totalDiffItems = diffItems.length;

  return {
    slots,
    diffItems,
    paneRowToSlot,
    maxColsPerPane,
    logicalFields,
    resolvedMappings: resolvedMappings.map((rm) => rm.mapping),
    confirmedDuplicateHeaders,
    duplicateHeaderWarnings,
    warnings,
    counters,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}
