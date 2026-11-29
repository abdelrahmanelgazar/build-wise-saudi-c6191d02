/**
 * Taqdiri V4.0 Rate Analysis Formula Engine, Parameter Dependency Graph,
 * Unit & Waste Normalization, Wall Calibration Fixture, Optimistic Revision Save,
 * and Cost-Control Variance Engine.
 * Implements RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN.md.
 */

import { estimationClient } from "@/lib/estimation-client";
import { supabase } from "@/integrations/supabase/client";
import { isLocalDevelopment } from "@/lib/local-development";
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

// ── 3. Optimistic Revision Save & Cross-Tab Domain Event ──────────────────────
const completedRevisionSaves = new Map<string, { newRevision: number; directUnitCost: number }>();

export function emitRateAnalysisDomainEvent(event: {
  entity: "rate_analysis" | "boq_item" | "uom";
  entityId: string;
  projectId?: string | null;
  revision?: number;
}) {
  if (typeof window === "undefined") return;
  const payload = { ...event, timestamp: Date.now() };
  try {
    if ("BroadcastChannel" in window) {
      const ch = new BroadcastChannel("taqdiri:domain-events");
      ch.postMessage(payload);
      ch.close();
    }
    localStorage.setItem("taqdiri:last-domain-event", JSON.stringify(payload));
  } catch {
    // non-fatal cross-tab notification
  }
}

