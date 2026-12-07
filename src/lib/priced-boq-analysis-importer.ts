import { supabase } from "@/integrations/supabase/client";
import { isLocalDevelopment } from "./local-development";
import { isMvpOperationalGateEnabled } from "./workspace-settings";
import * as XLSX from "xlsx";
import { computeDirectUnitCost, roundTo, roundUpRate, type ResourceCostInput } from "./estimation-calc";
import { computeFileSha256 } from "./excel-roundtrip";
import { estimationClient } from "./estimation-client";
import { syncBoqItemBreakdownFromPa, syncCoverageRecordFromAnalysis } from "./pa-sync";
import { previewUomConversion } from "./uom-registry";
import {
  discoverSheetBlocks,
  loadSavedColumnMappings,
  type BoqFormatPattern,
  type ColumnSemanticRole,
  type DiscoveredTableBlock,
  type SavedColumnMapping,
} from "./boq-format-generalizer";

export type PricedItemClassification =
  | "detail_matched"
  | "category_summary"
  | "selling_only"
  | "needs_review"
  | "no_analysis";

export interface ExtractedPricedResource {
  sourceSheet: string;
  sourceCell: string;
  seqRef: string;
  description: string;
  unit: string;
  quantity: number;
  rate: number;
  amount: number;
  amountFormula: string | null;
  basis: "per_unit" | "total_quantity";
  resource_type: ResourceCostInput["resource_type"];
  material_category: "primary" | "accessory";
}

export interface ExtractedPricedBoqItem {
  sheetName: string;
  row: number;
  code: string;
  description: string;
  unit: string;
  quantity: number;
  classification: PricedItemClassification;
  formatPattern: BoqFormatPattern;
  flags: string[];
  traceStopReason?: string | undefined;
  directUnitCost: number | null;
  directSource?: { sheet: string; cell: string; formula: string | null };
  sellingRate: number | null;
  markupFactor: number | null;
  directAmount: number | null;
  sellingAmount: number | null;
  categories: {
    material: number;
    accessories: number;
    reinforcement: number;
    labor: number;
    equipment: number;
    transportOrOther: number;
    subcontract: number;
    qualityControl: number;
  };
  resources: ExtractedPricedResource[];
}

export interface PricedBoqInspectionResult {
  pricedSha256: string;
  ownerSha256?: string | undefined;
  extraSheets: string[];
  recognizedSheetsCount: number;
  discoveredBlocks: DiscoveredTableBlock[];
  items: ExtractedPricedBoqItem[];
  counts: Record<PricedItemClassification, number>;
}

export interface ProjectBoqCandidate {
  id: string;
  item_no: string;
  description_ar: string;
  unit?: string | null;
  quantity?: number | null;
  sheet_name?: string | null;
  tender_id?: string | null;
  is_group?: boolean;
  material_cost?: number | null;
  labor_cost?: number | null;
  equipment_cost?: number | null;
  subcontractor_cost?: number | null;
  quality_control_cost?: number | null;
  manual_unit_price?: number | null;
  rate_source?: string | null;
  analysis_revision?: number | null;
}

export interface ReconciledPricedBoqRow {
  extracted: ExtractedPricedBoqItem;
  matchedBoqItem: ProjectBoqCandidate | null;
  matchMethod: "sheet_and_code" | "unique_code" | "ambiguous_duplicate" | "unmatched";
  hasExistingAnalysis: boolean;
  originalDirectUnit: number | null;
  proposedDirectUnit: number;
  directDelta: number | null;
  directDiscrepancy: number;
  directDiscrepancyImpactSar: number;
  originalSellingUnit: number | null;
  proposedSellingUnit: number;
  sellingDelta: number | null;
  uomConflict: boolean;
  eligibleForSave: boolean;
  ineligibleReason?: string | undefined;
  proposedResources: Array<ResourceCostInput & { description_ar: string; unit: string; source_ref: Record<string, unknown> }>;
}

const norm = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

const normCode = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, "-");

const parseNum = (raw: unknown): number | null => {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const cleaned = raw.trim().replaceAll(",", "");
    if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) return Number(cleaned);
  }
  return null;
};

function inferResourceType(
  description: string,
  sourceSheet: string,
): { resource_type: ResourceCostInput["resource_type"]; material_category: "primary" | "accessory" } {
  const txt = `${description} ${sourceSheet}`.toLowerCase();
  if (/اختبار|جودة|فحص|quality|qc|test|lab|cube/.test(txt)) {
    return { resource_type: "quality_control", material_category: "primary" };
  }
  if (/مقاول|باطن|subcontract|sub\.|مصنعية مقاول/.test(txt)) {
    return { resource_type: "subcontractor", material_category: "primary" };
  }
  if (/معدة|معدات|ونش|حفار|مضخة|خلاطة|سقالة|scaffold|equip|crane|pump|mixer|transport|نقل/.test(txt)) {
    return { resource_type: "equipment", material_category: "primary" };
  }
  if (/عمالة|عامل|نجار|حداد|بناء|مليس|فني|طاقم|labor|labour|crew|mason|carpenter|foreman/.test(txt)) {
    return { resource_type: "labor", material_category: "primary" };
  }
  if (/اكسسوار|إكسسوار|مسمار|ربط|شريط|مانع|accessory|acc\.|wire|nail|spacer|primer/.test(txt)) {
    return { resource_type: "material", material_category: "accessory" };
  }
  return { resource_type: "material", material_category: "primary" };
}

