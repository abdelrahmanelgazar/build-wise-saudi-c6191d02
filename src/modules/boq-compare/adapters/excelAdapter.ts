/**
 * Browser-local Excel adapter (XLSX / XLSM data+formulas only / XLS / CSV).
 * Zero server upload; macros are never executed.
 */

import * as XLSX from "xlsx";
import { detectHeaderRowIndex } from "../engine/headerDetector";
import { normalizeFormulaToR1C1 } from "../engine/formulaNormalizer";
import type { WorkbookMetadataSnapshot } from "../engine/workbookMetadataDiff";
import {
  SOFT_ROW_WARNING_LIMIT,
  type CanonicalCell,
  type CanonicalRow,
  type CanonicalSheet,
  type CanonicalWorkbook,
  type CellStyleSnapshot,
} from "../types/canonical";
import { extractVbaModulesFromXlsmBuffer, type VbaExtractionResult } from "./vbaProjectParser";

function colIdxToLetter(idx: number): string {
  let n = idx;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function normalizeExcelColor(color: { argb?: string; theme?: number; tint?: number } | undefined): string | undefined {
  if (!color) return undefined;
  if (typeof color.argb === "string" && color.argb.length >= 6) {
    return `#${color.argb.slice(-6).toUpperCase()}`;
  }
  if (typeof color.theme === "number") {
    return color.tint !== undefined ? `theme:${color.theme}:${color.tint.toFixed(2)}` : `theme:${color.theme}`;
  }
  return undefined;
}

function extractExcelJsStyleSnapshot(cell: {
  numFmt?: string;
  font?: { color?: { argb?: string; theme?: number; tint?: number }; bold?: boolean };
  fill?: { type?: string; fgColor?: { argb?: string; theme?: number; tint?: number } };
  border?: Record<string, { style?: string } | undefined>;
  alignment?: { horizontal?: string; vertical?: string; wrapText?: boolean; readingOrder?: string };
}): CellStyleSnapshot | null {
  const snap: CellStyleSnapshot = {};
  if (cell.numFmt && cell.numFmt !== "General") {
    snap.numFmt = String(cell.numFmt);
  }
  const fontHex = normalizeExcelColor(cell.font?.color);
  if (fontHex) snap.fontHex = fontHex;
  if (cell.font?.bold) snap.bold = true;

  if (cell.fill && cell.fill.type === "pattern") {
    const fillHex = normalizeExcelColor(cell.fill.fgColor);
    if (fillHex) snap.fillHex = fillHex;
  }

  if (cell.border) {
    const parts: string[] = [];
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const style = cell.border[side]?.style;
      if (style) parts.push(`${side}:${style}`);
    }
    if (parts.length > 0) snap.borderStyle = parts.join("|");
  }

  if (cell.alignment) {
    const parts: string[] = [];
    if (cell.alignment.horizontal) parts.push(`h:${cell.alignment.horizontal}`);
    if (cell.alignment.vertical) parts.push(`v:${cell.alignment.vertical}`);
    if (cell.alignment.wrapText) parts.push("wrap:1");
    if (cell.alignment.readingOrder) parts.push(`dir:${cell.alignment.readingOrder}`);
    if (parts.length > 0) snap.alignment = parts.join("|");
  }

  return Object.keys(snap).length > 0 ? snap : null;
}

function extractExcelJsNoteText(note: unknown): string | null {
  if (!note) return null;
  if (typeof note === "string") {
    const trimmed = note.trim();
    return trimmed || null;
  }
  if (typeof note === "object" && note !== null && "texts" in note) {
    const texts = (note as { texts?: Array<{ text?: string }> }).texts;
    if (Array.isArray(texts)) {
      const joined = texts
        .map((t) => t?.text ?? "")
        .join("")
        .trim();
      return joined || null;
    }
  }
  return null;
}

