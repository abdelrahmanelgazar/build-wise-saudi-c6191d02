import * as XLSX from "xlsx";
import type { Database } from "@/integrations/supabase/types";
import {
  computeDirectUnitCost,
  computePricingPhase2,
  roundTo,
  type ResourceCostInput,
} from "./estimation-calc";
import { SCOPE_LABELS_AR, type AssemblyScopeTag } from "./csi-assemblies-engine";
import type { AnalysisParameter } from "./rate-analysis-engine";

type PaItem = Database["public"]["Tables"]["price_analysis_items"]["Row"];
type Markup = Database["public"]["Tables"]["price_analysis_markup"]["Row"];
type BoqRow = Database["public"]["Tables"]["boq_items"]["Row"];
type ResourceType = Database["public"]["Enums"]["resource_type"];

export type RateExportAudience = "library_direct_only" | "tender_commercial";

const TYPE_LABEL_AR: Record<ResourceType, string> = {
  material: "مواد",
  labor: "عمالة",
  equipment: "معدات",
  subcontractor: "مقاول باطن",
  quality_control: "الاختبارات وضبط الجودة",
};

const TYPE_LABEL_EN: Record<ResourceType, string> = {
  material: "Materials",
  labor: "Labour",
  equipment: "Equipment",
  subcontractor: "Subcontractor",
  quality_control: "Quality Control & Tests",
};

function computePaLineDirectCost(r: Partial<PaItem>): number {
  const qty = Number(r.quantity) || 0;
  const price = Number(r.unit_price) || 0;
  const waste = r.resource_type === "material" ? Number(r.waste_pct ?? 0) : 0;
  const rawCycles = Number((r.cell_styles as any)?.reuse_cycles ?? 1);
  const cycles = Number.isFinite(rawCycles) && rawCycles > 1 ? rawCycles : 1;
  const productivity = Number(r.productivity ?? 0);
  if ((r.resource_type === "labor" || r.resource_type === "equipment") && productivity > 0) {
    return roundTo(price / productivity, 4);
  }
  return roundTo(((qty * (1 + waste / 100)) / cycles) * price, 4);
}

