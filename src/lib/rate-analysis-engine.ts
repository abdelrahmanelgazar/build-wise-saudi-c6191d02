/**
 * Taqdiri V4.0 Rate Analysis Formula Engine, Parameter Dependency Graph,
 * Unit & Waste Normalization, Wall Calibration Fixture, Optimistic Revision Save,
 * and Cost-Control Variance Engine.
 * Implements RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN.md.
 */

import { estimationClient } from "@/lib/estimation-client";
import { roundTo, roundUpRate } from "@/lib/estimation-calc";
import { syncBoqItemBreakdownFromPa } from "@/lib/pa-sync";

export interface AnalysisParameter {
  name: string;
  label_ar?: string;
  value: number | null;
  unit: string;
  source?: string;
  required?: boolean;
  formula?: string | null;
}

/**
 * Calibration reference fixture from RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN.md:
 * SHA-256: ea1f822b8cfb453a96d8771034b19f886b22bf22ce04126d3923beeb6333f11d
 */
export const WALL_REFERENCE_FIXTURE = {
  sha256: "ea1f822b8cfb453a96d8771034b19f886b22bf22ce04126d3923beeb6333f11d",
  directUnitCostF87: 1082.3050972707456,
  markups: {
    indirect_pct: 7,
    overhead_pct: 0.3,
    financing_pct: 2,
    insurance_pct: 5,
    risk_pct: 3,
    profit_pct: 20,
  },
  expectedCascadedSheetSellingF99: 1521.601913201969,
  expectedCascadedSheetDisplay: 1521.6,
  expectedTaqdiriAdditiveRaw: 1486.0048985527337,
  expectedTaqdiriApprovedRate: 1487,
} as const;

// ── 1. Restricted Safe Formula Evaluator (No eval, depth <= 32) ───────────────
type Token =
  | { kind: "num"; value: number }
  | { kind: "id"; value: string }
  | { kind: "op"; value: string }
  | { kind: "paren"; value: "(" | ")" }
  | { kind: "comma" };

function tokenizeFormula(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = expr.replace(/^=/, "").trim();
  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i++;
      continue;
    }
    if (ch === "{" || ch === "}") {
      // Allow {param} syntax
      if (ch === "{") {
        const end = s.indexOf("}", i + 1);
        if (end === -1) throw new Error("INVALID_FORMULA: قوس معامل غير مغلق.");
        tokens.push({ kind: "id", value: s.slice(i + 1, end).trim() });
        i = end + 1;
        continue;
      }
      i++;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (["<=", ">=", "<>", "!=", "=="].includes(two)) {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (["+", "-", "*", "/", "<", ">", "="].includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j]!)) j++;
      const num = Number(s.slice(i, j));
      if (!Number.isFinite(num)) throw new Error(`INVALID_NUMBER: ${s.slice(i, j)}`);
      tokens.push({ kind: "num", value: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_\u0600-\u06FF]/.test(ch)) {
      let j = i;
      while (j < s.length && /[a-zA-Z0-9_.\u0600-\u06FF]/.test(s[j]!)) j++;
      tokens.push({ kind: "id", value: s.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`UNSUPPORTED_TOKEN: رمز غير مدعوم (${ch}) في المعادلة.`);
  }
  return tokens;
}

