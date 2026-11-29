/**
 * Supplier Quote Document Extraction & Commercial Normalization Engine
 * Implements RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN.md (lines 246-253):
 * - SHA-256 source provenance & per-field evidence (sheet/cell or page/line)
 * - XLSX cell/formula/value extraction (skipping summary/total rows)
 * - Digital PDF text & OCR line parser with Arabic/Indic numeral normalization
 * - Commercial normalization: tax_basis (included/excluded/unknown) & conditional fees (e.g. pump + cooling)
 * - Outlier detection against homogeneous historical price samples
 */

import * as XLSX from "xlsx";

export type QuoteSourceKind = "xlsx" | "pdf_digital" | "image_ocr" | "text";
export type TaxBasis = "included" | "excluded" | "unknown";

export interface QuoteFieldEvidence {
  sheetName?: string;
  pageNumber?: number;
  rowNumber?: number;
  cellRef?: string;
  rawText: string;
}

export interface ConditionalCharge {
  label: string;
  amount: number;
  unit: string;
  minQty?: number | null;
  conditionText?: string | null;
  appliesByDefault: boolean;
}

export interface ExtractedQuoteDraftLine {
  id: string;
  description: string;
  unit: string;
  quantity: number | null;
  rawUnitPrice: number | null;
  taxBasis: TaxBasis;
  netExclVatPrice: number | null;
  discountPct: number;
  conditionalCharges: ConditionalCharge[];
  effectiveComparisonRate: number | null;
  isLumpSum: boolean;
  isAlternative: boolean;
  isOutlier: boolean;
  outlierReason?: string | null;
  needsReview: boolean;
  reviewReason?: string | null;
  evidence: QuoteFieldEvidence;
}

export interface ExtractedQuoteDraft {
  fileName: string;
  sha256: string;
  sourceKind: QuoteSourceKind;
  extractorVersion: string;
  supplierName?: string | null;
  quoteNo?: string | null;
  revisionLabel?: string | null;
  validityDays?: number | null;
  currency: string;
  taxBasis: TaxBasis;
  deliveryTerms?: string | null;
  paymentTerms?: string | null;
  needsOcrReview: boolean;
  lines: ExtractedQuoteDraftLine[];
  warnings: string[];
}

const EXTRACTOR_VERSION = "quote-extractor-v1.0";

const ARABIC_INDIC_MAP: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "٫": ".",
  "،": ",",
};

export function normalizeArabicNumerals(input: string): string {
  return String(input ?? "").replace(/[٠-٩٫،]/g, (ch) => ARABIC_INDIC_MAP[ch] ?? ch);
}

export function parseLocalizedNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  const normalized = normalizeArabicNumerals(String(raw ?? ""))
    .replace(/[^\d.,-]/g, "")
    .replace(/,(?=\d{3}(?:\D|$))/g, "")
    .replace(",", ".");
  if (!normalized || normalized === "-" || normalized === ".") return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

export async function computeBufferSha256(bytes: ArrayBuffer): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic fallback if WebCrypto subtle is unavailable
  const view = new Uint8Array(bytes);
  let h1 = 0x811c9dc5;
  for (let i = 0; i < view.length; i++) {
    h1 ^= view[i]!;
    h1 = Math.imul(h1, 0x01000193);
  }
  return `fallback-${(h1 >>> 0).toString(16).padStart(8, "0")}-${view.length}`;
}

export function computeNormalizedQuoteComparison(params: {
  rawUnitPrice: number | null;
  taxBasis: TaxBasis;
  vatRate?: number;
  discountPct?: number;
  conditionalCharges?: ConditionalCharge[];
  applyConditionalCharges?: boolean;
}): {
  netExclVatPrice: number | null;
  effectiveComparisonRate: number | null;
} {
  const {
    rawUnitPrice,
    taxBasis,
    vatRate = 0.15,
    discountPct = 0,
    conditionalCharges = [],
    applyConditionalCharges = true,
  } = params;

  if (rawUnitPrice === null || !Number.isFinite(rawUnitPrice)) {
    return { netExclVatPrice: null, effectiveComparisonRate: null };
  }

  // If tax basis is unknown, leave netExclVatPrice null until estimator resolves it (Plan line 251)
  if (taxBasis === "unknown") {
    return { netExclVatPrice: null, effectiveComparisonRate: null };
  }

  const discounted = rawUnitPrice * (1 - Math.max(0, Math.min(100, discountPct)) / 100);
  const netBase = taxBasis === "included" ? discounted / (1 + vatRate) : discounted;
  const chargesSum = applyConditionalCharges
    ? conditionalCharges
        .filter((c) => c.appliesByDefault)
        .reduce((s, c) => s + (Number.isFinite(c.amount) ? c.amount : 0), 0)
    : 0;

  return {
    netExclVatPrice: Number(netBase.toFixed(4)),
    effectiveComparisonRate: Number((netBase + chargesSum).toFixed(4)),
  };
}

