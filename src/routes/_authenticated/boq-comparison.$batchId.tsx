import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  FileSearch,
  Layers,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { ComparisonDraftEditor } from "@/components/price-analysis/comparison-draft-editor";
import { toast } from "sonner";
import { estimationClient } from "@/lib/estimation-client";
import { useActiveProjectId } from "@/lib/active-project";
import { useLanguage } from "@/lib/i18n";
import { fmtNumber, fmtSAR } from "@/lib/format";
import { extractBoqEngineeringProfile, type EngineeringElementType } from "@/lib/boq-matching-engine";
import {
  applyApprovedComparisonBatch,
  bulkApproveSelectedComparisonItems,
  loadBoqComparisonBatch,
  loadComparisonDraftMarkup,
  rollbackComparisonBatch,
  runChunkedBoqComparisonMatching,
  searchAuthorizedTemplatesForItem,
  switchComparisonItemAlternative,
  updateComparisonItemDecision,
  type BoqComparisonReviewDecision,
  type ComparisonItemRecord,
} from "@/lib/boq-comparison-service";
import { matchBoqChunkServerFn } from "@/lib/ai-estimation-fn";
import { isSupportedAiProvider } from "@/lib/ai-provider-catalog";
import { inspectSupplierQuotesTool } from "@/lib/ai-chat-tools";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/boq-comparison/$batchId")({
  validateSearch: (search: Record<string, unknown>): { draft?: string; importFile?: boolean } => ({
    ...(typeof search["draft"] === "string" ? { draft: search["draft"] } : {}),
    ...(search["importFile"] === "yes" || search["importFile"] === true ? { importFile: true } : {}),
  }),
  head: () => ({
    meta: [
      { title: "مراجعة نتائج المقارنة — تقديري | BOQ Comparison Review" },
      { name: "description", content: "مراجعة واعتماد قرارات مطابقة بنود المقايسة قبل تطبيق مسودات التحليل." },
    ],
  }),
  component: BoqComparisonReviewPage,
});

function decisionBadge(decision: BoqComparisonReviewDecision, isEn: boolean) {
  if (decision === "approved") {
    return <Badge className="bg-emerald-600 text-[10px] text-white">{isEn ? "Approved" : "تمت الموافقة"}</Badge>;
  }
  if (decision === "rejected") {
    return <Badge variant="destructive" className="text-[10px]">{isEn ? "Rejected" : "مرفوض"}</Badge>;
  }
  if (decision === "deferred") {
    return <Badge variant="secondary" className="text-[10px]">{isEn ? "Deferred" : "مؤجّل"}</Badge>;
  }
  return <Badge variant="outline" className="border-amber-500/50 text-amber-600 text-[10px]">{isEn ? "Pending Decision" : "بانتظار قرارك"}</Badge>;
}

