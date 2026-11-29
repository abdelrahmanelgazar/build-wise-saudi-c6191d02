/**
 * BOQ Template Matching Persistence, Recall Copy & Batch Rollback Service
 * Implements TENDER_PRICING_MVP_EXECUTION_PLAN_V1.md (§2 line 16 & §6 lines 49-55):
 * - Persists matching candidates, reasons, and conflicts in `boq_matching_decisions`
 * - Copies approved template resources (waste, direct cost, unit, template version) into draft `price_analysis_items`
 * - Prevents duplicate resources on re-import or retry and protects existing manual edits
 * - Supports safe batch rollback (`recall_batch_id`) while preserving post-recall manual edits
 */

import { estimationClient } from "@/lib/estimation-client";
import { getAllBreakdownTemplates, type BreakdownTemplate } from "@/lib/breakdown-library";
import { syncBoqItemBreakdownFromPa } from "@/lib/pa-sync";
import type { BoqItemMatchResult, BoqMatchCandidate } from "@/lib/boq-matching-engine";
import type { Database } from "@/integrations/supabase/types";

type Json = Database["public"]["Tables"]["boq_matching_decisions"]["Row"]["candidates"];

export interface RecallApplicationTarget {
  boqItemId: string;
  templateCode: string;
  templateVersion?: number;
  uomConversionFactor?: number;
  candidates?: BoqMatchCandidate[];
  matchReasons?: string[];
  conflictFlags?: string[];
}

export interface RecallBatchSummary {
  recallBatchId: string;
  appliedCount: number;
  skippedManualOrExistingCount: number;
  insertedRowsCount: number;
}

export interface RollbackBatchSummary {
  recallBatchId: string;
  deletedRowsCount: number;
  preservedModifiedRowsCount: number;
  resyncedBoqItemsCount: number;
}

export async function persistBoqMatchingDecisions(params: {
  projectId: string;
  boqExcelVersionId?: string | null;
  userId: string;
  results: BoqItemMatchResult[];
}): Promise<number> {
  if (params.results.length === 0) return 0;
  const rows = params.results.map((r) => ({
    project_id: params.projectId,
    boq_item_id: r.boqItemId,
    boq_excel_version_id: params.boqExcelVersionId ?? null,
    selected_template_code: r.selectedCandidate?.templateCode ?? null,
    selected_template_version: r.selectedCandidate ? 1 : null,
    candidates: r.topCandidates as unknown as Json,
    match_reasons: (r.selectedCandidate?.reasons ?? [r.summaryReason]) as unknown as Json,
    conflict_flags: (r.selectedCandidate?.conflicts ?? []) as unknown as Json,
    decision_status:
      r.decisionStatus === "auto_recalled_ready"
        ? "auto_recalled"
        : r.decisionStatus,
    applied_by: params.userId,
    applied_at: new Date().toISOString(),
  }));

  try {
    const { data, error } = await estimationClient
      .from("boq_matching_decisions")
      .insert(rows)
      .select("id");
    if (error) return 0;
    return data?.length ?? rows.length;
  } catch {
    return 0;
  }
}

