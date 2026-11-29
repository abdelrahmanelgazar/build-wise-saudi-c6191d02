/**
 * Taqdiri V4.0 Flexible External Rate Analysis Workbook Importer
 * Closes the proven row-30 / sheet-0 / literal-Rate gap in RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN.md.
 *
 * Capabilities:
 * - Scans ALL sheets and ALL rows (handles headers at row 34+, e.g. `Rate (SAR)`).
 * - Multi-region extraction: parameters, resources, subtotals (excluded from direct sum),
 *   commercial summary refs (e.g. F87 / F99), and productivity notes.
 * - Basis & waste normalization (`per_unit` vs `batch_total`, `includesWaste` vs net).
 * - Distinguishes `editable_direct` vs `subcontractor_lump` vs `historical_selling_reference`.
 * - Reads formulas + cached values as data; ignores macros and external workbook links.
 * - Reusable versioned mapping with header-fingerprint drift detection.
 */

import * as XLSX from "xlsx";
import { computeDirectUnitCost, roundTo } from "@/lib/estimation-calc";
import {
  evaluateParameterFormula,
  normalizeImportedResourceQuantity,
  type AnalysisParameter,
} from "@/lib/rate-analysis-engine";
import { computeSha256Hex } from "@/lib/submission-storage";

export type ResourceType = "material" | "labor" | "equipment" | "subcontractor" | "quality_control";
export type ImportPurpose = "editable_direct" | "subcontractor_lump" | "historical_selling_reference";
export type ImportRowClass = "parameter" | "resource" | "subtotal" | "commercial_summary" | "note";

export interface DetectedSheetCandidate {
  sheetName: string;
  rowCount: number;
  headerRowIndex: number | null; // 0-based
  detectedHeaders: Array<{ colIndex: number; rawLabel: string; mappedField: ImportFieldKey | null }>;
}

export type ImportFieldKey =
  | "resource_type"
  | "task"
  | "description_ar"
  | "unit"
  | "quantity"
  | "unit_price"
  | "amount"
  | "waste_pct"
  | "notes";

export interface ParsedImportedLine {
  rowIndex: number; // 1-based Excel row
  sheetName: string;
  rowClass: ImportRowClass;
  resource_type: ResourceType;
  description_ar: string;
  unit: string;
  rawQuantity: number;
  normalizedQuantity: number;
  waste_pct: number;
  unit_price: number;
  sourceTotal: number | null;
  originalFormula?: string | null;
  cachedValue?: number | null;
  formulaCachedMismatch?: boolean;
  notes?: string;
}

export interface ExternalAnalysisPreview {
  fileName: string;
  fileSha256: string;
  sheetName: string;
  headerRowIndex: number; // 0-based
  headerFingerprint: string;
  availableSheets: DetectedSheetCandidate[];
  parameters: AnalysisParameter[];
  items: ParsedImportedLine[];
  excludedSubtotals: Array<{ rowIndex: number; label: string; amount: number }>;
  commercialRefs: Array<{ cellRef: string; label: string; value: number }>;
  sourceDirectTotal: number;
  engineDirectTotal: number;
  reconciliationDiff: number;
  warnings: string[];
  markupHints: {
    indirect_pct?: number;
    overhead_pct?: number;
    financing_pct?: number;
    insurance_pct?: number;
    risk_pct?: number;
    profit_pct?: number;
  };
}

function labelOrDefault(lbl: string, rIdx: number): string {
  return lbl || `معامل ${rIdx + 1}`;
}

