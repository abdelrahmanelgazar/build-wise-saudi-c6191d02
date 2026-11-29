import {
  AI_PROVIDER_MAP,
  matchCuratedCandidateTags,
  type AiModelCatalogSnapshot,
  type AiProviderId,
  type DiscoveredAiModelEntry,
} from "./ai-provider-catalog";

const DEFAULT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

interface CatalogCachePayload {
  version: 1;
  caches: Record<string, AiModelCatalogSnapshot>;
}

const memoryCatalogCache = new Map<string, AiModelCatalogSnapshot>();

function cacheKey(provider: AiProviderId, scopeKey: string): string {
  return `${provider}::${scopeKey}`;
}

function resolveCatalogCachePath(customPath?: string): string {
  return customPath || `${process.cwd()}/data/ai-model-catalog.cache.json`;
}

async function readDiskCatalogCache(customPath?: string): Promise<CatalogCachePayload> {
  try {
    const fs = await import("node:fs/promises");
    const raw = await fs.readFile(resolveCatalogCachePath(customPath), "utf8");
    const parsed = JSON.parse(raw) as CatalogCachePayload;
    if (parsed && typeof parsed === "object" && parsed.caches) return parsed;
  } catch {
    // fallback empty
  }
  return { version: 1, caches: {} };
}

async function writeDiskCatalogCache(payload: CatalogCachePayload, customPath?: string): Promise<void> {
  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const target = resolveCatalogCachePath(customPath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // ignore read-only FS runtimes such as Workers
  }
}