export async function applyTemplateRecallBatch(params: {
  projectId: string;
  userId: string;
  targets: RecallApplicationTarget[];
  templates?: BreakdownTemplate[];
  recallBatchId?: string;
}): Promise<RecallBatchSummary> {
  const recallBatchId = params.recallBatchId ?? crypto.randomUUID();
  const templates = params.templates ?? getAllBreakdownTemplates();
  const templateByCode = new Map(templates.map((t) => [t.code, t]));

  let appliedCount = 0;
  let skippedCount = 0;
  let insertedRowsCount = 0;

  for (const target of params.targets) {
    const tpl = templateByCode.get(target.templateCode);
    if (!tpl || tpl.items.length === 0) {
      skippedCount++;
      continue;
    }

    // Check existing PA rows or manual price override -> protect manual analyses & avoid duplicates on re-import
    const [{ data: existingPa }, { data: boqRow }] = await Promise.all([
      estimationClient
        .from("price_analysis_items")
        .select("id, recall_batch_id")
        .eq("boq_item_id", target.boqItemId),
      estimationClient
        .from("boq_items")
        .select("manual_unit_price, rate_source")
        .eq("id", target.boqItemId)
        .maybeSingle(),
    ]);

    const hasManualPrice = Number((boqRow as { manual_unit_price?: number | null } | null)?.manual_unit_price ?? 0) > 0;
    const isManualSource = (boqRow as { rate_source?: string | null } | null)?.rate_source === "manual";
    const alreadyHasAnalysis = (existingPa?.length ?? 0) > 0;

    if (hasManualPrice || isManualSource || alreadyHasAnalysis) {
      skippedCount++;
      continue;
    }

    const factor = target.uomConversionFactor && target.uomConversionFactor > 0 ? target.uomConversionFactor : 1;
    const rowsToInsert = tpl.items.map((item, idx) => ({
      boq_item_id: target.boqItemId,
      project_id: params.projectId,
      user_id: params.userId,
      resource_type: item.resource_type,
      material_category: item.material_category ?? (item.resource_type === "material" ? "primary" : null),
      description_ar: item.description_ar,
      description_en: item.description_en || null,
      unit: item.unit,
      quantity: Number((item.quantity * factor).toFixed(6)),
      waste_pct: Number(item.waste_pct ?? 0),
      unit_price: Number(item.unit_price ?? 0),
      sort_order: idx + 1,
      recall_batch_id: recallBatchId,
      source_template_code: tpl.code,
      source_template_version: target.templateVersion ?? 1,
      manually_modified_after_recall: false,
      line_note: `مستدعى من النموذج ${tpl.code}`,
    }));

    const { error: insErr } = await estimationClient
      .from("price_analysis_items")
      .insert(rowsToInsert);
    if (insErr) throw insErr;

    await syncBoqItemBreakdownFromPa(target.boqItemId);

    try {
      await estimationClient.from("boq_matching_decisions").insert({
        project_id: params.projectId,
        boq_item_id: target.boqItemId,
        selected_template_code: tpl.code,
        selected_template_version: target.templateVersion ?? 1,
        candidates: (target.candidates ?? []) as unknown as Json,
        match_reasons: (target.matchReasons ?? [`تطبيق النموذج ${tpl.code}`]) as unknown as Json,
        conflict_flags: (target.conflictFlags ?? []) as unknown as Json,
        decision_status: "manual_selected",
        recall_batch_id: recallBatchId,
        applied_by: params.userId,
        applied_at: new Date().toISOString(),
      });
    } catch {
      // Non-blocking audit record in local store
    }

    appliedCount++;
    insertedRowsCount += rowsToInsert.length;
  }

  return {
    recallBatchId,
    appliedCount,
    skippedManualOrExistingCount: skippedCount,
    insertedRowsCount,
  };
}

export async function rollbackTemplateRecallBatch(params: {
  projectId: string;
  recallBatchId: string;
}): Promise<RollbackBatchSummary> {
  const { data: batchRows, error } = await estimationClient
    .from("price_analysis_items")
    .select("id, boq_item_id, manually_modified_after_recall")
    .eq("recall_batch_id", params.recallBatchId);

  if (error) throw error;
  const rows = (batchRows as Array<{ id: string; boq_item_id: string; manually_modified_after_recall?: boolean }>) ?? [];

  const untouched = rows.filter((r) => !r.manually_modified_after_recall);
  const modified = rows.filter((r) => Boolean(r.manually_modified_after_recall));

  const untouchedIds = untouched.map((r) => r.id);
  const affectedBoqIds = Array.from(new Set(untouched.map((r) => r.boq_item_id)));

  if (untouchedIds.length > 0) {
    for (const rowId of untouchedIds) {
      const { error: delErr } = await estimationClient
        .from("price_analysis_items")
        .delete()
        .eq("id", rowId);
      if (delErr) throw delErr;
    }
  }

  for (const boqId of affectedBoqIds) {
    await syncBoqItemBreakdownFromPa(boqId);
  }

  try {
    await estimationClient
      .from("boq_matching_decisions")
      .update({ rolled_back_at: new Date().toISOString() })
      .eq("recall_batch_id", params.recallBatchId);
  } catch {
    // ignore if local store
  }

  return {
    recallBatchId: params.recallBatchId,
    deletedRowsCount: untouchedIds.length,
    preservedModifiedRowsCount: modified.length,
    resyncedBoqItemsCount: affectedBoqIds.length,
  };
}