export function detectOutlierAgainstSamples(
  rate: number | null,
  homogeneousSamples: number[],
): { isOutlier: boolean; reason: string | null } {
  if (rate === null || homogeneousSamples.length < 2) {
    return { isOutlier: false, reason: null };
  }
  const sorted = [...homogeneousSamples].filter((n) => n > 0).sort((a, b) => a - b);
  if (sorted.length < 2) return { isOutlier: false, reason: null };
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
  if (median <= 0) return { isOutlier: false, reason: null };
  const ratio = Math.abs(rate - median) / median;
  if (ratio > 0.35) {
    return {
      isOutlier: true,
      reason: `انحراف ${(ratio * 100).toFixed(0)}% عن الوسيط المرجعي (${median.toFixed(2)})`,
    };
  }
  return { isOutlier: false, reason: null };
}

function isSummaryOrTotalText(text: string): boolean {
  const lower = normalizeArabicNumerals(text).toLowerCase().trim();
  return (
    /^total\b|^sub\s*total\b|^grand\s*total\b|^vat\b/.test(lower) ||
    /^(الإجمالي|المجموع|المجموع الفرعي|ضريبة القيمة المضافة|الصافي المستحق)/.test(lower)
  );
}

function detectTaxBasisFromText(text: string): TaxBasis {
  const lower = normalizeArabicNumerals(text).toLowerCase();
  if (/(غير\s*شامل\s*الضريبة|بدون\s*ضريبة|قبل\s*الضريبة|excl(?:uding)?\s*vat|vat\s*excluded|\+\s*vat|\+\s*15%)/.test(lower)) {
    return "excluded";
  }
  if (/(شامل\s*الضريبة|شاملاً\s*الضريبة|incl(?:uding)?\s*vat|vat\s*included|inclusive\s*of\s*vat)/.test(lower)) {
    return "included";
  }
  return "unknown";
}

function extractConditionalChargesFromText(text: string): ConditionalCharge[] {
  const normalized = normalizeArabicNumerals(text);
  const charges: ConditionalCharge[] = [];
  const pumpMatch = normalized.match(/(?:ضخ|بمب|pump(?:ing)?)\s*[:+]?\s*(\d+(?:\.\d+)?)/i);
  if (pumpMatch) {
    charges.push({
      label: "رسوم ضخ (Pumping)",
      amount: Number(pumpMatch[1]),
      unit: "م³",
      conditionText: "عند طلب المضخة",
      appliesByDefault: true,
    });
  }
  const coolingMatch = normalized.match(/(?:تبريد|ثلج|chilled|cooling)\s*[:+]?\s*(\d+(?:\.\d+)?)/i);
  if (coolingMatch) {
    charges.push({
      label: "رسوم تبريد (Cooling)",
      amount: Number(coolingMatch[1]),
      unit: "م³",
      conditionText: "عند اشتراط التبريد",
      appliesByDefault: true,
    });
  }
  return charges;
}