function splitTopLevelArgs(argsStr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let current = "";
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    if (!inQuotes) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function resolveSimpleCondition(cond: string, book: XLSX.WorkBook, currentSheet: string): boolean | null {
  const m = /^\s*(.+?)\s*(>=|<=|<>|!=|=|>|<)\s*(.+?)\s*$/.exec(cond);
  if (!m) return null;
  const readOperand = (expr: string): string | number | null => {
    const cleaned = expr.trim();
    if (/^"[^"]*"$/.test(cleaned)) return cleaned.slice(1, -1);
    if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) return Number(cleaned);
    const refMatch = /^(?:'((?:[^']|'')+)'!)?\$?([A-Z]+)\$?(\d+)$/i.exec(cleaned);
    if (refMatch) {
      const targetSheet = refMatch[1] ? refMatch[1].replaceAll("''", "'") : currentSheet;
      const addr = `${refMatch[2]!.toUpperCase()}${refMatch[3]!}`;
      const v = book.Sheets[targetSheet]?.[addr]?.v;
      return typeof v === "number" || typeof v === "string" ? v : null;
    }
    return null;
  };
  const left = readOperand(m[1]!);
  const right = readOperand(m[3]!);
  if (left == null || right == null) return null;
  const op = m[2]!;
  if (op === "=" && left === right) return true;
  if (op === "=" && String(left).trim().toLowerCase() === String(right).trim().toLowerCase()) return true;
  if (op === "=") return false;
  if (op === "<>" || op === "!=") return String(left) !== String(right);
  if (typeof left === "number" && typeof right === "number") {
    if (op === ">=") return left >= right;
    if (op === "<=") return left <= right;
    if (op === ">") return left > right;
    if (op === "<") return left < right;
  }
  return null;
}

function expandRangeAddresses(startRef: string, endRef: string): string[] {
  const s = XLSX.utils.decode_cell(startRef.replaceAll("$", ""));
  const e = XLSX.utils.decode_cell(endRef.replaceAll("$", ""));
  const out: string[] = [];
  for (let r = Math.min(s.r, e.r); r <= Math.max(s.r, e.r); r++) {
    for (let c = Math.min(s.c, e.c); c <= Math.max(s.c, e.c); c++) {
      out.push(XLSX.utils.encode_cell({ r, c }));
    }
  }
  return out;
}

const SUPPORTED_EXCEL_FUNCS = new Set(["SUM", "SUBTOTAL", "IF", "ROUND", "ROUNDUP", "MIN", "MAX", "AVERAGE", "ABS"]);

/**
 * Finds the governing detail block for a cell inside `sheetName` using discovered dynamic column maps,
 * falling back to standard A..F columns when no explicit detail header exists.
 */
function resolveDetailColumnsForRow(
  blocksBySheet: Map<string, DiscoveredTableBlock[]>,
  sheetName: string,
  excelRow1Based: number,
  clickedCol: string,
): { descCol: string; unitCol: string; qtyCol: string; rateCol: string; amountCol: string; seqCol: string } {
  const blocks = (blocksBySheet.get(sheetName) ?? []).filter(
    (b) => b.kind === "detail_resources" || b.kind === "flat_resource_table",
  );
  // Pick the closest preceding detail block above `excelRow1Based` (0-based = excelRow1Based - 1)
  const targetR0 = excelRow1Based - 1;
  const matching = blocks
    .filter((b) => b.headerEndRow < targetR0)
    .sort((a, b) => b.headerEndRow - a.headerEndRow)[0];

  if (matching) {
    return {
      seqCol: matching.columns.seq ?? "A",
      descCol: matching.columns.description ?? "B",
      unitCol: matching.columns.unit ?? "C",
      qtyCol: matching.columns.quantity ?? "D",
      rateCol: matching.columns.rate ?? "E",
      amountCol: matching.columns.amount ?? clickedCol,
    };
  }
  return { seqCol: "A", descCol: "B", unitCol: "C", qtyCol: "D", rateCol: "E", amountCol: "F" };
}

