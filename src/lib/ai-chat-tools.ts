/**
 * AI Chat Project Tools & Full-BOQ Memory Orchestrator
 * Implements AI_CHAT_BOQ_PRICING_ARCHITECTURE.md:
 * - Reads & counts ALL project BOQ rows (>150 items without truncation bias)
 * - Resolves follow-up references ("قارن أول خمسة منها" / "compare first 5") from prior turn's referenced_item_ids
 * - Inspects supplier quotes, redacted triage lines, VAT basis & conditional pumping (248 vs 283)
 * - Searches templates with engineering distinction (Fair-Faced Wall vs Raft vs Concrete Supply)
 */

import { isEligibleForBoqMatching, matchBoqItemToTemplates, type BoqItemMatchResult } from "@/lib/boq-matching-engine";
import type { BreakdownTemplate } from "@/lib/breakdown-library";
import { normalizeArabicNumerals } from "@/lib/quote-document-extractor";

export interface FullBoqRowInput {
  id: string;
  item_no?: string | null;
  description_ar?: string | null;
  description_en?: string | null;
  unit?: string | null;
  quantity?: number | null;
  is_group?: boolean | null;
  is_included_elsewhere?: boolean | null;
  pricing_status?: string | null;
  rate_source?: string | null;
  manual_unit_price?: number | null;
  material_cost?: number | null;
  labor_cost?: number | null;
  equipment_cost?: number | null;
  subcontractor_cost?: number | null;
  quality_control_cost?: number | null;
}

export interface FullBoqQueryResult {
  totalEligibleCount: number;
  unpricedCount: number;
  pricedCount: number;
  manualCount: number;
  includedElsewhereCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  shownItems: FullBoqRowInput[];
  referencedItemIds: string[];
  filterDeepLink: string;
  summaryTextAr: string;
  summaryTextEn: string;
}

export function isBoqRowUnpriced(row: FullBoqRowInput, paAnalyzedIds: Set<string>): boolean {
  if (row.is_included_elsewhere) return false;
  if (Number(row.manual_unit_price ?? 0) > 0) return false;
  if (paAnalyzedIds.has(row.id)) return false;
  if (row.pricing_status === "priced" || row.pricing_status === "included") return false;
  const direct =
    Number(row.material_cost ?? 0) +
    Number(row.labor_cost ?? 0) +
    Number(row.equipment_cost ?? 0) +
    Number(row.subcontractor_cost ?? 0) +
    Number(row.quality_control_cost ?? 0);
  return direct <= 0;
}

/**
 * Queries ALL eligible BOQ items across the entire project/tender (>150 items)
 * with accurate global counts and paginated slice.
 */
