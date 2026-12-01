import * as XLSX from "xlsx";
import { computeDirectUnitCost, roundTo, roundUpRate, type ResourceCostInput } from "./estimation-calc";
import { computeFileSha256 } from "./excel-roundtrip";
import { estimationClient } from "./estimation-client";
import { syncBoqItemBreakdownFromPa, syncCoverageRecordFromAnalysis } from "./pa-sync";

export type PricedItemClassification =
  | "detail_matched"
  | "category_summary"
  | "needs_review"
  | "no_analysis";

export interface ExtractedPricedResource {
  sourceSheet: string;
  seqRef: string;
  description: string;
  unit: string;
  quantity: number;
  rate: number;
  amount: number;
  amountFormula: string | null;
  resource_type: ResourceCostInput["resource_type"];
  material_category: "primary" | "accessory";
}

export interface ExtractedPricedBoqItem {
  sheetName: string;
  row: number;
  code: string;
  description: string;
  unit: string;
  quantity: number;
  classification: PricedItemClassification;
  flags: string[];
  directUnitCost: number | null;
  sellingRate: number | null;
  markupFactor: number | null;
  directAmount: number | null;
  sellingAmount: number | null;
  categories: {
    material: number;
    accessories: number;
    reinforcement: number;
    transportOrOther: number;
    subcontract: number;
  };
  resources: ExtractedPricedResource[];
}

export interface PricedBoqInspectionResult {
  pricedSha256: string;
  ownerSha256?: string | undefined;
  extraSheets: string[];
  recognizedSheetsCount: number;
  items: ExtractedPricedBoqItem[];
  counts: Record<PricedItemClassification, number>;
}

export interface ProjectBoqCandidate {
  id: string;
  item_no: string;
  description_ar: string;
  unit?: string | null;
  quantity?: number | null;
  sheet_name?: string | null;
  is_group?: boolean;
  material_cost?: number | null;
  labor_cost?: number | null;
  equipment_cost?: number | null;
  subcontractor_cost?: number | null;
  quality_control_cost?: number | null;
  manual_unit_price?: number | null;
  rate_source?: string | null;
  analysis_revision?: number | null;
}

export interface ReconciledPricedBoqRow {
  extracted: ExtractedPricedBoqItem;
  matchedBoqItem: ProjectBoqCandidate | null;
  matchMethod: "sheet_and_code" | "unique_code" | "unmatched";
  hasExistingAnalysis: boolean;
  originalDirectUnit: number;
  proposedDirectUnit: number;
  directDelta: number;
  originalSellingUnit: number;
  proposedSellingUnit: number;
  sellingDelta: number;
  proposedResources: Array<ResourceCostInput & { description_ar: string; unit: string; source_ref: Record<string, unknown> }>;
}

const norm = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

const normCode = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, "-");

const HEADER_MAP = new Map<string, string>(
  Object.entries({
    material: "material",
    "acc.": "accessories",
    rft: "reinforcement",
    "transp. and other": "transport_or_other",
    "sub.": "subcontract",
    total: "direct",
    "total * overhead": "sellingRate",
    "company mark-up": "factor",
    cost: "directAmount",
    price: "sellingAmount",
    "true or false": "check",
  }),
);

function inferResourceType(
  description: string,
  sourceSheet: string,
): { resource_type: ResourceCostInput["resource_type"]; material_category: "primary" | "accessory" } {
  const txt = `${description} ${sourceSheet}`.toLowerCase();
  if (/اختبار|جودة|فحص|quality|qc|test|lab|cube/.test(txt)) {
    return { resource_type: "quality_control", material_category: "primary" };
  }
  if (/مقاول|باطن|subcontract|sub\.|مصنعية مقاول/.test(txt)) {
    return { resource_type: "subcontractor", material_category: "primary" };
  }
  if (/معدة|معدات|ونش|حفار|مضخة|خلاطة|سقالة|scaffold|equip|crane|pump|mixer|transport|نقل/.test(txt)) {
    return { resource_type: "equipment", material_category: "primary" };
  }
  if (/عمالة|عامل|نجار|حداد|بناء|مليس|فني|طاقم|labor|labour|crew|mason|carpenter|foreman/.test(txt)) {
    return { resource_type: "labor", material_category: "primary" };
  }
  if (/اكسسوار|إكسسوار|مسمار|ربط|شريط|مانع|accessory|acc\.|wire|nail|spacer|primer/.test(txt)) {
    return { resource_type: "material", material_category: "accessory" };
  }
  return { resource_type: "material", material_category: "primary" };
}