function traceFormulaResources(params: {
  book: XLSX.WorkBook;
  blocksBySheet: Map<string, DiscoveredTableBlock[]>;
  startSheet: string;
  startRef: string;
}): {
  resources: ExtractedPricedResource[];
  flags: string[];
  stopReason?: string | undefined;
} {
  const activeCells = new Set<string>();
  const seenDetailRows = new Set<string>();
  const resources: ExtractedPricedResource[] = [];
  const flags = new Set<string>();
  let stopReason: string | undefined;

  const tryExtractDetailRow = (sheetName: string, cellRef: string): boolean => {
    const sheet = params.book.Sheets[sheetName];
    if (!sheet) return false;
    const m = /^([A-Z]+)(\d+)$/.exec(cellRef);
    if (!m) return false;
    const rowNum = m[2]!;
    const col = m[1]!;
    const cols = resolveDetailColumnsForRow(params.blocksBySheet, sheetName, Number(rowNum), col);

    const qtyVal = parseNum(sheet[cols.qtyCol + rowNum]?.v);
    const rateVal = parseNum(sheet[cols.rateCol + rowNum]?.v);
    const amtVal = parseNum(sheet[col + rowNum]?.v ?? sheet[cols.amountCol + rowNum]?.v);
    const descVal = sheet[cols.descCol + rowNum]?.v;
    const seqVal = sheet[cols.seqCol + rowNum]?.v;

    if (
      typeof descVal === "string" &&
      descVal.trim().length > 0 &&
      !/^(?:total|sub\s*total|إجمالي|المجموع)/i.test(descVal.trim()) &&
      qtyVal != null &&
      rateVal != null &&
      amtVal != null &&
      (seqVal != null || col === cols.amountCol)
    ) {
      const rowKey = `${sheetName}::${rowNum}`;
      if (!seenDetailRows.has(rowKey)) {
        seenDetailRows.add(rowKey);
        const inferred = inferResourceType(descVal, sheetName);
        resources.push({
          sourceSheet: sheetName,
          sourceCell: `${sheetName}!${cellRef}`,
          seqRef: String(seqVal ?? rowNum),
          description: descVal.trim(),
          unit: String(sheet[cols.unitCol + rowNum]?.v ?? "unit").trim(),
          quantity: qtyVal,
          rate: rateVal,
          amount: amtVal,
          amountFormula: (sheet[col + rowNum] as XLSX.CellObject | undefined)?.f ?? null,
          basis: "per_unit",
          ...inferred,
        });
      }
      return true;
    }
    return false;
  };

  const walkExpr = (sheetName: string, expr: string, depth: number, skipNestedSubtotals = false) => {
    if (depth > 24) {
      flags.add("formula-depth-exceeded");
      stopReason = `تجاوز عمق التتبع عند ${sheetName}`;
      return;
    }
    const trimmed = expr.trim().replace(/^=/, "");
    if (!trimmed) return;
    if (/\[[^\]]+\]/.test(trimmed)) {
      flags.add("external-workbook-ref");
      stopReason = `مرجع لملف خارجي في ${sheetName}`;
      return;
    }

    const functionTokens = trimmed.replace(/'(?:[^']|'')*'!/g, '');
    for (const fnMatch of functionTokens.matchAll(/\b([A-Z_][A-Z0-9_]*)\s*\(/gi)) {
      const fnName = fnMatch[1]!.toUpperCase();
      if (!SUPPORTED_EXCEL_FUNCS.has(fnName)) {
        flags.add("unsupported-formula");
        stopReason = `صيغة غير مدعومة (${fnName}) في ${sheetName}`;
        return;
      }
    }

    const subtotal = /^SUBTOTAL\s*\(([\s\S]*)\)$/i.exec(trimmed);
    if (subtotal) {
      const [mode, ...terms] = splitTopLevelArgs(subtotal[1]!);
      if (mode?.trim() !== "9" || params.book.Sheets[sheetName]?.["!autofilter"]) {
        flags.add("unsupported-formula");
        stopReason = "يتطلب SUBTOTAL تحققاً من نوع التجميع أو الفلتر في " + sheetName;
        return;
      }
      for (const term of terms) walkExpr(sheetName, term, depth + 1, true);
      return;
    }

    const ifMatch = /^IF\s*\(([\s\S]*)\)$/i.exec(trimmed);
    if (ifMatch) {
      const args = splitTopLevelArgs(ifMatch[1]!);
      if (args.length >= 2) {
        const condResult = resolveSimpleCondition(args[0]!, params.book, sheetName);
        if (condResult === true) {
          walkExpr(sheetName, args[1]!, depth + 1);
          return;
        }
        if (condResult === false && args[2]) {
          walkExpr(sheetName, args[2]!, depth + 1);
          return;
        }
        flags.add("conditional-branch-ambiguous");
        stopReason = `شرط غير محسوم في ${sheetName}`;
        return;
      }
    }

    const rangeRegex = /(?:'((?:[^']|'')+)'!)?(\$?[A-Z]+\$?\d+):(\$?[A-Z]+\$?\d+)/gi;
    let remaining = trimmed;
    let rm: RegExpExecArray | null;
    while ((rm = rangeRegex.exec(trimmed)) !== null) {
      const targetSheet = rm[1] ? rm[1].replaceAll("''", "'") : sheetName;
      for (const addr of expandRangeAddresses(rm[2]!, rm[3]!)) {
        visitCell(targetSheet, addr, depth + 1, skipNestedSubtotals);
      }
      remaining = remaining.replace(rm[0], " ");
    }

    const refRegex = /(?:'((?:[^']|'')+)'!)?\$?([A-Z]+)\$?(\d+)/gi;
    let cm: RegExpExecArray | null;
    while ((cm = refRegex.exec(remaining)) !== null) {
      const targetSheet = cm[1] ? cm[1].replaceAll("''", "'") : sheetName;
      const addr = `${cm[2]!.toUpperCase()}${cm[3]!}`;
      visitCell(targetSheet, addr, depth + 1, skipNestedSubtotals);
    }
  };

  const visitCell = (sheetName: string, cellRef: string, depth: number, skipNestedSubtotals: boolean) => {
    const key = `${sheetName}!${cellRef}`;
    if (activeCells.has(key)) {
      flags.add("circular-formula-ref");
      stopReason = `مرجع دائري عند ${key}`;
      return;
    }

    const sheet = params.book.Sheets[sheetName];
    if (!sheet) {
      flags.add("missing-sheet-ref");
      stopReason = `ورقة غير موجودة: ${sheetName}`;
      return;
    }
    const cell = sheet[cellRef] as XLSX.CellObject | undefined;
    if (!cell || (skipNestedSubtotals && /\bSUBTOTAL\s*\(/i.test(cell.f ?? ""))) return;

    if (sheetName !== params.startSheet && tryExtractDetailRow(sheetName, cellRef)) {
      return;
    }
    if (cell.f) {
      activeCells.add(key);
      walkExpr(sheetName, cell.f, depth + 1);
      activeCells.delete(key);
      return;
    }
    if (tryExtractDetailRow(sheetName, cellRef)) {
      return;
    }
    // Scalar leaf-cell fallback (e.g., 'Analysis'!K11 or 'Analysis'!F140 holding a verified direct contribution)
    const scalarVal = parseNum(cell.v);
    if (scalarVal != null && scalarVal > 0 && sheetName !== params.startSheet) {
      const m = /^([A-Z]+)(\d+)$/.exec(cellRef);
      if (m) {
        const rowNum = m[2]!;
        const colIdx = XLSX.utils.decode_col(m[1]!);
        let label = "";
        for (let c = colIdx - 1; c >= 0; c--) {
          const v = sheet[XLSX.utils.encode_col(c) + rowNum]?.v;
          if (typeof v === "string" && v.trim().length > 1) {
            label = v.trim();
            break;
          }
        }
        const rowKey = `${sheetName}::scalar::${cellRef}`;
        if (!seenDetailRows.has(rowKey)) {
          seenDetailRows.add(rowKey);
          const desc = label || `مساهمة خلية ${sheetName}!${cellRef}`;
          const inferred = inferResourceType(desc, sheetName);
          resources.push({
            sourceSheet: sheetName,
            sourceCell: `${sheetName}!${cellRef}`,
            seqRef: cellRef,
            description: desc,
            unit: "وحدة",
            quantity: 1,
            rate: scalarVal,
            amount: scalarVal,
            amountFormula: null,
            basis: "per_unit",
            ...inferred,
          });
        }
      }
    }
  };

  const rootCell = params.book.Sheets[params.startSheet]?.[params.startRef] as XLSX.CellObject | undefined;
  if (rootCell?.f) {
    walkExpr(params.startSheet, rootCell.f, 0);
  }

  return { resources, flags: Array.from(flags), stopReason };
}

