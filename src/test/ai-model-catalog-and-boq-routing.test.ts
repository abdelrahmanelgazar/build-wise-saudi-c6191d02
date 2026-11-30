import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isStrictOpenRouterFreeModel,
  refreshProviderModelCatalog,
} from "@/lib/ai-model-discovery";
import {
  activateQualifiedTaskPolicyServerStore,
  anonymizeTechnicalText,
  evaluateTaskModelEligibility,
  getTaskRoutingPoliciesServerStore,
  recordQualificationResultServerStore,
  resolveFallbackAllowed,
  rollbackTaskPolicyServerStore,
  saveDraftTaskPolicyServerStore,
} from "@/lib/ai-task-policy-service";
import {
  applyApprovedComparisonBatch,
  calculateDynamicBatchSize,
  classifyBatchRecoveryAction,
  createBoqComparisonBatch,
  evaluateCandidateFinancialPreview,
  loadBoqComparisonBatch,
  rollbackComparisonBatch,
  runBoqModelBenchmarkSuite,
  runChunkedBoqComparisonMatching,
  updateComparisonItemDecision,
  validateBoqMatchBatchResponse,
  estimateMatchingRequests,
} from "@/lib/boq-comparison-service";
import {
  getAiProviderSettingsSnapshotServerStore,
  saveCustomProviderModelsServerStore,
} from "@/lib/ai-provider-server-store";
import { estimationClient } from "@/lib/estimation-client";
import type { BreakdownTemplate } from "@/lib/breakdown-library";
import { executeLocalQuery } from "../../scripts/local-estimation-query";

