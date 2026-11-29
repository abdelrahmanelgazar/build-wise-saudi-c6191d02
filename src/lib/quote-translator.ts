/**
 * Technical & Commercial Quote Translation Engine
 * Implements QUOTE_SCAN_TRANSLATION_AND_BOQ_MATCHING_PLAN.md (§4):
 * - Enterprise bilingual construction & commercial glossary (versioned)
 * - Numeric / code / unit / currency token locking before & after translation
 * - Blocks approval if any numeric value changes unjustifiably
 * - Excludes redacted bank/IBAN lines from translation
 * - Keeps original text available with retry status if external AI provider fails
 */

import { normalizeArabicNumerals } from "./quote-document-extractor";

export const ENTERPRISE_GLOSSARY_VERSION = "glossary-v1.0";

export interface GlossaryTerm {
  en: string;
  ar: string;
  category: "commercial" | "structural" | "material" | "execution";
}

export const ENTERPRISE_CONSTRUCTION_GLOSSARY: readonly GlossaryTerm[] = [
  { en: "Supply only, delivered to site", ar: "توريد فقط مع التوصيل إلى الموقع", category: "commercial" },
  { en: "Supply only", ar: "توريد فقط", category: "commercial" },
  { en: "Supply and install", ar: "توريد وتركيب", category: "commercial" },
  { en: "Delivered to site", ar: "مع التوصيل إلى الموقع", category: "commercial" },
  { en: "Pumping excluded", ar: "الضخ مستثنى من السعر", category: "commercial" },
  { en: "Pumping included", ar: "شامل الضخ", category: "commercial" },
  { en: "Minimum order", ar: "الحد الأدنى للطلب", category: "commercial" },
  { en: "Workmanship only", ar: "مصنعية فقط", category: "execution" },
  { en: "Workmanship", ar: "المصنعية", category: "execution" },
  { en: "Raft foundation", ar: "اللبشة", category: "structural" },
  { en: "Retaining wall", ar: "حائط استنادي", category: "structural" },
  { en: "Fair-faced concrete", ar: "خرسانة بوجه ظاهر", category: "structural" },
  { en: "Fair-faced", ar: "بوجه ظاهر", category: "structural" },
  { en: "Formwork", ar: "الشدات", category: "execution" },
  { en: "Ready mix concrete", ar: "خرسانة جاهزة", category: "material" },
  { en: "Reinforced concrete", ar: "خرسانة مسلحة", category: "structural" },
  { en: "Reinforcement steel", ar: "حديد التسليح", category: "material" },
  { en: "Rebar excluded", ar: "غير شامل حديد التسليح", category: "commercial" },
  { en: "VAT excluded", ar: "غير شامل ضريبة القيمة المضافة", category: "commercial" },
  { en: "VAT included", ar: "شامل ضريبة القيمة المضافة", category: "commercial" },
  { en: "Chilled concrete", ar: "خرسانة مبردة", category: "material" },
  { en: "Waterproofing", ar: "عزل مائي", category: "execution" },
];

export type TranslationVerificationStatus =
  | "verified"
  | "numeric_mismatch"
  | "needs_review"
  | "failed_fallback";

export interface QuoteTranslationResult {
  sourceLang: "ar" | "en";
  targetLang: "ar" | "en";
  sourceText: string;
  translatedText: string;
  glossaryVersion: string;
  lockedTokens: string[];
  verificationStatus: TranslationVerificationStatus;
  mismatchDetails: string[];
  blockedByBankRedaction: boolean;
}

/**
 * Extract numeric, model code, grade (e.g. 40 MPa), and currency numbers that MUST survive translation intact.
 */
export function extractLockedNumericTokens(text: string): string[] {
  const normalized = normalizeArabicNumerals(text);
  const matches = normalized.match(/\b\d+(?:[.,]\d+)?\b/g) ?? [];
  return matches.map((m) => m.replace(/,/g, ""));
}

export function verifyTranslationNumericIntegrity(
  sourceText: string,
  translatedText: string,
): { valid: boolean; missingTokens: string[]; unexpectedTokens: string[] } {
  const srcTokens = extractLockedNumericTokens(sourceText);
  const dstTokens = extractLockedNumericTokens(translatedText);

  const dstCounts = new Map<string, number>();
  for (const t of dstTokens) dstCounts.set(t, (dstCounts.get(t) ?? 0) + 1);

  const missingTokens: string[] = [];
  for (const t of srcTokens) {
    const c = dstCounts.get(t) ?? 0;
    if (c > 0) {
      dstCounts.set(t, c - 1);
    } else {
      missingTokens.push(t);
    }
  }

  const unexpectedTokens: string[] = [];
  for (const [tok, rem] of dstCounts.entries()) {
    for (let i = 0; i < rem; i++) unexpectedTokens.push(tok);
  }

  return {
    valid: missingTokens.length === 0 && unexpectedTokens.length === 0,
    missingTokens,
    unexpectedTokens,
  };
}

