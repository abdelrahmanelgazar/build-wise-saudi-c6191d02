import { describe, it, expect } from "vitest";
import {
  FORMULA_FUNCTIONS_REGISTRY,
  evaluateUnifiedFormula,
  normalizeFormulaLocale,
  cycleReferenceAnchor,
  shiftFormulaRows,
  detectFormulaCycle,
  searchFormulaFunctions,
  extractFormulaReferences,
} from "../lib/formula-engine";

describe("Unified Formula Engine (FORMULA_EDITOR_AR V1.1)", () => {
  it("registers all 19 Batch-1 Excel functions with Arabic and English descriptions", () => {
    const names = FORMULA_FUNCTIONS_REGISTRY.map((f) => f.name);
    const required = [
      "SUM", "AVERAGE", "MIN", "MAX", "COUNT",
      "ROUND", "ROUNDUP", "ROUNDDOWN",
      "ABS", "SQRT", "POWER", "MOD", "CEILING", "FLOOR",
      "IF", "IFERROR", "AND", "OR", "NOT",
    ];
    for (const r of required) {
      expect(names).toContain(r);
    }
<<<<<<< HEAD
    expect(FORMULA_FUNCTIONS_REGISTRY.length).toBeGreaterThanOrEqual(19);
=======
<<<<<<< HEAD
    expect(FORMULA_FUNCTIONS_REGISTRY.length).toBeGreaterThanOrEqual(19);
=======
    expect(FORMULA_FUNCTIONS_REGISTRY.length).toBe(19);
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
    expect(searchFormulaFunctions("تقريب").length).toBeGreaterThanOrEqual(4);
    expect(searchFormulaFunctions("ROUND").length).toBeGreaterThanOrEqual(3);
  });

  it("evaluates §6 core arithmetic, precedence, lazy IF, and errors", () => {
    expect(evaluateUnifiedFormula("=180/18").value).toBe(10);
    expect(evaluateUnifiedFormula("=2+3*4").value).toBe(14);
    expect(evaluateUnifiedFormula("=(2+3)*4").value).toBe(20);
    expect(evaluateUnifiedFormula("=IF(1=1,10,1/0)").value).toBe(10);
    const divZero = evaluateUnifiedFormula("=1/0");
    expect(divZero.ok).toBe(false);
    expect(divZero.errorCode).toBe("DIVISION_BY_ZERO");
    expect(divZero.value).toBeNull();
  });

  it("evaluates §6.1 regression cases (percent, power, Arabic digits, IFERROR, exact rounding)", () => {
    expect(evaluateUnifiedFormula("=180*(1+15%)").value).toBe(207);
    expect(evaluateUnifiedFormula("=2^3").value).toBe(8);
    expect(evaluateUnifiedFormula("=١٨٠/١٨").value).toBe(10);
    expect(normalizeFormulaLocale("=SUM(١٠٫٥;٢٠٫٥)")).toBe("=SUM(10.5,20.5)");
    expect(evaluateUnifiedFormula("=SUM(١٠٫٥;٢٠٫٥)").value).toBe(31);

    // Lazy IFERROR
    expect(evaluateUnifiedFormula("=IFERROR(1/0,7)").value).toBe(7);
    expect(evaluateUnifiedFormula("=IFERROR(10,1/0)").value).toBe(10);
    // IFERROR must not swallow circular dependencies
    const circErr = evaluateUnifiedFormula("=IFERROR(A1,7)", {
      visited: new Set(["A1"]),
      resolveCell: () => 0,
    });
    expect(circErr.ok).toBe(false);
    expect(circErr.errorCode).toBe("CIRCULAR_DEPENDENCY");

    // Exact decimal rounding & ROUNDUP away from zero for negatives
    expect(evaluateUnifiedFormula("=ROUNDUP(0.1+0.2,1)").value).toBe(0.3);
    expect(evaluateUnifiedFormula("=ROUNDUP(-1.21,1)").value).toBe(-1.3);
    expect(evaluateUnifiedFormula("=ROUNDDOWN(10.99,1)").value).toBe(10.9);
    expect(evaluateUnifiedFormula("=ROUND(10.567,2)").value).toBe(10.57);
    expect(evaluateUnifiedFormula("=CEILING(14,5)").value).toBe(15);
    expect(evaluateUnifiedFormula("=FLOOR(14,5)").value).toBe(10);
    expect(evaluateUnifiedFormula("=MOD(10,3)").value).toBe(1);
    expect(evaluateUnifiedFormula("=ABS(-15)").value).toBe(15);
    expect(evaluateUnifiedFormula("=SQRT(16)").value).toBe(4);
    expect(evaluateUnifiedFormula("=POWER(2,3)").value).toBe(8);
    expect(evaluateUnifiedFormula("=AND(1=1,2>1)").value).toBe(1);
    expect(evaluateUnifiedFormula("=OR(1=2,2>1)").value).toBe(1);
    expect(evaluateUnifiedFormula("=NOT(0)").value).toBe(1);
  });

  it("evaluates named engineering parameters and cell ranges", () => {
    expect(
      evaluateUnifiedFormula("=ROUNDUP(100/12,0)").value,
    ).toBe(9);
    expect(
      evaluateUnifiedFormula("=CREW_COST/PRODUCTIVITY", {
        params: { CREW_COST: 450, PRODUCTIVITY: 25 },
      }).value,
    ).toBe(18);
    expect(
      evaluateUnifiedFormula("=LENGTH*WIDTH*THICKNESS", {
        params: { LENGTH: 20, WIDTH: 10, THICKNESS: 0.25 },
      }).value,
    ).toBe(50);

    const grid: Record<string, number> = { A1: 1, A2: 2, A3: 3 };
    const resolveCell = (ref: string) => grid[ref.replace(/\$/g, "").toUpperCase()] ?? 0;
    expect(evaluateUnifiedFormula("=SUM(A1:A3)", { resolveCell }).value).toBe(6);
    grid["A2"] = 5;
    expect(evaluateUnifiedFormula("=SUM(A1:A3)", { resolveCell }).value).toBe(9);
    expect(evaluateUnifiedFormula("=AVERAGE(A1:A3)", { resolveCell }).value).toBe(3);
    expect(evaluateUnifiedFormula("=MIN(A1:A3)", { resolveCell }).value).toBe(1);
    expect(evaluateUnifiedFormula("=MAX(A1:A3)", { resolveCell }).value).toBe(5);
    expect(evaluateUnifiedFormula("=COUNT(A1:A3)", { resolveCell }).value).toBe(3);
  });

  it("enforces §3.1 waste_pct percent interpretation rules in both modes", () => {
    const r1WastePct = 5;
    const resolveWaste = (mode: "points" | "excel_decimal") => (ref: string) => {
      if (ref.toUpperCase() === "R1.WASTE_PCT") {
        return mode === "points" ? r1WastePct : r1WastePct / 100;
      }
      return 0;
    };

    // Direct numeric input is points in both modes
    expect(evaluateUnifiedFormula("5", { targetField: "waste_pct", percentMode: "points" }).value).toBe(5);
    expect(evaluateUnifiedFormula("5", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(5);

    // =5 or =2+3
    expect(evaluateUnifiedFormula("=5", { targetField: "waste_pct", percentMode: "points" }).value).toBe(5);
    expect(evaluateUnifiedFormula("=5", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(500);
    expect(evaluateUnifiedFormula("=2+3", { targetField: "waste_pct", percentMode: "points" }).value).toBe(5);

    // =5% or =(2+3)%
    expect(evaluateUnifiedFormula("=5%", { targetField: "waste_pct", percentMode: "points" }).value).toBe(5);
    expect(evaluateUnifiedFormula("=5%", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(5);
    expect(evaluateUnifiedFormula("=(2+3)%", { targetField: "waste_pct", percentMode: "points" }).value).toBe(5);
    expect(evaluateUnifiedFormula("=(2+3)%", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(5);

    // =5/100 or =0.05
    expect(evaluateUnifiedFormula("=5/100", { targetField: "waste_pct", percentMode: "points" }).value).toBe(0.05);
    expect(evaluateUnifiedFormula("=5/100", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(5);
    expect(evaluateUnifiedFormula("=0.05", { targetField: "waste_pct", percentMode: "points" }).value).toBe(0.05);
    expect(evaluateUnifiedFormula("=0.05", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(5);

    // =2%+3%
    expect(evaluateUnifiedFormula("=2%+3%", { targetField: "waste_pct", percentMode: "points" }).value).toBe(0.05);
    expect(evaluateUnifiedFormula("=2%+3%", { targetField: "waste_pct", percentMode: "excel_decimal" }).value).toBe(5);

    // =R1.waste_pct*2
    expect(
      evaluateUnifiedFormula("=R1.waste_pct*2", {
        targetField: "waste_pct",
        percentMode: "points",
        resolveCell: resolveWaste("points"),
      }).value,
    ).toBe(10);
    expect(
      evaluateUnifiedFormula("=R1.waste_pct*2", {
        targetField: "waste_pct",
        percentMode: "excel_decimal",
        resolveCell: resolveWaste("excel_decimal"),
      }).value,
    ).toBe(10);

    // Reject negative waste
    const negWaste = evaluateUnifiedFormula("=-5", { targetField: "waste_pct", percentMode: "points" });
    expect(negWaste.ok).toBe(false);
    expect(negWaste.errorCode).toBe("INVALID_WASTE");
  });

  it("handles F4 anchor cycling, row shifting, ref extraction, and cycle detection", () => {
    expect(cycleReferenceAnchor("C2")).toBe("$C$2");
    expect(cycleReferenceAnchor("$C$2")).toBe("C$2");
    expect(cycleReferenceAnchor("C$2")).toBe("$C2");
    expect(cycleReferenceAnchor("$C2")).toBe("C2");

    expect(shiftFormulaRows("=A2*$D$1", 1)).toBe("=A3*$D$1");
    expect(shiftFormulaRows("=A3*$D$1", -1)).toBe("=A2*$D$1");

    const refs = extractFormulaReferences("=A2*$D$1+R3.waste_pct");
    expect(refs.map((r) => r.field)).toEqual(["quantity", "unit_price", "waste_pct"]);
    expect(refs[1]?.absCol).toBe(true);
    expect(refs[1]?.absRow).toBe(true);

    const cycle = detectFormulaCycle({ A1: ["A2"], A2: ["A1"] });
    expect(cycle).toEqual(["A1", "A2", "A1"]);
    expect(detectFormulaCycle({ A1: ["A2"], A2: ["A3"], A3: [] })).toBeNull();
  });

  it("meets §6.1 performance target: P95 < 300ms for 1,500 items over 100 edits after warmup", () => {
    const N = 1500;
    const basePrices = Array.from({ length: N }, (_, i) => 100 + (i % 50));
    const resolveCell = (ref: string) => {
      const m = ref.match(/^D(\d+)$/i);
      const idx = m ? parseInt(m[1]!, 10) - 1 : 0;
      return basePrices[idx] ?? 0;
    };

    // Warmup
    for (let i = 0; i < N; i++) {
      evaluateUnifiedFormula(`=ROUNDUP(D${i + 1}*1.05,2)`, { resolveCell });
    }

    const timings: number[] = [];
    for (let edit = 0; edit < 100; edit++) {
      basePrices[edit % N] = 150 + edit;
      const t0 = performance.now();
      for (let i = 0; i < N; i++) {
        evaluateUnifiedFormula(`=ROUNDUP(D${i + 1}*1.05,2)`, { resolveCell });
      }
      timings.push(performance.now() - t0);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[94]!;
    expect(p95).toBeLessThan(300);
  });
});
