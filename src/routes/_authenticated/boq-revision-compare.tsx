import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  GitBranch,
  GitCompare,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { fmtSAR } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  BoqRevisionStore,
  buildInternalComparisonSummary,
  buildOwnerAllowlistedExport,
  type BoqDiffTag,
} from "@/lib/boq-revisions";

export const Route = createFileRoute("/_authenticated/boq-revision-compare")({
  head: () => ({
    meta: [{ title: "مقارنة إصدارات المقايسة — تقديري | BOQ Compare" }],
  }),
  component: BoqRevisionComparePage,
});

const TAG_LABELS: Record<BoqDiffTag, string> = {
  unchanged: "دون تغيير",
  description_changed: "تغير وصف",
  description_en_changed: "تغير وصف إنجليزي",
  spec_changed: "تغير فني",
  scope_boundary_changed: "تغير نطاق التوريد",
  general_condition_changed: "تغير شرط عام",
  unit_changed: "تغير وحدة",
  unit_converted: "وحدة محوّلة",
  quantity_changed: "تغير كمية",
  price_changed: "تغير سعر",
  pricing_method_changed: "تغير طريقة التسعير",
  analysis_changed: "تغير تحليل",
  supplier_changed: "تغير مورد",
  markup_changed: "تغير تحميلات/ربح",
  section_moved: "انتقل لقسم آخر",
  renumbered: "إعادة ترقيم",
  added: "بند جديد",
  deleted: "بند محذوف",
  zero_quantity: "كمية صفرية",
  unpriced: "غير مسعّر",
  included_in_other: "مشمول في بند آخر",
  optional_item: "بند اختياري",
  ambiguous_match: "مطابقة ملتبسة",
  needs_review: "يحتاج مراجعة",
};

