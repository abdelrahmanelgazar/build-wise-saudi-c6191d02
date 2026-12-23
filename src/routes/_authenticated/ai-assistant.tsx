import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useRef, useEffect, useMemo } from "react";
import { estimationClient } from "@/lib/estimation-client";
import { supabase } from "@/integrations/supabase/client";
import { isLocalDevelopment } from "@/lib/local-development";
import { useActiveProjectId, useActiveRevisionId, useActiveTenderId } from "@/lib/active-project";
import { scopeRowsByTenderAndRevision } from "@/lib/tender-pricing-scope";
import {
  askAiEstimationServer,
  checkAiProviderHealthServer,
  getAiProviderSettingsServerFn,
  getTaskRoutingPoliciesServerFn,
  redactSecretsFromText,
  switchActiveAiProviderServerFn,
  type AiDiagnosticsInfo,
  type AiEstimationRequest,
  type AiEstimationResponse,
} from "@/lib/ai-estimation-fn";
import { createBoqComparisonBatch } from "@/lib/boq-comparison-service";
import { AI_PROVIDER_CATALOG, AI_PROVIDER_MAP, type AiProviderId } from "@/lib/ai-provider-catalog";
import { AiProviderSettingsPanel } from "@/components/AiProviderSettingsPanel";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  inspectSupplierQuotesTool,
  queryFullBoqItemsTool,
  resolveFollowUpItemIds,
  type FullBoqRowInput,
} from "@/lib/ai-chat-tools";
import {
  appendAiChatMessage,
  applyPricingBatch,
  generatePricingBatchPreview,
  loadOrCreateAiChatSession,
  rollbackAiPricingBatch,
  type ApplyPricingBatchResult,
  type PricingBatchPreview,
} from "@/lib/ai-pricing-batch-service";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Sparkles,
  Send,
  Bot,
  User,
  FolderPlus,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Calculator,
  Building2,
  Layers,
  KeyRound,
} from "lucide-react";
import { fmtSAR, fmtNumber } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useRegisterPageActions } from "@/lib/workspace-page-actions";

export const Route = createFileRoute("/_authenticated/ai-assistant")({
  head: () => ({
    meta: [
      { title: "مساعد الذكاء الاصطناعي — تقديري | AI Assistant" },
      { name: "description", content: "مساعد ذكي متخصص في تسعير مشاريع المقاولات والمناقصات وفق السوق السعودي." },
    ],
  }),
  component: AiAssistantPage,
});

interface Message {
  id: string;
  sender: "ai" | "user" | "system";
  text: string;
  provider?: string | null | undefined;
  requestId?: string | null | undefined;
  referencedItemIds?: string[] | undefined;
  filterDeepLink?: string | null | undefined;
  timestamp: string;
}

