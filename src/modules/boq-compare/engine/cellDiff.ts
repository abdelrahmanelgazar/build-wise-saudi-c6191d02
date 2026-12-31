import { normalizeFormulaLiteral, normalizeFormulaToR1C1 } from "./formulaNormalizer";
import type { CanonicalCell } from "../types/canonical";
import type { FormulaCompareMode } from "../types/config";
import type { CellDiff } from "../types/diff";

export function compareCells(params: {
  canonicalRole: string;
  colLabel: string;
  leftCell: CanonicalCell | null;
  rightCell: CanonicalCell | null;
  numericTolerance: number;
  formulaMode: FormulaCompareMode;
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
}): CellDiff {
  const { leftCell, rightCell, numericTolerance, formulaMode, ignoreWhitespace, ignoreCase } = params;

  const lv = leftCell?.rawValue ?? null;
  const rv = rightCell?.rawValue ?? null;
  const typeChanged = (leftCell?.kind ?? "absent") !== (rightCell?.kind ?? "absent");
  const formatChanged = (leftCell?.numFmt ?? "") !== (rightCell?.numFmt ?? "");

  let valueChanged = false;
  let numericDelta: number | null = null;
  if (typeof lv === "number" && typeof rv === "number") {
    numericDelta = Math.round((rv - lv + Number.EPSILON) * 10000) / 10000;
    valueChanged = Math.abs(rv - lv) > numericTolerance;
  } else {
    let ls = String(lv ?? "");
    let rs = String(rv ?? "");
    if (ignoreWhitespace) {
      ls = ls.replace(/\s+/g, " ").trim();
      rs = rs.replace(/\s+/g, " ").trim();
    }
    if (ignoreCase) {
      ls = ls.toLowerCase();
      rs = rs.toLowerCase();
    }
    valueChanged = ls !== rs;
  }

  // Formula comparison (literal & R1C1)
  // Always compute R1C1 directly from the current raw formula so a stale cached
  // `formulaR1C1` property on a mutated CanonicalCell can never mask a formula change.
  const lFormula = leftCell?.formula ?? null;
  const rFormula = rightCell?.formula ?? null;
  const lLit = normalizeFormulaLiteral(lFormula);
  const rLit = normalizeFormulaLiteral(rFormula);
  const lR1C1 = leftCell
    ? normalizeFormulaToR1C1(lFormula, leftCell.rowIndex, leftCell.colIndex)
    : null;
  const rR1C1 = rightCell
    ? normalizeFormulaToR1C1(rFormula, rightCell.rowIndex, rightCell.colIndex)
    : null;

  const formulaEquivalentR1C1 = Boolean(lR1C1 && rR1C1 && lR1C1 === rR1C1);
  let formulaChanged = false;
  let formulaState: CellDiff["formulaState"] = "none";

  if (!lFormula && !rFormula) {
    formulaState = "none";
  } else if (
    leftCell?.cachedResultState === "missing" ||
    rightCell?.cachedResultState === "missing"
  ) {
    const bothMissing =
      leftCell?.cachedResultState === "missing" &&
      rightCell?.cachedResultState === "missing";
    const sameFormula = formulaMode === "r1c1" ? formulaEquivalentR1C1 : lLit === rLit;
    if (bothMissing && sameFormula && !valueChanged) {
      formulaState = "identical";
      formulaChanged = false;
    } else {
      formulaState = "formula_missing_cache";
      formulaChanged = true;
    }
  } else if (lFormula && !rFormula) {
    formulaState = rightCell?.kind === "number" ? "formula_to_constant" : "formula_deleted";
    formulaChanged = true;
  } else if (!lFormula && rFormula) {
    formulaState = "constant_to_formula";
    formulaChanged = true;
  } else {
    const sameFormula = formulaMode === "r1c1" ? formulaEquivalentR1C1 : lLit === rLit;
    formulaChanged = !sameFormula;
    if (sameFormula && !valueChanged) formulaState = "identical";
    else if (!sameFormula && !valueChanged) formulaState = "formula_changed_same_value";
    else if (sameFormula && valueChanged) formulaState = "value_changed_same_formula";
    else formulaState = "both_changed";
  }

  return {
    canonicalRole: params.canonicalRole,
    colLabel: params.colLabel,
    leftAddress: leftCell?.address ?? null,
    rightAddress: rightCell?.address ?? null,
    leftCell,
    rightCell,
    valueChanged,
    typeChanged,
    formulaChanged,
    formulaEquivalentR1C1,
    formulaState,
    formatChanged,
    numericDelta,
  };
}
