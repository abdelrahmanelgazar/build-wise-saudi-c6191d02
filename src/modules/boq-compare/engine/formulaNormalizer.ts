import {
  parseSingleRef,
  tokenizeFormula,
  type ParsedCellRef,
} from "./formulaReferenceTranslator";

/**
 * Zero-dependency Excel formula normalizer supporting literal and relative R1C1 comparison.
 * Example: at F10 `=D10*E10` -> `=RC[-2]*RC[-1]`; at F12 `=D12*E12` -> `=RC[-2]*RC[-1]`.
 */

function toR1C1Ref(ref: ParsedCellRef, rowIndex: number, colIndex: number): string {
  const targetRow = ref.rowNo - 1;
  const targetCol = ref.colIndex;
  const rPart = ref.rowAbs
    ? `R${ref.rowNo}`
    : targetRow === rowIndex
      ? "R"
      : `R[${targetRow - rowIndex}]`;
  const cPart = ref.colAbs
    ? `C${targetCol + 1}`
    : targetCol === colIndex
      ? "C"
      : `C[${targetCol - colIndex}]`;
  return `${rPart}${cPart}`;
}

function convertAddrOrRangeToR1C1(raw: string, rowIndex: number, colIndex: number): string {
  if (raw.includes(":")) {
    const [aRaw, bRaw] = raw.split(":");
    const a = aRaw ? parseSingleRef(aRaw) : null;
    const b = bRaw ? parseSingleRef(bRaw) : null;
    if (!a || !b) return raw.toUpperCase();
    return `${toR1C1Ref(a, rowIndex, colIndex)}:${toR1C1Ref(b, rowIndex, colIndex)}`;
  }
  const ref = parseSingleRef(raw);
  if (!ref) return raw.toUpperCase();
  return toR1C1Ref(ref, rowIndex, colIndex);
}

/**
 * Converts an A1-style formula at (rowIndex, colIndex) into canonical R1C1 form,
 * using `tokenizeFormula` to preserve string literals (including Excel escaped `""`),
 * function names, and cross-sheet prefixes while distinguishing `$` absolute vs relative refs.
 */
export function normalizeFormulaToR1C1(
  rawFormula: string | null | undefined,
  rowIndex: number,
  colIndex: number,
): string | null {
  if (!rawFormula) return null;
  const trimmed = rawFormula.trim();
  const expr = trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed;
  if (!expr) return null;

  const tokens = tokenizeFormula(expr);
  const parts = tokens.map((token) => {
    if (token.kind === "string") {
      return token.raw;
    }
    if (token.kind === "cell_ref" || token.kind === "range_ref") {
      return convertAddrOrRangeToR1C1(token.raw, rowIndex, colIndex);
    }
    if (token.kind === "sheet_ref") {
      const bangIdx = token.raw.lastIndexOf("!");
      if (bangIdx === -1) return token.raw;
      const sheetPrefix = token.raw.slice(0, bangIdx + 1);
      const addrPart = token.raw.slice(bangIdx + 1);
      return `${sheetPrefix}${convertAddrOrRangeToR1C1(addrPart, rowIndex, colIndex)}`;
    }
    return token.raw.replace(/\s+/g, "").toUpperCase();
  });

  return "=" + parts.join("");
}

export function normalizeFormulaLiteral(rawFormula: string | null | undefined): string | null {
  if (!rawFormula) return null;
  const trimmed = rawFormula.trim();
  const expr = trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed;
  if (!expr) return null;
  const tokens = tokenizeFormula(expr);
  return (
    "=" +
    tokens
      .map((token) => {
        if (token.kind === "string") return token.raw;
        if (token.kind === "sheet_ref") return token.raw.toUpperCase();
        return token.raw.replace(/\s+/g, "").toUpperCase();
      })
      .join("")
  );
}
