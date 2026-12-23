import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { buildPricingSnapshot } from "@/lib/pricing-intelligence-engine";
import type { MarkupSettings } from "@/lib/estimation-calc";
import { estimationClient } from "@/lib/estimation-client";
import { useActiveProjectId, useActiveRevisionId, useActiveTenderId } from "@/lib/active-project";
import { scopeRowsByTenderAndRevision } from "@/lib/tender-pricing-scope";
import { fmtSAR } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Briefcase,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FolderPlus,
  Hammer,
  Scale,
  TrendingUp,
  Trophy,
  Wallet,
} from "lucide-react";
import {
  computeBidNoBidScore,
  computeCashFlowProjection,
  computeCrewLaborUnitCost,
  computeEstimatedVsActualVariance,
  computeMakeOrBuyComparison,
  computeWinLossAnalytics,
  detectMissingScopeRules,
  evaluateRfqSupplierComparison,
  type RfqSupplierOffer,
} from "@/lib/enterprise-decision-engine";

export const Route = createFileRoute("/_authenticated/enterprise-hub")({
  head: () => ({
    meta: [
      { title: "مركز القرارات والموردين والشركات — تقديري" },
      {
        name: "description",
        content:
          "تقييم دخول المناقصة، التدفقات النقدية، الإنتاجية، كشف البنود الناقصة، RFQ الموردين، المفاضلة ذاتي/باطن، وتحليل نتائج المناقصات.",
      },
    ],
  }),
  component: EnterpriseHubPage,
});