export function extractQuoteDraftFromXlsxBuffer(params: {
  fileName: string;
  sha256: string;
  buffer: ArrayBuffer;
  homogeneousSamples?: number[];
}): ExtractedQuoteDraft {
  const wb = XLSX.read(params.buffer, { type: "array", cellFormula: true });
  const lines: ExtractedQuoteDraftLine[] = [];
  const warnings: string[] = [];
  let detectedTaxBasis: TaxBasis = "unknown";
  let supplierName: string | null = null;
  let quoteNo: string | null = null;

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws["!ref"]) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" });

    // Detect metadata & header row
    let headerIdx = -1;
    let descCol = -1;
    let unitCol = -1;
    let qtyCol = -1;
    let priceCol = -1;

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r] ?? [];
      const rowText = row.map((c) => String(c ?? "")).join(" ");
      if (detectedTaxBasis === "unknown") {
        const tb = detectTaxBasisFromText(rowText);
        if (tb !== "unknown") detectedTaxBasis = tb;
      }
      if (!supplierName) {
        const supM = rowText.match(/(?:المورد|الشركة|Supplier)\s*[:：]\s*([^\n|]+)/i);
        if (supM) supplierName = supM[1]!.trim();
      }
      if (!quoteNo) {
        const qM = rowText.match(/(?:رقم العرض|Quote\s*No\.?|Ref\.?)\s*[:：#]?\s*([A-Za-z0-9\-_/]+)/i);
        if (qM) quoteNo = qM[1]!.trim();
      }

      if (headerIdx === -1) {
        const lowerCells = row.map((c) => normalizeArabicNumerals(String(c ?? "")).toLowerCase().trim());
        const dIdx = lowerCells.findIndex((c) => /(وصف|البيان|البند|الصنف|description|item)/.test(c));
        const pIdx = lowerCells.findIndex((c) => /(سعر|الفئة|rate|unit\s*price|price)/.test(c));
        if (dIdx !== -1 && pIdx !== -1) {
          headerIdx = r;
          descCol = dIdx;
          priceCol = pIdx;
          unitCol = lowerCells.findIndex((c) => /(وحدة|unit|uom)/.test(c));
          qtyCol = lowerCells.findIndex((c) => /(كمية|الكمية|qty|quantity)/.test(c));
          continue;
        }
      }

      if (headerIdx !== -1 && r > headerIdx) {
        const desc = String(row[descCol] ?? "").trim();
        if (!desc || isSummaryOrTotalText(desc)) continue;
        const price = parseLocalizedNumber(row[priceCol]);
        const qty = qtyCol !== -1 ? parseLocalizedNumber(row[qtyCol]) : null;
        const unit = unitCol !== -1 ? String(row[unitCol] ?? "").trim() || "وحدة" : "وحدة";
        if (price === null && qty === null) continue;

        const rowCharges = extractConditionalChargesFromText(rowText);
        const lineTaxBasis = detectTaxBasisFromText(rowText);
        const effectiveTaxBasis = lineTaxBasis !== "unknown" ? lineTaxBasis : detectedTaxBasis;
        const comp = computeNormalizedQuoteComparison({
          rawUnitPrice: price,
          taxBasis: effectiveTaxBasis,
          conditionalCharges: rowCharges,
        });
        const outlier = detectOutlierAgainstSamples(
          comp.effectiveComparisonRate,
          params.homogeneousSamples ?? [],
        );
        const cellAddr = XLSX.utils.encode_cell({ r, c: priceCol });

        lines.push({
          id: `${sheetName}-${r + 1}`,
          description: desc,
          unit,
          quantity: qty,
          rawUnitPrice: price,
          taxBasis: effectiveTaxBasis,
          netExclVatPrice: comp.netExclVatPrice,
          discountPct: 0,
          conditionalCharges: rowCharges,
          effectiveComparisonRate: comp.effectiveComparisonRate,
          isLumpSum: /(مقطوعية|lump\s*sum|\bls\b)/i.test(desc + " " + unit),
          isAlternative: /(بديل|اختياري|alternative|option)/i.test(desc),
          isOutlier: outlier.isOutlier,
          outlierReason: outlier.reason,
          needsReview: price === null || effectiveTaxBasis === "unknown",
          reviewReason:
            price === null
              ? "السعر مفقود"
              : effectiveTaxBasis === "unknown"
                ? "حالة الضريبة غير محددة"
                : null,
          evidence: {
            sheetName,
            rowNumber: r + 1,
            cellRef: cellAddr,
            rawText: rowText.trim(),
          },
        });
      }
    }
  }

  if (lines.length === 0) {
    warnings.push("لم يتم العثور على جدول بنود مسعرة تلقائياً في ملف Excel؛ يرجى مراجعة الأعمدة.");
  }

  return {
    fileName: params.fileName,
    sha256: params.sha256,
    sourceKind: "xlsx",
    extractorVersion: EXTRACTOR_VERSION,
    supplierName,
    quoteNo,
    currency: "SAR",
    taxBasis: detectedTaxBasis,
    needsOcrReview: false,
    lines,
    warnings,
  };
}

