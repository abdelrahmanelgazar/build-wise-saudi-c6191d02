import { describe, it, expect } from "vitest";
import {
  FORMULA_FUNCTIONS_REGISTRY,
  evaluateUnifiedFormula,
} from "../lib/formula-engine";

describe("Formula Engine Batch 2 (Stage 8 — Conditional Aggregations, Lookups & Cross-Item Refs)", () => {
  const grid: Record<string, number> = {
    A1: 1, A2: 2, A3: 3,
    B1: 5, B2: 10, B3: 5,
    D1: 100, D2: 200, D3: 300,
  };
  const resolveCell = (ref: string) => grid[ref.replace(/\$/g, "").toUpperCase()] ?? 0;

  it("registers all 30 supported functions (19 Batch-1 + 11 Batch-2)", () => {
    expect(FORMULA_FUNCTIONS_REGISTRY.length).toBe(30);
    const names = FORMULA_FUNCTIONS_REGISTRY.map((f) => f.name);
    for (const fn of [
      "SUMIF", "SUMIFS", "COUNTIF", "COUNTIFS", "AVERAGEIF",
      "SUMPRODUCT", "INDEX", "MATCH", "VLOOKUP", "XLOOKUP", "ITEM",
    ]) {
      expect(names).toContain(fn);
    }
  });

  it("evaluates conditional aggregations (SUMIF, SUMIFS, COUNTIF, COUNTIFS, AVERAGEIF, SUMPRODUCT)", () => {
    expect(evaluateUnifiedFormula('=SUMIF(A1:A3,">1",D1:D3)', { resolveCell }).value).toBe(500);
    expect(evaluateUnifiedFormula('=SUMIF(B1:B3,5,D1:D3)', { resolveCell }).value).toBe(400);
    expect(evaluateUnifiedFormula('=SUMIFS(D1:D3,A1:A3,">=2",B1:B3,5)', { resolveCell }).value).toBe(300);
    expect(evaluateUnifiedFormula('=COUNTIF(A1:A3,">=2")', { resolveCell }).value).toBe(2);
    expect(evaluateUnifiedFormula('=COUNTIFS(A1:A3,">=1",B1:B3,5)', { resolveCell }).value).toBe(2);
    expect(evaluateUnifiedFormula('=AVERAGEIF(A1:A3,">1",D1:D3)', { resolveCell }).value).toBe(250);
    expect(evaluateUnifiedFormula("=SUMPRODUCT(A1:A3,D1:D3)", { resolveCell }).value).toBe(1400);
  });

  it("evaluates lookup functions (INDEX, MATCH, VLOOKUP, XLOOKUP)", () => {
    expect(evaluateUnifiedFormula("=INDEX(D1:D3,2)", { resolveCell }).value).toBe(200);
    expect(evaluateUnifiedFormula("=MATCH(200,D1:D3,0)", { resolveCell }).value).toBe(2);
    expect(evaluateUnifiedFormula("=VLOOKUP(2,A1:D3,4)", { resolveCell }).value).toBe(200);
    expect(evaluateUnifiedFormula("=XLOOKUP(3,A1:A3,D1:D3,0)", { resolveCell }).value).toBe(300);
    expect(evaluateUnifiedFormula("=XLOOKUP(99,A1:A3,D1:D3,42)", { resolveCell }).value).toBe(42);
    const missing = evaluateUnifiedFormula("=XLOOKUP(99,A1:A3,D1:D3)", { resolveCell });
    expect(missing.ok).toBe(false);
    expect(missing.errorCode).toBe("NOT_FOUND");
  });

  it("enforces permission scope & circular detection on cross-item ITEM() references", () => {
    // Denied by default when no scoped resolver is provided
    const denied = evaluateUnifiedFormula('=ITEM("BOQ-01","unit_price")');
    expect(denied.ok).toBe(false);
    expect(denied.errorCode).toBe("PERMISSION_DENIED");

    // IFERROR must NOT swallow PERMISSION_DENIED
    const deniedMasked = evaluateUnifiedFormula('=IFERROR(ITEM("BOQ-01","unit_price"),999)');
    expect(deniedMasked.ok).toBe(false);
    expect(deniedMasked.errorCode).toBe("PERMISSION_DENIED");

    // Works when scoped resolver is provided
    const ok = evaluateUnifiedFormula('=ITEM("BOQ-01","unit_price")*2', {
      resolveCrossItem: (itemKey, field) => (itemKey === "BOQ-01" && field === "unit_price" ? 250 : 0),
    });
    expect(ok.ok).toBe(true);
    expect(ok.value).toBe(500);

    // Rejects circular cross-item reference even inside IFERROR
    const circ = evaluateUnifiedFormula('=IFERROR(ITEM("BOQ-01","unit_price"),0)', {
      visited: new Set(["ITEM:BOQ-01.unit_price"]),
      resolveCrossItem: () => 100,
    });
    expect(circ.ok).toBe(false);
    expect(circ.errorCode).toBe("CIRCULAR_DEPENDENCY");
  });
});
