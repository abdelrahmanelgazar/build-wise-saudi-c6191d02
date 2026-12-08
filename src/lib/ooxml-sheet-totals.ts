import JSZip from "jszip";
import * as XLSX from "xlsx";
import { roundTo } from "./estimation-calc";
import type { WritebackRowInput } from "./excel-roundtrip";

export type SheetTotalActionKind =
  | "kept_existing"
  | "repaired_existing"
  | "inserted_total"
  | "needs_placement_override"
  | "excluded_non_boq";

export interface SheetTotalReport {
  sheetName: string;
  sheetPath: string;
  action: SheetTotalActionKind;
  totalCellRef: string | null;
  totalCol: string | null;
  totalRow: number | null;
  itemTotalRefs: string[];
  pricedCount: number;
  zeroPricedApprovedCount: number;
  unpricedCount: number;
  optionalExcludedCount: number;
  oldTotalValue: number | null;
  computedTotalValue: number;
  discrepancy: number;
  formulaWritten: string | null;
  reason: string;
  affectedCells: string[];
}

export interface SheetTotalsPreviewReport {
  reconciliationPassed: boolean;
  summarySheetName: string;
  existingSummaryDetected: boolean;
  summaryAction: "linked_existing" | "created_new" | "updated_existing_summary";
  baseProjectTotal: number;
  discountAmount: number;
  vatAmount: number;
  netProjectTotal: number;
  sheetReports: SheetTotalReport[];
  warnings: string[];
}

const NON_BOQ_SHEET_PATTERN =
  /^(?:شروط|ملاحظات|المواصفات|تحليل|الموارد|rate\s*analysis|terms|conditions|notes|cover|غلاف|Direct_Cost_Summary|Rate_Analysis_Appendix)/i;

const SUMMARY_SHEET_NAME_PATTERN =
  /^(?:summary|bill\s*summary|project\s*summary|إجماليات\s*الأقسام|ملخص(?:\s*المشروع)?|خلاصة)$/i;

const TOTAL_LABEL_PATTERN =
  /(?:^|\s)(?:إجمالي\s*(?:القسم|الورقة|الأعمال|الباب|المشروع)?|الإجمالي\s*(?:العام)?|المجموع\s*(?:الكلي|العام)?|grand\s*total|section\s*total|sheet\s*total|total\s*amount)(?:\s|$|:)/i;

const FOOTER_OR_SIG_PATTERN =
  /(?:توقيع|الختم|اعتماد|المهندس|المقاول|signature|approved\s*by|stamp)/i;

function rowNumFromRef(ref: string): number {
  const m = /^[A-Z]+(\d+)$/i.exec(ref.trim());
  return m ? Number(m[1]) : 0;
}

function colFromRef(ref: string): string {
  const m = /^([A-Z]+)\d+$/i.exec(ref.trim());
  return m ? m[1]!.toUpperCase() : "K";
}

function colIdx(col: string): number {
  return XLSX.utils.decode_col(col.toUpperCase());
}

function escapeSheetRefName(sheetName: string): string {
  return `'${sheetName.replaceAll("'", "''")}'`;
}

function extractFormulaRefs(formula: string): string[] {
  const cleaned = formula.replace(/^=/, "").toUpperCase();
  const refs: string[] = [];
  const rangeRe = /([A-Z]+)(\d+)\s*:\s*([A-Z]+)(\d+)/g;
  let rm: RegExpExecArray | null;
  while ((rm = rangeRe.exec(cleaned)) !== null) {
    const c1 = rm[1]!;
    const r1 = Number(rm[2]!);
    const c2 = rm[3]!;
    const r2 = Number(rm[4]!);
    if (c1 === c2) {
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
        refs.push(`${c1}${r}`);
      }
    }
  }
  const singleRe = /(?<![A-Z0-9_!])([A-Z]+)(\d+)(?![A-Z0-9_:])/g;
  let sm: RegExpExecArray | null;
  while ((sm = singleRe.exec(cleaned)) !== null) {
    refs.push(`${sm[1]}${sm[2]}`);
  }
  return Array.from(new Set(refs));
}