function installInMemoryDbBridge() {
  let memStore = JSON.stringify({});
  const read = () => memStore;
  const write = (d: string) => {
    memStore = d;
  };
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    if (url.includes("/__taqdiri_local/query")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const res = executeLocalQuery(body, read, write);
      return new Response(JSON.stringify(res), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch in test: ${url}`);
  });
}

describe("AI_MODEL_CATALOG_AND_BOQ_ROUTING_PLAN Acceptance Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. Google & OpenRouter discovery follows pagination, validates strict free-only, caches & marks absent models unavailable", async () => {
    const tmpCache = path.join(process.cwd(), "data", `test-catalog-${Date.now()}.cache.json`);
    try {
      // Google paginated discovery
      let pageCalls = 0;
      const mockGoogleFetch = (async (urlInput: string | URL | Request) => {
        pageCalls += 1;
        const u = String(urlInput);
        if (!u.includes("pageToken=")) {
          return new Response(
            JSON.stringify({
              models: [
                {
                  name: "models/gemini-2.5-flash",
                  displayName: "Gemini 2.5 Flash",
                  supportedGenerationMethods: ["generateContent"],
                },
                {
                  name: "models/embedding-001",
                  displayName: "Embedding",
                  supportedGenerationMethods: ["embedContent"],
                },
              ],
              nextPageToken: "page-2",
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-flash-lite",
                displayName: "Gemini 2.5 Flash-Lite",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const googleSnap = await refreshProviderModelCatalog({
        provider: "gemini",
        apiKey: "AIzaDummyKey",
        cacheFilePath: tmpCache,
        fetchImpl: mockGoogleFetch,
      });
      expect(pageCalls).toBe(2);
      expect(googleSnap.models.map((m) => m.modelId)).toEqual([
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
      ]);
      expect(googleSnap.models[1]?.candidateTags).toContain("Flash-Lite");

      // Simulate second refresh where flash-lite was withdrawn -> marked unavailable
      const googleSnap2 = await refreshProviderModelCatalog({
        provider: "gemini",
        apiKey: "AIzaDummyKey",
        cacheFilePath: tmpCache,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              models: [
                {
                  name: "models/gemini-2.5-flash",
                  displayName: "Gemini 2.5 Flash",
                  supportedGenerationMethods: ["generateContent"],
                },
              ],
            }),
            { status: 200 },
          )) as unknown as typeof fetch,
      });
      const retired = googleSnap2.models.find((m) => m.modelId === "gemini-2.5-flash-lite")!;
      expect(retired.isAvailable).toBe(false);

      // Failed fetch gracefully returns last successful snapshot with staleFallback: true
      const staleSnap = await refreshProviderModelCatalog({
        provider: "gemini",
        apiKey: "AIzaDummyKey",
        cacheFilePath: tmpCache,
        fetchImpl: (async () => new Response("error", { status: 503 })) as unknown as typeof fetch,
      });
      expect(staleSnap.staleFallback).toBe(true);
      expect(staleSnap.fetchedAt).toBeTruthy();

      // OpenRouter strict free-only check
      expect(isStrictOpenRouterFreeModel({ id: "openrouter/free" }).isFreeVerified).toBe(true);
      expect(
        isStrictOpenRouterFreeModel({
          id: "nvidia/llama-3.1-nemotron-70b-instruct:free",
          pricing: { prompt: "0", completion: "0", image: "0" },
        }).isFreeVerified,
      ).toBe(true);
      expect(
        isStrictOpenRouterFreeModel({
          id: "paid/vision-model",
          pricing: { prompt: "0", completion: "0", image: "0.005" },
        }).isFreeVerified,
      ).toBe(false);
    } finally {
      if (fs.existsSync(tmpCache)) fs.unlinkSync(tmpCache);
    }
  });

  it("2. Task Policy supports draft -> qualify -> activate -> rollback & enforces privacy/anonymization guards", async () => {
    const tmpPol = path.join(process.cwd(), "data", `test-policies-${Date.now()}.local.json`);
    try {
      const draft1 = await saveDraftTaskPolicyServerStore({
        taskType: "boq_matching",
        allowedProviders: ["gemini"],
        primaryProvider: "gemini",
        primaryModelId: "gemini-2.5-flash",
        fallbackProvider: "openrouter",
        fallbackModelId: "openrouter/free",
        allowDataSharingWithProvider: true,
        anonymizeParties: true,
        policyFilePath: tmpPol,
      });
      // Rejects failover because openrouter is NOT in allowedProviders (project confidentiality)
      expect(resolveFallbackAllowed(draft1).allowed).toBe(false);

      // Anonymizes client and supplier names while preserving technical spec
      const cleaned = anonymizeTechnicalText({
        text: "خرسانة مسلحة لمشروع شركة النخيل حسب عرض مصنع اليمامة 40 MPa",
        clientName: "شركة النخيل",
        supplierName: "مصنع اليمامة",
        anonymizeParties: true,
      });
      expect(cleaned).not.toContain("شركة النخيل");
      expect(cleaned).not.toContain("مصنع اليمامة");
      expect(cleaned).toContain("40 MPa");

      // OCR blocked if data sharing is disabled
      const ocrCheck = evaluateTaskModelEligibility({
        taskType: "quote_ocr_translation",
        provider: "openrouter",
        modelId: "openrouter/free",
        freeOnlyMode: true,
        allowDataSharingWithProvider: false,
      });
      expect(ocrCheck.eligible).toBe(false);

      // Qualify & activate v2, then v3, then rollback to v2
      await recordQualificationResultServerStore({
        policyId: draft1.id,
        taskType: "boq_matching",
        result: {
          provider: "gemini",
          modelId: "gemini-2.5-flash",
          taskType: "boq_matching",
          connectionOk: true,
          taskSupported: true,
          quotaAvailable: true,
          qualified: true,
          statusCode: 200,
          latencyMs: 120,
          message: "ok",
          checkedAt: new Date().toISOString(),
          requestId: "q1",
        },
        policyFilePath: tmpPol,
      });
      const v2Active = await activateQualifiedTaskPolicyServerStore({
        policyId: draft1.id,
        policyFilePath: tmpPol,
      });
      expect(v2Active.status).toBe("active");

      const draft2 = await saveDraftTaskPolicyServerStore({
        taskType: "boq_matching",
        allowedProviders: ["openrouter"],
        primaryProvider: "openrouter",
        primaryModelId: "google/gemma-3-27b-it:free",
        policyFilePath: tmpPol,
      });
      await recordQualificationResultServerStore({
        policyId: draft2.id,
        taskType: "boq_matching",
        result: {
          provider: "openrouter",
          modelId: "google/gemma-3-27b-it:free",
          taskType: "boq_matching",
          connectionOk: true,
          taskSupported: true,
          quotaAvailable: true,
          qualified: true,
          statusCode: 200,
          latencyMs: 90,
          message: "ok",
          checkedAt: new Date().toISOString(),
          requestId: "q2",
        },
        policyFilePath: tmpPol,
      });
      await activateQualifiedTaskPolicyServerStore({ policyId: draft2.id, policyFilePath: tmpPol });

      const rolled = await rollbackTaskPolicyServerStore({
        taskType: "boq_matching",
        policyFilePath: tmpPol,
      });
      expect(rolled.primaryModelId).toBe("gemini-2.5-flash");
      const currentState = await getTaskRoutingPoliciesServerStore({ policyFilePath: tmpPol });
      expect(currentState.activeByTask.boq_matching.primaryModelId).toBe("gemini-2.5-flash");
    } finally {
      if (fs.existsSync(tmpPol)) fs.unlinkSync(tmpPol);
    }
  });

  it("3. 10-Item Comparison Acceptance Test: all start pending_decision, 4/3/2/1 persisted, idempotent apply, staleness guard on price change, cross-project forbidden", async () => {
    installInMemoryDbBridge();

    await estimationClient
      .from("projects")
      .insert({ id: "proj-cmp-1", name: "Comparison 10-Item Test", user_id: "u1" });

    const tenBoqRows = Array.from({ length: 10 }).map((_, idx) => ({
      id: `boq-cmp-${idx + 1}`,
      project_id: "proj-cmp-1",
      user_id: "u1",
      item_no: `03.${String(idx + 1).padStart(2, "0")}`,
      description_ar:
        idx === 0
          ? "خرسانة مسلحة للبشة الأساسات 40 MPa"
          : idx === 1
            ? "خرسانة حوائط استنادية وجه أملس 40 MPa"
            : `خرسانة مسلحة للبشة رقم ${idx + 1} 40 MPa`,
      unit: "م³",
      quantity: 100,
      section_name: "أعمال الخرسانة",
      pricing_status: "unpriced",
    }));
    await estimationClient.from("boq_items").insert(tenBoqRows as any);

    const raftTemplate: BreakdownTemplate = {
      id: "tpl-raft-cmp",
      code: "03-RAFT-40",
      division: "Div. 03",
      title_ar: "خرسانة مسلحة للبشة الأساسات 40 MPa",
      title_en: "Raft Concrete 40 MPa",
      description_ar: "لبشة",
      description_en: "",
      recommended_overhead_pct: 1,
      recommended_profit_pct: 1,
      recommended_risk_pct: 1,
      unit: "م³",
      items: [
        {
          id: "r1",
          resource_type: "material",
          description_ar: "خرسانة جاهزة 40 MPa",
          description_en: "Ready-mix 40 MPa",
          unit: "م³",
          quantity: 1,
          waste_pct: 0,
          unit_price: 248,
        },
      ],
    };

    // Verify 248 base vs 283 with +35 pumping
    const noPump = evaluateCandidateFinancialPreview({
      candidate: {
        templateId: "tpl-raft-cmp",
        templateCode: "03-RAFT-40",
        titleAr: raftTemplate.title_ar,
        titleEn: raftTemplate.title_en,
        unit: "م³",
        matchScore: 0.95,
        reasons: [],
        conflicts: [],
        uomConversionFactor: 1,
        rebarExcludedInTemplate: false,
      },
      template: raftTemplate,
      ownerUnit: "م³",
      ownerQuantity: 100,
      markups: { indirect_pct: 1, overhead_pct: 1, risk_pct: 1, profit_pct: 1, pricing_policy: "additive_v2", round_up_rate: true },
      includePumping: false,
    });
    expect(noPump.directUnitCost).toBe(248);

    const withPump = evaluateCandidateFinancialPreview({
      candidate: {
        templateId: "tpl-raft-cmp",
        templateCode: "03-RAFT-40",
        titleAr: raftTemplate.title_ar,
        titleEn: raftTemplate.title_en,
        unit: "م³",
        matchScore: 0.95,
        reasons: [],
        conflicts: [],
        uomConversionFactor: 1,
        rebarExcludedInTemplate: false,
      },
      template: raftTemplate,
      ownerUnit: "م³",
      ownerQuantity: 100,
      markups: { indirect_pct: 1, overhead_pct: 1, risk_pct: 1, profit_pct: 1, pricing_policy: "additive_v2", round_up_rate: true },
      includePumping: true,
    });
    expect(withPump.directUnitCost).toBe(283);

    const created = await createBoqComparisonBatch({
      projectId: "proj-cmp-1",
      source: "boq_import",
      userId: "u1",
      pinnedProvider: "gemini",
      pinnedModelId: "gemini-2.5-flash",
      boqItems: tenBoqRows,
      templates: [raftTemplate],
    });

    expect(created.items).toHaveLength(10);
    // EVERY item must start as pending_decision even on EXACT_MATCH
    expect(created.items.every((i) => i.reviewDecision === "pending_decision")).toBe(true);
    // Cross-project unauthorized open throws Forbidden
    await expect(
      loadBoqComparisonBatch(created.batch.id, { allowedProjectIds: ["other-project"] }),
    ).rejects.toThrow(/Forbidden/);

    // 4 approved, 3 rejected, 2 deferred, 1 untouched (pending_decision)
    for (let i = 0; i < 4; i += 1) {
      await updateComparisonItemDecision({
        itemId: created.items[i]!.id,
        batchId: created.batch.id,
        decision: "approved",
        userId: "u1",
      });
    }
    for (let i = 4; i < 7; i += 1) {
      await updateComparisonItemDecision({
        itemId: created.items[i]!.id,
        batchId: created.batch.id,
        decision: "rejected",
        userId: "u1",
      });
    }
    for (let i = 7; i < 9; i += 1) {
      await updateComparisonItemDecision({
        itemId: created.items[i]!.id,
        batchId: created.batch.id,
        decision: "deferred",
        userId: "u1",
      });
    }

    // Reload persisted review state
    const reloaded = await loadBoqComparisonBatch(created.batch.id, { allowedProjectIds: ["proj-cmp-1"] });
    expect(reloaded.counts.approved).toBe(4);
    expect(reloaded.counts.rejected).toBe(3);
    expect(reloaded.counts.deferred).toBe(2);
    expect(reloaded.counts.pending).toBe(1);

    // Apply ONLY items 0, 1, 2 initially, leaving item 3 to test price-change staleness guard!
    // Temporarily change item 3 back to pending, apply 0..2, re-approve 3, then simulate price change
    await updateComparisonItemDecision({
      itemId: created.items[3]!.id,
      batchId: created.batch.id,
      decision: "pending_decision",
      userId: "u1",
    });
    const firstApply = await applyApprovedComparisonBatch({
      batchId: created.batch.id,
      projectId: "proj-cmp-1",
      userId: "u1",
      templates: [raftTemplate],
    });
    expect(firstApply.appliedCount).toBe(3);

    // Clicking Apply again on the same 3 approved rows produces 0 duplicates
    const repeatApply = await applyApprovedComparisonBatch({
      batchId: created.batch.id,
      projectId: "proj-cmp-1",
      userId: "u1",
      templates: [raftTemplate],
    });
    expect(repeatApply.appliedCount).toBe(0);
    expect(repeatApply.skippedIdempotentCount).toBe(3);

    // Approve item #3, then supplier raises ready-mix price from 248 -> 270 before apply -> triggers staleness check!
    await updateComparisonItemDecision({
      itemId: created.items[3]!.id,
      batchId: created.batch.id,
      decision: "approved",
      userId: "u1",
    });
    const priceChangeApply = await applyApprovedComparisonBatch({
      batchId: created.batch.id,
      projectId: "proj-cmp-1",
      userId: "u1",
      templates: [raftTemplate],
      latestQuoteOffers: [
        {
          quoteId: "q-new",
          quoteItemId: "qi-new",
          supplierName: "مصنع حديث",
          quoteNo: "Q-2026-NEW",
          versionNo: 2,
          status: "active",
          validityDate: null,
          isExpired: false,
          specification: "خرسانة جاهزة 40 MPa",
          pricingUnit: "م³",
          originalUnitPrice: 270,
          taxBasis: "excluded",
          hasValidVatBasis: true,
          conditionalPumpingFee: 35,
          resourceType: "material",
          sourcePage: 1,
          sourceCellRef: "B4",
        },
      ],
    });
    expect(priceChangeApply.staleReturnedCount).toBe(1);
    expect(priceChangeApply.staleItemIds).toEqual([created.items[3]!.boqItemId]);

    const afterStale = await loadBoqComparisonBatch(created.batch.id, { allowedProjectIds: ["proj-cmp-1"] });
    const item3 = afterStale.items[3]!;
    expect(item3.applyStatus).toBe("stale_needs_re_review");
    expect(item3.reviewDecision).toBe("pending_decision");
    expect(item3.directUnitCost).toBe(270);
  });

  it("4. Rejects invented citations/candidates, computes 1,236/20 = 62 requests, classifies recovery & checks Migration 000017", () => {
    const check = validateBoqMatchBatchResponse({
      expectedItemIds: ["wall-17"],
      candidatesByItemId: {
        "wall-17": {
          candidateIds: ["wall-v3"],
          evidenceIds: ["boq.scope", "wall-v3.exclusions"],
          unitById: { "wall-v3": "م²" },
          ownerUnit: "م³",
        },
      },
      decisions: [
        {
          item_id: "wall-17",
          status: "PARTIAL_MATCH",
          candidate_version_id: "wall-v3",
          evidence: ["boq.scope", "wall-v3.exclusions", "invented.field"],
          differences_ar: ["القالب يستثني الشدات المطلوبة في البند"],
          requires_review: false,
        },
      ],
    });

    expect(check.valid).toBe(false); // catches invented citation!
    const dec = check.decisionsByItemId.get("wall-17")!;
    expect(dec.status).toBe("UNIT_MISMATCH"); // UOM mismatch forced review regardless of input flag
    expect(dec.requires_review).toBe(true);
    expect(dec.evidence).not.toContain("invented.field");

    expect(estimateMatchingRequests(1236, 20)).toBe(62);
    expect(calculateDynamicBatchSize({ baseBatchSize: 20, avgCandidatesPerItem: 5 })).toBe(10);
    expect(classifyBatchRecoveryAction({ statusCode: 429, retryAfterSeconds: 5 }).action).toBe("retry_after_delay");
    expect(classifyBatchRecoveryAction({ statusCode: 404 }).action).toBe("refresh_catalog_and_review");
    expect(classifyBatchRecoveryAction({ statusCode: 403 }).action).toBe("stop_auth_or_permission");

    const mig17 = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase",
        "migrations",
        "20261130000017_model_catalog_task_policies_and_comparison_review.sql",
      ),
      "utf8",
    );
    expect(mig17).toContain("CREATE TABLE IF NOT EXISTS public.ai_model_catalog_entries");
    expect(mig17).toContain("CREATE TABLE IF NOT EXISTS public.ai_task_routing_policies");
    expect(mig17).toContain("CREATE TABLE IF NOT EXISTS public.boq_comparison_batches");
    expect(mig17).toContain("CREATE TABLE IF NOT EXISTS public.boq_comparison_items");
    expect(mig17).toContain("ENABLE ROW LEVEL SECURITY");
  });

  it("5. Allows editing, adding, removing, persisting, and resetting per-provider model lists", async () => {
    const tmpVault = path.join(process.cwd(), "data", `test-custom-models-${Date.now()}.local.json`);
    try {
      const updated = await saveCustomProviderModelsServerStore({
        provider: "gemini",
        models: ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen"],
        vaultFilePath: tmpVault,
      });
      const gem = updated.profiles.find((p) => p.provider === "gemini")!;
      expect(gem.suggestedModels).toEqual([
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-4-hydrogen",
      ]);

      const reloaded = await getAiProviderSettingsSnapshotServerStore({ vaultFilePath: tmpVault });
      expect(reloaded.profiles.find((p) => p.provider === "gemini")?.suggestedModels).toEqual([
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-4-hydrogen",
      ]);

      const reset = await saveCustomProviderModelsServerStore({
        provider: "gemini",
        models: [],
        resetToDefault: true,
        vaultFilePath: tmpVault,
      });
      expect(reset.profiles.find((p) => p.provider === "gemini")?.suggestedModels).toContain("gemini-3.5-flash-lite");
    } finally {
      if (fs.existsSync(tmpVault)) fs.unlinkSync(tmpVault);
    }
  });

  it("6. Runs 6-case Saudi Contracting Benchmark (100% accuracy) & tests chunked matching cache, fallback sub-batch & safe rollback", async () => {
    const bench = runBoqModelBenchmarkSuite();
    expect(bench.totalCases).toBe(6);
    expect(bench.passedCases).toBe(6);
    expect(bench.accuracyPct).toBe(100);
    expect(bench.missedCasesCount).toBe(0);
    expect(bench.requestsPer100Items).toBe(5);

    installInMemoryDbBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-chunk-1", name: "Chunked Rollback Project", user_id: "u1" });
    await estimationClient.from("boq_items").insert([
      { id: "bc-1", project_id: "proj-chunk-1", user_id: "u1", item_no: "03.01", description_ar: "خرسانة مسلحة للبشة الأساسات 40 MPa", unit: "م³", quantity: 100, pricing_status: "unpriced" },
      { id: "bc-2", project_id: "proj-chunk-1", user_id: "u1", item_no: "03.02", description_ar: "خرسانة مسلحة للبشة الأساسات 40 MPa", unit: "م³", quantity: 50, pricing_status: "unpriced" },
    ] as any);

    const raftTpl: BreakdownTemplate = {
      id: "tpl-raft-chk",
      code: "03-RAFT-40",
      division: "Div. 03",
      title_ar: "خرسانة مسلحة للبشة الأساسات 40 MPa",
      title_en: "Raft 40 MPa",
      description_ar: "لبشة",
      description_en: "",
      recommended_overhead_pct: 1,
      recommended_profit_pct: 1,
      recommended_risk_pct: 1,
      unit: "م³",
      items: [
        { id: "r1", resource_type: "material", description_ar: "خرسانة جاهزة", description_en: "", unit: "م³", quantity: 1, waste_pct: 0, unit_price: 248 },
      ],
    };

    const batch = await createBoqComparisonBatch({
      projectId: "proj-chunk-1",
      source: "chat",
      userId: "u1",
      pinnedProvider: "gemini",
      pinnedModelId: "gemini-2.5-flash",
      boqItems: [
        { id: "bc-1", item_no: "03.01", description_ar: "خرسانة مسلحة للبشة الأساسات 40 MPa", unit: "م³", quantity: 100 },
        { id: "bc-2", item_no: "03.02", description_ar: "خرسانة مسلحة للبشة الأساسات 40 MPa", unit: "م³", quantity: 50 },
      ],
      templates: [raftTpl],
    });

    // Test HTTP 429 fallback sub-batch creation when policy allows
    const quotaRes = await runChunkedBoqComparisonMatching({
      projectId: "proj-chunk-1",
      batchId: batch.batch.id,
      items: batch.items,
      pinnedProvider: "gemini",
      pinnedModelId: "gemini-2.5-flash",
      policyVersion: 1,
      fallbackAllowed: true,
      fallbackProvider: "openrouter",
      fallbackModelId: "openrouter/free",
      invoker: async () => ({ ok: false, statusCode: 429, retryAfterSeconds: 5 }),
    });
    expect(quotaRes.status).toBe("paused_quota");
    expect(quotaRes.fallbackSubBatchId).toBeTruthy();

    // Approve both, apply, modify bc-2 manually, then rollback -> bc-1 reverted, bc-2 preserved!
    for (const item of batch.items) {
      await updateComparisonItemDecision({ itemId: item.id, batchId: batch.batch.id, decision: "approved", userId: "u1" });
    }
    const appRes = await applyApprovedComparisonBatch({
      batchId: batch.batch.id,
      projectId: "proj-chunk-1",
      userId: "u1",
      templates: [raftTpl],
    });
    expect(appRes.appliedCount).toBe(2);

    const { data: paBc2 } = await estimationClient
      .from("price_analysis_items")
      .select("id")
      .eq("boq_item_id", "bc-2");
    await estimationClient
      .from("price_analysis_items")
      .update({ manually_modified_after_recall: true } as any)
      .eq("id", paBc2![0]!.id);

    const rb = await rollbackComparisonBatch({ batchId: batch.batch.id, projectId: "proj-chunk-1" });
    expect(rb.deletedRowsCount).toBe(1);
    expect(rb.preservedModifiedRowsCount).toBe(1);
    expect(rb.revertedBoqItemsCount).toBe(1);
  });
});