export function buildPriceAnalysisExportRows(
  boqItem: Pick<BoqRow, "item_no" | "description_ar" | "description_en" | "unit" | "quantity" | "manual_unit_price">,
  items: Partial<PaItem>[],
  markup: Partial<Markup> | null,
  lang: "ar" | "en" = "ar",
  audience: RateExportAudience = "tender_commercial",
): { aoa: (string | number)[][]; phase2: ReturnType<typeof computePricingPhase2> } {
  const isEn = lang === "en";
  const typeLabel = isEn ? TYPE_LABEL_EN : TYPE_LABEL_AR;
  const aoa: (string | number)[][] = [];

  const boqDesc = isEn
    ? (boqItem.description_en?.trim() || boqItem.description_ar)
    : boqItem.description_ar;

  aoa.push([isEn ? "Unit Rate Analysis" : "تحليل أسعار البند"]);
  aoa.push([isEn ? "Item No." : "رقم البند", boqItem.item_no]);
  aoa.push([isEn ? "Description" : "الوصف", boqDesc]);
  aoa.push([isEn ? "Unit" : "الوحدة", boqItem.unit ?? ""]);
  aoa.push([isEn ? "Quantity" : "الكمية", Number(boqItem.quantity ?? 0)]);
  aoa.push([isEn ? "Basis" : "أساس التحليل", audience === "library_direct_only" ? "Direct Cost Only" : "Tender Commercial"]);
  aoa.push([]);
  aoa.push(
    isEn
      ? ["Type", "Scope", "Description", "Unit", "Net Qty", "Waste %", "Unit Rate", "Total Direct Cost", "% of Direct", "Notes"]
      : ["النوع", "النطاق", "التوصيف (Description)", "الوحدة", "الكمية الصافية", "الهالك %", "التكلفة المباشرة", "إجمالي المباشر", "% من المباشر", "الملاحظات (Notes)"],
  );

  const mappedInputs: ResourceCostInput[] = items.map((r) => {
    const rawCycles = Number((r.cell_styles as any)?.reuse_cycles ?? 1);
    const cycles = Number.isFinite(rawCycles) && rawCycles > 1 ? rawCycles : 1;
    return {
      resource_type: (r.resource_type ?? "material") as ResourceCostInput["resource_type"],
      quantity: Number(r.quantity ?? 0),
      unit_price: Number(r.unit_price ?? 0),
      waste_pct: r.resource_type === "material" ? Number(r.waste_pct ?? 0) : 0,
      ...(cycles > 1 ? { reuse_cycles: cycles } : {}),
      ...(Number(r.productivity ?? 0) > 0 ? { productivity: Number(r.productivity) } : {}),
    };
  });

  const direct = computeDirectUnitCost(mappedInputs).directUnitCost;

  (["material", "equipment", "labor", "subcontractor", "quality_control"] as ResourceType[]).forEach((t) => {
    const rows = items.filter((i) => i.resource_type === t);
    if (rows.length === 0) return;
    let sub = 0;
    rows.forEach((r) => {
      const total = computePaLineDirectCost(r);
      sub = roundTo(sub + total, 4);
      const itemDesc = isEn
        ? (r.description_en?.trim() || r.description_ar || "")
        : (r.description_ar || "");
      const cs = (r.cell_styles ?? {}) as Record<string, unknown>;
      const rawCycles = Number(cs["reuse_cycles"] ?? 1);
      const cycles = Number.isFinite(rawCycles) && rawCycles > 1 ? rawCycles : 1;
      const rawScope = (r as any).scope_tag ?? (cs["scope_tag"] as string | undefined) ?? "";
      const scopeDisplay = rawScope
        ? (isEn ? rawScope : (SCOPE_LABELS_AR[rawScope as AssemblyScopeTag] ?? rawScope))
        : "";
      const wasteVal = r.resource_type === "material" ? Number(r.waste_pct ?? 0) : 0;
      const q = Number(r.quantity ?? 0);
      const p = Number(r.unit_price ?? 0);

      if (r.resource_type === "material" && wasteVal > 0) {
        const netQtyPerUnit = q / cycles;
        const netCost = roundTo((q * p) / cycles, 4);
        const wasteQtyPerUnit = (q * (wasteVal / 100)) / cycles;
        const wasteCost = roundTo((q * (wasteVal / 100) * p) / cycles, 4);
        const netPct = direct > 0 ? roundTo((netCost / direct) * 100, 2) : 0;
        const wastePctOfDirect = direct > 0 ? roundTo((wasteCost / direct) * 100, 2) : 0;

        aoa.push([
          typeLabel[t],
          scopeDisplay,
          itemDesc,
          r.unit ?? "",
          roundTo(netQtyPerUnit, 4),
          0,
          p,
          roundTo(netCost, 2),
          netPct,
          String((r as any).line_note ?? ""),
        ]);
        aoa.push([
          typeLabel[t],
          scopeDisplay,
          isEn ? `Waste — ${itemDesc}` : `هالك — ${itemDesc}`,
          r.unit ?? "",
          roundTo(wasteQtyPerUnit, 4),
          wasteVal,
          p,
          roundTo(wasteCost, 2),
          wastePctOfDirect,
          isEn ? `Linked waste (${wasteVal}%)` : `هالك مرتبط (${wasteVal}%)`,
        ]);
      } else {
        const pctOfDirect = direct > 0 ? roundTo((total / direct) * 100, 2) : 0;
        aoa.push([
          typeLabel[t],
          scopeDisplay,
          itemDesc,
          r.unit ?? "",
          roundTo(q / cycles, 4),
          wasteVal,
          p,
          roundTo(total, 2),
          pctOfDirect,
          String((r as any).line_note ?? ""),
        ]);
      }
    });
    aoa.push([
      isEn ? `Total ${typeLabel[t]}` : `مجموع ${typeLabel[t]}`,
      "",
      "",
      "",
      "",
      "",
      "",
      roundTo(sub, 2),
      direct > 0 ? roundTo((sub / direct) * 100, 2) : 0,
      "",
    ]);
  });

  const indirect = Number(markup?.indirect_pct ?? 0);
  const overhead = Number(markup?.overhead_pct ?? 0);
  const financing = Number((markup as any)?.financing_pct ?? 0);
  const insurance = Number((markup as any)?.insurance_pct ?? 0);
  const risk = Number(markup?.risk_pct ?? 0);
  const profit = Number(markup?.profit_pct ?? 0);

  const phase2 = computePricingPhase2({
    directUnitCost: direct,
    quantity: Number(boqItem.quantity ?? 0),
    markups: {
      indirect_pct: indirect,
      overhead_pct: overhead,
      financing_pct: financing,
      insurance_pct: insurance,
      risk_pct: risk,
      profit_pct: profit,
      pricing_policy:
        ((markup?.pricing_policy as "additive_v2" | "cascaded_v1" | "cascaded_sheet_v1" | null) ?? "additive_v2"),
      round_up_rate: markup?.round_up_rate ?? true,
    },
    manualSellingPrice: markup?.manual_unit_price ?? boqItem.manual_unit_price ?? null,
  });

  aoa.push([]);
  aoa.push([isEn ? "Direct Unit Cost" : "التكلفة المباشرة للوحدة", "", "", "", "", "", "", phase2.directUnitCost, 100, ""]);

  if (audience === "tender_commercial") {
    aoa.push([isEn ? `Indirect Cost (${indirect}%)` : `تكلفة غير مباشرة (${indirect}%)`, "", "", "", "", "", "", phase2.indirectVal, "", ""]);
    aoa.push([isEn ? `General Overhead (${overhead}%)` : `مصاريف عامة (${overhead}%)`, "", "", "", "", "", "", phase2.overheadVal, "", ""]);
    if (financing > 0) {
      aoa.push([isEn ? `Financing (${financing}%)` : `التمويل (${financing}%)`, "", "", "", "", "", "", phase2.financingVal, "", ""]);
    }
    if (insurance > 0) {
      aoa.push([isEn ? `Insurance (${insurance}%)` : `التأمين (${insurance}%)`, "", "", "", "", "", "", phase2.insuranceVal, "", ""]);
    }
    aoa.push([isEn ? `Risk (${risk}%)` : `المخاطر (${risk}%)`, "", "", "", "", "", "", phase2.riskVal, "", ""]);
    aoa.push([isEn ? `Profit (${profit}%)` : `الربح (${profit}%)`, "", "", "", "", "", "", phase2.profitVal, "", ""]);
    aoa.push([isEn ? "Raw Unit Selling Price" : "سعر البيع الخام قبل التقريب", "", "", "", "", "", "", phase2.rawUnitSellingPrice, "", ""]);
    aoa.push([isEn ? "ROUNDUP Adjustment" : "أثر تقريب الفئة (ROUNDUP)", "", "", "", "", "", "", phase2.roundingDifferencePerUnit, "", ""]);
    aoa.push([isEn ? "Approved Unit Rate (ROUNDUP)" : "فئة البيع المعتمدة (ROUNDUP)", "", "", "", "", "", "", phase2.approvedUnitRate, "", ""]);
    aoa.push([isEn ? "Total for BOQ Quantity" : "الإجمالي للكمية", "", "", "", "", "", "", phase2.lineSellingPrice, "", ""]);
  }

  return { aoa, phase2 };
}

