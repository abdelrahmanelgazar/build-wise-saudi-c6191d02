/**
 * Formula Reference Translator (V3.1.3):
 * Tokenizes Excel formulas (preserving string literals, sheet-qualified refs, function names,
 * and operators) so structural edits (row insert, row delete, column-order remap) NEVER corrupt
 * unrelated text or leave stale cell coordinates behind.
 */

import type { ColumnMappingEntry } from "../types/config";

export type FormulaTokenKind =
  | "string"
  | "sheet_ref"
  | "range_ref"
  | "cell_ref"
  | "function"
  | "operator"
  | "other";

export interface FormulaToken {
  kind: FormulaTokenKind;
  raw: string;
}

export interface ParsedCellRef {
  colAbs: boolean;
  colLetters: string;
  colIndex: number; // 0-based
  rowAbs: boolean;
  rowNo: number; // 1-based
}

export interface ParsedFormulaDeps {
  sameSheetRefs: Array<{ rowNo: number; colIndex: number; address: string }>;
  crossSheetRefs: string[];
}

export function colLettersToIndex(letters: string): number {
  let n = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    n = n * 26 + (upper.charCodeAt(i) - 64);
  }
  return n - 1;
}

export function colIndexToLetters(idx: number): string {
  let n = idx;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

export function parseSingleRef(raw: string): ParsedCellRef | null {
  const m = raw.match(/^(\$?)([A-Z]+)(\$?)(\d+)$/i);
  if (!m || !m[2] || !m[4]) return null;
  const rowNo = Number.parseInt(m[4], 10);
  if (!Number.isFinite(rowNo) || rowNo < 1) return null;
  const colLetters = m[2].toUpperCase();
  return {
    colAbs: m[1] === "$",
    colLetters,
    colIndex: colLettersToIndex(colLetters),
    rowAbs: m[3] === "$",
    rowNo,
  };
}

export function formatSingleRef(ref: ParsedCellRef): string {
  return `${ref.colAbs ? "$" : ""}${ref.colLetters}${ref.rowAbs ? "$" : ""}${ref.rowNo}`;
}

/**
 * Lexical tokenizer for Excel formula bodies (without leading `=`).
 * Handles:
 * - Double-quoted string literals (including escaped `""`)
 * - Single-quoted or bare cross-sheet refs (`'My Sheet'!A1:B5`, `Sheet2!$C$3`)
 * - Same-sheet ranges (`$A$1:$B$5`)
 * - Single cell refs (`$C4`, `D$10`, `A1`)
 * - Function calls (`SUM(`, `IF(`)
 */
export function tokenizeFormula(formula: string): FormulaToken[] {
  const src = formula.replace(/^=/, "");
  const tokens: FormulaToken[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;

    // 1) String literal
    if (ch === '"') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '"' && src[j + 1] === '"') {
          j += 2;
          continue;
        }
        if (src[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: "string", raw: src.slice(i, j) });
      i = j;
      continue;
    }

    const rest = src.slice(i);

    // 2) Cross-sheet reference (quoted or unquoted, including 3D sheet ranges Sheet1:Sheet3!A1)
    const sheetMatch = rest.match(
      /^(?:'(?:[^']|'')+'|[A-Za-z0-9_.\u0600-\u06FF]+(?::[A-Za-z0-9_.\u0600-\u06FF]+)?)!\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?/i,
    );
    if (sheetMatch) {
      tokens.push({ kind: "sheet_ref", raw: sheetMatch[0] });
      i += sheetMatch[0].length;
      continue;
    }

    // 3) Same-sheet range reference (e.g. $C$2:C4)
    const rangeMatch = rest.match(/^\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+/i);
    if (rangeMatch) {
      tokens.push({ kind: "range_ref", raw: rangeMatch[0] });
      i += rangeMatch[0].length;
      continue;
    }

    // 4) Single cell reference (must not be followed by alphanumeric or `(`)
    const cellMatch = rest.match(/^\$?[A-Z]+\$?\d+(?![A-Za-z0-9_(])/i);
    if (cellMatch) {
      const prev = i > 0 ? src[i - 1]! : "";
      if (!/[A-Za-z0-9_]/.test(prev)) {
        tokens.push({ kind: "cell_ref", raw: cellMatch[0] });
        i += cellMatch[0].length;
        continue;
      }
    }

    // 5) Function call identifier
    const fnMatch = rest.match(/^[A-Z_][A-Z0-9_.]*(?=\()/i);
    if (fnMatch) {
      tokens.push({ kind: "function", raw: fnMatch[0] });
      i += fnMatch[0].length;
      continue;
    }

    // 6) Operators / delimiters
    const opMatch = rest.match(/^(?:<=|>=|<>|[+\-*/^&(),:=<>])/);
    if (opMatch) {
      tokens.push({ kind: "operator", raw: opMatch[0] });
      i += opMatch[0].length;
      continue;
    }

    tokens.push({ kind: "other", raw: ch });
    i += 1;
  }

  return tokens;
}