/**
 * Parses a Priced BOQ `.xlsx` (and optional Owner `.xlsx`) in browser or Node,
 * extracting recognized BOQ rows, category costs, formula-linked detail resources,
 * and reconciliation flags matching `scripts/inspect-priced-boq.mjs`.
 */
export async function parsePricedBoqAnalysisWorkbook(params: {
  pricedBytes: Uint8Array;
  ownerBytes?: Uint8Array | undefined;
}): Promise<PricedBoqInspectionResult> {
  const pricedBook = XLSX.read(params.pricedBytes, { type: "array", cellFormula: true });
  const ownerBook = params.ownerBytes ? XLSX.read(params.ownerBytes, { type: "array" }) : null;
  const pricedSha256 = await computeFileSha256(params.pricedBytes.buffer.slice(params.pricedBytes.byteOffset, params.pricedBytes.byteOffset + params.pricedBytes.byteLength) as ArrayBuffer);
  const ownerSha256 = params.ownerBytes
    ? await computeFileSha256(params.ownerBytes.buffer.slice(params.ownerBytes.byteOffset, params.ownerBytes.byteOffset + params.ownerBytes.byteLength) as ArrayBuffer)
    : undefined;

  const targetSheetNames = ownerBook ? ownerBook.SheetNames : pricedBook.SheetNames;
  const extraSheets = ownerBook
    ? pricedBook.SheetNames.filter((n) => !ownerBook.SheetNames.includes(n))
    : [];

  const items: ExtractedPricedBoqItem[] = [];
  let recognizedSheetsCount = 0;

  for (const name of targetSheetNames) {
    const original = ownerBook?.Sheets[name];
    const sheet = pricedBook.Sheets[name];
    if (!sheet) continue;

    const cells = Object.entries(sheet).filter(([address]) => /^[A-Z]+\d+$/.test(address));
    const header = cells.find(([, cell]) => norm((cell as XLSX.CellObject).v) === "company mark-up");
    if (!header) continue;

    const headerRow = XLSX.utils.decode_cell(header[0]).r;
    const columns = new Map<string, string>();
    const roles: { code?: string; qty?: string; unit?: string; description?: string } = {};

    for (const [address, cell] of cells) {
      const pos = XLSX.utils.decode_cell(address);
      if (pos.r !== headerRow) continue;
      const label = norm((cell as XLSX.CellObject).v);
      const key = HEADER_MAP.get(label);
      if (key) columns.set(key, XLSX.utils.encode_col(pos.c));
      if (/\bitem$/.test(label)) roles.code = XLSX.utils.encode_col(pos.c);
      if (/\bqty$/.test(label)) roles.qty = XLSX.utils.encode_col(pos.c);
      if (/\bunit$/.test(label)) roles.unit = XLSX.utils.encode_col(pos.c);
      if (/item description/.test(label)) roles.description = XLSX.utils.encode_col(pos.c);
    }

    if (!roles.code || !roles.qty || !columns.has("direct")) continue;
    recognizedSheetsCount++;

    for (const [address, cell] of cells) {
      const match = /^([A-Z]+)(\d+)$/.exec(address);
      const cellVal = (cell as XLSX.CellObject).v;
      if (!match || match[1] !== roles.code || !cellVal || Number(match[2]) <= headerRow + 1) continue;

      const row = match[2]!;
      const rawQty = sheet[roles.qty + row]?.v;
      const quantity =
        typeof rawQty === "string" && /^\d+(?:,\d{3})*(?:\.\d+)?$/.test(rawQty.trim())
          ? Number(rawQty.replaceAll(",", ""))
          : rawQty;
      if (typeof quantity !== "number" || !Number.isFinite(quantity)) continue;

      const flags: string[] = [];
      if (
        original &&
        [roles.code, roles.unit, roles.description, roles.qty]
          .filter(Boolean)
          .some((col) => norm(original[col! + row]?.v) !== norm(sheet[col! + row]?.v))
      ) {
        flags.push("owner-row-changed");
      }

      const fields: Record<string, { value: unknown; formula: string | null }> = {};
      const sourceSheets = new Set<string>();
      for (const [role, col] of columns) {
        const ref = col + row;
        const c = sheet[ref] as XLSX.CellObject | undefined;
        if (!c || c.v == null) continue;
        fields[role] = { value: c.v, formula: c.f ?? null };
        for (const hit of String(c.f ?? "").matchAll(/'((?:[^']|'')+)'!\$?[A-Z]+\$?\d+/g)) {
          sourceSheets.add(hit[1]!.replaceAll("''", "'"));
        }
      }

      const resources: ExtractedPricedResource[] = [];
      for (const source of sourceSheets) {
        const detail = pricedBook.Sheets[source];
        if (!detail) continue;
        for (const [ref, seqCell] of Object.entries(detail)) {
          if (!/^A\d+$/.test(ref) || !/^\d+\.\d+\.\d+$/.test(String((seqCell as XLSX.CellObject).v))) continue;
          const n = ref.slice(1);
          const val = (col: string) => (detail[col + n] as XLSX.CellObject | undefined)?.v;
          const qtyVal = val("D");
          const rateVal = val("E");
          const amtVal = val("F");
          if (typeof qtyVal !== "number" || typeof rateVal !== "number" || typeof amtVal !== "number") continue;
          const desc = String(val("B") ?? "");
          const inferred = inferResourceType(desc, source);
          resources.push({
            sourceSheet: source,
            seqRef: String((seqCell as XLSX.CellObject).v),
            description: desc,
            unit: String(val("C") ?? "unit"),
            quantity: qtyVal,
            rate: rateVal,
            amount: amtVal,
            amountFormula: (detail["F" + n] as XLSX.CellObject | undefined)?.f ?? null,
            ...inferred,
          });
        }
      }

      const direct = typeof fields["direct"]?.value === "number" ? fields["direct"].value : null;
      const directAmount = typeof fields["directAmount"]?.value === "number" ? fields["directAmount"].value : null;
      const sellingRate = typeof fields["sellingRate"]?.value === "number" ? fields["sellingRate"].value : null;
      const sellingAmount = typeof fields["sellingAmount"]?.value === "number" ? fields["sellingAmount"].value : null;
      const markupFactor = typeof fields["factor"]?.value === "number" ? fields["factor"].value : null;

      if (direct == null) flags.push("direct-unresolved");
      if (
        resources.length &&
        direct != null &&
        Math.abs(resources.reduce((sum, r) => sum + r.amount, 0) - direct) > 0.01
      ) {
        flags.push("detail-needs-reconciliation");
      }
      if (direct != null && directAmount != null && Math.abs(direct * quantity - directAmount) > 0.02) {
        flags.push("direct-amount-difference");
      }
      if (fields["check"]?.value === false) flags.push("source-check-failed");

      const numField = (k: string) => (typeof fields[k]?.value === "number" ? (fields[k]!.value as number) : 0);
      const categories = {
        material: numField("material"),
        accessories: numField("accessories"),
        reinforcement: numField("reinforcement"),
        transportOrOther: numField("transport_or_other"),
        subcontract: numField("subcontract"),
      };
      const hasCategoryCosts = Object.values(categories).some((v) => v > 0);

      const classification: PricedItemClassification =
        flags.length > 0
          ? "needs_review"
          : resources.length > 0
            ? "detail_matched"
            : hasCategoryCosts || (direct != null && direct > 0)
              ? "category_summary"
              : "no_analysis";

      items.push({
        sheetName: name,
        row: Number(row),
        code: String(cellVal).trim(),
        description: String(roles.description ? sheet[roles.description + row]?.v ?? "" : ""),
        unit: String(roles.unit ? sheet[roles.unit + row]?.v ?? "" : ""),
        quantity,
        classification,
        flags,
        directUnitCost: direct,
        sellingRate,
        markupFactor,
        directAmount,
        sellingAmount,
        categories,
        resources,
      });
    }
  }

  const counts: Record<PricedItemClassification, number> = {
    detail_matched: 0,
    category_summary: 0,
    needs_review: 0,
    no_analysis: 0,
  };
  for (const it of items) counts[it.classification]++;

  return {
    pricedSha256,
    ownerSha256,
    extraSheets,
    recognizedSheetsCount,
    items,
    counts,
  };
}

