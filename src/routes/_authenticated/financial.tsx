import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import { estimationClient } from "@/lib/estimation-client";
import { useActiveProjectId, useActiveRevisionId, useActiveTenderId } from "@/lib/active-project";
import { scopeRowsByTenderAndRevision } from "@/lib/tender-pricing-scope";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { FormulaInput } from "@/components/formula/formula-components";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  ShieldCheck,
  Wallet,
  TrendingUp,
  Percent,
  Download,
  Printer,
  FolderPlus,
  Coins,
  Receipt,
  PieChart as PieIcon,
  Calculator,
  Lock,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";
import { fmtSAR, fmtNumber } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { computeProjectFinancials, type MarkupSettings, type ResourceCostInput } from "@/lib/estimation-calc";
import { auditPreliminariesOverlap } from "@/lib/csi-assemblies-engine";
import { useRegisterPageActions } from "@/lib/workspace-page-actions";
import {
  downloadVerifiedSubmissionArtifact,
  executeUnifiedTenderSubmission,
  getSubmittedTenderSnapshotsByProject,
  type SubmittedTenderSnapshot,
} from "@/lib/client-tender-service";
import { computeEstimateInputHash } from "@/lib/tender-assurance-engine";
import * as XLSX from "xlsx";
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip, Legend } from "recharts";

export const Route = createFileRoute("/_authenticated/financial")({
  head: () => ({
    meta: [
      { title: "المراجعة المالية — تقديري | Financial Review" },
      { name: "description", content: "مراجعة مالية شاملة للعطاء: التكاليف المباشرة وغير المباشرة، هوامش الربح والمخاطر، وضريبة القيمة المضافة 15%." },
    ],
  }),
  component: FinancialPage,
});