function readWorkbookWithXlsx(params: {
  buffer: ArrayBuffer;
  fileName: string;
  cellStyles: boolean;
}): XLSX.WorkBook {
  if (params.fileName.toLowerCase().endsWith(".csv")) {
    const csvText = new TextDecoder("utf-8").decode(params.buffer).replace(/^\uFEFF/, "");
    return XLSX.read(csvText, {
      type: "string",
      cellFormula: true,
      cellNF: true,
      cellStyles: params.cellStyles,
    });
  }
  return XLSX.read(params.buffer, {
    type: "array",
    cellFormula: true,
    cellNF: true,
    cellStyles: params.cellStyles,
  });
}

export function extractWorkbookMetadataFromBuffer(params: {
  buffer: ArrayBuffer;
  fileName: string;
}): WorkbookMetadataSnapshot {
  const wb = readWorkbookWithXlsx({
    buffer: params.buffer,
    fileName: params.fileName,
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
        const text = cell.c
          .map((x) => x.t ?? "")
          .join(" | ")
          .trim();
        if (text) comments[`${name}!${addr}`] = text;
      }
      const style: CellStyleSnapshot = {};
      if (cell.z && cell.z !== "General") {
        style.numFmt = String(cell.z);
      }
      const s = cell.s as
        | {
            font?: { bold?: boolean; color?: { rgb?: string } };
            fill?: { fgColor?: { rgb?: string } };
            alignment?: { horizontal?: string; vertical?: string; wrapText?: boolean };
          }
        | undefined;
      if (s?.font?.bold) style.bold = true;
      if (s?.font?.color?.rgb) style.fontHex = `#${s.font.color.rgb.slice(-6).toUpperCase()}`;
      if (s?.fill?.fgColor?.rgb) style.fillHex = `#${s.fill.fgColor.rgb.slice(-6).toUpperCase()}`;
      if (s?.alignment?.horizontal || s?.alignment?.vertical || s?.alignment?.wrapText) {
        const parts: string[] = [];
        if (s.alignment.horizontal) parts.push(`h:${s.alignment.horizontal}`);
        if (s.alignment.vertical) parts.push(`v:${s.alignment.vertical}`);
        if (s.alignment.wrapText) parts.push("wrap:1");
        style.alignment = parts.join("|");
      }
      if (Object.keys(style).length > 0) {
        formats[`${name}!${addr}`] = style;
      }
    }
  }
  for (const dn of wb.Workbook?.Names ?? []) {
    if (dn.Name) definedNames[dn.Name] = String(dn.Ref ?? "");
  }
  return { fileName: params.fileName, comments, definedNames, formats };
}

export function applyMetadataToCanonicalWorkbook(
  workbook: CanonicalWorkbook,
  metadata: WorkbookMetadataSnapshot,
): CanonicalWorkbook {
  for (const sheet of workbook.sheets) {
    for (const row of sheet.rows) {
      for (const cell of Object.values(row.cells)) {
        const key = `${sheet.name}!${cell.address}`;
        const fmt = metadata.formats?.[key];
        if (fmt) {
          cell.style = { ...(cell.style ?? {}), ...fmt };
          if (fmt.numFmt && !cell.numFmt) {
            cell.numFmt = fmt.numFmt;
          }
        }
        const comment = metadata.comments?.[key];
        if (comment !== undefined) {
          cell.comment = comment;
        }
      }
    }
  }
  return workbook;
}

export async function extractWorkbookMetadataFromBufferAsync(params: {
  buffer: ArrayBuffer;
  fileName: string;
  workbook?: CanonicalWorkbook;
}): Promise<
  WorkbookMetadataSnapshot & {
    vbaStatus: VbaExtractionResult["status"];
    hasVbaProject: boolean;
    hasDigitalSignature: boolean;
  }
