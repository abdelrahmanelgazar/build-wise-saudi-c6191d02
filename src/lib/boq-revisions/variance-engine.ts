/**
 * Exact Financial Variance Engine (BOQ_REVISION_MANAGEMENT_AR V1.0 §5)
 * Convention: NEW minus BASE.
 * - Quantity impact: (Q1 - Q0) * P0
 * - Price impact:    Q1 * (P1 - P0)   [includes price*quantity interaction]
 * - Reference test:  100t @ 2,800 -> 120t @ 2,700 => +56,000 qty, -12,000 price, +44,000 net.
 */

import type {
  BoqMatchGroup,
  BoqRevisionItemSnapshot,
  BoqVarianceBreakdown,
} from "./types";

function r2(n: number): number {
  const v = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

export function computeItemSellingTotal(item: BoqRevisionItemSnapshot): number {
  if (item.unitPrice === null || item.unitPrice === undefined || !Number.isFinite(item.unitPrice)) {
    return 0;
  }
  return r2(item.quantity * item.unitPrice);
}

export function computeRevisionTotals(
  items: BoqRevisionItemSnapshot[],
  vatRate = 15,
): {
  totalDirectCost: number;
  totalSellingPrice: number;
  totalVat: number;
  totalGrossPrice: number;
} {
  let direct = 0;
  let selling = 0;
  for (const item of items) {
    if (item.isOptional || item.pricingMethod === "included_in_other") continue;
    if (item.directUnitCost !== null && Number.isFinite(item.directUnitCost)) {
      direct += r2(item.quantity * item.directUnitCost);
    }
    if (item.unitPrice !== null && Number.isFinite(item.unitPrice)) {
      selling += r2(item.quantity * item.unitPrice);
    }
  }
  direct = r2(direct);
  selling = r2(selling);
  const vat = r2(selling * (vatRate / 100));
  return {
    totalDirectCost: direct,
    totalSellingPrice: selling,
    totalVat: vat,
    totalGrossPrice: r2(selling + vat),
  };
}

/**
 * Computes exact price/quantity decomposition for a comparable 1:1 pair.
 * If `unitConversionFactor` is provided, converts new quantity into the base unit basis
 * (e.g. 1,000 kg with factor 0.001 => 1 ton; price adjusted accordingly).
 */
export function decomposePairVariance(params: {
  q0: number;
  p0: number | null;
  q1: number;
  p1: number | null;
  unitConversionFactor?: number | null;
  isEquivalent: boolean;
}): {
  baseTotal: number;
  newTotal: number;
  quantityImpact: number;
  priceImpact: number;
  scopeChangeImpact: number;
  roundingAdjustment: number;
  netDelta: number;
} {
  const baseTotal = p0Val(params.q0, params.p0);
  const newTotal = p0Val(params.q1, params.p1);
  const netDelta = r2(newTotal - baseTotal);

  if (!params.isEquivalent || params.p0 === null || params.p1 === null) {
    return {
      baseTotal,
      newTotal,
      quantityImpact: 0,
      priceImpact: 0,
      scopeChangeImpact: netDelta,
      roundingAdjustment: 0,
      netDelta,
    };
  }

  const factor = params.unitConversionFactor && params.unitConversionFactor > 0 ? params.unitConversionFactor : 1;
  const q1Norm = params.q1 * factor;
  const p1Norm = params.p1 / factor;

  const qtyImpact = r2((q1Norm - params.q0) * params.p0);
  const priceImpact = r2(q1Norm * (p1Norm - params.p0));
  const explained = r2(qtyImpact + priceImpact);
  const roundingAdjustment = r2(netDelta - explained);

  return {
    baseTotal,
    newTotal,
    quantityImpact: qtyImpact,
    priceImpact,
    scopeChangeImpact: 0,
    roundingAdjustment,
    netDelta,
  };
}

function p0Val(q: number, p: number | null): number {
  if (p === null || !Number.isFinite(p)) return 0;
  return r2(q * p);
}

/**
 * Aggregates all match groups into the top-level reconciliation breakdown.
 */
export function aggregateVarianceBreakdown(params: {
  groups: BoqMatchGroup[];
  baseVatRate: number;
  newVatRate: number;
  baseCurrency: string;
  newCurrency: string;
}): BoqVarianceBreakdown {
  const currencyMismatch = params.baseCurrency.toUpperCase() !== params.newCurrency.toUpperCase();
  let baseTotal = 0;
  let newTotal = 0;
  let quantityImpact = 0;
  let priceImpact = 0;
  let additionImpact = 0;
  let deletionImpact = 0;
  let scopeChangeImpact = 0;
  let roundingAdjustment = 0;
  let unpricedCount = 0;
  let ambiguousCount = 0;

  for (const g of params.groups) {
    if (g.groupType === "ambiguous" || g.diffTags.includes("ambiguous_match")) {
      ambiguousCount++;
    }
    if (g.newItems.some((i) => !i.isOptional && i.pricingMethod !== "included_in_other" && i.unitPrice === null)) {
      unpricedCount++;
    }
    baseTotal += g.baseTotal;
    newTotal += g.newTotal;
    quantityImpact += g.quantityImpact;
    priceImpact += g.priceImpact;
    additionImpact += g.additionImpact;
    deletionImpact += g.deletionImpact;
    scopeChangeImpact += g.scopeChangeImpact;
    roundingAdjustment += g.roundingAdjustment;
  }

  baseTotal = r2(baseTotal);
  newTotal = r2(newTotal);
  quantityImpact = r2(quantityImpact);
  priceImpact = r2(priceImpact);
  additionImpact = r2(additionImpact);
  deletionImpact = r2(deletionImpact);
  scopeChangeImpact = r2(scopeChangeImpact);
  roundingAdjustment = r2(roundingAdjustment);

  const netVariance = r2(newTotal - baseTotal);
  const explained = r2(
    quantityImpact +
      priceImpact +
      additionImpact +
      deletionImpact +
      scopeChangeImpact +
      roundingAdjustment,
  );
  const residual = r2(netVariance - explained);
  const baseVat = r2(baseTotal * (params.baseVatRate / 100));
  const newVat = r2(newTotal * (params.newVatRate / 100));
  const vatVariance = r2(newVat - baseVat);

  return {
    baseTotal,
    newTotal,
    quantityImpact,
    priceImpact,
    additionImpact,
    deletionImpact,
    scopeChangeImpact,
    roundingAdjustment,
    netVariance,
    vatVariance,
    grossVariance: r2(netVariance + vatVariance),
    reconciled: Math.abs(residual) <= 0.01 && !currencyMismatch,
    residual,
    isPartial: unpricedCount > 0 || ambiguousCount > 0,
    unpricedCount,
    ambiguousCount,
    currencyMismatch,
  };
}