/**
 * Parses a Priced BOQ `.xlsx` (and optional Owner `.xlsx`) using generalized block discovery
 * across all 5 format patterns: horizontal categories, vertical sub-rows, cross-sheet/multi-block
 * formula detail, flat long resource tables, and values-only / selling-only workbooks.
 */
export async function parsePricedBoqAnalysisWorkbook(params: {
  pricedBytes: Uint8Array;
  ownerBytes?: Uint8Array | undefined;
  mappingOverrides?: Record<string, Partial<Record<ColumnSemanticRole, string>>> | undefined;
}): Promise<PricedBoqInspectionResult> {
  const pricedBook = XLSX.read(params.pricedBytes, { type: "array", cellFormula: true });
  const ownerBook = params.ownerBytes ? XLSX.read(params.ownerBytes, { type: "array" }) : null;
  const pricedSha256 = await computeFileSha256(
    params.pricedBytes.buffer.slice(
      params.pricedBytes.byteOffset,
      params.pricedBytes.byteOffset + params.pricedBytes.byteLength,
    ) as ArrayBuffer,
  );
  const ownerSha256 = params.ownerBytes
    ? await computeFileSha256(
        params.ownerBytes.buffer.slice(
          params.ownerBytes.byteOffset,
          params.ownerBytes.byteOffset + params.ownerBytes.byteLength,
        ) as ArrayBuffer,
      )
    : undefined;

  const savedMappings: Record<string, SavedColumnMapping> = { ...loadSavedColumnMappings() };
  if (params.mappingOverrides) {
    for (const [fp, ov] of Object.entries(params.mappingOverrides)) {
      savedMappings[fp] = { fingerprint: fp, sheetName: "", overrides: ov, savedAt: "" };
    }
  }

  const blocksBySheet = new Map<string, DiscoveredTableBlock[]>();
  const allBlocks: DiscoveredTableBlock[] = [];
  for (const sName of pricedBook.SheetNames) {
    const s = pricedBook.Sheets[sName];
    if (!s) continue;
    const discovered = discoverSheetBlocks(s, sName, savedMappings);
    blocksBySheet.set(sName, discovered);
    allBlocks.push(...discovered);
  }

  // Index any flat_resource_table blocks (Pattern D: repeated item codes, possibly non-contiguous)
  const flatResourcesByCode = new Map<string, ExtractedPricedResource[]>();
  for (const blk of allBlocks.filter((b) => b.kind === "flat_resource_table")) {
    const sheet = pricedBook.Sheets[blk.sheetName];
    if (!sheet) continue;
    const ref = sheet["!ref"];
    const maxR = ref ? XLSX.utils.decode_range(ref).e.r : 0;
    for (let r0 = blk.headerEndRow + 1; r0 <= maxR; r0++) {
      const r1 = String(r0 + 1);
      const code = normCode(sheet[(blk.columns.item_code ?? "") + r1]?.v);
      const desc = String(sheet[(blk.columns.description ?? "") + r1]?.v ?? "").trim();
      const qty = parseNum(sheet[(blk.columns.quantity ?? "") + r1]?.v);
      const rate = parseNum(sheet[(blk.columns.rate ?? "") + r1]?.v);
      const amt = parseNum(sheet[(blk.columns.amount ?? "") + r1]?.v);
      if (!code || !desc || /^(?:total|sub\s*total|إجمالي|المجموع)/i.test(desc)) continue;
      if (qty == null || (rate == null && amt == null)) continue;
      const finalRate = rate ?? roundTo(amt! / (qty || 1), 4);
      const finalAmt = amt ?? roundTo(qty * finalRate, 4);
      const inferred = inferResourceType(desc, blk.sheetName);
      const list = flatResourcesByCode.get(code) ?? [];
      list.push({
        sourceSheet: blk.sheetName,
        sourceCell: `${blk.sheetName}!${blk.columns.amount ?? blk.columns.rate ?? "F"}${r1}`,
        seqRef: String(r0 + 1),
        description: desc,
        unit: String(sheet[(blk.columns.unit ?? "") + r1]?.v ?? "unit").trim(),
        quantity: qty,
        rate: finalRate,
        amount: finalAmt,
        amountFormula: (sheet[(blk.columns.amount ?? "F") + r1] as XLSX.CellObject | undefined)?.f ?? null,
        basis: "per_unit",
        ...inferred,
      });
      flatResourcesByCode.set(code, list);
    }
  }

  const targetSheetNames = ownerBook ? ownerBook.SheetNames : pricedBook.SheetNames;
  const extraSheets = ownerBook
    ? pricedBook.SheetNames.filter((n) => !ownerBook.SheetNames.includes(n))
    : [];

  const items: ExtractedPricedBoqItem[] = [];
  let recognizedSheetsCount = 0;

  for (const name of targetSheetNames) {
    const original = ownerBook?.Sheets[name];
    const sheet = pricedBook.Sheets[name];
    if (!sheet) continue;

    const boqBlocks = (blocksBySheet.get(name) ?? []).filter((b) => b.kind === "boq_table");
    if (boqBlocks.length === 0) continue;
    recognizedSheetsCount++;

    const sheetRange = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };

    for (let bIdx = 0; bIdx < boqBlocks.length; bIdx++) {
      const blk = boqBlocks[bIdx]!;
      const nextBlockStart = boqBlocks[bIdx + 1]?.headerStartRow ?? sheetRange.e.r + 1;
      const codeCol = blk.columns.item_code!;
      const qtyCol = blk.columns.quantity!;

      // Collect candidate BOQ rows inside this block and check duplicate codes
      const candidateRows: number[] = [];
      const codeCounts = new Map<string, number>();
      for (let r0 = blk.headerEndRow + 1; r0 < nextBlockStart; r0++) {
        const r1 = r0 + 1;
        const codeVal = sheet[codeCol + r1]?.v;
        const qtyVal = parseNum(sheet[qtyCol + r1]?.v);
        if (!codeVal || qtyVal == null) continue;
        candidateRows.push(r1);
        const c = normCode(codeVal);
        codeCounts.set(c, (codeCounts.get(c) ?? 0) + 1);
      }

      for (let idx = 0; idx < candidateRows.length; idx++) {
        const rowNum = candidateRows[idx]!;
        const rowStr = String(rowNum);
        const nextItemRow = candidateRows[idx + 1] ?? nextBlockStart + 1;
        const codeStr = String(sheet[codeCol + rowStr]!.v).trim();
        const quantity = parseNum(sheet[qtyCol + rowStr]?.v)!;

        const flags: string[] = [];
        if ((codeCounts.get(normCode(codeStr)) ?? 0) > 1) {
          flags.push("duplicate-code-in-sheet");
        }
        if (
          original &&
          [blk.columns.item_code, blk.columns.unit, blk.columns.description, blk.columns.quantity]
            .filter(Boolean)
            .some((col) => norm(original[col! + rowStr]?.v) !== norm(sheet[col! + rowStr]?.v))
        ) {
          flags.push("owner-row-changed");
        }

        const readField = (role: ColumnSemanticRole) => {
          const col = blk.columns[role];
          if (!col) return undefined;
          const ref = col + rowStr;
          const c = sheet[ref] as XLSX.CellObject | undefined;
          return c && c.v != null ? { ref, value: c.v, formula: c.f ?? null } : undefined;
        };

        const directField = readField("direct_unit");
        const directAmtField = readField("direct_amount");
        const sellingRateField = readField("selling_rate");
        const sellingAmtField = readField("selling_amount");
        const factorField = readField("markup_factor");
        const checkField = readField("check");

        // Pattern C: Formula tracing from category columns or direct_unit
        const catFields = (
          [
            "material",
            "accessories",
            "reinforcement",
            "labor",
            "equipment",
            "transport_or_other",
            "subcontract",
            "quality_control",
          ] as ColumnSemanticRole[]
        )
          .map((r) => readField(r))
          .filter((f): f is NonNullable<ReturnType<typeof readField>> => Boolean(f?.formula));

        const traceRoots = catFields.length > 0 ? catFields : directField?.formula ? [directField] : [];
        const resources: ExtractedPricedResource[] = [];
        const seenKeys = new Set<string>();
        const tracedRootHandled = new Set<string>();
        let traceStopReason: string | undefined;
        let formatPattern: BoqFormatPattern = "horizontal_categories";

        for (const root of traceRoots) {
          if (!root) continue;
          const traced = traceFormulaResources({
            book: pricedBook,
            blocksBySheet,
            startSheet: name,
            startRef: root.ref,
          });
          if (traced.resources.length > 0 || traced.stopReason) {
            tracedRootHandled.add(root.ref);
          }
          for (const f of traced.flags) {
            if (!flags.includes(f)) flags.push(f);
          }
          if (traced.stopReason && !traceStopReason) traceStopReason = traced.stopReason;
          for (const r of traced.resources) {
            const rk = `${r.sourceSheet}::${r.sourceCell}`;
            if (!seenKeys.has(rk)) {
              seenKeys.add(rk);
              resources.push(r);
            }
          }
        }
        // Include plain numeric or scalar-formula category cells alongside formula-traced category cells (mixed breakdown)
        if (resources.length > 0 && catFields.length > 0) {
          const plainCatRoles: Array<{
            role: ColumnSemanticRole;
            label: string;
            resource_type: ResourceCostInput["resource_type"];
            material_category: "primary" | "accessory";
          }> = [
            { role: "material", label: "مواد أساسية (خلية فئة مباشرة)", resource_type: "material", material_category: "primary" },
            { role: "accessories", label: "إكسسوارات (خلية فئة مباشرة)", resource_type: "material", material_category: "accessory" },
            { role: "reinforcement", label: "حديد تسليح (خلية فئة مباشرة)", resource_type: "material", material_category: "primary" },
            { role: "labor", label: "عمالة (خلية فئة مباشرة)", resource_type: "labor", material_category: "primary" },
            { role: "equipment", label: "معدات (خلية فئة مباشرة)", resource_type: "equipment", material_category: "primary" },
            { role: "transport_or_other", label: "نقل ومصاريف أخرى (خلية فئة مباشرة)", resource_type: "equipment", material_category: "primary" },
            { role: "subcontract", label: "مقاول باطن (خلية فئة مباشرة)", resource_type: "subcontractor", material_category: "primary" },
            { role: "quality_control", label: "اختبارات وضبط جودة (خلية فئة مباشرة)", resource_type: "quality_control", material_category: "primary" },
          ];
          for (const pc of plainCatRoles) {
            const f = readField(pc.role);
            if (!f || tracedRootHandled.has(f.ref)) continue;
            const val = parseNum(f.value);
            if (val != null && val > 0) {
              const rk = `${name}::${name}!${f.ref}`;
              if (!seenKeys.has(rk)) {
                seenKeys.add(rk);
                resources.push({
                  sourceSheet: name,
                  sourceCell: `${name}!${f.ref}`,
                  seqRef: f.ref,
                  description: pc.label,
                  unit: blk.columns.unit ? String(sheet[blk.columns.unit + rowStr]?.v ?? "وحدة") : "وحدة",
                  quantity: 1,
                  rate: val,
                  amount: val,
                  amountFormula: null,
                  basis: "per_unit",
                  resource_type: pc.resource_type,
                  material_category: pc.material_category,
                });
              }
            }
          }
        }
        if (resources.length > 0) formatPattern = "cross_sheet_or_block_detail";

        // Pattern B: Vertical sub-rows directly beneath this BOQ row (excluding subtotals)
        if (resources.length === 0 && nextItemRow > rowNum + 1) {
          const descCol = blk.columns.description;
          const unitCol = blk.columns.unit;
          const rateCol = blk.columns.selling_rate ?? blk.columns.direct_unit;
          const amtCol = blk.columns.direct_amount ?? blk.columns.selling_amount;
          for (let subR = rowNum + 1; subR < nextItemRow; subR++) {
            const subStr = String(subR);
            const subCode = sheet[codeCol + subStr]?.v;
            if (subCode) continue;
            const subDesc = descCol ? String(sheet[descCol + subStr]?.v ?? "").trim() : "";
            if (!subDesc || /^(?:total|sub\s*total|carried|brought|إجمالي|المجموع)/i.test(subDesc)) continue;
            const subQty = parseNum(sheet[qtyCol + subStr]?.v);
            const subRate = rateCol ? parseNum(sheet[rateCol + subStr]?.v) : null;
            const subAmt = amtCol ? parseNum(sheet[amtCol + subStr]?.v) : null;
            if (subQty != null && (subRate != null || subAmt != null)) {
              const finalRate = subRate ?? roundTo(subAmt! / (subQty || 1), 4);
              const finalAmt = subAmt ?? roundTo(subQty * finalRate, 4);
              const inferred = inferResourceType(subDesc, name);
              resources.push({
                sourceSheet: name,
                sourceCell: `${name}!${amtCol ?? rateCol ?? qtyCol}${subStr}`,
                seqRef: subStr,
                description: subDesc,
                unit: unitCol ? String(sheet[unitCol + subStr]?.v ?? "unit").trim() : "unit",
                quantity: subQty,
                rate: finalRate,
                amount: finalAmt,
                amountFormula: null,
                basis: "per_unit",
                ...inferred,
              });
            }
          }
          if (resources.length > 0) formatPattern = "vertical_subrows";
        }

        // Pattern D: Flat long resource table matched by item code
        if (resources.length === 0) {
          const flatList = flatResourcesByCode.get(normCode(codeStr));
          if (flatList && flatList.length > 0) {
            resources.push(...flatList);
            formatPattern = "flat_resource_table";
          }
        }

        const numField = (role: ColumnSemanticRole) => parseNum(readField(role)?.value) ?? 0;
        const categories = {
          material: numField("material"),
          accessories: numField("accessories"),
          reinforcement: numField("reinforcement"),
          labor: numField("labor"),
          equipment: numField("equipment"),
          transportOrOther: numField("transport_or_other"),
          subcontract: numField("subcontract"),
          qualityControl: numField("quality_control"),
        };
        const catSum = Object.values(categories).reduce((a, b) => a + b, 0);
        const direct = parseNum(directField?.value) ?? (catSum > 0 ? roundTo(catSum, 4) : null);
        const directAmount = parseNum(directAmtField?.value);
        const sellingRate = parseNum(sellingRateField?.value);
        const sellingAmount = parseNum(sellingAmtField?.value);
        const markupFactor = parseNum(factorField?.value);

        if (resources.length > 0 && direct != null && Math.abs(resources.reduce((s, r) => s + r.amount, 0) - direct) > 0.02) {
          flags.push("detail-needs-reconciliation");
        }
        if (direct != null && directAmount != null && Math.abs(direct * quantity - directAmount) > 0.05) {
          flags.push("direct-amount-difference");
        }
        if (checkField?.value === false) flags.push("source-check-failed");

        const hasCategoryCosts = catSum > 0;
        if (!hasCategoryCosts && resources.length === 0 && direct == null && sellingRate != null) {
          formatPattern = "values_or_selling_only";
        }

        const classification: PricedItemClassification =
          flags.length > 0
            ? "needs_review"
            : resources.length > 0
              ? "detail_matched"
              : hasCategoryCosts || (direct != null && direct > 0)
                ? "category_summary"
                : sellingRate != null && sellingRate > 0
                  ? "selling_only"
                  : "no_analysis";

        items.push({
          sheetName: name,
          row: rowNum,
          code: codeStr,
          description: blk.columns.description ? String(sheet[blk.columns.description + rowStr]?.v ?? "") : "",
          unit: blk.columns.unit ? String(sheet[blk.columns.unit + rowStr]?.v ?? "") : "",
          quantity,
          classification,
          formatPattern,
          flags,
          traceStopReason,
          directUnitCost: direct,
          ...(directField ? { directSource: { sheet: name, cell: directField.ref, formula: directField.formula } } : {}),
          sellingRate,
          markupFactor,
          directAmount,
          sellingAmount,
          categories,
          resources,
        });
      }
    }
  }

  const counts: Record<PricedItemClassification, number> = {
    detail_matched: 0,
    category_summary: 0,
    selling_only: 0,
    needs_review: 0,
    no_analysis: 0,
  };
  for (const it of items) counts[it.classification]++;

  return {
    pricedSha256,
    ownerSha256,
    extraSheets,
    recognizedSheetsCount,
    discoveredBlocks: allBlocks,
    items,
    counts,
  };
}