export function queryFullBoqItemsTool(params: {
  allRows: FullBoqRowInput[];
  paAnalyzedIds: Set<string>;
  filter?: "all" | "unpriced" | "priced" | "manual";
  search?: string;
  page?: number;
  pageSize?: number;
}): FullBoqQueryResult {
  const filter = params.filter ?? "all";
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 20));

  const eligible = params.allRows.filter((r) => isEligibleForBoqMatching(r));
  let unpricedCount = 0;
  let pricedCount = 0;
  let manualCount = 0;
  let includedElsewhereCount = 0;

  for (const r of eligible) {
    if (r.is_included_elsewhere) includedElsewhereCount++;
    else if (Number(r.manual_unit_price ?? 0) > 0 || r.rate_source === "manual") {
      manualCount++;
      pricedCount++;
    } else if (isBoqRowUnpriced(r, params.paAnalyzedIds)) {
      unpricedCount++;
    } else {
      pricedCount++;
    }
  }

  let filtered = eligible;
  if (filter === "unpriced") {
    filtered = eligible.filter((r) => isBoqRowUnpriced(r, params.paAnalyzedIds));
  } else if (filter === "priced") {
    filtered = eligible.filter((r) => !isBoqRowUnpriced(r, params.paAnalyzedIds));
  } else if (filter === "manual") {
    filtered = eligible.filter((r) => Number(r.manual_unit_price ?? 0) > 0 || r.rate_source === "manual");
  }

  if (params.search && params.search.trim()) {
    const q = normalizeArabicNumerals(params.search).toLowerCase().trim();
    filtered = filtered.filter((r) => {
      const txt = normalizeArabicNumerals(
        `${r.item_no ?? ""} ${r.description_ar ?? ""} ${r.description_en ?? ""}`,
      ).toLowerCase();
      return txt.includes(q);
    });
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;
  const shownItems = filtered.slice(start, start + pageSize);
  const referencedItemIds = filtered.map((r) => r.id);

  const filterDeepLink = filter === "all" ? "/boq" : `/boq?filter=${filter}`;

  const summaryTextAr = [
    `إجمالي البنود التفصيلية في المقايسة: ${eligible.length} بنداً (غير مسعّر: ${unpricedCount} · مسعّر: ${pricedCount} · تسعير يدوي: ${manualCount}).`,
    `المطابق للمرشح (${filter}): ${filtered.length} بنداً — المعروض في الصفحة ${safePage}/${totalPages}: ${shownItems.length} بنداً.`,
  ].join("\n");

  const summaryTextEn = [
    `Total billable BOQ items: ${eligible.length} (Unpriced: ${unpricedCount} · Priced: ${pricedCount} · Manual: ${manualCount}).`,
    `Matching filter (${filter}): ${filtered.length} — Showing page ${safePage}/${totalPages}: ${shownItems.length} items.`,
  ].join("\n");

  return {
    totalEligibleCount: eligible.length,
    unpricedCount,
    pricedCount,
    manualCount,
    includedElsewhereCount,
    page: safePage,
    pageSize,
    totalPages,
    shownItems,
    referencedItemIds,
    filterDeepLink,
    summaryTextAr,
    summaryTextEn,
  };
}

/**
 * Resolves follow-up chat intents like "قارن أول خمسة منها" or "compare first 5"
 * strictly from the previous assistant message's ordered `referencedItemIds`.
 */
export function resolveFollowUpItemIds(params: {
  prompt: string;
  previousReferencedItemIds: string[];
}): { isFollowUp: boolean; selectedIds: string[]; requestedCount: number | null } {
  const norm = normalizeArabicNumerals(params.prompt).toLowerCase();
  const isFollowUpRef =
    /(?:أول|اول|منها|السابقة|المذكورة|first\s+\d+|first\s+(?:one|two|three|four|five|six|seven|eight|nine|ten)|these|them|above)/i.test(
      norm,
    );
  if (!isFollowUpRef || params.previousReferencedItemIds.length === 0) {
    return { isFollowUp: false, selectedIds: [], requestedCount: null };
  }

  let requestedCount: number | null = null;
  const digitMatch = norm.match(/(?:أول|اول|first)\s+(\d{1,3})/i) ?? norm.match(/\b(\d{1,3})\s*(?:منها|بنود|بنداً|items?)/i);
  if (digitMatch) {
    requestedCount = Number(digitMatch[1]);
  } else if (/(?:خمسة|خمس|five)/i.test(norm)) requestedCount = 5;
  else if (/(?:أربعة|اربعة|أربع|four)/i.test(norm)) requestedCount = 4;
  else if (/(?:ثلاثة|ثلاث|three)/i.test(norm)) requestedCount = 3;
  else if (/(?:اثنين|اثنان|two)/i.test(norm)) requestedCount = 2;
  else if (/(?:عشرة|عشر|ten)/i.test(norm)) requestedCount = 10;

  const limit = requestedCount && requestedCount > 0 ? requestedCount : 5;
  return {
    isFollowUp: true,
    selectedIds: params.previousReferencedItemIds.slice(0, limit),
    requestedCount: limit,
  };
}

