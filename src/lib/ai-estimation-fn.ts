import { createServerFn } from "@tanstack/react-start";
import type {
  AiProviderId,
  AiQualificationResult,
  AiTaskRoutingPolicyDto,
  AiTaskType,
} from "./ai-provider-catalog";

export interface AiBoqItemDigest {
  item_no: string;
  description_ar: string;
  unit?: string | null;
  quantity?: number | null;
  hasAnalysis: boolean;
}

export type AiProviderErrorCategory =
  | "ok"
  | "auth_expired"
  | "forbidden_project"
  | "provider_key_rejected"
  | "quota_exceeded"
  | "timeout"
  | "tool_error";

export interface AiDiagnosticsInfo {
  requestId: string;
  provider: string;
  model?: string | null;
  errorCategory: AiProviderErrorCategory;
  statusCode?: number | null;
  latencyMs: number;
  tokenUsage?: { promptTokens?: number; candidatesTokens?: number; totalTokens?: number } | null;
  fallbackReason?: string | null;
}

export interface AiEstimationRequest {
  projectId?: string;
  tenderId?: string | null;
  estimateVersionNo?: number;
  language: "ar" | "en";
  projectName: string;
  clientName?: string | null;
  prompt: string;
  boqItems: AiBoqItemDigest[];
  totalBoqCount?: number;
  pricedCount?: number;
  totalDirectCost: number;
  unpricedCount: number;
  toolSummaryText?: string | null;
  conversationHistory?: Array<{ sender: "user" | "ai"; text: string }>;
}

export interface AiEstimationResponse {
  reply: string;
  provider:
  | "openai"
  | "gemini"
  | "openrouter"
  | "anthropic"
  | "openai_compatible"
  | "taqdiri-server-engine"
  | "taqdiri-edge-audit";
  generatedAt: string;
  diagnostics?: AiDiagnosticsInfo;
  citations?: Array<{
    kind: "boq_item" | "template" | "evidence_gap";
    code: string;
    label: string;
    evidenceStatus: "verified" | "missing_evidence";
  }>;
  proposedChanges?: Array<{
    boqItemNo: string;
    templateCode: string;
    titleAr: string;
    estimatedDirectCost: number;
    unit: string;
  }>;
}

export function redactSecretsFromText(text: string): string {
  return String(text ?? "")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_GEMINI_KEY]")
    .replace(/sk-ant-[0-9A-Za-z_-]{16,}/g, "[REDACTED_ANTHROPIC_KEY]")
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, "[REDACTED_OPENAI_KEY]")
    .replace(/gsk_[0-9A-Za-z_-]{16,}/g, "[REDACTED_GROQ_KEY]")
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED_KEY]");
}

interface ProviderCallResult {
  ok: boolean;
  text?: string;
  statusCode?: number;
  errorCategory: AiProviderErrorCategory;
  errorMessage?: string;
  tokenUsage?: { promptTokens?: number; candidatesTokens?: number; totalTokens?: number };
}

function classifyHttpErrorCategory(status: number): AiProviderErrorCategory {
  if (status === 401 || status === 403) return "provider_key_rejected";
  if (status === 429) return "quota_exceeded";
  return "tool_error";
}

