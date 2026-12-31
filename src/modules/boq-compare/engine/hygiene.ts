/**
 * Reversible per-side data hygiene tools (matching xlCompare: Trim, Del Empty, Dedup, Sort, Copy).
 * Preserves `sourceRowIndex` on every row so cell coordinates remain traceable.
 */

import type { CanonicalRow, CanonicalSheet } from "../types/canonical";

export interface HygieneStats {
  trimmedCells: number;
  removedEmptyRows: number;
  duplicateGroups: number;
  duplicateRows: number;
}

export function trimSheetWhitespace(sheet: CanonicalSheet): { sheet: CanonicalSheet; trimmedCells: number } {
  let trimmedCells = 0;
  const rows = sheet.rows.map((row) => {
    const nextCells = { ...row.cells };
    for (const [k, cell] of Object.entries(nextCells)) {
      if (typeof cell.rawValue === "string") {
        const cleaned = cell.rawValue.replace(/\s+/g, " ").trim();
        if (cleaned !== cell.rawValue) {
          trimmedCells++;
          nextCells[Number(k)] = { ...cell, rawValue: cleaned, displayText: cleaned };
        }
      }
    }
    return { ...row, cells: nextCells };
  });
  return { sheet: { ...sheet, rows }, trimmedCells };
}

export function isRowEmpty(row: CanonicalRow): boolean {
  const vals = Object.values(row.cells);
  if (vals.length === 0) return true;
  return vals.every(
    (c) =>
      c.kind === "absent" ||
      c.kind === "empty" ||
      c.rawValue === null ||
      (typeof c.rawValue === "string" && c.rawValue.trim() === ""),
  );
}

export function removeEmptyRows(sheet: CanonicalSheet): { sheet: CanonicalSheet; removedEmptyRows: number } {
  const kept = sheet.rows.filter((r) => !isRowEmpty(r));
  return {
    sheet: { ...sheet, rows: kept, rowCount: kept.length },
    removedEmptyRows: sheet.rows.length - kept.length,
  };
}

export function buildRowKey(row: CanonicalRow, keyColIndices: number[]): string {
  if (keyColIndices.length === 0) return "";
  if (keyColIndices.length === 1) {
    const c = row.cells[keyColIndices[0]!];
    return c ? String(c.rawValue ?? "").trim().toLowerCase() : "";
  }
  const parts = keyColIndices.map((colIdx) => {
    const c = row.cells[colIdx];
    return c ? String(c.rawValue ?? "").trim().toLowerCase() : "";
  });
  if (parts.every((p) => p.length === 0)) return "";
  return JSON.stringify(parts);
}

export function detectDuplicates(sheet: CanonicalSheet, keyColIndices: number[]): {
  duplicateGroups: number;
  duplicateRows: number;
  duplicateSourceRowIndices: Set<number>;
} {
  const seen = new Map<string, number[]>();
  for (const row of sheet.rows) {
    const k = buildRowKey(row, keyColIndices);
    if (!k) continue;
    const arr = seen.get(k) ?? [];
    arr.push(row.sourceRowIndex);
    seen.set(k, arr);
  }
  let duplicateGroups = 0;
  let duplicateRows = 0;
  const duplicateSourceRowIndices = new Set<number>();
  for (const indices of seen.values()) {
    if (indices.length > 1) {
      duplicateGroups++;
      duplicateRows += indices.length - 1;
      indices.slice(1).forEach((idx) => duplicateSourceRowIndices.add(idx));
    }
  }
  return { duplicateGroups, duplicateRows, duplicateSourceRowIndices };
}

export function deduplicateSheet(sheet: CanonicalSheet, keyColIndices: number[]): {
  sheet: CanonicalSheet;
  removedRows: number;
} {
  const info = detectDuplicates(sheet, keyColIndices);
  const kept = sheet.rows.filter((r) => !info.duplicateSourceRowIndices.has(r.sourceRowIndex));
  return {
    sheet: { ...sheet, rows: kept, rowCount: kept.length },
    removedRows: sheet.rows.length - kept.length,
  };
}

export function sortSheetByColumn(
  sheet: CanonicalSheet,
  colIndex: number,
  direction: "asc" | "desc" = "asc",
): CanonicalSheet {
  const mult = direction === "asc" ? 1 : -1;
  const rows = [...sheet.rows].sort((a, b) => {
    const av = a.cells[colIndex]?.rawValue ?? "";
    const bv = b.cells[colIndex]?.rawValue ?? "";
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * mult;
    return String(av).localeCompare(String(bv), "ar") * mult;
  });
  return { ...sheet, rows };
}

/**
 * Converts numeric strings (e.g. "1,250.50") to numbers while NEVER stripping leading zeros
 * from BOQ item codes like "03.30.01", "00001095", or "01".
 */
export function convertTextToNumbersSafely(sheet: CanonicalSheet): {
  sheet: CanonicalSheet;
  convertedCells: number;
  skippedLeadingZeroCells: number;
} {
  let convertedCells = 0;
  let skippedLeadingZeroCells = 0;
  const rows = sheet.rows.map((row) => {
    const nextCells = { ...row.cells };
    for (const [k, cell] of Object.entries(nextCells)) {
      if (cell.kind !== "string" || typeof cell.rawValue !== "string") continue;
      const trimmed = cell.rawValue.trim();
      if (!trimmed) continue;
      // Guard: preserve codes with leading zeros like "01", "00001095", "03.30.01"
      if (/^0\d/.test(trimmed)) {
        skippedLeadingZeroCells++;
        continue;
      }
      const normalized = trimmed.replace(/,/g, "");
      if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) continue;
      const num = Number(normalized);
      if (!Number.isFinite(num)) continue;
      convertedCells++;
      nextCells[Number(k)] = {
        ...cell,
        rawValue: num,
        kind: "number",
        displayText: trimmed,
      };
    }
    return { ...row, cells: nextCells };
  });
  return { sheet: { ...sheet, rows }, convertedCells, skippedLeadingZeroCells };
}

export function sheetToTsv(sheet: CanonicalSheet): string {
  const lines: string[] = [];
  if (sheet.headers.length > 0) lines.push(sheet.headers.join("\t"));
  for (const row of sheet.rows) {
    const cells: string[] = [];
    for (let c = 0; c < sheet.colCount; c++) {
      cells.push(row.cells[c]?.displayText ?? "");
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}