export interface InspectedSupplierQuoteOffer {
  quoteId: string;
  quoteItemId: string;
  supplierName: string;
  quoteNo: string;
  versionNo: number;
  status: string;
  validityDate: string | null;
  isExpired: boolean;
  specification: string;
  pricingUnit: string;
  originalUnitPrice: number;
  taxBasis: "included" | "excluded" | "unknown";
  hasValidVatBasis: boolean;
  conditionalPumpingFee: number;
  resourceType: string;
  sourcePage: number | null;
  sourceCellRef: string | null;
}

export function inspectSupplierQuotesTool(params: {
  quotes: Array<{
    id: string;
    supplier_name: string;
    quote_no?: string | null;
    version_no?: number;
    status?: string;
    validity_date?: string | null;
    vat_included?: boolean;
  }>;
  quoteItems: Array<{
    id: string;
    quote_id: string;
    specification: string;
    pricing_unit: string;
    unit_price: number;
    original_unit_price?: number | null;
    tax_basis?: string | null;
    conditional_charges?: unknown;
    min_order_charge?: number | null;
    resource_type?: string | null;
    source_page?: number | null;
    source_cell_ref?: string | null;
  }>;
  referenceDate?: Date;
}): InspectedSupplierQuoteOffer[] {
  const quoteMap = new Map(params.quotes.map((q) => [q.id, q]));
  const refTime = (params.referenceDate ?? new Date()).getTime();
  const out: InspectedSupplierQuoteOffer[] = [];

  for (const item of params.quoteItems) {
    const q = quoteMap.get(item.quote_id);
    if (!q) continue;
    const taxBasis =
      item.tax_basis === "included" || item.tax_basis === "excluded"
        ? item.tax_basis
        : q.vat_included
          ? "included"
          : "unknown";
    const isExpired =
      q.status === "expired" ||
      Boolean(q.validity_date && new Date(q.validity_date).getTime() < refTime);

    const chargesArr = Array.isArray(item.conditional_charges)
      ? (item.conditional_charges as Array<{ label?: string; amount?: number }>)
      : [];
    const pumpFee = chargesArr
      .filter((c) => /(ضخ|بمب|pump)/i.test(String(c.label ?? "")))
      .reduce((s, c) => s + (Number(c.amount) || 0), 0);

    out.push({
      quoteId: q.id,
      quoteItemId: item.id,
      supplierName: q.supplier_name,
      quoteNo: q.quote_no ?? "—",
      versionNo: Number(q.version_no ?? 1),
      status: q.status ?? "quoted",
      validityDate: q.validity_date ?? null,
      isExpired,
      specification: item.specification,
      pricingUnit: item.pricing_unit,
      originalUnitPrice: Number(item.original_unit_price ?? item.unit_price ?? 0),
      taxBasis,
      hasValidVatBasis: taxBasis !== "unknown",
      conditionalPumpingFee: pumpFee,
      resourceType: item.resource_type ?? "material",
      sourcePage: item.source_page ?? null,
      sourceCellRef: item.source_cell_ref ?? null,
    });
  }

  return out;
}

export function matchSelectedBoqItemsTool(params: {
  items: FullBoqRowInput[];
  paAnalyzedIds: Set<string>;
  templates?: BreakdownTemplate[];
}): BoqItemMatchResult[] {
  return params.items
    .filter((i) => isEligibleForBoqMatching(i))
    .map((i) =>
      matchBoqItemToTemplates({
        boqItemId: i.id,
        itemNo: i.item_no ?? "",
        descriptionAr: i.description_ar ?? "",
        descriptionEn: i.description_en ?? null,
        unit: i.unit || "وحدة",
        hasExistingManualAnalysis:
          Number(i.manual_unit_price ?? 0) > 0 || i.rate_source === "manual" || params.paAnalyzedIds.has(i.id),
        ...(params.templates ? { templates: params.templates } : {}),
      }),
    );
}
