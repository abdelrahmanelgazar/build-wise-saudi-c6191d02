import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  AI_PROVIDER_CATALOG,
  AI_PROVIDER_MAP,
  AI_TASK_CATALOG,
  type AiProviderId,
  type AiQualificationResult,
  type AiTaskType,
  type DiscoveredAiModelEntry,
  type SanitizedAiProviderProfile,
} from "@/lib/ai-provider-catalog";
import {
  activateQualifiedTaskPolicyServerFn,
  checkAiProviderHealthServer,
  deleteAiProviderKeyServerFn,
  getAiProviderSettingsServerFn,
  getCachedProviderModelsServerFn,
  getTaskRoutingPoliciesServerFn,
  qualifyTaskModelServerFn,
  redactSecretsFromText,
  refreshProviderModelsServerFn,
  rollbackTaskPolicyServerFn,
  saveAiProviderSettingsServerFn,
  saveDraftTaskPolicyServerFn,
  saveProviderModelsListServerFn,
  switchActiveAiProviderServerFn,
  type AiDiagnosticsInfo,
} from "@/lib/ai-estimation-fn";
import { runBoqModelBenchmarkSuite } from "@/lib/boq-comparison-service";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";

interface AiProviderSettingsPanelProps {
  compact?: boolean;
  onUpdated?: () => void;
}