function BoqComparisonReviewPage() {
  const { batchId } = Route.useParams();
  const { draft, importFile } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { language } = useLanguage();
  const isEn = language === "en";
  const activeProjectId = useActiveProjectId();

  const [search, setSearch] = useState("");
  const [sectionFilter, setSectionFilter] = useState("all");
  const [unitFilter, setUnitFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const restoredBatch = useRef<string | null>(null);
  const savedScroll = useRef(0);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [runningAiChunks, setRunningAiChunks] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const classificationReasonRef = useRef<HTMLInputElement>(null);
  const [savingClassification, setSavingClassification] = useState(false);
  const [libraryPage, setLibraryPage] = useState(1);
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [breakdownDrawerItem, setBreakdownDrawerItem] = useState<ComparisonItemRecord | null>(null);
  const [lastApplySummary, setLastApplySummary] = useState<{
    appliedCount: number;
    skippedIdempotentCount: number;
    staleReturnedCount: number;
    blockedConflictOrMissingCount: number;
  } | null>(null);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(`boq-comparison-view:${batchId}`);
      if (saved) {
        const view = JSON.parse(saved);
        setSearch(typeof view.search === "string" ? view.search : "");
        setSectionFilter(typeof view.section === "string" ? view.section : "all");
        setUnitFilter(typeof view.unit === "string" ? view.unit : "all");
        setStatusFilter(typeof view.status === "string" ? view.status : "all");
        setConflictsOnly(view.conflicts === true);
        setActiveItemId(typeof view.item === "string" ? view.item : null);
        savedScroll.current = typeof view.scroll === "number" ? view.scroll : 0;
      }
    } catch {
      savedScroll.current = 0;
    }
    restoredBatch.current = batchId;
  }, [batchId]);

  const { data: accessibleProjects = [] } = useQuery({
    queryKey: ["accessible_projects_scope"],
    queryFn: async () => {
      const { data } = await estimationClient.from("projects").select("id, indirect_pct, overhead_pct, overhead_percent, risk_pct, risk_percent, profit_pct, profit_percent");
      return (data as any[]) ?? [];
    },
  });

  const {
    data: summary,
    isLoading,
    error: loadError,
    refetch,
  } = useQuery({
    queryKey: ["boq_comparison_batch", batchId],
    queryFn: async () => {
      const allowedIds = accessibleProjects.map((p: any) => p.id);
      return loadBoqComparisonBatch(batchId, allowedIds.length > 0 ? { allowedProjectIds: allowedIds } : undefined);
    },
    enabled: accessibleProjects.length >= 0,
  });

  useEffect(() => {
    if (restoredBatch.current !== batchId || !summary) return;
    if (listRef.current) listRef.current.scrollTop = savedScroll.current;
  }, [batchId, summary]);

  useEffect(() => {
    if (restoredBatch.current !== batchId || !summary) return;
    try {
      sessionStorage.setItem(`boq-comparison-view:${batchId}`, JSON.stringify({
        search, section: sectionFilter, unit: unitFilter, status: statusFilter,
        conflicts: conflictsOnly, item: activeItemId, scroll: savedScroll.current,
      }));
    } catch {
      // The comparison remains usable when browser storage is unavailable.
    }
  }, [batchId, summary, search, sectionFilter, unitFilter, statusFilter, conflictsOnly, activeItemId]);

  const projectRow = useMemo(
    () => accessibleProjects.find((p: any) => p.id === summary?.batch.projectId),
    [accessibleProjects, summary?.batch.projectId],
  );

  const { data: projectQuotes = [] } = useQuery({
    queryKey: ["comparison_quotes", summary?.batch.projectId],
    enabled: !!summary?.batch.projectId,
    queryFn: async () => {
      const { data } = await estimationClient
        .from("supplier_quotes")
        .select("*")
        .eq("project_id", summary!.batch.projectId);
      return (data as any[]) ?? [];
    },
  });

  const { data: projectQuoteItems = [] } = useQuery({
    queryKey: ["comparison_quote_items", summary?.batch.projectId, projectQuotes.map((q: any) => q.id).join(",")],
    enabled: !!summary?.batch.projectId && projectQuotes.length > 0,
    queryFn: async () => {
      const qIds = new Set(projectQuotes.map((q: any) => q.id));
      const { data } = await estimationClient.from("supplier_quote_items").select("*");
      return ((data as any[]) ?? []).filter((it) => qIds.has(it.quote_id));
    },
  });

  const quoteOffers = useMemo(
    () => inspectSupplierQuotesTool({ quotes: projectQuotes, quoteItems: projectQuoteItems }),
    [projectQuotes, projectQuoteItems],
  );

  const draftItem = summary?.items.find((item) => item.id === draft && item.applyStatus !== "applied");
  const draftOwner = useQuery({
    queryKey: ["comparison_draft_owner", draftItem?.id],
    enabled: !!draftItem,
    staleTime: Infinity,
    queryFn: async () => {
      if (!draftItem) throw new Error("Draft unavailable");
      const { data, error } = await estimationClient.from("boq_items").select("updated_at,analysis_revision").eq("id", draftItem.boqItemId).eq("project_id", draftItem.projectId).single();
      if (error || !data) throw new Error(error?.message ?? "BOQ item unavailable");
      return { updatedAt: data.updated_at, revision: data.analysis_revision ?? 1, markups: await loadComparisonDraftMarkup(draftItem.boqItemId) };
    },
  });

  const sections = useMemo(() => {
    const s = new Set<string>();
    for (const item of summary?.items ?? []) {
      if (item.sectionName) s.add(item.sectionName);
    }
    return Array.from(s);
  }, [summary?.items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (summary?.items ?? []).filter((item) => {
      if (sectionFilter !== "all" && item.sectionName !== sectionFilter) return false;
      if (unitFilter !== "all" && item.ownerUnit !== unitFilter) return false;
      if (statusFilter === "stale_needs_re_review") {
        if (item.applyStatus !== "stale_needs_re_review") return false;
      } else if (statusFilter !== "all" && item.reviewDecision !== statusFilter) {
        return false;
      }
      if (conflictsOnly && !item.uomConflict && !item.scopeConflict) return false;
      if (!q) return true;
      return (
        item.itemNo.toLowerCase().includes(q) ||
        item.ownerDescription.toLowerCase().includes(q) ||
        (item.proposedCandidateTitle ?? "").toLowerCase().includes(q)
      );
    });
  }, [summary?.items, sectionFilter, unitFilter, statusFilter, conflictsOnly, search]);

  useEffect(() => {
    if (!summary?.items.length) return;
    if (!activeItemId || !summary.items.some((i) => i.id === activeItemId)) {
      const firstPending = summary.items.find((i) => i.reviewDecision === "pending_decision") ?? summary.items[0]!;
      setActiveItemId(firstPending.id);
    }
  }, [summary?.items, activeItemId]);

  const activeItem = useMemo(
    () => filteredItems.find((i) => i.id === activeItemId) ?? filteredItems[0] ?? null,
    [activeItemId, filteredItems],
  );

  const markups = useMemo(
    () => ({
      indirect_pct: Number(projectRow?.["indirect_pct"] ?? 1),
      overhead_pct: Number(projectRow?.["overhead_pct"] ?? projectRow?.["overhead_percent"] ?? 1),
      risk_pct: Number(projectRow?.["risk_pct"] ?? projectRow?.["risk_percent"] ?? 1),
      profit_pct: Number(projectRow?.["profit_pct"] ?? projectRow?.["profit_percent"] ?? 1),
      pricing_policy: "additive_v2" as const,
      round_up_rate: true,
    }),
    [projectRow],
  );

  async function resolveUid() {
    const { data } = await estimationClient.auth.getUser();
    return data.user?.id ?? "local-estimator";
  }

  async function handleDecision(item: ComparisonItemRecord, decision: BoqComparisonReviewDecision) {
    if (decision === "approved" && item.draft) return;
    try {
      const uid = await resolveUid();
      await updateComparisonItemDecision({
        itemId: item.id,
        batchId: item.batchId,
        decision,
        userId: uid,
      });
      await refetch();
      if (decision !== "pending_decision") {
        const nextPending = summary?.items.find(
          (i) => i.id !== item.id && i.reviewDecision === "pending_decision",
        );
        if (nextPending) setActiveItemId(nextPending.id);
      }
      toast.success(
        decision === "approved"
          ? isEn ? "Approved item" : "تم اعتماد النموذج للبند"
          : decision === "rejected"
            ? isEn ? "Rejected suggestion — remains available for manual pricing" : "تم رفض الاقتراح — يبقى متاحاً للتسعير اليدوي"
            : isEn ? "Deferred item" : "تم تأجيل البند",
      );
    } catch (err: any) {
      toast.error(err?.message || "تعذر حفظ القرار");
    }
  }

  async function handleToggleFlag(
    item: ComparisonItemRecord,
    patch: { replaceExistingAnalysis?: boolean; allowIncompletePricing?: boolean },
  ) {
    try {
      const uid = await resolveUid();
      await updateComparisonItemDecision({
        itemId: item.id,
        batchId: item.batchId,
        decision: item.reviewDecision,
        userId: uid,
        ...patch,
      });
      await refetch();
    } catch (err: any) {
      toast.error(err?.message || "تعذر تحديث الخيار");
    }
  }

  async function handleSelectAlternative(item: ComparisonItemRecord, candIdx: number) {
    const cand = item.alternatives[candIdx];
    if (!cand || item.draft) return;
    try {
      await switchComparisonItemAlternative({
        itemId: item.id,
        batchId: item.batchId,
        candidate: cand,
        ownerUnit: item.ownerUnit,
        ownerQuantity: item.ownerQuantity,
        markups,
        quoteOffers,
        existingAlternatives: item.alternatives,
      });
      await refetch();
      toast.success(isEn ? "Alternative selected & financial preview updated" : "تم اختيار البديل وإعادة حساب المعاينة المالية");
    } catch (err: any) {
      toast.error(err?.message || "تعذر تبديل البديل");
    }
  }

  async function handleBulkApproveChecked() {
    if (!summary || checkedIds.size === 0) return;
    const eligibleCount = summary.items.filter(
      (i) => checkedIds.has(i.id) && !i.uomConflict && !i.scopeConflict && i.matchStatus !== "NO_MATCH_FOUND",
    ).length;
    const excludedCount = checkedIds.size - eligibleCount;
    if (eligibleCount === 0) {
      toast.warning(isEn ? "All checked rows have open conflicts." : "جميع الصفوف المحددة تحتوي على تعارضات مفتوحة.");
      return;
    }
    const confirmed = window.confirm(
      isEn
        ? `Approve ${eligibleCount} selected non-conflicting rows? (${excludedCount} conflicting rows excluded)`
        : `تأكيد الموافقة الجماعية على ${eligibleCount} بنداً محدداً؟ (سيتم استثناء ${excludedCount} بنداً بتعارض مفتوح)`,
    );
    if (!confirmed) return;

    const uid = await resolveUid();
    const res = await bulkApproveSelectedComparisonItems({
      batchId: summary.batch.id,
      selectedItemIds: Array.from(checkedIds),
      userId: uid,
    });
    setCheckedIds(new Set());
    await refetch();
    toast.success(
      `تمت الموافقة على ${res.approvedCount} بنداً (واستثناء ${res.excludedConflictsCount} بتعارض مفتوح).`,
    );
  }

  async function handleConfirmApplyBatch() {
    if (!summary || applying) return;
    setApplying(true);
    try {
      const uid = await resolveUid();
      const res = await applyApprovedComparisonBatch({
        batchId: summary.batch.id,
        projectId: summary.batch.projectId,
        userId: uid,
        allowedProjectIds: accessibleProjects.map((p: any) => p.id),
        markups,
        latestQuoteOffers: quoteOffers,
      });
      setLastApplySummary(res);
      setApplyConfirmOpen(false);
      await refetch();
      await qc.invalidateQueries({ queryKey: ["boq_items"] });
      await qc.invalidateQueries({ queryKey: ["pa_items_project"] });
      if (res.staleReturnedCount > 0) {
        toast.warning(
          `تم تطبيق ${res.appliedCount} بنداً وإرجاع ${res.staleReturnedCount} بنداً للمراجعة بسبب تغير سعر المورد.`,
        );
      } else {
        toast.success(`تم تطبيق ${res.appliedCount} مسودة تحليل بنجاح.`);
      }
    } catch (err: any) {
      toast.error(err?.message || "تعذر تطبيق الدفعة");
    } finally {
      setApplying(false);
    }
  }

  async function handleRollbackBatch() {
    if (!summary || rollingBack) return;
    setRollingBack(true);
    try {
      const res = await rollbackComparisonBatch({
        batchId: summary.batch.id,
        projectId: summary.batch.projectId,
        allowedProjectIds: accessibleProjects.map((p: any) => p.id),
      });
      await refetch();
      await qc.invalidateQueries({ queryKey: ["boq_items"] });
      await qc.invalidateQueries({ queryKey: ["pa_items_project"] });
      toast.success(
        `تم التراجع عن ${res.revertedBoqItemsCount} بنداً (حُذف ${res.deletedRowsCount} مورد غير معدل وحُفظ ${res.preservedModifiedRowsCount} تعديلاً يدوياً للزملاء).`,
      );
    } catch (err: any) {
      toast.error(err?.message || "تعذر التراجع عن التطبيق");
    } finally {
      setRollingBack(false);
    }
  }

  async function handleRunAiChunks() {
    if (!summary || runningAiChunks) return;
    setRunningAiChunks(true);
    try {
      const pendingItems = summary.items.filter((i) => i.reviewDecision === "pending_decision");
      const res = await runChunkedBoqComparisonMatching({
        projectId: summary.batch.projectId,
        batchId: summary.batch.id,
        items: pendingItems,
        pinnedProvider: summary.batch.pinnedProvider,
        pinnedModelId: summary.batch.pinnedModelId,
        policyVersion: summary.batch.taskPolicyVersion,
        invoker: async (chunkArgs) => {
          const prov = isSupportedAiProvider(summary.batch.pinnedProvider)
            ? summary.batch.pinnedProvider
            : "gemini";
          return matchBoqChunkServerFn({
            data: {
              projectId: summary.batch.projectId,
              provider: prov,
              modelId: chunkArgs.modelId,
              systemPrompt: chunkArgs.systemPrompt,
              items: chunkArgs.items,
            },
          });
        },
      });
      await refetch();
      if (res.recoveryReasonAr) {
        toast.warning(res.recoveryReasonAr);
      } else {
        toast.success(
          `اكتملت مطابقة النموذج: ${res.processedCount} بنداً (إعادة استخدام الذاكرة: ${res.cacheReusedCount} · الطلبات: ${res.requestsUsed}).`,
        );
      }
    } catch (err: any) {
      toast.error(err?.message || "تعذر تشغيل المطابقة الدفعية بالنموذج");
    } finally {
      setRunningAiChunks(false);
    }
  }

  if (loadError) {
    return (
      <div className="p-6">
        <Card className="border-destructive/40 bg-destructive/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive text-base">
              <ShieldAlert className="h-5 w-5" />
              {isEn ? "Access Denied or Batch Not Found" : "تعذر فتح دفعة المقارنة"}
            </CardTitle>
            <CardDescription>{String((loadError as Error).message)}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link to="/boq">
              <Button variant="outline">{isEn ? "Back to BOQ" : "العودة إلى جدول الكميات"}</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (isLoading || !summary) {
    return (
      <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
        <RefreshCw className="h-4 w-4 animate-spin" />
        {isEn ? "Loading BOQ Comparison Review..." : "جاري تحميل نتائج المقارنة للمراجعة..."}
      </div>
    );
  }

  const approvedReadyForSummary = summary.items.filter((i) => i.reviewDecision === "approved" && i.applyStatus !== "applied");
  const replaceCount = approvedReadyForSummary.filter((i) => i.existingDirectUnitCost !== null && i.replaceExistingAnalysis).length;
  const addCount = approvedReadyForSummary.filter((i) => i.existingDirectUnitCost === null).length;
  const approvedImpactSar = approvedReadyForSummary.reduce((acc, i) => acc + Number(i.lineTotalSelling ?? 0), 0);

  if (draft && summary) {
    if (draftItem && draftOwner.data) {
      const baseline = draftItem.draft ? { updatedAt: draftItem.draft.boqUpdatedAt, revision: draftItem.draft.analysisRevision } : draftOwner.data;
      return <ComparisonDraftEditor key={draftItem.id} item={draftItem} baseline={baseline} markups={draftOwner.data.markups} isEn={isEn} startImport={!!importFile} />;
    }
    return <p className="p-5">{draftOwner.error?.message ?? (isEn ? "Draft unavailable or loading?" : "جاري تحميل المسودة أو أنها غير متاحة")}</p>;
  }

  return (
    <div className="space-y-4 p-6" dir={isEn ? "ltr" : "rtl"}>
      {/* Header & Navigation Back */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
              <FileSearch className="h-5 w-5 text-primary" />
              {isEn ? "BOQ Comparison Review" : "مراجعة نتائج المقارنة"}
            </h1>
            <Badge variant="outline" className="font-mono text-[10px]">
              <Bot className="ml-1 h-3 w-3 text-primary" />
              {summary.batch.pinnedProvider}: {summary.batch.pinnedModelId}
            </Badge>
            <Badge variant="secondary" className="text-[10px]">
              {summary.batch.requestsCompleted}/{summary.batch.requestsPlanned} {isEn ? "requests" : "طلبات"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {isEn
              ? "Every suggested template starts as Pending Decision until explicitly approved by the pricing engineer."
              : "كل اقتراح يبدأ بحالة «بانتظار قرارك» حتى عند التطابق التام، ولا يُعدّل أي تحليل قبل موافقتك الصريحة وتطبيق الدفعة."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void navigate({ to: "/boq" })}
          >
            {isEn ? <ArrowLeft className="mr-1.5 h-3.5 w-3.5" /> : <ArrowRight className="ml-1.5 h-3.5 w-3.5" />}
            {isEn ? "Back to BOQ (Restore Sheet & Scroll)" : "العودة إلى المقايسة (استعادة الموضع)"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={summary.counts.pending === 0}
            onClick={() => {
              const first = summary.items.find((i) => i.reviewDecision === "pending_decision");
              if (first) setActiveItemId(first.id);
            }}
          >
            {isEn ? "Next Pending" : "متابعة أول بند معلّق"}
          </Button>
          {isSupportedAiProvider(summary.batch.pinnedProvider) && summary.counts.pending > 0 && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={runningAiChunks}
              onClick={() => void handleRunAiChunks()}
            >
              <Sparkles className="ml-1.5 h-3.5 w-3.5" />
              {runningAiChunks
                ? "جاري مطابقة الدفعة..."
                : summary.batch.status === "paused_quota"
                  ? "استئناف المطابقة المتبقية"
                  : "تشغيل مطابقة النموذج على المعلّق"}
            </Button>
          )}
          {summary.counts.applied > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={rollingBack}
              onClick={() => void handleRollbackBatch()}
            >
              <RotateCcw className="ml-1.5 h-3.5 w-3.5" />
              {rollingBack ? "جاري التراجع..." : `تراجع عن التطبيق (${summary.counts.applied})`}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={summary.counts.approved === 0}
            onClick={() => setApplyConfirmOpen(true)}
          >
            <CheckCircle2 className="ml-1.5 h-3.5 w-3.5" />
            {isEn
              ? `Apply Approved Items (${summary.counts.approved})`
              : `تطبيق البنود الموافق عليها (${summary.counts.approved})`}
          </Button>
        </div>
      </div>

      {/* Summary KPI Bar */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6 text-xs">
        <div className="rounded-md border border-border bg-card p-2.5">
          <div className="text-muted-foreground">{isEn ? "Total" : "الإجمالي"}</div>
          <div className="text-base font-bold">{summary.counts.total}</div>
        </div>
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2.5">
          <div className="text-emerald-700 dark:text-emerald-400">{isEn ? "Approved" : "موافق عليها"}</div>
          <div className="text-base font-bold text-emerald-600">{summary.counts.approved}</div>
        </div>
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2.5">
          <div className="text-destructive">{isEn ? "Rejected" : "مرفوضة"}</div>
          <div className="text-base font-bold text-destructive">{summary.counts.rejected}</div>
        </div>
        <div className="rounded-md border border-border bg-muted/30 p-2.5">
          <div className="text-muted-foreground">{isEn ? "Deferred" : "مؤجلة"}</div>
          <div className="text-base font-bold">{summary.counts.deferred}</div>
        </div>
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5">
          <div className="text-amber-700 dark:text-amber-400">{isEn ? "Pending" : "بانتظار القرار"}</div>
          <div className="text-base font-bold text-amber-600">{summary.counts.pending}</div>
        </div>
        <div className="rounded-md border border-border bg-card p-2.5">
          <div className="text-muted-foreground">{isEn ? "Applied" : "مطبّقة فعلياً"}</div>
          <div className="text-base font-bold text-primary">{summary.counts.applied}</div>
        </div>
      </div>

      {lastApplySummary && (
        <div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
          <span>
            نتيجة التطبيق الأخير: طُبّق <strong>{lastApplySummary.appliedCount}</strong> · تخطي مكرر:{" "}
            <strong>{lastApplySummary.skippedIdempotentCount}</strong> · متغيّر عاد للمراجعة:{" "}
            <strong>{lastApplySummary.staleReturnedCount}</strong> · محجوب بتعارض/استبدال غير مؤكد:{" "}
            <strong>{lastApplySummary.blockedConflictOrMissingCount}</strong>
          </span>
          {activeProjectId && activeProjectId !== summary.batch.projectId && (
            <span className="text-amber-600 font-semibold">دفعة لمشروع آخر</span>
          )}
        </div>
      )}

      {/* Search, Section, Decision & Bulk Actions */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/20 p-2.5 text-xs">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pr-8 text-xs"
            placeholder={isEn ? "Search BOQ item or candidate..." : "بحث برقم البند أو الوصف أو النموذج..."}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="h-8 rounded border border-border bg-background px-2 text-xs"
          value={sectionFilter}
          onChange={(e) => setSectionFilter(e.target.value)}
        >
          <option value="all">{isEn ? "All Sections" : "جميع الأقسام"}</option>
          {sections.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select
          className="h-8 rounded border border-border bg-background px-2 text-xs"
          value={unitFilter}
          onChange={(e) => setUnitFilter(e.target.value)}
          aria-label={isEn ? "Unit of measurement" : "وحدة القياس"}
        >
          <option value="all">{isEn ? "All Units" : "جميع وحدات القياس"}</option>
          {Array.from(new Set((summary?.items ?? []).map((item) => item.ownerUnit).filter(Boolean))).sort().map((unit) => (
            <option key={unit} value={unit}>{unit}</option>
          ))}
        </select>
        <select
          className="h-8 rounded border border-border bg-background px-2 text-xs"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">{isEn ? "All Decisions" : "جميع الحالات"}</option>
          <option value="pending_decision">{isEn ? "Pending" : "بانتظار قرارك"}</option>
          <option value="approved">{isEn ? "Approved" : "موافق عليها"}</option>
          <option value="rejected">{isEn ? "Rejected" : "مرفوضة"}</option>
          <option value="deferred">{isEn ? "Deferred" : "مؤجلة"}</option>
          <option value="stale_needs_re_review">{isEn ? "Stale / Changed Price" : "متغيّر السعر"}</option>
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 text-[11px]"
          disabled={!filteredItems.some((item) => item.reviewDecision === "pending_decision")}
          onClick={() => {
            const currentIndex = filteredItems.findIndex((item) => item.id === activeItemId);
            const ordered = [...filteredItems.slice(currentIndex + 1), ...filteredItems.slice(0, currentIndex + 1)];
            const next = ordered.find((item) => item.reviewDecision === "pending_decision");
            if (next) setActiveItemId(next.id);
          }}
        >
          {isEn ? "Next pending item" : "التالي بحاجة إلى مراجعة"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={conflictsOnly ? "default" : "outline"}
          className="h-8 text-[11px]"
          onClick={() => setConflictsOnly((v) => !v)}
        >
          <AlertTriangle className="ml-1 h-3.5 w-3.5" />
          {isEn ? "Conflicts" : `التعارضات (${summary.counts.conflicts})`}
        </Button>
        {checkedIds.size > 0 && (
          <Button type="button" size="sm" className="h-8 text-[11px]" onClick={() => void handleBulkApproveChecked()}>
            <Check className="ml-1 h-3.5 w-3.5" />
            {isEn ? `Approve Selected (${checkedIds.size})` : `موافقة جماعية للمحدد (${checkedIds.size})`}
          </Button>
        )}
      </div>

      {/* Main Split View: Sheet-Order List + Side-by-Side Comparison */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Sheet-Order Item Queue */}
        <Card className="lg:col-span-5 border-border/70">
          <CardHeader className="py-3 px-4 border-b border-border/50">
            <CardTitle className="text-xs font-bold flex items-center justify-between">
              <span>{isEn ? "Owner BOQ Sheet Order" : "بنود المالك حسب ترتيب الورقة"} ({filteredItems.length})</span>
            </CardTitle>
          </CardHeader>
          <CardContent ref={listRef} onScroll={(event) => {
            savedScroll.current = event.currentTarget.scrollTop;
            try {
              const key = `boq-comparison-view:${batchId}`;
              const view = JSON.parse(sessionStorage.getItem(key) ?? "{}");
              sessionStorage.setItem(key, JSON.stringify({ ...view, scroll: savedScroll.current }));
            } catch {
              // Scrolling works even if browser storage is unavailable.
            }
          }} className="p-2 max-h-[600px] overflow-y-auto space-y-1.5">
            {filteredItems.map((item) => {
              const isSelected = activeItem?.id === item.id;
              const isChecked = checkedIds.has(item.id);
              return (
                <div
                  key={item.id}
                  onClick={() => setActiveItemId(item.id)}
                  className={`cursor-pointer rounded-md border p-2.5 text-xs transition-colors ${
                    isSelected ? "border-primary bg-primary/5" : "border-border/60 hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          setCheckedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(item.id);
                            else next.delete(item.id);
                            return next;
                          });
                        }}
                      />
                      <span className="font-mono font-bold text-primary">#{item.itemNo}</span>
                      {(item.uomConflict || item.scopeConflict) && (
                        <span title="تعارض وحدة أو مواصفة">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                        </span>
                      )}
                    </div>
                    {decisionBadge(item.reviewDecision, isEn)}
                  </div>
                  <div className="mt-1 line-clamp-2 text-[11px] font-medium">{item.ownerDescription}</div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
                    <span>
                      {fmtNumber(item.ownerQuantity)} {item.ownerUnit} · {item.matchStatus}
                    </span>
                    {item.applyStatus === "applied" && (
                      <span className="text-emerald-600 font-semibold">✓ {isEn ? "Applied" : "مطبّق"}</span>
                    )}
                    {item.applyStatus === "stale_needs_re_review" && (
                      <span className="text-amber-600 font-semibold">⚠ {isEn ? "Price Changed" : "تغيّر السعر"}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        {/* Side-by-Side Comparison & Decision Panel */}
        <div className="lg:col-span-7 space-y-4">
          {activeItem ? (
            <Card className="border-border/70">
              <CardHeader className="pb-3 border-b border-border/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm flex items-center gap-2">
                      <span>[{activeItem.itemNo}]</span>
                      {decisionBadge(activeItem.reviewDecision, isEn)}
                      <Badge variant="outline" className="text-[10px]">{activeItem.matchStatus}</Badge>
                    </CardTitle>
                    <CardDescription className="text-xs mt-1">{activeItem.sectionName}</CardDescription>
                  </div>
                  {activeItem.proposedCandidateCode && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] gap-1"
                      onClick={() => setBreakdownDrawerItem(activeItem)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {isEn ? "View Breakdown & Price Sources" : "فتح تحليل النموذج ومصدر السعر"}
                    </Button>
                  )}
                </div>
              </CardHeader>

              <CardContent className="space-y-4 pt-4 text-xs">
                {activeItem.applyError && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-300">
                    <strong>تنبيه الحداثة / المراجعة:</strong> {activeItem.applyError}
                  </div>
                )}

                {/* Side-by-Side Comparison Grid */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-border/60 bg-muted/20 p-3 space-y-1.5">
                    <div className="font-bold text-primary flex items-center gap-1.5">
                      <Layers className="h-3.5 w-3.5" />
                      {isEn ? "Owner BOQ Item" : "بند المالك الأصلي"}
                    </div>
                    <p className="font-medium leading-relaxed">{activeItem.ownerDescription}</p>
                    <div className="text-[11px] text-muted-foreground space-y-0.5 pt-1">
                      <div>الوحدة والكمية: <strong>{fmtNumber(activeItem.ownerQuantity)} {activeItem.ownerUnit}</strong></div>
                      <div>المواصفة المستخلصة: <strong>{activeItem.ownerSpec || "قياس قياسي"}</strong></div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-border/60 bg-muted/20 p-3 space-y-1.5">
                    <div className="font-bold text-emerald-600 dark:text-emerald-400">
                      {isEn ? "Proposed Template & Candidate" : "النموذج المقترح وإصداره"}
                    </div>
                    {(() => {
                      const activeCand =
                        activeItem.alternatives.find(
                          (a) => a.templateId === (activeItem.selectedCandidateId ?? activeItem.proposedCandidateId),
                        ) ?? activeItem.alternatives[0];
                      const structural = activeCand?.structuralVerdict;
                      const readiness = activeCand?.pricingReadiness;
                      const adaptations = activeCand?.adaptationActions ?? [];
                      return activeItem.proposedCandidateTitle || activeCand ? (
                        <>
                          <p className="font-medium">
                            {activeCand?.titleAr ?? activeItem.proposedCandidateTitle}{" "}
                            <span className="font-mono text-[10px] text-muted-foreground">
                              ({activeItem.selectedCandidateVersionId ?? activeItem.proposedCandidateVersionId ?? activeCand?.templateCode ?? activeItem.proposedCandidateCode})
                            </span>
                          </p>
                          {(structural || readiness) && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {structural && (
                                <Badge variant="outline" className="text-[10px]">
                                  حكم الهيكل:{" "}
                                  {structural === "compatible"
                                    ? "مطابق"
                                    : structural === "adaptable"
                                      ? "مطابق مع تعديل"
                                      : structural === "needs_clarification"
                                        ? "يحتاج توضيحاً"
                                        : "غير ملائم"}
                                </Badge>
                              )}
                              {readiness && (
                                <Badge variant="outline" className="text-[10px]">
                                  جاهزية السعر:{" "}
                                  {readiness === "ready_for_review"
                                    ? "جاهز للمراجعة"
                                    : readiness === "requires_resource_update"
                                      ? "يتطلب تحديث موارد"
                                      : readiness === "requires_measurement_basis"
                                        ? "يتطلب أساس قياس"
                                        : "يتطلب عرض سعر"}
                                </Badge>
                              )}
                            </div>
                          )}
                          {adaptations.length > 0 && (
                            <ul className="list-disc pr-4 text-[11px] text-sky-600 dark:text-sky-400 space-y-0.5">
                              {adaptations.map((step, i) => (
                                <li key={i}>{step}</li>
                              ))}
                            </ul>
                          )}
                          {activeItem.differencesAr.length > 0 && (
                            <ul className="list-disc pr-4 text-[11px] text-amber-600 dark:text-amber-400 space-y-0.5">
                              {activeItem.differencesAr.map((d, idx) => (
                                <li key={idx}>{d}</li>
                              ))}
                            </ul>
                          )}
                          {activeItem.evidenceIds.length > 0 && (
                            <div className="text-[10px] font-mono text-muted-foreground pt-1">
                              الأدلة: {activeItem.evidenceIds.join(" · ")}
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="text-muted-foreground">
                          {isEn ? "No matching template found — available for manual pricing." : "لا يوجد قالب مطابق — يظل متاحاً للتسعير اليدوي أو المقارنة اللاحقة."}
                        </p>
                      );
                    })()}
                  </div>
                </div>

                {/* Full Library Search + Alternative Candidate Switcher */}
                <div className="space-y-2 rounded-md border border-border/60 bg-muted/15 p-2.5">
                  {activeItem.alternatives.length > 1 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[11px]">الأقرب لهذا البند ({activeItem.alternatives.length}):</span>
                      <select
                        className="h-7 flex-1 rounded border border-border bg-background px-2 text-[11px]"
                        value={activeItem.alternatives.findIndex(
                          (a) => a.templateId === (activeItem.selectedCandidateId ?? activeItem.proposedCandidateId),
                        )}
                        onChange={(e) => void handleSelectAlternative(activeItem, Number(e.target.value))}
                      >
                        {activeItem.alternatives.map((alt, idx) => (
                          <option key={alt.templateId} value={idx}>
                            {alt.templateCode} — {alt.titleAr} ({alt.unit} · تطابق {Math.round(alt.matchScore)}%)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={libraryQuery}
                      onChange={(e) => {
                        setLibraryQuery(e.target.value);
                        setLibraryPage(1);
                      }}
                      placeholder={isEn ? "Search all permitted templates..." : "ابحث في جميع النماذج المتاحة لي (كود، وصف عربي/إنجليزي، CSI، وحدة)..."}
                      className="h-7 flex-1 text-[11px]"
                    />
                  </div>
                  {(() => {
                    const currentType = (activeItem.engineeringProfile ?? extractBoqEngineeringProfile({
                      descriptionAr: activeItem.ownerDescription,
                      parentDescription: activeItem.sectionName,
                      unit: activeItem.ownerUnit,
                    })).elementType;
                    const options = {
                      stairs: ["سلالم", "Stairs"], stairs_finish: ["تكسية درج", "Stair finishes"],
                      handrail: ["درابزين", "Handrail"], wood_door: ["باب خشبي", "Wood door"],
                      metal_door: ["باب معدني", "Metal door"], excavation: ["حفر", "Excavation"],
                      backfill: ["ردم", "Backfill"], masonry: ["مبانٍ", "Masonry"],
                      slab: ["بلاطة", "Slab"], finishing: ["تشطيبات", "Finishes"],
                    } as const;
                    return <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Input ref={classificationReasonRef} key={activeItem.id} placeholder={isEn ? "Reason for changing classification" : "سبب تغيير التصنيف"}
                        aria-label={isEn ? "Classification reason" : "سبب تغيير التصنيف"}
                        defaultValue={activeItem.classificationReason ?? ""} />
                      <select className="rounded border bg-background p-1"
                        aria-label={isEn ? "Classification for library search" : "تصنيف البند للبحث في المكتبة"}
                        disabled={savingClassification || activeItem.applyStatus === "applied"}
                        value={activeItem.classificationOverride ?? ""}
                        onChange={async (event) => {
                          const value = event.target.value;
                          const reason = classificationReasonRef.current?.value.trim();
                          if (!reason) {
                            toast.error(isEn ? "Enter the reason first" : "اكتب سبب تعديل التصنيف أولاً");
                            return;
                          }
                          setSavingClassification(true);
                          try {
                            const { data, error } = await estimationClient.from("boq_comparison_items")
                              .update({ classification_override: value || null, classification_reason: reason } as any)
                              .eq("id", activeItem.id).eq("batch_id", batchId)
                              .eq("updated_at", activeItem.updatedAt).neq("apply_status", "applied").select("id").single();
                            if (error || !data) throw new Error(error?.message ?? "Classification changed");
                            setLibraryPage(1);
                            await refetch();
                          } catch {
                            toast.error(isEn ? "Could not save classification. Refresh and retry." : "تعذّر حفظ التصنيف. حدّث الصفحة وحاول مجدداً.");
                          } finally {
                            setSavingClassification(false);
                          }
                        }}>
                        <option value="">{isEn ? "Detected" : "التصنيف المستنتج"} · {options[currentType as keyof typeof options]?.[isEn ? 1 : 0] ?? currentType}</option>
                        {Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label[isEn ? 1 : 0]}</option>)}
                      </select>
                    </div>;
                  })()}
                  {(libraryQuery.trim().length > 0 || activeItem.classificationOverride) && (() => {
                    const searchRes = searchAuthorizedTemplatesForItem({
                      ownerDescription: activeItem.ownerDescription,
                      ownerUnit: activeItem.ownerUnit,
                      sectionName: activeItem.sectionName,
                      query: libraryQuery,
                      elementOverride: activeItem.classificationOverride,
                      page: libraryPage,
                      pageSize: 6,
                    });
                    return (
                      <div className="space-y-1.5 pt-1">
                        <div className="text-[10px] text-muted-foreground flex items-center justify-between">
                          <span>النتائج المصرح بها: {searchRes.totalCount} (صفحة {searchRes.page} / {searchRes.totalPages})</span>
                          {searchRes.totalPages > 1 && (
                            <div className="flex gap-1">
                              <Button type="button" size="sm" variant="ghost" className="h-5 px-1.5 text-[10px]" disabled={libraryPage <= 1} onClick={() => setLibraryPage((p) => p - 1)}>السابق</Button>
                              <Button type="button" size="sm" variant="ghost" className="h-5 px-1.5 text-[10px]" disabled={libraryPage >= searchRes.totalPages} onClick={() => setLibraryPage((p) => p + 1)}>التالي</Button>
                            </div>
                          )}
                        </div>
                        <div className="grid grid-cols-1 gap-1">
                          {searchRes.items.map((cand) => (
                            <div key={cand.templateId} className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background px-2 py-1 text-[11px]">
                              <span className="truncate">
                                <span className="font-mono text-muted-foreground">{cand.templateCode}</span> — {cand.titleAr} ({cand.unit} · {cand.structuralVerdict === "adaptable" ? "مطابق مع تعديل" : cand.structuralVerdict === "compatible" ? "مطابق" : cand.structuralVerdict === "needs_clarification" ? "يحتاج توضيحاً" : "غير ملائم"})
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-6 px-2 text-[10px]"
                                disabled={Boolean(activeItem.draft)}
                                onClick={async () => {
                                  await switchComparisonItemAlternative({
                                    itemId: activeItem.id,
                                    batchId: activeItem.batchId,
                                    candidate: cand,
                                    ownerUnit: activeItem.ownerUnit,
                                    ownerQuantity: activeItem.ownerQuantity,
                                    markups,
                                    quoteOffers,
                                    existingAlternatives: activeItem.alternatives,
                                  });
                                  await refetch();
                                  toast.success("تم اعتماد البديل من المكتبة الكاملة وإعادة حساب المعاينة");
                                }}
                              >
                                اختيار
                              </Button>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Financial Impact & Existing Analysis Delta */}
                <div className="rounded-lg border border-border/60 p-3 space-y-2">
                  <div className="font-bold text-xs">الأثر المالي قبل القرار</div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded bg-muted/30 p-2">
                      <div className="text-[10px] text-muted-foreground">التكلفة المباشرة / وحدة</div>
                      <div className="font-bold mt-0.5">
                        {activeItem.directUnitCost !== null ? fmtSAR(activeItem.directUnitCost, language) : (
                          <span className="text-amber-600">سعر مطلوب</span>
                        )}
                      </div>
                    </div>
                    <div className="rounded bg-muted/30 p-2">
                      <div className="text-[10px] text-muted-foreground">الفئة المقترحة</div>
                      <div className="font-bold text-primary mt-0.5">
                        {activeItem.proposedUnitRate !== null ? fmtSAR(activeItem.proposedUnitRate, language) : "سعر مطلوب"}
                      </div>
                    </div>
                    <div className="rounded bg-muted/30 p-2">
                      <div className="text-[10px] text-muted-foreground">إجمالي قيمة البند</div>
                      <div className="font-bold mt-0.5">
                        {activeItem.lineTotalSelling !== null ? fmtSAR(activeItem.lineTotalSelling, language) : "سعر مطلوب"}
                      </div>
                    </div>
                  </div>

                  {activeItem.existingDirectUnitCost !== null && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/5 p-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span>
                          تحليل قائم حالي: مباشر <strong>{fmtSAR(activeItem.existingDirectUnitCost, language)}</strong> · فئة{" "}
                          <strong>{fmtSAR(activeItem.existingUnitRate ?? 0, language)}</strong>
                        </span>
                        {activeItem.proposedUnitRate !== null && activeItem.existingUnitRate !== null && (
                          <span className="font-bold">
                            الفرق: {(activeItem.proposedUnitRate - activeItem.existingUnitRate) >= 0 ? "+" : ""}
                            {fmtSAR(activeItem.proposedUnitRate - activeItem.existingUnitRate, language)}
                          </span>
                        )}
                      </div>
                      <label className="flex items-center gap-2 text-[11px] font-semibold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={activeItem.replaceExistingAnalysis}
                          onChange={(e) =>
                            void handleToggleFlag(activeItem, { replaceExistingAnalysis: e.target.checked })
                          }
                        />
                        أوافق صراحةً على استبدال التحليل القائم عند تطبيق الدفعة
                      </label>
                    </div>
                  )}

                  {activeItem.incompletePricing && (
                    <label className="flex items-center gap-2 rounded border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeItem.allowIncompletePricing}
                        onChange={(e) =>
                          void handleToggleFlag(activeItem, { allowIncompletePricing: e.target.checked })
                        }
                      />
                      بعض أسعار الموارد مفقودة («سعر مطلوب») — أنشئ مسودة تحليل بحالة «غير مكتمل التسعير» عند التطبيق
                    </label>
                  )}
                </div>

                {activeItem.applyStatus !== "applied" && (
                  <div className="flex flex-wrap gap-2">
                    <Button asChild variant="outline"><a href={"/boq-comparison/" + encodeURIComponent(batchId) + "?draft=" + encodeURIComponent(activeItem.id)} target="_blank" rel="noopener noreferrer">{activeItem.draft ? (isEn ? "Open saved draft" : "فتح المسودة المحفوظة") : (isEn ? "Accept with edits" : "قبول مع تعديل")}</a></Button>
                    <Button asChild variant="outline"><a href={"/boq-comparison/" + encodeURIComponent(batchId) + "?draft=" + encodeURIComponent(activeItem.id) + "&importFile=yes"} target="_blank" rel="noopener noreferrer">{isEn ? "Import PDF / image / Excel" : "استيراد PDF / صورة / Excel"}</a></Button>
                  </div>
                )}
                {/* Human Decision Buttons */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!activeItem.draft || activeItem.uomConflict || !activeItem.proposedCandidateId}
                    onClick={() => void handleDecision(activeItem, "approved")}
                  >
                    <Check className="ml-1.5 h-3.5 w-3.5" />
                    موافقة على هذا النموذج
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => void handleDecision(activeItem, "rejected")}
                  >
                    <X className="ml-1.5 h-3.5 w-3.5" />
                    رفض الاقتراح
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleDecision(activeItem, "deferred")}
                  >
                    <Clock className="ml-1.5 h-3.5 w-3.5" />
                    تأجيل
                  </Button>
                  {activeItem.uomConflict && (
                    <span className="text-[11px] text-amber-600 font-semibold">
                      يلزم اختيار بديل متوافق الوحدة قبل الموافقة.
                    </span>
                  )}
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card className="p-8 text-center text-xs text-muted-foreground">
              اختر بنداً من القائمة للمراجعة والمقارنة.
            </Card>
          )}
        </div>
      </div>

      {/* Inline Breakdown & Price Source Modal */}
      <Dialog open={!!breakdownDrawerItem} onOpenChange={(o) => !o && setBreakdownDrawerItem(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>تفكيك النموذج ومصادر الأسعار</DialogTitle>
            <DialogDescription>
              {breakdownDrawerItem?.proposedCandidateCode} — {breakdownDrawerItem?.proposedCandidateTitle}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs max-h-80 overflow-y-auto">
            {(breakdownDrawerItem?.priceSources ?? []).map((ps, idx) => (
              <div key={idx} className="flex items-center justify-between gap-2 rounded border border-border/60 p-2">
                <div>
                  <div className="font-semibold">{ps.resourceName}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {ps.supplierName
                      ? `عرض مورد: ${ps.supplierName}`
                      : ps.sourceKind === "missing"
                        ? "لا يوجد سعر مسجل"
                        : "قيمة افتراضية من القالب"}
                  </div>
                </div>
                <div className="font-bold">
                  {ps.unitPrice !== null ? fmtSAR(ps.unitPrice, language) : (
                    <Badge variant="outline" className="text-amber-600 border-amber-500/40">سعر مطلوب</Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Final Apply Confirmation Dialog */}
      <Dialog open={applyConfirmOpen} onOpenChange={setApplyConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>تأكيد تطبيق البنود الموافق عليها</DialogTitle>
            <DialogDescription>
              ملخص نهائي لمسودات التحليل التي سيطبّقها محرك تقديري:
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs rounded-md border border-border/60 bg-muted/20 p-3">
            <div>بنود جديدة ستُضاف مسودتها: <strong>{addCount}</strong></div>
            <div>بنود ستستبدل تحليلاً قائماً (بموافقتك الصريحة): <strong>{replaceCount}</strong></div>
            <div>إجمالي القيمة البيعية للبنود المطبّقة: <strong className="text-primary">{fmtSAR(approvedImpactSar, language)}</strong></div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setApplyConfirmOpen(false)}>
              إلغاء
            </Button>
            <Button type="button" disabled={applying} onClick={() => void handleConfirmApplyBatch()}>
              {applying ? "جاري التطبيق والتحقق من الأسعار..." : `تطبيق (${summary.counts.approved})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Audit Log of Applied & Stale Items */}
      {summary.items.some((i) => i.applyStatus !== "not_applied") && (
        <Card className="border-border/70">
          <CardHeader className="py-3 px-4 border-b border-border/50">
            <CardTitle className="text-xs font-bold">سجل التطبيق والمراجعة والتدقيق للدفعة</CardTitle>
          </CardHeader>
          <CardContent className="p-3 space-y-1.5 text-xs">
            {summary.items
              .filter((i) => i.applyStatus !== "not_applied")
              .map((i) => (
                <div key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/50 px-2.5 py-1.5">
                  <span>
                    <strong className="font-mono">[{i.itemNo}]</strong> {i.ownerDescription.slice(0, 70)}
                  </span>
                  <div className="flex items-center gap-2">
                    <Badge variant={i.applyStatus === "applied" ? "default" : "destructive"} className="text-[10px]">
                      {i.applyStatus === "applied" ? "مطبّق" : i.applyStatus === "stale_needs_re_review" ? "عاد للمراجعة (تغير السعر)" : "فشل"}
                    </Badge>
                    {i.appliedAt && (
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {new Date(i.appliedAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