function buildProposedResourcesForItem(
  extracted: ExtractedPricedBoqItem,
  pricedSha256: string,
): Array<ResourceCostInput & { description_ar: string; unit: string; source_ref: Record<string, unknown> }> {
  if (extracted.resources.length > 0) {
    return extracted.resources.map((r) => ({
      resource_type: r.resource_type,
      material_category: r.material_category,
      description_ar: r.description,
      unit: r.unit,
      quantity: r.quantity,
      unit_price: r.rate,
      waste_pct: 0,
      source_ref: {
        origin: "priced_boq_import",
        pricedSha256,
        sheetName: r.sourceSheet,
        seqRef: r.seqRef,
        boqSheet: extracted.sheetName,
        boqRow: extracted.row,
        formula: r.amountFormula,
      },
    }));
  }

  // Category summary fallback: preserve category-level amounts without inventing fake sub-quantities
  const rows: Array<ResourceCostInput & { description_ar: string; unit: string; source_ref: Record<string, unknown> }> = [];
  const pushSummary = (
    label: string,
    amount: number,
    resource_type: ResourceCostInput["resource_type"],
    material_category: "primary" | "accessory" = "primary",
  ) => {
    if (amount <= 0) return;
    rows.push({
      resource_type,
      material_category,
      description_ar: `${label} (تكلفة مجمعة مستوردة)`,
      unit: extracted.unit || "وحدة",
      quantity: 1,
      unit_price: roundTo(amount, 4),
      waste_pct: 0,
      source_ref: {
        origin: "priced_boq_category_summary",
        pricedSha256,
        boqSheet: extracted.sheetName,
        boqRow: extracted.row,
      },
    });
  };

  pushSummary("مواد أساسية", extracted.categories.material, "material", "primary");
  pushSummary("إكسسوارات", extracted.categories.accessories, "material", "accessory");
  pushSummary("حديد تسليح", extracted.categories.reinforcement, "material", "primary");
  pushSummary("نقل وعمالة ومعدات", extracted.categories.transportOrOther, "equipment", "primary");
  pushSummary("مقاول باطن", extracted.categories.subcontract, "subcontractor", "primary");

  if (rows.length === 0 && (extracted.directUnitCost ?? 0) > 0) {
    pushSummary("تكلفة مباشرة مجمعة", extracted.directUnitCost!, "material", "primary");
  }
  return rows;
}

