/**
 * Formula Dependency Graph & Safe Recalculation Engine (V3.1.3):
 * - Builds directed dependency graph across all formula cells on a worksheet.
 * - Topologically sorts formula cells (Kahn's algorithm) so totals placed ABOVE data rows
 *   still recalculate AFTER all their dependencies!
 * - Detects circular references explicitly (`circularCells`).
 * - Supports `SUM`, `AVERAGE`, `MIN`, `MAX`, `ROUND`, `IF(cond, t, f)`, comparisons
 *   (`>`, `<`, `>=`, `<=`, `=`, `<>`), parentheses, and full arithmetic precedence.
 * - NEVER silently treats an uncomputable formula cell as 0/empty inside `SUM(...)`:
 *   if ANY dependency fails to evaluate, the dependent total's cached result is stripped
 *   and recorded in `unresolvedCells`.
 */

import {
  colIndexToLetters,
  colLettersToIndex,
  extractFormulaDependencies,
  parseSingleRef,
} from "./formulaReferenceTranslator";

export interface RecalculationReport {
  sheetName?: string | undefined;
  recalculatedCount: number;
  invalidatedCount: number;
  unresolvedCells: string[];
  circularCells: string[];
  cellFormulas?: Record<string, string> | undefined;
}

export interface RecalculationOptions {
  sheetName?: string | undefined;
  resolveSheet?: ((sheetName: string) => WorksheetLike | undefined) | undefined;
  resolvedBySheet?: Map<string, Map<string, number | null>> | undefined;
}

export interface WorksheetLike {
  eachRow: (
    cb: (
      row: {
        number: number;
        eachCell: (cb2: (cell: { value: unknown }, colNumber: number) => void) => void;
      },
      rowNumber: number,
    ) => void,
  ) => void;
  getCell: (r: number, c: number) => { value: unknown };
}

function round6(n: number): number {
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.round((Math.abs(n) + Number.EPSILON) * 1e6)) / 1e6;
}

/** Excel-compatible ROUND: rounds half AWAY from zero for both positive and negative numbers. */
export function excelRound(num: number, digits: number): number {
  const d = Math.trunc(digits);
  const factor = 10 ** d;
  const sign = num < 0 ? -1 : 1;
  return (sign * Math.round((Math.abs(num) + Number.EPSILON) * factor)) / factor;
}

/**
 * Splits top-level comma-separated function arguments while respecting nested parens & quotes.
 */
