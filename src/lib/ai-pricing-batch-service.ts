/**
 * AI Chat Session Persistence & Resumable Pricing Batch Orchestrator
 * Implements AI_CHAT_BOQ_PRICING_ARCHITECTURE.md:
 * - Persists project-scoped chat sessions & messages with referenced_item_ids
 * - Generates Pricing Batch Previews using computeDirectUnitCost + computePricingPhase2
 * - Distinguishes `ready`, `missing_price` (never treated as 0), and `excluded_manual_or_submitted`
 * - Applies batches idempotently with per-item progress (`ai_pricing_batch_items`), resumable retry, and conflict checks
 * - Rolls back batches cleanly while preserving rows manually edited afterwards
 */

import { estimationClient } from "@/lib/estimation-client";
import { getAllBreakdownTemplates, type BreakdownTemplate } from "@/lib/breakdown-library";
import { matchBoqItemToTemplates } from "@/lib/boq-matching-engine";
import { syncBoqItemBreakdownFromPa } from "@/lib/pa-sync";
import { rollbackTemplateRecallBatch } from "@/lib/boq-recall-service";
import {
  computeDirectUnitCost,
  computePricingPhase2,
  type MarkupSettings,
} from "@/lib/estimation-calc";
import type { FullBoqRowInput, InspectedSupplierQuoteOffer } from "@/lib/ai-chat-tools";
import type { Database } from "@/integrations/supabase/types";

type Json = Database["public"]["Tables"]["ai_chat_messages"]["Row"]["referenced_item_ids"];

export interface PreviewBatchItemDetail {
  id: string;
  boqItemId: string;
  itemNo: string;
  descriptionAr: string;
  unit: string;
  quantity: number;
  templateCode: string | null;
  templateTitle: string | null;
  status: "ready" | "missing_price" | "excluded_manual_or_submitted";
  directUnitCost: number;
  sellingUnitRate: number;
  lineTotalSelling: number;
  baseOfferPrice?: number | null;
  conditionalPumpingFee?: number;
  includePumping?: boolean;
  priceSources: Array<{ label: string; rate: number; sourceKind: string; date?: string | null }>;
  conflictReasons: string[];
}

export interface PricingBatchPreview {
  batchId: string;
  previewId: string;
  projectId: string;
  tenderId: string | null;
  estimateVersionNo: number;
  idempotencyKey: string;
  readyCount: number;
  missingPriceCount: number;
  excludedCount: number;
  items: PreviewBatchItemDetail[];
}

export async function loadOrCreateAiChatSession(params: {
  projectId: string;
  tenderId?: string | null;
  estimateVersionNo?: number;
  userId: string;
  title?: string;
}): Promise<{
  sessionId: string;
  messages: Array<{
    id: string;
    sender: "user" | "ai" | "system";
    body: string;
    provider?: string | null;
    requestId?: string | null;
    referencedItemIds: string[];
    previewBatchId?: string | null;
    createdAt: string;
  }>;
}> {
  const ver = params.estimateVersionNo ?? 1;
  const { data: sessions } = await estimationClient
    .from("ai_chat_sessions")
    .select("*")
    .eq("project_id", params.projectId)
    .order("updated_at", { ascending: false });

  const matched = ((sessions as Array<Record<string, any>> | null) ?? []).find(
    (s) =>
      (s["tender_id"] ?? null) === (params.tenderId ?? null) &&
      Number(s["estimate_version_no"] ?? 1) === ver,
  );

  let sessionId = matched?.["id"] as string | undefined;
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    await estimationClient.from("ai_chat_sessions").insert({
      id: sessionId,
      project_id: params.projectId,
      tender_id: params.tenderId ?? null,
      estimate_version_no: ver,
      title: params.title ?? `جلسة تسعير v${ver}`,
      created_by: params.userId,
    });
  }

  const { data: msgRows } = await estimationClient
    .from("ai_chat_messages")
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });

  const messages = ((msgRows as Array<Record<string, any>> | null) ?? []).map((m) => ({
    id: String(m["id"]),
    sender: (m["sender"] as "user" | "ai" | "system") ?? "ai",
    body: String(m["body"] ?? ""),
    provider: (m["provider"] as string | null) ?? null,
    requestId: (m["request_id"] as string | null) ?? null,
    referencedItemIds: Array.isArray(m["referenced_item_ids"])
      ? (m["referenced_item_ids"] as string[])
      : [],
    previewBatchId: (m["preview_batch_id"] as string | null) ?? null,
    createdAt: String(m["created_at"] ?? new Date().toISOString()),
  }));

  return { sessionId, messages };
}