function buildProposedResourcesForItem(
  extracted: ExtractedPricedBoqItem,
  pricedSha256: string,
): Array<ResourceCostInput & { description_ar: string; unit: string; source_ref: Record<string, unknown> }> {
  if (extracted.resources.length > 0) {
    return extracted.resources.map((r) => ({
      resource_type: r.resource_type,
      material_category: r.material_category,
      description_ar: r.description,
      unit: r.unit,
      quantity: r.quantity,
      unit_price: r.rate,
      waste_pct: 0,
      source_ref: {
        origin: "priced_boq_import",
        formatPattern: extracted.formatPattern,
        pricedSha256,
        sheetName: r.sourceSheet,
        sourceCell: r.sourceCell,
        seqRef: r.seqRef,
        boqSheet: extracted.sheetName,
        boqRow: extracted.row,
        basis: r.basis,
        formula: r.amountFormula,
      },
    }));
  }

  // Never invent resource breakdown for selling_only items
  if (extracted.classification === "selling_only") {
    return [];
  }

  const rows: Array<ResourceCostInput & { description_ar: string; unit: string; source_ref: Record<string, unknown> }> = [];
  const pushSummary = (
    label: string,
    amount: number,
    resource_type: ResourceCostInput["resource_type"],
    material_category: "primary" | "accessory" = "primary",
  ) => {
    if (amount <= 0) return;
    rows.push({
      resource_type,
      material_category,
      description_ar: `${label} (تكلفة مجمعة مستوردة)`,
      unit: extracted.unit || "وحدة",
      quantity: 1,
      unit_price: roundTo(amount, 4),
      waste_pct: 0,
      source_ref: {
        origin: "priced_boq_category_summary",
        formatPattern: extracted.formatPattern,
        pricedSha256,
        boqSheet: extracted.sheetName,
        boqRow: extracted.row,
      },
    });
  };

  pushSummary("مواد أساسية", extracted.categories.material, "material", "primary");
  pushSummary("إكسسوارات", extracted.categories.accessories, "material", "accessory");
  pushSummary("حديد تسليح", extracted.categories.reinforcement, "material", "primary");
  pushSummary("عمالة", extracted.categories.labor, "labor", "primary");
  pushSummary("معدات", extracted.categories.equipment, "equipment", "primary");
  pushSummary("نقل وعمالة ومعدات", extracted.categories.transportOrOther, "equipment", "primary");
  pushSummary("مقاول باطن", extracted.categories.subcontract, "subcontractor", "primary");
  pushSummary("اختبارات وضبط الجودة", extracted.categories.qualityControl, "quality_control", "primary");

  if (rows.length === 0 && (extracted.directUnitCost ?? 0) > 0) {
    pushSummary("تكلفة مباشرة مجمعة", extracted.directUnitCost!, "material", "primary");
  }
  return rows;
}

