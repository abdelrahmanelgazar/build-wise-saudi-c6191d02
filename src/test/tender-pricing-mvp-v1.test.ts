import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeQuoteLinePricing,
  validateTriageLineForFinancialSave,
} from "@/lib/quote-document-extractor";
import {
  backfillLegacyQuoteDocuments,
  cleanupOrphanedQuoteDocuments,
  clearLocalIdempotencyLedgerForTest,
  saveUnifiedResourceAndQuote,
} from "@/lib/quote-document-service";
import { clearManualPriceForBoqItem, syncBoqItemBreakdownFromPa } from "@/lib/pa-sync";
import { getSubmittedTenderSnapshot, submitTenderVersion } from "@/lib/client-tender-service";
import { uploadQuoteDocumentAttachment } from "@/lib/submission-storage";
import {
  applyTemplateRecallBatch,
  rollbackTemplateRecallBatch,
} from "@/lib/boq-recall-service";
import { computeMaterialSplitCosts, computePricingPhase2, roundTo } from "@/lib/estimation-calc";
import { estimationClient } from "@/lib/estimation-client";
import type { BreakdownTemplate } from "@/lib/breakdown-library";
import { executeLocalQuery } from "../../scripts/local-estimation-query";

function installInMemoryLocalQueryBridge() {
  let memStore = JSON.stringify({});
  const read = () => memStore;
  const write = (d: string) => {
    memStore = d;
  };
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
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
  return spy;
}