function AiAssistantPage() {
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  const activeTenderId = useActiveTenderId();
  const activeRevisionId = useActiveRevisionId();
  const [creatingComparison, setCreatingComparison] = useState(false);
  const [input, setInput] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [providerHealth, setProviderHealth] = useState<AiDiagnosticsInfo | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [activePreview, setActivePreview] = useState<PricingBatchPreview | null>(null);
  const [batchExecResult, setBatchExecResult] = useState<ApplyPricingBatchResult | null>(null);
  const [runningBatch, setRunningBatch] = useState(false);
  const [includePumpingByItem, setIncludePumpingByItem] = useState<Record<string, boolean>>({});
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);

  const { data: aiSettingsSnapshot } = useQuery({
    queryKey: ["ai_provider_settings"],
    queryFn: async () => getAiProviderSettingsServerFn({ data: {} }),
  });
  const { data: latestComparisonBatch } = useQuery({
    queryKey: ["latest_ai_comparison_batch", projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data } = await estimationClient
        .from("boq_comparison_batches")
        .select("id, status, pinned_model_id, created_at")
        .eq("project_id", projectId!)
        .order("created_at", { ascending: false });
      return (data as Array<{ id: string; status: string; pinned_model_id: string; created_at: string }>)?.[0] ?? null;
    },
  });
  const activeAgentId: AiProviderId = aiSettingsSnapshot?.activeProvider ?? "gemini";
  const activeAgentCatalog = AI_PROVIDER_MAP[activeAgentId];

  useRegisterPageActions({
    pageKey: "ai-assistant",
    hasEditableState: false,
    queryKeys: [["project_ai", projectId]],
  });
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data: project } = useQuery({
    queryKey: ["project_ai", projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("projects")
        .select("*")
        .eq("id", projectId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const { data: allBoqItems = [] } = useQuery({
    queryKey: ["ai_boq_items", projectId, activeTenderId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("boq_items")
        .select("*")
        .eq("project_id", projectId!);
      if (error) throw error;
      return data;
    },
  });

  const { data: allPaItems = [] } = useQuery({
    queryKey: ["ai_pa_items", projectId, activeTenderId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_items")
        .select("*")
        .eq("project_id", projectId!);
      if (error) throw error;
      return data;
    },
  });

  const boqItems = useMemo(
    () => scopeRowsByTenderAndRevision(allBoqItems as any[], activeTenderId, activeRevisionId),
    [allBoqItems, activeTenderId, activeRevisionId],
  );
  const paItems = useMemo(
    () => scopeRowsByTenderAndRevision(allPaItems as any[], activeTenderId, activeRevisionId),
    [allPaItems, activeTenderId, activeRevisionId],
  );

  const { data: projectQuotes = [] } = useQuery({
    queryKey: ["ai_quotes", projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data } = await estimationClient
        .from("supplier_quotes")
        .select("*")
        .eq("project_id", projectId!);
      return (data as any[]) ?? [];
    },
  });

  const { data: projectQuoteItems = [] } = useQuery({
    queryKey: ["ai_quote_items", projectId, projectQuotes.map((q) => q.id).join(",")],
    enabled: !!projectId && projectQuotes.length > 0,
    queryFn: async () => {
      const qIds = new Set(projectQuotes.map((q) => q.id));
      const { data } = await estimationClient.from("supplier_quote_items").select("*");
      return ((data as any[]) ?? []).filter((it) => qIds.has(it.quote_id));
    },
  });

  const paAnalyzedIds = useMemo(() => new Set<string>(paItems.map((p: any) => p.boq_item_id)), [paItems]);
  const fullBoqAudit = useMemo(
    () =>
      queryFullBoqItemsTool({
        allRows: boqItems as FullBoqRowInput[],
        paAnalyzedIds,
        filter: "all",
      }),
    [boqItems, paAnalyzedIds],
  );
  const unpricedCount = fullBoqAudit.unpricedCount;

  const welcomeMsg = useMemo<Message>(
    () => ({
      id: "welcome",
      sender: "ai",
      text:
        language === "en"
          ? "Hello! I am your AI Estimation Assistant for Taqdiri. All BOQ items, templates, and approved quotes are indexed for full-scope queries, batch previews, and safe rollback."
          : "أهلاً بك! أنا مساعد التسعير الهندسي لمنصة تقديري. تم ربط كامل بنود المقايسة ونماذج المكتبة وعروض الموردين لإجراء الاستعلام الكامل، معاينة دفعات التسعير، والتطبيق الآمن مع قابلية التراجع.",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    }),
    [language],
  );

  const [messages, setMessages] = useState<Message[]>([welcomeMsg]);

  // Restore project/tender-scoped conversation history on switch
  useEffect(() => {
    let cancelled = false;
    setActivePreview(null);
    setBatchExecResult(null);
    if (!projectId) {
      setSessionId(null);
      setMessages([welcomeMsg]);
      return;
    }
    (async () => {
      try {
        const { data: u } = await estimationClient.auth.getUser();
        const uid = u.user?.id ?? "local-estimator";
        const loaded = await loadOrCreateAiChatSession({
          projectId,
          tenderId: activeTenderId ?? null,
          estimateVersionNo: 1,
          userId: uid,
        });
        if (cancelled) return;
        setSessionId(loaded.sessionId);
        if (loaded.messages.length > 0) {
          setMessages(
            loaded.messages.map((m) => ({
              id: m.id,
              sender: m.sender,
              text: m.body,
              provider: m.provider,
              requestId: m.requestId,
              referencedItemIds: m.referencedItemIds,
              timestamp: new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            })),
          );
        } else {
          setMessages([welcomeMsg]);
        }
      } catch {
        if (!cancelled) setMessages([welcomeMsg]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, activeTenderId, welcomeMsg]);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function handleSwitchAgentQuick(nextProvider: AiProviderId) {
    try {
      const updated = await switchActiveAiProviderServerFn({ data: { provider: nextProvider } });
      await qc.setQueryData(["ai_provider_settings"], updated);
      setProviderHealth(null);
      toast.success(`تم التبديل إلى ${AI_PROVIDER_MAP[nextProvider].nameAr}`);
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر تبديل مزود الـ AI"));
    }
  }

  async function handleRunHealthCheck() {
    if (!projectId || checkingHealth) return;
    setCheckingHealth(true);
    try {
      const res = await checkAiProviderHealthServer({ data: { projectId, provider: activeAgentId } });
      setProviderHealth(res);
      if (res.errorCategory === "ok") {
        toast.success(`متصل بـ ${res.model ?? activeAgentCatalog.nameAr} (${res.latencyMs}ms · ${res.requestId})`);
      } else {
        toast.warning(`تشخيص المزوّد: ${res.errorCategory} (${res.requestId})`);
      }
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر فحص اتصال المزوّد"));
    } finally {
      setCheckingHealth(false);
    }
  }

  async function handleGenerateBatchPreview(targetIds?: string[]) {
    if (!projectId) return;
    const { data: u } = await estimationClient.auth.getUser();
    const uid = u.user?.id ?? "local-estimator";
    const pool = targetIds && targetIds.length > 0
      ? (boqItems as FullBoqRowInput[]).filter((b) => targetIds.includes(b.id))
      : fullBoqAudit.shownItems.length > 0
        ? queryFullBoqItemsTool({
            allRows: boqItems as FullBoqRowInput[],
            paAnalyzedIds,
            filter: "unpriced",
            pageSize: 50,
          }).shownItems
        : [];
    const offers = inspectSupplierQuotesTool({
      quotes: projectQuotes,
      quoteItems: projectQuoteItems,
    });
    const preview = await generatePricingBatchPreview({
      projectId,
      tenderId: activeTenderId ?? null,
      estimateVersionNo: 1,
      sessionId,
      userId: uid,
      targetBoqItems: pool,
      paAnalyzedIds,
      quoteOffers: offers,
      markups: {
        indirect_pct: Number((project as Record<string, any> | null)?.["indirect_pct"] ?? 0),
        overhead_pct: Number((project as Record<string, any> | null)?.["overhead_pct"] ?? (project as Record<string, any> | null)?.["overhead_percent"] ?? 0),
        risk_pct: Number((project as Record<string, any> | null)?.["risk_pct"] ?? (project as Record<string, any> | null)?.["risk_percent"] ?? 0),
        profit_pct: Number((project as Record<string, any> | null)?.["profit_pct"] ?? (project as Record<string, any> | null)?.["profit_percent"] ?? 0),
      },
      includePumpingByItemId: includePumpingByItem,
    });
    setActivePreview(preview);
    setBatchExecResult(null);
    return preview;
  }

  async function handleApplyActivePreview() {
    if (!projectId || !activePreview || runningBatch) return;
    setRunningBatch(true);
    try {
      const { data: u } = await estimationClient.auth.getUser();
      const uid = u.user?.id ?? "local-estimator";
      const res = await applyPricingBatch({
        batchId: activePreview.batchId,
        previewId: activePreview.previewId,
        projectId,
        userId: uid,
      });
      setBatchExecResult(res);
      qc.invalidateQueries({ queryKey: ["ai_boq_items", projectId, activeTenderId] });
      qc.invalidateQueries({ queryKey: ["ai_pa_items", projectId, activeTenderId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
      toast.success(`تم تطبيق الدفعة: ${res.appliedCount} بنداً (تخطي/تعارض: ${res.conflictCount + res.skippedAlreadyAppliedCount})`);
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر تطبيق الدفعة"));
    } finally {
      setRunningBatch(false);
    }
  }

  async function handleRollbackBatch() {
    if (!projectId || !activePreview || runningBatch) return;
    setRunningBatch(true);
    try {
      const rb = await rollbackAiPricingBatch({
        batchId: activePreview.batchId,
        projectId,
      });
      setBatchExecResult(null);
      setActivePreview(null);
      qc.invalidateQueries({ queryKey: ["ai_boq_items", projectId, activeTenderId] });
      qc.invalidateQueries({ queryKey: ["ai_pa_items", projectId, activeTenderId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
      toast.success(`تم التراجع عن الدفعة (${rb.deletedRowsCount} صفاً، محمي بعد التعديل: ${rb.preservedModifiedRowsCount})`);
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر التراجع عن الدفعة"));
    } finally {
      setRunningBatch(false);
    }
  }

  async function handleSend(customText?: string) {
    const msgText = (customText ?? input).trim();
    if (!msgText || loading) return;

    const userMsg: Message = {
      id: String(Date.now()),
      sender: "user",
      text: msgText,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    const prevMessages = messages;
    setMessages((prev) => [...prev, userMsg]);
    if (!customText) setInput("");
    setLoading(true);
    if (sessionId && projectId) {
      void appendAiChatMessage({ sessionId, projectId, sender: "user", body: msgText });
    }

    try {
      const isEn = language === "en";
      const lastAiWithRefs = [...prevMessages].reverse().find((m) => (m.referencedItemIds?.length ?? 0) > 0);
      const followUp = resolveFollowUpItemIds({
        prompt: msgText,
        previousReferencedItemIds: lastAiWithRefs?.referencedItemIds ?? [],
      });

      const wantsUnpriced = /(غير المسعرة|غير مسعر|ناقص|فجوة|unpriced|missing|gap)/i.test(msgText);
      const wantsPreview = /(معاينة|سعر\s*البنود|قارن|سعّر|preview|compare|price\s*the)/i.test(msgText);

      const boqQuery = queryFullBoqItemsTool({
        allRows: boqItems as FullBoqRowInput[],
        paAnalyzedIds,
        filter: wantsUnpriced ? "unpriced" : "all",
        page: 1,
        pageSize: 20,
      });

      let targetItemIds = boqQuery.referencedItemIds;
      let toolSummaryText = isEn ? boqQuery.summaryTextEn : boqQuery.summaryTextAr;

      if (followUp.isFollowUp && followUp.selectedIds.length > 0) {
        targetItemIds = followUp.selectedIds;
        const picked = (boqItems as FullBoqRowInput[]).filter((b) => followUp.selectedIds.includes(b.id));
        toolSummaryText = `${isEn ? "Follow-up items" : "بنود المتابعة المختارة"} (${picked.length}):\n` +
          picked.map((p) => `• [${p.item_no ?? "—"}] ${p.description_ar ?? ""} (${p.quantity ?? 0} ${p.unit ?? ""})`).join("\n");
      }

      if (wantsPreview && targetItemIds.length > 0) {
        const preview = await handleGenerateBatchPreview(targetItemIds.slice(0, 20));
        if (preview) {
          toolSummaryText += `\n${isEn ? "Batch Preview Ready" : "تم تجهيز معاينة الدفعة"}: ${preview.readyCount} جاهز · ${preview.missingPriceCount} ناقص السعر · ${preview.excludedCount} مستبعد.`;
        }
      }

      const billableItems = (boqItems as FullBoqRowInput[]).filter((b) => !b.is_group);
      const totalDirectCost = billableItems.reduce((sum: number, b) => {
        const unitDirect =
          Number(b.material_cost ?? 0) +
          Number(b.labor_cost ?? 0) +
          Number(b.equipment_cost ?? 0) +
          Number(b.subcontractor_cost ?? 0) +
          Number(b.quality_control_cost ?? 0);
        return sum + unitDirect * Number(b.quantity ?? 0);
      }, 0);

      const payload: AiEstimationRequest = {
        projectId: projectId!,
        tenderId: activeTenderId ?? null,
        estimateVersionNo: 1,
        language: isEn ? "en" : "ar",
        projectName: project?.name || "Current Project",
        clientName: project?.client_name ?? null,
        prompt: msgText,
        totalBoqCount: boqQuery.totalEligibleCount,
        pricedCount: boqQuery.pricedCount,
        unpricedCount: boqQuery.unpricedCount,
        totalDirectCost,
        toolSummaryText,
        conversationHistory: prevMessages.slice(-6).map((m) => ({
          sender: m.sender === "user" ? "user" : "ai",
          text: m.text,
        })),
        boqItems: boqQuery.shownItems.map((b) => ({
          item_no: b.item_no ?? "",
          description_ar: b.description_ar ?? "",
          unit: b.unit ?? null,
          quantity: Number(b.quantity ?? 0),
          hasAnalysis: !boqItems ? false : paAnalyzedIds.has(b.id),
        })),
      };

      const executionMode = (import.meta.env["VITE_AI_EXECUTION_MODE"] as string | undefined) || "auto";
      let response: AiEstimationResponse;

      if (executionMode === "edge" && !isLocalDevelopment()) {
        const { data: edgeData, error: edgeErr } = await supabase.functions.invoke("ai-estimation", {
          body: payload,
        });
        if (edgeErr || !edgeData?.reply) {
          throw new Error(edgeErr?.message || "تعذر استدعاء دالة Supabase Edge للمساعد الذكي.");
        }
        response = edgeData as AiEstimationResponse;
      } else {
        try {
          response = await askAiEstimationServer({ data: payload });
        } catch (serverErr: any) {
          const msg = redactSecretsFromText(String(serverErr?.message || ""));
          if (msg.includes("Unauthorized") || msg.includes("Forbidden")) {
            throw new Error(msg);
          }
          // Guaranteed deterministic fallback even if server transport fails
          response = {
            reply: `${toolSummaryText}\n\n(${isEn ? "Local deterministic audit active — server error:" : "تم عرض نتائج التدقيق الحتمية — تعذر الاتصال بالخادم:"} ${msg || "network_unavailable"})`,
            provider: "taqdiri-server-engine",
            generatedAt: new Date().toISOString(),
            diagnostics: {
              requestId: `fallback-${Date.now().toString(36)}`,
              provider: "taqdiri-server-engine",
              errorCategory: "tool_error",
              latencyMs: 0,
              fallbackReason: msg || "ServerFn transport error",
            },
          };
        }
      }

      const aiMsg: Message = {
        id: String(Date.now()),
        sender: "ai",
        text: response.reply,
        provider: response.diagnostics?.model ? `${response.provider} (${response.diagnostics.model})` : response.provider,
        requestId: response.diagnostics?.requestId ?? null,
        referencedItemIds: targetItemIds,
        filterDeepLink: boqQuery.filterDeepLink,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };

      setMessages((prev) => [...prev, aiMsg]);
      if (sessionId && projectId) {
        void appendAiChatMessage({
          sessionId,
          projectId,
          sender: "ai",
          body: aiMsg.text,
          provider: aiMsg.provider ?? null,
          requestId: aiMsg.requestId ?? null,
          referencedItemIds: targetItemIds,
          previewBatchId: activePreview?.batchId ?? null,
          diagnostics: (response.diagnostics ?? {}) as Record<string, unknown>,
        });
      }
    } catch (err: any) {
      const safeErrMsg = redactSecretsFromText(String(err?.message || "خطأ غير متوقع في الاتصال"));
      setMessages((prev) => [
        ...prev,
        {
          id: String(Date.now()),
          sender: "ai",
          text:
            language === "en"
              ? `Request error: ${safeErrMsg}`
              : `تعذّر إتمام الطلب: ${safeErrMsg}`,
          provider: "error",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  const QUICK_PROMPTS = [
    {
      title: language === "en" ? "Check unpriced BOQ items" : "كشف البنود غير المسعرة",
      prompt: language === "en" ? "Show me the unpriced BOQ items in this project" : "اكشف لي البنود التي لم يتم تسعيرها بعد في هذا المشروع",
    },
    {
      title: language === "en" ? "Saudi Block & Concrete Rates" : "أسعار البلوك والخرسانة بالسوق",
      prompt: language === "en" ? "What are current market rates for masonry blockwork and concrete in KSA?" : "ما هي مؤشرات أسعار السوق لبنود البلوك والخرسانة في السعودية حالياً؟",
    },
    {
      title: language === "en" ? "Recommended Markups & Profit" : "نسب الأرباح والمخاطر الموصى بها",
      prompt: language === "en" ? "What are the recommended profit margin and overhead percentages?" : "ما هي نسب الأرباح والمصاريف العامة الموصى بها في المناقصات؟",
    },
  ];

  if (!projectId) {
    return (
      <div className="p-6">
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
          <FolderPlus className="mx-auto h-10 w-10 text-muted-foreground opacity-50" />
          <h2 className="mt-3 text-lg font-semibold">{t("nav.selectProject", "اختر مشروعاً للبدء")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("comingSoon.aiDesc", "المساعد الذكي يقوم بقراءة بنود المشروع المختار واقتراح الأسعار وكشف النواقص.")}
          </p>
          <Link to="/projects" className="mt-4 inline-block">
            <Button>{t("boq.goToProjects", "الذهاب للمشاريع")}</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Sparkles className="h-4 w-4" />
            </div>
            <h1 className="text-xl font-bold tracking-tight">
              {t("nav.aiAssistant", "مساعد الذكاء الاصطناعي للتسعير")}
            </h1>
            <Badge variant="outline" className="text-xs bg-primary/10 text-primary border-primary/30">
              {project?.name ?? "—"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("comingSoon.aiDesc", "تحليل ذكي لملفات BOQ، اقتراح أسعار البنود، كشف البنود الناقصة، وحساب هوامش الأرباح وفق السوق السعودي.")}
          </p>
        </div>

        {/* Project Context Pill & Gemini Health */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 rounded-md bg-muted/60 px-2.5 py-1.5">
            <Layers className="h-3.5 w-3.5 text-primary" />
            <span className="text-muted-foreground">{t("common.items", "البنود")}:</span>
            <span className="font-bold">{fullBoqAudit.totalEligibleCount}</span>
          </div>
          <div className="flex items-center gap-1.5 rounded-md bg-muted/60 px-2.5 py-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
            <span className="text-muted-foreground">{t("financial.unpriced", "غير مسعّر")}:</span>
            <span className="font-bold text-amber-500">{unpricedCount}</span>
          </div>
          <div className="flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1">
            <Bot className="h-3.5 w-3.5 text-primary" />
            <label htmlFor="quick-agent-switcher" className="sr-only">
              اختيار AI Agent
            </label>
            <select
              id="quick-agent-switcher"
              value={activeAgentId}
              onChange={(e) => void handleSwitchAgentQuick(e.target.value as AiProviderId)}
              className="bg-transparent text-[11px] font-semibold outline-none"
            >
              {AI_PROVIDER_CATALOG.map((cat) => {
                const prof = aiSettingsSnapshot?.profiles.find((p) => p.provider === cat.id);
                const readyMark = prof?.hasApiKey ? " ✓" : "";
                return (
                  <option key={cat.id} value={cat.id}>
                    {cat.nameAr}{readyMark}
                  </option>
                );
              })}
            </select>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-[11px] gap-1"
            onClick={() => setAiSettingsOpen(true)}
          >
            <KeyRound className="h-3 w-3" />
            مفاتيح الـ AI
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-[11px]"
            onClick={() => void handleRunHealthCheck()}
            disabled={checkingHealth}
          >
            {checkingHealth ? `جاري فحص ${activeAgentCatalog.nameAr}...` : `فحص اتصال ${activeAgentCatalog.nameAr}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-7 text-[11px]"
            onClick={() => void handleGenerateBatchPreview()}
            disabled={unpricedCount === 0}
          >
            معاينة دفعة التسعير
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            className="h-7 text-[11px]"
            disabled={creatingComparison || boqItems.length === 0}
            onClick={async () => {
              if (!projectId || creatingComparison) return;
              setCreatingComparison(true);
              try {
                const [{ data: u }, policies] = await Promise.all([
                  estimationClient.auth.getUser(),
                  getTaskRoutingPoliciesServerFn({ data: {} }).catch(() => null),
                ]);
                const boqPolicy = policies?.activeByTask?.boq_matching;
                const offers = inspectSupplierQuotesTool({
                  quotes: projectQuotes,
                  quoteItems: projectQuoteItems,
                });
                const batch = await createBoqComparisonBatch({
                  projectId,
                  tenderId: activeTenderId ?? null,
                  source: "chat",
                  userId: u.user?.id ?? "local-estimator",
                  taskPolicyId: boqPolicy?.id ?? null,
                  taskPolicyVersion: boqPolicy?.versionNo ?? 1,
                  pinnedProvider: boqPolicy?.primaryProvider ?? activeAgentId,
                  pinnedModelId: boqPolicy?.primaryModelId ?? activeAgentCatalog.defaultModel,
                  boqItems: boqItems as any[],
                  paAnalyzedIds,
                  quoteOffers: offers,
                });
                await qc.invalidateQueries({ queryKey: ["latest_ai_comparison_batch", projectId] });
                toast.success("تم فتح نتائج المقارنة — كل اقتراح بانتظار قرارك.");
                void navigate({ to: "/boq-comparison/$batchId", params: { batchId: batch.batch.id } });
              } catch (err: any) {
                toast.error(err?.message || "تعذر تشغيل مقارنة BOQ");
              } finally {
                setCreatingComparison(false);
              }
            }}
          >
            {creatingComparison ? "جاري المقارنة..." : "تشغيل مراجعة المقارنة"}
          </Button>
          {latestComparisonBatch && (
            <Link to="/boq-comparison/$batchId" params={{ batchId: latestComparisonBatch.id }}>
              <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]">
                فتح نتائج المقارنة
              </Button>
            </Link>
          )}
        </div>
      </div>

      <Dialog open={aiSettingsOpen} onOpenChange={setAiSettingsOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bot className="h-5 w-5 text-primary" />
              إدارة مزودي الذكاء الاصطناعي والمفاتيح (AI Agents)
            </DialogTitle>
            <DialogDescription>
              سجّل مفاتيح Gemini أو OpenAI أو Claude أو أي مزوّد متوافق على الخادم وبدّل بينها في أي لحظة.
            </DialogDescription>
          </DialogHeader>
          <AiProviderSettingsPanel
            compact
            onUpdated={() => {
              setProviderHealth(null);
            }}
          />
        </DialogContent>
      </Dialog>

      {providerHealth && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-1.5 text-[11px]">
          <span>
            المزوّد: <strong>{providerHealth.provider}</strong>
            {providerHealth.model ? ` (${providerHealth.model})` : ""} · الحالة:{" "}
            <strong className={providerHealth.errorCategory === "ok" ? "text-emerald-600" : "text-amber-600"}>
              {providerHealth.errorCategory}
            </strong>
            {providerHealth.fallbackReason ? ` — ${providerHealth.fallbackReason}` : ""}
          </span>
          <span className="font-mono text-[10px] text-muted-foreground">
            {providerHealth.requestId} · {providerHealth.latencyMs}ms
          </span>
        </div>
      )}

      {/* Quick Prompts Bar */}
      <div className="flex flex-wrap items-center gap-2 py-3">
        <span className="text-xs font-semibold text-muted-foreground">{t("ai.quickSuggestions", "مقترحات سريعة:")}</span>
        {QUICK_PROMPTS.map((q, idx) => (
          <button
            key={idx}
            onClick={() => handleSend(q.prompt)}
            className="rounded-full border border-border/80 bg-card px-3 py-1 text-xs text-foreground transition-colors hover:border-primary hover:bg-primary/5 hover:text-primary"
          >
            {q.title}
          </button>
        ))}
      </div>

      {/* Chat Messages Container */}
      <div className="flex-1 overflow-y-auto rounded-lg border border-border bg-card/60 p-4 space-y-4">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex items-start gap-3 ${m.sender === "user" ? "flex-row-reverse" : "flex-row"}`}
          >
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs ${
                m.sender === "user"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground border border-border"
              }`}
            >
              {m.sender === "user" ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4 text-primary" />}
            </div>
            <div
              className={`max-w-[80%] rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-line shadow-sm ${
                m.sender === "user"
                  ? "bg-primary text-primary-foreground rounded-br-none"
                  : "bg-muted/80 text-foreground border border-border/60 rounded-bl-none"
              }`}
            >
              {m.text}
              <div
                className={`mt-1.5 flex items-center justify-between gap-2 text-[9px] ${
                  m.sender === "user" ? "text-primary-foreground/70" : "text-muted-foreground"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span>{m.timestamp}</span>
                  {m.filterDeepLink && m.sender === "ai" && (
                    <Link to={m.filterDeepLink as any} className="underline text-primary">
                      فتح البنود في المقايسة
                    </Link>
                  )}
                </div>
                {m.provider && m.sender === "ai" && (
                  <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[9px]">
                    {m.provider}{m.requestId ? ` · ${m.requestId}` : ""}
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span>{t("ai.analyzing", "جاري تحليل بنود المشروع والسوق السعودي…")}</span>
          </div>
        )}
        <div ref={scrollRef} />
      </div>

      {activePreview && (
        <div className="mt-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold">معاينة دفعة التسعير ({activePreview.previewId.slice(0, 8)}):</span>{" "}
              <span className="text-emerald-600 font-semibold">{activePreview.readyCount} جاهز</span> ·{" "}
              <span className="text-amber-600 font-semibold">{activePreview.missingPriceCount} ناقص السعر</span> ·{" "}
              <span className="text-muted-foreground">{activePreview.excludedCount} محمي/مستبعد</span>
            </div>
            <div className="flex items-center gap-2">
              {batchExecResult?.status === "completed" || batchExecResult ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-7 text-[11px]"
                  disabled={runningBatch}
                  onClick={() => void handleRollbackBatch()}
                >
                  تراجع عن الدفعة
                </Button>
              ) : null}
              <Button
                size="sm"
                className="h-7 text-[11px]"
                disabled={runningBatch || activePreview.readyCount === 0}
                onClick={() => void handleApplyActivePreview()}
              >
                {runningBatch ? "جاري التطبيق..." : batchExecResult?.status === "partial_failed" ? "استئناف المتبقي" : "طبّق الدفعة"}
              </Button>
            </div>
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1">
            {activePreview.items.slice(0, 12).map((it) => (
              <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-background/80 px-2 py-1 text-[11px]">
                <div className="min-w-0 flex-1">
                  <Link
                    to="/price-analysis"
                    search={{ item: it.boqItemId } as any}
                    className="font-medium hover:underline truncate block"
                  >
                    {it.itemNo ? `${it.itemNo} — ` : ""}{it.descriptionAr}
                  </Link>
                  {it.conflictReasons.length > 0 && (
                    <span className="text-[10px] text-amber-600">{it.conflictReasons[0]}</span>
                  )}
                </div>
                {it.conditionalPumpingFee && it.conditionalPumpingFee > 0 ? (
                  <label className="flex items-center gap-1 text-[10px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(includePumpingByItem[it.boqItemId])}
                      onChange={async (e) => {
                        const next = { ...includePumpingByItem, [it.boqItemId]: e.target.checked };
                        setIncludePumpingByItem(next);
                        await handleGenerateBatchPreview(activePreview.items.map((x) => x.boqItemId));
                      }}
                    />
                    <span>شامل الضخ (+{it.conditionalPumpingFee})</span>
                  </label>
                ) : null}
                <span className="font-mono shrink-0">
                  {it.status === "ready"
                    ? `مباشر: ${it.directUnitCost.toFixed(2)} · بيع: ${it.sellingUnitRate} ر.س`
                    : it.status === "missing_price"
                      ? "ناقص السعر"
                      : "محمي"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Input Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="mt-3 flex items-center gap-2"
      >
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t("ai.inputPlaceholder", "اسأل مساعد الذكاء الاصطناعي عن تسعير بنود المشروع أو تحليل الأسعار…")}
          className="h-10 text-xs"
        />
        <Button type="submit" disabled={loading || !input.trim()} className="gap-2">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {t("common.send", "إرسال")}
        </Button>
      </form>
    </div>
  );
}