export function isStrictOpenRouterFreeModel(rawModel: {
  id?: string | undefined;
  pricing?: Record<string, unknown> | null | undefined;
}): { isFreeVerified: boolean; freeBasis: string; hasExtraFees: boolean } {
  const id = String(rawModel?.id ?? "").trim();
  if (id === "openrouter/free") {
    return {
      isFreeVerified: true,
      freeBasis: "موجه OpenRouter المجاني المعتمد (openrouter/free) — مجاني في خطة المساحة عند تفعيله.",
      hasExtraFees: false,
    };
  }
  const pricing = rawModel?.pricing ?? {};
  const promptVal = pricing["prompt"];
  const completionVal = pricing["completion"];
  const extraKeys = ["request", "image", "web_search", "internal_reasoning", "input_cache_read", "input_cache_write"];

  const parseNum = (v: unknown): number | null => {
    if (v === undefined || v === null || v === "") return 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const pCost = parseNum(promptVal);
  const cCost = parseNum(completionVal);
  const hasPromptAndCompletionExplicitZero =
    promptVal !== undefined &&
    completionVal !== undefined &&
    pCost === 0 &&
    cCost === 0;

  let hasExtraFees = false;
  for (const k of extraKeys) {
    const val = pricing[k];
    if (val !== undefined && val !== null && val !== "") {
      const n = Number(val);
      if (!Number.isFinite(n) || n > 0) {
        hasExtraFees = true;
      }
    }
  }

  if (hasPromptAndCompletionExplicitZero && !hasExtraFees) {
    return {
      isFreeVerified: true,
      freeBasis: "تسعير الإدخال والإخراج والوسائط 0.00$ وفق /api/v1/models (خاضع لحصة OpenRouter المجانية).",
      hasExtraFees: false,
    };
  }

  return {
    isFreeVerified: false,
    freeBasis: hasExtraFees
      ? "يتضمن رسوم وسائط أو طلبات إضافية — مستبعد في وضع «مجاني فقط»."
      : "مدفوع أو تسعير غير مؤكد — يُراجع في خطة OpenRouter قبل التفعيل.",
    hasExtraFees,
  };
}

export async function discoverGoogleModels(params: {
  apiKey: string;
  ttlMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<DiscoveredAiModelEntry[]> {
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const ttlMs = params.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = new Date();
  const fetchedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

  const discovered: DiscoveredAiModelEntry[] = [];
  let pageToken = "";
  let pageCount = 0;

  while (pageCount < 10) {
    pageCount += 1;
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "100");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const res = await doFetch(url.toString(), {
      method: "GET",
      headers: {
        "x-goog-api-key": params.apiKey,
      },
    });
    if (!res.ok) {
      throw new Error(`Google Models API HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        description?: string;
        supportedGenerationMethods?: string[];
      }>;
      nextPageToken?: string;
    };

    for (const m of json.models ?? []) {
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes("generateContent")) continue;
      const modelId = String(m.name ?? "").replace(/^models\//, "").trim();
      if (!modelId) continue;
      const displayName = String(m.displayName ?? modelId).trim();
      const lower = `${modelId} ${displayName} ${m.description ?? ""}`.toLowerCase();
      const isGemini25Plus = /gemini-2\.|gemini-1\.5|gemma-3/.test(lower);
      const isFlashOrLite = /flash|lite|gemma/.test(lower);

      discovered.push({
        provider: "gemini",
        modelId,
        displayName,
        capabilities: {
          text: true,
          structuredJson: isGemini25Plus && !lower.includes("gemma-2"),
          vision: lower.includes("gemini") && !lower.includes("embedding"),
          tools: lower.includes("gemini"),
          reasoning: lower.includes("pro") || lower.includes("thinking") || lower.includes("2.5"),
        },
        pricing: {
          isFreeVerified: false,
          freeBasis: isFlashOrLite
            ? "يتوفر مستوى مجاني مقيد في Google AI Studio حسب خطة وفوترة المشروع الفعلية."
            : "يخضع لفوترة خطة Google AI / Vertex وفق حدود المشروع.",
          inputPerMillionUsd: null,
          outputPerMillionUsd: null,
          hasExtraMediaOrToolFees: false,
          currency: isFlashOrLite ? "FREE" : "USD",
        },
        candidateTags: matchCuratedCandidateTags(modelId, displayName),
        isAvailable: true,
        fetchedAt,
        expiresAt,
      });
    }

    pageToken = String(json.nextPageToken ?? "").trim();
    if (!pageToken) break;
  }

  return discovered;
}

export async function discoverOpenRouterModels(params: {
  apiKey?: string | null;
  ttlMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<DiscoveredAiModelEntry[]> {
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const ttlMs = params.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = new Date();
  const fetchedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

  const headers: Record<string, string> = {};
  if (params.apiKey?.trim()) {
    headers["Authorization"] = `Bearer ${params.apiKey.trim()}`;
  }
  const res = await doFetch("https://openrouter.ai/api/v1/models", {
    method: "GET",
    headers,
  });
  if (!res.ok) {
    throw new Error(`OpenRouter Models API HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    data?: Array<{
      id?: string;
      name?: string;
      supported_parameters?: string[];
      architecture?: { input_modalities?: string[]; modality?: string };
      pricing?: Record<string, unknown>;
    }>;
  };

  const list = Array.isArray(json.data) ? json.data : [];
  const entries: DiscoveredAiModelEntry[] = [];
  let sawFreeRouter = false;

  for (const m of list) {
    const modelId = String(m.id ?? "").trim();
    if (!modelId) continue;
    if (modelId === "openrouter/free") sawFreeRouter = true;
    const displayName = String(m.name ?? modelId).trim();
    const paramsArr = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    const inputMods = Array.isArray(m.architecture?.input_modalities) ? m.architecture!.input_modalities! : [];
    const freeEval = isStrictOpenRouterFreeModel({ id: modelId, pricing: m.pricing });
    const promptUsd = Number(m.pricing?.["prompt"] ?? NaN);
    const completionUsd = Number(m.pricing?.["completion"] ?? NaN);

    entries.push({
      provider: "openrouter",
      modelId,
      displayName,
      capabilities: {
        text: true,
        structuredJson:
          paramsArr.includes("structured_outputs") ||
          paramsArr.includes("response_format") ||
          modelId === "openrouter/free",
        vision: inputMods.includes("image") || String(m.architecture?.modality ?? "").includes("image"),
        tools: paramsArr.includes("tools"),
        reasoning: paramsArr.includes("reasoning") || /thinking|reasoner|r1|nemotron/i.test(modelId),
      },
      pricing: {
        isFreeVerified: freeEval.isFreeVerified,
        freeBasis: freeEval.freeBasis,
        inputPerMillionUsd: Number.isFinite(promptUsd) ? +(promptUsd * 1_000_000).toFixed(4) : null,
        outputPerMillionUsd: Number.isFinite(completionUsd) ? +(completionUsd * 1_000_000).toFixed(4) : null,
        hasExtraMediaOrToolFees: freeEval.hasExtraFees,
        currency: freeEval.isFreeVerified ? "FREE" : "USD",
      },
      candidateTags: matchCuratedCandidateTags(modelId, displayName),
      isAvailable: true,
      fetchedAt,
      expiresAt,
    });
  }

  if (!sawFreeRouter) {
    entries.unshift({
      provider: "openrouter",
      modelId: "openrouter/free",
      displayName: "OpenRouter Free Models Router",
      capabilities: {
        text: true,
        structuredJson: false,
        vision: false,
        tools: false,
        reasoning: false,
      },
      pricing: {
        isFreeVerified: true,
        freeBasis: "موجه OpenRouter المجاني الافتراضي للمحادثات العامة.",
        inputPerMillionUsd: 0,
        outputPerMillionUsd: 0,
        hasExtraMediaOrToolFees: false,
        currency: "FREE",
      },
      candidateTags: ["OpenRouter Free Router"],
      isAvailable: true,
      fetchedAt,
      expiresAt,
    });
  }

  return entries;
}

export async function refreshProviderModelCatalog(params: {
  provider: AiProviderId;
  scopeKey?: string | undefined;
  apiKey?: string | null | undefined;
  ttlMs?: number | undefined;
  cacheFilePath?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}): Promise<AiModelCatalogSnapshot> {
  const scopeKey = params.scopeKey || "workspace";
  const key = cacheKey(params.provider, scopeKey);
  const disk = await readDiskCatalogCache(params.cacheFilePath);
  const prevSnapshot = memoryCatalogCache.get(key) ?? disk.caches[key] ?? null;

  try {
    let freshModels: DiscoveredAiModelEntry[];
    if (params.provider === "gemini") {
      if (!params.apiKey?.trim()) {
        throw new Error("يلزم توفر مفتاح Google Gemini لجلب النماذج الحية عبر /v1beta/models.");
      }
      freshModels = await discoverGoogleModels({
        apiKey: params.apiKey.trim(),
        ...(params.ttlMs ? { ttlMs: params.ttlMs } : {}),
        ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
      });
    } else if (params.provider === "openrouter") {
      freshModels = await discoverOpenRouterModels({
        apiKey: params.apiKey ?? null,
        ...(params.ttlMs ? { ttlMs: params.ttlMs } : {}),
        ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
      });
    } else {
      const cat = AI_PROVIDER_MAP[params.provider];
      const now = new Date();
      freshModels = cat.suggestedModels.map((id) => ({
        provider: params.provider,
        modelId: id,
        displayName: id,
        capabilities: {
          text: true,
          structuredJson: params.provider === "openai" || params.provider === "anthropic",
          vision: params.provider !== "openai_compatible",
          tools: true,
          reasoning: id.startsWith("o4") || id.includes("sonnet"),
        },
        pricing: {
          isFreeVerified: false,
          freeBasis: "يتبع تسعير المزوّد الرسمي أو الاستضافة المحلية.",
          inputPerMillionUsd: null,
          outputPerMillionUsd: null,
          hasExtraMediaOrToolFees: false,
          currency: "USD",
        },
        candidateTags: matchCuratedCandidateTags(id, id),
        isAvailable: true,
        fetchedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + (params.ttlMs ?? DEFAULT_CACHE_TTL_MS)).toISOString(),
      }));
    }

    const freshIds = new Set(freshModels.map((m) => m.modelId));
    // Mark previously cached models missing from latest successful fetch as unavailable for new tasks
    const retiredPrevious = (prevSnapshot?.models ?? [])
      .filter((old) => !freshIds.has(old.modelId))
      .map((old) => ({
        ...old,
        isAvailable: false,
        deprecatedReason: "غائب عن آخر جلب ناجح للكتالوج — غير متاح للاختبارات الجديدة.",
      }));

    const merged = [...freshModels, ...retiredPrevious];
    const snapshot: AiModelCatalogSnapshot = {
      provider: params.provider,
      scopeKey,
      models: merged,
      fetchedAt: freshModels[0]?.fetchedAt ?? new Date().toISOString(),
      expiresAt: freshModels[0]?.expiresAt ?? new Date(Date.now() + DEFAULT_CACHE_TTL_MS).toISOString(),
      staleFallback: false,
      fetchError: null,
    };

    memoryCatalogCache.set(key, snapshot);
    disk.caches[key] = snapshot;
    await writeDiskCatalogCache(disk, params.cacheFilePath);
    return snapshot;
  } catch (err: any) {
    const errMsg = String(err?.message || "تعذر تحديث كتالوج النماذج");
    if (prevSnapshot) {
      return {
        ...prevSnapshot,
        staleFallback: true,
        fetchError: errMsg,
      };
    }
    return {
      provider: params.provider,
      scopeKey,
      models: [],
      fetchedAt: null,
      expiresAt: null,
      staleFallback: true,
      fetchError: errMsg,
    };
  }
}

export async function getCachedProviderModelCatalog(params: {
  provider: AiProviderId;
  scopeKey?: string | undefined;
  cacheFilePath?: string | undefined;
}): Promise<AiModelCatalogSnapshot> {
  const scopeKey = params.scopeKey || "workspace";
  const key = cacheKey(params.provider, scopeKey);
  const mem = memoryCatalogCache.get(key);
  if (mem) return mem;
  const disk = await readDiskCatalogCache(params.cacheFilePath);
  return (
    disk.caches[key] ?? {
      provider: params.provider,
      scopeKey,
      models: [],
      fetchedAt: null,
      expiresAt: null,
      staleFallback: false,
      fetchError: null,
    }
  );
}