> {
  const lower = params.fileName.toLowerCase();

  // Binary .xls or .csv: skip ZIP/XLSM VBA extraction (not an OOXML ZIP container)
  if (lower.endsWith(".xls") || lower.endsWith(".csv")) {
    const syncMeta = extractWorkbookMetadataFromBuffer(params);
    const merged: WorkbookMetadataSnapshot & {
      vbaStatus: VbaExtractionResult["status"];
      hasVbaProject: boolean;
      hasDigitalSignature: boolean;
    } = {
      ...syncMeta,
      vbaModules: {},
      vbaStatus: "none",
      hasVbaProject: false,
      hasDigitalSignature: false,
    };
    if (params.workbook) applyMetadataToCanonicalWorkbook(params.workbook, merged);
    return merged;
  }

  const vba = await extractVbaModulesFromXlsmBuffer(params.buffer);

  try {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(params.buffer);

    const comments: Record<string, string> = {};
    const definedNames: Record<string, string> = {};
    const formats: WorkbookMetadataSnapshot["formats"] = {};

    for (const ws of wb.worksheets) {
      ws.eachRow({ includeEmpty: false }, (row) => {
        row.eachCell({ includeEmpty: false }, (cell) => {
          const key = `${ws.name}!${cell.address}`;
          const noteText = extractExcelJsNoteText(cell.note);
          if (noteText) {
            comments[key] = noteText;
          }
          const styleSnap = extractExcelJsStyleSnapshot(
            cell as unknown as Parameters<typeof extractExcelJsStyleSnapshot>[0],
          );
          if (styleSnap) {
            formats[key] = styleSnap;
          }
        });
      });
    }

    const dnModel = (wb.definedNames as unknown as { model?: Array<{ name?: string; ranges?: string[] }> })?.model;
    if (Array.isArray(dnModel)) {
      for (const entry of dnModel) {
        if (entry?.name) {
          definedNames[entry.name] = Array.isArray(entry.ranges) ? entry.ranges.join(",") : "";
        }
      }
    }

    // Merge any SheetJS-readable definedNames missed by ExcelJS
    if (Object.keys(definedNames).length === 0) {
      const syncMeta = extractWorkbookMetadataFromBuffer(params);
      Object.assign(definedNames, syncMeta.definedNames ?? {});
    }

    const result: WorkbookMetadataSnapshot & {
      vbaStatus: VbaExtractionResult["status"];
      hasVbaProject: boolean;
      hasDigitalSignature: boolean;
    } = {
      fileName: params.fileName,
      formats,
      comments,
      definedNames,
      vbaModules: vba.modules,
      vbaStatus: vba.status,
      hasVbaProject: vba.hasVbaProject,
      hasDigitalSignature: vba.hasDigitalSignature,
      ...(vba.warning ? { vbaWarning: vba.warning } : {}),
    };

    if (params.workbook) {
      applyMetadataToCanonicalWorkbook(params.workbook, result);
    }

    return result;
  } catch {
    const syncMeta = extractWorkbookMetadataFromBuffer(params);
    const fallback: WorkbookMetadataSnapshot & {
      vbaStatus: VbaExtractionResult["status"];
      hasVbaProject: boolean;
      hasDigitalSignature: boolean;
    } = {
      ...syncMeta,
      vbaModules: vba.modules,
      vbaStatus: vba.status,
      hasVbaProject: vba.hasVbaProject,
      hasDigitalSignature: vba.hasDigitalSignature,
      ...(vba.warning ? { vbaWarning: vba.warning } : {}),
    };
    if (params.workbook) applyMetadataToCanonicalWorkbook(params.workbook, fallback);
    return fallback;
  }
}

export async function parseWorkbookArrayBufferAsync(params: {
  buffer: ArrayBuffer;
  fileName: string;
  sha256?: string | null;
}): Promise<CanonicalWorkbook> {
  const workbook = parseWorkbookArrayBuffer(params);
  await extractWorkbookMetadataFromBufferAsync({
    buffer: params.buffer,
    fileName: params.fileName,
    workbook,
  });
  return workbook;
}