/**
 * Reconciles extracted Priced BOQ items against the active project's `boq_items`,
 * computing direct/selling deltas and existing-analysis conflict flags.
 */
export function reconcilePricedBoqWithProject(params: {
  inspection: PricedBoqInspectionResult;
  boqItems: ProjectBoqCandidate[];
  existingAnalysisItemIds: Set<string>;
}): ReconciledPricedBoqRow[] {
  const leafItems = params.boqItems.filter((b) => !b.is_group);
  const bySheetAndCode = new Map<string, ProjectBoqCandidate>();
  const byCode = new Map<string, ProjectBoqCandidate[]>();

  for (const b of leafItems) {
    const code = normCode(b.item_no);
    if (!code) continue;
    bySheetAndCode.set(`${norm(b.sheet_name)}::${code}`, b);
    const list = byCode.get(code) ?? [];
    list.push(b);
    byCode.set(code, list);
  }

  return params.inspection.items.map((extracted) => {
    const code = normCode(extracted.code);
    const sheetMatch = bySheetAndCode.get(`${norm(extracted.sheetName)}::${code}`);
    const codeMatches = byCode.get(code) ?? [];
    const matchedBoqItem = sheetMatch ?? (codeMatches.length === 1 ? codeMatches[0]! : null);
    const matchMethod = sheetMatch ? "sheet_and_code" : matchedBoqItem ? "unique_code" : "unmatched";

    const proposedResources = buildProposedResourcesForItem(extracted, params.inspection.pricedSha256);
    const proposedDirectUnit =
      proposedResources.length > 0
        ? computeDirectUnitCost(proposedResources).directUnitCost
        : roundTo(extracted.directUnitCost ?? 0, 4);

    const originalDirectUnit = matchedBoqItem
      ? roundTo(
          Number(matchedBoqItem.material_cost ?? 0) +
            Number(matchedBoqItem.labor_cost ?? 0) +
            Number(matchedBoqItem.equipment_cost ?? 0) +
            Number(matchedBoqItem.subcontractor_cost ?? 0) +
            Number(matchedBoqItem.quality_control_cost ?? 0),
          4,
        )
      : 0;

    const originalSellingUnit = matchedBoqItem
      ? Number(matchedBoqItem.manual_unit_price ?? 0) > 0
        ? roundUpRate(Number(matchedBoqItem.manual_unit_price))
        : roundUpRate(originalDirectUnit)
      : 0;

    const proposedSellingUnit =
      extracted.sellingRate != null
        ? roundUpRate(extracted.sellingRate)
        : extracted.markupFactor != null && proposedDirectUnit > 0
          ? roundUpRate(proposedDirectUnit * extracted.markupFactor)
          : roundUpRate(proposedDirectUnit);

    return {
      extracted,
      matchedBoqItem,
      matchMethod,
      hasExistingAnalysis: matchedBoqItem ? params.existingAnalysisItemIds.has(matchedBoqItem.id) : false,
      originalDirectUnit,
      proposedDirectUnit,
      directDelta: roundTo(proposedDirectUnit - originalDirectUnit, 2),
      originalSellingUnit,
      proposedSellingUnit,
      sellingDelta: roundTo(proposedSellingUnit - originalSellingUnit, 2),
      proposedResources,
    };
  });
}

