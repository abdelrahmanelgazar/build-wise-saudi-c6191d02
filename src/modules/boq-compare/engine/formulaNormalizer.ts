/**
 * Zero-dependency Excel formula normalizer supporting literal and relative R1C1 comparison.
 * Example: at F10 `=D10*E10` -> `=RC[-2]*RC[-1]`; at F12 `=D12*E12` -> `=RC[-2]*RC[-1]`.
 */

function colLettersToIndex(col: string): number {
  let idx = 0;
  const up = col.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64);
  }
  return idx - 1; // 0-based
}

/**
 * Converts an A1-style formula at (rowIndex, colIndex) into canonical R1C1 form,
 * preserving string literals and distinguishing absolute ($) vs relative refs.
 */
export function normalizeFormulaToR1C1(
  rawFormula: string | null | undefined,
  rowIndex: number,
  colIndex: number,
): string | null {
  if (!rawFormula) return null;
  const trimmed = rawFormula.trim();
  const expr = trimmed.startsWith("=") ? trimmed.slice(1) : trimmed;
  if (!expr) return null;

  // Split by quoted string literals so references inside quotes are never rewritten
  const parts = expr.split(/("[^"]*")/g);
  const converted = parts.map((part, idx) => {
    if (idx % 2 === 1) return part; // string literal
    return part.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)\b/gi, (match, absCol, colStr, absRow, rowStr) => {
      // Skip tokens that look like function names followed by '(' or embedded in identifiers
      if (/^[A-Z]+\d$/i.test(match) && match.startsWith("LOG")) return match;
      const targetCol = colLettersToIndex(colStr);
      const targetRow = parseInt(rowStr, 10) - 1;
      const rPart = absRow === "$" ? `R${targetRow + 1}` : targetRow === rowIndex ? "R" : `R[${targetRow - rowIndex}]`;
      const cPart = absCol === "$" ? `C${targetCol + 1}` : targetCol === colIndex ? "C" : `C[${targetCol - colIndex}]`;
      return `${rPart}${cPart}`;
    });
  });

  return `=${converted.join("").replace(/\s+/g, "")}`;
}

export function normalizeFormulaLiteral(rawFormula: string | null | undefined): string | null {
  if (!rawFormula) return null;
  const trimmed = rawFormula.trim();
  const withEq = trimmed.startsWith("=") ? trimmed : `=${trimmed}`;
  return withEq.replace(/\s+/g, "").toUpperCase();
}
