import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectAndRedactBankAccount,
  triageQuoteDocumentText,
} from "@/lib/quote-document-extractor";
import {
  translateTechnicalCommercialLine,
  verifyTranslationNumericIntegrity,
} from "@/lib/quote-translator";
import {
  extractBoqEngineeringProfile,
  matchBoqItemToTemplates,
  matchImportedBoqBatch,
} from "@/lib/boq-matching-engine";
import { computeMaterialSplitCosts, computePricingPhase2, roundTo } from "@/lib/estimation-calc";
import {
  inferResourceTypeFromText,
  inspectLegacyQuoteAttachment,
  readRolloutFeatureGates,
  writeRolloutFeatureGates,
} from "@/lib/quote-document-service";
import type { BreakdownTemplate } from "@/lib/breakdown-library";

describe("QUOTE_SCAN_TRANSLATION_AND_BOQ_MATCHING_PLAN Acceptance Suite", () => {
  it("1. Quote Scan Triage & IBAN Redaction: redacts IBAN (incl. split 2-line & Arabic numerals), keeps valid long product codes, deduplicates headers", () => {
    const triaged = triageQuoteDocumentText({
      fileName: "concrete-quote-2pages.pdf",
      sha256: "sha-quote-test-001",
      pages: [
        {
          pageNumber: 1,
          text: [
            "المورد: شركة الخرسانة الحديثة",
            "غير شامل الضريبة",
            "الوصف | الوحدة | الكمية | السعر",
            "PRD998877665544 خرسانة جاهزة C40 | م3 | 120 | 248.00",
            "الضخ مستثنى من السعر، رسم ضخ +35 ر.س/م3 عند الطلب",
            "الآيبان البنكي:",
            "SA03 8000 0000 6080 1016 7519",
          ].join("\n"),
        },
        {
          pageNumber: 2,
          text: [
            "الوصف | الوحدة | الكمية | السعر",
            "الإجمالي | م3 | 120 | 29760.00",
          ].join("\n"),
        },
      ],
    });

    // Zero bank lines approved; IBAN is redacted & excluded
    const bankLines = triaged.triageLines.filter((l) => l.isBankAccountRedacted);
    expect(bankLines.length).toBeGreaterThanOrEqual(1);
    expect(bankLines.every((l) => !l.approvedForSave && l.bucket === "summary_or_excluded")).toBe(true);
    expect(bankLines.some((l) => l.redactedOriginalText.includes("[محجوب"))).toBe(true);

    // Valid long product code in priced item row is preserved & approved
    const approvedItems = triaged.triageLines.filter((l) => l.approvedForSave);
    expect(approvedItems.length).toBe(1);
    expect(approvedItems[0]!.productCode).toBe("PRD998877665544");

    // Terms & conditional charges bucket
    expect(triaged.counts.terms_and_charges).toBeGreaterThanOrEqual(1);

    // Repeated table header on page 2 is excluded
    expect(
      triaged.triageLines.some(
        (l) => l.evidence.pageNumber === 2 && l.bucket === "summary_or_excluded" && l.bucketReason.includes("مكرر"),
      ),
    ).toBe(true);

    // Standalone Arabic-Indic IBAN redaction check
    const arIban = detectAndRedactBankAccount("SA٠٣ ٨٠٠٠ ٠٠٠٠ ٦٠٨٠ ١٠١٦ ٧٥١٩");
    expect(arIban.isBankLine).toBe(true);
    expect(arIban.redactedText).toContain("[محجوب");
  });

  it("2. Technical & Commercial Translation: exact glossary output, numeric lock & bank-line exclusion", () => {
    const res = translateTechnicalCommercialLine({
      text: "Supply only, delivered to site. Pumping excluded. Minimum order 50 m³",
      targetLang: "ar",
    });

    expect(res.verificationStatus).toBe("verified");
    expect(res.translatedText).toBe(
      "توريد فقط مع التوصيل إلى الموقع. الضخ مستثنى من السعر. الحد الأدنى للطلب 50 م³",
    );
    expect(res.lockedTokens).toContain("50");

    // Numeric mismatch detection blocks approval
    const badCheck = verifyTranslationNumericIntegrity(
      "Minimum order 50 m³ at 245 SAR",
      "الحد الأدنى للطلب 500 م³ بسعر 245 ر.س",
    );
    expect(badCheck.valid).toBe(false);
    expect(badCheck.missingTokens).toContain("50");
    expect(badCheck.unexpectedTokens).toContain("500");

    // Redacted bank lines must never be translated
    const bankBlocked = translateTechnicalCommercialLine({
      text: "الآيبان: [محجوب - IBAN]",
      targetLang: "en",
    });
    expect(bankBlocked.blockedByBankRedaction).toBe(true);
    expect(bankBlocked.verificationStatus).toBe("needs_review");
  });

  it("3. Engineering BOQ Matching Distinction Test: Retaining Wall 40 MPa Fair-Faced vs Raft 40 MPa vs Concrete Supply 40 MPa", () => {
    const sampleTemplates: BreakdownTemplate[] = [
      {
        id: "tpl-retaining-wall-no-rebar",
        code: "03-31-RW-40",
        division: "Div. 03 - Concrete",
        title_ar: "حائط استنادي خرساني 40 MPa بوجه ظاهر (بدون حديد تسليح)",
        title_en: "Fair-faced Concrete Retaining Wall 40 MPa (rebar excluded)",
        description_ar: "صب وشدات خرسانة بوجه ظاهر غير شامل حديد التسليح",
        unit: "م³",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        items: [
          {
            id: "i1",
            resource_type: "material",
            description_ar: "خرسانة جاهزة 40 MPa",
            description_en: "Ready Mix 40 MPa",
            unit: "م³",
            quantity: 1.05,
            unit_price: 250,
          },
        ],
      },
      {
        id: "tpl-raft-40",
        code: "03-31-RAFT-40",
        division: "Div. 03 - Concrete",
        title_ar: "لبشة خرسانية مسلحة 40 MPa",
        title_en: "Reinforced Concrete Raft Foundation 40 MPa",
        description_ar: "توريد وصب وتسليح لبشة خرسانية",
        unit: "م³",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        items: [
          {
            id: "i2",
            resource_type: "material",
            description_ar: "حديد تسليح",
            description_en: "Rebar",
            unit: "كجم",
            quantity: 110,
            unit_price: 2.8,
          },
        ],
      },
      {
        id: "tpl-supply-40",
        code: "03-31-SUP-40",
        division: "Div. 03 - Concrete",
        title_ar: "توريد خرسانة جاهزة 40 MPa فقط",
        title_en: "Ready Mix Concrete 40 MPa Supply Only",
        description_ar: "توريد فقط للموقع",
        unit: "م³",
        description_en: "",
        recommended_overhead_pct: 5,
        recommended_profit_pct: 15,
        recommended_risk_pct: 3,
        items: [
          {
            id: "i3",
            resource_type: "material",
            description_ar: "خرسانة جاهزة 40 MPa",
            description_en: "Ready Mix 40 MPa",
            unit: "م³",
            quantity: 1,
            unit_price: 245,
          },
        ],
      },
    ];

    const wallProfile = extractBoqEngineeringProfile({
      descriptionAr: "حائط استنادي مسلح 40 MPa بوجه ظاهر",
      unit: "م³",
    });
    expect(wallProfile.elementType).toBe("retaining_wall");
    expect(wallProfile.concreteGradeMpa).toBe(40);
    expect(wallProfile.finishType).toBe("fair_faced");
    expect(wallProfile.scope).toBe("supply_and_install");

    const wallMatch = matchBoqItemToTemplates(
      {
        boqItemId: "boq-wall",
        itemNo: "03.01",
        descriptionAr: "حائط استنادي مسلح 40 MPa بوجه ظاهر",
        unit: "م³",
      },
    );
    expect(wallMatch.topCandidates.length).toBeLessThanOrEqual(3);

    // Against sampleTemplates: retaining wall matches retaining wall template and flags rebar exclusion!
    const strictWallMatch = matchBoqItemToTemplates({
      boqItemId: "boq-wall",
      itemNo: "03.01",
      descriptionAr: "حائط استنادي مسلح 40 MPa بوجه ظاهر",
      unit: "م³",
      templates: sampleTemplates,
    });
    expect(strictWallMatch.selectedCandidate?.templateCode).toBe("03-31-RW-40");
    expect(strictWallMatch.decisionStatus).toBe("needs_review");
    expect(strictWallMatch.selectedCandidate?.conflicts.some((c) => c.includes("حديد التسليح"))).toBe(true);

    // Raft matches Raft (high confidence auto-ready)
    const raftMatch = matchBoqItemToTemplates({
      boqItemId: "boq-raft",
      itemNo: "03.02",
      descriptionAr: "لبشة خرسانية مسلحة 40 MPa",
      unit: "م³",
      templates: sampleTemplates,
    });
    expect(raftMatch.selectedCandidate?.templateCode).toBe("03-31-RAFT-40");
    expect(raftMatch.decisionStatus).toBe("auto_recalled_ready");

    // Concrete supply matches Supply Only (NOT Raft or Retaining Wall)
    const supplyMatch = matchBoqItemToTemplates({
      boqItemId: "boq-sup",
      itemNo: "03.03",
      descriptionAr: "توريد خرسانة جاهزة 40 MPa فقط",
      unit: "م³",
      templates: sampleTemplates,
    });
    expect(supplyMatch.selectedCandidate?.templateCode).toBe("03-31-SUP-40");
    expect(supplyMatch.decisionStatus).toBe("auto_recalled_ready");

    // Batch matching excludes headings/totals and protects existing manual analyses
    const batch = matchImportedBoqBatch(
      [
        { id: "g1", item_no: "03", description_ar: "أعمال الخرسانة", unit: "", is_group: true },
        { id: "t1", item_no: "", description_ar: "الإجمالي", unit: "", is_group: false },
        {
          id: "m1",
          item_no: "03.04",
          description_ar: "لبشة خرسانية مسلحة 40 MPa",
          unit: "م³",
          hasExistingManualAnalysis: true,
        },
      ],
      sampleTemplates,
    );
    expect(batch.length).toBe(1);
    expect(batch[0]!.decisionStatus).toBe("preserved_manual");
  });

  it("4. SQL Migration 000011 defines triage, translation, matching tables, RLS & atomic save RPC", () => {
    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261129000011_quote_triage_translation_boq_matching.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.quote_scan_triage_lines");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.quote_line_translations");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.boq_matching_decisions");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.save_quote_with_triage_atomic");
  });

  it("5. Pricing Contract (Plan §lines 17-20): Concrete 248 incl/excl waste & 248 + 4x1% => 258 x 100 = 25,800", () => {
    // Inclusive 248 SAR with 5% waste => 236.19 + 11.81 = 248.00
    const incl = computeMaterialSplitCosts({
      quantity: 1,
      unitPrice: 248,
      wastePct: 5,
      isWasteInclusive: true,
    });
    expect(roundTo(incl.netCost, 2)).toBe(236.19);
    expect(roundTo(incl.wasteCost, 2)).toBe(11.81);
    expect(roundTo(incl.totalCost, 2)).toBe(248.0);

    // Exclusive 248 SAR purchase rate & 1 m3 net => 12.40 waste, 260.40 total
    const excl = computeMaterialSplitCosts({
      quantity: 1,
      unitPrice: 248,
      wastePct: 5,
      isWasteInclusive: false,
    });
    expect(roundTo(excl.wasteCost, 2)).toBe(12.4);
    expect(roundTo(excl.totalCost, 2)).toBe(260.4);

    // Direct 248 + 4 markups of 1% each on direct => 2.48 each, 257.92 pre-round, 258 after ROUNDUP, 25,800 total @ 100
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
    expect(roundTo(selling.indirectVal, 2)).toBe(2.48);
    expect(roundTo(selling.overheadVal, 2)).toBe(2.48);
    expect(roundTo(selling.riskVal, 2)).toBe(2.48);
    expect(roundTo(selling.profitVal, 2)).toBe(2.48);
    expect(roundTo(selling.rawUnitSellingPrice, 2)).toBe(257.92);
    expect(selling.approvedUnitRate).toBe(258);
    expect(selling.lineSellingPrice).toBe(25800);
  });

  it("6. Data Model SVG & Plan §8-§10: multi-category resource inference, legacy attachment inventory, feature gates & Migration 000012", () => {
    expect(inferResourceTypeFromText("خرسانة جاهزة 40 MPa")).toBe("material");
    expect(inferResourceTypeFromText("مضخة خرسانة Boom Pump")).toBe("equipment");
    expect(inferResourceTypeFromText("اختبار مكعبات خرسانة Cube Test Lab")).toBe("quality_control");
    expect(inferResourceTypeFromText("مقاول باطن مصنعية حدادة")).toBe("subcontractor");

    const missingLegacy = inspectLegacyQuoteAttachment("تسليم موقع | مرفق: local://quotes/p1/q1/scan.pdf (abc12345)", "q1");
    expect(missingLegacy.status).toBe("missing_original");
    expect(missingLegacy.statusLabelAr).toBe("يتطلب استعادة الأصل");

    const gatesBefore = readRolloutFeatureGates();
    expect(gatesBefore.boqAutoRecallEnabled).toBe(false);
    const updatedGates = writeRolloutFeatureGates({ boqAutoRecallEnabled: true });
    expect(updatedGates.boqAutoRecallEnabled).toBe(true);
    writeRolloutFeatureGates({ boqAutoRecallEnabled: false });

    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261129000012_supplier_quote_documents_and_pricing_contract.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.supplier_quote_documents");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.supplier_quotation_audit_events");
    expect(sql).toContain("idx_supplier_quotes_series_version");
    expect(sql).toContain("save_quote_with_triage_atomic");
  });
});
