import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactSecretsFromText } from "@/lib/ai-estimation-fn";
import {
  inspectSupplierQuotesTool,
  queryFullBoqItemsTool,
  resolveFollowUpItemIds,
  type FullBoqRowInput,
} from "@/lib/ai-chat-tools";
import {
  appendAiChatMessage,
  applyPricingBatch,
  generatePricingBatchPreview,
  loadOrCreateAiChatSession,
  rollbackAiPricingBatch,
} from "@/lib/ai-pricing-batch-service";
import {
  deleteAiProviderKeyServerStore,
  getAiProviderSettingsSnapshotServerStore,
  resolveRuntimeAiExecutionConfig,
  switchActiveAiProviderServerStore,
  upsertAiProviderSettingsServerStore,
} from "@/lib/ai-provider-server-store";
import { validateProviderBaseUrl } from "@/lib/ai-provider-catalog";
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

describe("AI_CHAT_BOQ_PRICING_ARCHITECTURE Acceptance Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. Connection & Security: redacts Gemini/OpenAI/Bearer secrets from error messages & diagnostics", () => {
    const raw = "Failed calling https://generativelanguage.googleapis.com?key=AIzaSyTestSecretKey1234567890 with Bearer eyJhbGciOi.payload.sig";
    const redacted = redactSecretsFromText(raw);
    expect(redacted).not.toContain("AIzaSyTestSecretKey1234567890");
    expect(redacted).not.toContain("eyJhbGciOi");
    expect(redacted).toContain("[REDACTED_KEY]");
    expect(redacted).toContain("Bearer [REDACTED_TOKEN]");
  });

  it("2. Chat & Read (>150 items): accurately counts 200 items, finds item #200 on last page & resolves 'قارن أول خمسة منها' after session reopen", async () => {
    installInMemoryDbBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-ai-200", name: "200-Item BOQ", user_id: "user-1" });

    const rows: FullBoqRowInput[] = [];
    for (let i = 1; i <= 200; i++) {
      const isPriced = i <= 150;
      rows.push({
        id: `boq-${i}`,
        item_no: `03.${String(i).padStart(3, "0")}`,
        description_ar: i === 200 ? "بند اختباري آخر صفحة — لبشة 40 MPa" : `بند رقم ${i}`,
        unit: "م³",
        quantity: 10,
        material_cost: isPriced ? 200 : 0,
        pricing_status: isPriced ? "priced" : "unpriced",
      });
    }

    const resPageLast = queryFullBoqItemsTool({
      allRows: rows,
      paAnalyzedIds: new Set(),
      filter: "unpriced",
      page: 3,
      pageSize: 20,
    });
    expect(resPageLast.totalEligibleCount).toBe(200);
    expect(resPageLast.unpricedCount).toBe(50);
    expect(resPageLast.pricedCount).toBe(150);
    expect(resPageLast.shownItems.some((it) => it.id === "boq-200")).toBe(true);
    expect(resPageLast.filterDeepLink).toBe("/boq?filter=unpriced");

    // Persist chat session & assistant turn referencing the 50 unpriced items
    const session1 = await loadOrCreateAiChatSession({
      projectId: "proj-ai-200",
      estimateVersionNo: 1,
      userId: "user-1",
    });
    await appendAiChatMessage({
      sessionId: session1.sessionId,
      projectId: "proj-ai-200",
      sender: "ai",
      body: resPageLast.summaryTextAr,
      referencedItemIds: resPageLast.referencedItemIds,
    });

    // Simulate reopening chat page later -> restores exact session & referencedItemIds
    const reopened = await loadOrCreateAiChatSession({
      projectId: "proj-ai-200",
      estimateVersionNo: 1,
      userId: "user-1",
    });
    expect(reopened.sessionId).toBe(session1.sessionId);
    const lastRefs = reopened.messages[reopened.messages.length - 1]!.referencedItemIds;

    const followUp = resolveFollowUpItemIds({
      prompt: "قارن أول خمسة منها",
      previousReferencedItemIds: lastRefs,
    });
    expect(followUp.isFollowUp).toBe(true);
    expect(followUp.selectedIds).toEqual(["boq-151", "boq-152", "boq-153", "boq-154", "boq-155"]);
  });

  it("3. Comparison & Preview: distinguishes Fair-Faced Wall vs Raft, applies 248 vs 283 pumping & flags missing price without treating as 0", async () => {
    installInMemoryDbBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-prev-1", name: "Preview Project", user_id: "user-1" });

    const templates: BreakdownTemplate[] = [
      {
        id: "tpl-raft",
        code: "03-RAFT-40",
        division: "Div. 03",
        title_ar: "لبشة خرسانية 40 MPa",
        title_en: "Raft 40 MPa",
        description_ar: "لبشة",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        unit: "م³",
        items: [
          {
            id: "r1",
            resource_type: "material",
            description_ar: "خرسانة جاهزة 40 MPa",
            description_en: "Ready Mix 40 MPa",
            unit: "م³",
            quantity: 1,
            waste_pct: 0,
            unit_price: 248,
          },
        ],
      },
      {
        id: "tpl-unpriced",
        code: "09-GAP-01",
        division: "Div. 09",
        title_ar: "بلاط رخام خاص",
        title_en: "Special Marble",
        description_ar: "بلاط",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        unit: "م²",
        items: [
          {
            id: "r2",
            resource_type: "material",
            description_ar: "بلاط رخام",
            description_en: "Marble",
            unit: "م²",
            quantity: 1,
            waste_pct: 0,
            unit_price: 0, // Missing supplier price!
          },
        ],
      },
    ];

    const offers = inspectSupplierQuotesTool({
      quotes: [{ id: "q1", supplier_name: "مصنع الخرسانة", quote_no: "SQ-1", status: "quoted", vat_included: false }],
      quoteItems: [
        {
          id: "qi1",
          quote_id: "q1",
          specification: "خرسانة جاهزة 40 MPa",
          pricing_unit: "م³",
          unit_price: 248,
          original_unit_price: 248,
          tax_basis: "excluded",
          conditional_charges: [{ label: "رسوم ضخ", amount: 35 }],
        },
      ],
    });

    const targetRows: FullBoqRowInput[] = [
      { id: "b-raft", item_no: "03.01", description_ar: "لبشة خرسانية 40 MPa", unit: "م³", quantity: 100 },
      { id: "b-gap", item_no: "09.01", description_ar: "بلاط رخام خاص", unit: "م²", quantity: 50 },
      { id: "b-man", item_no: "09.02", description_ar: "دهان يدوي", unit: "م²", quantity: 20, manual_unit_price: 45, rate_source: "manual" },
    ];

    const prevNoPump = await generatePricingBatchPreview({
      projectId: "proj-prev-1",
      userId: "user-1",
      targetBoqItems: targetRows,
      paAnalyzedIds: new Set(),
      quoteOffers: offers,
      markups: { indirect_pct: 1, overhead_pct: 1, risk_pct: 1, profit_pct: 1, pricing_policy: "additive_v2", round_up_rate: true },
      templates,
    });
    expect(prevNoPump.readyCount).toBe(1);
    expect(prevNoPump.missingPriceCount).toBe(1); // Missing price NOT treated as 0
    expect(prevNoPump.excludedCount).toBe(1); // Manual item protected
    const raftNoPump = prevNoPump.items.find((i) => i.boqItemId === "b-raft")!;
    expect(raftNoPump.directUnitCost).toBe(248);
    expect(raftNoPump.sellingUnitRate).toBe(258);
    expect(raftNoPump.lineTotalSelling).toBe(25800);

    // Optional pumping +35 -> direct becomes 283
    const prevWithPump = await generatePricingBatchPreview({
      projectId: "proj-prev-1",
      userId: "user-1",
      targetBoqItems: [targetRows[0]!],
      paAnalyzedIds: new Set(),
      quoteOffers: offers,
      includePumpingByItemId: { "b-raft": true },
      templates,
    });
    expect(prevWithPump.items[0]!.directUnitCost).toBe(283);
  });

  it("4. Limited Batch Apply, Resumable Retry (no duplicates) & Rollback protecting colleague manual edits", async () => {
    installInMemoryDbBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-exec-1", name: "Exec Batch Project", user_id: "user-1" });
    await estimationClient.from("boq_items").insert([
      { id: "b-e1", project_id: "proj-exec-1", user_id: "user-1", item_no: "03.01", description_ar: "لبشة خرسانية 40 MPa", unit: "م³", quantity: 100, pricing_status: "unpriced", rate_source: "none" },
      { id: "b-e2", project_id: "proj-exec-1", user_id: "user-1", item_no: "03.02", description_ar: "لبشة خرسانية ثانية 40 MPa", unit: "م³", quantity: 50, pricing_status: "unpriced", rate_source: "none" },
    ]);

    const templates: BreakdownTemplate[] = [
      {
        id: "tpl-raft-exec",
        code: "03-RAFT-40",
        division: "Div. 03",
        title_ar: "لبشة خرسانية 40 MPa",
        title_en: "Raft 40 MPa",
        description_ar: "لبشة",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        unit: "م³",
        items: [
          { id: "x1", resource_type: "material", description_ar: "خرسانة 40", description_en: "Concrete", unit: "م³", quantity: 1, waste_pct: 0, unit_price: 248 },
        ],
      },
    ];

    const preview = await generatePricingBatchPreview({
      projectId: "proj-exec-1",
      userId: "user-1",
      targetBoqItems: [
        { id: "b-e1", item_no: "03.01", description_ar: "لبشة خرسانية 40 MPa", unit: "م³", quantity: 100 },
        { id: "b-e2", item_no: "03.02", description_ar: "لبشة خرسانية ثانية 40 MPa", unit: "م³", quantity: 50 },
      ],
      paAnalyzedIds: new Set(),
      templates,
    });

    // Simulate interruption at item #1 -> item #0 succeeds, item #1 fails
    const partial = await applyPricingBatch({
      batchId: preview.batchId,
      previewId: preview.previewId,
      projectId: "proj-exec-1",
      userId: "user-1",
      templates,
      simulateFailAtIndex: 1,
    });
    expect(partial.status).toBe("partial_failed");
    expect(partial.appliedCount).toBe(1);
    expect(partial.failedCount).toBe(1);

    // Resume same batch -> skips already-applied item #0 (no duplicates!), completes item #1
    const resumed = await applyPricingBatch({
      batchId: preview.batchId,
      previewId: preview.previewId,
      projectId: "proj-exec-1",
      userId: "user-1",
      templates,
    });
    expect(resumed.status).toBe("completed");
    expect(resumed.skippedAlreadyAppliedCount).toBe(1);
    expect(resumed.appliedCount).toBe(1);

    // Simulate colleague editing b-e2's PA row after recall
    const { data: paE2 } = await estimationClient
      .from("price_analysis_items")
      .select("id")
      .eq("boq_item_id", "b-e2");
    await estimationClient
      .from("price_analysis_items")
      .update({ manually_modified_after_recall: true, unit_price: 265 } as any)
      .eq("id", paE2![0]!.id);

    // Rollback deletes untouched b-e1 row & protects colleague-modified b-e2 row
    const rb = await rollbackAiPricingBatch({ batchId: preview.batchId, projectId: "proj-exec-1" });
    expect(rb.deletedRowsCount).toBe(1);
    expect(rb.preservedModifiedRowsCount).toBe(1);

    const { data: boq1After } = await estimationClient
      .from("boq_items")
      .select("pricing_status")
      .eq("id", "b-e1")
      .single();
    expect(boq1After?.pricing_status).toBe("unpriced");
  });

  it("5. SQL Migration 000015 defines ai_chat_sessions, ai_chat_messages, ai_pricing_batches, ai_pricing_batch_items, diagnostics & RLS", () => {
    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261129000015_ai_chat_sessions_and_pricing_batches.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.ai_chat_sessions");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.ai_chat_messages");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.ai_pricing_batches");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.ai_pricing_batch_items");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.ai_provider_diagnostics");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
  });

  it("6. Multi-Agent AI Provider Settings keep raw keys out of snapshots, support instant switching, & pass Migration 000016", async () => {
    const tmpVaultPath = path.join(process.cwd(), "data", `test-vault-${Date.now()}.local.json`);
    try {
      const geminiSecret = "AIzaTestSecretKey9876543210ABC";
      const claudeSecret = "sk-ant-TestClaudeKey1122334455XYZ";

      // Register Gemini
      const snap1 = await upsertAiProviderSettingsServerStore({
        provider: "gemini",
        model: "gemini-2.5-pro",
        apiKey: geminiSecret,
        activate: true,
        vaultFilePath: tmpVaultPath,
      });
      expect(snap1.activeProvider).toBe("gemini");
      expect(JSON.stringify(snap1)).not.toContain(geminiSecret);
      const gemProf = snap1.profiles.find((p) => p.provider === "gemini")!;
      expect(gemProf.hasApiKey).toBe(true);
      expect(gemProf.keyHint).toBe("AIza••••0ABC");

      // Register Claude and activate it
      const snap2 = await upsertAiProviderSettingsServerStore({
        provider: "anthropic",
        model: "claude-sonnet-4-20250514",
        apiKey: claudeSecret,
        activate: true,
        vaultFilePath: tmpVaultPath,
      });
      expect(snap2.activeProvider).toBe("anthropic");
      expect(JSON.stringify(snap2)).not.toContain(claudeSecret);

      // Runtime resolution picks active Claude server-side with full secret
      const runtimeClaude = await resolveRuntimeAiExecutionConfig({ vaultFilePath: tmpVaultPath });
      expect(runtimeClaude.provider).toBe("anthropic");
      expect(runtimeClaude.apiKey).toBe(claudeSecret);
      expect(runtimeClaude.source).toBe("saved_profile");

      // Instant 1-click switch back to Gemini preserves Gemini's saved secret without re-entering
      const snap3 = await switchActiveAiProviderServerStore({
        provider: "gemini",
        vaultFilePath: tmpVaultPath,
      });
      expect(snap3.activeProvider).toBe("gemini");
      const runtimeGemini = await resolveRuntimeAiExecutionConfig({ vaultFilePath: tmpVaultPath });
      expect(runtimeGemini.provider).toBe("gemini");
      expect(runtimeGemini.apiKey).toBe(geminiSecret);

      // Delete Claude key leaves Gemini untouched
      await deleteAiProviderKeyServerStore({ provider: "anthropic", vaultFilePath: tmpVaultPath });
      const snap4 = await getAiProviderSettingsSnapshotServerStore({ vaultFilePath: tmpVaultPath });
      expect(snap4.profiles.find((p) => p.provider === "anthropic")?.hasApiKey).toBe(false);
      expect(snap4.profiles.find((p) => p.provider === "gemini")?.hasApiKey).toBe(true);

      // Base URL security guard & secret redaction checks
      expect(() => validateProviderBaseUrl("openai_compatible", "http://169.254.169.254/latest")).toThrow();
      expect(validateProviderBaseUrl("openai_compatible", "http://127.0.0.1:11434/v1/chat/completions")).toContain(
        "127.0.0.1",
      );
      expect(redactSecretsFromText(`Error with ${claudeSecret} and gsk_AbCdEfGhIjKlMnOpQrSt`)).not.toContain(
        claudeSecret,
      );

      // Migration 000016 enforces server-only secret vault
      const mig16 = fs.readFileSync(
        path.join(process.cwd(), "supabase", "migrations", "20261130000016_ai_provider_profiles_and_secrets.sql"),
        "utf8",
      );
      expect(mig16).toContain("CREATE TABLE IF NOT EXISTS public.ai_provider_profiles");
      expect(mig16).toContain("CREATE TABLE IF NOT EXISTS public.ai_provider_secrets");
      expect(mig16).toContain("REVOKE ALL ON TABLE public.ai_provider_secrets FROM authenticated");
      expect(mig16).toContain("upsert_user_ai_provider_config");
    } finally {
      if (fs.existsSync(tmpVaultPath)) fs.unlinkSync(tmpVaultPath);
    }
  });
});