export function evaluatePricedBoqRowEligibility(params: {
  extracted: ExtractedPricedBoqItem;
  matchedBoqItem: ProjectBoqCandidate | null;
  matchMethod: ReconciledPricedBoqRow["matchMethod"];
  proposedDirectUnit: number;
  proposedResourcesCount: number;
  uomConflict: boolean;
}): { eligible: boolean; reason?: string | undefined } {
  if (params.matchMethod === "ambiguous_duplicate") {
    return { eligible: false, reason: "تطابق متعدد لنفس الرمز — يلزم مراجعة" };
  }
  if (!params.matchedBoqItem) {
    return { eligible: false, reason: "لا يوجد بند مقابل في الدراسة" };
  }
  if (params.uomConflict) {
    return { eligible: false, reason: "تعارض في وحدة القياس" };
  }
  if (params.extracted.classification === "needs_review") {
    return {
      eligible: false,
      reason: params.extracted.traceStopReason || `تحتاج مراجعة (${params.extracted.flags.join(", ")})`,
    };
  }
  if (params.extracted.classification === "selling_only") {
    return { eligible: true };
  }
  if (params.extracted.classification === "no_analysis" || params.proposedResourcesCount === 0) {
    return { eligible: false, reason: "بدون موارد تحليل" };
  }
  if (
    params.extracted.directUnitCost != null &&
    Math.abs(params.extracted.directUnitCost - params.proposedDirectUnit) > 0.02
  ) {
    return { eligible: false, reason: "فرق غير متصالح بين مباشر Excel ومباشر الموارد" };
  }
  return { eligible: true };
}