export function parseWorkbookArrayBuffer(params: {
  buffer: ArrayBuffer;
  fileName: string;
  sha256?: string | null;
}): CanonicalWorkbook {
  const wb = readWorkbookWithXlsx({
    buffer: params.buffer,
    fileName: params.fileName,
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

    const ref = ws["!ref"];
    const decodedRange = ref ? XLSX.utils.decode_range(ref) : null;
    const rowOffset = decodedRange ? decodedRange.s.r : 0;
    const colOffset = decodedRange ? decodedRange.s.c : 0;

    const rawMatrix = decodedRange
      ? XLSX.utils.sheet_to_json<Array<string | number | boolean | null>>(ws, {
          header: 1,
          defval: null,
          raw: true,
          range: decodedRange,
        })
      : [];

    const localHeaderRowIndex = detectHeaderRowIndex(rawMatrix);
    const headerRowIndex = rowOffset + localHeaderRowIndex;
    const rawHeaders = rawMatrix[localHeaderRowIndex] ?? [];
    const localColCount = Math.max(
      rawHeaders.length,
      ...rawMatrix.slice(localHeaderRowIndex + 1, localHeaderRowIndex + 50).map((r) => r?.length ?? 0),
      1,
    );
    const colCount = colOffset + localColCount;
    const headers = Array.from({ length: colCount }, (_, excelCol) => {
      if (excelCol < colOffset) return `Col ${colIdxToLetter(excelCol)}`;
      const v = rawHeaders[excelCol - colOffset];
      return v === null || v === undefined ? `Col ${colIdxToLetter(excelCol)}` : String(v).trim();
    });

    const dataRows = rawMatrix.slice(localHeaderRowIndex + 1);
    if (dataRows.length >= SOFT_ROW_WARNING_LIMIT) {
      rowLimitWarning = true;
      sheetWarnings.push(`الورقة تحتوي على ${dataRows.length} صفاً — يُنصح بتشغيل المقارنة عبر Web Worker.`);
    }

    const rows: CanonicalRow[] = dataRows.map((arr, offset) => {
      // TRUE 0-based Excel row index preserving !ref start row offset
      const sourceRowIndex = headerRowIndex + 1 + offset;
      const cells: Record<number, CanonicalCell> = {};
      let nonEmpty = false;
      for (let localCol = 0; localCol < localColCount; localCol++) {
        // TRUE 0-based Excel column index preserving !ref start column offset
        const excelCol = colOffset + localCol;
        const addr = `${colIdxToLetter(excelCol)}${sourceRowIndex + 1}`;
        const cellObj = ws[addr] as XLSX.CellObject | undefined;
        const val = arr?.[localCol] ?? null;
        const formula = cellObj?.f ? `=${cellObj.f}` : null;
        const commentText =
          cellObj?.c && cellObj.c.length > 0
            ? cellObj.c
                .map((x) => x.t ?? "")
                .join(" | ")
                .trim() || null
            : null;
        const hasNumFmt = Boolean(cellObj?.z && cellObj.z !== "General");

        if (val !== null && String(val).trim() !== "") nonEmpty = true;
        else if (!formula && !commentText) continue;

        let kind: CanonicalCell["kind"] = "empty";
        if (formula) kind = "formula";
        else if (typeof val === "number") kind = "number";
        else if (typeof val === "boolean") kind = "boolean";
        else if (typeof val === "string") kind = val.trim() === "" ? "empty" : "string";

        cells[excelCol] = {
          address: addr,
          colIndex: excelCol,
          rowIndex: sourceRowIndex,
          kind,
          rawValue: val,
          displayText: cellObj?.w ?? (val === null ? "" : String(val)),
          ...(cellObj?.z ? { numFmt: String(cellObj.z) } : {}),
          ...(hasNumFmt ? { style: { numFmt: String(cellObj!.z) } } : {}),
          ...(commentText ? { comment: commentText } : {}),
          ...(formula
            ? {
                formula,
                formulaR1C1: normalizeFormulaToR1C1(formula, sourceRowIndex, excelCol),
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
      originRowIndex: rowOffset,
      originColIndex: colOffset,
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