describe("TENDER_PRICING_MVP_EXECUTION_PLAN_V1 Full 100/100 Gate Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("1. §4 Financial Test: Conditional Pumping (248 + 35 = 283) & No Double Counting on Pump-Inclusive Package", () => {
    const withPumping = computeQuoteLinePricing({
      packPrice: 248,
      packSize: 1,
      taxBasis: "excluded",
      conditionalCharges: [
        { label: "رسوم ضخ (Pumping)", amount: 35, unit: "م³", appliesByDefault: true },
      ],
      selectedBy: "estimator-1",
    });
    expect(withPumping.originalUnitPrice).toBe(248);
    expect(withPumping.conditionalUnitAddon).toBe(35);
    expect(withPumping.comparisonUnitRate).toBe(283);
    expect(withPumping.selectedBy).toBe("estimator-1");

    // When supplier package already includes pumping, pumping fee must NOT be double counted
    const inclusivePkg = computeQuoteLinePricing({
      packPrice: 248,
      packSize: 1,
      taxBasis: "excluded",
      conditionalCharges: [
        { label: "رسوم ضخ (Pumping)", amount: 35, unit: "م³", appliesByDefault: true },
      ],
      supplierPackageAlreadyIncludesPumping: true,
      selectedBy: "estimator-1",
    });
    expect(inclusivePkg.originalUnitPrice).toBe(248);
    expect(inclusivePkg.conditionalUnitAddon).toBe(0);
    expect(inclusivePkg.comparisonUnitRate).toBe(248);
  });

  it("2. §4 Financial Test: Pack Size & Fixed Order Shipping (100 pcs @ 200 SAR + 50 shipping => 2.00, 2 packs = 450, 2.25/pc)", () => {
    const packPricing = computeQuoteLinePricing({
      packPrice: 200,
      packSize: 100,
      orderPacksCount: 2,
      fixedOrderShippingFee: 50,
      taxBasis: "excluded",
    });
    expect(packPricing.originalUnitPrice).toBe(2.0);
    expect(packPricing.orderTotalPieces).toBe(200);
    expect(packPricing.orderGrandTotal).toBe(450);
    expect(packPricing.deliveredUnitCost).toBe(2.25);
    expect(packPricing.comparisonUnitRate).toBe(2.25);
  });

  it("3. §4 Financial Test: Concrete 248 Waste Reconciliation & 4x1% Additive Selling => 258 x 100 = 25,800", () => {
    const incl = computeMaterialSplitCosts({
      quantity: 1,
      unitPrice: 248,
      wastePct: 5,
      isWasteInclusive: true,
    });
    expect(roundTo(incl.netCost, 2)).toBe(236.19);
    expect(roundTo(incl.wasteCost, 2)).toBe(11.81);
    expect(roundTo(incl.totalCost, 2)).toBe(248.0);

    const excl = computeMaterialSplitCosts({
      quantity: 1,
      unitPrice: 248,
      wastePct: 5,
      isWasteInclusive: false,
    });
    expect(roundTo(excl.wasteCost, 2)).toBe(12.4);
    expect(roundTo(excl.totalCost, 2)).toBe(260.4);

    const selling = computePricingPhase2({
      directUnitCost: 248,
      quantity: 100,
      markups: {
        indirect_pct: 1,
        overhead_pct: 1,
        risk_pct: 1,
        profit_pct: 1,
        pricing_policy: "additive_v2",
        round_up_rate: true,
      },
    });
    expect(roundTo(selling.rawUnitSellingPrice, 2)).toBe(257.92);
    expect(selling.approvedUnitRate).toBe(258);
    expect(selling.lineSellingPrice).toBe(25800);
  });

  it("4. §5 Explicit Triage Approval Gate: blocks 'suggested', 'needs_review', 'excluded', missing location & bank lines", () => {
    expect(
      validateTriageLineForFinancialSave({
        decision: "suggested",
        unitPrice: 248,
        pricingUnit: "م³",
        evidence: { pageNumber: 1, rawText: "x" },
      }).ok,
    ).toBe(false);

    expect(
      validateTriageLineForFinancialSave({
        decision: "needs_review",
        unitPrice: 248,
        pricingUnit: "م³",
        evidence: { pageNumber: 1, rawText: "x" },
      }).ok,
    ).toBe(false);

    expect(
      validateTriageLineForFinancialSave({
        decision: "approved",
        unitPrice: 248,
        pricingUnit: "م³",
        isBankLine: true,
        evidence: { pageNumber: 1, rawText: "x" },
      }).ok,
    ).toBe(false);

    expect(
      validateTriageLineForFinancialSave({
        decision: "approved",
        unitPrice: 248,
        pricingUnit: "م³",
        evidence: { pageNumber: 1, rawText: "Concrete 40 MPa" },
      }).ok,
    ).toBe(true);
  });

  it("5. §3 Unified Save Contract: enforces idempotency replay & rejects reused key with modified payload", async () => {
    installInMemoryLocalQueryBridge();
    clearLocalIdempotencyLedgerForTest();
    const projRes = await estimationClient
      .from("projects")
      .insert({ id: "proj-mvp-1", name: "MVP Test Project", user_id: "user-1" })
      .select("id")
      .single();
    expect(projRes.error).toBeNull();

    const opKey = "op-unified-quote-001";
    const first = await saveUnifiedResourceAndQuote({
      projectId: "proj-mvp-1",
      workspaceId: "user-1",
      userId: "user-1",
      idempotencyKey: opKey,
      quote: {
        supplierName: "مصنع الخرسانة المعتمد",
        quoteNo: "Q-MVP-1",
      },
      items: [
        {
          id: "l1",
          decision: "approved",
          specification: "Ready Mix Concrete 40 MPa",
          pricingUnit: "م³",
          resourceType: "material",
          packSize: 1,
          packPrice: 248,
          originalUnitPrice: 248,
          taxBasis: "excluded",
          evidence: { pageNumber: 1, rowNumber: 3, rawText: "Ready Mix Concrete 40 MPa" },
        },
        {
          id: "l2-excluded",
          decision: "needs_review",
          specification: "Ambiguous Item",
          pricingUnit: "م³",
          resourceType: "material",
          packSize: 1,
          packPrice: 999,
          originalUnitPrice: 999,
          taxBasis: "unknown",
          evidence: { pageNumber: 1, rowNumber: 4, rawText: "Ambiguous Item" },
        },
      ],
    });

    expect(first.idempotentReplay).toBe(false);
    expect(first.savedItemsCount).toBe(1); // Only explicit "approved" item saved

    // Exact replay with same key & payload returns previous result without creating duplicates
    const replay = await saveUnifiedResourceAndQuote({
      projectId: "proj-mvp-1",
      workspaceId: "user-1",
      userId: "user-1",
      idempotencyKey: opKey,
      quote: {
        supplierName: "مصنع الخرسانة المعتمد",
        quoteNo: "Q-MVP-1",
      },
      items: [
        {
          id: "l1",
          decision: "approved",
          specification: "Ready Mix Concrete 40 MPa",
          pricingUnit: "م³",
          resourceType: "material",
          packSize: 1,
          packPrice: 248,
          originalUnitPrice: 248,
          taxBasis: "excluded",
          evidence: { pageNumber: 1, rowNumber: 3, rawText: "Ready Mix Concrete 40 MPa" },
        },
      ],
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.quoteId).toBe(first.quoteId);

    // Reusing same key with DIFFERENT payload throws IDEMPOTENCY_CONFLICT
    await expect(
      saveUnifiedResourceAndQuote({
        projectId: "proj-mvp-1",
        workspaceId: "user-1",
        userId: "user-1",
        idempotencyKey: opKey,
        quote: {
          supplierName: "مصنع الخرسانة المعتمد",
          quoteNo: "Q-MVP-1",
        },
        items: [
          {
            id: "l1",
            decision: "approved",
            specification: "Ready Mix Concrete 40 MPa",
            pricingUnit: "م³",
            resourceType: "material",
            packSize: 1,
            packPrice: 300,
            originalUnitPrice: 300,
            taxBasis: "excluded",
            evidence: { pageNumber: 1, rowNumber: 3, rawText: "Changed Price" },
          },
        ],
      }),
    ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
  });

  it("6. §4 Delete Last Resource & §6 BOQ Template Recall + Non-Duplicating Re-import + Batch Rollback", async () => {
    installInMemoryLocalQueryBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-mvp-1", name: "MVP Test Project", user_id: "user-1" });
    await estimationClient.from("boq_items").insert({
      id: "boq-mvp-1",
      project_id: "proj-mvp-1",
      user_id: "user-1",
      item_no: "03.01",
      description_ar: "لبشة خرسانية مسلحة 40 MPa",
      unit: "م³",
      quantity: 100,
      pricing_status: "unpriced",
      rate_source: "none",
      sort_order: 1,
    });

    const templates: BreakdownTemplate[] = [
      {
        id: "tpl-raft",
        code: "03-RAFT-40",
        division: "Div. 03 - Concrete",
        title_ar: "لبشة خرسانية 40 MPa",
        title_en: "Raft 40 MPa",
        description_ar: "توريد وصب لبشة",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        unit: "م³",
        items: [
          {
            id: "m1",
            resource_type: "material",
            description_ar: "خرسانة 40 MPa",
            description_en: "Concrete 40",
            unit: "م³",
            quantity: 1,
            waste_pct: 5,
            unit_price: 236.19,
          },
        ],
      },
    ];

    const recall1 = await applyTemplateRecallBatch({
      projectId: "proj-mvp-1",
      userId: "user-1",
      targets: [{ boqItemId: "boq-mvp-1", templateCode: "03-RAFT-40" }],
      templates,
    });
    expect(recall1.appliedCount).toBe(1);
    expect(recall1.insertedRowsCount).toBe(1);

    // Re-running recall on already analyzed item must NOT duplicate resources
    const recall2 = await applyTemplateRecallBatch({
      projectId: "proj-mvp-1",
      userId: "user-1",
      targets: [{ boqItemId: "boq-mvp-1", templateCode: "03-RAFT-40" }],
      templates,
    });
    expect(recall2.appliedCount).toBe(0);
    expect(recall2.skippedManualOrExistingCount).toBe(1);

    // Rollback deletes the recalled row and resets BOQ item back to 'unpriced'
    const rollback = await rollbackTemplateRecallBatch({
      projectId: "proj-mvp-1",
      recallBatchId: recall1.recallBatchId,
    });
    expect(rollback.deletedRowsCount).toBe(1);
    expect(rollback.resyncedBoqItemsCount).toBe(1);

    const { data: afterBoq } = await estimationClient
      .from("boq_items")
      .select("pricing_status, rate_source, material_cost")
      .eq("id", "boq-mvp-1")
      .single();
    expect(afterBoq?.pricing_status).toBe("unpriced");
    expect(afterBoq?.rate_source).toBe("none");
    expect(Number(afterBoq?.material_cost ?? 0)).toBe(0);
  });

  it("7. SQL Migration 000013 defines request_payload_hash, original_unit_price, fixed_order_fee & recall_batch_id", () => {
    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261129000013_unified_quote_contract_and_boq_recall_rpc.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("request_payload_hash");
    expect(sql).toContain("IDEMPOTENCY_CONFLICT");
    expect(sql).toContain("original_unit_price");
    expect(sql).toContain("fixed_order_fee");
    expect(sql).toContain("recall_batch_id");
    expect(sql).toContain("manually_modified_after_recall");
  });

  it("8. §4 Manual Rate Independence: preserves explicit manual price when PA rows are empty & resets to unpriced on manual clear", async () => {
    installInMemoryLocalQueryBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-man-1", name: "Manual Test Project", user_id: "user-1" });
    await estimationClient.from("boq_items").insert({
      id: "boq-manual-1",
      project_id: "proj-man-1",
      user_id: "user-1",
      item_no: "09.02",
      description_ar: "أعمال دهان يدوي التسعير",
      unit: "م²",
      quantity: 50,
      manual_unit_price: 310,
      pricing_status: "priced",
      rate_source: "manual",
      sort_order: 1,
    });

    // Even with 0 price_analysis_items rows, explicit manual_unit_price keeps status='priced' and rate_source='manual'
    const res1 = await syncBoqItemBreakdownFromPa("boq-manual-1");
    expect(res1.rate_source).toBe("manual");
    expect(res1.pricing_status).toBe("priced");

    // Clearing explicit manual price reverts to 'unpriced' & 'none'
    await clearManualPriceForBoqItem("boq-manual-1");
    const { data: cleared } = await estimationClient
      .from("boq_items")
      .select("pricing_status, rate_source")
      .eq("id", "boq-manual-1")
      .single();
    expect(cleared?.pricing_status).toBe("unpriced");
    expect(cleared?.rate_source).toBe("none");
  });

  it("9. §7 Week 4 Submitted Snapshot Immutability: quote price change after submission leaves submitted snapshot values intact", async () => {
    installInMemoryLocalQueryBridge();
    const { data: u } = await estimationClient.auth.getUser();
    const uid = u.user?.id ?? "local-user";

    await estimationClient.from("projects").insert({
      id: "proj-snap-1",
      name: "Snapshot Project",
      user_id: uid,
    });
    await estimationClient.from("tenders").insert({
      id: "tender-snap-1",
      project_id: "proj-snap-1",
      tender_no: "T-SNAP-01",
      title: "منافسة اختبار اللقطة",
      status: "in_pricing",
      pricing_version: 1,
    } as any);
    await estimationClient.from("boq_items").insert({
      id: "boq-snap-1",
      project_id: "proj-snap-1",
      tender_id: "tender-snap-1",
      user_id: uid,
      item_no: "03.10",
      description_ar: "خرسانة مسلحة 40 MPa",
      unit: "م³",
      quantity: 10,
      material_cost: 248,
      labor_cost: 0,
      equipment_cost: 0,
      subcontractor_cost: 0,
      pricing_status: "priced",
      rate_source: "analysis",
      sort_order: 1,
    });
    await estimationClient.from("price_analysis_items").insert({
      id: "pa-snap-1",
      boq_item_id: "boq-snap-1",
      project_id: "proj-snap-1",
      user_id: uid,
      resource_type: "material",
      description_ar: "خرسانة 40 MPa",
      unit: "م³",
      quantity: 1,
      unit_price: 248,
      waste_pct: 0,
      sort_order: 1,
    });

    const paMap = new Map([
      [
        "boq-snap-1",
        [
          {
            resource_type: "material" as const,
            description_ar: "خرسانة 40 MPa",
            unit: "م³",
            quantity: 1,
            unit_price: 248,
            waste_pct: 0,
          },
        ],
      ],
    ]);

    const sub = await submitTenderVersion({
      tenderId: "tender-snap-1",
      projectId: "proj-snap-1",
      idempotencyKey: "sub-snap-v1",
      userId: uid,
      boqItems: [
        {
          id: "boq-snap-1",
          item_no: "03.10",
          description_ar: "خرسانة مسلحة 40 MPa",
          unit: "م³",
          quantity: 10,
          is_group: false,
          rate_source: "analysis",
          material_cost: 248,
        },
      ],
      paItemsByBoqId: paMap,
    });
    expect(sub.versionNo).toBe(1);
    expect(sub.totalDirectCost).toBe(2480);

    // Revise live quote & draft PA price AFTER submission (248 -> 300)
    await estimationClient
      .from("price_analysis_items")
      .update({ unit_price: 300 })
      .eq("id", "pa-snap-1");
    await syncBoqItemBreakdownFromPa("boq-snap-1");

    // Re-reading submitted tender snapshot must return original v1 submitted direct cost (2480), NOT 3000
    const snapshot = getSubmittedTenderSnapshot("tender-snap-1", 1);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.items.length).toBe(1);
    expect(snapshot!.totalDirectCost).toBe(2480);
    expect(snapshot!.items[0]!.approvedUnitRate).toBe(sub.items[0]!.approvedUnitRate);
  });

  it("10. §3 Line 25 & 27 Legacy Backfill + Orphan Staged Cleanup + SQL Migration 000014", async () => {
    installInMemoryLocalQueryBridge();
    await estimationClient
      .from("projects")
      .insert({ id: "proj-backfill-1", name: "Backfill Project", user_id: "user-1" });

    // Create 1 valid legacy attachment via local artifact store and 1 missing legacy reference
    const fakePdf = new File(["PDF quote bytes"], "legacy-offer.pdf", { type: "application/pdf" });
    // polyfill arrayBuffer if jsdom File lacks it
    if (typeof fakePdf.arrayBuffer !== "function") {
      Object.defineProperty(fakePdf, "arrayBuffer", {
        value: async () => new TextEncoder().encode("PDF quote bytes").buffer,
      });
    }
    const uploaded = await uploadQuoteDocumentAttachment({
      projectId: "proj-backfill-1",
      quoteId: "q-leg-valid",
      file: fakePdf,
    });

    const deliveryWithValid = `تسليم موقع | مرفق: ${uploaded.storagePath} (${uploaded.sha256.slice(0, 10)})`;
    const deliveryWithMissing = `تسليم موقع | مرفق: local://quotes/proj-backfill-1/q-leg-missing/gone.pdf (deadbeef00)`;

    await estimationClient.from("supplier_quotes").insert([
      {
        id: "q-leg-valid",
        workspace_id: "user-1",
        project_id: "proj-backfill-1",
        supplier_name: "مورد قديم صالح",
        quote_no: "LEG-1",
        delivery_terms: deliveryWithValid,
        status: "quoted",
      },
      {
        id: "q-leg-missing",
        workspace_id: "user-1",
        project_id: "proj-backfill-1",
        supplier_name: "مورد قديم مفقود",
        quote_no: "LEG-2",
        delivery_terms: deliveryWithMissing,
        status: "quoted",
      },
    ]);

    const summary = await backfillLegacyQuoteDocuments({
      projectId: "proj-backfill-1",
      workspaceId: "user-1",
      userId: "user-1",
    });
    expect(summary.scannedQuotesCount).toBe(2);
    expect(summary.migratedCount).toBe(1);
    expect(summary.missingOriginalCount).toBe(1);
    expect(summary.missingOriginals[0]!.label).toBe("يتطلب استعادة الأصل");

    // Re-running backfill is idempotent and leaves delivery_terms untouched
    const summary2 = await backfillLegacyQuoteDocuments({
      projectId: "proj-backfill-1",
      workspaceId: "user-1",
      userId: "user-1",
    });
    expect(summary2.skippedAlreadyMigratedCount).toBe(2);
    expect(summary2.migratedCount).toBe(0);

    const { data: qValidAfter } = await estimationClient
      .from("supplier_quotes")
      .select("delivery_terms")
      .eq("id", "q-leg-valid")
      .single();
    expect(qValidAfter?.delivery_terms).toBe(deliveryWithValid);

    // Seed an expired staged document with no live quote_id -> cleanup marks it orphaned
    const oldIso = new Date(Date.now() - 48 * 3600_000).toISOString();
    await estimationClient.from("supplier_quote_documents").insert({
      id: "doc-orphan-1",
      workspace_id: "user-1",
      project_id: "proj-backfill-1",
      quote_id: null,
      object_key: "staging/proj-backfill-1/abandoned.pdf",
      original_file_name: "abandoned.pdf",
      file_sha256: "00001111",
      upload_status: "staged",
      created_at: oldIso,
    });

    const cleanup = await cleanupOrphanedQuoteDocuments({
      projectId: "proj-backfill-1",
      olderThanHours: 24,
    });
    expect(cleanup.markedOrphanedCount).toBe(1);
    expect(cleanup.orphanedObjectKeys).toContain("staging/proj-backfill-1/abandoned.pdf");

    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261129000014_quote_document_maintenance_rpc.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.cleanup_orphaned_quote_documents");
    expect(sql).toContain("'orphaned'");
  });
});
