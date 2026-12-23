import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { estimationClient } from "@/lib/estimation-client";
import { useActiveProjectId, useActiveRevisionId, useActiveTenderId } from "@/lib/active-project";
import { scopeRowsByTenderAndRevision } from "@/lib/tender-pricing-scope";
import { fmtSAR } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormulaInput } from "@/components/formula/formula-components";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  FolderPlus,
  Layers,
  ShieldCheck,
  Sliders,
  Target,
  TrendingDown,
} from "lucide-react";
import {
  buildPricingSnapshot,
  computeCostOptimizationOpportunities,
  computeEstimateHealthCheck,
  computeParetoAnalysis,
  computeReversePricing,
  computeSensitivitySimulation,
  evaluateScenarioLayer,
  type IndirectSensitivityBehavior,
  type ParetoPerspective,
  type SensitivityMode,
} from "@/lib/pricing-intelligence-engine";
import {
  approveProjectScenarioAtomic,
  listProjectScenarios,
  saveProjectScenarioDraft,
} from "@/lib/pricing-scenarios-service";
import {
  computeFinancialCalculators,
  computeHistoricalPriceGuidance,
  type HistoricalPricePoint,
} from "@/lib/enterprise-decision-engine";
import type { MarkupSettings } from "@/lib/estimation-calc";

export const Route = createFileRoute("/_authenticated/pricing-intelligence")({
  head: () => ({
    meta: [
      { title: "مركز ذكاء التسعير — تقديري | Pricing Intelligence" },
      {
        name: "description",
        content:
          "تحليل الحساسية، باريتو ABC، سيناريوهات التسعير، التسعير العكسي، وجودة التسعير في شاشة مترابطة.",
      },
    ],
  }),
  component: PricingIntelligencePage,
});

