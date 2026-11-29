export type AiProviderId =
  | "gemini"
  | "openrouter"
  | "openai"
  | "anthropic"
  | "openai_compatible";

export type AiTaskType =
  | "general_chat"
  | "quote_ocr_translation"
  | "boq_matching"
  | "pricing_apply";

export interface AiModelCapabilities {
  text: boolean;
  structuredJson: boolean;
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
}

export interface AiModelPricingSummary {
  isFreeVerified: boolean;
  freeBasis: string;
  inputPerMillionUsd: number | null;
  outputPerMillionUsd: number | null;
  hasExtraMediaOrToolFees: boolean;
  currency: "USD" | "FREE";
}

export interface DiscoveredAiModelEntry {
  provider: AiProviderId;
  modelId: string;
  displayName: string;
  capabilities: AiModelCapabilities;
  pricing: AiModelPricingSummary;
  candidateTags: string[];
  isAvailable: boolean;
  deprecatedReason?: string | null;
  fetchedAt: string;
  expiresAt: string;
}

export interface AiModelCatalogSnapshot {
  provider: AiProviderId;
  scopeKey: string;
  models: DiscoveredAiModelEntry[];
  fetchedAt: string | null;
  expiresAt: string | null;
  staleFallback: boolean;
  fetchError: string | null;
}

export interface AiQualificationResult {
  provider: AiProviderId;
  modelId: string;
  taskType: AiTaskType;
  connectionOk: boolean;
  taskSupported: boolean;
  quotaAvailable: boolean;
  qualified: boolean;
  statusCode: number | null;
  latencyMs: number;
  message: string;
  checkedAt: string;
  requestId: string;
}

export interface AiTaskRoutingPolicyDto {
  id: string;
  taskType: AiTaskType;
  versionNo: number;
  status: "draft" | "qualified" | "active" | "superseded";
  allowedProviders: AiProviderId[];
  primaryProvider: AiProviderId;
  primaryModelId: string;
  fallbackProvider: AiProviderId | null;
  fallbackModelId: string | null;
  freeOnlyMode: boolean;
  allowDataSharingWithProvider: boolean;
  anonymizeParties: boolean;
  budgetCapSar: number | null;
  promptVersion: string;
  schemaVersion: string;
  lastQualificationResult: AiQualificationResult | null;
  previousActivePolicyId: string | null;
  updatedAt: string;
}

export interface AiTaskCatalogMeta {
  id: AiTaskType;
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  requiresStructuredJson: boolean;
  requiresVisionOptional: boolean;
  usesDeterministicEngine?: boolean;
}

export const AI_TASK_CATALOG: AiTaskCatalogMeta[] = [
  {
    id: "general_chat",
    titleAr: "محادثة عامة وشرح مصطلحات",
    titleEn: "General Chat & Terms",
    descriptionAr: "نموذج نصي سريع؛ يسمح بـ openrouter/free عند تفعيله. تُسجّل هوية النموذج المنفذ.",
    requiresStructuredJson: false,
    requiresVisionOptional: false,
  },
  {
    id: "quote_ocr_translation",
    titleAr: "ترجمة عرض أو مراجعة OCR",
    titleEn: "Quote Translation & OCR",
    descriptionAr: "نص للسطور المقروءة ورؤية للصفحات الملتبسة فقط، بشرط السماح بمشاركة البيانات.",
    requiresStructuredJson: false,
    requiresVisionOptional: true,
  },
  {
    id: "boq_matching",
    titleAr: "مطابقة BOQ",
    titleEn: "BOQ Matching",
    descriptionAr: "معرّف ثابت مؤهل للإخراج المنظم JSON Schema ومثبّت عند إنشاء الدفعة.",
    requiresStructuredJson: true,
    requiresVisionOptional: false,
  },
  {
    id: "pricing_apply",
    titleAr: "التسعير والتطبيق",
    titleEn: "Pricing & Apply",
    descriptionAr: "مُسنَد دائماً لمحرك التكلفة والمعاينة والاستدعاء الحتمي في تقديري.",
    requiresStructuredJson: false,
    requiresVisionOptional: false,
    usesDeterministicEngine: true,
  },
];

export interface AiProviderCatalogEntry {
  id: AiProviderId;
  nameAr: string;
  nameEn: string;
  badgeText: string;
  defaultModel: string;
  suggestedModels: string[];
  defaultBaseUrl?: string;
  requiresBaseUrl?: boolean;
  supportsDiscovery: boolean;
  apiKeyPlaceholder: string;
  docsHintAr: string;
  docsHintEn: string;
}