function FinancialPage() {
  const { t, language } = useLanguage();
  const projectId = useActiveProjectId();
  const activeTenderId = useActiveTenderId();
  const activeRevisionId = useActiveRevisionId();
  const qc = useQueryClient();
  const [vatRate, setVatRate] = useState<number>(15);
  const [isIssuing, setIsIssuing] = useState(false);
  const [snapshotTick, setSnapshotTick] = useState(0);

  useRegisterPageActions({
    pageKey: "financial",
    hasEditableState: false,
    queryKeys: [
      ["project_financial", projectId],
      ["financial_boq", projectId, activeTenderId, activeRevisionId],
      ["financial_pa_items", projectId, activeTenderId, activeRevisionId],
      ["financial_markups", projectId, activeTenderId, activeRevisionId],
    ],
  });

  const handleIssueTender = async () => {
    if (!financials.canIssueTender) {
      toast.error("لا يمكن إصدار العرض لوجود بنود غير مسعرة في المقايسة");
      return;
    }
    setIsIssuing(true);
    try {
      const { data: userData } = await estimationClient.auth.getUser();
      const userId = userData.user?.id || "local-approver";
      const { data: tendersList } = await estimationClient
        .from("tenders")
        .select("id")
        .eq("project_id", projectId!);
      const targetTenderId = activeTenderId || tendersList?.[0]?.id || projectId!;

      const inputHash = computeEstimateInputHash({
        tenderId: targetTenderId,
        boqItems: boqItems as any[],
        holds: [],
      });

      const { snapshot, staging } = await executeUnifiedTenderSubmission({
        tenderId: targetTenderId,
        projectId: projectId!,
        companyId: (project as any)?.company_id ?? null,
        companyName: (project as any)?.company_name ?? null,
        clientName: project?.client_name ?? null,
        actorId: userId,
        actorRole: "approver",
        vatRate,
        readinessInputHash: inputHash,
        readinessOverallState: "READY",
        boqItems: boqItems as any,
        paItemsByBoqId: paItemsByItemId as any,
        markupsByBoqId: markupsMap,
      });

      await estimationClient
        .from("projects")
        .update({
          status: "submitted_to_client",
          estimated_value: snapshot.netSellingPrice,
          budget: snapshot.totalDirectCost,
        })
        .eq("id", projectId!);

      toast.success(
        `تم اعتماد وإصدار العرض المالي (تقدير v${snapshot.estimateVersionNo ?? 1}) مع بصمة SHA-256 (${staging.exportSha256.slice(0, 12)})!`,
      );
      setSnapshotTick((n) => n + 1);
      await qc.invalidateQueries({ queryKey: ["project_financial", projectId] });
      await qc.invalidateQueries({ queryKey: ["tenders"] });
    } catch (e: any) {
      toast.error(e.message || "حدث خطأ أثناء اعتماد العرض");
    } finally {
      setIsIssuing(false);
    }
  };

  const { data: project } = useQuery({
    queryKey: ["project_financial", projectId],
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
    queryKey: ["financial_boq", projectId, activeTenderId, activeRevisionId],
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
    queryKey: ["financial_pa_items", projectId, activeTenderId, activeRevisionId],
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

  const { data: allMarkups = [] } = useQuery({
    queryKey: ["financial_markups", projectId, activeTenderId, activeRevisionId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_markup")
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
  const markups = useMemo(
    () => scopeRowsByTenderAndRevision(allMarkups as any[], activeTenderId, activeRevisionId),
    [allMarkups, activeTenderId, activeRevisionId],
  );

  const markupsMap = useMemo(() => {
    const map = new Map<string, MarkupSettings>();
    for (const m of markups) {
      if (m.boq_item_id) {
        map.set(m.boq_item_id, {
          indirect_pct: Number(m.indirect_pct ?? 0),
          overhead_pct: Number(m.overhead_pct ?? 0),
          risk_pct: Number(m.risk_pct ?? 0),
          profit_pct: Number(m.profit_pct ?? 0),
          pricing_policy: ((m as any).pricing_policy as "additive_v2" | "cascaded_v1") ?? "additive_v2",
          round_up_rate: (m as any).round_up_rate ?? true,
        });
      }
    }
    return map;
  }, [markups]);

  const paItemsByItemId = useMemo(() => {
    const map = new Map<string, ResourceCostInput[]>();
    for (const item of paItems as any[]) {
      if (!item.boq_item_id) continue;
      const list = map.get(item.boq_item_id) ?? [];
      list.push(item);
      map.set(item.boq_item_id, list);
    }
    return map;
  }, [paItems]);

  // Unified calculation using central estimation engine (weighted per-item totals, preserving zero/negative profit)
  const financials = useMemo(() => {
    const summary = computeProjectFinancials({
      boqItems: boqItems as any,
      paItemsByItemId,
      markupsByItemId: markupsMap,
      defaultMarkup: { pricing_policy: "additive_v2", round_up_rate: true },
      vatRate,
    });

    const totalDirect = summary.totalDirectCost;
    const avgIndirectPct = totalDirect > 0 ? (summary.indirectTotal / totalDirect) * 100 : 0;
    const avgOverheadPct = totalDirect > 0 ? (summary.overheadTotal / totalDirect) * 100 : 0;
    const avgRiskPct = totalDirect > 0 ? (summary.riskTotal / totalDirect) * 100 : 0;
    const avgProfitPct = totalDirect > 0 ? (summary.profitTotal / totalDirect) * 100 : 0;
    const actualProfitAmount =
      summary.netSellingPrice -
      (summary.totalDirectCost + summary.indirectTotal + summary.overheadTotal + summary.riskTotal);

    return {
      materialCost: summary.materialTotal,
      laborCost: summary.laborTotal,
      equipmentCost: summary.equipmentTotal,
      subcontractorCost: summary.subcontractorTotal,
      totalDirect,
      avgIndirectPct,
      avgOverheadPct,
      avgRiskPct,
      avgProfitPct,
      indirectAmount: summary.indirectTotal,
      overheadAmount: summary.overheadTotal,
      riskAmount: summary.riskTotal,
      profitAmount: actualProfitAmount,
      roundingDifference: summary.totalRoundingDifference,
      manualAdjustment: summary.totalManualAdjustment,
      netSellingPrice: summary.netSellingPrice,
      vatAmount: summary.vatAmount,
      grandTotalWithVat: summary.grandTotalWithVat,
      totalMarkupPercentage: summary.totalMarkupPercentage,
      totalMarkupAmount: summary.totalMarkupAmount,
      totalItemsCount: summary.totalItemsCount,
      pricedItemsCount: summary.pricedItemsCount,
      unpricedItemsCount: summary.unpricedItemsCount,
      missingPriceItems: summary.missingPriceItems,
      canIssueTender: summary.canIssueTender,
    };
  }, [boqItems, paItemsByItemId, markupsMap, vatRate]);

  const costDistribution = [
    { name: t("pa.materials", "المواد"), value: financials.materialCost || 1, color: "#10b981" },
    { name: t("pa.labour", "العمالة"), value: financials.laborCost || 1, color: "#3b82f6" },
    { name: t("pa.equipment", "المعدات"), value: financials.equipmentCost || 1, color: "#f59e0b" },
    { name: t("pa.subcontractor", "مقاول باطن"), value: financials.subcontractorCost || 1, color: "#8b5cf6" },
  ];

  const prelimAudit = useMemo(
    () =>
      auditPreliminariesOverlap({
        boqItems: (boqItems as any[]).map((b) => ({
          id: b.id,
          item_no: b.item_no,
          description_ar: b.description_ar,
          quantity: Number(b.quantity ?? 0),
          is_group: b.is_group,
          csi_division: b.sheet_name ?? b.item_no ?? null,
          pricing_status: b.pricing_status ?? null,
          material_cost: Number(b.material_cost ?? 0),
          labor_cost: Number(b.labor_cost ?? 0),
          equipment_cost: Number(b.equipment_cost ?? 0),
          subcontractor_cost: Number(b.subcontractor_cost ?? 0),
          selling_unit_rate: Number(b.manual_unit_price ?? 0),
        })),
        markupsByBoqId: markupsMap,
      }),
    [boqItems, markupsMap],
  );

  const submittedSnapshots = useMemo(() => {
    void snapshotTick;
    if (!projectId) return [] as SubmittedTenderSnapshot[];
    return getSubmittedTenderSnapshotsByProject(projectId);
  }, [projectId, snapshotTick]);

  const exportFrozenSnapshot = (snap: SubmittedTenderSnapshot) => {
    const aoa: (string | number)[][] = [
      ["نسخة عطاء مقدمة ثابتة (Immutable Submission)", `v${snap.versionNo}`, snap.submittedAt.slice(0, 10)],
      ["العميل", snap.clientName ?? "—", "العملة", snap.currency],
      [],
      ["رقم البند", "الوصف", "الوحدة", "الكمية", "المباشر/وحدة", "الخام/وحدة", "فئة البيع المعتمدة", "الإجمالي"],
      ...snap.items.map((it) => [
        it.itemNo,
        it.descriptionAr,
        it.unit ?? "",
        it.quantity,
        it.directUnitCost,
        it.rawUnitSellingPrice,
        it.approvedUnitRate,
        it.lineSellingPrice,
      ]),
      [],
      ["صافي قيمة العطاء قبل الضريبة", "", "", "", "", "", "", snap.netSellingPrice],
      [`ضريبة القيمة المضافة (${snap.vatRate}%)`, "", "", "", "", "", "", snap.vatAmount],
      ["الإجمالي النهائي شامل الضريبة", "", "", "", "", "", "", snap.grandTotalWithVat],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Submission_v${snap.versionNo}`);
    XLSX.writeFile(wb, `TenderSubmission_v${snap.versionNo}.xlsx`);
  };

  if (!projectId) {
    return (
      <div className="p-6">
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
          <FolderPlus className="mx-auto h-10 w-10 text-muted-foreground opacity-50" />
          <h2 className="mt-3 text-lg font-semibold">{t("nav.selectProject", "اختر مشروعاً للبدء")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("pa.selectProjectDesc", "المراجعة المالية تعتمد على بيانات وبنود المشروع المختار.")}
          </p>
          <Link to="/projects" className="mt-4 inline-block">
            <Button>{t("boq.goToProjects", "الذهاب للمشاريع")}</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">
              {t("nav.financial", "المراجعة المالية للعطاء")}
            </h1>
            <Badge variant="outline" className="text-xs bg-primary/10 text-primary border-primary/30">
              {project?.name ?? "—"}
            </Badge>
            {financials.canIssueTender ? (
              <Badge variant="secondary" className="bg-emerald-500/10 text-emerald-500 border-emerald-500/20 text-xs gap-1">
                <CheckCircle2 className="h-3 w-3" />
                مكتمل التسعير وجاهز للإصدار
              </Badge>
            ) : (
              <Badge variant="outline" className="border-amber-500/40 text-amber-500 bg-amber-500/10 text-xs gap-1">
                <AlertTriangle className="h-3 w-3" />
                {financials.unpricedItemsCount} بند غير مسعّر
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("comingSoon.financialDesc", "ملخص شامل قبل تسليم العطاء: التكاليف المباشرة وغير المباشرة، المخاطر، الأرباح، وضريبة القيمة المضافة 15%.")}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={handleIssueTender}
            disabled={!financials.canIssueTender || isIssuing}
            className="gap-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <Lock className="h-3.5 w-3.5" />
            {isIssuing ? "جاري الاعتماد…" : "اعتماد وإصدار العرض النهائي"}
          </Button>

          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            {t("reports.printPdf", "طباعة / PDF")}
          </Button>
          <Link to="/reports">
            <Button size="sm" variant="outline" className="gap-1.5 text-xs">
              <Download className="h-3.5 w-3.5" />
              {t("common.exportExcel", "التقارير وعرض العميل")}
            </Button>
          </Link>
        </div>
      </div>

      {/* Preliminaries vs Indirect Cost Double-Counting Warning (§3 & §6) */}
      {prelimAudit.hasOverlapWarning && prelimAudit.message_ar && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{prelimAudit.message_ar}</span>
        </div>
      )}

      {/* Unpriced Items Warning Banner */}
      {!financials.canIssueTender && financials.unpricedItemsCount > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
          <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400 font-semibold text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>بوابة الاعتماد: يوجد ({financials.unpricedItemsCount}) بند غير مسعّر في المقايسة يمنع إصدار العرض النهائي</span>
          </div>
          <p className="text-xs text-muted-foreground">
            وفقاً لضوابط خطة التسعير المعتمدة، يجب تسعير كافة البنود أو تحديدها صراحة بأنها مشمولة في بند آخر:
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {financials.missingPriceItems.slice(0, 10).map((it) => (
              <Link key={it.id} to="/price-analysis" search={{ item: it.id }}>
                <Badge variant="outline" className="gap-1 text-xs hover:border-primary cursor-pointer">
                  <span className="font-mono">{it.item_no}</span>
                  <span className="truncate max-w-[150px]">{it.description_ar}</span>
                  <ExternalLink className="h-2.5 w-2.5 opacity-60" />
                </Badge>
              </Link>
            ))}
            {financials.missingPriceItems.length > 10 && (
              <Badge variant="secondary" className="text-xs">
                +{financials.missingPriceItems.length - 10} بنود أخرى
              </Badge>
            )}
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-border/60">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t("common.directCost", "التكلفة المباشرة")}</p>
                <h3 className="mt-1 text-xl font-bold tabular-nums text-foreground">
                  {fmtSAR(financials.totalDirect, language)}
                </h3>
              </div>
              <div className="rounded-md bg-emerald-500/10 p-2 text-emerald-500">
                <Wallet className="h-4 w-4" />
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {boqItems.length} {t("common.items", "بند كميات")} · {paItems.length} {t("resources.title", "عنصر تحليل")}
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t("pa.profitLabel", "صافي الربح المتوقع")}</p>
                <h3 className="mt-1 text-xl font-bold tabular-nums text-primary">
                  {fmtSAR(financials.profitAmount, language)}
                </h3>
              </div>
              <div className="rounded-md bg-primary/10 p-2 text-primary">
                <TrendingUp className="h-4 w-4" />
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {t("pa.profitPct", "نسبة الربح")}: {financials.avgProfitPct.toFixed(1)}%
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t("financial.preVatTotal", "القيمة قبل الضريبة")}</p>
                <h3 className="mt-1 text-xl font-bold tabular-nums text-foreground">
                  {fmtSAR(financials.netSellingPrice, language)}
                </h3>
              </div>
              <div className="rounded-md bg-blue-500/10 p-2 text-blue-500">
                <Coins className="h-4 w-4" />
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {t("financial.markupsTotal", "إجمالي الهوامش الإضافية")}: {fmtSAR(financials.indirectAmount + financials.overheadAmount + financials.riskAmount, language)}
            </p>
          </CardContent>
        </Card>

        <Card className="border-primary/40 bg-primary/5">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-primary">{t("financial.grandTotalWithVat", "إجمالي العطاء شامل الضريبة")}</p>
                <h3 className="mt-1 text-2xl font-black tabular-nums text-primary">
                  {fmtSAR(financials.grandTotalWithVat, language)}
                </h3>
              </div>
              <div className="rounded-md bg-primary/20 p-2 text-primary">
                <Receipt className="h-4 w-4" />
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {t("financial.vatDue", "ضريبة القيمة المضافة")} ({vatRate}%): {fmtSAR(financials.vatAmount, language)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Main Breakdown Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Cost Elements Table */}
        <Card className="lg:col-span-2 border-border/60">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Calculator className="h-4 w-4 text-primary" />
              {t("financial.costStructureTitle", "هيكل تكاليف العطاء وهوامش التسعير")}
            </CardTitle>
            <CardDescription className="text-xs">
              {t("financial.costStructureDesc", "تفصيل بنود التكلفة المباشرة وغير المباشرة وحساب سعر البيع النهائي.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm tabular-nums">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5 text-start font-medium">{t("financial.costElement", "عنصر التكلفة")}</th>
                    <th className="px-4 py-2.5 text-center font-medium">{t("financial.percentage", "النسبة %")}</th>
                    <th className="px-4 py-2.5 text-end font-medium">{t("financial.amount", "القيمة (ر.س)")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-xs">
                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 font-medium flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-emerald-500" />
                      {t("pa.materials", "تكلفة المواد (Materials)")}
                    </td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">
                      {financials.totalDirect > 0 ? ((financials.materialCost / financials.totalDirect) * 100).toFixed(1) : 0}%
                    </td>
                    <td className="px-4 py-2.5 text-end font-semibold">{fmtSAR(financials.materialCost, language)}</td>
                  </tr>

                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 font-medium flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-blue-500" />
                      {t("pa.labour", "تكلفة العمالة (Labour)")}
                    </td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">
                      {financials.totalDirect > 0 ? ((financials.laborCost / financials.totalDirect) * 100).toFixed(1) : 0}%
                    </td>
                    <td className="px-4 py-2.5 text-end font-semibold">{fmtSAR(financials.laborCost, language)}</td>
                  </tr>

                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 font-medium flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-amber-500" />
                      {t("pa.equipment", "تكلفة المعدات (Equipment)")}
                    </td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">
                      {financials.totalDirect > 0 ? ((financials.equipmentCost / financials.totalDirect) * 100).toFixed(1) : 0}%
                    </td>
                    <td className="px-4 py-2.5 text-end font-semibold">{fmtSAR(financials.equipmentCost, language)}</td>
                  </tr>

                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 font-medium flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-purple-500" />
                      {t("pa.subcontractor", "مقاول باطن (Subcontractors)")}
                    </td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">
                      {financials.totalDirect > 0 ? ((financials.subcontractorCost / financials.totalDirect) * 100).toFixed(1) : 0}%
                    </td>
                    <td className="px-4 py-2.5 text-end font-semibold">{fmtSAR(financials.subcontractorCost, language)}</td>
                  </tr>

                  <tr className="bg-muted/30 font-bold">
                    <td className="px-4 py-2.5 text-foreground">{t("common.directCost", "إجمالي التكلفة المباشرة")}</td>
                    <td className="px-4 py-2.5 text-center text-foreground">100%</td>
                    <td className="px-4 py-2.5 text-end text-foreground">{fmtSAR(financials.totalDirect, language)}</td>
                  </tr>

                  {/* Markups */}
                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 text-muted-foreground">{t("pa.indirectLabel", "تكاليف غير مباشرة (Site Overhead)")}</td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">{financials.avgIndirectPct.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-end font-medium">{fmtSAR(financials.indirectAmount, language)}</td>
                  </tr>

                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 text-muted-foreground">{t("pa.overheadLabel", "مصاريف إدارية وعمومية (General Overhead)")}</td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">{financials.avgOverheadPct.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-end font-medium">{fmtSAR(financials.overheadAmount, language)}</td>
                  </tr>

                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 text-muted-foreground">{t("pa.riskLabel", "مخصص المخاطر والطوارئ (Contingency)")}</td>
                    <td className="px-4 py-2.5 text-center text-muted-foreground">{financials.avgRiskPct.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-end font-medium">{fmtSAR(financials.riskAmount, language)}</td>
                  </tr>

                  <tr className="hover:bg-muted/20">
                    <td className="px-4 py-2.5 text-primary font-medium">{t("pa.profitLabel", "هامش الربح (Profit Margin)")}</td>
                    <td className="px-4 py-2.5 text-center text-primary font-medium">{financials.avgProfitPct.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-end font-bold text-primary">{fmtSAR(financials.profitAmount, language)}</td>
                  </tr>

                  <tr className="bg-primary/10 font-bold text-sm">
                    <td className="px-4 py-3 text-primary">{t("financial.netSellingPrice", "إجمالي قيمة العطاء (قبل الضريبة)")}</td>
                    <td className="px-4 py-3 text-center text-primary">—</td>
                    <td className="px-4 py-3 text-end text-primary">{fmtSAR(financials.netSellingPrice, language)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        {/* VAT & Cost Distribution */}
        <div className="space-y-6">
          {/* VAT Setting Card */}
          <Card className="border-border/60">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Percent className="h-4 w-4 text-emerald-500" />
                {t("financial.vatCardTitle", "ضريبة القيمة المضافة (KSA VAT)")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              <div className="space-y-1.5">
                <Label htmlFor="vat-input">{t("financial.vatPercentageLabel", "نسبة الضريبة المطبقة (%)")}</Label>
                <div className="flex items-center gap-2">
                  <FormulaInput
                    value={vatRate}
                    unitLabel="%"
                    onCommit={({ numericValue }) =>
                      setVatRate(Math.max(0, Math.min(100, numericValue)))
                    }
                    onError={(msg) => toast.error(msg)}
                    className="w-28"
                  />
                  <span className="text-xs text-muted-foreground">% (النسبة النظامية المعتمدة هي 15%)</span>
                </div>
              </div>

              <div className="rounded-lg bg-muted/40 p-3 space-y-2">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("financial.taxableAmount", "المبلغ الخاضع للضريبة:")}</span>
                  <span className="font-semibold">{fmtSAR(financials.netSellingPrice, language)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("financial.taxDue", "مبلغ الضريبة المستحق:")}</span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">{fmtSAR(financials.vatAmount, language)}</span>
                </div>
                <div className="border-t border-border/60 pt-2 flex justify-between font-bold text-sm">
                  <span className="text-primary">{t("financial.totalDue", "الإجمالي النهائي:")}</span>
                  <span className="text-primary">{fmtSAR(financials.grandTotalWithVat, language)}</span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Chart Card */}
          <Card className="border-border/60">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <PieIcon className="h-4 w-4 text-primary" />
                {t("financial.costDistribution", "توزيع التكلفة المباشرة")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={costDistribution}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={75}
                      paddingAngle={3}
                    >
                      {costDistribution.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v: number) => fmtSAR(v, language)} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Immutable Submitted Tender History (Preserved Regardless of Draft Price Revisions) */}
      {submittedSnapshots.length > 0 && (
        <Card className="border-border/60">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Lock className="h-4 w-4 text-emerald-500" />
              سجل الإصدارات المقدمة الثابتة (Immutable Submissions History)
            </CardTitle>
            <CardDescription className="text-xs">
              يسترجع هذا السجل العطاءات المقدمة بقيمها التاريخية الثابتة حتى بعد تحديث أسعار الموردين في المسودات اللاحقة.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="p-2 text-start">الإصدار</th>
                    <th className="p-2 text-start">تاريخ التقديم</th>
                    <th className="p-2 text-center">المباشر</th>
                    <th className="p-2 text-center">صافي العطاء</th>
                    <th className="p-2 text-center">الإجمالي بالضريبة</th>
                    <th className="p-2 text-center">إثبات الملف والبصمة</th>
                    <th className="p-2 text-center">استرجاع / تصدير</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {submittedSnapshots.map((snap) => (
                    <tr key={snap.id}>
                      <td className="p-2 font-mono font-bold text-primary">v{snap.versionNo}</td>
                      <td className="p-2 text-muted-foreground">{snap.submittedAt.slice(0, 16).replace("T", " ")}</td>
                      <td className="p-2 text-center">{fmtSAR(snap.totalDirectCost, language)}</td>
                      <td className="p-2 text-center font-bold">{fmtSAR(snap.netSellingPrice, language)}</td>
                      <td className="p-2 text-center font-bold text-emerald-600">{fmtSAR(snap.grandTotalWithVat, language)}</td>
                      <td className="p-2 text-center">
                        {snap.hasVerifiedFileProof && snap.exportSha256 ? (
                          <Badge variant="outline" className="font-mono text-[10px] border-emerald-500/40 text-emerald-600">
                            SHA:{snap.exportSha256.slice(0, 10)}
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">
                            لقطة تاريخية بدون ملف مخزن
                          </Badge>
                        )}
                      </td>
                      <td className="p-2 text-center flex items-center justify-center gap-1">
                        {snap.hasVerifiedFileProof && (
                          <Button
                            size="sm"
                            variant="default"
                            className="h-7 text-[11px] gap-1"
                            onClick={() => {
                              downloadVerifiedSubmissionArtifact(snap)
                                .then((r) => toast.success(`تم التحقق من البصمة (${r.sha256.slice(0, 10)}) وتنزيل النسخة المعتمدة`))
                                .catch((err) => toast.error(err?.message || "تعذر استرجاع الملف"));
                            }}
                          >
                            <Download className="h-3 w-3" /> استرجاع موثق
                          </Button>
                        )}
                        <Button size="sm" variant="outline" className="h-7 text-[11px] gap-1" onClick={() => exportFrozenSnapshot(snap)}>
                          <Download className="h-3 w-3" /> لقطة
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