/**
 * Translates all same-sheet cell references & ranges after inserting 1 row at `insertRowNo` (1-based).
 * - Ranges spanning or ending immediately before `insertRowNo` expand by +1 (so added rows before
 *   a Total row are INCLUDED in the sum!).
 * - Single cell refs at or below `insertRowNo` shift down by +1.
 */
export function translateFormulaForRowInsert(formula: string, insertRowNo: number): string {
  const tokens = tokenizeFormula(formula);
  return tokens
    .map((tok) => {
      if (tok.kind === "range_ref") {
        const [aRaw, bRaw] = tok.raw.split(":");
        const a = aRaw ? parseSingleRef(aRaw) : null;
        const b = bRaw ? parseSingleRef(bRaw) : null;
        if (!a || !b) return tok.raw;
        const minR = Math.min(a.rowNo, b.rowNo);
        const maxR = Math.max(a.rowNo, b.rowNo);
        if (minR <= insertRowNo && insertRowNo <= maxR + 1) {
          if (a.rowNo <= b.rowNo) b.rowNo += 1;
          else a.rowNo += 1;
        } else if (minR >= insertRowNo) {
          a.rowNo += 1;
          b.rowNo += 1;
        }
        return `${formatSingleRef(a)}:${formatSingleRef(b)}`;
      }
      if (tok.kind === "cell_ref") {
        const ref = parseSingleRef(tok.raw);
        if (!ref) return tok.raw;
        if (ref.rowNo >= insertRowNo) {
          ref.rowNo += 1;
        }
        return formatSingleRef(ref);
      }
      return tok.raw;
    })
    .join("");
}

/**
 * Translates all same-sheet cell references & ranges after deleting 1 row at `deletedRowNo` (1-based).
 * - If a single cell ref points strictly below `deletedRowNo`, shifts UP by -1 (e.g. `=C4*D4` -> `=C3*D3`!).
 * - If a single cell ref points AT `deletedRowNo`, marks `#REF!` and sets `hadDeletedRef: true`.
 * - Ranges containing `deletedRowNo` shrink by -1; single-row deleted range becomes `0` / `#REF!`.
 */
export function translateFormulaForRowDelete(
  formula: string,
  deletedRowNo: number,
): { formula: string; hadDeletedRef: boolean } {
  let hadDeletedRef = false;
  const tokens = tokenizeFormula(formula);
  const translated = tokens
    .map((tok) => {
      if (tok.kind === "range_ref") {
        const [aRaw, bRaw] = tok.raw.split(":");
        const a = aRaw ? parseSingleRef(aRaw) : null;
        const b = bRaw ? parseSingleRef(bRaw) : null;
        if (!a || !b) return tok.raw;
        const minR = Math.min(a.rowNo, b.rowNo);
        const maxR = Math.max(a.rowNo, b.rowNo);
        if (deletedRowNo < minR) {
          a.rowNo -= 1;
          b.rowNo -= 1;
        } else if (deletedRowNo >= minR && deletedRowNo <= maxR) {
          if (minR === maxR) {
            hadDeletedRef = true;
            return "0";
          }
          if (a.rowNo <= b.rowNo) b.rowNo -= 1;
          else a.rowNo -= 1;
        }
        return `${formatSingleRef(a)}:${formatSingleRef(b)}`;
      }
      if (tok.kind === "cell_ref") {
        const ref = parseSingleRef(tok.raw);
        if (!ref) return tok.raw;
        if (ref.rowNo === deletedRowNo) {
          hadDeletedRef = true;
          return "#REF!";
        }
        if (ref.rowNo > deletedRowNo) {
          ref.rowNo -= 1;
        }
        return formatSingleRef(ref);
      }
      return tok.raw;
    })
    .join("");

  return { formula: translated, hadDeletedRef };
}