function EnterpriseHubPage() {
  const projectId = useActiveProjectId();
  const activeTenderId = useActiveTenderId();
  const activeRevisionId = useActiveRevisionId();
  const qc = useQueryClient();

  // Phase 3: Crews & Productivity
  const [crewDailyCost, setCrewDailyCost] = useState("950");
  const [crewDailyOutput, setCrewDailyOutput] = useState("25");
  const [crewDifficulty, setCrewDifficulty] = useState("1");
  const [crewTotalQty, setCrewTotalQty] = useState("500");

  // Phase 4: RFQ Comparison
  const [rfqTitle, setRfqTitle] = useState("طلب عرض سعر حديد وخرسانة");
  const [rfqOffers, setRfqOffers] = useState<RfqSupplierOffer[]>([
    { supplierName: "المورد A", unitPriceSar: 2600, transportPerUnitSar: 80, deliveryDays: 7, paymentTermsDays: 0, validityDays: 15 },
    { supplierName: "المورد B", unitPriceSar: 2550, transportPerUnitSar: 150, deliveryDays: 15, paymentTermsDays: 30, validityDays: 10 },
    { supplierName: "المورد C", unitPriceSar: 2630, transportPerUnitSar: 0, deliveryDays: 5, paymentTermsDays: 60, validityDays: 30 },
  ]);

  // Phase 5: Bid / No-Bid
  const [bnbScores, setBnbScores] = useState<Record<string, number>>({
    experience: 85,
    financial: 75,
    resources: 80,
    clientRel: 80,
    competition: 60,
    contractRisk: 60,
  });

  // Phase 5: Cash Flow
  const [cfDuration, setCfDuration] = useState("12");
  const [cfSelling, setCfSelling] = useState("100000000");
  const [cfCost, setCfCost] = useState("90000000");
  const [cfAdvancePct, setCfAdvancePct] = useState("10");
  const [cfRetentionPct, setCfRetentionPct] = useState("10");
  const [cfLagMonths, setCfLagMonths] = useState("2");

  // Phase 5: Make or Buy
  const [mobMat, setMobMat] = useState("500000");
  const [mobLab, setMobLab] = useState("250000");
  const [mobEqp, setMobEqp] = useState("100000");
  const [mobOvh, setMobOvh] = useState("50000");
  const [mobSub, setMobSub] = useState("850000");

  // Phase 5: P10 Variance
  const [stdQty, setStdQty] = useState("100");
  const [stdPrice, setStdPrice] = useState("250");
  const [actQty, setActQty] = useState("108");
  const [actPrice, setActPrice] = useState("260");

  // Phase 5: Tender Outcomes
  const [newOutcomeBid, setNewOutcomeBid] = useState("");
  const [newOutcomeWinner, setNewOutcomeWinner] = useState("");
  const [newOutcomeStatus, setNewOutcomeStatus] = useState<"won" | "lost">("won");

  const { data: allBoqItems = [] } = useQuery({
    queryKey: ["eh-boq", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("boq_items")
        .select("*")
        .eq("project_id", projectId!);
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: allPaItems = [] } = useQuery({
    queryKey: ["eh-pa", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_items")
        .select("*")
        .eq("project_id", projectId!);
      if (error) return [];
      return data ?? [];
    },
  });

  const { data: allMarkups = [] } = useQuery({
    queryKey: ["eh-markups", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_markup")
        .select("*")
        .eq("project_id", projectId!);
      if (error) return [];
      return data ?? [];
    },
  });

  const { data: dbRfqQuotes = [] } = useQuery({
    queryKey: ["eh-rfq-quotes", projectId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("rfq_quotes")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) return [];
      return data ?? [];
    },
  });

  const { data: savedOutcomes = [] } = useQuery({
    queryKey: ["eh-outcomes", projectId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("tender_outcomes")
        .select("*")
        .eq("project_id", projectId!)
        .order("recorded_at", { ascending: false });
      if (error) return [];
      return data ?? [];
    },
  });

  const boqItems = useMemo(
    () => scopeRowsByTenderAndRevision(allBoqItems as any[], activeTenderId, activeRevisionId).filter((b: any) => !b.is_group),
    [allBoqItems, activeTenderId, activeRevisionId],
  );

  const projectSnapshot = useMemo(() => {
    if (!projectId || boqItems.length === 0) return null;
    const paMap = new Map<string, any[]>();
    for (const p of scopeRowsByTenderAndRevision(allPaItems as any[], activeTenderId, activeRevisionId)) {
      if (!p.boq_item_id) continue;
      const list = paMap.get(p.boq_item_id) ?? [];
      list.push(p);
      paMap.set(p.boq_item_id, list);
    }
    const mkMap = new Map<string, MarkupSettings>();
    for (const m of scopeRowsByTenderAndRevision(allMarkups as any[], activeTenderId, activeRevisionId)) {
      if (m.boq_item_id) mkMap.set(m.boq_item_id, m as MarkupSettings);
    }
    return buildPricingSnapshot({
      projectId,
      tenderId: activeTenderId ?? null,
      boqItems: boqItems as any[],
      paItemsByItemId: paMap,
      markupsByItemId: mkMap,
    });
  }, [projectId, activeTenderId, activeRevisionId, boqItems, allPaItems, allMarkups]);

  useEffect(() => {
    if (!projectSnapshot) return;
    const f = projectSnapshot.financialSummary;
    const r = projectSnapshot.rawSummary;
    if (f.sellingPrice > 0) setCfSelling(String(Math.round(f.sellingPrice)));
    if (f.totalEstimatedCost > 0) setCfCost(String(Math.round(f.totalEstimatedCost)));
    if (r.materialTotal > 0) setMobMat(String(Math.round(r.materialTotal)));
    if (r.laborTotal > 0) setMobLab(String(Math.round(r.laborTotal)));
    if (r.equipmentTotal > 0) setMobEqp(String(Math.round(r.equipmentTotal)));
    if (f.indirectCost > 0) setMobOvh(String(Math.round(f.indirectCost)));
  }, [projectSnapshot?.inputHash]);

  useEffect(() => {
    if (!Array.isArray(dbRfqQuotes) || dbRfqQuotes.length === 0) return;
    setRfqOffers(
      (dbRfqQuotes as any[]).map((q) => {
        const prices = Object.values((q.unit_prices_json ?? {}) as Record<string, number>).map(Number).filter((n) => n > 0);
        return {
          supplierName: String(q.supplier_name || "مورد"),
          unitPriceSar: prices[0] ?? 0,
          transportPerUnitSar: Number(q.transport_cost_sar ?? 0),
          deliveryDays: Number(q.delivery_days ?? 7),
          paymentTermsDays: parseInt(String(q.payment_terms || "30"), 10) || 30,
          validityDays: Number(q.validity_days ?? 30),
        };
      }),
    );
  }, [dbRfqQuotes]);

  const missingScopeAlerts = useMemo(
    () => detectMissingScopeRules(boqItems as any[]),
    [boqItems],
  );

  const crewResult = useMemo(
    () =>
      computeCrewLaborUnitCost({
        dailyCrewCostSar: Number(crewDailyCost) || 0,
        dailyOutput: Number(crewDailyOutput) || 1,
        difficultyFactor: Number(crewDifficulty) || 1,
        totalQuantity: Number(crewTotalQty) || 0,
      }),
    [crewDailyCost, crewDailyOutput, crewDifficulty, crewTotalQty],
  );

  const rfqRanked = useMemo(() => evaluateRfqSupplierComparison(rfqOffers), [rfqOffers]);

  const bnbResult = useMemo(
    () =>
      computeBidNoBidScore([
        { name: "الخبرة السابقة", weightPct: 20, scoreOutOf100: bnbScores["experience"] ?? 0 },
        { name: "القدرة المالية", weightPct: 20, scoreOutOf100: bnbScores["financial"] ?? 0 },
        { name: "توفر الموارد", weightPct: 15, scoreOutOf100: bnbScores["resources"] ?? 0 },
        { name: "العلاقة مع العميل", weightPct: 10, scoreOutOf100: bnbScores["clientRel"] ?? 0 },
        { name: "مستوى المنافسة", weightPct: 15, scoreOutOf100: bnbScores["competition"] ?? 0 },
        { name: "مخاطر العقد", weightPct: 20, scoreOutOf100: bnbScores["contractRisk"] ?? 0 },
      ]),
    [bnbScores],
  );

  const cashFlowResult = useMemo(
    () =>
      computeCashFlowProjection({
        durationMonths: Number(cfDuration) || 12,
        totalSellingSar: Number(cfSelling) || 0,
        totalCostSar: Number(cfCost) || 0,
        advancePaymentPct: Number(cfAdvancePct) || 0,
        retentionPct: Number(cfRetentionPct) || 0,
        collectionLagMonths: Number(cfLagMonths) || 0,
        annualFinancingRatePct: 8,
      }),
    [cfDuration, cfSelling, cfCost, cfAdvancePct, cfRetentionPct, cfLagMonths],
  );

  const mobResult = useMemo(
    () =>
      computeMakeOrBuyComparison({
        selfMaterials: Number(mobMat) || 0,
        selfLabor: Number(mobLab) || 0,
        selfEquipment: Number(mobEqp) || 0,
        selfOverhead: Number(mobOvh) || 0,
        subcontractorTotal: Number(mobSub) || 0,
      }),
    [mobMat, mobLab, mobEqp, mobOvh, mobSub],
  );

  const varianceResult = useMemo(
    () =>
      computeEstimatedVsActualVariance({
        standardQty: Number(stdQty) || 0,
        standardUnitPrice: Number(stdPrice) || 0,
        actualQty: Number(actQty) || 0,
        actualUnitPrice: Number(actPrice) || 0,
      }),
    [stdQty, stdPrice, actQty, actPrice],
  );

  const winLossStats = useMemo(
    () =>
      computeWinLossAnalytics(
        (savedOutcomes as any[]).map((o) => ({
          outcome: o.outcome,
          ourBidSar: Number(o.our_bid_sar ?? 0),
          winningBidSar: o.winning_bid_sar != null ? Number(o.winning_bid_sar) : null,
        })),
      ),
    [savedOutcomes],
  );

  if (!projectId) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <Card>
          <CardContent className="py-12 text-center space-y-3">
            <FolderPlus className="h-10 w-10 mx-auto text-muted-foreground" />
            <h2 className="text-lg font-bold">اختر مشروعاً لتشغيل مركز القرارات والموردين</h2>
            <Button asChild size="sm">
              <Link to="/projects">إدارة المشاريع</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-7xl mx-auto">
      <div>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Briefcase className="h-5 w-5 text-primary" />
          مركز القرارات والموردين والشركات (Phases 3–5)
        </h1>
        <p className="text-xs text-muted-foreground">
          أطقم الإنتاجية، كشف البنود الناقصة، مقارنة RFQ، قرار الدخول Bid/No-Bid، التدفقات النقدية، ذاتي/باطن، ونتائج المناقصات.
        </p>
      </div>

      <Tabs defaultValue="bidnobid" className="space-y-4">
        <TabsList className="grid grid-cols-2 md:grid-cols-6 h-auto gap-1">
          <TabsTrigger value="bidnobid" className="text-xs">قرار الدخول</TabsTrigger>
          <TabsTrigger value="cashflow" className="text-xs">التدفقات النقدية</TabsTrigger>
          <TabsTrigger value="crews" className="text-xs">الأطقم والإنتاجية</TabsTrigger>
          <TabsTrigger value="rfq" className="text-xs">RFQ والموردين</TabsTrigger>
          <TabsTrigger value="scope" className="text-xs">البنود الناقصة ({missingScopeAlerts.length})</TabsTrigger>
          <TabsTrigger value="outcomes" className="text-xs">ذاتي/باطن والنتائج</TabsTrigger>
        </TabsList>

        {/* Bid / No-Bid */}
        <TabsContent value="bidnobid">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><ClipboardCheck className="h-4 w-4 text-primary" /> تقييم قرار دخول المناقصة (Bid / No-Bid)</CardTitle>
              <CardDescription className="text-xs">النتيجة الموزونة: <strong>{bnbResult.totalScore}/100</strong> · التوصية: <Badge>{bnbResult.recommendation === "bid" ? "دخول المناقصة" : bnbResult.recommendation === "conditional" ? "دخول مشروط" : "عدم الدخول"}</Badge></CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                {[
                  ["experience", "الخبرة السابقة (20%)"],
                  ["financial", "القدرة المالية (20%)"],
                  ["resources", "توفر الموارد (15%)"],
                  ["clientRel", "العلاقة مع العميل (10%)"],
                  ["competition", "مستوى المنافسة (15%)"],
                  ["contractRisk", "مخاطر العقد (20%)"],
                ].map(([k, label]) => (
                  <div key={k} className="rounded border p-2.5">
                    <Label>{label}</Label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={bnbScores[k!] ?? 0}
                      onChange={(e) => setBnbScores((p) => ({ ...p, [k!]: Number(e.target.value) || 0 }))}
                      className="h-8 mt-1 text-xs"
                    />
                  </div>
                ))}
              </div>
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    const { data: userData } = await estimationClient.auth.getUser();
                    const uid = userData.user?.id;
                    if (!uid) {
                      toast.info(`نتيجة التقييم المحلية: ${bnbResult.totalScore}/100 (${bnbResult.recommendation})`);
                      return;
                    }
                    const { error } = await estimationClient.from("bid_no_bid_assessments").insert({
                      workspace_id: uid,
                      project_id: projectId,
                      criteria_json: bnbScores,
                      total_score: bnbResult.totalScore,
                      decision: bnbResult.recommendation,
                    });
                    if (error) throw error;
                    toast.success("تم حفظ قرار Bid/No-Bid في قاعدة البيانات.");
                  } catch (err: any) {
                    toast.error(err?.message || "تعذر الحفظ");
                  }
                }}
              >
                اعتماد وحفظ القرار
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Cash Flow */}
        <TabsContent value="cashflow">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Wallet className="h-4 w-4 text-primary" /> التدفقات النقدية وتكلفة التمويل</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <div><Label>المدة (أشهر)</Label><Input type="number" value={cfDuration} onChange={(e) => setCfDuration(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>سعر البيع</Label><Input type="number" value={cfSelling} onChange={(e) => setCfSelling(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>التكلفة الكلية</Label><Input type="number" value={cfCost} onChange={(e) => setCfCost(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>الدفعة المقدمة %</Label><Input type="number" value={cfAdvancePct} onChange={(e) => setCfAdvancePct(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>الاستقطاع %</Label><Input type="number" value={cfRetentionPct} onChange={(e) => setCfRetentionPct(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>فترة التحصيل (أشهر)</Label><Input type="number" value={cfLagMonths} onChange={(e) => setCfLagMonths(e.target.value)} className="h-8 mt-1" /></div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 rounded border p-3 bg-muted/30">
                <div>الدفعة المقدمة: <strong>{fmtSAR(cashFlowResult.advancePaymentSar)}</strong></div>
                <div>أقصى احتياج تمويلي: <strong className="text-amber-500">{fmtSAR(cashFlowResult.peakFinancingNeedSar)}</strong></div>
                <div>تكلفة التمويل: <strong>{fmtSAR(cashFlowResult.totalFinancingCostSar)}</strong></div>
                <div>الربح بعد التمويل: <strong className="text-emerald-500">{fmtSAR(cashFlowResult.profitAfterFinancingSar)}</strong></div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Crews & Productivity */}
        <TabsContent value="crews">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Clock className="h-4 w-4 text-primary" /> حاسبة أطقم العمل ومعدلات الإنتاجية</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><Label>تكلفة الطاقم اليومية (ريال)</Label><Input type="number" value={crewDailyCost} onChange={(e) => setCrewDailyCost(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>الإنتاجية اليومية</Label><Input type="number" value={crewDailyOutput} onChange={(e) => setCrewDailyOutput(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>معامل الصعوبة</Label><Input type="number" step="0.05" value={crewDifficulty} onChange={(e) => setCrewDifficulty(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>الكمية الإجمالية</Label><Input type="number" value={crewTotalQty} onChange={(e) => setCrewTotalQty(e.target.value)} className="h-8 mt-1" /></div>
              </div>
              <div className="grid grid-cols-2 gap-3 rounded border p-3 bg-muted/30">
                <div>تكلفة عمالة الوحدة: <strong>{fmtSAR(crewResult.unitLaborCostSar)}</strong></div>
                <div>المدة التنفيذية المقدرة للطاقم: <strong>{crewResult.estimatedDurationDays} يوم عمل</strong></div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* RFQ & Suppliers */}
        <TabsContent value="rfq">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Scale className="h-4 w-4 text-primary" /> مقارنة عروض الموردين (RFQ Landed Cost)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex gap-2 items-end">
                <div className="flex-1"><Label>عنوان طلب عرض السعر</Label><Input value={rfqTitle} onChange={(e) => setRfqTitle(e.target.value)} className="h-8 mt-1" /></div>
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      const { data: userData } = await estimationClient.auth.getUser();
                      const uid = userData.user?.id;
                      if (!uid) {
                        toast.info("تم ترتيب العروض محلياً حسب التكلفة الفعلية الشاملة للنقل.");
                        return;
                      }
                      const { error } = await estimationClient.from("rfq_requests").insert({
                        workspace_id: uid,
                        project_id: projectId,
                        tender_id: activeTenderId ?? null,
                        title: rfqTitle,
                        items_json: rfqRanked,
                        created_by: uid,
                      });
                      if (error) throw error;
                      toast.success("تم حفظ طلب عرض السعر RFQ في قاعدة البيانات.");
                    } catch (err: any) {
                      toast.error(err?.message || "تعذر حفظ RFQ");
                    }
                  }}
                >
                  إنشاء وحفظ RFQ
                </Button>
              </div>
              <table className="w-full text-right border rounded overflow-hidden">
                <thead className="bg-muted">
                  <tr>
                    <th className="p-2">المورد</th>
                    <th className="p-2">السعر</th>
                    <th className="p-2">النقل</th>
                    <th className="p-2">التكلفة الفعلية</th>
                    <th className="p-2">التوريد</th>
                    <th className="p-2">التوصية</th>
                  </tr>
                </thead>
                <tbody>
                  {rfqRanked.map((o, idx) => (
                    <tr key={o.supplierName} className="border-t">
                      <td className="p-2 font-medium">{o.supplierName}</td>
                      <td className="p-2 tabular-nums">{fmtSAR(o.unitPriceSar)}</td>
                      <td className="p-2 tabular-nums">{fmtSAR(o.transportPerUnitSar)}</td>
                      <td className="p-2 font-bold tabular-nums">{fmtSAR(o.effectiveLandedCostSar)}</td>
                      <td className="p-2">{o.deliveryDays} يوم</td>
                      <td className="p-2">{idx === 0 ? <Badge>الأفضل</Badge> : "بديل"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Missing Scope Detection */}
        <TabsContent value="scope">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-primary" /> كشف البنود الناقصة وقواعد SBC</CardTitle>
              <CardDescription className="text-xs">يفحص بنود المقايسة الحالية مع استبعاد البنود المنصوص على شمولها لتجنب التكرار.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {missingScopeAlerts.length === 0 ? (
                <div className="text-muted-foreground">لم تُرصد نواقص نطاقية في بنود المشروع الحالية.</div>
              ) : (
                missingScopeAlerts.map((a) => (
                  <div key={`${a.boqItemId}-${a.ruleCode}`} className="rounded border p-2.5 space-y-1">
                    <div className="font-bold">{a.itemNo}: {a.messageAr}</div>
                    <div className="text-muted-foreground">مسودة RFI: {a.suggestedRfiText}</div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Make or Buy, Outcomes & P10 Variance */}
        <TabsContent value="outcomes" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Hammer className="h-4 w-4 text-primary" /> المفاضلة بين التنفيذ الذاتي ومقاول الباطن</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                <div><Label>مواد ذاتية</Label><Input type="number" value={mobMat} onChange={(e) => setMobMat(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>عمالة ذاتية</Label><Input type="number" value={mobLab} onChange={(e) => setMobLab(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>معدات ذاتية</Label><Input type="number" value={mobEqp} onChange={(e) => setMobEqp(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>مصاريف إضافية</Label><Input type="number" value={mobOvh} onChange={(e) => setMobOvh(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>عرض مقاول الباطن</Label><Input type="number" value={mobSub} onChange={(e) => setMobSub(e.target.value)} className="h-8 mt-1" /></div>
              </div>
              <div className="rounded border p-2.5 bg-muted/30 flex flex-wrap gap-4">
                <span>التنفيذ الذاتي: <strong>{fmtSAR(mobResult.selfTotal)}</strong></span>
                <span>مقاول الباطن: <strong>{fmtSAR(mobResult.subTotal)}</strong></span>
                <span>التوصية: <Badge>{mobResult.recommendedOption === "subcontractor" ? "مقاول باطن" : "تنفيذ ذاتي"}</Badge> (وفر {fmtSAR(mobResult.savingsSar)})</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><TrendingUp className="h-4 w-4 text-primary" /> مقارنة المقدر بالفعلي (P10 Cost Variance)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <div><Label>الكمية المعيارية</Label><Input type="number" value={stdQty} onChange={(e) => setStdQty(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>السعر المعياري</Label><Input type="number" value={stdPrice} onChange={(e) => setStdPrice(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>الكمية الفعلية</Label><Input type="number" value={actQty} onChange={(e) => setActQty(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>السعر الفعلي</Label><Input type="number" value={actPrice} onChange={(e) => setActPrice(e.target.value)} className="h-8 mt-1" /></div>
              </div>
              <div className="rounded border p-2.5 bg-muted/30 flex flex-wrap gap-4">
                <span>أثر السعر: <strong>{fmtSAR(varianceResult.priceVariance)}</strong></span>
                <span>أثر الاستهلاك: <strong>{fmtSAR(varianceResult.usageVariance)}</strong></span>
                <span>إجمالي الانحراف: <strong>{fmtSAR(varianceResult.totalVariance)}</strong></span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Trophy className="h-4 w-4 text-primary" /> نتائج المناقصات السابقة (Win/Loss)</CardTitle>
              <CardDescription className="text-xs">
                {winLossStats.sufficientSample ? `نسبة الفوز: ${winLossStats.winRatePct}% (${winLossStats.wonCount}/${winLossStats.totalDecided})` : `المسجل: ${winLossStats.totalDecided} من أصل 10 نتائج مطلوبة لإظهار المؤشرات.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2 items-end text-xs">
              <div><Label>قيمة عرضنا</Label><Input type="number" value={newOutcomeBid} onChange={(e) => setNewOutcomeBid(e.target.value)} className="h-8 w-36 mt-1" /></div>
              <div><Label>العرض الفائز</Label><Input type="number" value={newOutcomeWinner} onChange={(e) => setNewOutcomeWinner(e.target.value)} className="h-8 w-36 mt-1" /></div>
              <div className="flex gap-1">
                <Button size="sm" variant={newOutcomeStatus === "won" ? "default" : "outline"} onClick={() => setNewOutcomeStatus("won")}>فوز</Button>
                <Button size="sm" variant={newOutcomeStatus === "lost" ? "destructive" : "outline"} onClick={() => setNewOutcomeStatus("lost")}>خسارة</Button>
              </div>
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    const { data: userData } = await estimationClient.auth.getUser();
                    const uid = userData.user?.id;
                    if (!uid || !newOutcomeBid) return;
                    const { error } = await estimationClient.from("tender_outcomes").insert({
                      workspace_id: uid,
                      project_id: projectId,
                      tender_id: activeTenderId ?? null,
                      our_bid_sar: Number(newOutcomeBid),
                      winning_bid_sar: newOutcomeWinner ? Number(newOutcomeWinner) : null,
                      outcome: newOutcomeStatus,
                    });
                    if (error) throw error;
                    setNewOutcomeBid("");
                    setNewOutcomeWinner("");
                    await qc.invalidateQueries({ queryKey: ["eh-outcomes", projectId] });
                    toast.success("تم تسجيل نتيجة المناقصة.");
                  } catch (err: any) {
                    toast.error(err?.message || "تعذر التسجيل");
                  }
                }}
              >
                تسجيل النتيجة
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