export function evaluateParameterFormula(
  expression: string,
  params: Record<string, AnalysisParameter | number>,
  opts?: { maxDepth?: number; visited?: Set<string> },
): number {
  const maxDepth = opts?.maxDepth ?? 32;
  const visited = opts?.visited ?? new Set<string>();
  const tokens = tokenizeFormula(expression);
  if (tokens.length === 0) return 0;

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const resolveParam = (name: string, depth: number): number => {
    if (depth > maxDepth) throw new Error(`MAX_DEPTH_EXCEEDED: تجاوز عمق التقييم (${maxDepth}).`);
    if (visited.has(name)) throw new Error(`CIRCULAR_DEPENDENCY: مرجع دائري عند المعامل (${name}).`);
    const entry = params[name];
    if (entry === undefined) {
      throw new Error(`MISSING_PARAMETER: المعامل المطلوب (${name}) غير معرف.`);
    }
    if (typeof entry === "number") return entry;
    if (entry.formula && entry.formula.trim()) {
      const nextVisited = new Set(visited);
      nextVisited.add(name);
      return evaluateParameterFormula(entry.formula, params, { maxDepth, visited: nextVisited });
    }
    if (entry.value === null || entry.value === undefined || !Number.isFinite(entry.value)) {
      throw new Error(`MISSING_PARAMETER: قيمة المعامل (${name}) فارغة أو غير صالحة.`);
    }
    return entry.value;
  };

  const parseComparison = (depth: number): number => {
    if (depth > maxDepth) throw new Error(`MAX_DEPTH_EXCEEDED: تجاوز عمق التقييم (${maxDepth}).`);
    let left = parseAdditive(depth + 1);
    while (peek()?.kind === "op" && ["<", "<=", ">", ">=", "=", "==", "<>", "!="].includes((peek() as any).value)) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseAdditive(depth + 1);
      if (op === "<") left = left < right ? 1 : 0;
      else if (op === "<=") left = left <= right ? 1 : 0;
      else if (op === ">") left = left > right ? 1 : 0;
      else if (op === ">=") left = left >= right ? 1 : 0;
      else if (op === "=" || op === "==") left = Math.abs(left - right) < 1e-12 ? 1 : 0;
      else left = Math.abs(left - right) >= 1e-12 ? 1 : 0;
    }
    return left;
  };

  const parseAdditive = (depth: number): number => {
    let left = parseMultiplicative(depth + 1);
    while (peek()?.kind === "op" && ((peek() as any).value === "+" || (peek() as any).value === "-")) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseMultiplicative(depth + 1);
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseMultiplicative = (depth: number): number => {
    let left = parseUnary(depth + 1);
    while (peek()?.kind === "op" && ((peek() as any).value === "*" || (peek() as any).value === "/")) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseUnary(depth + 1);
      if (op === "/") {
        if (Math.abs(right) < 1e-15) throw new Error("DIVISION_BY_ZERO: القسمة على صفر غير مسموحة في معادلة الكمية.");
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  };

  const parseUnary = (depth: number): number => {
    if (peek()?.kind === "op" && (peek() as any).value === "-") {
      consume();
      return -parsePrimary(depth + 1);
    }
    if (peek()?.kind === "op" && (peek() as any).value === "+") {
      consume();
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): number => {
    if (depth > maxDepth) throw new Error(`MAX_DEPTH_EXCEEDED: تجاوز عمق التقييم (${maxDepth}).`);
    const tok = peek();
    if (!tok) throw new Error("INVALID_FORMULA: تعبير ناقص.");
    if (tok.kind === "num") {
      consume();
      return tok.value;
    }
    if (tok.kind === "paren" && tok.value === "(") {
      consume();
      const val = parseComparison(depth + 1);
      const close = consume();
      if (!close || close.kind !== "paren" || close.value !== ")") {
        throw new Error("INVALID_FORMULA: قوس غير مغلق.");
      }
      return val;
    }
    if (tok.kind === "id") {
      consume();
      if (peek()?.kind === "paren" && (peek() as any).value === "(") {
        consume();
        const args: number[] = [];
        if (!(peek()?.kind === "paren" && (peek() as any).value === ")")) {
          args.push(parseComparison(depth + 1));
          while (peek()?.kind === "comma") {
            consume();
            args.push(parseComparison(depth + 1));
          }
        }
        const close = consume();
        if (!close || close.kind !== "paren" || close.value !== ")") {
          throw new Error(`INVALID_FORMULA: قوس دالة ${tok.value} غير مغلق.`);
        }
        const fn = tok.value.toUpperCase();
        if (fn === "IF") {
          if (args.length < 3) throw new Error("INVALID_FORMULA: دالة IF تتطلب 3 معاملات.");
          return args[0] ? args[1]! : args[2]!;
        }
        if (fn === "MIN") return Math.min(...args);
        if (fn === "MAX") return Math.max(...args);
        if (fn === "SUM") return args.reduce((a, b) => a + b, 0);
        if (fn === "ROUND") return roundTo(args[0] ?? 0, args[1] ?? 0);
        if (fn === "ROUNDUP") {
          const decimals = args[1] ?? 0;
          if (decimals === 0) return roundUpRate(args[0] ?? 0);
          const f = Math.pow(10, decimals);
          return Math.ceil((args[0] ?? 0) * f) / f;
        }
        throw new Error(`UNSUPPORTED_FUNCTION: الدالة (${fn}) غير مسموحة.`);
      }
      return resolveParam(tok.value, depth + 1);
    }
    throw new Error("INVALID_FORMULA: صيغة غير متوقعة.");
  };

  const result = parseComparison(0);
  if (pos < tokens.length) throw new Error("INVALID_FORMULA: رموز زائدة بعد نهاية التعبير.");
  return result;
}

export function findParameterDependents(
  paramName: string,
  rows: Array<{ id: string; description_ar: string; formula_expression?: string | null }>,
): Array<{ id: string; description_ar: string; formula: string }> {
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:\\{${escaped}\\}|\\b${escaped}\\b)`, "i");
  return rows
    .filter((r) => r.formula_expression && re.test(r.formula_expression))
    .map((r) => ({ id: r.id, description_ar: r.description_ar, formula: r.formula_expression! }));
}

// ── 2. Unit Basis & Waste Normalization ───────────────────────────────────────
export function normalizeImportedResourceQuantity(params: {
  rawQty: number;
  sourceBasis: "per_unit" | "batch_total";
  itemBaseQty?: number; // e.g. 10 m2 analysis basis
  includesWaste?: boolean;
  wastePct?: number;
  unitConversionFactor?: number;
}): { normalizedNetQty: number; effectiveWastePct: number } {
  const baseQty = params.sourceBasis === "batch_total" ? Math.max(0.0001, Number(params.itemBaseQty ?? 1)) : 1;
  const conv = Number(params.unitConversionFactor ?? 1) > 0 ? Number(params.unitConversionFactor ?? 1) : 1;
  const qtyPerItemUnit = (Number(params.rawQty) || 0) / baseQty;
  const convertedQty = roundTo(qtyPerItemUnit * conv, 8);

  if (params.includesWaste) {
    // Source quantity already includes waste -> do NOT apply waste twice
    return { normalizedNetQty: convertedQty, effectiveWastePct: 0 };
  }
  return {
    normalizedNetQty: convertedQty,
    effectiveWastePct: Math.max(0, Number(params.wastePct ?? 0)),
  };
}

// ── 3. Optimistic Revision Save ───────────────────────────────────────────────
export async function saveProjectAnalysisRevision(params: {
  boqItemId: string;
  expectedAnalysisRevision: number;
  parameters?: AnalysisParameter[];
  executionMode?: "self_performed" | "subcontracted" | "mixed";
  idempotencyKey?: string;
}): Promise<{ newRevision: number }> {
  const { data: cur, error: readErr } = await estimationClient
    .from("boq_items")
    .select("analysis_revision, updated_at")
    .eq("id", params.boqItemId)
    .maybeSingle();

  if (readErr) throw readErr;
  const currentRev = Number((cur as any)?.analysis_revision ?? 1);
  if (currentRev !== params.expectedAnalysisRevision) {
    throw new Error(
      `CONCURRENT_EDIT_CONFLICT: تم تعديل تحليل هذا البند في تبويب أو جلسة أخرى (المراجعة الحالية v${currentRev} مقابل المتوقعة v${params.expectedAnalysisRevision}). أعد التحميل للمقارنة قبل الحفظ.`,
    );
  }

  const nextRevision = currentRev + 1;
  await syncBoqItemBreakdownFromPa(params.boqItemId);
  await estimationClient
    .from("boq_items")
    .update({
      analysis_revision: nextRevision,
      ...(params.executionMode ? { execution_mode: params.executionMode } : {}),
      ...(params.parameters ? { analysis_parameters: params.parameters as any } : {}),
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", params.boqItemId);

  return { newRevision: nextRevision };
}

// ── 4. Cost-Control Baseline vs Actual Variance Engine ────────────────────────
export interface CostControlResourceVariance {
  resourceKey: string;
  title_ar: string;
  unit: string;
  allowedQty: number;
  allowedCostSar: number;
  actualQty: number;
  actualCostSar: number;
  consumptionVarianceSar: number; // (ActualQty - AllowedQty) * BaseRate
  priceVarianceSar: number; // (ActualRate - BaseRate) * ActualQty
  totalVarianceSar: number; // ActualCost - AllowedCost
}

export function computeCostControlVariance(params: {
  completedWorkQty: number;
  baselines: Array<{
    resourceKey: string;
    title_ar: string;
    unit: string;
    approvedQtyPerWorkUnit: number;
    baseUnitPriceSar: number;
  }>;
  actuals: Array<{
    resourceKey: string;
    actualQtyConsumed: number;
    actualAvgUnitPriceSar: number;
  }>;
}): {
  rows: CostControlResourceVariance[];
  allowedCostTotalSar: number;
  actualCostTotalSar: number;
  consumptionVarianceTotalSar: number;
  priceVarianceTotalSar: number;
  netVarianceTotalSar: number;
} {
  const actualByKey = new Map(params.actuals.map((a) => [a.resourceKey, a]));
  const rows: CostControlResourceVariance[] = params.baselines.map((b) => {
    const act = actualByKey.get(b.resourceKey);
    const allowedQty = roundTo(params.completedWorkQty * b.approvedQtyPerWorkUnit, 4);
    const allowedCostSar = roundTo(allowedQty * b.baseUnitPriceSar, 2);
    const actualQty = Number(act?.actualQtyConsumed ?? 0);
    const actualPrice = Number(act?.actualAvgUnitPriceSar ?? b.baseUnitPriceSar);
    const actualCostSar = roundTo(actualQty * actualPrice, 2);
    const consumptionVarianceSar = roundTo((actualQty - allowedQty) * b.baseUnitPriceSar, 2);
    const priceVarianceSar = roundTo((actualPrice - b.baseUnitPriceSar) * actualQty, 2);
    const totalVarianceSar = roundTo(actualCostSar - allowedCostSar, 2);

    return {
      resourceKey: b.resourceKey,
      title_ar: b.title_ar,
      unit: b.unit,
      allowedQty,
      allowedCostSar,
      actualQty,
      actualCostSar,
      consumptionVarianceSar,
      priceVarianceSar,
      totalVarianceSar,
    };
  });

  return {
    rows,
    allowedCostTotalSar: roundTo(rows.reduce((s, r) => s + r.allowedCostSar, 0), 2),
    actualCostTotalSar: roundTo(rows.reduce((s, r) => s + r.actualCostSar, 0), 2),
    consumptionVarianceTotalSar: roundTo(rows.reduce((s, r) => s + r.consumptionVarianceSar, 0), 2),
    priceVarianceTotalSar: roundTo(rows.reduce((s, r) => s + r.priceVarianceSar, 0), 2),
    netVarianceTotalSar: roundTo(rows.reduce((s, r) => s + r.totalVarianceSar, 0), 2),
  };
}

// ── 5. Loaded Resource Consumption & Dependent Parameter Preview ──────────────
export function computeLoadedResourceConsumption(params: {
  resourceType: "material" | "labor" | "equipment" | "subcontractor";
  netQty: number;
  wastePct?: number;
  reuseCycles?: number;
  unitConversionFactor?: number;
}): {
  netQty: number;
  wastePct: number;
  reuseCycles: number;
  loadedQty: number;
} {
  const conv = Number(params.unitConversionFactor ?? 1) > 0 ? Number(params.unitConversionFactor ?? 1) : 1;
  const net = (Number(params.netQty) || 0) * conv;
  if (params.resourceType !== "material") {
    return { netQty: net, wastePct: 0, reuseCycles: 1, loadedQty: net };
  }
  const wastePct = Math.max(0, Number(params.wastePct ?? 0));
  const rawCycles = Number(params.reuseCycles ?? 1);
  const reuseCycles = Number.isFinite(rawCycles) && rawCycles > 1 ? rawCycles : 1;
  const loadedQty = (net * (1 + wastePct / 100)) / reuseCycles;
  return { netQty: net, wastePct, reuseCycles, loadedQty };
}

export interface ParameterChangeImpactRow {
  id: string;
  description_ar: string;
  formula: string;
  oldNetQty: number;
  newNetQty: number;
  oldLoadedQty: number;
  newLoadedQty: number;
  oldUnitCost: number;
  newUnitCost: number;
  error?: string;
}

export function previewParameterImpact(params: {
  items: Array<{
    id: string;
    description_ar: string;
    resource_type: "material" | "labor" | "equipment" | "subcontractor";
    quantity: number;
    waste_pct?: number | null;
    unit_price: number;
    formula_expression?: string | null;
    cell_styles?: Record<string, unknown> | null;
  }>;
  nextParameters: AnalysisParameter[];
}): ParameterChangeImpactRow[] {
  const paramMap: Record<string, AnalysisParameter> = {};
  for (const p of params.nextParameters) {
    paramMap[p.name] = p;
  }

  const impacted: ParameterChangeImpactRow[] = [];
  for (const row of params.items) {
    const formula = row.formula_expression?.trim();
    if (!formula) continue;
    const reuseCycles = Number((row.cell_styles as any)?.reuse_cycles ?? 1) || 1;
    const wastePct = Number(row.waste_pct ?? 0);
    const oldNetQty = Number(row.quantity ?? 0);
    const oldLoaded = computeLoadedResourceConsumption({
      resourceType: row.resource_type,
      netQty: oldNetQty,
      wastePct,
      reuseCycles,
    }).loadedQty;
    const oldUnitCost = roundTo(oldLoaded * (Number(row.unit_price) || 0), 4);

    try {
      const newNetQty = roundTo(evaluateParameterFormula(formula, paramMap), 6);
      const newLoaded = computeLoadedResourceConsumption({
        resourceType: row.resource_type,
        netQty: newNetQty,
        wastePct,
        reuseCycles,
      }).loadedQty;
      const newUnitCost = roundTo(newLoaded * (Number(row.unit_price) || 0), 4);

      if (Math.abs(newNetQty - oldNetQty) > 1e-6 || Math.abs(newLoaded - oldLoaded) > 1e-6) {
        impacted.push({
          id: row.id,
          description_ar: row.description_ar,
          formula,
          oldNetQty,
          newNetQty,
          oldLoadedQty: roundTo(oldLoaded, 4),
          newLoadedQty: roundTo(newLoaded, 4),
          oldUnitCost,
          newUnitCost,
        });
      }
    } catch (e: any) {
      impacted.push({
        id: row.id,
        description_ar: row.description_ar,
        formula,
        oldNetQty,
        newNetQty: oldNetQty,
        oldLoadedQty: roundTo(oldLoaded, 4),
        newLoadedQty: roundTo(oldLoaded, 4),
        oldUnitCost,
        newUnitCost: oldUnitCost,
        error: e?.message || "تعذر تقييم المعادلة",
      });
    }
  }
  return impacted;
}
