/**
 * Permission-scoped cross-item resolver for `ITEM(item_code_or_id, field)` references.
 * Enforces workspace/project boundaries and detects cross-item cycles before evaluation.
 */

import {
  detectFormulaCycle,
  evaluateUnifiedFormula,
  type FormulaEvalResult,
} from "./formula-engine";

export interface CrossItemSnapshot {
  id: string;
  item_code?: string | null;
  workspace_id: string;
  project_id: string;
  quantity?: number | null;
  unit_price?: number | null;
  material_cost?: number | null;
  labor_cost?: number | null;
  equipment_cost?: number | null;
  total_cost?: number | null;
  waste_pct?: number | null;
  reuse_cycles?: number | null;
  productivity?: number | null;
}

const ALLOWED_CROSS_ITEM_FIELDS = new Set<string>([
  "quantity",
  "unit_price",
  "material_cost",
  "labor_cost",
  "equipment_cost",
  "total_cost",
  "waste_pct",
  "reuse_cycles",
  "productivity",
]);

export function createScopedCrossItemResolver(params: {
  workspaceId: string;
  projectId: string;
  items: CrossItemSnapshot[];
}): (itemKey: string, field: string) => number {
  const byKey = new Map<string, CrossItemSnapshot>();
  for (const item of params.items) {
    // Enforce strict tenant + project isolation boundary
    if (item.workspace_id !== params.workspaceId || item.project_id !== params.projectId) {
      continue;
    }
    byKey.set(item.id.toLowerCase(), item);
    if (item.item_code) {
      byKey.set(item.item_code.trim().toLowerCase(), item);
    }
  }

  return (itemKey: string, field: string): number => {
    const cleanField = field.trim().toLowerCase();
    if (!ALLOWED_CROSS_ITEM_FIELDS.has(cleanField)) {
      throw new Error(`PERMISSION_DENIED: الحقل (${field}) غير مسموح بقراءته عبر البنود.`);
    }
    const target = byKey.get(itemKey.trim().toLowerCase());
    if (!target) {
      throw new Error(`PERMISSION_DENIED: البند (${itemKey}) غير موجود ضمن نطاق المشروع أو غير مصرح به.`);
    }
    const raw = (target as unknown as Record<string, unknown>)[cleanField];
    if (raw === null || raw === undefined) return 0;
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      throw new Error(`NON_NUMERIC_RESULT: قيمة الحقل (${field}) في البند (${itemKey}) غير رقمية.`);
    }
    return num;
  };
}

export function extractCrossItemDependencies(expression: string): string[] {
  const deps: string[] = [];
  const re = /ITEM\s*\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expression)) !== null) {
    deps.push(`ITEM:${m[1]!.trim().toUpperCase()}.${m[2]!.trim().toLowerCase()}`);
  }
  return deps;
}

export function evaluateWithCrossItemGraph(params: {
  sourceItemKey: string;
  sourceField: string;
  expression: string;
  workspaceId: string;
  projectId: string;
  items: CrossItemSnapshot[];
  existingDeps?: Record<string, string[]>;
  formulaParams?: Record<string, number>;
}): FormulaEvalResult {
  const nodeKey = `ITEM:${params.sourceItemKey.trim().toUpperCase()}.${params.sourceField.trim().toLowerCase()}`;
  const deps: Record<string, string[]> = { ...(params.existingDeps ?? {}) };
  deps[nodeKey] = extractCrossItemDependencies(params.expression);

  const cycle = detectFormulaCycle(deps);
  if (cycle) {
    return {
      ok: false,
      value: null,
      displayValue: null,
      errorCode: "CIRCULAR_DEPENDENCY",
      errorMessage: `CIRCULAR_DEPENDENCY: مرجع دائري عبر البنود (${cycle.join(" ← ")}).`,
      isFormula: true,
      refs: [],
    };
  }

  const resolveCrossItem = createScopedCrossItemResolver({
    workspaceId: params.workspaceId,
    projectId: params.projectId,
    items: params.items,
  });

  return evaluateUnifiedFormula(params.expression, {
    params: params.formulaParams,
    resolveCrossItem,
    visited: new Set([nodeKey]),
  });
}