async function callOpenAiCompatibleProvider(params: {
  providerLabel: string;
  endpointUrl: string;
  apiKey: string;
  model: string;
  systemInstruction?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  timeoutMs?: number;
}): Promise<ProviderCallResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 15000);
  try {
    const res = await fetch(params.endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        messages: [
          ...(params.systemInstruction ? [{ role: "system", content: params.systemInstruction }] : []),
          ...params.messages,
        ],
        temperature: 0.25,
      }),
    });
    if (!res.ok) {
      const errBody = redactSecretsFromText(await res.text().catch(() => ""));
      return {
        ok: false,
        statusCode: res.status,
        errorCategory: classifyHttpErrorCategory(res.status),
        errorMessage: `${params.providerLabel} HTTP ${res.status}: ${errBody.slice(0, 180)}`,
      };
    }
    const json = (await res.json()) as any;
    const text = json?.choices?.[0]?.message?.content?.trim();
    const usage = json?.usage;
    const tokenUsage = usage
      ? {
        promptTokens: Number(usage.prompt_tokens ?? 0),
        candidatesTokens: Number(usage.completion_tokens ?? 0),
        totalTokens: Number(usage.total_tokens ?? 0),
      }
      : undefined;
    if (!text) {
      return {
        ok: false,
        statusCode: res.status,
        errorCategory: "tool_error",
        errorMessage: `Empty ${params.providerLabel} response`,
      };
    }
    return {
      ok: true,
      text,
      statusCode: res.status,
      errorCategory: "ok",
      ...(tokenUsage ? { tokenUsage } : {}),
    };
  } catch (err: any) {
    const isTimeout = err?.name === "AbortError";
    return {
      ok: false,
      errorCategory: isTimeout ? "timeout" : "tool_error",
      errorMessage: redactSecretsFromText(err?.message || `${params.providerLabel} network failure`),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropicMessages(params: {
  apiKey: string;
  model: string;
  systemInstruction?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  timeoutMs?: number;
}): Promise<ProviderCallResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 15000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": params.apiKey,
        "anthropic-version": "2023-06-01",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        max_tokens: 1024,
        ...(params.systemInstruction ? { system: params.systemInstruction } : {}),
        messages: params.messages,
        temperature: 0.25,
      }),
    });
    if (!res.ok) {
      const errBody = redactSecretsFromText(await res.text().catch(() => ""));
      return {
        ok: false,
        statusCode: res.status,
        errorCategory: classifyHttpErrorCategory(res.status),
        errorMessage: `Claude HTTP ${res.status}: ${errBody.slice(0, 180)}`,
      };
    }
    const json = (await res.json()) as any;
    const text = Array.isArray(json?.content)
      ? json.content
        .filter((b: any) => b?.type === "text" && typeof b?.text === "string")
        .map((b: any) => b.text)
        .join("\n")
        .trim()
      : "";
    const usage = json?.usage;
    const tokenUsage = usage
      ? {
        promptTokens: Number(usage.input_tokens ?? 0),
        candidatesTokens: Number(usage.output_tokens ?? 0),
        totalTokens: Number(usage.input_tokens ?? 0) + Number(usage.output_tokens ?? 0),
      }
      : undefined;
    if (!text) {
      return {
        ok: false,
        statusCode: res.status,
        errorCategory: "tool_error",
        errorMessage: "Empty Claude response",
      };
    }
    return {
      ok: true,
      text,
      statusCode: res.status,
      errorCategory: "ok",
      ...(tokenUsage ? { tokenUsage } : {}),
    };
  } catch (err: any) {
    const isTimeout = err?.name === "AbortError";
    return {
      ok: false,
      errorCategory: isTimeout ? "timeout" : "tool_error",
      errorMessage: redactSecretsFromText(err?.message || "Claude network failure"),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiWithHeader(params: {
  apiKey: string;
  model: string;
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>;
  systemInstruction?: string;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  text?: string;
  statusCode?: number;
  errorCategory: AiProviderErrorCategory;
  errorMessage?: string;
  tokenUsage?: { promptTokens?: number; candidatesTokens?: number; totalTokens?: number };
}> {
  const cleanModel = String(params.model ?? "").replace(/^models\//, "").trim();
  if (!cleanModel || /\s/.test(cleanModel)) {
    return {
      ok: false,
      statusCode: 400,
      errorCategory: "tool_error",
      errorMessage: `معرّف النموذج "${params.model}" يحتوي على مسافات وهو اسم عرض تسويقي وليس معرّف Google API الرسمي (مثل gemini-2.5-flash). اضغط «تحديث قائمة النماذج» لجلب المعرّفات الرسمية المعتمدة لمفتاحك.`,
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 15000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": params.apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          ...(params.systemInstruction
            ? { systemInstruction: { parts: [{ text: params.systemInstruction }] } }
            : {}),
          contents: params.contents,
          generationConfig: { temperature: 0.25 },
        }),
      },
    );
    if (!res.ok) {
      const errBody = redactSecretsFromText(await res.text().catch(() => ""));
      const cat: AiProviderErrorCategory =
        res.status === 401 || res.status === 403
          ? "provider_key_rejected"
          : res.status === 429
            ? "quota_exceeded"
            : "tool_error";
      return {
        ok: false,
        statusCode: res.status,
        errorCategory: cat,
        errorMessage: `Gemini HTTP ${res.status}: ${errBody.slice(0, 180)}`,
      };
    }
    const json = (await res.json()) as any;
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    const meta = json?.usageMetadata;
    const tokenUsage = meta
      ? {
        promptTokens: Number(meta.promptTokenCount ?? 0),
        candidatesTokens: Number(meta.candidatesTokenCount ?? 0),
        totalTokens: Number(meta.totalTokenCount ?? 0),
      }
      : undefined;
    if (!text) {
      return { ok: false, statusCode: res.status, errorCategory: "tool_error", errorMessage: "Empty Gemini candidate" };
    }
    return {
      ok: true,
      text,
      statusCode: res.status,
      errorCategory: "ok",
      ...(tokenUsage ? { tokenUsage } : {}),
    };
  } catch (err: any) {
    const isTimeout = err?.name === "AbortError";
    return {
      ok: false,
      errorCategory: isTimeout ? "timeout" : "tool_error",
      errorMessage: redactSecretsFromText(err?.message || "Gemini network failure"),
    };
  } finally {
    clearTimeout(timer);
  }
}

const MAX_PROMPT_CHARS = 2000;
const MAX_BOQ_DIGEST_ITEMS = 150;