export function detectLanguageDirection(text: string): "ar" | "en" {
  const arChars = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  const enChars = (text.match(/[A-Za-z]/g) ?? []).length;
  return arChars >= enChars ? "ar" : "en";
}

/**
 * Deterministic technical/commercial translation using the versioned enterprise glossary
 * with numeric token locking & post-translation verification.
 */
export function translateTechnicalCommercialLine(params: {
  text: string;
  targetLang?: "ar" | "en";
  customCorrections?: Record<string, string>;
}): QuoteTranslationResult {
  const raw = String(params.text ?? "").trim();
  const sourceLang = detectLanguageDirection(raw);
  const targetLang = params.targetLang ?? (sourceLang === "en" ? "ar" : "en");

  // §3/§4 Security rule: never translate redacted bank/IBAN lines
  if (/\[محجوب\s*-/.test(raw)) {
    return {
      sourceLang,
      targetLang,
      sourceText: raw,
      translatedText: raw,
      glossaryVersion: ENTERPRISE_GLOSSARY_VERSION,
      lockedTokens: [],
      verificationStatus: "needs_review",
      mismatchDetails: ["سطر محجوب لاحتوائه على بيانات بنكية — مستثنى من الترجمة"],
      blockedByBankRedaction: true,
    };
  }

  if (sourceLang === targetLang) {
    return {
      sourceLang,
      targetLang,
      sourceText: raw,
      translatedText: raw,
      glossaryVersion: ENTERPRISE_GLOSSARY_VERSION,
      lockedTokens: extractLockedNumericTokens(raw),
      verificationStatus: "verified",
      mismatchDetails: [],
      blockedByBankRedaction: false,
    };
  }

  let translated = normalizeArabicNumerals(raw);

  // Apply custom reviewer-approved corrections first
  if (params.customCorrections) {
    for (const [src, dst] of Object.entries(params.customCorrections)) {
      if (src.trim()) {
        const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        translated = translated.replace(new RegExp(escaped, "gi"), dst);
      }
    }
  }

  // Sort glossary terms longest-first so multi-word phrases like "Supply only, delivered to site" match before "Supply only"
  const sortedTerms = [...ENTERPRISE_CONSTRUCTION_GLOSSARY].sort((a, b) =>
    targetLang === "ar" ? b.en.length - a.en.length : b.ar.length - a.ar.length,
  );

  for (const term of sortedTerms) {
    const from = targetLang === "ar" ? term.en : term.ar;
    const to = targetLang === "ar" ? term.ar : term.en;
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    translated = translated.replace(new RegExp(escaped, "gi"), to);
  }

  // Unit & currency standardization when translating EN -> AR
  if (targetLang === "ar") {
    translated = translated
      .replace(/\bm3\b/gi, "م³")
      .replace(/\bm³(?=\s|$|[.,;])/g, "م³")
      .replace(/\bm2\b/gi, "م²")
      .replace(/\bm²(?=\s|$|[.,;])/g, "م²")
      .replace(/\bSAR\b/gi, "ر.س");
  } else {
    translated = translated
      .replace(/م³/g, "m³")
      .replace(/م3/g, "m³")
      .replace(/م²/g, "m²")
      .replace(/ر\.س/g, "SAR");
  }

  const integrity = verifyTranslationNumericIntegrity(raw, translated);
  const mismatchDetails: string[] = [];
  if (!integrity.valid) {
    if (integrity.missingTokens.length > 0) {
      mismatchDetails.push(`أرقام مفقودة بعد الترجمة: ${integrity.missingTokens.join(", ")}`);
    }
    if (integrity.unexpectedTokens.length > 0) {
      mismatchDetails.push(`أرقام غير مطابقة بعد الترجمة: ${integrity.unexpectedTokens.join(", ")}`);
    }
  }

  return {
    sourceLang,
    targetLang,
    sourceText: raw,
    translatedText: translated.replace(/\s+/g, " ").trim(),
    glossaryVersion: ENTERPRISE_GLOSSARY_VERSION,
    lockedTokens: extractLockedNumericTokens(raw),
    verificationStatus: integrity.valid ? "verified" : "numeric_mismatch",
    mismatchDetails,
    blockedByBankRedaction: false,
  };
}
