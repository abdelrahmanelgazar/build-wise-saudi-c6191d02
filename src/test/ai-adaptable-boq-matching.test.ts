import { describe, expect, it } from "vitest";
import { getAllBreakdownTemplates, type BreakdownTemplate } from "@/lib/breakdown-library";
import {
  extractBoqEngineeringProfile,
  matchBoqItemToTemplates,
} from "@/lib/boq-matching-engine";
import {
  computeCandidateVersionId,
  searchAuthorizedTemplatesForItem,
} from "@/lib/boq-comparison-service";

describe("Adaptable BOQ Matching Plan (Dec 5 Spec)", () => {
  const allTemplates = getAllBreakdownTemplates();

  it("1. Stairs C40 (Arabic & English) ranks Cast-in-Place Stairs C35 ABOVE Column C40 regardless of template order", () => {
    const arRes = matchBoqItemToTemplates({
      boqItemId: "s-ar",
      itemNo: "03-99",
      descriptionAr: "توريد وصب خرسانة مسلحة للسلالم والدرج والبسطات مصبوبة بالموقع C40 شامل الشدة والحديد",
      unit: "م³",
      templates: allTemplates,
    });
    expect(arRes.profile.elementType).toBe("stairs");
    expect(arRes.profile.concreteGradeMpa).toBe(40);
    expect(arRes.topCandidates[0]!.templateCode).toBe("03-30-29-STRC");
    expect(arRes.topCandidates[0]!.structuralVerdict).toBe("adaptable");
    expect(arRes.topCandidates[0]!.pricingReadiness).toBe("requires_resource_update");

    // Reversed template list produces identical top winner
    const enReversed = matchBoqItemToTemplates({
      boqItemId: "s-en",
      itemNo: "03-99-EN",
      descriptionAr: "Cast-in-place reinforced concrete stairs and landings C40 incl. formwork and rebar",
      unit: "m3",
      templates: [...allTemplates].reverse(),
    });
    expect(enReversed.topCandidates[0]!.templateCode).toBe(arRes.topCandidates[0]!.templateCode);
    expect(enReversed.topCandidates[0]!.structuralVerdict).toBe("adaptable");

    // When an equivalent C40 Stairs template IS present, it ranks #1 as "compatible" ahead of C35 "adaptable"
    const stairsC40: BreakdownTemplate = {
      ...allTemplates.find((t) => t.code === "03-30-29-STRC")!,
      id: "stairs-c40-eq",
      code: "03-30-28-STAIR-C40",
      title_ar: "خرسانة سلالم ودرج وبسطات مسلحة مصبوبة بالموقع C40",
      title_en: "Cast-in-Place RC Stairs C40",
      description_ar: "خرسانة مسلحة C40 لقلبات وبسطات السلالم مع التسليح والشدات",
      description_en: "C40 reinforced concrete for stair flights and landings, including rebar and formwork",
    };
    const withC40 = matchBoqItemToTemplates({
      boqItemId: "s-c40",
      itemNo: "03-100",
      descriptionAr: "خرسانة مسلحة للسلالم والدرج مصبوبة بالموقع C40",
      unit: "م³",
      templates: [...allTemplates, stairsC40],
    });
    expect(withC40.topCandidates[0]!.templateCode).toBe("03-30-28-STAIR-C40");
    expect(withC40.topCandidates[0]!.structuralVerdict).toBe("compatible");
    expect(withC40.topCandidates[1]!.structuralVerdict).toBe("adaptable");
    expect(withC40.topCandidates[1]!.pricingReadiness).toBe("requires_resource_update");
  });

  it("2. Distinguishes Marble Stairs, Handrail, Precast Stairs, Concrete Supply-Only & Parent-Header Stairs", () => {
    const marble = matchBoqItemToTemplates({
      boqItemId: "f1",
      itemNo: "09-10",
      descriptionAr: "توريد وتركيب رخام طبيعي للدرج والبسطات نائم وقائم",
      unit: "م²",
      templates: allTemplates,
    });
    expect(marble.profile.elementType).toBe("stairs_finish");
    expect(marble.topCandidates[0]!.templateCode).toBe("09-63-40-STAIRS-MARBLE");
    expect(marble.topCandidates[0]!.structuralVerdict).toBe("compatible");

    const handrail = matchBoqItemToTemplates({
      boqItemId: "m1",
      itemNo: "05-10",
      descriptionAr: "درابزين درج ستانلس ستيل 304 شامل القوائم والتثبيت",
      unit: "م.ط",
      templates: allTemplates,
    });
    expect(handrail.profile.elementType).toBe("handrail");
    expect(handrail.topCandidates[0]!.templateCode).toBe("05-52-13-HANDRAIL-SS");

    const precast = matchBoqItemToTemplates({
      boqItemId: "p1",
      itemNo: "03-41",
      descriptionAr: "سلالم خرسانية مسبقة الصب C40 شاملة الرفع والتركيب",
      unit: "م³",
      templates: allTemplates,
    });
    expect(precast.profile.executionMethod).toBe("precast");
    expect(precast.topCandidates[0]!.templateCode).toBe("03-41-19-STAIRS-PRECAST");

    // Supply word alongside install verbs or negated supply-only must NOT misclassify as supply_only
    const negatedSupply = extractBoqEngineeringProfile({
      descriptionAr: "توريد وصب خرسانة مسلحة للدرج (لا يشمل توريد فقط بل شامل الشدة والحديد)",
      unit: "م³",
    });
    expect(negatedSupply.scope).toBe("supply_and_install");
    expect(negatedSupply.elementType).toBe("stairs");

    // Parent-dependent item inherits elementType from parent section header
    const parentInherited = matchBoqItemToTemplates({
      boqItemId: "par-1",
      itemNo: "03-55",
      descriptionAr: "خرسانة مسلحة مصبوبة بالموقع C40",
      parentDescription: "أعمال السلالم والدرج الخرساني والبسطات",
      unit: "م³",
      templates: allTemplates,
    });
    expect(parentInherited.profile.elementType).toBe("stairs");
    expect(parentInherited.topCandidates[0]!.templateCode).toBe("03-30-29-STRC");
  });

  it("3. Handles UOM basis (m2 vs m3 -> needs_clarification), C35/45 vs 35 MPa, Full-Library Search & Company Isolation", () => {
    // m² BOQ vs m³ template must NEVER auto-approve without geometry basis
    const stairsAreaVsVol = matchBoqItemToTemplates({
      boqItemId: "uom-1",
      itemNo: "03-70",
      descriptionAr: "سلالم خرسانية مسلحة مصبوبة بالموقع C35",
      unit: "م²",
      templates: allTemplates,
    });
    const topStair = stairsAreaVsVol.topCandidates.find((c) => c.templateCode === "03-30-28-STAIR");
    expect(topStair?.structuralVerdict).toBe("needs_clarification");
    expect(topStair?.pricingReadiness).toBe("requires_measurement_basis");
    expect(stairsAreaVsVol.decisionStatus).not.toBe("auto_recalled_ready");

    // C35/45 dual notation vs 35 MPa single notation
    const dualProfile = extractBoqEngineeringProfile({
      descriptionAr: "خرسانة مسلحة للسلم C35/45 مصبوبة بالموقع",
      unit: "م³",
    });
    expect(dualProfile.strengthBasis).toBe("cylinder_cube_dual");
    expect(dualProfile.concreteGradeMpa).toBe(35);
    expect(dualProfile.cubeStrengthMpa).toBe(45);

    // Company isolation & full-library search
    const customTemplates: Array<BreakdownTemplate & { company_id?: string | null }> = [
      { ...allTemplates[0]!, id: "co-a-1", code: "CO-A-STAIRS", title_ar: "نموذج شركة أ للدرج", company_id: "company-a" },
      { ...allTemplates[0]!, id: "co-b-1", code: "CO-B-STAIRS", title_ar: "نموذج شركة ب للدرج", company_id: "company-b" },
    ];
    const searchForA = searchAuthorizedTemplatesForItem({
      ownerDescription: "درج خرساني",
      ownerUnit: "م³",
      query: "درج",
      authorizedCompanyId: "company-a",
      templates: [...allTemplates, ...customTemplates],
    });
    expect(searchForA.items.some((i) => i.templateCode === "CO-A-STAIRS")).toBe(true);
    expect(searchForA.items.some((i) => i.templateCode === "CO-B-STAIRS")).toBe(false);

    // Content-hashed candidateVersionId (no bare @v1)
    const ver = computeCandidateVersionId(allTemplates[0], allTemplates[0]!.code);
    expect(ver).toMatch(/@v\d+-[0-9a-f]{8}$/);
  });
});