function buildCompactSumFormula(refs: string[]): string {
  if (refs.length === 0) return "=0";
  const col = colFromRef(refs[0]!);
  const allSameCol = refs.every((r) => colFromRef(r) === col);
  if (!allSameCol) {
    return `=SUM(${refs.join(",")})`;
  }
  const rows = Array.from(new Set(refs.map(rowNumFromRef))).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = rows[0]!;
  let prev = rows[0]!;
  for (let i = 1; i < rows.length; i++) {
    const cur = rows[i]!;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? `${col}${start}` : `${col}${start}:${col}${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? `${col}${start}` : `${col}${start}:${col}${prev}`);
  return `=SUM(${ranges.join(",")})`;
}

function patchFormulaCellInXml(
  xml: string,
  cellRef: string,
  formula: string,
  cachedValue: number,
): string {
  const rowNum = rowNumFromRef(cellRef);
  if (!rowNum) return xml;
  const cleanFormula = formula.replace(/^=/, "");
  const escapedRef = cellRef.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cellRe = new RegExp(
    `<c\\b([^>]*\\br="${escapedRef}"[^>]*)\\/>|<c\\b([^>]*\\br="${escapedRef}"[^>]*)>([\\s\\S]*?)<\\/c>`,
  );
  const m = cellRe.exec(xml);
  if (m) {
    const attrs = (m[1] ?? m[2] ?? "").replace(/\s*\bt="[^"]*"/g, "");
    const replacement = `<c${attrs}><f>${cleanFormula}</f><v>${cachedValue}</v></c>`;
    return xml.slice(0, m.index) + replacement + xml.slice(m.index + m[0].length);
  }
  const newCell = `<c r="${cellRef}"><f>${cleanFormula}</f><v>${cachedValue}</v></c>`;
  const rowRe = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`);
  const rm = rowRe.exec(xml);
  if (rm) {
    const targetCol = colIdx(colFromRef(cellRef));
    const body = rm[2]!;
    const sibRe = /<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>/g;
    let insertAt = body.length;
    let sib: RegExpExecArray | null;
    while ((sib = sibRe.exec(body)) !== null) {
      if (colIdx(colFromRef(sib[1]!)) > targetCol) {
        insertAt = sib.index;
        break;
      }
    }
    const updatedRow = rm[1]! + body.slice(0, insertAt) + newCell + body.slice(insertAt) + rm[3]!;
    return xml.slice(0, rm.index) + updatedRow + xml.slice(rm.index + rm[0].length);
  }
  const closeIdx = xml.indexOf("</sheetData>");
  if (closeIdx === -1) return xml;
  return xml.slice(0, closeIdx) + `<row r="${rowNum}">${newCell}</row>` + xml.slice(closeIdx);
}