/**
 * Atomically saves approved reconciled rows into `price_analysis_items`,
 * syncs `boq_items` category costs & `rate_source = 'analysis'`, and updates coverage.
 */
export async function applyPricedBoqAnalysesToProject(params: {
  projectId: string;
  userId: string;
  approvedRows: ReconciledPricedBoqRow[];
  replaceExisting: boolean;
}): Promise<{ appliedCount: number; skippedCount: number }> {
  let appliedCount = 0;
  let skippedCount = 0;

  for (const row of params.approvedRows) {
    if (!row.matchedBoqItem || row.proposedResources.length === 0) {
      skippedCount++;
      continue;
    }
    if (row.hasExistingAnalysis && !params.replaceExisting) {
      skippedCount++;
      continue;
    }

    const boqItemId = row.matchedBoqItem.id;
    const { data: prevData } = await estimationClient
      .from("price_analysis_items")
      .select("*")
      .eq("boq_item_id", boqItemId);
    const previousRows = (prevData as Array<Record<string, unknown>> | null) ?? [];

    if (previousRows.length > 0) {
      const { error: delErr } = await estimationClient
        .from("price_analysis_items")
        .delete()
        .eq("boq_item_id", boqItemId);
      if (delErr) throw delErr;
    }

    const payload = row.proposedResources.map((res, idx) => ({
      boq_item_id: boqItemId,
      user_id: params.userId,
      project_id: params.projectId,
      resource_type: res.resource_type,
      material_category: res.material_category ?? "primary",
      description_ar: res.description_ar,
      unit: res.unit || "وحدة",
      quantity: res.quantity,
      waste_pct: res.waste_pct ?? 0,
      unit_price: res.unit_price,
      source_ref: res.source_ref,
      sort_order: idx,
    }));

    const { error: insErr } = await estimationClient.from("price_analysis_items").insert(payload as any);
    if (insErr) {
      if (previousRows.length > 0) {
        await estimationClient.from("price_analysis_items").insert(previousRows as any);
      }
      throw insErr;
    }

    await syncBoqItemBreakdownFromPa(boqItemId);
    await estimationClient
      .from("boq_items")
      .update({
        rate_source: "analysis",
        analysis_revision: Number(row.matchedBoqItem.analysis_revision ?? 0) + 1,
      } as any)
      .eq("id", boqItemId);
    await syncCoverageRecordFromAnalysis({
      projectId: params.projectId,
      boqItemId,
      userId: params.userId,
      coverageStatus: "matched",
    });
    appliedCount++;
  }

  return { appliedCount, skippedCount };
}