/**
 * Translates an added row's formula from RIGHT workbook column/row coordinates into
 * LEFT workbook column/row coordinates using `ColumnMappingEntry[]`.
 * Example: Right has `A=Quantity, B=Code, C=Description, D=Rate, E=Total(=A3*D3)`
 *          Left has  `A=Code, B=Description, C=Quantity, D=Rate, E=Total`
 *          Result:   `=C3*D3` (or `=C{targetRowNo}*D{targetRowNo}` if shifted!)
 */
export function translateFormulaForColumnMapping(
  formula: string,
  columnMappings: ColumnMappingEntry[] | undefined,
  sourceRowNo: number,
  targetRowNo: number,
  rightToLeftRowMap?: Map<number, number> | undefined,
  options?: {
    minDataRowNo?: number | undefined;
    sourceSheetName?: string | undefined;
    targetSheetName?: string | undefined;
    strictRowMap?: boolean | undefined;
  },
): { formula: string; unmappedRef: boolean; unmappedRowRef: boolean; missingSourceRows: number[] } {
  const hasMappings = Boolean(columnMappings && columnMappings.length > 0);
  if (!hasMappings && !rightToLeftRowMap && sourceRowNo === targetRowNo) {
    return { formula: formula.replace(/^=/, ""), unmappedRef: false, unmappedRowRef: false, missingSourceRows: [] };
  }

  const rightToLeftCol = new Map<number, number>();
  for (const m of columnMappings ?? []) {
    if (m.rightColIndex !== null && m.leftColIndex !== null) {
      rightToLeftCol.set(m.rightColIndex, m.leftColIndex);
    }
  }

  let unmappedRef = false;
  let unmappedRowRef = false;
  const missingSourceRows: number[] = [];
  const minDataRowNo = options?.minDataRowNo ?? 2;
  const strictRowMap = options?.strictRowMap ?? Boolean(rightToLeftRowMap);
  const normSourceSheet = options?.sourceSheetName?.trim().toLowerCase();
  const tokens = tokenizeFormula(formula);

  const remapRef = (ref: ParsedCellRef): string => {
    const mappedCol = hasMappings ? rightToLeftCol.get(ref.colIndex) : ref.colIndex;
    if (mappedCol === undefined) {
      unmappedRef = true;
      return formatSingleRef(ref);
    }
    let nextRow = ref.rowNo;
    if (ref.rowNo === sourceRowNo) {
      nextRow = targetRowNo;
    } else if (rightToLeftRowMap && rightToLeftRowMap.has(ref.rowNo)) {
      nextRow = rightToLeftRowMap.get(ref.rowNo)!;
    } else if (strictRowMap && rightToLeftRowMap && ref.rowNo >= minDataRowNo) {
      // CRITICAL (V3.2.1 P0): Formula points to another data row that has NO verified target row mapping!
      // NEVER silently keep the source row number (it may point to a completely different item!).
      unmappedRowRef = true;
      if (!missingSourceRows.includes(ref.rowNo)) missingSourceRows.push(ref.rowNo);
      return formatSingleRef({
        ...ref,
        colIndex: mappedCol,
        colLetters: colIndexToLetters(mappedCol),
        rowNo: ref.rowNo,
      });
    }
    return formatSingleRef({
      ...ref,
      colIndex: mappedCol,
      colLetters: colIndexToLetters(mappedCol),
      rowNo: nextRow,
    });
  };

  const formatSheetPrefix = (rawPrefix: string): string => {
    if (!options?.targetSheetName) return rawPrefix;
    const escaped = options.targetSheetName.replace(/'/g, "''");
    return /^[A-Za-z0-9_.\u0600-\u06FF]+$/.test(options.targetSheetName)
      ? `${options.targetSheetName}!`
      : `'${escaped}'!`;
  };

  const translated = tokens
    .map((tok) => {
      if (tok.kind === "sheet_ref") {
        const bangIdx = tok.raw.lastIndexOf("!");
        if (bangIdx === -1) return tok.raw;
        const rawPrefix = tok.raw.slice(0, bangIdx + 1);
        const rawSheet = tok.raw.slice(0, bangIdx).replace(/^'|'$/g, "").replace(/''/g, "'");
        if (normSourceSheet && rawSheet.trim().toLowerCase() !== normSourceSheet) {
          return tok.raw;
        }
        const addrPart = tok.raw.slice(bangIdx + 1);
        const outPrefix = normSourceSheet ? formatSheetPrefix(rawPrefix) : rawPrefix;
        if (addrPart.includes(":")) {
          const [aRaw, bRaw] = addrPart.split(":");
          const a = aRaw ? parseSingleRef(aRaw) : null;
          const b = bRaw ? parseSingleRef(bRaw) : null;
          if (!a || !b) return tok.raw;
          return `${outPrefix}${remapRef(a)}:${remapRef(b)}`;
        }
        const ref = parseSingleRef(addrPart);
        if (!ref) return tok.raw;
        return `${outPrefix}${remapRef(ref)}`;
      }
      if (tok.kind === "range_ref") {
        const [aRaw, bRaw] = tok.raw.split(":");
        const a = aRaw ? parseSingleRef(aRaw) : null;
        const b = bRaw ? parseSingleRef(bRaw) : null;
        if (!a || !b) return tok.raw;
        return `${remapRef(a)}:${remapRef(b)}`;
      }
      if (tok.kind === "cell_ref") {
        const ref = parseSingleRef(tok.raw);
        if (!ref) return tok.raw;
        return remapRef(ref);
      }
      return tok.raw;
    })
    .join("");

  return { formula: translated, unmappedRef, unmappedRowRef, missingSourceRows };
}

export interface FinalRowTranslationOptions {
  /** 1-based original LEFT rowNo -> 1-based FINAL rowNo (or null if deleted). */
  leftToFinalRow1: Map<number, number | null>;
  /** Sorted ascending 1-based final row numbers of newly inserted rows. */
  insertedFinalRows1: number[];
  /** Net row shift (inserted - deleted) for rows beyond maxMappedRow1. */
  totalRowDelta?: number | undefined;
  /** Maximum original 1-based row number included in leftToFinalRow1. */
  maxMappedRow1?: number | undefined;
  /** Same-sheet name (translates `Sheet!A1` refs on the edited sheet itself). */
  sameSheetName?: string | undefined;
  /** When set, translates ONLY `sheet_ref` tokens pointing to `targetSheetName` (for other worksheets). */
  targetSheetName?: string | undefined;
}

/**
 * Translates all formula references ONCE from original formula text using a precomputed
 * `FinalIdentityMap` (`leftToFinalRow1` + `insertedFinalRows1`), preserving exact `$` anchors
 * and detecting any reference to a deleted row (`#REF!`).
 */
export function translateFormulaWithFinalIdentityMap(
  formula: string,
  opts: FinalRowTranslationOptions,
): { formula: string; hadDeletedRef: boolean } {
  let hadDeletedRef = false;
  const tokens = tokenizeFormula(formula);
  const normTarget = opts.targetSheetName?.trim().toLowerCase();
  const normSame = opts.sameSheetName?.trim().toLowerCase();

  const mapOrigRow = (rowNo: number): number | null => {
    if (opts.leftToFinalRow1.has(rowNo)) {
      return opts.leftToFinalRow1.get(rowNo)!;
    }
    if (opts.maxMappedRow1 !== undefined && rowNo > opts.maxMappedRow1) {
      return rowNo + (opts.totalRowDelta ?? 0);
    }
    return rowNo;
  };

  const translateRange = (a: ParsedCellRef, b: ParsedCellRef): string => {
    const minR = Math.min(a.rowNo, b.rowNo);
    const maxR = Math.max(a.rowNo, b.rowNo);
    const survivingFinal: number[] = [];
    for (let r = minR; r <= maxR; r += 1) {
      const f = mapOrigRow(r);
      if (f !== null) survivingFinal.push(f);
    }
    if (survivingFinal.length === 0) {
      hadDeletedRef = true;
      return "0";
    }
    let newMin = Math.min(...survivingFinal);
    let newMax = Math.max(...survivingFinal);
    for (const insRow of opts.insertedFinalRows1) {
      if (newMin <= insRow && insRow <= newMax + 1) {
        newMax += 1;
      }
    }
    if (a.rowNo <= b.rowNo) {
      a.rowNo = newMin;
      b.rowNo = newMax;
    } else {
      b.rowNo = newMin;
      a.rowNo = newMax;
    }
    return `${formatSingleRef(a)}:${formatSingleRef(b)}`;
  };

  const translateCell = (ref: ParsedCellRef): string => {
    const f = mapOrigRow(ref.rowNo);
    if (f === null) {
      hadDeletedRef = true;
      return "#REF!";
    }
    ref.rowNo = f;
    return formatSingleRef(ref);
  };

  const translated = tokens
    .map((tok) => {
      if (tok.kind === "sheet_ref") {
        const bangIdx = tok.raw.lastIndexOf("!");
        if (bangIdx === -1) return tok.raw;
        const rawSheet = tok.raw.slice(0, bangIdx).replace(/^'|'$/g, "").replace(/''/g, "'");
        const normRaw = rawSheet.trim().toLowerCase();
        const matchSheet = normTarget ? normRaw === normTarget : normSame ? normRaw === normSame : false;
        if (!matchSheet) return tok.raw;
        const prefix = tok.raw.slice(0, bangIdx + 1);
        const addrPart = tok.raw.slice(bangIdx + 1);
        if (addrPart.includes(":")) {
          const [aRaw, bRaw] = addrPart.split(":");
          const a = aRaw ? parseSingleRef(aRaw) : null;
          const b = bRaw ? parseSingleRef(bRaw) : null;
          if (!a || !b) return tok.raw;
          const nextRange = translateRange(a, b);
          return nextRange === "0" ? "0" : `${prefix}${nextRange}`;
        }
        const ref = parseSingleRef(addrPart);
        if (!ref) return tok.raw;
        const nextCell = translateCell(ref);
        return nextCell === "#REF!" ? "#REF!" : `${prefix}${nextCell}`;
      }

      if (normTarget) {
        return tok.raw;
      }

      if (tok.kind === "range_ref") {
        const [aRaw, bRaw] = tok.raw.split(":");
        const a = aRaw ? parseSingleRef(aRaw) : null;
        const b = bRaw ? parseSingleRef(bRaw) : null;
        if (!a || !b) return tok.raw;
        return translateRange(a, b);
      }
      if (tok.kind === "cell_ref") {
        const ref = parseSingleRef(tok.raw);
        if (!ref) return tok.raw;
        return translateCell(ref);
      }
      return tok.raw;
    })
    .join("");

  return { formula: translated, hadDeletedRef };
}

/**
 * Translates cross-sheet references pointing to `targetSheetName` (e.g. `BOQ!E4` or `'My BOQ'!$E$4`)
 * after deleting 1 row at `deletedRowNo` (1-based) on `targetSheetName`.
 */
export function translateCrossSheetRefsForRowDelete(
  formula: string,
  targetSheetName: string,
  deletedRowNo: number,
): { formula: string; hadDeletedRef: boolean } {
  let hadDeletedRef = false;
  const tokens = tokenizeFormula(formula);
  const normTarget = targetSheetName.trim().toLowerCase();

  const translated = tokens
    .map((tok) => {
      if (tok.kind !== "sheet_ref") return tok.raw;
      const bangIdx = tok.raw.lastIndexOf("!");
      if (bangIdx === -1) return tok.raw;
      const rawSheet = tok.raw.slice(0, bangIdx).replace(/^'|'$/g, "").replace(/''/g, "'");
      if (rawSheet.trim().toLowerCase() !== normTarget) return tok.raw;
      const prefix = tok.raw.slice(0, bangIdx + 1);
      const addrPart = tok.raw.slice(bangIdx + 1);
      if (addrPart.includes(":")) {
        const [aRaw, bRaw] = addrPart.split(":");
        const a = aRaw ? parseSingleRef(aRaw) : null;
        const b = bRaw ? parseSingleRef(bRaw) : null;
        if (!a || !b) return tok.raw;
        const minR = Math.min(a.rowNo, b.rowNo);
        const maxR = Math.max(a.rowNo, b.rowNo);
        if (deletedRowNo < minR) {
          a.rowNo -= 1;
          b.rowNo -= 1;
        } else if (deletedRowNo >= minR && deletedRowNo <= maxR) {
          if (minR === maxR) {
            hadDeletedRef = true;
            return "0";
          }
          if (a.rowNo <= b.rowNo) b.rowNo -= 1;
          else a.rowNo -= 1;
        }
        return `${prefix}${formatSingleRef(a)}:${formatSingleRef(b)}`;
      }
      const ref = parseSingleRef(addrPart);
      if (!ref) return tok.raw;
      if (ref.rowNo === deletedRowNo) {
        hadDeletedRef = true;
        return "#REF!";
      }
      if (ref.rowNo > deletedRowNo) {
        ref.rowNo -= 1;
      }
      return `${prefix}${formatSingleRef(ref)}`;
    })
    .join("");

  return { formula: translated, hadDeletedRef };
}

/**
 * Translates cross-sheet references pointing to `targetSheetName` after inserting 1 row
 * at `insertRowNo` (1-based) on `targetSheetName`.
 */
export function translateCrossSheetRefsForRowInsert(
  formula: string,
  targetSheetName: string,
  insertRowNo: number,
): string {
  const tokens = tokenizeFormula(formula);
  const normTarget = targetSheetName.trim().toLowerCase();

  return tokens
    .map((tok) => {
      if (tok.kind !== "sheet_ref") return tok.raw;
      const bangIdx = tok.raw.lastIndexOf("!");
      if (bangIdx === -1) return tok.raw;
      const rawSheet = tok.raw.slice(0, bangIdx).replace(/^'|'$/g, "").replace(/''/g, "'");
      if (rawSheet.trim().toLowerCase() !== normTarget) return tok.raw;
      const prefix = tok.raw.slice(0, bangIdx + 1);
      const addrPart = tok.raw.slice(bangIdx + 1);
      if (addrPart.includes(":")) {
        const [aRaw, bRaw] = addrPart.split(":");
        const a = aRaw ? parseSingleRef(aRaw) : null;
        const b = bRaw ? parseSingleRef(bRaw) : null;
        if (!a || !b) return tok.raw;
        const minR = Math.min(a.rowNo, b.rowNo);
        const maxR = Math.max(a.rowNo, b.rowNo);
        if (minR <= insertRowNo && insertRowNo <= maxR + 1) {
          if (a.rowNo <= b.rowNo) b.rowNo += 1;
          else a.rowNo += 1;
        } else if (minR >= insertRowNo) {
          a.rowNo += 1;
          b.rowNo += 1;
        }
        return `${prefix}${formatSingleRef(a)}:${formatSingleRef(b)}`;
      }
      const ref = parseSingleRef(addrPart);
      if (!ref) return tok.raw;
      if (ref.rowNo >= insertRowNo) {
        ref.rowNo += 1;
      }
      return `${prefix}${formatSingleRef(ref)}`;
    })
    .join("");
}

/**
 * Extracts all same-sheet cell dependencies (expanding ranges up to 5,000 cells) and cross-sheet refs.
 */
export function extractFormulaDependencies(formula: string): ParsedFormulaDeps {
  const sameSheetRefs: Array<{ rowNo: number; colIndex: number; address: string }> = [];
  const crossSheetRefs: string[] = [];
  const tokens = tokenizeFormula(formula);

  for (const tok of tokens) {
    if (tok.kind === "sheet_ref") {
      crossSheetRefs.push(tok.raw);
      continue;
    }
    if (tok.kind === "range_ref") {
      const [aRaw, bRaw] = tok.raw.split(":");
      const a = aRaw ? parseSingleRef(aRaw) : null;
      const b = bRaw ? parseSingleRef(bRaw) : null;
      if (!a || !b) continue;
      const minR = Math.min(a.rowNo, b.rowNo);
      const maxR = Math.max(a.rowNo, b.rowNo);
      const minC = Math.min(a.colIndex, b.colIndex);
      const maxC = Math.max(a.colIndex, b.colIndex);
      const totalCells = (maxR - minR + 1) * (maxC - minC + 1);
      if (totalCells > 5000) continue;
      for (let r = minR; r <= maxR; r += 1) {
        for (let c = minC; c <= maxC; c += 1) {
          sameSheetRefs.push({
            rowNo: r,
            colIndex: c,
            address: `${colIndexToLetters(c)}${r}`,
          });
        }
      }
      continue;
    }
    if (tok.kind === "cell_ref") {
      const ref = parseSingleRef(tok.raw);
      if (!ref) continue;
      sameSheetRefs.push({
        rowNo: ref.rowNo,
        colIndex: ref.colIndex,
        address: `${ref.colLetters}${ref.rowNo}`,
      });
    }
  }

  return { sameSheetRefs, crossSheetRefs };
}