export const askAiEstimationServer = createServerFn({ method: "POST" })
  .inputValidator((input: AiEstimationRequest) => input)
  .handler(async ({ data }): Promise<AiEstimationResponse> => {
    const [
      { DEFAULT_BREAKDOWN_TEMPLATES, calculateBreakdownCost },
      { csiDivisionCode },
      { getRequestHeader },
    ] = await Promise.all([
      import("./breakdown-library"),
      import("./csi-divisions"),
      import("@tanstack/react-start/server"),
    ]);

    const cleanPrompt = String(data.prompt ?? "").trim().slice(0, MAX_PROMPT_CHARS);
    if (!cleanPrompt) {
      throw new Error("يرجى إدخال نص السؤال أولاً.");
    }
    const boundedItems = Array.isArray(data.boqItems) ? data.boqItems.slice(0, MAX_BOQ_DIGEST_ITEMS) : [];

    // Verify caller identity & project scope in hosted production or when Bearer JWT is supplied
    const authHeader = getRequestHeader("authorization");
    const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const isProd = process.env["NODE_ENV"] === "production";

    if (isProd || bearerToken) {
      if (!bearerToken) {
        throw new Error("Unauthorized: يرجى تسجيل الدخول لاستخدام المساعد الذكي.");
      }
      const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
      const supabaseKey =
        process.env["SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
      if (supabaseUrl && supabaseKey) {
        const { createClient } = await import("@supabase/supabase-js");
        const scopedSupabase = createClient(supabaseUrl, supabaseKey, {
          global: { headers: { Authorization: `Bearer ${bearerToken}` } },
        });
        const { data: userRes, error: userErr } = await scopedSupabase.auth.getUser(bearerToken);
        if (userErr || !userRes?.user) {
          throw new Error("Unauthorized: جلسة المستخدم غير صالحة أو منتهية.");
        }
        if (data.projectId) {
          const { data: projRow, error: projErr } = await scopedSupabase
            .from("projects")
            .select("id")
            .eq("id", data.projectId)
            .maybeSingle();
          if (projErr || !projRow) {
            throw new Error("Forbidden: المشروع المحدد خارج نطاق صلاحياتك.");
          }
        }
      }
    }

    const requestId = `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const t0 = Date.now();
    const totalCount = data.totalBoqCount ?? boundedItems.length;

    const systemContext = [
      "You are Taqdiri AI Estimation Engineer specializing in Saudi Arabian construction tenders, CSI MasterFormat 01-33, and SAR cost buildup.",
      `Project: ${String(data.projectName).slice(0, 160)}${data.clientName ? ` (Client: ${String(data.clientName).slice(0, 120)})` : ""}`,
      `Total Eligible BOQ Items: ${totalCount} | Priced: ${data.pricedCount ?? Math.max(0, totalCount - data.unpricedCount)} | Unpriced: ${data.unpricedCount} | Direct Cost SAR: ${Math.round(data.totalDirectCost)}`,
      data.toolSummaryText ? `Deterministic Project Tool Findings:\n${String(data.toolSummaryText).slice(0, 4000)}` : "",
      `Respond concisely in ${data.language === "en" ? "English" : "Arabic"} with practical Saudi contracting numbers and never alter raw supplier prices unless explicitly reconciled.`,
    ]
      .filter(Boolean)
      .join("\n");

    let providerFallbackReason: string | null = null;
    let lastErrorCategory: AiProviderErrorCategory = "ok";
    let lastStatusCode: number | null = null;

    const { resolveRuntimeAiExecutionConfig } = await import("./ai-provider-server-store");
    const runtimeCfg = await resolveRuntimeAiExecutionConfig({
      bearerToken: bearerToken || undefined,
    });

    if (runtimeCfg.apiKey) {
      const historyMessages = (data.conversationHistory ?? []).slice(-6).map((m) => ({
        role: (m.sender === "user" ? "user" : "assistant") as "user" | "assistant",
        content: String(m.text).slice(0, 1200),
      }));

      let callRes: ProviderCallResult;
      if (runtimeCfg.provider === "gemini") {
        callRes = await callGeminiWithHeader({
          apiKey: runtimeCfg.apiKey,
          model: runtimeCfg.model,
          systemInstruction: systemContext,
          contents: [
            ...historyMessages.map((m) => ({
              role: (m.role === "user" ? "user" : "model") as "user" | "model",
              parts: [{ text: m.content }],
            })),
            { role: "user", parts: [{ text: cleanPrompt }] },
          ],
        });
      } else if (runtimeCfg.provider === "anthropic") {
        callRes = await callAnthropicMessages({
          apiKey: runtimeCfg.apiKey,
          model: runtimeCfg.model,
          systemInstruction: systemContext,
          messages: [...historyMessages, { role: "user", content: cleanPrompt }],
        });
      } else {
        const endpoint =
          runtimeCfg.provider === "openrouter"
            ? "https://openrouter.ai/api/v1/chat/completions"
            : runtimeCfg.baseUrl || "https://api.openai.com/v1/chat/completions";
        callRes = await callOpenAiCompatibleProvider({
          providerLabel:
            runtimeCfg.provider === "openrouter"
              ? "OpenRouter"
              : runtimeCfg.provider === "openai"
                ? "OpenAI"
                : "Custom AI",
          endpointUrl: endpoint,
          apiKey: runtimeCfg.apiKey,
          model: runtimeCfg.model,
          systemInstruction: systemContext,
          messages: [...historyMessages, { role: "user", content: cleanPrompt }],
        });
      }

      if (callRes.ok && callRes.text) {
        return {
          reply: callRes.text,
          provider: runtimeCfg.provider,
          generatedAt: new Date().toISOString(),
          diagnostics: {
            requestId,
            provider: runtimeCfg.provider,
            model: runtimeCfg.model,
            errorCategory: "ok",
            statusCode: callRes.statusCode ?? 200,
            latencyMs: Date.now() - t0,
            tokenUsage: callRes.tokenUsage ?? null,
          },
        };
      }
      lastErrorCategory = callRes.errorCategory;
      lastStatusCode = callRes.statusCode ?? null;
      providerFallbackReason = callRes.errorMessage ?? `${runtimeCfg.provider} fallback`;
    } else {
      lastErrorCategory = "provider_key_rejected";
      providerFallbackReason = `مفتاح المزوّد (${runtimeCfg.provider}) غير مهيأ — تم استخدام محرك تقديري الحتمي.`;
    }

    // Server-side deterministic estimation audit engine fallback
    const isEn = data.language === "en";
    const lower = cleanPrompt.toLowerCase();
    const unpriced = boundedItems.filter((i) => !i.hasAnalysis);
    const searchTerms = cleanPrompt
      .toLowerCase()
      .split(/[\s،,./-]+/)
      .filter((w) => w.length >= 3);

    const matchedTemplates = DEFAULT_BREAKDOWN_TEMPLATES.filter((tpl) => {
      const haystack = `${tpl.title_ar} ${tpl.title_en} ${tpl.description_ar} ${tpl.code}`.toLowerCase();
      return searchTerms.some((term) => haystack.includes(term));
    }).slice(0, 4);

    let reply = "";
    if (
      lower.includes("غير المسعرة") ||
      lower.includes("ناقص") ||
      lower.includes("فجوة") ||
      lower.includes("unpriced") ||
      lower.includes("missing") ||
      lower.includes("gap")
    ) {
      const sample = unpriced
        .slice(0, 5)
        .map((u) => `• [${u.item_no}] ${u.description_ar} (${u.quantity ?? 0} ${u.unit ?? ""})`)
        .join("\n");
      reply = isEn
        ? `Server BOQ Audit for "${data.projectName}":\n- Total BOQ lines: ${boundedItems.length}\n- Unpriced items lacking breakdown analysis: ${unpriced.length}\n${sample ? `\nPriority items to price next:\n${sample}` : "\nAll BOQ items currently have cost analysis coverage."}`
        : `تقرير التدقيق الخادمي لمشروع "${data.projectName}":\n• إجمالي البنود المحمّلة: ${boundedItems.length} بنداً.\n• البنود غير المسعرة (بدون تحليل سعر): ${unpriced.length} بنداً.\n${sample ? `\nأبرز البنود المطلوب استكمال تحليلها:\n${sample}` : "\nجميع بنود المقايسة مغطاة بتحليلات سعر حالياً."}`;
    } else if (matchedTemplates.length > 0) {
      const lines = matchedTemplates
        .map((tpl) => {
          const calc = calculateBreakdownCost(tpl);
          const div = csiDivisionCode(tpl.division) || tpl.division;
          return isEn
            ? `• [${tpl.code} / DIV ${div}] ${tpl.title_en}: Direct ${calc.directUnitCost.toFixed(2)} SAR / ${tpl.unit} → Suggested Selling ${calc.unitSellingPrice.toFixed(2)} SAR`
            : `• [${tpl.code} / قسم ${div}] ${tpl.title_ar}: تكلفة مباشرة ${calc.directUnitCost.toFixed(2)} ر.س/${tpl.unit} ← سعر بيع مقترح ${calc.unitSellingPrice.toFixed(2)} ر.س`;
        })
        .join("\n");
      reply = isEn
        ? `Saudi CSI Library Benchmark Matches for "${data.projectName}":\n${lines}\n\n* Calculated on the server from Taqdiri's reviewed KSA assemblies.`
        : `مؤشرات التسعير المطابقة من مكتبة تقديري السعودية لمشروع "${data.projectName}":\n${lines}\n\n* تم الحساب على الخادم وفق نماذج CSI المعتمدة شاملة التكلفة المباشرة وسعر البيع المقترح.`;
    } else if (lower.includes("ربح") || lower.includes("مخاطر") || lower.includes("هامش") || lower.includes("margin") || lower.includes("profit")) {
      const baseDirect = data.totalDirectCost;
      reply = isEn
        ? `Markup & Risk Guidance for "${data.projectName}" (Current Direct Cost: ${baseDirect.toLocaleString()} SAR):\n• Competitive Bid (~21% total load): ~${Math.round(baseDirect * 1.21).toLocaleString()} SAR before VAT\n• Balanced Commercial Bid (~28% total load: 10% Indirect + 5% G&A + 3% Risk + 10% Profit): ~${Math.round(baseDirect * 1.28).toLocaleString()} SAR before VAT`
        : `توصية الهوامش والمخاطر لمشروع "${data.projectName}" (التكلفة المباشرة الحالية: ${Math.round(baseDirect).toLocaleString()} ر.س):\n• عرض تنافسي (~21% تحميل إجمالي): قرابة ${Math.round(baseDirect * 1.21).toLocaleString()} ر.س قبل الضريبة.\n• عرض متوازن (~28% تحميل: 10% غير مباشر + 5% إداري + 3% مخاطر + 10% ربح): قرابة ${Math.round(baseDirect * 1.28).toLocaleString()} ر.س قبل الضريبة.`;
    } else {
      const divCounts = new Map<string, number>();
      for (const item of boundedItems) {
        const code = csiDivisionCode(item.item_no) || "00";
        divCounts.set(code, (divCounts.get(code) ?? 0) + 1);
      }
      const topDivs = Array.from(divCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([code, count]) => `DIV ${code} (${count})`)
        .join("، ");

      reply = isEn
        ? `Server Analysis Summary for "${data.projectName}":\n• Items: ${boundedItems.length} (${unpriced.length} unpriced)\n• Direct Cost Loaded: ${Math.round(data.totalDirectCost).toLocaleString()} SAR\n• Major CSI Divisions: ${topDivs || "N/A"}`
        : `ملخص التدقيق الخادمي لمشروع "${data.projectName}":\n• إجمالي البنود: ${boundedItems.length} بنداً (منها ${unpriced.length} بدون تحليل سعر).\n• إجمالي التكلفة المباشرة المسجلة: ${Math.round(data.totalDirectCost).toLocaleString()} ر.س.\n• أبرز أقسام CSI: ${topDivs || "غير مصنف"}.`;
    }

    return {
      reply: data.toolSummaryText ? `${data.toolSummaryText}\n\n${reply}` : reply,
      provider: "taqdiri-server-engine",
      generatedAt: new Date().toISOString(),
      diagnostics: {
        requestId,
        provider: "taqdiri-server-engine",
        errorCategory: lastErrorCategory,
        statusCode: lastStatusCode,
        latencyMs: Date.now() - t0,
        fallbackReason: providerFallbackReason,
      },
      citations: [
        ...unpriced.slice(0, 3).map((u) => ({
          kind: "evidence_gap" as const,
          code: u.item_no,
          label: `${u.description_ar} — يفتقر إلى تحليل ودليل سعر`,
          evidenceStatus: "missing_evidence" as const,
        })),
        ...matchedTemplates.slice(0, 3).map((tpl) => ({
          kind: "template" as const,
          code: tpl.code,
          label: tpl.title_ar,
          evidenceStatus: "verified" as const,
        })),
      ],
      proposedChanges: matchedTemplates.slice(0, 2).map((tpl) => {
        const calc = calculateBreakdownCost(tpl);
        return {
          boqItemNo: unpriced[0]?.item_no ?? "03-01",
          templateCode: tpl.code,
          titleAr: tpl.title_ar,
          estimatedDirectCost: calc.directUnitCost,
          unit: tpl.unit,
        };
      }),
    };
  });

