/**
 * Reuses `src/lib/boq-revisions/variance-engine.ts` for exact halala-accurate
 * quantity/price/addition/deletion/scope decomposition.
 */

import { decomposePairVariance } from "@/lib/boq-revisions/variance-engine";

export function computeRowFinancialImpact(params: {
  q0: number | null;
  p0: number | null;
  q1: number | null;
  p1: number | null;
  isEquivalent: boolean;
  unitConversionFactor?: number | null;
}) {
  return decomposePairVariance({
    q0: params.q0 ?? 0,
    p0: params.p0,
    q1: params.q1 ?? 0,
    p1: params.p1,
    isEquivalent: params.isEquivalent,
    unitConversionFactor: params.unitConversionFactor ?? 1,
  });
}