/**
 * Builds a structured multi-sheet Rate Build-Up workbook with live Excel formulas
 * (`=E{r}*(1+F{r}/100)*G{r}`, `=SUM(...)`, `=ROUNDUP(...,0)`) and a second
 * Crew Productivity & Audit Log sheet.
 */
export function buildStructuredRateBuildUpWorkbook(
  boqItem: Pick<BoqRow, "item_no" | "description_ar" | "description_en" | "unit" | "quantity" | "manual_unit_price">,
  items: Partial<PaItem>[],
  markup: Partial<Markup> | null,
  lang: "ar" | "en" = "ar",
  opts?: {
    audience?: RateExportAudience;
    parameters?: AnalysisParameter[];
    analysisRevision?: number;
  },
): { workbook: XLSX.WorkBook; directTotalRow1Based: number } {
  const audience = opts?.audience ?? "tender_commercial";
  const { aoa, phase2 } = buildPriceAnalysisExportRows(boqItem, items, markup, lang, audience);
  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Inject live Excel formulas onto resource rows and direct total row
  let directTotalRow1Based = -1;
  const resourceTotalRefs: string[] = [];
  for (let r = 8; r < aoa.length; r++) {
    const row = aoa[r] ?? [];
    const excelRow = r + 1;
    const label = String(row[0] ?? "");
    if (label === "التكلفة المباشرة للوحدة" || label === "Direct Unit Cost") {
      directTotalRow1Based = excelRow;
      if (resourceTotalRefs.length > 0) {
        ws[`H${excelRow}`] = {
          t: "n",
          f: `SUM(${resourceTotalRefs.join(",")})`,
          v: phase2.directUnitCost,
          z: "#,##0.00",
        };
      }
      continue;
    }
    if (label.startsWith("مجموع ") || label.startsWith("Total ")) continue;
    if (typeof row[4] === "number" && typeof row[6] === "number") {
      ws[`H${excelRow}`] = {
        t: "n",
        f: `E${excelRow}*(1+F${excelRow}/100)*G${excelRow}`,
        v: Number(row[7] ?? 0),
        z: "#,##0.00",
      };
      resourceTotalRefs.push(`H${excelRow}`);
    }
  }

  ws["!cols"] = [
    { wch: 16 },
    { wch: 22 },
    { wch: 44 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 14 },
    { wch: 18 },
    { wch: 12 },
    { wch: 28 },
  ];

  // Sheet 2: Crew Productivity, Parameters & Audit Log
  const auditRows: (string | number)[][] = [
    [lang === "en" ? "Crew Productivity, Parameters & Audit Trail" : "إنتاجية الطاقم والمعاملات وسجل التدقيق"],
    ["Item No.", boqItem.item_no],
    ["Analysis Revision", opts?.analysisRevision ?? 1],
    ["Export Audience", audience],
    ["Generated At", new Date().toISOString()],
    [],
    ["Parameter", "Value", "Unit", "Source"],
    ...(opts?.parameters ?? []).map((p) => [p.name, p.value ?? 0, p.unit, p.source ?? "manual"]),
    [],
    ["Resource Type", "Description", "Productivity", "Unit", "Unit Price"],
    ...items
      .filter((i) => i.resource_type === "labor" || i.resource_type === "equipment")
      .map((i) => [
        String(i.resource_type),
        String(i.description_ar ?? ""),
        Number(i.productivity ?? 0),
        String(i.unit ?? ""),
        Number(i.unit_price ?? 0),
      ]),
  ];
  const wsAudit = XLSX.utils.aoa_to_sheet(auditRows);
  wsAudit["!cols"] = [{ wch: 24 }, { wch: 40 }, { wch: 14 }, { wch: 16 }, { wch: 16 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Rate Build-Up");
  XLSX.utils.book_append_sheet(wb, wsAudit, "Crew_Productivity_Audit");
  return { workbook: wb, directTotalRow1Based };
}

export function exportPriceAnalysis(
  boqItem: BoqRow,
  items: PaItem[],
  markup: Markup | null,
  fileName?: string,
  lang: "ar" | "en" = "ar",
  audience: RateExportAudience = "tender_commercial",
) {
  const { workbook } = buildStructuredRateBuildUpWorkbook(boqItem, items, markup, lang, {
    audience,
    analysisRevision: Number((boqItem as any).analysis_revision ?? 1),
  });
  const safeItemNo = boqItem.item_no.replace(/[\/\\?%*:|"<>]/g, "-");
  const name = fileName || `RateBuildUp_${safeItemNo}.xlsx`;
  XLSX.writeFile(workbook, name);
}