export const AI_PROVIDER_CATALOG: AiProviderCatalogEntry[] = [
  {
    id: "gemini",
    nameAr: "Google Gemini",
    nameEn: "Google Gemini",
    badgeText: "سريع وموصى به",
    defaultModel: "gemini-3.5-flash-lite",
    suggestedModels: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"],
    supportsDiscovery: true,
    apiKeyPlaceholder: "AIza...",
    docsHintAr: "مفتاح Google AI Studio المستقل — يدعم جلب قائمة النماذج عبر /v1beta/models وفحص الحصة.",
    docsHintEn: "Independent Google AI Studio key — supports /v1beta/models discovery.",
  },
  {
    id: "openrouter",
    nameAr: "OpenRouter",
    nameEn: "OpenRouter",
    badgeText: "نماذج متعددة + مجاني",
    defaultModel: "openrouter/free",
    suggestedModels: [
      "openrouter/free",
      "google/gemini-2.0-flash-exp:free",
      "google/gemma-3-27b-it:free",
      "nvidia/llama-3.1-nemotron-70b-instruct:free",
    ],
    defaultBaseUrl: "https://openrouter.ai/api/v1/chat/completions",
    supportsDiscovery: true,
    apiKeyPlaceholder: "sk-or-v1-...",
    docsHintAr: "مفتاح OpenRouter المستقل — يدعم openrouter/free وفحص التسعير المجاني الصارم من /api/v1/models.",
    docsHintEn: "Independent OpenRouter key — supports openrouter/free and strict free-only catalog verification.",
  },
  {
    id: "openai",
    nameAr: "OpenAI (ChatGPT)",
    nameEn: "OpenAI (ChatGPT)",
    badgeText: "GPT",
    defaultModel: "gpt-4o-mini",
    suggestedModels: ["gpt-4o-mini", "gpt-4o", "o4-mini"],
    supportsDiscovery: false,
    apiKeyPlaceholder: "sk-proj-...",
    docsHintAr: "مفتاح منصة OpenAI المستقل للتحليل الهندسي وهيكلة المناقصات.",
    docsHintEn: "Independent OpenAI Platform key.",
  },
  {
    id: "anthropic",
    nameAr: "Anthropic (Claude)",
    nameEn: "Anthropic (Claude)",
    badgeText: "Claude",
    defaultModel: "claude-sonnet-4-20250514",
    suggestedModels: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
    supportsDiscovery: false,
    apiKeyPlaceholder: "sk-ant-...",
    docsHintAr: "مفتاح Anthropic Console — دقيق جداً في مراجعة المواصفات والاستثناءات.",
    docsHintEn: "Independent Anthropic Console key.",
  },
  {
    id: "openai_compatible",
    nameAr: "نقطة مخصصة (DeepSeek / محلي)",
    nameEn: "Custom OpenAI-Compatible",
    badgeText: "مرن",
    defaultModel: "deepseek-chat",
    suggestedModels: ["deepseek-chat", "qwen2.5:14b", "llama3.3:70b"],
    defaultBaseUrl: "https://api.deepseek.com/v1/chat/completions",
    requiresBaseUrl: true,
    supportsDiscovery: false,
    apiKeyPlaceholder: "sk-...",
    docsHintAr: "متوافق مع DeepSeek أو Groq أو خادم Ollama المحلي.",
    docsHintEn: "Compatible with DeepSeek, Groq, or local Ollama.",
  },
];

export const AI_PROVIDER_MAP: Record<AiProviderId, AiProviderCatalogEntry> = Object.fromEntries(
  AI_PROVIDER_CATALOG.map((entry) => [entry.id, entry]),
) as Record<AiProviderId, AiProviderCatalogEntry>;

export interface SanitizedAiProviderProfile {
  provider: AiProviderId;
  displayLabel: string;
  model: string;
  suggestedModels?: string[];
  baseUrl: string | null;
  isActive: boolean;
  hasApiKey: boolean;
  keyHint: string | null;
  source: "saved_profile" | "env" | "none";
  lastStatus?: string | null;
  updatedAt: string | null;
}

export interface AiProviderSettingsSnapshot {
  activeProvider: AiProviderId;
  profiles: SanitizedAiProviderProfile[];
  storageMode: "server_vault" | "supabase_vault" | "env_only";
  updatedAt: string;
}

export function isSupportedAiProvider(value: unknown): value is AiProviderId {
  return (
    value === "gemini" ||
    value === "openrouter" ||
    value === "openai" ||
    value === "anthropic" ||
    value === "openai_compatible"
  );
}

export function maskApiKeyHint(rawKey: string | null | undefined): string | null {
  const clean = String(rawKey ?? "").trim();
  if (!clean) return null;
  if (clean.length <= 8) {
    return `••••${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function validateProviderBaseUrl(
  provider: AiProviderId,
  rawUrl: string | null | undefined,
): string | null {
  if (provider === "openrouter") {
    return "https://openrouter.ai/api/v1/chat/completions";
  }
  if (provider !== "openai_compatible") return null;
  const fallback = AI_PROVIDER_MAP.openai_compatible.defaultBaseUrl ?? "https://api.deepseek.com/v1/chat/completions";
  const candidate = String(rawUrl ?? "").trim() || fallback;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("رابط نقطة النهاية (Base URL) غير صالح.");
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === "localhost" || host === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocalHost)) {
    throw new Error("يُسمح فقط بروابط HTTPS لنقاط النهاية الخارجية (أو HTTP لخادم localhost المحلي).");
  }
  if (host === "169.254.169.254" || host.endsWith(".internal")) {
    throw new Error("نقطة النهاية المحددة غير مسموح بها لأسباب أمنية.");
  }
  return parsed.toString();
}

/**
 * Matches curated family tags strictly from an authentic discovered model ID & display name.
 * Never invents or guesses a model ID from marketing labels.
 */
export function matchCuratedCandidateTags(modelId: string, displayName: string): string[] {
  const combined = `${modelId} ${displayName}`.toLowerCase();
  const tags: string[] = [];
  if (modelId === "openrouter/free") tags.push("OpenRouter Free Router");
  if (combined.includes("flash-lite")) tags.push("Flash-Lite");
  else if (combined.includes("flash")) tags.push("Flash");
  if (combined.includes("hydrogen")) tags.push("Hydrogen");
  if (combined.includes("nemotron")) tags.push("Nemotron");
  if (combined.includes("ernie")) tags.push("ERNIE");
  if (combined.includes("gemma")) tags.push("Gemma");
  return tags;
}