function patchTextCellInXml(xml: string, cellRef: string, text: string): string {
  const rowNum = rowNumFromRef(cellRef);
  if (!rowNum) return xml;
  const escapedText = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escapedRef = cellRef.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cellRe = new RegExp(
    `<c\\b([^>]*\\br="${escapedRef}"[^>]*)\\/>|<c\\b([^>]*\\br="${escapedRef}"[^>]*)>([\\s\\S]*?)<\\/c>`,
  );
  const existingMatch = cellRe.exec(xml);
  const newCell = `<c r="${cellRef}" t="inlineStr"><is><t xml:space="preserve">${escapedText}</t></is></c>`;
  if (existingMatch) {
    return xml.slice(0, existingMatch.index) + newCell + xml.slice(existingMatch.index + existingMatch[0].length);
  }
  const rowRe = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`);
  const rm = rowRe.exec(xml);
  if (rm) {
    const body = rm[2]!;
    const targetCol = colIdx(colFromRef(cellRef));
    const sibRe = /<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>/g;
    let insertAt = body.length;
    let sib: RegExpExecArray | null;
    while ((sib = sibRe.exec(body)) !== null) {
      if (colIdx(colFromRef(sib[1]!)) > targetCol) {
        insertAt = sib.index;
        break;
      }
    }
    const updatedRow = rm[1]! + body.slice(0, insertAt) + newCell + body.slice(insertAt) + rm[3]!;
    return xml.slice(0, rm.index) + updatedRow + xml.slice(rm.index + rm[0].length);
  }
  const closeIdx = xml.indexOf("</sheetData>");
  if (closeIdx === -1) return xml;
  return xml.slice(0, closeIdx) + `<row r="${rowNum}">${newCell}</row>` + xml.slice(closeIdx);
}

function pickAvailableSummaryName(existingNames: string[]): string {
  if (!existingNames.includes("SUMMARY")) return "SUMMARY";
  let i = 1;
  while (existingNames.includes(`SUMMARY_${i}`)) i++;
  return `SUMMARY_${i}`;
}

function detectSummarySheet(wb: XLSX.WorkBook): string | null {
  for (const name of wb.SheetNames) {
    if (SUMMARY_SHEET_NAME_PATTERN.test(name.trim())) return name;
    const ws = wb.Sheets[name];
    if (!ws || !ws["!ref"]) continue;
    let crossSheetRefs = 0;
    for (const addr of Object.keys(ws)) {
      if (addr.startsWith("!")) continue;
      const cell = ws[addr] as XLSX.CellObject | undefined;
      if (cell?.f && cell.f.includes("!")) crossSheetRefs++;
    }
    if (crossSheetRefs >= 2) return name;
  }
  return null;
}

function isSheetProtectedOrLockedCell(xml: string | undefined, targetRef: string): boolean {
  if (!xml) return false;
  if (/<sheetProtection\b/i.test(xml)) return true;
  const mergeMatches = xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+:[A-Z]+\d+)"/gi);
  const tCol = colIdx(colFromRef(targetRef));
  const tRow = rowNumFromRef(targetRef);
  for (const mm of mergeMatches) {
    const [s, e] = mm[1]!.split(":");
    const sC = colIdx(colFromRef(s!));
    const eC = colIdx(colFromRef(e!));
    const sR = rowNumFromRef(s!);
    const eR = rowNumFromRef(e!);
    if (tRow >= sR && tRow <= eR && tCol >= sC && tCol <= eC && (tRow !== sR || tCol !== sC)) {
      return true;
    }
  }
  return false;
}

/**
 * Package D: Analyzes and optionally writes per-sheet totals and a live-linked `SUMMARY` sheet
 * into an OOXML workbook package, keeping owner layout/styles intact and reconciling every sheet.
 */
export async function processSheetTotalsAndSummaryInZip(params: {
  zip: JSZip;
  sheetPaths: Map<string, string>;
  rows: WritebackRowInput[];
  resolvedLineTotalsByRowId: Map<string, { rate: number; total: number }>;
  placementOverrides?: Record<string, string> | undefined;
  appendSheetFn: (zip: JSZip, sheetName: string, ws: XLSX.WorkSheet) => Promise<void>;
  writeChanges: boolean;
  allowedCellsBySheetPath: Map<string, Set<string>>;
}): Promise<SheetTotalsPreviewReport> {
  const buf = await params.zip.generateAsync({ type: "uint8array" });
  const wb = XLSX.read(buf, { type: "buffer", cellFormula: true });
  const existingSummary = detectSummarySheet(wb);

  const warnings: string[] = [];
  const sheetReports: SheetTotalReport[] = [];
  const rowsBySheet = new Map<string, WritebackRowInput[]>();
  const firstSheet = wb.SheetNames[0] ?? "";

  for (const r of params.rows) {
    const sName = r.sheet_name || firstSheet;
    if (!sName) continue;
    rowsBySheet.set(sName, [...(rowsBySheet.get(sName) ?? []), r]);
  }

  for (const sheetName of wb.SheetNames) {
    if (sheetName === existingSummary || NON_BOQ_SHEET_PATTERN.test(sheetName.trim())) {
      const sheetPath = params.sheetPaths.get(sheetName) ?? "";
      sheetReports.push({
        sheetName,
        sheetPath,
        action: "excluded_non_boq",
        totalCellRef: null,
        totalCol: null,
        totalRow: null,
        itemTotalRefs: [],
        pricedCount: 0,
        zeroPricedApprovedCount: 0,
        unpricedCount: 0,
        optionalExcludedCount: 0,
        oldTotalValue: null,
        computedTotalValue: 0,
        discrepancy: 0,
        formulaWritten: null,
        reason: sheetName === existingSummary ? "ورقة ملخص قائمة مستبعدة من تجميع الأوراق" : "ورقة شروط/تحليل مستبعدة من التجميع",
        affectedCells: [],
      });
      continue;
    }

    const sheetPath = params.sheetPaths.get(sheetName) ?? "";
    const ws = wb.Sheets[sheetName];
    const sheetRows = rowsBySheet.get(sheetName) ?? [];
    if (!ws || sheetRows.length === 0) continue;

    let pricedCount = 0;
    let zeroPricedApprovedCount = 0;
    let unpricedCount = 0;
    let optionalExcludedCount = 0;
    const itemTotalRefs: string[] = [];
    let computedTotalValue = 0;
    let maxItemRow = 0;
    let detectedTotalCol: string | null = null;

    for (const row of sheetRows) {
      if (row.is_group) continue;
      if (row.row_kind && row.row_kind !== "item") continue;
      const isOptional = /(?:^|\b)(?:اختياري|بديل|optional|alternate)(?:\b|$)/i.test(row.description_ar ?? "");
      if (isOptional) {
        optionalExcludedCount++;
        continue;
      }
      const pricing = params.resolvedLineTotalsByRowId.get(row.id) ?? { rate: 0, total: 0 };
      const qty = Number(row.quantity ?? 0);
      if (row.manual_unit_price === 0 && pricing.rate === 0) {
        zeroPricedApprovedCount++;
      } else if (pricing.rate > 0 && qty > 0) {
        pricedCount++;
      } else {
        unpricedCount++;
      }

      if (row.total_cell_ref) {
        itemTotalRefs.push(row.total_cell_ref.toUpperCase());
        detectedTotalCol = detectedTotalCol ?? colFromRef(row.total_cell_ref);
        maxItemRow = Math.max(maxItemRow, rowNumFromRef(row.total_cell_ref));
      } else if (row.excel_row_index) {
        maxItemRow = Math.max(maxItemRow, row.excel_row_index);
      }
      computedTotalValue = roundTo(computedTotalValue + pricing.total, 2);
    }

    if (itemTotalRefs.length === 0) continue;
    const totalCol = detectedTotalCol ?? "K";
    const range = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : { s: { r: 0, c: 0 }, e: { r: maxItemRow, c: 12 } };

    // Locate existing sheet total row after maxItemRow (or matching TOTAL_LABEL_PATTERN)
    let existingTotalRow: number | null = null;
    let footerStartRow: number | null = null;
    for (let r = maxItemRow + 1; r <= range.e.r + 1; r++) {
      let rowText = "";
      for (let c = 0; c <= Math.min(range.e.c, 14); c++) {
        const v = ws[XLSX.utils.encode_cell({ r: r - 1, c })]?.v;
        if (typeof v === "string") rowText += " " + v;
      }
      if (!existingTotalRow && TOTAL_LABEL_PATTERN.test(rowText)) {
        existingTotalRow = r;
      } else if (!footerStartRow && FOOTER_OR_SIG_PATTERN.test(rowText)) {
        footerStartRow = r;
      }
    }

    const expectedFormula = buildCompactSumFormula(itemTotalRefs);
    const overrideRef = params.placementOverrides?.[sheetName]?.toUpperCase();
    const insertRow = footerStartRow && footerStartRow > maxItemRow + 1 ? footerStartRow - 1 : maxItemRow + 1;
    const targetRef = overrideRef ?? (existingTotalRow ? `${totalCol}${existingTotalRow}` : `${totalCol}${insertRow}`);
    const targetRow = rowNumFromRef(targetRef);

    const sheetXml = sheetPath ? await params.zip.file(sheetPath)?.async("string") : undefined;
    if (isSheetProtectedOrLockedCell(sheetXml, targetRef) && !overrideRef) {
      warnings.push(`الورقة ${sheetName} محمية أو الخلية ${targetRef} مدمجة؛ يلزم اختيار موضع مسموح.`);
      sheetReports.push({
        sheetName,
        sheetPath,
        action: "needs_placement_override",
        totalCellRef: targetRef,
        totalCol: colFromRef(targetRef),
        totalRow: targetRow,
        itemTotalRefs,
        pricedCount,
        zeroPricedApprovedCount,
        unpricedCount,
        optionalExcludedCount,
        oldTotalValue: null,
        computedTotalValue,
        discrepancy: computedTotalValue,
        formulaWritten: null,
        reason: "ورقة محمية أو خلية مدمجة — اختر موضع إجمالي بديل أو عُد للأصل",
        affectedCells: [targetRef],
      });
      continue;
    }

    const existingCell = ws[targetRef] as XLSX.CellObject | undefined;
    const oldVal = typeof existingCell?.v === "number" ? roundTo(existingCell.v, 2) : null;
    const existingFormula = existingCell?.f ? `=${existingCell.f.replace(/^=/, "")}` : null;

    let action: SheetTotalActionKind = "inserted_total";
    let reason = "إدراج إجمالي الورقة بصيغة SUM قبل التذييل";

    if (existingTotalRow) {
      const coveredRefs = existingFormula ? extractFormulaRefs(existingFormula) : [];
      const allCovered = itemTotalRefs.every((ref) => coveredRefs.includes(ref));
      const noExtras = coveredRefs.every((ref) => itemTotalRefs.includes(ref));
      const valueMatches = oldVal !== null && Math.abs(oldVal - computedTotalValue) <= 0.01;
      if (existingFormula && allCovered && noExtras && valueMatches) {
        action = "kept_existing";
        reason = "إجمالي الورقة قائم وصحيح ومغطٍّ لجميع البنود المستحقة";
      } else {
        action = "repaired_existing";
        reason = !existingFormula
          ? "إجمالي الورقة كان رقماً ثابتاً — تم استبداله بصيغة SUM الكاملة"
          : !allCovered
            ? "صيغة الإجمالي القائمة كانت تسقط بنداً أو أكثر (بما في ذلك بند بقيمة 0) — تم إصلاح النطاق"
            : "تم تحديث القيمة المخزنة لإجمالي الورقة لتطابق البنود";
      }
    }

    if (params.writeChanges && sheetXml && sheetPath) {
      let nextXml = sheetXml;
      if (!existingTotalRow && !overrideRef && !ws[`B${targetRow}`]?.v) {
        nextXml = patchTextCellInXml(nextXml, `B${targetRow}`, `إجمالي ${sheetName}`);
        const allowed = params.allowedCellsBySheetPath.get(sheetPath) ?? new Set<string>();
        allowed.add(`B${targetRow}`);
        params.allowedCellsBySheetPath.set(sheetPath, allowed);
      }
      nextXml = patchFormulaCellInXml(nextXml, targetRef, expectedFormula, computedTotalValue);
      const allowed = params.allowedCellsBySheetPath.get(sheetPath) ?? new Set<string>();
      allowed.add(targetRef);
      params.allowedCellsBySheetPath.set(sheetPath, allowed);
      params.zip.file(sheetPath, nextXml);
    }

    sheetReports.push({
      sheetName,
      sheetPath,
      action,
      totalCellRef: targetRef,
      totalCol: colFromRef(targetRef),
      totalRow: targetRow,
      itemTotalRefs,
      pricedCount,
      zeroPricedApprovedCount,
      unpricedCount,
      optionalExcludedCount,
      oldTotalValue: oldVal,
      computedTotalValue,
      discrepancy: oldVal !== null ? roundTo(computedTotalValue - oldVal, 2) : 0,
      formulaWritten: expectedFormula,
      reason,
      affectedCells: [targetRef],
    });
  }

  const billableReports = sheetReports.filter(
    (s) => s.action !== "excluded_non_boq" && s.action !== "needs_placement_override" && s.totalCellRef,
  );
  const baseProjectTotal = roundTo(
    billableReports.reduce((acc, s) => acc + s.computedTotalValue, 0),
    2,
  );

  // Detect any commercial discount / VAT rows in an existing summary sheet (kept separated from base subtotal)
  let discountAmount = 0;
  let vatAmount = 0;
  if (existingSummary && wb.Sheets[existingSummary]) {
    const sWs = wb.Sheets[existingSummary]!;
    const sRange = sWs["!ref"] ? XLSX.utils.decode_range(sWs["!ref"]) : null;
    if (sRange) {
      for (let r = 0; r <= sRange.e.r; r++) {
        let label = "";
        let numVal: number | null = null;
        for (let c = 0; c <= Math.min(sRange.e.c, 10); c++) {
          const v = sWs[XLSX.utils.encode_cell({ r, c })]?.v;
          if (typeof v === "string") label += " " + v;
          else if (typeof v === "number") numVal = v;
        }
        if (numVal !== null && /(خصم|حسم|discount)/i.test(label)) {
          discountAmount = roundTo(Math.abs(numVal), 2);
        } else if (numVal !== null && /(ضريبة|vat|15%)/i.test(label)) {
          vatAmount = roundTo(numVal, 2);
        }
      }
    }
  }

  const netProjectTotal = roundTo(baseProjectTotal - discountAmount + vatAmount, 2);
  let summarySheetName = existingSummary ?? pickAvailableSummaryName(wb.SheetNames);
  const summaryAction: SheetTotalsPreviewReport["summaryAction"] = existingSummary
    ? "linked_existing"
    : "created_new";

  if (params.writeChanges && !existingSummary && billableReports.length > 0) {
    const aoa: Array<Array<string | number | { t: "n"; v: number; f: string } | { t: "s"; v: string; l: { Target: string } }>> = [
      ["ورقة العمل / القسم", "الرابط إلى الإجمالي", "عدد البنود المسعّرة", "غير مسعّر", "إجمالي الورقة (ر.س)"],
    ];
    billableReports.forEach((rep) => {
      const refTarget = `${escapeSheetRefName(rep.sheetName)}!${rep.totalCellRef}`;
      aoa.push([
        rep.sheetName,
        { t: "s", v: `${rep.sheetName}!${rep.totalCellRef}`, l: { Target: `#${refTarget}` } },
        rep.pricedCount + rep.zeroPricedApprovedCount,
        rep.unpricedCount,
        { t: "n", v: rep.computedTotalValue, f: refTarget },
      ]);
    });
    const lastDataRow = billableReports.length + 1;
    aoa.push([
      "الإجمالي الأساسي للمشروع (Base Project Total)",
      "",
      billableReports.reduce((a, r) => a + r.pricedCount + r.zeroPricedApprovedCount, 0),
      billableReports.reduce((a, r) => a + r.unpricedCount, 0),
      { t: "n", v: baseProjectTotal, f: `SUM(E2:E${lastDataRow})` },
    ]);

    const summaryWs = XLSX.utils.aoa_to_sheet(aoa);
    await params.appendSheetFn(params.zip, summarySheetName, summaryWs);
  }

  const reconciliationPassed =
    warnings.length === 0 && !sheetReports.some((s) => s.action === "needs_placement_override");

  return {
    reconciliationPassed,
    summarySheetName,
    existingSummaryDetected: Boolean(existingSummary),
    summaryAction,
    baseProjectTotal,
    discountAmount,
    vatAmount,
    netProjectTotal,
    sheetReports,
    warnings,
  };
}