function splitTopLevelArgs(argStr: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < argStr.length; i += 1) {
    const ch = argStr[i]!;
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      args.push(argStr.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(argStr.slice(start).trim());
  return args;
}

/**
 * Evaluates a formula expression using a recursive-descent parser.
 * Returns `null` if ANY referenced cell is an uncomputable formula, cross-sheet ref,
 * or `#REF!` / unsupported function — so callers NEVER silently produce partial totals!
 */
function evaluateExpression(
  exprRaw: string,
  ws: WorksheetLike,
  resolvedValues: Map<string, number | null>,
  formulaCells: Set<string>,
  options?: RecalculationOptions,
): number | null {
  const expr = exprRaw.trim().replace(/^=/, "");
  if (!expr) return null;
  if (expr.toUpperCase().includes("#REF!")) return null;
  if (expr.includes("!") && !options?.resolveSheet) return null;

  // Helper to resolve a single cell's numeric value (strictly poisoning unresolved formulas!)
  const resolveCell = (rowNo: number, colNo: number): number | null => {
    const addr = `${colIndexToLetters(colNo - 1)}${rowNo}`;
    if (formulaCells.has(addr)) {
      const val = resolvedValues.get(addr);
      return typeof val === "number" && Number.isFinite(val) ? val : null;
    }
    const raw = ws.getCell(rowNo, colNo).value;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (raw === null || raw === undefined || raw === "") return 0; // empty non-formula cell = 0
    return null; // string/error non-formula cell
  };

  const resolveCrossSheetCell = (sheetNameRaw: string, rowNo: number, colNo: number): number | null => {
    if (!options?.resolveSheet) return null;
    const cleanName = sheetNameRaw.replace(/^'|'$/g, "").replace(/''/g, "'").trim();
    const targetWs = options.resolveSheet(cleanName);
    if (!targetWs) return null;
    const addr = `${colIndexToLetters(colNo - 1)}${rowNo}`;
    const resolvedSheetMap = options.resolvedBySheet?.get(cleanName.toLowerCase());
    if (resolvedSheetMap && resolvedSheetMap.has(addr)) {
      const val = resolvedSheetMap.get(addr);
      return typeof val === "number" && Number.isFinite(val) ? val : null;
    }
    const raw = targetWs.getCell(rowNo, colNo).value;
    if (raw && typeof raw === "object" && "formula" in raw) {
      // Never trust stale cached results on an un-recalculated sheet
      return null;
    }
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (raw === null || raw === undefined || raw === "") return 0;
    return null;
  };

  // Recursive descent parser supporting: comparisons, +, -, *, /, unary -, parens, functions, cell refs
  let pos = 0;

  const skipWs = () => {
    while (pos < expr.length && /\s/.test(expr[pos]!)) pos += 1;
  };

  const readComparison = (): number | null => {
    const left = readAdditive();
    if (left === null) return null;
    skipWs();
    const rest = expr.slice(pos);
    const opMatch = rest.match(/^(<=|>=|<>|=|<|>)/);
    if (!opMatch) return left;
    const op = opMatch[1]!;
    pos += op.length;
    const right = readAdditive();
    if (right === null) return null;
    switch (op) {
      case ">": return left > right ? 1 : 0;
      case "<": return left < right ? 1 : 0;
      case ">=": return left >= right ? 1 : 0;
      case "<=": return left <= right ? 1 : 0;
      case "=": return Math.abs(left - right) < 1e-9 ? 1 : 0;
      case "<>": return Math.abs(left - right) >= 1e-9 ? 1 : 0;
      default: return null;
    }
  };

  const readAdditive = (): number | null => {
    let left = readMultiplicative();
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = expr[pos];
      if (ch === "+" || ch === "-") {
        pos += 1;
        const right = readMultiplicative();
        if (right === null) return null;
        left = ch === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const readMultiplicative = (): number | null => {
    let left = readUnary();
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = expr[pos];
      if (ch === "*" || ch === "/") {
        pos += 1;
        const right = readUnary();
        if (right === null) return null;
        if (ch === "/") {
          if (right === 0) return null;
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const readUnary = (): number | null => {
    skipWs();
    if (expr[pos] === "-") {
      pos += 1;
      const v = readUnary();
      return v === null ? null : -v;
    }
    if (expr[pos] === "+") {
      pos += 1;
      return readUnary();
    }
    return readPrimary();
  };

  const readMatchingParen = (openIdx: number): number => {
    let depth = 0;
    let inQuote = false;
    for (let i = openIdx; i < expr.length; i += 1) {
      const c = expr[i]!;
      if (c === '"') inQuote = !inQuote;
      if (inQuote) continue;
      if (c === "(") depth += 1;
      else if (c === ")") {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return -1;
  };

  const collectRangeStrict = (rawArg: string): number[] | null => {
    const trimmed = rawArg.trim();
    const sheetRangeMatch = trimmed.match(
      /^('(?:[^']|'')+'|[A-Za-z0-9_.\u0600-\u06FF]+)!\$?([A-Z]+)\$?(\d+)\s*:\s*\$?([A-Z]+)\$?(\d+)$/i,
    );
    if (sheetRangeMatch && sheetRangeMatch[1] && sheetRangeMatch[2] && sheetRangeMatch[3] && sheetRangeMatch[4] && sheetRangeMatch[5]) {
      const sheetNameRaw = sheetRangeMatch[1];
      const c1 = colLettersToIndex(sheetRangeMatch[2]) + 1;
      const r1 = Number.parseInt(sheetRangeMatch[3], 10);
      const c2 = colLettersToIndex(sheetRangeMatch[4]) + 1;
      const r2 = Number.parseInt(sheetRangeMatch[5], 10);
      const nums: number[] = [];
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r += 1) {
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c += 1) {
          const val = resolveCrossSheetCell(sheetNameRaw, r, c);
          if (val === null) return null;
          nums.push(val);
        }
      }
      return nums;
    }
    const rangeMatch = trimmed.match(/^\$?([A-Z]+)\$?(\d+)\s*:\s*\$?([A-Z]+)\$?(\d+)$/i);
    if (rangeMatch && rangeMatch[1] && rangeMatch[2] && rangeMatch[3] && rangeMatch[4]) {
      const c1 = colLettersToIndex(rangeMatch[1]) + 1;
      const r1 = Number.parseInt(rangeMatch[2], 10);
      const c2 = colLettersToIndex(rangeMatch[3]) + 1;
      const r2 = Number.parseInt(rangeMatch[4], 10);
      const nums: number[] = [];
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r += 1) {
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c += 1) {
          const addr = `${colIndexToLetters(c - 1)}${r}`;
          if (formulaCells.has(addr)) {
            const val = resolvedValues.get(addr);
            // CRITICAL: NEVER silently ignore an uncomputed formula inside SUM/AVERAGE!
            if (typeof val !== "number" || !Number.isFinite(val)) return null;
            nums.push(val);
          } else {
            const raw = ws.getCell(r, c).value;
            if (typeof raw === "number" && Number.isFinite(raw)) {
              nums.push(raw);
            }
          }
        }
      }
      return nums;
    }
    const v = evaluateExpression(trimmed, ws, resolvedValues, formulaCells, options);
    return v === null ? null : [v];
  };

  const readPrimary = (): number | null => {
    skipWs();
    if (pos >= expr.length) return null;

    // Parenthesized expression
    if (expr[pos] === "(") {
      const closeIdx = readMatchingParen(pos);
      if (closeIdx === -1) return null;
      const inner = expr.slice(pos + 1, closeIdx);
      pos = closeIdx + 1;
      return evaluateExpression(inner, ws, resolvedValues, formulaCells, options);
    }

    const rest = expr.slice(pos);

    // Function call
    const fnMatch = rest.match(/^([A-Z_][A-Z0-9_.]*)\(/i);
    if (fnMatch && fnMatch[1]) {
      const fnName = fnMatch[1].toUpperCase();
      const openIdx = pos + fnMatch[1].length;
      const closeIdx = readMatchingParen(openIdx);
      if (closeIdx === -1) return null;
      const argBody = expr.slice(openIdx + 1, closeIdx);
      pos = closeIdx + 1;
      const args = splitTopLevelArgs(argBody);

      if (fnName === "IF" && args.length >= 2) {
        const cond = evaluateExpression(args[0]!, ws, resolvedValues, formulaCells, options);
        if (cond === null) return null;
        if (cond !== 0) {
          return evaluateExpression(args[1]!, ws, resolvedValues, formulaCells, options);
        }
        return args[2] !== undefined
          ? evaluateExpression(args[2], ws, resolvedValues, formulaCells, options)
          : 0;
      }

      if (fnName === "ROUND" && args.length === 2) {
        const num = evaluateExpression(args[0]!, ws, resolvedValues, formulaCells, options);
        const digits = evaluateExpression(args[1]!, ws, resolvedValues, formulaCells, options);
        if (num === null || digits === null) return null;
        return excelRound(num, digits);
      }

      if (fnName === "SUM" || fnName === "AVERAGE" || fnName === "MIN" || fnName === "MAX") {
        const allNums: number[] = [];
        for (const a of args) {
          const vals = collectRangeStrict(a);
          if (vals === null) return null;
          allNums.push(...vals);
        }
        if (fnName === "SUM") return allNums.reduce((acc, x) => acc + x, 0);
        if (fnName === "AVERAGE") return allNums.length > 0 ? allNums.reduce((acc, x) => acc + x, 0) / allNums.length : 0;
        if (fnName === "MIN") return allNums.length > 0 ? Math.min(...allNums) : 0;
        return allNums.length > 0 ? Math.max(...allNums) : 0;
      }

      // Unsupported function -> poison result so dependent totals never silently omit it!
      return null;
    }

    // Numeric literal
    const numMatch = rest.match(/^\d+(?:\.\d+)?/);
    if (numMatch) {
      pos += numMatch[0].length;
      return Number.parseFloat(numMatch[0]);
    }

    // Cross-sheet cell reference
    const sheetCellMatch = rest.match(/^('(?:[^']|'')+'|[A-Za-z0-9_.\u0600-\u06FF]+)!(\$?[A-Z]+\$?\d+)/i);
    if (sheetCellMatch && sheetCellMatch[1] && sheetCellMatch[2]) {
      const ref = parseSingleRef(sheetCellMatch[2]);
      if (!ref) return null;
      pos += sheetCellMatch[0].length;
      return resolveCrossSheetCell(sheetCellMatch[1], ref.rowNo, ref.colIndex + 1);
    }

    // Single cell reference
    const cellMatch = rest.match(/^\$?[A-Z]+\$?\d+/i);
    if (cellMatch) {
      const ref = parseSingleRef(cellMatch[0]);
      if (!ref) return null;
      pos += cellMatch[0].length;
      return resolveCell(ref.rowNo, ref.colIndex + 1);
    }

    return null;
  };

  const result = readComparison();
  skipWs();
  if (pos !== expr.length) return null;
  return result;
}

/**
 * Topologically sorts and recalculates all formula cells on a worksheet.
 * - Totals ABOVE their data rows evaluate AFTER their inputs.
 * - Circular references are detected explicitly and never loop infinitely.
 * - Any uncomputable formula (or formula depending on an uncomputable formula) has its
 *   cached `result` STRIPPED (set to `undefined`) and is listed in `unresolvedCells`.
 */
export function recalculateWorksheetWithGraph(
  ws: WorksheetLike,
  options?: RecalculationOptions,
): RecalculationReport {
  const formulaMap = new Map<string, { row: number; col: number; formula: string }>();
  const formulaCells = new Set<string>();

  ws.eachRow((row, rowNumber) => {
    row.eachCell((cell, colNumber) => {
      const val = cell.value;
      if (
        val &&
        typeof val === "object" &&
        "formula" in val &&
        typeof (val as { formula: unknown }).formula === "string"
      ) {
        const rNo = Number(rowNumber);
        const cNo = Number(colNumber);
        const addr = `${colIndexToLetters(cNo - 1)}${rNo}`;
        formulaMap.set(addr, {
          row: rNo,
          col: cNo,
          formula: (val as { formula: string }).formula,
        });
        formulaCells.add(addr);
      }
    });
  });

  if (formulaMap.size === 0) {
    if (options?.sheetName && options.resolvedBySheet) {
      options.resolvedBySheet.set(options.sheetName.trim().toLowerCase(), new Map());
    }
    return {
      sheetName: options?.sheetName,
      recalculatedCount: 0,
      invalidatedCount: 0,
      unresolvedCells: [],
      circularCells: [],
      cellFormulas: {},
    };
  }

  // Build dependency edges: depAddr -> Set<dependentAddr>
  const dependents = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const addr of formulaMap.keys()) {
    inDegree.set(addr, 0);
    dependents.set(addr, new Set());
  }

  for (const [addr, info] of formulaMap.entries()) {
    const deps = extractFormulaDependencies(info.formula);
    const seenSameSheet = new Set<string>();
    for (const d of deps.sameSheetRefs) {
      if (!formulaCells.has(d.address) || seenSameSheet.has(d.address)) continue;
      seenSameSheet.add(d.address);
      dependents.get(d.address)!.add(addr);
      inDegree.set(addr, (inDegree.get(addr) ?? 0) + 1);
    }
  }

  // Kahn's topological sort
  const queue: string[] = [];
  for (const [addr, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(addr);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const next of dependents.get(cur) ?? []) {
      const nd = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nd);
      if (nd === 0) queue.push(next);
    }
  }

  const circularCells: string[] = [];
  if (order.length < formulaMap.size) {
    for (const addr of formulaMap.keys()) {
      if (!order.includes(addr)) circularCells.push(addr);
    }
  }

  const resolvedValues = new Map<string, number | null>();
  const unresolvedCells: string[] = [...circularCells];
  const cellFormulas: Record<string, string> = {};
  let recalculatedCount = 0;
  let invalidatedCount = 0;

  // Evaluate in topological order
  for (const addr of order) {
    const info = formulaMap.get(addr)!;
    const computed = evaluateExpression(info.formula, ws, resolvedValues, formulaCells, options);
    const cell = ws.getCell(info.row, info.col);
    if (computed !== null && Number.isFinite(computed)) {
      const rounded = round6(computed);
      resolvedValues.set(addr, rounded);
      cell.value = { formula: info.formula, result: rounded };
      recalculatedCount += 1;
    } else {
      resolvedValues.set(addr, null);
      cell.value = { formula: info.formula }; // Strip stale cached result!
      unresolvedCells.push(addr);
      cellFormulas[addr] = info.formula;
      invalidatedCount += 1;
    }
  }

  // Strip stale cached results on any circular formula cells
  for (const addr of circularCells) {
    const info = formulaMap.get(addr)!;
    resolvedValues.set(addr, null);
    ws.getCell(info.row, info.col).value = { formula: info.formula };
    cellFormulas[addr] = info.formula;
    invalidatedCount += 1;
  }

  if (options?.sheetName && options.resolvedBySheet) {
    options.resolvedBySheet.set(options.sheetName.trim().toLowerCase(), resolvedValues);
  }

  return {
    sheetName: options?.sheetName,
    recalculatedCount,
    invalidatedCount,
    unresolvedCells,
    circularCells,
    cellFormulas,
  };
}
