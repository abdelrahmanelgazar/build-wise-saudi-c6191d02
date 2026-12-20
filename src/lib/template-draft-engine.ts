import {
  computeDirectUnitCost,
  roundTo,
  type ResourceCostInput,
} from "./estimation-calc";
import {
  assertDirectCostTemplatePayload,
  getAllBreakdownTemplates,
  saveCustomTemplate,
  type BreakdownResourceItem,
  type BreakdownResourceType,
  type BreakdownTemplate,
} from "./breakdown-library";
import { previewUomConversion } from "./uom-registry";
import { readWorkspaceSetting, writeWorkspaceSetting } from "./workspace-settings";
import type { RowFormulaMap } from "./formula-engine";

export interface TemplateResourcePriceSource {
  sourceKind: "quote" | "library" | "manual" | "missing";
  quoteId?: string | null;
  quoteItemId?: string | null;
  supplierName?: string | null;
  priceDate?: string | null;
}

export interface TemplateResourceDraftLine {
  resourceLineId: string;
  sortOrder: number;
  resource_type: BreakdownResourceType;
  material_category: "primary" | "accessory";
  sub_category?: "primary" | "accessory" | "consumable";
  description_ar: string;
  description_en: string;
  unit: string;
  quantity: number;
  unit_price: number | null;
  waste_pct: number;
  is_waste_inclusive: boolean;
  reuse_cycles: number;
  productivity: number | null;
  formula?: string | null;
  formulas?: RowFormulaMap | undefined;
  scope_tag?: string | undefined;
  notes?: string | undefined;
  priceSource: TemplateResourcePriceSource;
  legacyExtra?: Record<string, unknown>;
}

export interface TemplateDraftRecord {
  draftId: string;
  templateId: string;
  baseTemplateId: string | null;
  baseVersionNo: number;
  code: string;
  division: string;
  title_ar: string;
  title_en: string;
  description_ar: string;
  description_en: string;
  unit: string;
  workFamily?: string;
  execution_method?: string;
  included_scopes: string[];
  excluded_scopes: string[];
  mode: "edit" | "duplicate" | "new";
  status: "draft" | "approved";
  revision: number;
  lastOperationId?: string | null;
  updatedBy: string;
  updatedAt: string;
  baselineLines: TemplateResourceDraftLine[];
  lines: TemplateResourceDraftLine[];
  uomChangedNeedsReview?: boolean;
}

export interface TemplateCostSummary {
  directUnitCost: number;
  primaryMaterialCost: number;
  accessoryMaterialCost: number;
  materialTotalCost: number;
  laborCost: number;
  equipmentCost: number;
  subcontractorCost: number;
  qualityControlCost: number;
  missingPriceCount: number;
  trialQuantity: number;
  trialTotalCost: number;
}

export interface TemplateLineDiff {
  resourceLineId: string;
  changeKind: "added" | "removed" | "modified" | "unchanged";
  descriptionAr: string;
  oldCost: number;
  newCost: number;
  deltaCost: number;
  changedFields: string[];
}

export interface TemplateDiffSummary {
  baselineDirectCost: number;
  currentDirectCost: number;
  deltaSar: number;
  deltaPct: number | null;
  lines: TemplateLineDiff[];
}

const DRAFTS_STORAGE_KEY = "taqdiri:template_editor:drafts_v1";
const RECEIPTS_STORAGE_KEY = "taqdiri:template_editor:receipts_v1";

