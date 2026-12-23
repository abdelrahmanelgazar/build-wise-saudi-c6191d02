/**
 * Browser-local Excel adapter (XLSX / XLSM data+formulas only / XLS / CSV).
 * Zero server upload; macros are never executed.
 */

import * as XLSX from "xlsx";
import { detectHeaderRowIndex } from "../engine/headerDetector";
import { normalizeFormulaToR1C1 } from "../engine/formulaNormalizer";
import {
  SOFT_ROW_WARNING_LIMIT,
  type CanonicalCell,
  type CanonicalRow,
  type CanonicalSheet,
  type CanonicalWorkbook,
} from "../types/canonical";

function colIdxToLetter(idx: number): string {
  let n = idx;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

import type { WorkbookMetadataSnapshot } from "../engine/workbookMetadataDiff";

export function extractWorkbookMetadataFromBuffer(params: {
  buffer: ArrayBuffer;
  fileName: string;
}): WorkbookMetadataSnapshot {
  const wb = XLSX.read(params.buffer, {
    type: "array",
    cellFormula: true,
    cellNF: true,
    cellStyles: true,
  });
  const comments: Record<string, string> = {};
  const definedNames: Record<string, string> = {};
  const formats: WorkbookMetadataSnapshot["formats"] = {};

  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    for (const addr of Object.keys(ws)) {
      if (addr.startsWith("!")) continue;
      const cell = ws[addr] as XLSX.CellObject | undefined;
      if (!cell) continue;
      if (cell.c && cell.c.length > 0) {
        comments[`${name}!${addr}`] = cell.c.map((x) => x.t ?? "").join(" | ").trim();
      }
      if (cell.z && cell.z !== "General") {
        formats[`${name}!${addr}`] = { borderStyle: String(cell.z) };
      }
    }
  }
  for (const dn of wb.Workbook?.Names ?? []) {
    if (dn.Name) definedNames[dn.Name] = String(dn.Ref ?? "");
  }
  return { fileName: params.fileName, comments, definedNames, formats };
}

export function parseWorkbookArrayBuffer(params: {
  buffer: ArrayBuffer;
  fileName: string;
  sha256?: string | null;
}): CanonicalWorkbook {
  const wb = XLSX.read(params.buffer, {
    type: "array",
    cellFormula: true,
    cellNF: true,
    cellStyles: false,
  });
  const warnings: string[] = [];
  if (params.fileName.toLowerCase().endsWith(".xlsm")) {
    warnings.push("تمت قراءة ملف XLSM كبيانات ومعادلات فقط دون تشغيل أي وحدات ماكرو (VBA).");
  }

  let rowLimitWarning = false;
  const sheets: CanonicalSheet[] = wb.SheetNames.map((name, orderIndex) => {
    const ws = wb.Sheets[name]!;
    const meta = wb.Workbook?.Sheets?.[orderIndex];
    const isHidden = Boolean(meta?.Hidden);
    const sheetWarnings: string[] = [];
    if (isHidden) sheetWarnings.push(`الورقة «${name}» مخفية في الملف الأصلي.`);

    const rawMatrix = XLSX.utils.sheet_to_json<Array<string | number | boolean | null>>(ws, {
      header: 1,
      defval: null,
      raw: true,
    });

    const headerRowIndex = detectHeaderRowIndex(rawMatrix);
    const rawHeaders = rawMatrix[headerRowIndex] ?? [];
    const colCount = Math.max(
      rawHeaders.length,
      ...rawMatrix.slice(headerRowIndex + 1, headerRowIndex + 50).map((r) => r?.length ?? 0),
      1,
    );
    const headers = Array.from({ length: colCount }, (_, c) => {
      const v = rawHeaders[c];
      return v === null || v === undefined ? `Col ${colIdxToLetter(c)}` : String(v).trim();
    });

    const dataRows = rawMatrix.slice(headerRowIndex + 1);
    if (dataRows.length >= SOFT_ROW_WARNING_LIMIT) {
      rowLimitWarning = true;
      sheetWarnings.push(`الورقة تحتوي على ${dataRows.length} صفاً — يُنصح بتشغيل المقارنة عبر Web Worker.`);
    }

    const rows: CanonicalRow[] = dataRows.map((arr, offset) => {
      const sourceRowIndex = headerRowIndex + 1 + offset;
      const cells: Record<number, CanonicalCell> = {};
      let nonEmpty = false;
      for (let c = 0; c < colCount; c++) {
        const addr = `${colIdxToLetter(c)}${sourceRowIndex + 1}`;
        const cellObj = ws[addr] as XLSX.CellObject | undefined;
        const val = arr?.[c] ?? null;
        const formula = cellObj?.f ? `=${cellObj.f}` : null;
        if (val !== null && String(val).trim() !== "") nonEmpty = true;
        else if (!formula) continue;

        let kind: CanonicalCell["kind"] = "empty";
        if (formula) kind = "formula";
        else if (typeof val === "number") kind = "number";
        else if (typeof val === "boolean") kind = "boolean";
        else if (typeof val === "string") kind = val.trim() === "" ? "empty" : "string";

        cells[c] = {
          address: addr,
          colIndex: c,
          rowIndex: sourceRowIndex,
          kind,
          rawValue: val,
          displayText: cellObj?.w ?? (val === null ? "" : String(val)),
          ...(cellObj?.z ? { numFmt: String(cellObj.z) } : {}),
          ...(formula
            ? {
                formula,
                formulaR1C1: normalizeFormulaToR1C1(formula, sourceRowIndex, c),
                cachedResultState: val === null ? "missing" : "cached",
              }
            : { cachedResultState: "not_formula" }),
        };
      }
      return { sourceRowIndex, cells, isEmpty: !nonEmpty };
    });

    const mergedRanges = (ws["!merges"] ?? []).map((m) => XLSX.utils.encode_range(m));
    return {
      name,
      orderIndex,
      isHidden,
      rowCount: rows.length,
      colCount,
      headers,
      headerRowIndex,
      rows,
      mergedRanges,
      warnings: sheetWarnings,
    };
  });

  return {
    id: `wb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceKind: params.fileName.toLowerCase().endsWith(".csv") ? "csv" : "excel",
    fileName: params.fileName,
    sha256: params.sha256 ?? null,
    sheets,
    warnings,
    rowLimitWarning,
    createdAt: new Date().toISOString(),
  };
}