export interface QuoteTranslationBatchRequest {
  targetLang: "ar" | "en";
  lines: Array<{ id: string; text: string }>;
  customCorrections?: Record<string, string>;
}

export const translateQuoteLinesServer = createServerFn({ method: "POST" })
  .inputValidator((input: QuoteTranslationBatchRequest) => input)
  .handler(async ({ data }) => {
    const { translateTechnicalCommercialLine } = await import("./quote-translator");
    const bounded = Array.isArray(data.lines) ? data.lines.slice(0, 120) : [];
    const results = bounded.map((line) => ({
      id: line.id,
      ...translateTechnicalCommercialLine({
        text: line.text,
        targetLang: data.targetLang,
        ...(data.customCorrections ? { customCorrections: data.customCorrections } : {}),
      }),
    }));
    return {
      translatedAt: new Date().toISOString(),
      results,
    };
  });

async function resolveBearerTokenForServerFn(): Promise<string> {
  try {
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    const authHeader = getRequestHeader("authorization");
    return authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  } catch {
    return "";
  }
}

async function requireAuthenticatedServerUser(opts?: {
  projectId?: string | null;
  tenderId?: string | null;
}): Promise<{ bearerToken: string; userId: string | null }> {
  const bearerToken = await resolveBearerTokenForServerFn();
  const isProd = process.env["NODE_ENV"] === "production";

  if (!isProd && !bearerToken) {
    return { bearerToken: "", userId: null };
  }

  if (!bearerToken) {
    throw new Error("Unauthorized (401): يرجى تسجيل الدخول لاستخدام خدمات المساعد الذكي.");
  }

  const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
  const supabaseKey =
    process.env["SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Unauthorized (401): إعدادات التحقق من الهوية غير مكتملة على الخادم.");
  }

  const { createClient } = await import("@supabase/supabase-js");
  const scopedSupabase = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: `Bearer ${bearerToken}` } },
  });
  const { data: userRes, error: userErr } = await scopedSupabase.auth.getUser(bearerToken);
  if (userErr || !userRes?.user) {
    throw new Error("Unauthorized (401): جلسة المستخدم غير صالحة أو منتهية.");
  }

  if (opts?.projectId) {
    const { data: projRow, error: projErr } = await scopedSupabase
      .from("projects")
      .select("id")
      .eq("id", opts.projectId)
      .maybeSingle();
    if (projErr || !projRow) {
      throw new Error("Forbidden (403): المشروع المحدد خارج نطاق صلاحياتك.");
    }
  }

  if (opts?.tenderId) {
    const { data: tenderRow, error: tenderErr } = await scopedSupabase
      .from("client_tenders")
      .select("id")
      .eq("id", opts.tenderId)
      .maybeSingle();
    if (tenderErr || !tenderRow) {
      throw new Error("Forbidden (403): المنافسة المحددة خارج نطاق صلاحياتك.");
    }
  }

  return { bearerToken, userId: userRes.user.id };
}