function makeLineId(prefix = "rline"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function toDraftLine(item: BreakdownResourceItem, index: number, cloneIds: boolean): TemplateResourceDraftLine {
  const matCat: "primary" | "accessory" = item.material_category === "accessory" ? "accessory" : "primary";
  const rawPrice = item.unit_price;
  const priceNum = rawPrice === null || rawPrice === undefined ? null : Number(rawPrice);
  const anyItem = item as unknown as Record<string, unknown>;
  const {
    id: _id,
    resource_type: _rt,
    material_category: _mc,
    description_ar: _da,
    description_en: _de,
    unit: _u,
    quantity: _q,
    waste_pct: _w,
    unit_price: _up,
    scope_tag: _st,
    notes: _n,
    ...rest
  } = anyItem;

  return {
    resourceLineId: cloneIds ? makeLineId("rline") : item.id || makeLineId("rline"),
    sortOrder: index + 1,
    resource_type: item.resource_type,
    material_category: matCat,
    sub_category: matCat,
    description_ar: item.description_ar ?? "",
    description_en: item.description_en ?? "",
    unit: item.unit ?? "وحدة",
    quantity: Number(item.quantity ?? 0),
    unit_price: priceNum !== null && Number.isFinite(priceNum) ? priceNum : null,
    waste_pct: Number(item.waste_pct ?? 0),
    is_waste_inclusive: Boolean(anyItem["is_waste_inclusive"]),
    reuse_cycles: Math.max(1, Number(anyItem["reuse_cycles"] ?? 1) || 1),
    productivity: anyItem["productivity"] != null ? Number(anyItem["productivity"]) : null,
    formula: typeof anyItem["formula"] === "string" ? anyItem["formula"] : null,
    ...(anyItem["formulas"] && typeof anyItem["formulas"] === "object"
      ? { formulas: anyItem["formulas"] as RowFormulaMap }
      : {}),
    scope_tag: item.scope_tag,
    notes: item.notes,
    priceSource: {
      sourceKind: priceNum === null ? "missing" : "library",
      quoteId: typeof anyItem["quote_id"] === "string" ? anyItem["quote_id"] : null,
      quoteItemId: typeof anyItem["quote_item_id"] === "string" ? anyItem["quote_item_id"] : null,
      supplierName: typeof anyItem["supplier_name"] === "string" ? anyItem["supplier_name"] : null,
      priceDate: typeof anyItem["price_date"] === "string" ? anyItem["price_date"] : null,
    },
    ...(Object.keys(rest).length > 0 ? { legacyExtra: rest } : {}),
  };
}

/**
 * Converts a library template (or empty state for `"new"`) into a unified draft record.
 * Never mutates the source template or touches project BOQ tables.
 */
export function convertTemplateToDraft(params: {
  template: BreakdownTemplate | null;
  mode: "edit" | "duplicate" | "new";
  updatedBy?: string;
}): TemplateDraftRecord {
  const now = new Date().toISOString();
  const isNew = params.mode === "new" || !params.template;
  const isDup = params.mode === "duplicate" && Boolean(params.template);
  const src = params.template;

  const lines = isNew
    ? []
    : (src!.items ?? []).map((it, idx) => toDraftLine(it, idx, isDup));

  const templateId = isNew
    ? makeLineId("tmpl-custom")
    : isDup
      ? makeLineId("tmpl-copy")
      : src!.id;

  return {
    draftId: makeLineId("draft"),
    templateId,
    baseTemplateId: src?.id ?? null,
    baseVersionNo: src?.version_no ?? 1,
    code: isNew ? "NEW-001" : isDup ? `${src!.code}-COPY` : src!.code,
    division: src?.division ?? "Div. 03 - Concrete Works",
    title_ar: isNew ? "نموذج تحليل جديد" : isDup ? `${src!.title_ar} (نسخة)` : src!.title_ar,
    title_en: isNew ? "New Rate Analysis Template" : isDup ? `${src!.title_en} (Copy)` : src!.title_en,
    description_ar: src?.description_ar ?? "",
    description_en: src?.description_en ?? "",
    unit: src?.unit ?? "م²",
    execution_method: src?.execution_method ?? "",
    included_scopes: [...(src?.included_scopes ?? [])],
    excluded_scopes: [...(src?.excluded_scopes ?? [])],
    mode: params.mode,
    status: "draft",
    revision: 1,
    updatedBy: params.updatedBy ?? "estimator",
    updatedAt: now,
    baselineLines: lines.map((l) => ({ ...l, priceSource: { ...l.priceSource } })),
    lines,
  };
}

function toCalcInputs(lines: TemplateResourceDraftLine[]): {
  inputs: ResourceCostInput[];
  missingPriceCount: number;
} {
  let missingPriceCount = 0;
  const inputs: ResourceCostInput[] = lines.map((line) => {
    if (line.unit_price === null || line.unit_price === undefined || Number.isNaN(line.unit_price)) {
      missingPriceCount++;
    }
    return {
      resource_type: line.resource_type,
      material_category: line.material_category,
      quantity: Number(line.quantity) || 0,
      unit_price: line.unit_price === null || line.unit_price === undefined ? 0 : Number(line.unit_price),
      waste_pct: Number(line.waste_pct ?? 0),
      is_waste_inclusive: Boolean(line.is_waste_inclusive),
      reuse_cycles: Math.max(1, Number(line.reuse_cycles ?? 1) || 1),
      ...(line.productivity != null && line.productivity > 0 ? { productivity: line.productivity } : {}),
    };
  });
  return { inputs, missingPriceCount };
}

/** Computes a single resource line's direct cost contribution using the canonical engine. */
export function computeSingleDraftLineCost(line: TemplateResourceDraftLine): number {
  const { inputs } = toCalcInputs([line]);
  return computeDirectUnitCost(inputs).directUnitCost;
}

/**
 * Computes direct unit cost, category breakdown (including inclusive vs exclusive waste split),
 * and trial-quantity total without altering saved unit rates.
 */
export function computeTemplateDraftCosts(
  lines: TemplateResourceDraftLine[],
  trialQuantity = 1,
): TemplateCostSummary {
  const { inputs, missingPriceCount } = toCalcInputs(lines);
  const direct = computeDirectUnitCost(inputs);
  const safeQty = Math.max(0, Number(trialQuantity) || 0);

  return {
    directUnitCost: direct.directUnitCost,
    primaryMaterialCost: direct.primaryMaterialCost,
    accessoryMaterialCost: direct.accessoryMaterialCost,
    materialTotalCost: direct.materialCost,
    laborCost: direct.laborCost,
    equipmentCost: direct.equipmentCost,
    subcontractorCost: direct.subcontractorCost,
    qualityControlCost: direct.qualityControlCost,
    missingPriceCount,
    trialQuantity: safeQty,
    trialTotalCost: roundTo(direct.directUnitCost * safeQty, 2),
  };
}

/** Compares baseline and current draft lines by stable `resourceLineId`. */
export function diffTemplateDrafts(
  baselineLines: TemplateResourceDraftLine[],
  currentLines: TemplateResourceDraftLine[],
): TemplateDiffSummary {
  const baseCost = computeTemplateDraftCosts(baselineLines).directUnitCost;
  const curCost = computeTemplateDraftCosts(currentLines).directUnitCost;
  const baseMap = new Map(baselineLines.map((l) => [l.resourceLineId, l]));
  const curMap = new Map(currentLines.map((l) => [l.resourceLineId, l]));
  const diffs: TemplateLineDiff[] = [];

  for (const cur of currentLines) {
    const prev = baseMap.get(cur.resourceLineId);
    const newCost = computeSingleDraftLineCost(cur);
    if (!prev) {
      diffs.push({
        resourceLineId: cur.resourceLineId,
        changeKind: "added",
        descriptionAr: cur.description_ar,
        oldCost: 0,
        newCost,
        deltaCost: newCost,
        changedFields: ["added"],
      });
      continue;
    }
    const oldCost = computeSingleDraftLineCost(prev);
    const changedFields: string[] = [];
    if (prev.unit_price !== cur.unit_price) changedFields.push("unit_price");
    if (prev.quantity !== cur.quantity) changedFields.push("quantity");
    if (prev.waste_pct !== cur.waste_pct || prev.is_waste_inclusive !== cur.is_waste_inclusive) {
      changedFields.push("waste");
    }
    if (prev.reuse_cycles !== cur.reuse_cycles) changedFields.push("reuse_cycles");
    if (prev.material_category !== cur.material_category || prev.resource_type !== cur.resource_type) {
      changedFields.push("category");
    }
    if (prev.priceSource.supplierName !== cur.priceSource.supplierName) changedFields.push("price_source");
    if (prev.description_ar !== cur.description_ar) changedFields.push("description");

    diffs.push({
      resourceLineId: cur.resourceLineId,
      changeKind: changedFields.length > 0 ? "modified" : "unchanged",
      descriptionAr: cur.description_ar,
      oldCost,
      newCost,
      deltaCost: roundTo(newCost - oldCost, 2),
      changedFields,
    });
  }

  for (const prev of baselineLines) {
    if (!curMap.has(prev.resourceLineId)) {
      const oldCost = computeSingleDraftLineCost(prev);
      diffs.push({
        resourceLineId: prev.resourceLineId,
        changeKind: "removed",
        descriptionAr: prev.description_ar,
        oldCost,
        newCost: 0,
        deltaCost: roundTo(-oldCost, 2),
        changedFields: ["removed"],
      });
    }
  }

  const deltaSar = roundTo(curCost - baseCost, 2);
  const deltaPct = baseCost > 0 ? roundTo((deltaSar / baseCost) * 100, 2) : null;

  return {
    baselineDirectCost: baseCost,
    currentDirectCost: curCost,
    deltaSar,
    deltaPct,
    lines: diffs,
  };
}

/** Checks circular references, UOM compatibility, and duplicates before merging a sub-assembly. */
export function mergeSubAssemblyIntoDraft(params: {
  currentTemplateId: string;
  targetUnit: string;
  currentLines: TemplateResourceDraftLine[];
  sourceTemplate: BreakdownTemplate;
  visitedTemplateIds?: Set<string>;
}): {
  ok: boolean;
  error?: string;
  warnings: string[];
  mergedLines: TemplateResourceDraftLine[];
  skippedDuplicates: number;
} {
  const visited = params.visitedTemplateIds ?? new Set([params.currentTemplateId]);
  if (visited.has(params.sourceTemplate.id)) {
    return {
      ok: false,
      error: `مرجع دائري مرفوض: النموذج (${params.sourceTemplate.code}) مستخدم بالفعل في سلسلة الاستدعاء.`,
      warnings: [],
      mergedLines: params.currentLines,
      skippedDuplicates: 0,
    };
  }

  const warnings: string[] = [];
  const uomCheck = previewUomConversion({
    fromUom: params.sourceTemplate.unit,
    toUom: params.targetUnit,
    quantity: 1,
    unitPrice: 1,
  });
  if (!uomCheck.compatible) {
    warnings.push(`تنبيه اختلاف الوحدة (${params.sourceTemplate.unit} مقابل ${params.targetUnit}) — راجع الكميات.`);
  }

  const existingDescSet = new Set(
    params.currentLines.map((l) => `${l.resource_type}::${l.description_ar.trim().toLowerCase()}`),
  );
  const appended: TemplateResourceDraftLine[] = [];
  let skippedDuplicates = 0;

  params.sourceTemplate.items.forEach((it, idx) => {
    const key = `${it.resource_type}::${(it.description_ar ?? "").trim().toLowerCase()}`;
    if (existingDescSet.has(key)) {
      skippedDuplicates++;
      return;
    }
    existingDescSet.add(key);
    appended.push(toDraftLine(it, params.currentLines.length + idx, true));
  });

  return {
    ok: true,
    warnings,
    mergedLines: [...params.currentLines, ...appended],
    skippedDuplicates,
  };
}

function readDraftStore(): Record<string, TemplateDraftRecord> {
  try {
    const raw = readWorkspaceSetting(DRAFTS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, TemplateDraftRecord>) : {};
  } catch {
    return {};
  }
}

function readReceiptStore(): Record<string, TemplateDraftRecord> {
  try {
    const raw = readWorkspaceSetting(RECEIPTS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, TemplateDraftRecord>) : {};
  } catch {
    return {};
  }
}

export function loadSavedTemplateDraft(
  templateId: string,
  authorizedUser?: string,
): TemplateDraftRecord | null {
  const store = readDraftStore();
  const draft = store[templateId] ?? null;
  if (!draft) return null;
  if (authorizedUser && draft.updatedBy !== authorizedUser && draft.status === "draft") {
    throw new Error("ACCESS_DENIED: لا تملك صلاحية فتح مسودة تخص مستخدماً أو شركة أخرى.");
  }
  return draft;
}

function computeCanonicalPayloadHash(draft: TemplateDraftRecord, approve: boolean): string {
  const canonical = JSON.stringify({
    templateId: draft.templateId,
    code: draft.code.trim(),
    unit: draft.unit.trim(),
    title_ar: draft.title_ar.trim(),
    approve,
    lines: draft.lines.map((l) => ({
      id: l.resourceLineId,
      t: l.resource_type,
      q: l.quantity,
      p: l.unit_price,
      w: l.waste_pct,
      wi: l.is_waste_inclusive,
      rc: l.reuse_cycles,
    })),
  });
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `p2-${hash.toString(16).padStart(8, "0")}-${canonical.length}`;
}

export async function loadSavedTemplateDraftAsync(
  templateId: string,
  authorizedUser?: string,
): Promise<TemplateDraftRecord | null> {
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData?.session?.user?.id;
    if (userId) {
      const { data } = await supabase
        .from("template_drafts")
        .select("payload")
        .eq("template_id", templateId)
        .maybeSingle();
      if (data?.payload) {
        return data.payload as unknown as TemplateDraftRecord;
      }
    }
  } catch {
    // Fall back to isolated local draft store when unauthenticated / offline test mode
  }
  return loadSavedTemplateDraft(templateId, authorizedUser);
}