export async function appendAiChatMessage(params: {
  sessionId: string;
  projectId: string;
  sender: "user" | "ai" | "system";
  body: string;
  provider?: string | null;
  requestId?: string | null;
  referencedItemIds?: string[];
  previewBatchId?: string | null;
  diagnostics?: Record<string, unknown>;
}): Promise<void> {
  try {
    await estimationClient.from("ai_chat_messages").insert({
      session_id: params.sessionId,
      project_id: params.projectId,
      sender: params.sender,
      body: params.body,
      provider: params.provider ?? null,
      request_id: params.requestId ?? null,
      referenced_item_ids: (params.referencedItemIds ?? []) as unknown as Json,
      preview_batch_id: params.previewBatchId ?? null,
      diagnostics: (params.diagnostics ?? {}) as unknown as Json,
    });
  } catch {
    // Non-blocking message persistence
  }
}

export async function generatePricingBatchPreview(params: {
  projectId: string;
  tenderId?: string | null;
  estimateVersionNo?: number;
  sessionId?: string | null;
  userId: string;
  targetBoqItems: FullBoqRowInput[];
  paAnalyzedIds: Set<string>;
  quoteOffers?: InspectedSupplierQuoteOffer[];
  markups?: MarkupSettings;
  includePumpingByItemId?: Record<string, boolean>;
  templates?: BreakdownTemplate[];
  isTenderLockedOrSubmitted?: boolean;
}): Promise<PricingBatchPreview> {
  const templates = params.templates ?? getAllBreakdownTemplates();
  const tplByCode = new Map(templates.map((t) => [t.code, t]));
  const batchId = crypto.randomUUID();
  const previewId = crypto.randomUUID();
  const idempotencyKey = `ai-batch:${params.projectId}:${previewId}`;
  const offers = params.quoteOffers ?? [];

  const previewItems: PreviewBatchItemDetail[] = [];

  for (const row of params.targetBoqItems) {
    const qty = Number(row.quantity ?? 0);
    const hasManual = Number(row.manual_unit_price ?? 0) > 0 || row.rate_source === "manual";
    const hasExistingPa = params.paAnalyzedIds.has(row.id);

    if (params.isTenderLockedOrSubmitted || hasManual || hasExistingPa) {
      previewItems.push({
        id: crypto.randomUUID(),
        boqItemId: row.id,
        itemNo: row.item_no ?? "",
        descriptionAr: row.description_ar ?? "",
        unit: row.unit || "وحدة",
        quantity: qty,
        templateCode: null,
        templateTitle: null,
        status: "excluded_manual_or_submitted",
        directUnitCost: 0,
        sellingUnitRate: 0,
        lineTotalSelling: 0,
        priceSources: [],
        conflictReasons: [
          params.isTenderLockedOrSubmitted
            ? "إصدار العطاء مقدّم ومقفل"
            : hasManual
              ? "مسعّر بسعر يدوي مستقل (محمي)"
              : "يوجد تحليل قائم للبند (محمي)",
        ],
      });
      continue;
    }

    const match = matchBoqItemToTemplates({
      boqItemId: row.id,
      itemNo: row.item_no ?? "",
      descriptionAr: row.description_ar ?? "",
      descriptionEn: row.description_en ?? null,
      unit: row.unit || "وحدة",
      templates,
    });

    const cand = match.selectedCandidate;
    const tpl = cand ? tplByCode.get(cand.templateCode) : undefined;
    if (!cand || !tpl) {
      previewItems.push({
        id: crypto.randomUUID(),
        boqItemId: row.id,
        itemNo: row.item_no ?? "",
        descriptionAr: row.description_ar ?? "",
        unit: row.unit || "وحدة",
        quantity: qty,
        templateCode: null,
        templateTitle: null,
        status: "missing_price",
        directUnitCost: 0,
        sellingUnitRate: 0,
        lineTotalSelling: 0,
        priceSources: [],
        conflictReasons: [match.summaryReason],
      });
      continue;
    }

    // Check missing/zero/unverified prices inside template or matching supplier offers (NEVER treat missing price as 0!)
    const unpricedTemplateLines = tpl.items.filter((i) => !Number.isFinite(i.unit_price) || i.unit_price <= 0);
    if (unpricedTemplateLines.length > 0) {
      previewItems.push({
        id: crypto.randomUUID(),
        boqItemId: row.id,
        itemNo: row.item_no ?? "",
        descriptionAr: row.description_ar ?? "",
        unit: row.unit || "وحدة",
        quantity: qty,
        templateCode: tpl.code,
        templateTitle: tpl.title_ar,
        status: "missing_price",
        directUnitCost: 0,
        sellingUnitRate: 0,
        lineTotalSelling: 0,
        priceSources: [],
        conflictReasons: [
          `نقص سعر مورد لـ: ${unpricedTemplateLines.map((u) => u.description_ar).join("، ")}`,
        ],
      });
      continue;
    }

    // Check matching supplier quote offer for concrete / primary material conditional pumping (248 vs 283)
    const matchingOffer = offers.find(
      (o) =>
        !o.isExpired &&
        o.hasValidVatBasis &&
        tpl.items.some((ti) =>
          o.specification.toLowerCase().includes(ti.description_ar.slice(0, 8).toLowerCase()) ||
          /(خرسانة|concrete)/i.test(o.specification) && /(خرسانة|concrete)/i.test(ti.description_ar),
        ),
    );

    const includePumping = Boolean(params.includePumpingByItemId?.[row.id]);
    const pumpFee = matchingOffer ? matchingOffer.conditionalPumpingFee : 0;

    const factor = cand.uomConversionFactor && cand.uomConversionFactor > 0 ? cand.uomConversionFactor : 1;
    const adjustedLines = tpl.items.map((ti) => {
      let unitRate = ti.unit_price;
      if (matchingOffer && ti.resource_type === "material" && /(خرسانة|concrete)/i.test(ti.description_ar)) {
        unitRate = matchingOffer.originalUnitPrice + (includePumping ? pumpFee : 0);
      }
      return {
        resource_type: ti.resource_type,
        ...(ti.material_category ? { material_category: ti.material_category } : {}),
        quantity: ti.quantity * factor,
        unit_price: unitRate,
        waste_pct: ti.waste_pct ?? 0,
        boq_quantity: qty,
      };
    });

    const directCalc = computeDirectUnitCost(adjustedLines);
    const phase2 = computePricingPhase2({
      directUnitCost: directCalc.directUnitCost,
      quantity: qty,
      ...(params.markups ? { markups: params.markups } : {}),
    });

    const priceSources = adjustedLines.map((al, idx) => ({
      label: tpl.items[idx]!.description_ar,
      rate: al.unit_price,
      sourceKind: matchingOffer && idx === 0 ? `عرض ${matchingOffer.supplierName} (${matchingOffer.quoteNo})` : `نموذج ${tpl.code}`,
      date: matchingOffer?.validityDate ?? null,
    }));

    previewItems.push({
      id: crypto.randomUUID(),
      boqItemId: row.id,
      itemNo: row.item_no ?? "",
      descriptionAr: row.description_ar ?? "",
      unit: row.unit || "وحدة",
      quantity: qty,
      templateCode: tpl.code,
      templateTitle: tpl.title_ar,
      status: cand.conflicts.length > 0 ? "missing_price" : "ready",
      directUnitCost: directCalc.directUnitCost,
      sellingUnitRate: phase2.approvedUnitRate,
      lineTotalSelling: phase2.lineSellingPrice,
      baseOfferPrice: matchingOffer?.originalUnitPrice ?? null,
      conditionalPumpingFee: pumpFee,
      includePumping,
      priceSources,
      conflictReasons: cand.conflicts,
    });
  }

  const readyCount = previewItems.filter((i) => i.status === "ready").length;
  const missingPriceCount = previewItems.filter((i) => i.status === "missing_price").length;
  const excludedCount = previewItems.filter((i) => i.status === "excluded_manual_or_submitted").length;

  await estimationClient.from("ai_pricing_batches").insert({
    id: batchId,
    project_id: params.projectId,
    tender_id: params.tenderId ?? null,
    estimate_version_no: params.estimateVersionNo ?? 1,
    session_id: params.sessionId ?? null,
    preview_id: previewId,
    idempotency_key: idempotencyKey,
    status: "preview",
    ready_count: readyCount,
    missing_price_count: missingPriceCount,
    excluded_count: excludedCount,
    applied_count: 0,
    created_by: params.userId,
  });

  if (previewItems.length > 0) {
    await estimationClient.from("ai_pricing_batch_items").insert(
      previewItems.map((it) => ({
        id: it.id,
        batch_id: batchId,
        project_id: params.projectId,
        boq_item_id: it.boqItemId,
        template_code: it.templateCode,
        template_version: 1,
        status: it.status,
        direct_unit_cost: it.directUnitCost,
        selling_unit_rate: it.sellingUnitRate,
        line_total_selling: it.lineTotalSelling,
        price_sources: it.priceSources as unknown as Json,
        conflict_reasons: it.conflictReasons as unknown as Json,
      })),
    );
  }

  return {
    batchId,
    previewId,
    projectId: params.projectId,
    tenderId: params.tenderId ?? null,
    estimateVersionNo: params.estimateVersionNo ?? 1,
    idempotencyKey,
    readyCount,
    missingPriceCount,
    excludedCount,
    items: previewItems,
  };
}

