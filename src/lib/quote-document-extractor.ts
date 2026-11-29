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
import type { OcrProgressEvent } from "./quote-ocr-worker";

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
  ocrConfidence?: number | null;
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
  ocrConfidence?: number | null;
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

const KNOWN_UOM_PATTERN =
  "(م3|م³|م2|م²|م\\.ط|متر\\s*مكعب|متر\\s*مربع|متر\\s*طولي|م|كجم|طن|حبة|عدد|لتر|كيس|برميل|طقم|مقطوعية|m3|m³|m2|m²|lm|m|kg|ton|mt|pcs|pc|nos|no|ltr|bag|set|ls|day|hr)";

function extractQuoteMetadataFromText(text: string): {
  supplierName: string | null;
  quoteNo: string | null;
  revisionLabel: string | null;
  validityDays: number | null;
} {
  const normalized = normalizeArabicNumerals(text);
  const supM = normalized.match(/(?:المورد|الشركة|السادة|Supplier|Vendor|Company)\s*[:：]\s*([^\n|]{2,80})/i);
  const qM = normalized.match(/(?:رقم العرض|رقم التسعيرة|Quote\s*No\.?|Quotation\s*#?|Ref\.?)\s*[:：#]?\s*([A-Za-z0-9\-_/]{2,40})/i);
  const revM = normalized.match(/\b(Rev\.?\s*\d+|BAFO)\b/i);
  const valM = normalized.match(/(?:صلاحية|صالح لمدة|Valid(?:ity)?)\s*[:：]?\s*(\d{1,3})\s*(?:يوم|أيام|days?)/i);
  return {
    supplierName: supM ? supM[1]!.trim() : null,
    quoteNo: qM ? qM[1]!.trim() : null,
    revisionLabel: revM ? revM[1]!.trim() : null,
    validityDays: valM ? Number(valM[1]) : null,
  };
}

function parseOcrOrTextLine(line: string): {
  description: string;
  unit: string;
  quantity: number | null;
  unitPrice: number | null;
  lineTotal: number | null;
} | null {
  // 1. Delimited format: "Description | Unit | [Qty] | Price [| Total]"
  const sepMatch = line.match(
    /^(.+?)\s*[|\t;—–]+\s*([A-Za-z\u0600-\u06FF0-9²³./%]+)\s*[|\t;—–]+\s*(?:(\d+(?:[.,]\d+)?)\s*[|\t;—–]+\s*)?(\d+(?:[.,]\d+)?)(?:\s*[|\t;—–]+\s*(\d+(?:[.,]\d+)?))?(?:\s*(?:ر\.?س|SAR))?/i,
  );
  if (sepMatch) {
    return {
      description: sepMatch[1]!.trim(),
      unit: sepMatch[2]!.trim() || "وحدة",
      quantity: sepMatch[3] ? parseLocalizedNumber(sepMatch[3]) : null,
      unitPrice: parseLocalizedNumber(sepMatch[4]),
      lineTotal: sepMatch[5] ? parseLocalizedNumber(sepMatch[5]) : null,
    };
  }

  // 2. Space-aligned OCR table row using known construction UOM token:
  // e.g. "1 خرسانة جاهزة C40 م3 120 248.00 29,760.00" or "Ready Mix Concrete m3 100 245.00 SAR"
  const uomRegex = new RegExp(
    `^(?:\\d+[.)\\s-]+)?(.+?)\\s+${KNOWN_UOM_PATTERN}\\s+(\\d[\\d.,]*(?:\\s+\\d[\\d.,]*){0,2})(?:\\s*(?:ر\\.?س|SAR))?\\s*$`,
    "i",
  );
  const ocrMatch = line.match(uomRegex);
  if (!ocrMatch) return null;

  const desc = ocrMatch[1]!.trim();
  const unit = ocrMatch[2]!.trim();
  const nums = ocrMatch[3]!
    .trim()
    .split(/\s+/)
    .map((tok) => parseLocalizedNumber(tok))
    .filter((n): n is number => n !== null);

  if (nums.length === 0) return null;
  if (nums.length === 1) {
    return { description: desc, unit, quantity: null, unitPrice: nums[0]!, lineTotal: null };
  }
  if (nums.length === 2) {
    return { description: desc, unit, quantity: nums[0]!, unitPrice: nums[1]!, lineTotal: null };
  }
  return {
    description: desc,
    unit,
    quantity: nums[0]!,
    unitPrice: nums[1]!,
    lineTotal: nums[2]!,
  };
}

export function extractQuoteDraftFromPages(params: {
  fileName: string;
  sha256: string;
  pages: Array<{ pageNumber: number; text: string; confidence?: number; isScanned?: boolean }>;
  sourceKind?: QuoteSourceKind;
  homogeneousSamples?: number[];
}): ExtractedQuoteDraft {
  const fullText = normalizeArabicNumerals(params.pages.map((p) => p.text).join("\n"));
  const taxBasis = detectTaxBasisFromText(fullText);
  const meta = extractQuoteMetadataFromText(fullText);
  const lines: ExtractedQuoteDraftLine[] = [];
  const warnings: string[] = [];

  for (const page of params.pages) {
    const normalized = normalizeArabicNumerals(page.text);
    const rawLines = normalized.split(/\r?\n/);

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i]!.trim();
      if (!line || line.length < 4 || isSummaryOrTotalText(line)) continue;

      const parsed = parseOcrOrTextLine(line);
      if (!parsed) continue;

      const charges = extractConditionalChargesFromText(line);
      const comp = computeNormalizedQuoteComparison({
        rawUnitPrice: parsed.unitPrice,
        taxBasis,
        conditionalCharges: charges,
      });
      const outlier = detectOutlierAgainstSamples(
        comp.effectiveComparisonRate,
        params.homogeneousSamples ?? [],
      );

      let arithmeticMismatch = false;
      if (parsed.quantity !== null && parsed.unitPrice !== null && parsed.lineTotal !== null && parsed.lineTotal > 0) {
        const expected = parsed.quantity * parsed.unitPrice;
        arithmeticMismatch = Math.abs(expected - parsed.lineTotal) > Math.max(1, parsed.lineTotal * 0.02);
      }
      const lowOcrConf = typeof page.confidence === "number" && page.confidence < 70;
      const reviewReasons: string[] = [];
      if (parsed.unitPrice === null) reviewReasons.push("السعر مفقود");
      if (taxBasis === "unknown") reviewReasons.push("حالة الضريبة غير محددة");
      if (arithmeticMismatch) reviewReasons.push("عدم تطابق (الكمية × السعر ≠ الإجمالي) في قراءة OCR");
      if (lowOcrConf) reviewReasons.push(`ثقة OCR منخفضة (${Math.round(page.confidence!)}%)`);

      lines.push({
        id: `p${page.pageNumber}-line-${i + 1}`,
        description: parsed.description,
        unit: parsed.unit,
        quantity: parsed.quantity,
        rawUnitPrice: parsed.unitPrice,
        taxBasis,
        netExclVatPrice: comp.netExclVatPrice,
        discountPct: 0,
        conditionalCharges: charges,
        effectiveComparisonRate: comp.effectiveComparisonRate,
        isLumpSum: /(مقطوعية|lump\s*sum|\bls\b)/i.test(line),
        isAlternative: /(بديل|اختياري|alternative|option)/i.test(line),
        isOutlier: outlier.isOutlier,
        outlierReason: outlier.reason,
        needsReview: reviewReasons.length > 0,
        reviewReason: reviewReasons.length > 0 ? reviewReasons.join(" · ") : null,
        ocrConfidence: page.confidence ?? null,
        evidence: {
          pageNumber: page.pageNumber,
          rowNumber: i + 1,
          rawText: line,
        },
      });
    }
  }

  const avgConfidence =
    params.pages.length > 0 && params.pages.some((p) => typeof p.confidence === "number")
      ? Number(
          (
            params.pages.reduce((s, p) => s + (p.confidence ?? 0), 0) /
            params.pages.length
          ).toFixed(1),
        )
      : null;

  if (lines.length === 0) {
    warnings.push("لم يتم العثور على سطور جدولية واضحة بعد التحليل؛ يرجى مراجعة المستند أو إدخال البنود يدوياً.");
  }

  return {
    fileName: params.fileName,
    sha256: params.sha256,
    sourceKind: params.sourceKind ?? "pdf_digital",
    extractorVersion: EXTRACTOR_VERSION,
    supplierName: meta.supplierName,
    quoteNo: meta.quoteNo,
    revisionLabel: meta.revisionLabel,
    validityDays: meta.validityDays,
    currency: "SAR",
    taxBasis,
    ocrConfidence: avgConfidence,
    needsOcrReview: lines.length === 0 || (avgConfidence !== null && avgConfidence < 75),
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
  return extractQuoteDraftFromPages({
    fileName: params.fileName,
    sha256: params.sha256,
    pages: [{ pageNumber: 1, text: params.text }],
    ...(params.sourceKind ? { sourceKind: params.sourceKind } : {}),
    ...(params.homogeneousSamples ? { homogeneousSamples: params.homogeneousSamples } : {}),
  });
}

export async function extractQuoteDraftFromFile(
  file: File,
  homogeneousSamples: number[] = [],
  onProgress?: (ev: OcrProgressEvent) => void,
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

  if (lower.endsWith(".pdf")) {
    const { extractPdfDocumentPages } = await import("./quote-ocr-worker");
    const pdfRes = await extractPdfDocumentPages(buffer, onProgress);
    return extractQuoteDraftFromPages({
      fileName: file.name,
      sha256,
      pages: pdfRes.pages,
      sourceKind: pdfRes.usedOcr ? "image_ocr" : "pdf_digital",
      homogeneousSamples,
    });
  }

  // Image files (PNG / JPG / JPEG / WEBP / BMP / TIFF) -> Local Tesseract ara+eng OCR
  const { runLocalOcrOnImageFile } = await import("./quote-ocr-worker");
  const ocrRes = await runLocalOcrOnImageFile(file, onProgress);
  return extractQuoteDraftFromPages({
    fileName: file.name,
    sha256,
    pages: ocrRes.pages,
    sourceKind: "image_ocr",
    homogeneousSamples,
  });
}