/**
 * Idempotent, revision-checked draft save & optional approval into the direct-cost library.
 * Uses PostgreSQL RPC `save_template_draft_atomic` when authenticated, and rejects selling/markup payloads.
 */
export async function saveTemplateDraftAtomic(params: {
  draft: TemplateDraftRecord;
  expectedRevision: number;
  operationId: string;
  approve?: boolean;
  rawPayloadCheck?: Record<string, unknown>;
  workspaceId?: string;
}): Promise<{
  savedDraft: TemplateDraftRecord;
  idempotentReplay: boolean;
}> {
  if (params.rawPayloadCheck) {
    assertDirectCostTemplatePayload({ ...params.rawPayloadCheck, strictDirectCostOnly: true });
  }

  const payloadHash = computeCanonicalPayloadHash(params.draft, Boolean(params.approve));

  // Server-authoritative PostgreSQL RPC path when an authenticated Supabase session is active
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData?.session?.user?.id;
    if (userId) {
      const targetWorkspaceId = params.workspaceId || userId;
      const { data: rpcData, error: rpcErr } = await supabase.rpc("save_template_draft_atomic", {
        p_workspace_id: targetWorkspaceId,
        p_template_id: params.draft.templateId,
        p_base_template_id: params.draft.baseTemplateId,
        p_base_version_no: params.draft.baseVersionNo,
        p_expected_revision: params.expectedRevision,
        p_operation_id: params.operationId,
        p_payload_hash: payloadHash,
        p_approve: Boolean(params.approve),
        p_payload: params.draft as unknown as Record<string, never>,
      });
      if (rpcErr) {
        throw new Error(rpcErr.message);
      }
      const parsed = (rpcData ?? {}) as { idempotent_replay?: boolean; saved_draft?: TemplateDraftRecord };
      if (parsed.saved_draft) {
        if (params.approve) {
          await saveCustomTemplate({
            id: parsed.saved_draft.templateId,
            code: parsed.saved_draft.code.trim(),
            division: parsed.saved_draft.division,
            title_ar: parsed.saved_draft.title_ar.trim(),
            title_en: parsed.saved_draft.title_en.trim() || parsed.saved_draft.title_ar.trim(),
            description_ar: parsed.saved_draft.description_ar,
            description_en: parsed.saved_draft.description_en,
            unit: parsed.saved_draft.unit.trim(),
            basis: "direct_cost",
            ...(parsed.saved_draft.execution_method ? { execution_method: parsed.saved_draft.execution_method } : {}),
            included_scopes: parsed.saved_draft.included_scopes,
            excluded_scopes: parsed.saved_draft.excluded_scopes,
            version_no: parsed.saved_draft.baseVersionNo,
            recommended_indirect_pct: 0,
            recommended_overhead_pct: 0,
            recommended_profit_pct: 0,
            recommended_risk_pct: 0,
            items: parsed.saved_draft.lines.map((l) => ({
              ...(l.legacyExtra ?? {}),
              id: l.resourceLineId,
              resource_type: l.resource_type,
              material_category: l.material_category,
              description_ar: l.description_ar,
              description_en: l.description_en,
              unit: l.unit,
              quantity: l.quantity,
              unit_price: l.unit_price ?? 0,
              waste_pct: l.waste_pct,
              is_waste_inclusive: l.is_waste_inclusive,
              reuse_cycles: l.reuse_cycles,
              ...(l.productivity != null ? { productivity: l.productivity } : {}),
              ...(l.scope_tag ? { scope_tag: l.scope_tag } : {}),
              ...(l.notes ? { notes: l.notes } : {}),
            })) as BreakdownResourceItem[],
          });
        }
        return {
          savedDraft: parsed.saved_draft,
          idempotentReplay: Boolean(parsed.idempotent_replay),
        };
      }
    }
  } catch (err: any) {
    const msg = String(err?.message ?? "");
    if (
      msg.includes("CONCURRENT_EDIT_CONFLICT") ||
      msg.includes("IDEMPOTENCY_PAYLOAD_MISMATCH") ||
      msg.includes("OPERATIONAL_GATE_PAUSED") ||
      msg.includes("Forbidden") ||
      msg.includes("Unauthorized")
    ) {
      throw err;
    }
  }

  const receipts = readReceiptStore();
  if (receipts[params.operationId]) {
    return { savedDraft: receipts[params.operationId]!, idempotentReplay: true };
  }

  const store = readDraftStore();
  const existing = store[params.draft.templateId];
  if (existing && existing.revision !== params.expectedRevision) {
    throw new Error(
      `CONCURRENT_EDIT_CONFLICT: تم تعديل النموذج في جلسة أخرى (الإصدار ${existing.revision} مقابل ${params.expectedRevision}).`,
    );
  }

  const nextStatus: TemplateDraftRecord["status"] = params.approve ? "approved" : "draft";
  const nextVersion = params.approve ? params.draft.baseVersionNo + 1 : params.draft.baseVersionNo;
  const savedDraft: TemplateDraftRecord = {
    ...params.draft,
    status: nextStatus,
    baseVersionNo: nextVersion,
    revision: (existing?.revision ?? params.expectedRevision) + 1,
    lastOperationId: params.operationId,
    updatedAt: new Date().toISOString(),
  };

  store[savedDraft.templateId] = savedDraft;
  receipts[params.operationId] = savedDraft;
  await writeWorkspaceSetting(DRAFTS_STORAGE_KEY, JSON.stringify(store));
  await writeWorkspaceSetting(RECEIPTS_STORAGE_KEY, JSON.stringify(receipts));

  if (params.approve) {
    const libraryTemplate: BreakdownTemplate = {
      id: savedDraft.templateId,
      code: savedDraft.code.trim(),
      division: savedDraft.division,
      title_ar: savedDraft.title_ar.trim(),
      title_en: savedDraft.title_en.trim() || savedDraft.title_ar.trim(),
      description_ar: savedDraft.description_ar,
      description_en: savedDraft.description_en,
      unit: savedDraft.unit.trim(),
      basis: "direct_cost",
      ...(savedDraft.execution_method ? { execution_method: savedDraft.execution_method } : {}),
      included_scopes: savedDraft.included_scopes,
      excluded_scopes: savedDraft.excluded_scopes,
      version_no: savedDraft.baseVersionNo,
      recommended_indirect_pct: 0,
      recommended_overhead_pct: 0,
      recommended_profit_pct: 0,
      recommended_risk_pct: 0,
      items: savedDraft.lines.map((l) => ({
        ...(l.legacyExtra ?? {}),
        id: l.resourceLineId,
        resource_type: l.resource_type,
        material_category: l.material_category,
        description_ar: l.description_ar,
        description_en: l.description_en,
        unit: l.unit,
        quantity: l.quantity,
        unit_price: l.unit_price ?? 0,
        waste_pct: l.waste_pct,
        is_waste_inclusive: l.is_waste_inclusive,
        reuse_cycles: l.reuse_cycles,
        ...(l.productivity != null ? { productivity: l.productivity } : {}),
        ...(l.scope_tag ? { scope_tag: l.scope_tag } : {}),
        ...(l.notes ? { notes: l.notes } : {}),
      })) as BreakdownResourceItem[],
    };
    await saveCustomTemplate(libraryTemplate);
  }

  return { savedDraft, idempotentReplay: false };
}

export function resolveTemplateById(templateId: string): BreakdownTemplate | null {
  if (templateId === "new") return null;
  return getAllBreakdownTemplates().find((t) => t.id === templateId) ?? null;
}