function PricingIntelligencePage() {
  const projectId = useActiveProjectId();
  const activeTenderId = useActiveTenderId();
  const activeRevisionId = useActiveRevisionId();

  const [paretoPerspective, setParetoPerspective] = useState<ParetoPerspective>("items");
  const [sensitivityMode, setSensitivityMode] = useState<SensitivityMode>("fixed_selling_price");
  const [indirectBehavior, setIndirectBehavior] = useState<IndirectSensitivityBehavior>("fixed");
  const [categoryShocks, setCategoryShocks] = useState<Record<string, number>>({
    material: 0,
    labor: 0,
    equipment: 0,
    subcontractor: 0,
  });

  const [targetSellingInput, setTargetSellingInput] = useState<string>("");
  const [minProfitPctInput, setMinProfitPctInput] = useState<string>("3");
  const [allowRiskCut, setAllowRiskCut] = useState(false);

  const qc = useQueryClient();
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newScenarioProfitPct, setNewScenarioProfitPct] = useState("10");
  const [savingScenario, setSavingScenario] = useState(false);

  const [breakEvenFixedCost, setBreakEvenFixedCost] = useState("500000");
  const [delayMonths, setDelayMonths] = useState("3");

  const { data: persistedScenarios = [] } = useQuery({
    queryKey: ["pi-scenarios", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: () => listProjectScenarios(projectId!, activeTenderId ?? null),
  });

  const { data: rfqQuotes = [] } = useQuery({
    queryKey: ["pi-rfq-quotes", projectId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("rfq_quotes")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) return [];
      return data ?? [];
    },
  });

  const { data: priceEvidence = [] } = useQuery({
    queryKey: ["pi-price-evidence", projectId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("knowledge_price_evidence")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return [];
      return data ?? [];
    },
  });

  const { data: allBoqItems = [] } = useQuery({
    queryKey: ["pi-boq", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("boq_items")
        .select("*")
        .eq("project_id", projectId!)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: allPaItems = [] } = useQuery({
    queryKey: ["pi-pa", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_items")
        .select("*")
        .eq("project_id", projectId!);
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: allMarkups = [] } = useQuery({
    queryKey: ["pi-markups", projectId, activeTenderId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_markup")
        .select("*")
        .eq("project_id", projectId!);
      if (error) throw error;
      return data ?? [];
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

  const snapshot = useMemo(() => {
    if (!projectId) return null;
    const paMap = new Map<string, any[]>();
    for (const item of paItems as any[]) {
      if (!item.boq_item_id) continue;
      const list = paMap.get(item.boq_item_id) ?? [];
      list.push(item);
      paMap.set(item.boq_item_id, list);
    }
    const mkMap = new Map<string, MarkupSettings>();
    for (const m of markups as any[]) {
      if (m.boq_item_id) mkMap.set(m.boq_item_id, m as MarkupSettings);
    }
    return buildPricingSnapshot({
      projectId,
      tenderId: activeTenderId ?? null,
      boqItems: boqItems as any[],
      paItemsByItemId: paMap,
      markupsByItemId: mkMap,
    });
  }, [projectId, activeTenderId, boqItems, paItems, markups]);

  const pareto = useMemo(
    () => (snapshot ? computeParetoAnalysis(snapshot, paretoPerspective) : null),
    [snapshot, paretoPerspective],
  );

  const health = useMemo(
    () => (snapshot ? computeEstimateHealthCheck(snapshot) : null),
    [snapshot],
  );

  const sensitivity = useMemo(() => {
    if (!snapshot) return null;
    const f = snapshot.financialSummary;
    const s = snapshot.rawSummary;
    return computeSensitivitySimulation({
      snapshot,
      mode: sensitivityMode,
      indirectBehavior,
      shocks: [
        { key: "material", label: "المواد", baseCost: s.materialTotal, deltaPct: categoryShocks["material"] ?? 0 },
        { key: "labor", label: "العمالة", baseCost: s.laborTotal, deltaPct: categoryShocks["labor"] ?? 0 },
        { key: "equipment", label: "المعدات", baseCost: s.equipmentTotal, deltaPct: categoryShocks["equipment"] ?? 0 },
        { key: "subcontractor", label: "مقاولو الباطن", baseCost: s.subcontractorTotal, deltaPct: categoryShocks["subcontractor"] ?? 0 },
      ].filter((x) => x.baseCost > 0 || f.directCost === 0),
    });
  }, [snapshot, sensitivityMode, indirectBehavior, categoryShocks]);

  const reverseResult = useMemo(() => {
    if (!snapshot) return null;
    const parsedTarget = Number(targetSellingInput);
    if (!Number.isFinite(parsedTarget) || parsedTarget <= 0) return null;
    return computeReversePricing(snapshot, parsedTarget, {
      minProfitPct: Number(minProfitPctInput) || 0,
      allowRiskReduction: allowRiskCut,
    });
  }, [snapshot, targetSellingInput, minProfitPctInput, allowRiskCut]);

  const scenarioResults = useMemo(() => {
    if (!snapshot) return [];
    return persistedScenarios.map((sc) => ({
      record: sc,
      evalRes: evaluateScenarioLayer(snapshot, sc),
    }));
  }, [snapshot, persistedScenarios]);

  const optimizationOpportunities = useMemo(() => {
    if (!snapshot) return [];
    const topResources = computeParetoAnalysis(snapshot, "resources").rows.slice(0, 12);
    const alts: Array<{
      resourceKey: string;
      label: string;
      alternativeUnitPrice: number;
      specMatched: boolean;
      transportIncluded: boolean;
      sourceNote: string;
    }> = [];

    for (const q of rfqQuotes as any[]) {
      const prices = (q.unit_prices_json ?? {}) as Record<string, number>;
      for (const r of topResources) {
        const quotedPrice = Number(prices[r.key]);
        if (Number.isFinite(quotedPrice) && quotedPrice > 0) {
          alts.push({
            resourceKey: r.key,
            label: r.label,
            alternativeUnitPrice: quotedPrice,
            specMatched: true,
            transportIncluded: Number(q.transport_cost_sar ?? 0) >= 0,
            sourceNote: `عرض RFQ: ${q.supplier_name}`,
          });
        }
      }
    }

    for (const ev of priceEvidence as any[]) {
      const evPrice = Number(ev.unit_price ?? 0);
      if (evPrice <= 0) continue;
      const evDesc = String(ev.description_ar ?? ev.title_ar ?? "").trim().toLowerCase();
      const matched = topResources.find(
        (r) => evDesc && (r.label.toLowerCase().includes(evDesc) || evDesc.includes(r.label.toLowerCase())),
      );
      if (matched) {
        alts.push({
          resourceKey: matched.key,
          label: matched.label,
          alternativeUnitPrice: evPrice,
          specMatched: Boolean(ev.is_verified ?? true),
          transportIncluded: true,
          sourceNote: `دليل سعر تاريخي: ${ev.source_label || ev.supplier_name || "قاعدة المعرفة"}`,
        });
      }
    }

    return computeCostOptimizationOpportunities(snapshot, alts);
  }, [snapshot, rfqQuotes, priceEvidence]);

  const historicalGuidanceRows = useMemo(() => {
    if (!snapshot) return [];
    const topResources = computeParetoAnalysis(snapshot, "resources").rows.slice(0, 6);
    const evRows = priceEvidence as any[];
    return topResources.map((r) => {
      const matches: HistoricalPricePoint[] = evRows
        .filter((ev) => {
          const d = String(ev.description_ar ?? ev.title_ar ?? "").toLowerCase();
          return d && (r.label.toLowerCase().includes(d) || d.includes(r.label.toLowerCase()));
        })
        .map((ev) => ({
          projectName: String(ev.project_name || ev.source_label || "مشروع سابق"),
          city: String(ev.city || "المملكة"),
          recordedAt: String(ev.created_at || new Date().toISOString()),
          unitPrice: Number(ev.unit_price || 0),
          specNote: String(ev.specification || ev.unit || "—"),
        }))
        .filter((h) => h.unitPrice > 0);
      const currentUnit = snapshot.lineItems
        .flatMap((l) => l.resourceLines)
        .find((rl) => rl.resourceKey === r.key)?.unitPrice;
      return {
        resourceKey: r.key,
        label: r.label,
        currentUnitPrice: currentUnit ?? 0,
        guidance: computeHistoricalPriceGuidance(matches, currentUnit),
        recentHistory: matches.slice(0, 5),
      };
    });
  }, [snapshot, priceEvidence]);

  const finCalc = useMemo(() => {
    if (!snapshot) return null;
    const f = snapshot.financialSummary;
    return computeFinancialCalculators({
      directAndIndirectCost: f.totalEstimatedCost,
      sellingPrice: f.sellingPrice,
      fixedOverheadSar: Number(breakEvenFixedCost) || 0,
      annualFinancingRatePct: 8,
      paymentDelayMonths: Number(delayMonths) || 0,
    });
  }, [snapshot, breakEvenFixedCost, delayMonths]);

  if (!projectId || !snapshot) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <Card>
          <CardContent className="py-12 text-center space-y-3">
            <FolderPlus className="h-10 w-10 mx-auto text-muted-foreground" />
            <h2 className="text-lg font-bold">اختر مشروعاً لتفعيل مركز ذكاء التسعير</h2>
            <p className="text-xs text-muted-foreground">
              يقرأ المركز لقطة الحساب الموحدة من المقايسة وتحليل الأسعار دون تعديل أي سعر معتمد.
            </p>
            <Button asChild size="sm">
              <Link to="/projects">إدارة المشاريع</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const f = snapshot.financialSummary;

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-primary" />
            مركز ذكاء التسعير (Pricing Intelligence Center)
          </h1>
          <p className="text-xs text-muted-foreground">
            لقطة الحساب الموحدة: <span className="font-mono">{snapshot.inputHash}</span> · تغطية هوية الموارد:{" "}
            <span className="font-semibold">{snapshot.resourceCoverage.coveragePct}%</span>
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Badge variant="outline">سعر البيع: {fmtSAR(f.sellingPrice)}</Badge>
          <Badge variant={f.estimatedProfit >= 0 ? "default" : "destructive"}>
            الربح: {fmtSAR(f.estimatedProfit)} ({f.profitMarginPct}%)
          </Badge>
        </div>
      </div>

      {snapshot.validationWarnings.length > 0 && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
          {snapshot.validationWarnings.map((w, i) => (
            <div key={i} className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      <Tabs defaultValue="summary" className="space-y-4">
        <TabsList className="grid grid-cols-2 md:grid-cols-6 h-auto gap-1">
          <TabsTrigger value="summary" className="text-xs">01. الملخص والجودة</TabsTrigger>
          <TabsTrigger value="pareto" className="text-xs">02. باريتو ABC</TabsTrigger>
          <TabsTrigger value="sensitivity" className="text-xs">03. الحساسية</TabsTrigger>
          <TabsTrigger value="scenarios" className="text-xs">04. السيناريوهات</TabsTrigger>
          <TabsTrigger value="reverse" className="text-xs">05. التسعير العكسي</TabsTrigger>
          <TabsTrigger value="calculators" className="text-xs">06. التوفير والمالية</TabsTrigger>
        </TabsList>

        {/* 01. Executive Summary & Estimate Health Check */}
        <TabsContent value="summary" className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Card><CardHeader className="pb-1"><CardDescription>التكلفة المباشرة</CardDescription><CardTitle className="text-base">{fmtSAR(f.directCost)}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-1"><CardDescription>إجمالي التكلفة المقدرة</CardDescription><CardTitle className="text-base">{fmtSAR(f.totalEstimatedCost)}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-1"><CardDescription>الربح المقدر (Margin / Markup)</CardDescription><CardTitle className={`text-base ${f.estimatedProfit < 0 ? "text-destructive" : "text-emerald-500"}`}>{fmtSAR(f.estimatedProfit)} ({f.profitMarginPct}% / {f.markupOnCostPct}%)</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-1"><CardDescription>جودة التسعير الإجمالية</CardDescription><CardTitle className="text-base">{health?.overallScore ?? 0}%</CardTitle></CardHeader></Card>
          </div>

          {health && (
            <Card>
              <CardHeader>
                <CardTitle className="text-sm flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /> فحص صحة وجودة التسعير</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="rounded border p-2.5">اكتمال تسعير البنود: <strong>{health.pricingCompletenessPct}%</strong></div>
                <div className="rounded border p-2.5">تغطية عروض الموردين: <strong>{health.quoteCoveragePct}%</strong></div>
                <div className="rounded border p-2.5">صلاحية العروض: <strong>{health.quoteValidityPct}%</strong></div>
                <div className="rounded border p-2.5">بنود تحت التكلفة: <strong className={health.belowCostCount > 0 ? "text-destructive" : ""}>{health.belowCostCount}</strong></div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* 02. Pareto ABC */}
        <TabsContent value="pareto" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <div>
                <CardTitle className="text-sm">تحليل باريتو 80/20 وموثوقية الأسعار</CardTitle>
                <CardDescription className="text-xs">
                  فئة A ({pareto?.classACount ?? 0} عنصر) تمثل {pareto?.classASharePct ?? 0}% · موثوقية الأسعار الموزونة: {pareto?.weightedConfidenceScore ?? 0}%
                </CardDescription>
              </div>
              <Select value={paretoPerspective} onValueChange={(v) => setParetoPerspective(v as ParetoPerspective)}>
                <SelectTrigger className="w-48 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="items">حسب البنود (BOQ)</SelectItem>
                  <SelectItem value="resources">حسب الموارد</SelectItem>
                  <SelectItem value="divisions">حسب أقسام CSI</SelectItem>
                  <SelectItem value="suppliers">حسب الموردين</SelectItem>
                  <SelectItem value="risk">حسب التعرض للمخاطر</SelectItem>
                </SelectContent>
              </Select>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-muted">
                  <tr>
                    <th className="p-2">الفئة</th>
                    <th className="p-2">العنصر</th>
                    <th className="p-2">القيمة</th>
                    <th className="p-2">النسبة</th>
                    <th className="p-2">التراكمي</th>
                    <th className="p-2">الموثوقية</th>
                  </tr>
                </thead>
                <tbody>
                  {(pareto?.rows ?? []).slice(0, 40).map((r) => (
                    <tr key={r.key} className="border-t">
                      <td className="p-2"><Badge variant={r.abcClass === "A" ? "default" : "outline"}>{r.abcClass}</Badge></td>
                      <td className="p-2 font-medium">{r.label}</td>
                      <td className="p-2 tabular-nums">{fmtSAR(r.value)}</td>
                      <td className="p-2 tabular-nums">{r.sharePct}%</td>
                      <td className="p-2 tabular-nums">{r.cumulativePct}%</td>
                      <td className="p-2">{r.confidence}{r.unsupportedManualFlag ? " · يدوي" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* 03. Sensitivity Analysis (3 modes) */}
        <TabsContent value="sensitivity" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Sliders className="h-4 w-4 text-primary" /> محاكاة الحساسية بـ 3 أوضاع</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>وضع المحاكاة</Label>
                  <Select value={sensitivityMode} onValueChange={(v) => setSensitivityMode(v as SensitivityMode)}>
                    <SelectTrigger className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="fixed_selling_price">تثبيت سعر البيع (قياس تآكل الربح)</SelectItem>
                      <SelectItem value="fixed_profit_margin">تثبيت هامش الربح %</SelectItem>
                      <SelectItem value="fixed_profit_amount">تثبيت قيمة الربح بالريال</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>سلوك المصاريف غير المباشرة والمخاطر</Label>
                  <Select value={indirectBehavior} onValueChange={(v) => setIndirectBehavior(v as IndirectSensitivityBehavior)}>
                    <SelectTrigger className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="fixed">مبالغ ثابتة أثناء المحاكاة</SelectItem>
                      <SelectItem value="proportional">نسبة متغيرة مع المباشر</SelectItem>
                      <SelectItem value="hybrid">خليط (50% ثابت + 50% متغير)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {(["material", "labor", "equipment", "subcontractor"] as const).map((cat) => (
                  <div key={cat} className="rounded border p-2.5 space-y-1.5">
                    <Label>{cat === "material" ? "المواد" : cat === "labor" ? "العمالة" : cat === "equipment" ? "المعدات" : "الباطن"} (%)</Label>
                    <FormulaInput
                      value={categoryShocks[cat] ?? 0}
                      unitLabel="%"
                      onCommit={({ numericValue }) =>
                        setCategoryShocks((prev) => ({
                          ...prev,
                          [cat]: Math.max(-20, Math.min(30, numericValue)),
                        }))
                      }
                      onError={(msg) => toast.error(msg)}
                    />
                  </div>
                ))}
              </div>

              {sensitivity && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 rounded border p-3 bg-muted/30">
                  <div>فرق التكلفة: <strong>{fmtSAR(sensitivity.totalCostDelta)}</strong></div>
                  <div>البيع بعد المحاكاة: <strong>{fmtSAR(sensitivity.after.sellingPrice)}</strong></div>
                  <div>الربح بعد المحاكاة: <strong className={sensitivity.after.estimatedProfit < 0 ? "text-destructive" : "text-emerald-500"}>{fmtSAR(sensitivity.after.estimatedProfit)}</strong></div>
                  <div>الهامش بعد المحاكاة: <strong>{sensitivity.after.profitMarginPct}%</strong></div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* 04. Scenarios */}
        <TabsContent value="scenarios" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Layers className="h-4 w-4 text-primary" /> سيناريوهات التسعير المحفوظة (طبقات تعديل غير متلفة)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex flex-wrap gap-2 items-end">
                <div><Label>اسم السيناريو</Label><Input value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} placeholder="مثلاً: تنافسي" className="h-8 w-44 text-xs mt-1" /></div>
                <div className="space-y-1"><Label>نسبة الربح %</Label><FormulaInput value={newScenarioProfitPct === "" ? null : Number(newScenarioProfitPct)} unitLabel="%" onCommit={({ numericValue }) => setNewScenarioProfitPct(String(numericValue))} onError={(msg) => toast.error(msg)} className="w-32" /></div>
                <Button
                  size="sm"
                  disabled={savingScenario}
                  onClick={async () => {
                    if (!newScenarioName.trim() || !projectId) return;
                    try {
                      setSavingScenario(true);
                      await saveProjectScenarioDraft({
                        projectId,
                        tenderId: activeTenderId ?? null,
                        name: newScenarioName.trim(),
                        baseInputHash: snapshot.inputHash,
                        profitPctOverride: Number(newScenarioProfitPct) || 0,
                      });
                      setNewScenarioName("");
                      await qc.invalidateQueries({ queryKey: ["pi-scenarios", projectId, activeTenderId] });
                      toast.success("تم حفظ مسودة السيناريو بنجاح.");
                    } catch (err: any) {
                      toast.error(err?.message || "تعذر حفظ السيناريو");
                    } finally {
                      setSavingScenario(false);
                    }
                  }}
                >
                  {savingScenario ? "جاري الحفظ..." : "حفظ سيناريو"}
                </Button>
              </div>
              <div className="space-y-2">
                {scenarioResults.map(({ record, evalRes }) => (
                  <div key={record.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2.5">
                    <div className="flex items-center gap-2">
                      <strong>{record.name}</strong>
                      <Badge variant={record.status === "approved" ? "default" : "outline"}>
                        {record.status === "approved" ? `معتمد (rev ${record.revision})` : `مسودة (rev ${record.revision})`}
                      </Badge>
                      {evalRes.isStale && <Badge variant="destructive">البيانات تغيرت</Badge>}
                    </div>
                    <div className="flex items-center gap-3 tabular-nums">
                      <span>البيع: {fmtSAR(evalRes.metrics.sellingPrice)}</span>
                      <span>الربح: {fmtSAR(evalRes.metrics.estimatedProfit)} ({evalRes.metrics.profitMarginPct}%)</span>
                      {record.status !== "approved" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={evalRes.isStale || savingScenario}
                          onClick={async () => {
                            try {
                              setSavingScenario(true);
                              await approveProjectScenarioAtomic({
                                projectId: projectId!,
                                scenarioId: record.id,
                                expectedRevision: record.revision,
                                operationId: `op-${record.id}-rev${record.revision}`,
                                currentInputHash: snapshot.inputHash,
                              });
                              await qc.invalidateQueries({ queryKey: ["pi-scenarios", projectId, activeTenderId] });
                              toast.success("تم اعتماد السيناريو ذرياً مع تسجيل الإيصال.");
                            } catch (err: any) {
                              toast.error(err?.message || "تعذر اعتماد السيناريو");
                            } finally {
                              setSavingScenario(false);
                            }
                          }}
                        >
                          اعتماد السيناريو
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* 05. Reverse Pricing */}
        <TabsContent value="reverse" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Target className="h-4 w-4 text-primary" /> التسعير العكسي (Target Price)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div className="space-y-1">
                  <Label>السعر المستهدف (ريال)</Label>
                  <FormulaInput
                    value={targetSellingInput === "" ? null : Number(targetSellingInput)}
                    placeholder={String(Math.round(f.sellingPrice * 0.95))}
                    unitLabel="ر.س"
                    onCommit={({ numericValue }) => setTargetSellingInput(String(numericValue))}
                    onError={(msg) => toast.error(msg)}
                  />
                </div>
                <div className="space-y-1">
                  <Label>الحد الأدنى لهامش الربح %</Label>
                  <FormulaInput
                    value={minProfitPctInput === "" ? null : Number(minProfitPctInput)}
                    unitLabel="%"
                    onCommit={({ numericValue }) => setMinProfitPctInput(String(numericValue))}
                    onError={(msg) => toast.error(msg)}
                  />
                </div>
                <label className="flex items-center gap-2 pb-1">
                  <input type="checkbox" checked={allowRiskCut} onChange={(e) => setAllowRiskCut(e.target.checked)} />
                  <span>السماح بمراجعة مخصص المخاطر بقرار مستقل</span>
                </label>
              </div>
              {reverseResult && (
                <div className={`rounded border p-3 space-y-2 ${reverseResult.feasible ? "border-emerald-500/40 bg-emerald-500/5" : "border-destructive/50 bg-destructive/10"}`}>
                  <div className="font-bold flex items-center gap-2">
                    {reverseResult.feasible ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <TrendingDown className="h-4 w-4 text-destructive" />}
                    {reverseResult.feasible ? `تحقق السعر المستهدف: ${fmtSAR(reverseResult.achievedSellingPrice)} (الهامش ${reverseResult.newMetrics.profitMarginPct}%)` : reverseResult.rejectionReason}
                  </div>
                  {reverseResult.stepsApplied.map((st, idx) => (
                    <div key={idx}>• {st}</div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* 06. Cost Optimization & Financial Calculators */}
        <TabsContent value="calculators" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Calculator className="h-4 w-4 text-primary" /> الحاسبات المالية وقرارات التمويل</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label>المصروفات الثابتة للشركة (ريال)</Label><FormulaInput value={breakEvenFixedCost === "" ? null : Number(breakEvenFixedCost)} unitLabel="ر.س" onCommit={({ numericValue }) => setBreakEvenFixedCost(String(numericValue))} onError={(msg) => toast.error(msg)} /></div>
                <div className="space-y-1"><Label>تأخر تحصيل المستخلصات (أشهر)</Label><FormulaInput value={delayMonths === "" ? null : Number(delayMonths)} unitLabel="شهر" onCommit={({ numericValue }) => setDelayMonths(String(numericValue))} onError={(msg) => toast.error(msg)} /></div>
              </div>
              {finCalc && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 rounded border p-3 bg-muted/30">
                  <div>نقطة التعادل: <strong>{fmtSAR(finCalc.breakEvenRevenueSar)}</strong></div>
                  <div>أقصى خصم مسموح: <strong>{finCalc.maxSafeDiscountPct}%</strong></div>
                  <div>Margin / Markup: <strong>{finCalc.marginPct}% / {finCalc.markupPct}%</strong></div>
                  <div>تكلفة تأخر الدفعات: <strong>{fmtSAR(finCalc.paymentDelayCostSar)}</strong></div>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">فرص التوفير المتكافئة في المواصفات (Cost Optimization)</CardTitle>
              <CardDescription className="text-xs">
                تظهر هنا بدائل الموردين من <Link to="/enterprise-hub" className="underline text-primary">بوابة القرارات والموردين</Link> بعد التحقق من تكافؤ المواصفات وتكلفة النقل.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-xs">
              {optimizationOpportunities.length === 0 ? (
                <div className="text-muted-foreground">لا توجد بدائل معتمدة مطابقة للمواصفة مسجلة في عروض RFQ أو أدلة الأسعار بعد — أنشئ طلب RFQ من مركز القرارات والموردين.</div>
              ) : (
                <div className="space-y-2">
                  {optimizationOpportunities.map((o) => (
                    <div key={`${o.resourceKey}-${o.sourceNote}`} className="flex justify-between rounded border p-2">
                      <span>{o.label} ({o.sourceNote})</span>
                      <strong className="text-emerald-500">وفر {fmtSAR(o.potentialSavings)}</strong>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">ذاكرة الأسعار التاريخية للشركة (آخر 5 أسعار + تنبيه انحراف ±15%)</CardTitle>
              <CardDescription className="text-xs">
                تقارن أسعار أهم الموارد بأدلة الأسعار التاريخية المسجلة للشركة مع إظهار المدينة والمصدر ودرجة الانحراف.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-xs space-y-2">
              {historicalGuidanceRows.filter((h) => h.guidance).length === 0 ? (
                <div className="text-muted-foreground">لا توجد أدلة أسعار تاريخية مطابقة لأهم موارد المشروع حالياً.</div>
              ) : (
                historicalGuidanceRows
                  .filter((h) => h.guidance)
                  .map((h) => (
                    <div key={h.resourceKey} className="rounded border p-2.5 space-y-1">
                      <div className="flex flex-wrap justify-between gap-2">
                        <strong>{h.label}</strong>
                        <div className="flex items-center gap-2 tabular-nums">
                          <span>الحالي: {fmtSAR(h.currentUnitPrice)}</span>
                          <span>الاسترشادي الموزون: {fmtSAR(h.guidance!.weightedGuidancePrice)}</span>
                          <Badge variant={h.guidance!.isOutlier ? "destructive" : "outline"}>
                            {h.guidance!.deviationAlertPct != null ? `${h.guidance!.deviationAlertPct}%` : "مطابق"}
                          </Badge>
                        </div>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        النطاق ({fmtSAR(h.guidance!.minPrice)} – {fmtSAR(h.guidance!.maxPrice)}) · عدد العينات: {h.guidance!.sampleCount}
                      </div>
                    </div>
                  ))
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