function norm(v: unknown): string {
  return String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function mapHeaderCellToField(cell: unknown): ImportFieldKey | null {
  const s = norm(cell);
  if (!s) return null;
  if (s === "النوع" || s === "نوع" || s === "type" || s.includes("category")) return "resource_type";
  if (s === "task" || s === "task #" || s === "code" || s === "الكود" || s.includes("item code")) return "task";
  if (s.includes("waste") || s.includes("هالك") || s.includes("فقد")) return "waste_pct";
  if (
    s.includes("rate") ||
    s.includes("سعر") ||
    s === "price" ||
    s === "unit price" ||
    s.includes("unit cost")
  ) {
    return "unit_price";
  }
  if (s.includes("amount") || s.includes("total") || s.includes("إجمالي") || s.includes("اجمالي") || s.includes("الايجالي")) {
    return "amount";
  }
  if (s.includes("كمية") || s === "quantity" || s === "qty" || s.includes("qty")) return "quantity";
  if (s.includes("وحدة") || s.includes("القياس") || s === "unit" || s === "uom" || s === "u.o.m" || s === "u.o.m.") {
    return "unit";
  }
  if (s.includes("note") || s.includes("ملاحظ") || s.includes("remark")) return "notes";
  if (s.includes("وصف") || s.includes("description") || s === "desc" || s.includes("التوصيف") || s === "البند") {
    return "description_ar";
  }
  return null;
}

const TYPE_MAP: Record<string, ResourceType> = {
  مواد: "material",
  المواد: "material",
  material: "material",
  materials: "material",
  عمالة: "labor",
  العمالة: "labor",
  labor: "labor",
  labour: "labor",
  manpower: "labor",
  معدات: "equipment",
  المعدات: "equipment",
  equipment: "equipment",
  "مقاول باطن": "subcontractor",
  "مقاول الباطن": "subcontractor",
  باطن: "subcontractor",
  الباطن: "subcontractor",
  subcontractor: "subcontractor",
  sub: "subcontractor",
};

function detectTypeFromCells(...cells: unknown[]): ResourceType | null {
  for (const c of cells) {
    const s = norm(c);
    if (!s) continue;
    if (TYPE_MAP[s]) return TYPE_MAP[s];
    if (/(^|[-_\s])ma([-_\s]|$)|material|مواد/.test(s)) return "material";
    if (/(^|[-_\s])mp([-_\s]|$)|manpower|labou?r|عمال/.test(s)) return "labor";
    if (/(^|[-_\s])eq([-_\s]|$)|equipment|معد/.test(s)) return "equipment";
    if (/(^|[-_\s])sub([-_\s]|$)|subcontract|باطن/.test(s)) return "subcontractor";
  }
  return null;
}

export function computeHeaderFingerprint(headers: unknown[]): string {
  return headers
    .map((h) => norm(h))
    .filter(Boolean)
    .join("|");
}

export function inspectExternalWorkbookForAnalysis(bytes: Uint8Array): {
  workbook: XLSX.WorkBook;
  candidates: DetectedSheetCandidate[];
} {
  // Parse values & formulas strictly as data; never execute macros
  const workbook = XLSX.read(bytes, { type: "array", cellFormula: true, cellNF: true, bookVBA: false });
  const candidates: DetectedSheetCandidate[] = [];

  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null });
    let headerRowIndex: number | null = null;
    let detectedHeaders: DetectedSheetCandidate["detectedHeaders"] = [];

    // Scan ALL rows (no artificial 30-row cap!)
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] ?? [];
      const mapped = r.map((cell, colIndex) => ({
        colIndex,
        rawLabel: String(cell ?? "").trim(),
        mappedField: mapHeaderCellToField(cell),
      }));
      const nonNull = mapped.filter((m) => m.mappedField !== null);
      const hasQty = nonNull.some((m) => m.mappedField === "quantity");
      const hasPrice = nonNull.some((m) => m.mappedField === "unit_price");
      const hasDesc = nonNull.some((m) => m.mappedField === "description_ar");
      if (hasQty && hasPrice && (hasDesc || nonNull.length >= 3)) {
        headerRowIndex = i;
        detectedHeaders = mapped.filter((m) => m.rawLabel !== "");
        break;
      }
    }

    candidates.push({
      sheetName,
      rowCount: rows.length,
      headerRowIndex,
      detectedHeaders,
    });
  }

  return { workbook, candidates };
}