export function reconcilePricedBoqWithProject(params: {
  inspection: PricedBoqInspectionResult;
  boqItems: ProjectBoqCandidate[];
  existingAnalysisItemIds: Set<string>;
}): ReconciledPricedBoqRow[] {
  const leafItems = params.boqItems.filter((b) => !b.is_group);
  const bySheetAndCode = new Map<string, ProjectBoqCandidate[]>();
  const byCode = new Map<string, ProjectBoqCandidate[]>();

  for (const b of leafItems) {
    const code = normCode(b.item_no);
    if (!code) continue;
    const scKey = `${norm(b.sheet_name)}::${code}`;
    bySheetAndCode.set(scKey, [...(bySheetAndCode.get(scKey) ?? []), b]);
    byCode.set(code, [...(byCode.get(code) ?? []), b]);
  }

  return params.inspection.items.map((extracted) => {
    const code = normCode(extracted.code);
    const sheetMatches = bySheetAndCode.get(`${norm(extracted.sheetName)}::${code}`) ?? [];
    const codeMatches = byCode.get(code) ?? [];

    let matchedBoqItem: ProjectBoqCandidate | null = null;
    let matchMethod: ReconciledPricedBoqRow["matchMethod"] = "unmatched";

    if (sheetMatches.length === 1) {
      matchedBoqItem = sheetMatches[0]!;
      matchMethod = "sheet_and_code";
    } else if (sheetMatches.length > 1 || (sheetMatches.length === 0 && codeMatches.length > 1)) {
      matchMethod = "ambiguous_duplicate";
    } else if (codeMatches.length === 1) {
      matchedBoqItem = codeMatches[0]!;
      matchMethod = "unique_code";
    }

    const uomConflict =
      Boolean(matchedBoqItem?.unit && extracted.unit) &&
      !previewUomConversion({
        fromUom: extracted.unit,
        toUom: matchedBoqItem!.unit!,
        quantity: 1,
        unitPrice: 1,
      }).compatible;

    const proposedResources = buildProposedResourcesForItem(extracted, params.inspection.pricedSha256);
    const proposedDirectUnit =
      proposedResources.length > 0
        ? computeDirectUnitCost(proposedResources).directUnitCost
        : roundTo(extracted.directUnitCost ?? 0, 4);

    const originalDirectUnit = matchedBoqItem
      ? roundTo(
          Number(matchedBoqItem.material_cost ?? 0) +
            Number(matchedBoqItem.labor_cost ?? 0) +
            Number(matchedBoqItem.equipment_cost ?? 0) +
            Number(matchedBoqItem.subcontractor_cost ?? 0) +
            Number(matchedBoqItem.quality_control_cost ?? 0),
          4,
        )
      : null;

    const originalSellingUnit = matchedBoqItem
      ? Number(matchedBoqItem.manual_unit_price ?? 0) > 0
        ? roundUpRate(Number(matchedBoqItem.manual_unit_price))
        : roundUpRate(originalDirectUnit ?? 0)
      : null;

    const proposedSellingUnit =
      extracted.sellingRate != null
        ? roundUpRate(extracted.sellingRate)
        : extracted.markupFactor != null && proposedDirectUnit > 0
          ? roundUpRate(proposedDirectUnit * extracted.markupFactor)
          : roundUpRate(proposedDirectUnit);

    const directDiscrepancy =
      extracted.directUnitCost != null ? roundTo(proposedDirectUnit - extracted.directUnitCost, 2) : 0;

    const eligibility = evaluatePricedBoqRowEligibility({
      extracted,
      matchedBoqItem,
      matchMethod,
      proposedDirectUnit,
      proposedResourcesCount: proposedResources.length,
      uomConflict,
    });

    return {
      extracted,
      matchedBoqItem,
      matchMethod,
      hasExistingAnalysis: matchedBoqItem ? params.existingAnalysisItemIds.has(matchedBoqItem.id) : false,
      originalDirectUnit,
      proposedDirectUnit,
      directDelta: originalDirectUnit != null ? roundTo(proposedDirectUnit - originalDirectUnit, 2) : null,
      directDiscrepancy,
      directDiscrepancyImpactSar: roundTo(directDiscrepancy * extracted.quantity, 2),
      originalSellingUnit,
      proposedSellingUnit,
      sellingDelta: originalSellingUnit != null ? roundTo(proposedSellingUnit - originalSellingUnit, 2) : null,
      uomConflict,
      eligibleForSave: eligibility.eligible,
      ineligibleReason: eligibility.reason,
      proposedResources,
    };
  });
}