export function extractQuoteDraftFromText(params: {
  fileName: string;
  sha256: string;
  text: string;
  sourceKind?: QuoteSourceKind;
  homogeneousSamples?: number[];
}): ExtractedQuoteDraft {
  const normalized = normalizeArabicNumerals(params.text);
  const rawLines = normalized.split(/\r?\n/);
  const taxBasis = detectTaxBasisFromText(normalized);
  const lines: ExtractedQuoteDraftLine[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!.trim();
    if (!line || line.length < 4 || isSummaryOrTotalText(line)) continue;

    // Match patterns like: "خرسانة جاهزة 40 ميجا | م3 | 120 | 245" or "Concrete 40 MPa - m3 - 245 SAR"
    const sepMatch = line.match(
      /^(.+?)\s*[|\t;—–-]+\s*([A-Za-z\u0600-\u06FF0-9²³/%]+)\s*[|\t;—–-]+\s*(?:(\d+(?:[.,]\d+)?)\s*[|\t;—–-]+\s*)?(\d+(?:[.,]\d+)?)(?:\s*(?:ر\.?س|SAR))?/i,
    );
    if (!sepMatch) continue;

    const desc = sepMatch[1]!.trim();
    const unit = sepMatch[2]!.trim() || "وحدة";
    const qty = sepMatch[3] ? parseLocalizedNumber(sepMatch[3]) : null;
    const price = parseLocalizedNumber(sepMatch[4]);
    const charges = extractConditionalChargesFromText(line);
    const comp = computeNormalizedQuoteComparison({
      rawUnitPrice: price,
      taxBasis,
      conditionalCharges: charges,
    });
    const outlier = detectOutlierAgainstSamples(
      comp.effectiveComparisonRate,
      params.homogeneousSamples ?? [],
    );

    lines.push({
      id: `line-${i + 1}`,
      description: desc,
      unit,
      quantity: qty,
      rawUnitPrice: price,
      taxBasis,
      netExclVatPrice: comp.netExclVatPrice,
      discountPct: 0,
      conditionalCharges: charges,
      effectiveComparisonRate: comp.effectiveComparisonRate,
      isLumpSum: /(مقطوعية|lump\s*sum|\bls\b)/i.test(line),
      isAlternative: /(بديل|اختياري|alternative|option)/i.test(line),
      isOutlier: outlier.isOutlier,
      outlierReason: outlier.reason,
      needsReview: price === null || taxBasis === "unknown",
      reviewReason: taxBasis === "unknown" ? "حالة الضريبة غير محددة" : null,
      evidence: {
        pageNumber: 1,
        rowNumber: i + 1,
        rawText: line,
      },
    });
  }

  if (lines.length === 0) {
    warnings.push("المستند مصوّر أو لا يحتوي على نص جدولي واضح — يتطلب مراجعة يدوية أو OCR.");
  }

  return {
    fileName: params.fileName,
    sha256: params.sha256,
    sourceKind: params.sourceKind ?? "pdf_digital",
    extractorVersion: EXTRACTOR_VERSION,
    currency: "SAR",
    taxBasis,
    needsOcrReview: lines.length === 0,
    lines,
    warnings,
  };
}

export async function extractQuoteDraftFromFile(
  file: File,
  homogeneousSamples: number[] = [],
): Promise<ExtractedQuoteDraft> {
  const buffer = await file.arrayBuffer();
  const sha256 = await computeBufferSha256(buffer);
  const lower = file.name.toLowerCase();

  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    return extractQuoteDraftFromXlsxBuffer({
      fileName: file.name,
      sha256,
      buffer,
      homogeneousSamples,
    });
  }

  if (lower.endsWith(".txt") || lower.endsWith(".csv")) {
    const text = new TextDecoder("utf-8").decode(buffer);
    return extractQuoteDraftFromText({
      fileName: file.name,
      sha256,
      text,
      sourceKind: "text",
      homogeneousSamples,
    });
  }

  // Digital PDF best-effort text stream scan; scanned PDF/images flag needsOcrReview
  if (lower.endsWith(".pdf")) {
    const rawLatin = new TextDecoder("latin1").decode(buffer);
    const textMatches = Array.from(rawLatin.matchAll(/\(([^()]{3,160})\)\s*Tj/g)).map((m) => m[1] ?? "");
    const extracted = textMatches.join("\n");
    return extractQuoteDraftFromText({
      fileName: file.name,
      sha256,
      text: extracted,
      sourceKind: "pdf_digital",
      homogeneousSamples,
    });
  }

  return {
    fileName: file.name,
    sha256,
    sourceKind: "image_ocr",
    extractorVersion: EXTRACTOR_VERSION,
    currency: "SAR",
    taxBasis: "unknown",
    needsOcrReview: true,
    lines: [],
    warnings: ["ملف صورة: تم تسجيل البصمة SHA-256، ويرجى مراجعة البنود أو إدخالها قبل النشر."],
  };
}