export const getAiProviderSettingsServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: Record<string, never> = {}) => input)
  .handler(async () => {
    const [bearerToken, { getAiProviderSettingsSnapshotServerStore }] = await Promise.all([
      resolveBearerTokenForServerFn(),
      import("./ai-provider-server-store"),
    ]);
    return getAiProviderSettingsSnapshotServerStore({ bearerToken: bearerToken || undefined });
  });

export const saveAiProviderSettingsServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      provider: AiProviderId;
      model?: string;
      displayLabel?: string;
      baseUrl?: string | null;
      apiKey?: string | null;
      activate?: boolean;
    }) => input,
  )
  .handler(async ({ data }) => {
    const [bearerToken, { upsertAiProviderSettingsServerStore }] = await Promise.all([
      resolveBearerTokenForServerFn(),
      import("./ai-provider-server-store"),
    ]);
    return upsertAiProviderSettingsServerStore({
      provider: data.provider,
      model: data.model,
      displayLabel: data.displayLabel,
      baseUrl: data.baseUrl,
      apiKey: data.apiKey,
      activate: data.activate,
      bearerToken: bearerToken || undefined,
    });
  });

export const switchActiveAiProviderServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      provider: AiProviderId;
      model?: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const [bearerToken, { switchActiveAiProviderServerStore }] = await Promise.all([
      resolveBearerTokenForServerFn(),
      import("./ai-provider-server-store"),
    ]);
    return switchActiveAiProviderServerStore({
      provider: data.provider,
      model: data.model,
      bearerToken: bearerToken || undefined,
    });
  });

export const deleteAiProviderKeyServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      provider: AiProviderId;
    }) => input,
  )
  .handler(async ({ data }) => {
    const [bearerToken, { deleteAiProviderKeyServerStore }] = await Promise.all([
      resolveBearerTokenForServerFn(),
      import("./ai-provider-server-store"),
    ]);
    return deleteAiProviderKeyServerStore({
      provider: data.provider,
      bearerToken: bearerToken || undefined,
    });
  });