export interface ApplyPricingBatchResult {
  batchId: string;
  recallBatchId: string;
  appliedCount: number;
  skippedAlreadyAppliedCount: number;
  conflictCount: number;
  failedCount: number;
  status: "completed" | "partial_failed";
}

export async function applyPricingBatch(params: {
  batchId: string;
  previewId: string;
  projectId: string;
  userId: string;
  templates?: BreakdownTemplate[];
  simulateFailAtIndex?: number;
}): Promise<ApplyPricingBatchResult> {
  const { data: batchRow } = await estimationClient
    .from("ai_pricing_batches")
    .select("*")
    .eq("id", params.batchId)
    .maybeSingle();

  if (!batchRow || (batchRow as Record<string, any>)["preview_id"] !== params.previewId) {
    throw new Error("PREVIEW_MISMATCH: المعاينة غير مطابقة أو انتهت صلاحيتها — يرجى إعادة المعاينة");
  }

  const { data: batchItems } = await estimationClient
    .from("ai_pricing_batch_items")
    .select("*")
    .eq("batch_id", params.batchId);

  const items = (batchItems as Array<Record<string, any>> | null) ?? [];
  const recallBatchId = params.batchId; // deterministic batch ID for safe resumability & rollback
  const templates = params.templates ?? getAllBreakdownTemplates();
  const tplByCode = new Map(templates.map((t) => [t.code, t]));

  await estimationClient
    .from("ai_pricing_batches")
    .update({ status: "applying" })
    .eq("id", params.batchId);

  let appliedCount = 0;
  let skippedAlreadyAppliedCount = 0;
  let conflictCount = 0;
  let failedCount = 0;

  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx]!;
    if (it["status"] === "applied") {
      skippedAlreadyAppliedCount++;
      continue;
    }
    if (it["status"] !== "ready" && it["status"] !== "failed") {
      continue;
    }

    if (params.simulateFailAtIndex !== undefined && idx === params.simulateFailAtIndex) {
      failedCount++;
      await estimationClient
        .from("ai_pricing_batch_items")
        .update({ status: "failed", error_message: "Simulated interruption during batch apply" })
        .eq("id", String(it["id"]));
      continue;
    }

    const boqItemId = String(it["boq_item_id"]);
    const tplCode = String(it["template_code"] ?? "");
    const tpl = tplByCode.get(tplCode);
    if (!tpl) {
      failedCount++;
      await estimationClient
        .from("ai_pricing_batch_items")
        .update({ status: "failed", error_message: "النموذج المحدد غير متوفر" })
        .eq("id", String(it["id"]));
      continue;
    }

    // Conflict guard: verify no manual analysis or PA rows were added after preview was generated
    const [{ data: existingPa }, { data: boqRow }] = await Promise.all([
      estimationClient.from("price_analysis_items").select("id").eq("boq_item_id", boqItemId),
      estimationClient.from("boq_items").select("manual_unit_price, rate_source").eq("id", boqItemId).maybeSingle(),
    ]);
    const hasNewConflict =
      (existingPa?.length ?? 0) > 0 ||
      Number((boqRow as Record<string, any> | null)?.["manual_unit_price"] ?? 0) > 0 ||
      (boqRow as Record<string, any> | null)?.["rate_source"] === "manual";

    if (hasNewConflict) {
      conflictCount++;
      await estimationClient
        .from("ai_pricing_batch_items")
        .update({
          status: "excluded_manual_or_submitted",
          error_message: "تعارض: تم تعديل البند يدوياً بعد إنشاء المعاينة",
        })
        .eq("id", String(it["id"]));
      continue;
    }

    const rowsToInsert = tpl.items.map((ti, sortIdx) => ({
      boq_item_id: boqItemId,
      project_id: params.projectId,
      user_id: params.userId,
      resource_type: ti.resource_type,
      material_category: ti.material_category ?? (ti.resource_type === "material" ? "primary" : null),
      description_ar: ti.description_ar,
      description_en: ti.description_en || null,
      unit: ti.unit,
      quantity: Number(ti.quantity ?? 0),
      waste_pct: Number(ti.waste_pct ?? 0),
      unit_price: Number(ti.unit_price ?? 0),
      sort_order: sortIdx + 1,
      recall_batch_id: recallBatchId,
      source_template_code: tpl.code,
      source_template_version: 1,
      manually_modified_after_recall: false,
      line_note: `دفعة المساعد ${tpl.code}`,
    }));

    const { error: insErr } = await estimationClient.from("price_analysis_items").insert(rowsToInsert);
    if (insErr) {
      failedCount++;
      await estimationClient
        .from("ai_pricing_batch_items")
        .update({ status: "failed", error_message: insErr.message })
        .eq("id", String(it["id"]));
      continue;
    }

    await syncBoqItemBreakdownFromPa(boqItemId);
    appliedCount++;
    await estimationClient
      .from("ai_pricing_batch_items")
      .update({
        status: "applied",
        recall_batch_id: recallBatchId,
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", String(it["id"]));
  }

  const finalStatus = failedCount > 0 ? "partial_failed" : "completed";
  await estimationClient
    .from("ai_pricing_batches")
    .update({
      status: finalStatus,
      applied_count: Number((batchRow as Record<string, any>)["applied_count"] ?? 0) + appliedCount,
      applied_at: new Date().toISOString(),
    })
    .eq("id", params.batchId);

  return {
    batchId: params.batchId,
    recallBatchId,
    appliedCount,
    skippedAlreadyAppliedCount,
    conflictCount,
    failedCount,
    status: finalStatus,
  };
}

export async function rollbackAiPricingBatch(params: {
  batchId: string;
  projectId: string;
}): Promise<{
  deletedRowsCount: number;
  preservedModifiedRowsCount: number;
  resyncedBoqItemsCount: number;
}> {
  const rb = await rollbackTemplateRecallBatch({
    projectId: params.projectId,
    recallBatchId: params.batchId,
  });

  await estimationClient
    .from("ai_pricing_batches")
    .update({ status: "rolled_back", rolled_back_at: new Date().toISOString() })
    .eq("id", params.batchId);

  await estimationClient
    .from("ai_pricing_batch_items")
    .update({ status: "rolled_back", updated_at: new Date().toISOString() })
    .eq("batch_id", params.batchId);

  return {
    deletedRowsCount: rb.deletedRowsCount,
    preservedModifiedRowsCount: rb.preservedModifiedRowsCount,
    resyncedBoqItemsCount: rb.resyncedBoqItemsCount,
  };
}