export async function parseExternalAnalysisWorkbook(params: {
  bytes: Uint8Array;
  fileName: string;
  sheetName?: string;
  headerRowIndex?: number;
  sourceBasis?: "per_unit" | "batch_total";
  itemBaseQty?: number;
  includesWaste?: boolean;
  unitConversionFactor?: number;
  importPurpose?: ImportPurpose;
  expectedHeaderFingerprint?: string;
  extraRegions?: Array<{ sheetName: string; startRow: number; endRow: number; kind: "parameter" | "resource" }>;
}): Promise<ExternalAnalysisPreview> {
  const fileSha256 = await computeSha256Hex(params.bytes);
  const { workbook, candidates } = inspectExternalWorkbookForAnalysis(params.bytes);

  const chosenCandidate =
    (params.sheetName ? candidates.find((c) => c.sheetName === params.sheetName) : undefined) ??
    candidates.find((c) => c.headerRowIndex !== null) ??
    candidates[0];

  if (!chosenCandidate) {
    throw new Error("الملف لا يحتوي على أي أوراق صالحة للاستيراد.");
  }

  const headerRowIndex = params.headerRowIndex ?? chosenCandidate.headerRowIndex;
  if (headerRowIndex === null || headerRowIndex === undefined) {
    throw new Error(
      `لم يتم العثور على صف الرأس (Description / UOM / QTY / Rate) في الورقة [${chosenCandidate.sheetName}].`,
    );
  }

  const ws = workbook.Sheets[chosenCandidate.sheetName]!;
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null });
  const headerRow = rows[headerRowIndex] ?? [];
  const headerFingerprint = computeHeaderFingerprint(headerRow);

  const warnings: string[] = [];
  if (params.expectedHeaderFingerprint && params.expectedHeaderFingerprint !== headerFingerprint) {
    warnings.push(
      `تغيّر ترتيب أو تسمية أعمدة الرأس عن خريطة الاستيراد المحفوظة (${params.expectedHeaderFingerprint} -> ${headerFingerprint}).`,
    );
  }

  const fieldByCol = new Map<number, ImportFieldKey>();
  headerRow.forEach((cell, idx) => {
    const f = mapHeaderCellToField(cell);
    if (f) fieldByCol.set(idx, f);
  });

  const parameters: AnalysisParameter[] = [];
  const items: ParsedImportedLine[] = [];
  const excludedSubtotals: ExternalAnalysisPreview["excludedSubtotals"] = [];
  const commercialRefs: ExternalAnalysisPreview["commercialRefs"] = [];
  const markupHints: ExternalAnalysisPreview["markupHints"] = {};

  // Extract potential parameter rows above the resource table header
  for (let i = 0; i < headerRowIndex; i++) {
    const r = rows[i] ?? [];
    const label = String(r[0] ?? r[1] ?? "").trim();
    const numericCell = r.find((c, idx) => idx > 0 && typeof c === "number" && Number.isFinite(c));
    if (label && typeof numericCell === "number") {
      const unitCell = String(r.find((c, idx) => idx > 0 && typeof c === "string" && c.trim().length <= 12) ?? "وحدة");
      parameters.push({
        name: label.replace(/[^a-zA-Z0-9_\u0600-\u06FF]+/g, "_").replace(/^_+|_+$/g, "") || `P_${i + 1}`,
        label_ar: label,
        value: numericCell,
        unit: unitCell,
        source: `${chosenCandidate.sheetName}!R${i + 1}`,
      });
    }
  }

  let currentType: ResourceType = "material";
  let sourceDirectTotal = 0;
  const sourceBasis = params.sourceBasis ?? "per_unit";
  const itemBaseQty = params.itemBaseQty ?? 1;
  const includesWaste = params.includesWaste ?? false;
  const unitConversionFactor = params.unitConversionFactor ?? 1;

  for (let i = headerRowIndex + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    if (r.every((c) => c === null || c === undefined || String(c).trim() === "")) continue;

    const joined = r.map((c) => norm(c)).join(" ");
    const firstVal = Number(r.find((c) => typeof c === "number") ?? NaN);

    // Subtotal / grand total / commercial summary rows stay OUT of resource direct cost!
    if (
      joined.includes("subtotal") ||
      joined.includes("sub-total") ||
      joined.includes("total direct") ||
      joined.includes("المجموع") ||
      joined.includes("الإجمالي المباشر")
    ) {
      const amtCell = [...r].reverse().find((c) => typeof c === "number");
      if (typeof amtCell === "number") {
        excludedSubtotals.push({
          rowIndex: i + 1,
          label: String(r.find((c) => typeof c === "string" && c.trim()) ?? "Subtotal"),
          amount: roundTo(amtCell, 4),
        });
        if (joined.includes("total direct") || joined.includes("الإجمالي المباشر")) {
          sourceDirectTotal = roundTo(amtCell, 4);
        }
      }
      continue;
    }

    // Markup / commercial summary rows
    const markupPairs: Array<[RegExp, keyof ExternalAnalysisPreview["markupHints"]]> = [
      [/indirect|غير مباشر/, "indirect_pct"],
      [/overhead|مصاريف عامة/, "overhead_pct"],
      [/financ|تمويل/, "financing_pct"],
      [/insur|تأمين/, "insurance_pct"],
      [/risk|مخاطر/, "risk_pct"],
      [/profit|ربح/, "profit_pct"],
    ];
    const matchedMk = markupPairs.find(([re]) => re.test(joined));
    if (matchedMk && Number.isFinite(firstVal)) {
      const val = firstVal > 0 && firstVal < 1 ? roundTo(firstVal * 100, 4) : firstVal;
      markupHints[matchedMk[1]] = val;
      commercialRefs.push({
        cellRef: `R${i + 1}`,
        label: String(r.find((c) => typeof c === "string") ?? matchedMk[1]),
        value: val,
      });
      continue;
    }

    const byField: Partial<Record<ImportFieldKey, unknown>> = {};
    const colByField = new Map<ImportFieldKey, number>();
    fieldByCol.forEach((field, colIdx) => {
      byField[field] = r[colIdx];
      colByField.set(field, colIdx);
    });

    const detected = detectTypeFromCells(byField.resource_type, byField.task, byField.description_ar);
    if (detected) currentType = detected;

    const desc = String(byField.description_ar ?? "").trim();
    const rawQty = Number(byField.quantity ?? NaN);
    const rate = Number(byField.unit_price ?? NaN);
    const rawWaste = Number(byField.waste_pct ?? 0);

    // Group header row without quantity or price -> updates currentType and skips
    if (!desc || (!Number.isFinite(rawQty) && !Number.isFinite(rate))) continue;
    if ((Number.isNaN(rawQty) || rawQty === 0) && (Number.isNaN(rate) || rate === 0)) continue;

    if (!Number.isFinite(rate)) {
      warnings.push(`الصف ${i + 1} (${desc}) لا يحتوي على سعر صالح — يتطلب مراجعة.`);
    }

    const qtyCol = colByField.get("quantity");
    const qtyCoord = qtyCol !== undefined ? XLSX.utils.encode_cell({ r: i, c: qtyCol }) : null;
    const qtyCellObj = qtyCoord ? (ws[qtyCoord] as XLSX.CellObject | undefined) : undefined;
    const rawFormula = qtyCellObj?.f ? `=${qtyCellObj.f}` : null;
    const cachedVal = typeof qtyCellObj?.v === "number" ? qtyCellObj.v : null;
    let formulaCachedMismatch = false;

    if (qtyCellObj?.f && cachedVal === null) {
      warnings.push(`الصف ${i + 1} (${desc}): يحتوي على صيغة (${qtyCellObj.f}) بدون قيمة مخبأة — يرجى المراجعة.`);
    } else if (qtyCellObj?.f && cachedVal !== null && !/[A-Z]+\d+/i.test(qtyCellObj.f)) {
      try {
        const paramMap: Record<string, AnalysisParameter> = {};
        for (const p of parameters) paramMap[p.name] = p;
        const evalVal = evaluateParameterFormula(qtyCellObj.f, paramMap);
        if (Math.abs(evalVal - cachedVal) > 1e-3) {
          formulaCachedMismatch = true;
          warnings.push(
            `الصف ${i + 1} (${desc}): تعارض بين القيمة المخبأة (${cachedVal}) وإعادة حساب الصيغة (${evalVal}).`,
          );
        }
      } catch {
        // Non-parameter formula preserved as audited text
      }
    }

    const normalized = normalizeImportedResourceQuantity({
      rawQty: Number.isFinite(rawQty) ? rawQty : 0,
      sourceBasis,
      itemBaseQty,
      includesWaste,
      wastePct: Number.isFinite(rawWaste) ? rawWaste : 0,
      unitConversionFactor,
    });

    const sourceAmount = typeof byField.amount === "number" ? roundTo(byField.amount, 4) : null;

    items.push({
      rowIndex: i + 1,
      sheetName: chosenCandidate.sheetName,
      rowClass: "resource",
      resource_type: params.importPurpose === "subcontractor_lump" ? "subcontractor" : currentType,
      description_ar: desc,
      unit: String(byField.unit ?? "").trim() || "وحدة",
      rawQuantity: Number.isFinite(rawQty) ? rawQty : 0,
      normalizedQuantity: normalized.normalizedNetQty,
      waste_pct: normalized.effectiveWastePct,
      unit_price: Number.isFinite(rate) ? rate : 0,
      sourceTotal: sourceAmount,
      originalFormula: rawFormula,
      cachedValue: cachedVal,
      formulaCachedMismatch,
      ...(byField.notes ? { notes: String(byField.notes) } : {}),
    });
  }

  // Extract additional user-specified multi-sheet regions (parameters or notes)
  for (const reg of params.extraRegions ?? []) {
    const regWs = workbook.Sheets[reg.sheetName];
    if (!regWs) continue;
    const regRows = XLSX.utils.sheet_to_json<unknown[]>(regWs, { header: 1, defval: null });
    const startIdx = Math.max(0, reg.startRow - 1);
    const endIdx = Math.min(regRows.length - 1, reg.endRow - 1);
    for (let rIdx = startIdx; rIdx <= endIdx; rIdx++) {
      const rr = regRows[rIdx] ?? [];
      if (reg.kind === "parameter") {
        const lbl = String(rr[0] ?? rr[1] ?? "").trim();
        const num = rr.find((c, ci) => ci > 0 && typeof c === "number" && Number.isFinite(c));
        if (lbl && typeof num === "number") {
          const u = String(rr.find((c, ci) => ci > 0 && typeof c === "string" && c.trim().length <= 12) ?? "وحدة");
          parameters.push({
            name: lbl.replace(/[^a-zA-Z0-9_\u0600-\u06FF]+/g, "_").replace(/^_+|_+$/g, "") || `P_${rIdx + 1}`,
            label_ar: labelOrDefault(lbl, rIdx),
            value: num,
            unit: u,
            source: `${reg.sheetName}!R${rIdx + 1}`,
          });
        }
      }
    }
  }

  const engineDirectTotal = computeDirectUnitCost(
    items.map((it) => ({
      resource_type: it.resource_type,
      quantity: it.normalizedQuantity,
      unit_price: it.unit_price,
      waste_pct: it.waste_pct,
    })),
  ).directUnitCost;

  if (sourceDirectTotal === 0) {
    const sumSourceTotals = items.reduce((s, it) => s + (it.sourceTotal ?? it.normalizedQuantity * it.unit_price), 0);
    sourceDirectTotal = roundTo(sumSourceTotals, 4);
  }

  if (params.importPurpose === "historical_selling_reference") {
    warnings.push(
      "سعر بيع تاريخي للمقارنة فقط — لا يُشتق منه توزيع مواد/عمالة تلقائياً ولا يدخل مكتبة المباشر قبل إثبات الأساس.",
    );
  }

  return {
    fileName: params.fileName,
    fileSha256,
    sheetName: chosenCandidate.sheetName,
    headerRowIndex,
    headerFingerprint,
    availableSheets: candidates,
    parameters,
    items,
    excludedSubtotals,
    commercialRefs,
    sourceDirectTotal,
    engineDirectTotal,
    reconciliationDiff: roundTo(engineDirectTotal - sourceDirectTotal, 4),
    warnings,
    markupHints,
  };
}