function createDemoComparison() {
  const store = new BoqRevisionStore();
  const rev0 = store.createBaselineRevision({
    workspaceId: "demo-ws",
    projectId: "demo-project",
    tenderId: null,
    actorId: "engineer-1",
    items: [
      {
        itemCode: "03-01-01",
        section: "الخرسانة",
        descriptionAr: "توريد وصب خرسانة C35 بسماكة 20 سم",
        unit: "m3",
        quantity: 200,
        unitPrice: 480,
        directUnitCost: 390,
      },
      {
        itemCode: "03-02-01",
        section: "الحديد",
        descriptionAr: "توريد وتركيب حديد تسليح",
        unit: "ton",
        quantity: 100,
        unitPrice: 2800,
        directUnitCost: 2450,
      },
      {
        itemCode: "03-03-01",
        section: "ملاحق",
        descriptionAr: "بند محذوف في المراجعة الثانية",
        unit: "no",
        quantity: 10,
        unitPrice: 3600,
        directUnitCost: 3000,
      },
    ],
  });
  const rev1 = store.createRevision({
    sourceRevisionId: rev0.id,
    mode: "reprice_same",
    reason: "تعديل المالك REV.01 ومراجعة الأسعار",
    actorId: "engineer-1",
    actorWorkspaceId: "demo-ws",
    operationId: "demo-op-1",
  });
  // Apply reference §5 iron case (100 @ 2,800 -> 120 @ 2,700 = +56,000 qty, -12,000 price, +44,000 net)
  store.updateDraftItem({
    revisionId: rev1.id,
    itemCode: "03-02-01",
    patch: { quantity: 120, unitPrice: 2700 },
    actorId: "engineer-1",
    actorWorkspaceId: "demo-ws",
  });
  // Apply reference §4.2 concrete technical change (C35 20cm -> C40 25cm owner-supplied)
  store.updateDraftItem({
    revisionId: rev1.id,
    itemCode: "03-01-01",
    patch: { descriptionAr: "صب خرسانة C40 بسماكة 25 سم والخرسانة مقدمة من المالك" },
    actorId: "engineer-1",
    actorWorkspaceId: "demo-ws",
  });
  return { store, rev0, rev1: store.getRevision(rev1.id)! };
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function loadActiveComparison() {
  if (typeof window !== "undefined") {
    try {
      const raw = window.sessionStorage.getItem("taqdiri:pending_boq_compare");
      if (raw) {
        const parsed = JSON.parse(raw) as {
          fileName: string;
          projectId: string;
          tenderId: string | null;
          baseItems: any[];
          newItems: any[];
        };
        if (Array.isArray(parsed.newItems) && parsed.newItems.length > 0) {
          const store = new BoqRevisionStore();
          const rev0 = store.createBaselineRevision({
            workspaceId: "demo-ws",
            projectId: parsed.projectId || "active-project",
            tenderId: parsed.tenderId || null,
            actorId: "engineer-1",
            reason: "المقايسة الحالية في المشروع",
            items: parsed.baseItems,
          });
          const rev1 = store.createRevision({
            sourceRevisionId: rev0.id,
            mode: "owner_modified",
            reason: `ملف Excel جديد: ${parsed.fileName}`,
            ownerRef: parsed.fileName,
            actorId: "engineer-1",
            actorWorkspaceId: "demo-ws",
            operationId: `excel-cmp-${Date.now()}`,
            newOwnerItems: parsed.newItems,
          });
          return { store, rev0, rev1, sourceLabel: parsed.fileName };
        }
      }
    } catch {
      // Fallback to reference demo comparison if session payload is malformed
    }
  }
  return { ...createDemoComparison(), sourceLabel: null as string | null };
}

function BoqRevisionComparePage() {
  const demo = useMemo(() => loadActiveComparison(), []);
  const [reversed, setReversed] = useState(false);
  const [activeTab, setActiveTab] = useState("summary");

  const baseRev = reversed ? demo.rev1 : demo.rev0;
  const newRev = reversed ? demo.rev0 : demo.rev1;

  const cmp = useMemo(
    () =>
      demo.store.compareRevisions({
        baseRevisionId: baseRev.id,
        newRevisionId: newRev.id,
        actorWorkspaceId: "demo-ws",
      }),
    [demo.store, baseRev.id, newRev.id],
  );

  const v = cmp.variance;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <GitCompare className="h-5 w-5 text-primary" />
            مقارنة إصدارات المقايسة ({cmp.baseRevLabel} ← {cmp.newRevLabel})
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            تفسير الفروق المالية باتجاه (الجديد − القديم) وفصل الهوية الفنية عن صلاحية نقل السعر.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={() => setReversed((r) => !r)}>
            <ArrowLeftRight className="h-4 w-4 ms-1" />
            عكس الطرفين
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              downloadJson(
                `owner-export-${newRev.revLabel}.json`,
                buildOwnerAllowlistedExport(newRev),
              );
              toast.success("تم تصدير نسخة المالك المنقاة (خالية من التكلفة والربح والمعادلات).");
            }}
          >
            <ShieldCheck className="h-4 w-4 ms-1 text-emerald-600" />
            تصدير المالك الآمن
          </Button>
          <Button
            size="sm"
            onClick={() => {
              downloadJson(
                `internal-compare-${cmp.baseRevLabel}-vs-${cmp.newRevLabel}.json`,
                buildInternalComparisonSummary(cmp),
              );
              toast.success("تم تصدير تقرير المقارنة الداخلي.");
            }}
          >
            <Download className="h-4 w-4 ms-1" />
            تقرير داخلي
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link to="/boq-revisions">
              <GitBranch className="h-4 w-4 ms-1" />
              السجل
            </Link>
          </Button>
        </div>
      </div>

      {/* Reconciliation Banner */}
      <Card className={v.reconciled ? "border-emerald-500/40 bg-emerald-500/5" : "border-amber-500/40 bg-amber-500/5"}>
        <CardContent className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            {v.reconciled ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-600" />
            )}
            <span className="font-semibold">
              {v.reconciled
                ? "فحص الإقفال المالي متطابق حتى الهللة"
                : `يوجد فرق غير مفسر: ${fmtSAR(v.residual)}`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {v.isPartial ? <Badge variant="destructive">مقارنة جزئية</Badge> : null}
            <span className="font-mono text-muted-foreground">
              غير مسعّر: {v.unpricedCount} · ملتبس: {v.ambiguousCount}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Top Waterfall Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
        <Card><CardContent className="p-3"><div className="text-muted-foreground">الإجمالي المرجعي</div><div className="text-base font-bold font-mono">{fmtSAR(v.baseTotal)}</div></CardContent></Card>
        <Card><CardContent className="p-3"><div className="text-muted-foreground">أثر الكمية</div><div className="text-base font-bold font-mono text-sky-600">{v.quantityImpact >= 0 ? "+" : ""}{fmtSAR(v.quantityImpact)}</div></CardContent></Card>
        <Card><CardContent className="p-3"><div className="text-muted-foreground">أثر السعر</div><div className="text-base font-bold font-mono text-amber-600">{v.priceImpact >= 0 ? "+" : ""}{fmtSAR(v.priceImpact)}</div></CardContent></Card>
        <Card><CardContent className="p-3"><div className="text-muted-foreground">تغير النطاق / الإضافة</div><div className="text-base font-bold font-mono">{fmtSAR(v.scopeChangeImpact + v.additionImpact + v.deletionImpact)}</div></CardContent></Card>
        <Card><CardContent className="p-3"><div className="text-muted-foreground">صافي الفرق ({cmp.newRevLabel})</div><div className="text-base font-bold font-mono text-primary">{v.netVariance >= 0 ? "+" : ""}{fmtSAR(v.netVariance)}</div></CardContent></Card>
      </div>

      {/* 7 Comparison Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-3">
        <TabsList className="flex flex-wrap h-auto gap-1">
          <TabsTrigger value="summary">الملخص</TabsTrigger>
          <TabsTrigger value="items">البنود والتوصيف</TabsTrigger>
          <TabsTrigger value="analysis">التحليل التفصيلي</TabsTrigger>
          <TabsTrigger value="resources">الموارد والعروض</TabsTrigger>
          <TabsTrigger value="drivers">أسباب التغير</TabsTrigger>
          <TabsTrigger value="markups">التحميلات والربحية</TabsTrigger>
          <TabsTrigger value="files">الملفات والقرارات</TabsTrigger>
        </TabsList>

        <TabsContent value="summary">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">المقارنة الإجمالية (Waterfall)</CardTitle>
              <CardDescription className="text-xs">كل بند يفسر مرة واحدة فقط دون ازدواج بين أثر الكمية والسعر والإضافة والحذف.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs font-mono">
              <div className="flex justify-between border-b pb-1"><span>الأساس ({cmp.baseRevLabel})</span><span>{fmtSAR(v.baseTotal)}</span></div>
              <div className="flex justify-between"><span>+ أثر الكمية (Q1 − Q0) × P0</span><span>{fmtSAR(v.quantityImpact)}</span></div>
              <div className="flex justify-between"><span>+ أثر السعر Q1 × (P1 − P0)</span><span>{fmtSAR(v.priceImpact)}</span></div>
              <div className="flex justify-between"><span>+ الإضافات</span><span>{fmtSAR(v.additionImpact)}</span></div>
              <div className="flex justify-between"><span>+ المحذوفات</span><span>{fmtSAR(v.deletionImpact)}</span></div>
              <div className="flex justify-between"><span>+ تغير النطاق الفني</span><span>{fmtSAR(v.scopeChangeImpact)}</span></div>
              <div className="flex justify-between"><span>+ تسوية التقريب</span><span>{fmtSAR(v.roundingAdjustment)}</span></div>
              <div className="flex justify-between border-t pt-2 font-bold text-primary"><span>= الجديد ({cmp.newRevLabel})</span><span>{fmtSAR(v.newTotal)}</span></div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="items">
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 border-b">
                  <tr>
                    <th className="p-2 text-start">البند</th>
                    <th className="p-2 text-start">المرجعي ({cmp.baseRevLabel})</th>
                    <th className="p-2 text-start">الجديد ({cmp.newRevLabel})</th>
                    <th className="p-2 text-start">الوسوم المتعددة</th>
                    <th className="p-2 text-end">أثر الكمية</th>
                    <th className="p-2 text-end">أثر السعر</th>
                    <th className="p-2 text-end">الصافي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {cmp.groups.map((g) => (
                    <tr key={g.id} className="hover:bg-muted/20 align-top">
                      <td className="p-2 font-mono font-bold">
                        {g.newItems[0]?.itemCode || g.baseItems[0]?.itemCode}
                        {!g.rateTransferAllowed && g.rateTransferBlockReason ? (
                          <div className="text-[10px] font-sans font-normal text-amber-600 mt-0.5 max-w-[200px]">
                            {g.rateTransferBlockReason}
                          </div>
                        ) : null}
                      </td>
                      <td className="p-2 max-w-[220px]">{g.baseItems[0]?.descriptionAr || "—"}</td>
                      <td className="p-2 max-w-[220px]">{g.newItems[0]?.descriptionAr || "—"}</td>
                      <td className="p-2">
                        <div className="flex flex-wrap gap-1">
                          {g.diffTags.map((t) => (
                            <Badge key={t} variant={t === "needs_review" || t === "spec_changed" ? "destructive" : "secondary"} className="text-[10px]">
                              {TAG_LABELS[t] || t}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="p-2 text-end font-mono">{fmtSAR(g.quantityImpact)}</td>
                      <td className="p-2 text-end font-mono">{fmtSAR(g.priceImpact)}</td>
                      <td className="p-2 text-end font-mono font-bold">{fmtSAR(g.netDelta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="analysis">
          <Card><CardContent className="p-4 text-xs text-muted-foreground">عرض الفروق التفصيلية لمكونات تحليل الوحدة (المواد، العمالة، المعدات، الباطن، الجودة) متاح لكل بند مطابق.</CardContent></Card>
        </TabsContent>
        <TabsContent value="resources">
          <Card><CardContent className="p-4 text-xs text-muted-foreground">تظهر فروق عروض الأسعار والموردين وتواريخ الصلاحية مع الاحتفاظ بدليل المورد التاريخي دون استبداله.</CardContent></Card>
        </TabsContent>
        <TabsContent value="drivers">
          <Card>
            <CardContent className="p-4 grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              {Object.entries(cmp.tagCounts).map(([tag, count]) => (
                <div key={tag} className="rounded border p-2 flex items-center justify-between">
                  <span>{TAG_LABELS[tag as BoqDiffTag] || tag}</span>
                  <Badge variant="outline" className="font-mono">{count}</Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="markups">
          <Card>
            <CardContent className="p-4 text-xs space-y-1 font-mono">
              <div className="flex justify-between"><span>فرق الضريبة (VAT)</span><span>{fmtSAR(v.vatVariance)}</span></div>
              <div className="flex justify-between font-bold"><span>الفرق الإجمالي شامل الضريبة</span><span>{fmtSAR(v.grossVariance)}</span></div>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="files">
          <Card>
            <CardContent className="p-4 text-xs space-y-1.5">
              <div>بصمة المرجعي ({cmp.baseRevLabel}): <span className="font-mono text-muted-foreground">{cmp.baseContentHash}</span></div>
              <div>بصمة الجديد ({cmp.newRevLabel}): <span className="font-mono text-muted-foreground">{cmp.newContentHash}</span></div>
              <div>حالة المقارنة: <Badge variant="secondary">{cmp.status}</Badge></div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