export const saveProviderModelsListServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      provider: AiProviderId;
      models: string[];
      resetToDefault?: boolean;
    }) => input,
  )
  .handler(async ({ data }) => {
    const [bearerToken, { saveCustomProviderModelsServerStore }] = await Promise.all([
      resolveBearerTokenForServerFn(),
      import("./ai-provider-server-store"),
    ]);
    return saveCustomProviderModelsServerStore({
      provider: data.provider,
      models: data.models,
      resetToDefault: data.resetToDefault,
      bearerToken: bearerToken || undefined,
    });
  });

export const refreshProviderModelsServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: { provider: AiProviderId; scopeKey?: string }) => input)
  .handler(async ({ data }) => {
    const [
      bearerToken,
      { resolveRuntimeAiExecutionConfig },
      { refreshProviderModelCatalog },
    ] = await Promise.all([
      resolveBearerTokenForServerFn(),
      import("./ai-provider-server-store"),
      import("./ai-model-discovery"),
    ]);
    const runtime = await resolveRuntimeAiExecutionConfig({
      preferredProvider: data.provider,
      bearerToken: bearerToken || undefined,
    });
    return refreshProviderModelCatalog({
      provider: data.provider,
      scopeKey: data.scopeKey,
      apiKey: runtime.apiKey,
    });
  });

export const getCachedProviderModelsServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: { provider: AiProviderId; scopeKey?: string }) => input)
  .handler(async ({ data }) => {
    const { getCachedProviderModelCatalog, refreshProviderModelCatalog } = await import("./ai-model-discovery");
    const cached = await getCachedProviderModelCatalog({
      provider: data.provider,
      scopeKey: data.scopeKey,
    });
    if (
      data.provider === "openrouter" &&
      (!cached.expiresAt || Date.parse(cached.expiresAt) <= Date.now())
    ) {
      return refreshProviderModelCatalog({ provider: "openrouter", scopeKey: data.scopeKey });
    }
    return cached;
  });

export const getTaskRoutingPoliciesServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: Record<string, never> = {}) => input)
  .handler(async () => {
    const { getTaskRoutingPoliciesServerStore } = await import("./ai-task-policy-service");
    return getTaskRoutingPoliciesServerStore();
  });

export const saveDraftTaskPolicyServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      taskType: AiTaskType;
      allowedProviders: AiProviderId[];
      primaryProvider: AiProviderId;
      primaryModelId: string;
      fallbackProvider?: AiProviderId | null;
      fallbackModelId?: string | null;
      freeOnlyMode?: boolean;
      allowDataSharingWithProvider?: boolean;
      anonymizeParties?: boolean;
      budgetCapSar?: number | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { saveDraftTaskPolicyServerStore } = await import("./ai-task-policy-service");
    return saveDraftTaskPolicyServerStore(data);
  });

export const qualifyTaskModelServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      policyId?: string;
      taskType: AiTaskType;
      provider: AiProviderId;
      modelId: string;
      freeOnlyMode?: boolean;
      allowDataSharingWithProvider?: boolean;
    }) => input,
  )
  .handler(async ({ data }): Promise<{ policy: AiTaskRoutingPolicyDto; qualification: AiQualificationResult }> => {
    const requestId = `qual-${Date.now().toString(36)}`;
    const t0 = Date.now();
    const [
      { bearerToken },
      { resolveRuntimeAiExecutionConfig },
      { getCachedProviderModelCatalog },
      { evaluateTaskModelEligibility, recordQualificationResultServerStore },
    ] = await Promise.all([
      requireAuthenticatedServerUser(),
      import("./ai-provider-server-store"),
      import("./ai-model-discovery"),
      import("./ai-task-policy-service"),
    ]);

    const runtime = await resolveRuntimeAiExecutionConfig({
      preferredProvider: data.provider,
      bearerToken: bearerToken || undefined,
    });
    const catalog = await getCachedProviderModelCatalog({ provider: data.provider });
    const elig = evaluateTaskModelEligibility({
      taskType: data.taskType,
      provider: data.provider,
      modelId: data.modelId,
      freeOnlyMode: Boolean(data.freeOnlyMode),
      allowDataSharingWithProvider: data.allowDataSharingWithProvider !== false,
      catalogSnapshot: catalog,
    });

    let connectionOk = false;
    let taskSupported = elig.eligible;
    let quotaAvailable = false;
    let statusCode: number | null = null;
    let message = elig.reason || "";

    if (data.taskType === "pricing_apply") {
      const qual: AiQualificationResult = {
        provider: data.provider,
        modelId: "taqdiri-estimation-calc",
        taskType: data.taskType,
        connectionOk: true,
        taskSupported: true,
        quotaAvailable: true,
        qualified: true,
        statusCode: 200,
        latencyMs: Date.now() - t0,
        message: "محرك الحسابات الحتمي مؤهل ومستعد دائماً.",
        checkedAt: new Date().toISOString(),
        requestId,
      };
      const policy = await recordQualificationResultServerStore({
        policyId: data.policyId,
        taskType: data.taskType,
        result: qual,
      });
      return { policy, qualification: qual };
    }

    if (!runtime.apiKey) {
      message = `مفتاح المزوّد (${data.provider}) غير مهيأ بعد — أضفه أولاً لاختبار الاتصال الفعلي.`;
    } else {
      const syntheticPrompt =
        data.taskType === "boq_matching"
          ? 'Return ONLY valid JSON: {"item_id":"sample-1","status":"EXACT_MATCH","candidate_version_id":"v1","evidence":["boq.scope"],"differences_ar":[],"requires_review":false}'
          : "Reply with JSON {\"ok\":true} only.";

      let probe: ProviderCallResult;
      if (data.provider === "gemini") {
        probe = await callGeminiWithHeader({
          apiKey: runtime.apiKey,
          model: data.modelId,
          timeoutMs: 10000,
          contents: [{ role: "user", parts: [{ text: syntheticPrompt }] }],
        });
      } else if (data.provider === "anthropic") {
        probe = await callAnthropicMessages({
          apiKey: runtime.apiKey,
          model: data.modelId,
          timeoutMs: 10000,
          messages: [{ role: "user", content: syntheticPrompt }],
        });
      } else {
        probe = await callOpenAiCompatibleProvider({
          providerLabel: data.provider,
          endpointUrl:
            data.provider === "openrouter"
              ? "https://openrouter.ai/api/v1/chat/completions"
              : runtime.baseUrl || "https://api.openai.com/v1/chat/completions",
          apiKey: runtime.apiKey,
          model: data.modelId,
          timeoutMs: 10000,
          messages: [{ role: "user", content: syntheticPrompt }],
        });
      }

      statusCode = probe.statusCode ?? null;
      connectionOk = probe.ok || (probe.errorCategory !== "provider_key_rejected" && probe.errorCategory !== "timeout");
      quotaAvailable = probe.errorCategory !== "quota_exceeded";

      if (probe.ok && data.taskType === "boq_matching") {
        const cleaned = (probe.text ?? "").replace(/^```(?:json)?|```$/gim, "").trim();
        try {
          const parsed = JSON.parse(cleaned);
          taskSupported = elig.eligible && parsed && parsed.item_id === "sample-1";
          if (!taskSupported && !message) {
            message = "النموذج استجاب لكنه لم يلتزم بمخطط JSON المطلوب لمطابقة BOQ.";
          }
        } catch {
          taskSupported = false;
          message = "النموذج لم يرجع مخرج JSON صالحاً على المثال الاصطناعي لمطابقة BOQ.";
        }
      } else if (!probe.ok) {
        connectionOk = probe.errorCategory === "quota_exceeded";
        message = probe.errorMessage || `تعذر تأكيد الاتصال (${probe.errorCategory})`;
      } else if (!message) {
        message = "نجح الاتصال وتحقّقت صلاحية المهمة وتوفر الحصة.";
      }
    }

    const qual: AiQualificationResult = {
      provider: data.provider,
      modelId: data.modelId,
      taskType: data.taskType,
      connectionOk,
      taskSupported,
      quotaAvailable,
      qualified: connectionOk && taskSupported && quotaAvailable,
      statusCode,
      latencyMs: Date.now() - t0,
      message,
      checkedAt: new Date().toISOString(),
      requestId,
    };
    const policy = await recordQualificationResultServerStore({
      policyId: data.policyId,
      taskType: data.taskType,
      result: qual,
    });
    return { policy, qualification: qual };
  });

export const activateQualifiedTaskPolicyServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: { policyId: string }) => input)
  .handler(async ({ data }) => {
    await requireAuthenticatedServerUser();
    const { activateQualifiedTaskPolicyServerStore } = await import("./ai-task-policy-service");
    return activateQualifiedTaskPolicyServerStore({ policyId: data.policyId });
  });

export const rollbackTaskPolicyServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: { taskType: AiTaskType }) => input)
  .handler(async ({ data }) => {
    await requireAuthenticatedServerUser();
    const { rollbackTaskPolicyServerStore } = await import("./ai-task-policy-service");
    return rollbackTaskPolicyServerStore({ taskType: data.taskType });
  });

export const matchBoqChunkServerFn = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId?: string;
      tenderId?: string | null;
      provider?: AiProviderId;
      modelId?: string;
      systemPrompt: string;
      items: Array<{
        item_id: string;
        description: string;
        unit: string;
        candidates: Array<{
          candidate_version_id: string;
          code: string;
          title_ar: string;
          unit: string;
          conflicts: string[];
        }>;
      }>;
    }) => input,
  )
  .handler(async ({ data }) => {
    const [{ bearerToken, userId }, { resolveRuntimeAiExecutionConfig }] = await Promise.all([
      requireAuthenticatedServerUser({
        projectId: data.projectId ?? null,
        tenderId: data.tenderId ?? null,
      }),
      import("./ai-provider-server-store"),
    ]);

    // P4: Reserve central daily quota & concurrency lease when authenticated via Supabase
    let leaseId: string | null = null;
    if (bearerToken && userId) {
      const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
      const supabaseKey =
        process.env["SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
      if (supabaseUrl && supabaseKey) {
        const { createClient } = await import("@supabase/supabase-js");
        const scopedSupabase = createClient(supabaseUrl, supabaseKey, {
          global: { headers: { Authorization: `Bearer ${bearerToken}` } },
        });
        const { data: leaseData, error: leaseErr } = await scopedSupabase.rpc("reserve_ai_quota_and_lease", {
          p_workspace_id: userId,
          p_task_type: "match",
          p_daily_limit: 100,
          p_max_concurrent: 2,
          p_lease_ttl_seconds: 60,
        });
        if (leaseErr) {
          return {
            ok: false,
            statusCode: 429,
            errorMessage: leaseErr.message || "تم بلوغ حد الحصة اليومية أو التزامن للمطابقة.",
          };
        }
        leaseId = (leaseData as { lease_id?: string } | null)?.lease_id ?? null;
      }
    }

    try {
      const runtime = await resolveRuntimeAiExecutionConfig({
        preferredProvider: data.provider,
        bearerToken: bearerToken || undefined,
      });
    const modelId = data.modelId?.trim() || runtime.model;
    if (!runtime.apiKey) {
      return {
        ok: false,
        statusCode: 401,
        errorMessage: `مفتاح المزوّد (${runtime.provider}) غير مهيأ — التحول إلى المحرك الحتمي.`,
      };
    }

    const userPayload = JSON.stringify({ items: data.items });
    let callRes: ProviderCallResult;
    if (runtime.provider === "gemini") {
      callRes = await callGeminiWithHeader({
        apiKey: runtime.apiKey,
        model: modelId,
        systemInstruction: data.systemPrompt,
        timeoutMs: 18000,
        contents: [{ role: "user", parts: [{ text: userPayload }] }],
      });
    } else if (runtime.provider === "anthropic") {
      callRes = await callAnthropicMessages({
        apiKey: runtime.apiKey,
        model: modelId,
        systemInstruction: data.systemPrompt,
        timeoutMs: 18000,
        messages: [{ role: "user", content: userPayload }],
      });
    } else {
      callRes = await callOpenAiCompatibleProvider({
        providerLabel: runtime.provider,
        endpointUrl:
          runtime.provider === "openrouter"
            ? "https://openrouter.ai/api/v1/chat/completions"
            : runtime.baseUrl || "https://api.openai.com/v1/chat/completions",
        apiKey: runtime.apiKey,
        model: modelId,
        systemInstruction: data.systemPrompt,
        timeoutMs: 18000,
        messages: [{ role: "user", content: userPayload }],
      });
    }

    if (!callRes.ok || !callRes.text) {
      return {
        ok: false,
        statusCode: callRes.statusCode ?? 503,
        errorMessage: callRes.errorMessage || "تعذر الحصول على رد JSON من النموذج",
      };
    }

    try {
      const cleaned = callRes.text.replace(/^```(?:json)?|```$/gim, "").trim();
      const parsed = JSON.parse(cleaned);
      const decisions = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.decisions) ? parsed.decisions : [parsed];
      return {
        ok: true,
        statusCode: callRes.statusCode ?? 200,
        decisions,
      };
    } catch {
      return {
        ok: false,
        statusCode: 422,
        errorMessage: "استجابة JSON مبتورة أو غير صالحة من النموذج",
      };
    }
    } finally {
      if (leaseId && bearerToken) {
        try {
          const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
          const supabaseKey =
            process.env["SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
          if (supabaseUrl && supabaseKey) {
            const { createClient } = await import("@supabase/supabase-js");
            const scopedSupabase = createClient(supabaseUrl, supabaseKey, {
              global: { headers: { Authorization: `Bearer ${bearerToken}` } },
            });
            await scopedSupabase.rpc("release_ai_concurrency_lease", { p_lease_id: leaseId });
          }
        } catch {
          // Lease expires automatically via TTL if release fails
        }
      }
    }
  });

export const checkAiProviderHealthServer = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId?: string;
      provider?: AiProviderId;
      model?: string;
    }) => input,
  )
  .handler(async ({ data }): Promise<AiDiagnosticsInfo> => {
    const requestId = `health-${Date.now().toString(36)}`;
    const t0 = Date.now();
    const [{ bearerToken }, { resolveRuntimeAiExecutionConfig }] = await Promise.all([
      requireAuthenticatedServerUser({ projectId: data?.projectId ?? null }),
      import("./ai-provider-server-store"),
    ]);

    const runtimeCfg = await resolveRuntimeAiExecutionConfig({
      preferredProvider: data?.provider,
      bearerToken: bearerToken || undefined,
    });
    const targetModel = data?.model?.trim() || runtimeCfg.model;

    if (!runtimeCfg.apiKey) {
      return {
        requestId,
        provider: "taqdiri-server-engine",
        model: targetModel,
        errorCategory: "provider_key_rejected",
        statusCode: null,
        latencyMs: Date.now() - t0,
        fallbackReason: `مفتاح المزوّد (${runtimeCfg.provider}) غير مهيأ على الخادم — أضفه من إعدادات الـ AI داخل المنصة، والمحرك الحتمي للتدقيق والمقارنة نشط.`,
      };
    }

    let ping: ProviderCallResult;
    if (runtimeCfg.provider === "gemini") {
      ping = await callGeminiWithHeader({
        apiKey: runtimeCfg.apiKey,
        model: targetModel,
        timeoutMs: 8000,
        contents: [{ role: "user", parts: [{ text: "Reply with OK only." }] }],
      });
    } else if (runtimeCfg.provider === "anthropic") {
      ping = await callAnthropicMessages({
        apiKey: runtimeCfg.apiKey,
        model: targetModel,
        timeoutMs: 8000,
        messages: [{ role: "user", content: "Reply with OK only." }],
      });
    } else {
      ping = await callOpenAiCompatibleProvider({
        providerLabel:
          runtimeCfg.provider === "openrouter"
            ? "OpenRouter"
            : runtimeCfg.provider === "openai"
              ? "OpenAI"
              : "Custom AI",
        endpointUrl:
          runtimeCfg.provider === "openrouter"
            ? "https://openrouter.ai/api/v1/chat/completions"
            : runtimeCfg.baseUrl || "https://api.openai.com/v1/chat/completions",
        apiKey: runtimeCfg.apiKey,
        model: targetModel,
        timeoutMs: 8000,
        messages: [{ role: "user", content: "Reply with OK only." }],
      });
    }

    return {
      requestId,
      provider: ping.ok ? runtimeCfg.provider : "taqdiri-server-engine",
      model: targetModel,
      errorCategory: ping.errorCategory,
      statusCode: ping.statusCode ?? null,
      latencyMs: Date.now() - t0,
      tokenUsage: ping.tokenUsage ?? null,
      fallbackReason: ping.errorMessage ?? null,
    };
  });