export function AiProviderSettingsPanel({ compact = false, onUpdated }: AiProviderSettingsPanelProps) {
  const queryClient = useQueryClient();
  const [selectedProvider, setSelectedProvider] = useState<AiProviderId>("gemini");
  const [modelInput, setModelInput] = useState("gemini-2.5-flash");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [freeOnlyFilter, setFreeOnlyFilter] = useState(true);
  const [testResult, setTestResult] = useState<AiDiagnosticsInfo | null>(null);
  const [editingModels, setEditingModels] = useState(false);
  const [draftModelList, setDraftModelList] = useState<string[]>([]);
  const [newModelIdInput, setNewModelIdInput] = useState("");

  // Task routing & qualification state
  const [selectedTask, setSelectedTask] = useState<AiTaskType>("boq_matching");
  const [taskFreeOnly, setTaskFreeOnly] = useState(false);
  const [taskAllowSharing, setTaskAllowSharing] = useState(true);
  const [taskAnonymize, setTaskAnonymize] = useState(true);
  const [qualifyingTask, setQualifyingTask] = useState(false);
  const [taskQualResult, setTaskQualResult] = useState<AiQualificationResult | null>(null);
  const [benchmarkSummary, setBenchmarkSummary] = useState<ReturnType<typeof runBoqModelBenchmarkSuite> | null>(null);

  const { data: snapshot, isLoading, refetch } = useQuery({
    queryKey: ["ai_provider_settings"],
    queryFn: async () => getAiProviderSettingsServerFn({ data: {} }),
  });

  const { data: catalogSnapshot, refetch: refetchCatalog } = useQuery({
    queryKey: ["ai_model_catalog", selectedProvider],
    queryFn: async () => getCachedProviderModelsServerFn({ data: { provider: selectedProvider } }),
  });

  const { data: policiesState, refetch: refetchPolicies } = useQuery({
    queryKey: ["ai_task_routing_policies"],
    queryFn: async () => getTaskRoutingPoliciesServerFn({ data: {} }),
  });

  useEffect(() => {
    if (!snapshot) return;
    setSelectedProvider((prev) => prev || snapshot.activeProvider);
  }, [snapshot?.activeProvider]);

  const activeProfile: SanitizedAiProviderProfile | undefined = snapshot?.profiles.find(
    (p) => p.provider === selectedProvider,
  );
  const selectedCatalog = AI_PROVIDER_MAP[selectedProvider];
  const providerSuggestedModels =
    activeProfile?.suggestedModels && activeProfile.suggestedModels.length > 0
      ? activeProfile.suggestedModels
      : selectedCatalog.suggestedModels;

  useEffect(() => {
    if (activeProfile) {
      setModelInput(activeProfile.model || selectedCatalog.defaultModel);
      setBaseUrlInput(activeProfile.baseUrl || selectedCatalog.defaultBaseUrl || "");
    } else {
      setModelInput(selectedCatalog.defaultModel);
      setBaseUrlInput(selectedCatalog.defaultBaseUrl || "");
    }
    setApiKeyInput("");
    setShowKey(false);
    setEditingModels(false);
    setDraftModelList(
      activeProfile?.suggestedModels && activeProfile.suggestedModels.length > 0
        ? activeProfile.suggestedModels
        : selectedCatalog.suggestedModels,
    );
    setNewModelIdInput("");
  }, [selectedProvider, activeProfile?.model, activeProfile?.baseUrl]);

  const currentTaskMeta = AI_TASK_CATALOG.find((t) => t.id === selectedTask)!;
  const activeTaskPolicy = policiesState?.activeByTask?.[selectedTask];
  const draftTaskPolicy = policiesState?.draftByTask?.[selectedTask];

  useEffect(() => {
    const src = draftTaskPolicy ?? activeTaskPolicy;
    if (src) {
      setTaskFreeOnly(src.freeOnlyMode);
      setTaskAllowSharing(src.allowDataSharingWithProvider);
      setTaskAnonymize(src.anonymizeParties);
      setTaskQualResult(src.lastQualificationResult ?? null);
    }
  }, [selectedTask, draftTaskPolicy?.id, activeTaskPolicy?.id]);

  const filteredCatalogModels = useMemo(() => {
    const list = catalogSnapshot?.models ?? [];
    const q = catalogSearch.trim().toLowerCase();
    return list
      .filter((m) => {
        if (freeOnlyFilter && !m.pricing.isFreeVerified && selectedProvider === "openrouter") {
          return false;
        }
        if (!q) return true;
        return (
          m.modelId.toLowerCase().includes(q) ||
          m.displayName.toLowerCase().includes(q) ||
          m.candidateTags.some((t) => t.toLowerCase().includes(q))
        );
      });
  }, [catalogSnapshot?.models, catalogSearch, freeOnlyFilter, selectedProvider]);

  async function syncCache() {
    await queryClient.invalidateQueries({ queryKey: ["ai_provider_settings"] });
    await refetch();
    onUpdated?.();
  }

  async function handleSaveAndActivate(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const saved = await saveAiProviderSettingsServerFn({
        data: {
          provider: selectedProvider,
          model: modelInput.trim() || selectedCatalog.defaultModel,
          displayLabel: selectedCatalog.nameAr,
          baseUrl: selectedProvider === "openai_compatible" ? baseUrlInput.trim() : null,
          apiKey: apiKeyInput.trim() || null,
          activate: true,
        },
      });
      setApiKeyInput("");
      setShowKey(false);
      await queryClient.setQueryData(["ai_provider_settings"], saved);
      onUpdated?.();
      toast.success(`تم حفظ وتفعيل ${selectedCatalog.nameAr} (${modelInput.trim() || selectedCatalog.defaultModel}) على الخادم`);
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر حفظ إعدادات مزود الذكاء الاصطناعي"));
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickSwitch(provider: AiProviderId) {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await switchActiveAiProviderServerFn({ data: { provider } });
      setSelectedProvider(provider);
      await queryClient.setQueryData(["ai_provider_settings"], updated);
      onUpdated?.();
      toast.success(`تم التبديل الفوري إلى ${AI_PROVIDER_MAP[provider].nameAr}`);
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر تبديل المزوّد"));
    } finally {
      setSaving(false);
    }
  }

  async function handleRefreshCatalog() {
    if (refreshingCatalog) return;
    setRefreshingCatalog(true);
    try {
      const res = await refreshProviderModelsServerFn({ data: { provider: selectedProvider } });
      await queryClient.setQueryData(["ai_model_catalog", selectedProvider], res);
      await refetchCatalog();
      if (res.fetchError && res.models.length > 0) {
        toast.warning(`تعذر التحديث الحي (${res.fetchError}) — تم عرض آخر قائمة ناجحة.`);
      } else if (res.fetchError) {
        toast.warning(res.fetchError);
      } else {
        toast.success(`تم تحديث كتالوج ${selectedCatalog.nameAr}: ${res.models.filter((m) => m.isAvailable).length} نموذج متاح`);
      }
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر تحديث قائمة النماذج"));
    } finally {
      setRefreshingCatalog(false);
    }
  }

  async function handleTestConnection() {
    if (testing) return;
    setTesting(true);
    try {
      const res = await checkAiProviderHealthServer({
        data: {
          provider: selectedProvider,
          ...(modelInput.trim() ? { model: modelInput.trim() } : {}),
        },
      });
      setTestResult(res);
      if (res.errorCategory === "ok") {
        toast.success(`اتصال ناجح مع ${selectedCatalog.nameAr} (${res.model ?? ""} · ${res.latencyMs}ms)`);
      } else {
        toast.warning(`نتيجة الفحص: ${res.errorCategory}`);
      }
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر فحص الاتصال"));
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveDraftAndQualify(activateAfter = false) {
    if (qualifyingTask) return;
    setQualifyingTask(true);
    try {
      const draft = await saveDraftTaskPolicyServerFn({
        data: {
          taskType: selectedTask,
          allowedProviders: [selectedProvider],
          primaryProvider: selectedProvider,
          primaryModelId: modelInput.trim() || selectedCatalog.defaultModel,
          fallbackProvider: selectedTask === "general_chat" ? "openrouter" : null,
          fallbackModelId: selectedTask === "general_chat" ? "openrouter/free" : null,
          freeOnlyMode: taskFreeOnly,
          allowDataSharingWithProvider: taskAllowSharing,
          anonymizeParties: taskAnonymize,
        },
      });

      const res = await qualifyTaskModelServerFn({
        data: {
          policyId: draft.id,
          taskType: selectedTask,
          provider: selectedProvider,
          modelId: modelInput.trim() || selectedCatalog.defaultModel,
          freeOnlyMode: taskFreeOnly,
          allowDataSharingWithProvider: taskAllowSharing,
        },
      });
      setTaskQualResult(res.qualification);

      if (activateAfter && res.qualification.qualified) {
        await activateQualifiedTaskPolicyServerFn({ data: { policyId: draft.id } });
        toast.success(`تم تأهيل وتفعيل ${selectedProvider}:${modelInput} لمهمة "${currentTaskMeta.titleAr}"`);
      } else if (res.qualification.qualified) {
        toast.success("نجح اختبار النموذج — يمكنك تفعيل المسودة المؤهلة الآن.");
      } else {
        toast.warning(res.qualification.message || "النموذج لم يستوفِ شروط التأهيل لهذه المهمة.");
      }
      await refetchPolicies();
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر تأهيل المهمة"));
    } finally {
      setQualifyingTask(false);
    }
  }

  async function handleRollbackTask() {
    try {
      const prev = await rollbackTaskPolicyServerFn({ data: { taskType: selectedTask } });
      await refetchPolicies();
      toast.success(`تمت استعادة الإصدار السابق v${prev.versionNo} (${prev.primaryProvider}: ${prev.primaryModelId})`);
    } catch (err: any) {
      toast.error(err?.message || "لا يوجد إصدار سابق محفوظ لاستعادته.");
    }
  }

  async function handleDeleteSavedKey(provider: AiProviderId) {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await deleteAiProviderKeyServerFn({ data: { provider } });
      await queryClient.setQueryData(["ai_provider_settings"], updated);
      await syncCache();
      toast.success(`تم مسح المفتاح المحفوظ لمزوّد ${AI_PROVIDER_MAP[provider].nameAr}`);
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر حذف المفتاح"));
    } finally {
      setSaving(false);
    }
  }

  function copyModelId(id: string) {
    try {
      void navigator.clipboard?.writeText(id);
      toast.success(`تم نسخ معرّف API: ${id}`);
    } catch {
      toast.info(id);
    }
  }

  async function handleSaveCustomModels(modelsToSave: string[], resetToDefault = false) {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await saveProviderModelsListServerFn({
        data: {
          provider: selectedProvider,
          models: modelsToSave,
          resetToDefault,
        },
      });
      await queryClient.setQueryData(["ai_provider_settings"], updated);
      const nextProf = updated.profiles.find((p) => p.provider === selectedProvider);
      const nextList = nextProf?.suggestedModels ?? selectedCatalog.suggestedModels;
      setDraftModelList(nextList);
      if (nextList.length > 0 && !nextList.includes(modelInput)) {
        setModelInput(nextList[0]!);
      }
      setEditingModels(false);
      onUpdated?.();
      toast.success(
        resetToDefault
          ? `تمت استعادة قائمة نماذج ${selectedCatalog.nameAr} الافتراضية`
          : `تم حفظ قائمة نماذج ${selectedCatalog.nameAr} بنجاح`,
      );
    } catch (err: any) {
      toast.error(redactSecretsFromText(err?.message || "تعذر حفظ قائمة النماذج"));
    } finally {
      setSaving(false);
    }
  }

  async function handlePinDiscoveredModel(modelId: string) {
    if (providerSuggestedModels.includes(modelId)) {
      setModelInput(modelId);
      return;
    }
    const next = [...providerSuggestedModels, modelId];
    await handleSaveCustomModels(next, false);
    setModelInput(modelId);
  }

  return (
    <div className="space-y-4">
      {/* Security Guarantee Notice */}
      <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
        <div className="space-y-0.5">
          <p className="font-semibold text-foreground">
            كتالوج نماذج حي وإدارة مفاتيح مستقلة على الخادم (Google Gemini · OpenRouter · OpenAI · Claude)
          </p>
          <p className="text-muted-foreground">
            لا تُحفظ مفاتيح الـ API في المتصفح أو <code>localStorage</code> أبداً؛ ولكل مزوّد مفتاح مستقل، مع التحقق من قدرات الإخراج المنظم والتسعير المجاني وتثبيت نموذج مختبر لكل دفعة مقارنة BOQ.
          </p>
        </div>
      </div>

      {/* Agent Cards Grid */}
      <div className={`grid gap-3 ${compact ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-5"}`}>
        {AI_PROVIDER_CATALOG.map((cat) => {
          const prof = snapshot?.profiles.find((p) => p.provider === cat.id);
          const isSelected = selectedProvider === cat.id;
          const isActive = prof?.isActive ?? snapshot?.activeProvider === cat.id;
          return (
            <div
              key={cat.id}
              onClick={() => setSelectedProvider(cat.id)}
              className={`cursor-pointer rounded-lg border p-3 transition-all ${isSelected
                ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                : "border-border/70 bg-card hover:border-primary/40"
                }`}
            >
              <div className="flex items-start justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Bot className={`h-4 w-4 shrink-0 ${isActive ? "text-primary" : "text-muted-foreground"}`} />
                  <span className="text-xs font-bold leading-tight">{cat.nameAr}</span>
                </div>
                {isActive ? (
                  <Badge className="bg-emerald-600 text-[9px] text-white shrink-0">نشط الآن</Badge>
                ) : (
                  <Badge variant="outline" className="text-[9px] shrink-0">{cat.badgeText}</Badge>
                )}
              </div>

              <div className="mt-2 space-y-1 text-[11px] text-muted-foreground">
                <div className="truncate font-mono text-[10px]" title={prof?.model || cat.defaultModel}>
                  {prof?.model || cat.defaultModel}
                </div>
                <div className="flex items-center gap-1">
                  <KeyRound className="h-3 w-3 shrink-0" />
                  {prof?.hasApiKey ? (
                    <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                      {prof.source === "env" ? `بيئة (${prof.keyHint ?? "مهيأ"})` : prof.keyHint ?? "محفوظ"}
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400">غير مهيأ</span>
                  )}
                </div>
              </div>

              {!isActive && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="mt-2.5 h-7 w-full text-[11px]"
                  disabled={saving || isLoading}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void handleQuickSwitch(cat.id);
                  }}
                >
                  تفعيل هذا الـ Agent
                </Button>
              )}
            </div>
          );
        })}
      </div>

      {/* Selected Provider Editor + Live Discovery */}
      <Card className="border-border/70">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-primary" />
                إعداد مفتاح ونموذج: {selectedCatalog.nameAr}
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                {selectedCatalog.docsHintAr}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              {activeProfile?.hasApiKey && (
                <Badge variant="outline" className="font-mono text-[10px]">
                  <CheckCircle2 className="ml-1 h-3 w-3 text-emerald-600" />
                  {activeProfile.keyHint || "مفتاح محفوظ"}
                </Badge>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-[11px] gap-1"
                disabled={refreshingCatalog}
                onClick={() => void handleRefreshCatalog()}
              >
                <RefreshCw className={`h-3 w-3 ${refreshingCatalog ? "animate-spin" : ""}`} />
                تحديث قائمة النماذج
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleSaveAndActivate} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ai-model-input" className="text-xs">معرّف النموذج (Model ID — قابل للتحرير اليدوي)</Label>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="ai-model-input"
                    dir="ltr"
                    className="font-mono text-xs"
                    value={modelInput}
                    onChange={(e) => setModelInput(e.target.value)}
                    placeholder={selectedCatalog.defaultModel}
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    title="نسخ معرّف النموذج"
                    onClick={() => copyModelId(modelInput)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
                {/\s/.test(modelInput.trim()) && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400">
                    تنبيه: المعرّف يحتوي على مسافات وهو اسم عرض تسويقي؛ واجهة API تتطلب معرّفاً بدون مسافات (مثل <code>gemini-2.5-flash</code>) — اضغط «تحديث قائمة النماذج» لجلب المعرّفات الرسمية لمفتاحك.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-1 pt-1">
                  {providerSuggestedModels.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setModelInput(m)}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${modelInput === m
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:bg-muted"
                        }`}
                    >
                      {m}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setDraftModelList(providerSuggestedModels);
                      setEditingModels((v) => !v);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-dashed border-primary/50 px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                    {editingModels ? "إغلاق التعديل" : "تعديل النماذج"}
                  </button>
                </div>

                {editingModels && (
                  <div className="mt-2 space-y-2 rounded-md border border-border/70 bg-muted/25 p-2.5 text-xs">
                    <div className="text-[11px] font-semibold">
                      تعديل قائمة نماذج {selectedCatalog.nameAr} (أضف أو عدّل أو احذف النماذج غير الصالحة)
                    </div>
                    <div className="space-y-1.5">
                      {draftModelList.map((m, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <Input
                            dir="ltr"
                            className="h-7 font-mono text-[11px]"
                            value={m}
                            onChange={(e) => {
                              const next = [...draftModelList];
                              next[idx] = e.target.value;
                              setDraftModelList(next);
                            }}
                          />
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-destructive"
                            title="حذف النموذج"
                            onClick={() => setDraftModelList((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Input
                        dir="ltr"
                        className="h-7 font-mono text-[11px]"
                        placeholder="مثال: gemini-3.8-flash"
                        value={newModelIdInput}
                        onChange={(e) => setNewModelIdInput(e.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="h-7 text-[11px]"
                        onClick={() => {
                          const clean = newModelIdInput.trim();
                          if (!clean) return;
                          if (!draftModelList.includes(clean)) {
                            setDraftModelList((prev) => [...prev, clean]);
                          }
                          setNewModelIdInput("");
                        }}
                      >
                        <Plus className="ml-1 h-3 w-3" />
                        إضافة
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-[11px]"
                        disabled={saving || draftModelList.every((x) => !x.trim())}
                        onClick={() => void handleSaveCustomModels(draftModelList, false)}
                      >
                        حفظ القائمة
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px]"
                        disabled={saving}
                        onClick={() => void handleSaveCustomModels([], true)}
                      >
                        استعادة الافتراضي
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ai-apikey-input" className="text-xs">
                  مفتاح API {activeProfile?.hasApiKey ? "(اتركه فارغاً للإبقاء على المفتاح المحفوظ)" : "(مطلوب للتفعيل الحي)"}
                </Label>
                <div className="relative flex items-center">
                  <Input
                    id="ai-apikey-input"
                    type={showKey ? "text" : "password"}
                    dir="ltr"
                    autoComplete="off"
                    className="pl-9 font-mono text-xs"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={selectedCatalog.apiKeyPlaceholder}
                  />
                  <button
                    type="button"
                    aria-label="إظهار أو إخفاء المفتاح"
                    className="absolute left-2.5 text-muted-foreground hover:text-foreground"
                    onClick={() => setShowKey((s) => !s)}
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            {selectedProvider === "openai_compatible" && (
              <div className="space-y-1.5">
                <Label htmlFor="ai-baseurl-input" className="text-xs">
                  نقطة النهاية (OpenAI-Compatible Chat Completions Endpoint)
                </Label>
                <Input
                  id="ai-baseurl-input"
                  dir="ltr"
                  className="font-mono text-xs"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder="https://api.deepseek.com/v1/chat/completions"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? (
                  <>
                    <RefreshCw className="ml-1.5 h-3.5 w-3.5 animate-spin" />
                    جاري الحفظ...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="ml-1.5 h-3.5 w-3.5" />
                    حفظ وتفعيل {selectedCatalog.nameAr}
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={testing}
                onClick={() => void handleTestConnection()}
              >
                <PlugZap className="ml-1.5 h-3.5 w-3.5" />
                {testing ? "جاري الاختبار..." : "اختبار الاتصال الآن"}
              </Button>
              {activeProfile?.source === "saved_profile" && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={saving}
                  onClick={() => void handleDeleteSavedKey(selectedProvider)}
                >
                  <Trash2 className="ml-1.5 h-3.5 w-3.5" />
                  مسح المفتاح المحفوظ
                </Button>
              )}
            </div>
          </form>

          {testResult && (
            <div className="space-y-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  المزوّد: <strong>{testResult.provider}</strong>
                  {testResult.model ? ` (${testResult.model})` : ""} · الحالة:{" "}
                  <strong className={testResult.errorCategory === "ok" ? "text-emerald-600" : "text-amber-600"}>
                    {testResult.errorCategory}
                  </strong>
                  {testResult.fallbackReason ? ` — ${testResult.fallbackReason}` : ""}
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {testResult.requestId} · {testResult.latencyMs}ms
                </span>
              </div>
              {testResult.errorCategory !== "ok" && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/40">
                  <span className="text-[10px] text-muted-foreground">البدائل المجازة المتاحة:</span>
                  {(catalogSnapshot?.models.filter((m) => m.isAvailable && m.modelId !== modelInput).slice(0, 3).map((m) => m.modelId) ??
                    providerSuggestedModels.filter((m) => m !== modelInput).slice(0, 3)
                  ).map((altId) => (
                    <button
                      key={altId}
                      type="button"
                      onClick={() => setModelInput(altId)}
                      className="rounded border border-primary/40 bg-primary/5 px-1.5 py-0.5 font-mono text-[10px] text-primary hover:bg-primary/15"
                    >
                      اعتماد {altId}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Discovered Model Catalog */}
          {(catalogSnapshot?.models?.length ?? 0) > 0 && (
            <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/15 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  كتالوج النماذج المكتشفة ({filteredCatalogModels.length})
                  {catalogSnapshot?.fetchedAt && (
                    <span className="text-[10px] font-normal text-muted-foreground">
                      · آخر جلب: {new Date(catalogSnapshot.fetchedAt).toLocaleString()}
                    </span>
                  )}
                  {catalogSnapshot?.staleFallback && (
                    <Badge variant="outline" className="text-[9px] text-amber-600">نسخة مخزّنة احتياطياً</Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {selectedProvider === "openrouter" && (
                    <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <Switch checked={freeOnlyFilter} onCheckedChange={setFreeOnlyFilter} />
                      مجاني فقط (0$)
                    </label>
                  )}
                  <div className="relative w-48">
                    <Search className="absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      className="h-7 pr-7 text-[11px]"
                      placeholder="بحث بالمعرّف أو الاسم..."
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                {filteredCatalogModels.map((entry: DiscoveredAiModelEntry) => (
                  <div
                    key={entry.modelId}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-[11px] ${!entry.isAvailable
                      ? "border-destructive/30 bg-destructive/5 opacity-70"
                      : modelInput === entry.modelId
                        ? "border-primary/50 bg-primary/5"
                        : "border-border/60 bg-background"
                      }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => copyModelId(entry.modelId)}
                          className="font-mono text-[11px] font-semibold text-primary hover:underline flex items-center gap-1"
                          title="نسخ معرّف API"
                        >
                          {entry.modelId}
                          <Copy className="h-2.5 w-2.5" />
                        </button>
                        <span className="text-muted-foreground">— {entry.displayName}</span>
                        {entry.candidateTags.map((tag) => (
                          <Badge key={tag} variant="secondary" className="text-[9px]">{tag}</Badge>
                        ))}
                        {entry.capabilities.structuredJson && (
                          <Badge variant="outline" className="text-[9px] text-emerald-600 border-emerald-500/40">JSON</Badge>
                        )}
                        {entry.capabilities.vision && (
                          <Badge variant="outline" className="text-[9px]">Vision</Badge>
                        )}
                        {entry.pricing.isFreeVerified && (
                          <Badge className="bg-emerald-600/90 text-[9px] text-white">مجاني مؤكد</Badge>
                        )}
                        {!entry.isAvailable && (
                          <Badge variant="destructive" className="text-[9px]">غير متاح للجديد</Badge>
                        )}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {entry.pricing.freeBasis}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-[10px]"
                        disabled={!entry.isAvailable || saving}
                        onClick={() => void handlePinDiscoveredModel(entry.modelId)}
                        title="إضافة هذا النموذج إلى الأزرار السريعة"
                      >
                        + للقائمة
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={modelInput === entry.modelId ? "default" : "outline"}
                        className="h-6 px-2 text-[10px]"
                        disabled={!entry.isAvailable}
                        onClick={() => setModelInput(entry.modelId)}
                      >
                        {modelInput === entry.modelId ? "مختار" : "اختيار"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Per-Task Routing Policy & Model Qualification */}
      <Card className="border-border/70">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-primary" />
                سياسة المهمة واختبار وتأهيل النموذج
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                اختبر النموذج على مثال اصطناعي قبل اعتماده، مع الفصل بين صلاحية الاتصال ودعم المهمة وتوفر الحصة، وإمكانية استعادة الإصدار السابق.
              </CardDescription>
            </div>
            {activeTaskPolicy && (
              <Badge variant="outline" className="font-mono text-[10px]">
                المفعّل (v{activeTaskPolicy.versionNo}): {activeTaskPolicy.primaryProvider} / {activeTaskPolicy.primaryModelId}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {AI_TASK_CATALOG.map((task) => {
              const pol = policiesState?.activeByTask?.[task.id];
              const isSel = selectedTask === task.id;
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setSelectedTask(task.id)}
                  className={`rounded-lg border p-2.5 text-right transition-colors ${isSel ? "border-primary bg-primary/5" : "border-border/70 bg-card hover:border-primary/40"
                    }`}
                >
                  <div className="text-xs font-bold">{task.titleAr}</div>
                  <div className="mt-1 text-[10px] text-muted-foreground line-clamp-2">
                    {task.descriptionAr}
                  </div>
                  {pol && (
                    <div className="mt-1.5 truncate font-mono text-[9px] text-primary">
                      {pol.primaryProvider}: {pol.primaryModelId}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {!currentTaskMeta.usesDeterministicEngine ? (
            <div className="space-y-3 rounded-lg border border-border/60 bg-muted/15 p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                <label className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background px-2.5 py-2 cursor-pointer">
                  <span>وضع «مجاني فقط»</span>
                  <Switch checked={taskFreeOnly} onCheckedChange={setTaskFreeOnly} />
                </label>
                <label className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background px-2.5 py-2 cursor-pointer">
                  <span>السماح بمشاركة البيانات للمزود</span>
                  <Switch checked={taskAllowSharing} onCheckedChange={setTaskAllowSharing} />
                </label>
                <label className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background px-2.5 py-2 cursor-pointer">
                  <span>إخفاء اسم المالك والمورد</span>
                  <Switch checked={taskAnonymize} onCheckedChange={setTaskAnonymize} />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={qualifyingTask}
                  onClick={() => void handleSaveDraftAndQualify(false)}
                >
                  <FlaskConical className="ml-1.5 h-3.5 w-3.5" />
                  {qualifyingTask ? "جاري الاختبار..." : "اختبار النموذج على المهمة (حفظ مسودة)"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={qualifyingTask}
                  onClick={() => void handleSaveDraftAndQualify(true)}
                >
                  <CheckCircle2 className="ml-1.5 h-3.5 w-3.5" />
                  تأهيل وتفعيل لهذا الغرض
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleRollbackTask()}
                >
                  <RotateCcw className="ml-1.5 h-3.5 w-3.5" />
                  استعادة الإصدار السابق
                </Button>
                {selectedTask === "boq_matching" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const res = runBoqModelBenchmarkSuite();
                      setBenchmarkSummary(res);
                      toast.success(`اكتمل القياس المرجعي: ${res.passedCases}/${res.totalCases} (${res.accuracyPct}%)`);
                    }}
                  >
                    تشغيل اختبار العينة المرجعية (6 حالات)
                  </Button>
                )}
              </div>

              {benchmarkSummary && selectedTask === "boq_matching" && (
                <div className="space-y-1.5 rounded border border-emerald-500/30 bg-emerald-500/5 p-2.5 text-[11px]">
                  <div className="font-semibold flex flex-wrap items-center justify-between gap-2">
                    <span>
                      نتيجة القياس المرجعي: التطابق {benchmarkSummary.accuracyPct}% ({benchmarkSummary.passedCases}/{benchmarkSummary.totalCases}) · المفقود: {benchmarkSummary.missedCasesCount}
                    </span>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {benchmarkSummary.latencyMs}ms · {benchmarkSummary.requestsPer100Items} طلب / 100 بند
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {benchmarkSummary.caseResults.map((cr) => (
                      <div key={cr.caseName} className="flex items-center justify-between rounded bg-background/80 px-2 py-1 text-[10px]">
                        <span>{cr.caseName}</span>
                        <Badge variant={cr.passed ? "default" : "destructive"} className="text-[9px]">
                          {cr.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {taskQualResult && (
                <div className="space-y-2 rounded border border-border/60 bg-background p-2.5 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={taskQualResult.connectionOk ? "default" : "destructive"} className="text-[10px]">
                      صلاحية الاتصال: {taskQualResult.connectionOk ? "ناجحة" : "غير مؤكدة"}
                    </Badge>
                    <Badge variant={taskQualResult.taskSupported ? "default" : "destructive"} className="text-[10px]">
                      دعم المهمة: {taskQualResult.taskSupported ? "مؤهل" : "غير متوافق"}
                    </Badge>
                    <Badge variant={taskQualResult.quotaAvailable ? "default" : "destructive"} className="text-[10px]">
                      توفر الحصة: {taskQualResult.quotaAvailable ? "متوفرة" : "محدودة (429)"}
                    </Badge>
                    <span className="font-mono text-[10px] text-muted-foreground mr-auto">
                      {taskQualResult.requestId} · {taskQualResult.latencyMs}ms
                    </span>
                  </div>
                  {taskQualResult.message && (
                    <div className="text-muted-foreground">{taskQualResult.message}</div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs">
              مهمة <strong>«التسعير والتطبيق»</strong> مسندة تلقائياً إلى محرك التكلفة والمعاينة والاستدعاء في تقديري (`computeDirectUnitCost` + `computePricingPhase2`) ولا يُسمح فيها بتوليد الأسعار من نماذج اللغة.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