export async function applyPricedBoqAnalysesToProject(params: {
  projectId: string;
  userId: string;
  approvedRows: ReconciledPricedBoqRow[];
  replaceExisting: boolean;
}): Promise<{ appliedCount: number; skippedCount: number }> {
  if (!isMvpOperationalGateEnabled("pricedBoqBatchWrite")) {
    throw new Error("OPERATIONAL_GATE_PAUSED: تم إيقاف كتابة دفعات الاستيراد مؤقتاً بقرار التشغيل؛ تبقى المعاينة متاحة.");
  }
  if (!isLocalDevelopment()) {
    const selected = params.approvedRows.filter((row) =>
      row.eligibleForSave && row.matchedBoqItem &&
      (row.extracted.classification === "selling_only" ||
        (row.proposedResources.length > 0 && (!row.hasExistingAnalysis || params.replaceExisting))),
    );
    if (!selected.length) return { appliedCount: 0, skippedCount: params.approvedRows.length };
    const tenderId = selected[0]?.matchedBoqItem?.tender_id ?? null;
    if (selected.some(row => (row.matchedBoqItem?.tender_id ?? null) !== tenderId)) {
      throw new Error("تضم الدفعة بنوداً من أكثر من دراسة.");
    }
    const items = selected.map(row => ({
      id: row.matchedBoqItem!.id,
      revision: row.matchedBoqItem!.analysis_revision ?? 1,
      selling: row.extracted.classification === "selling_only" ? row.proposedSellingUnit : null,
      replace: params.replaceExisting,
      resources: row.proposedResources,
      expected_direct: row.proposedDirectUnit,
    }));
    const requestArgs = {
      p_project_id: params.projectId,
      p_tender_id: tenderId,
      p_operation_id: crypto.randomUUID(),
      p_items: items,
    };
    const save = () => (supabase as any).rpc("commit_priced_boq_batch", requestArgs);
    const result = await save();
    const { data, error } = result.status === 0 ? await save() : result;
    if (error) throw error;
    if (data?.saved_count !== items.length) throw new Error("تعذر تأكيد حفظ دفعة التحليلات.");
    return { appliedCount: data.saved_count, skippedCount: params.approvedRows.length - items.length };
  }

  let appliedCount = 0;
  let skippedCount = 0;

  for (const row of params.approvedRows) {
    if (!row.eligibleForSave || !row.matchedBoqItem) {
      skippedCount++;
      continue;
    }
    const boqItemId = row.matchedBoqItem.id;

    // Pattern E: selling_only saves the file-sourced selling rate cleanly without fabricating resources
    if (row.extracted.classification === "selling_only") {
      const { data: savedItem, error: saveError } = await estimationClient
        .from("boq_items")
        .update({
          manual_unit_price: row.proposedSellingUnit,
          rate_source: "manual",
          analysis_revision: Number(row.matchedBoqItem.analysis_revision ?? 0) + 1,
        } as any)
        .eq("id", boqItemId)
        .eq("project_id", params.projectId)
        .select("id")
        .maybeSingle();
      if (saveError) throw saveError;
      if (!savedItem) throw new Error("تعذر حفظ فئة البيع للبند المحدد");
      appliedCount++;
      continue;
    }

    if (row.proposedResources.length === 0) {
      skippedCount++;
      continue;
    }
    if (row.hasExistingAnalysis && !params.replaceExisting) {
      skippedCount++;
      continue;
    }

    const { data: prevData, error: previousError } = await estimationClient
      .from("price_analysis_items")
      .select("*")
      .eq("boq_item_id", boqItemId);
    if (previousError) throw previousError;
    const previousRows = (prevData as Array<Record<string, unknown>> | null) ?? [];

    if (previousRows.length > 0 && !params.replaceExisting) {
      skippedCount++;
      continue;
    }

    if (previousRows.length > 0) {
      const { error: delErr } = await estimationClient
        .from("price_analysis_items")
        .delete()
        .eq("boq_item_id", boqItemId);
      if (delErr) throw delErr;
    }

    const payload = row.proposedResources.map((res, idx) => ({
      boq_item_id: boqItemId,
      user_id: params.userId,
      project_id: params.projectId,
      resource_type: res.resource_type,
      material_category: res.material_category ?? "primary",
      description_ar: res.description_ar,
      unit: res.unit || "وحدة",
      quantity: res.quantity,
      waste_pct: res.waste_pct ?? 0,
      unit_price: res.unit_price,
      source_ref: res.source_ref,
      sort_order: idx,
    }));

    const { error: insErr } = await estimationClient.from("price_analysis_items").insert(payload as any);
    if (insErr) {
      if (previousRows.length > 0) {
        await estimationClient.from("price_analysis_items").insert(previousRows as any);
      }
      throw insErr;
    }

    await syncBoqItemBreakdownFromPa(boqItemId);
    await estimationClient
      .from("boq_items")
      .update({
        rate_source: "analysis",
        analysis_revision: Number(row.matchedBoqItem.analysis_revision ?? 0) + 1,
      } as any)
      .eq("id", boqItemId);
    await syncCoverageRecordFromAnalysis({
      projectId: params.projectId,
      boqItemId,
      userId: params.userId,
      coverageStatus: "matched",
    });
    appliedCount++;
  }

  return { appliedCount, skippedCount };
}