export async function saveProjectAnalysisRevision(params: {
  boqItemId: string;
  expectedAnalysisRevision: number;
  parameters?: AnalysisParameter[];
  executionMode?: "self_performed" | "subcontracted" | "mixed";
  idempotencyKey?: string;
  projectId?: string | null;
  client?: typeof estimationClient;
}): Promise<{ newRevision: number; directUnitCost: number }> {
  if (params.idempotencyKey && completedRevisionSaves.has(params.idempotencyKey)) {
    return completedRevisionSaves.get(params.idempotencyKey)!;
  }

  // Hosted PostgreSQL atomic RPC path (single server-side transaction + NUMERIC(38,12) + outbox)
  if (!params.client && !isLocalDevelopment() && typeof window !== "undefined") {
    const { data: sess } = await supabase.auth.getSession();
    if (sess.session?.access_token) {
      const { data: rpcRes, error: rpcErr } = await (supabase as any).rpc("save_price_analysis_atomic", {
        p_boq_item_id: params.boqItemId,
        p_expected_revision: params.expectedAnalysisRevision,
        p_parameters: (params.parameters ?? null) as any,
        p_execution_mode: params.executionMode ?? null,
        p_idempotency_key: params.idempotencyKey ?? null,
      });
      if (rpcErr) throw new Error(rpcErr.message);
      if (rpcRes) {
        const result = {
          newRevision: Number(rpcRes.newRevision ?? params.expectedAnalysisRevision + 1),
          directUnitCost: Number(rpcRes.directUnitCost ?? 0),
        };
        if (params.idempotencyKey) completedRevisionSaves.set(params.idempotencyKey, result);
        emitRateAnalysisDomainEvent({
          entity: "rate_analysis",
          entityId: params.boqItemId,
          projectId: params.projectId ?? null,
          revision: result.newRevision,
        });
        return result;
      }
    }
  }

  const db = params.client ?? estimationClient;
  const { data: cur, error: readErr } = await db
    .from("boq_items")
    .select("analysis_revision, project_id, updated_at")
    .eq("id", params.boqItemId)
    .maybeSingle();

  if (readErr) throw readErr;
  const currentRev = Number((cur as any)?.analysis_revision ?? 1);
  if (currentRev !== params.expectedAnalysisRevision) {
    throw new Error(
      `CONCURRENT_EDIT_CONFLICT: تم تعديل تحليل هذا البند في تبويب أو جلسة أخرى (المراجعة الحالية v${currentRev} مقابل المتوقعة v${params.expectedAnalysisRevision}). أعد التحميل للمقارنة قبل الحفظ.`,
    );
  }

  const synced =
    db === estimationClient
      ? await syncBoqItemBreakdownFromPa(params.boqItemId)
      : { material_cost: 0, labor_cost: 0, equipment_cost: 0, subcontractor_cost: 0 };

  const nextRevision = currentRev + 1;
  const { data: updatedRows, error: updErr } = await (db as any)
    .from("boq_items")
    .update({
      analysis_revision: nextRevision,
      ...(params.executionMode ? { execution_mode: params.executionMode } : {}),
      ...(params.parameters ? { analysis_parameters: params.parameters as any } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.boqItemId)
    .eq("analysis_revision", currentRev)
    .select("id, analysis_revision");

  if (updErr) throw updErr;
  if (!updatedRows || updatedRows.length === 0) {
    throw new Error(
      `CONCURRENT_EDIT_CONFLICT: تغيرت مراجعة البند أثناء الحفظ؛ أعد المزامنة قبل إعادة المحاولة.`,
    );
  }

  const directUnitCost = roundTo(
    Number(synced.material_cost ?? 0) +
    Number(synced.labor_cost ?? 0) +
    Number(synced.equipment_cost ?? 0) +
    Number(synced.subcontractor_cost ?? 0),
    4,
  );
  const result = { newRevision: nextRevision, directUnitCost };
  if (params.idempotencyKey) {
    completedRevisionSaves.set(params.idempotencyKey, result);
  }

  emitRateAnalysisDomainEvent({
    entity: "rate_analysis",
    entityId: params.boqItemId,
    projectId: params.projectId ?? (cur as any)?.project_id ?? null,
    revision: nextRevision,
  });

  return result;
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
  resourceType: "material" | "labor" | "equipment" | "subcontractor" | "quality_control";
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
    resource_type: "material" | "labor" | "equipment" | "subcontractor" | "quality_control";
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

// ── 6. Persisted Cost-Control Baselines & Measurements (with Inventory/Returns) ─
export interface CostControlMeasurementRecord {
  id: string;
  project_id: string;
  boq_item_id: string;
  resource_key: string;
  cost_code: string | null;
  period_label: string;
  measurement_date: string;
  completed_work_qty: number;
  issued_qty: number;
  returned_qty: number;
  actual_qty_consumed: number;
  actual_avg_unit_price: number;
  allowed_cost_sar: number;
  consumption_variance_sar: number;
  price_variance_sar: number;
  net_variance_sar: number;
}

const CC_LOCAL_KEY = "taqdiri:cost_control_measurements:v1";
const memCostControlMeasurements: CostControlMeasurementRecord[] = [];

function readLocalMeasurements(boqItemId: string): CostControlMeasurementRecord[] {
  const mem = memCostControlMeasurements.filter((m) => m.boq_item_id === boqItemId);
  if (typeof window === "undefined") return mem;
  try {
    const all = JSON.parse(localStorage.getItem(CC_LOCAL_KEY) ?? "[]") as CostControlMeasurementRecord[];
    const filtered = all.filter((m) => m.boq_item_id === boqItemId);
    return filtered.length > 0 ? filtered : mem;
  } catch {
    return mem;
  }
}

function writeLocalMeasurement(rec: CostControlMeasurementRecord) {
  memCostControlMeasurements.unshift(rec);
  if (typeof window === "undefined") return;
  try {
    const all = JSON.parse(localStorage.getItem(CC_LOCAL_KEY) ?? "[]") as CostControlMeasurementRecord[];
    const next = [rec, ...all.filter((m) => m.id !== rec.id)];
    localStorage.setItem(CC_LOCAL_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export async function saveProjectCostBaseline(params: {
  projectId: string;
  boqItemId: string;
  resourceKey: string;
  titleAr: string;
  unit: string;
  approvedQtyPerWorkUnit: number;
  baseUnitPriceSar: number;
  client?: typeof estimationClient;
}): Promise<{ id: string }> {
  const db = params.client ?? estimationClient;
  const id = crypto.randomUUID();
  try {
    const { data: u } = await db.auth.getUser();
    const userId = u.user?.id;
    if (userId) {
      await (db as any).from("project_cost_baselines").insert({
        id,
        project_id: params.projectId,
        boq_item_id: params.boqItemId,
        approved_by: userId,
        baseline_version: 1,
        snapshot_rows: [
          {
            resourceKey: params.resourceKey,
            title_ar: params.titleAr,
            unit: params.unit,
            approvedQtyPerWorkUnit: params.approvedQtyPerWorkUnit,
            baseUnitPriceSar: params.baseUnitPriceSar,
          },
        ],
      });
    }
  } catch {
    // offline/test mode fallback
  }
  return { id };
}

export async function recordCostControlMeasurement(params: {
  projectId: string;
  boqItemId: string;
  resourceKey: string;
  titleAr: string;
  unit: string;
  approvedQtyPerWorkUnit: number;
  baseUnitPriceSar: number;
  costCode?: string | null;
  periodLabel: string;
  measurementDate: string;
  completedWorkQty: number;
  issuedQty: number;
  returnedQty?: number;
  actualAvgUnitPrice: number;
  client?: typeof estimationClient;
}): Promise<CostControlMeasurementRecord> {
  const returnedQty = Math.max(0, Number(params.returnedQty ?? 0));
  const issuedQty = Math.max(0, Number(params.issuedQty));
  const netActualQty = Math.max(0, roundTo(issuedQty - returnedQty, 4));

  const variance = computeCostControlVariance({
    completedWorkQty: params.completedWorkQty,
    baselines: [
      {
        resourceKey: params.resourceKey,
        title_ar: params.titleAr,
        unit: params.unit,
        approvedQtyPerWorkUnit: params.approvedQtyPerWorkUnit,
        baseUnitPriceSar: params.baseUnitPriceSar,
      },
    ],
    actuals: [
      {
        resourceKey: params.resourceKey,
        actualQtyConsumed: netActualQty,
        actualAvgUnitPriceSar: params.actualAvgUnitPrice,
      },
    ],
  });

  const rec: CostControlMeasurementRecord = {
    id: crypto.randomUUID(),
    project_id: params.projectId,
    boq_item_id: params.boqItemId,
    resource_key: params.resourceKey,
    cost_code: params.costCode ?? null,
    period_label: params.periodLabel,
    measurement_date: params.measurementDate,
    completed_work_qty: params.completedWorkQty,
    issued_qty: issuedQty,
    returned_qty: returnedQty,
    actual_qty_consumed: netActualQty,
    actual_avg_unit_price: params.actualAvgUnitPrice,
    allowed_cost_sar: variance.allowedCostTotalSar,
    consumption_variance_sar: variance.consumptionVarianceTotalSar,
    price_variance_sar: variance.priceVarianceTotalSar,
    net_variance_sar: variance.netVarianceTotalSar,
  };

  writeLocalMeasurement(rec);

  const db = params.client ?? estimationClient;
  try {
    const { data: u } = await db.auth.getUser();
    const userId = u.user?.id;
    if (userId) {
      await (db as any).from("cost_control_measurements").insert({
        id: rec.id,
        project_id: rec.project_id,
        boq_item_id: rec.boq_item_id,
        resource_key: rec.resource_key,
        period_label: rec.period_label,
        measurement_date: rec.measurement_date,
        completed_work_qty: rec.completed_work_qty,
        actual_qty_consumed: rec.actual_qty_consumed,
        actual_avg_unit_price: rec.actual_avg_unit_price,
        consumption_variance_sar: rec.consumption_variance_sar,
        price_variance_sar: rec.price_variance_sar,
        created_by: userId,
      });
    }
  } catch {
    // local mirror already persisted
  }

  return rec;
}

export async function listCostControlMeasurements(
  boqItemId: string,
  client: typeof estimationClient = estimationClient,
): Promise<CostControlMeasurementRecord[]> {
  const local = readLocalMeasurements(boqItemId);
  try {
    const { data, error } = await (client as any)
      .from("cost_control_measurements")
      .select("*")
      .eq("boq_item_id", boqItemId)
      .order("measurement_date", { ascending: false });
    if (!error && Array.isArray(data) && data.length > 0) {
      const dbRows: CostControlMeasurementRecord[] = data.map((r: any) => ({
        id: String(r.id),
        project_id: String(r.project_id),
        boq_item_id: String(r.boq_item_id),
        resource_key: String(r.resource_key),
        cost_code: r.cost_code ?? null,
        period_label: String(r.period_label ?? ""),
        measurement_date: String(r.measurement_date ?? ""),
        completed_work_qty: Number(r.completed_work_qty ?? 0),
        issued_qty: Number(r.actual_qty_consumed ?? 0),
        returned_qty: 0,
        actual_qty_consumed: Number(r.actual_qty_consumed ?? 0),
        actual_avg_unit_price: Number(r.actual_avg_unit_price ?? 0),
        allowed_cost_sar: 0,
        consumption_variance_sar: Number(r.consumption_variance_sar ?? 0),
        price_variance_sar: Number(r.price_variance_sar ?? 0),
        net_variance_sar: Number(r.consumption_variance_sar ?? 0) + Number(r.price_variance_sar ?? 0),
      }));
      return dbRows;
    }
  } catch {
    // fallback to local
  }
  return local;
}
