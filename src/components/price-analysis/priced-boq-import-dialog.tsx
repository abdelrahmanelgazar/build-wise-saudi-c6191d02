import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Upload, CheckCircle2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useActiveProjectId } from "@/lib/active-project";
import { estimationClient } from "@/lib/estimation-client";
import { fmtSAR } from "@/lib/format";
import {
  applyPricedBoqAnalysesToProject,
  parsePricedBoqAnalysisWorkbook,
  reconcilePricedBoqWithProject,
  type PricedBoqInspectionResult,
  type PricedItemClassification,
  type ProjectBoqCandidate,
  type ReconciledPricedBoqRow,
} from "@/lib/priced-boq-analysis-importer";

const STATUS_META: Record<PricedItemClassification, { label: string; cls: string }> = {
  detail_matched: { label: "تفصيل مطابق", cls: "bg-emerald-500/10 text-emerald-700 border-emerald-500/30" },
  category_summary: { label: "تكلفة مجمعة حسب الفئة", cls: "bg-sky-500/10 text-sky-700 border-sky-500/30" },
  needs_review: { label: "تحتاج مراجعة", cls: "bg-amber-500/10 text-amber-700 border-amber-500/30" },
  no_analysis: { label: "بدون تحليل", cls: "bg-muted text-muted-foreground border-border" },
};

export function PricedBoqImportDialog({
  boqItems,
  triggerLabel = "استيراد تحليلات مقايسة مسعّرة",
}: {
  boqItems: ProjectBoqCandidate[];
  triggerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [inspection, setInspection] = useState<PricedBoqInspectionResult | null>(null);
  const [reconciled, setReconciled] = useState<ReconciledPricedBoqRow[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [pricedFileName, setPricedFileName] = useState("");
  const [ownerFileName, setOwnerFileName] = useState("");
  const [ownerBytes, setOwnerBytes] = useState<Uint8Array | undefined>(undefined);
  const [pricedBytes, setPricedBytes] = useState<Uint8Array | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const pricedInputRef = useRef<HTMLInputElement | null>(null);
  const ownerInputRef = useRef<HTMLInputElement | null>(null);
  const qc = useQueryClient();
  const projectId = useActiveProjectId();

  const rowKey = (r: ReconciledPricedBoqRow) => `${r.extracted.sheetName}::${r.extracted.row}::${r.extracted.code}`;

  const runInspect = async (pBytes: Uint8Array, oBytes?: Uint8Array) => {
    setError(null);
    try {
      const result = await parsePricedBoqAnalysisWorkbook({
        pricedBytes: pBytes,
        ...(oBytes ? { ownerBytes: oBytes } : {}),
      });
      if (result.items.length === 0) {
        throw new Error("لم يتم التعرّف على صفوف مقايسة مسعّرة (تأكد من وجود عمود COMPANY MARK-UP وبنود بكميات رقمية).");
      }
      if (!projectId) throw new Error("اختر مشروعاً أولاً");
      const { data: paExisting } = await estimationClient
        .from("price_analysis_items")
        .select("boq_item_id")
        .eq("project_id", projectId);
      const existingIds = new Set(
        ((paExisting as Array<{ boq_item_id: string }> | null) ?? []).map((x) => x.boq_item_id),
      );
      const rows = reconcilePricedBoqWithProject({
        inspection: result,
        boqItems,
        existingAnalysisItemIds: existingIds,
      });
      setInspection(result);
      setReconciled(rows);
      const defaults = new Set<string>();
      for (const r of rows) {
        if (
          r.matchedBoqItem &&
          r.proposedResources.length > 0 &&
          (r.extracted.classification === "detail_matched" || r.extracted.classification === "category_summary")
        ) {
          defaults.add(rowKey(r));
        }
      }
      setSelectedKeys(defaults);
    } catch (err) {
      setInspection(null);
      setReconciled([]);
      setError((err as Error).message);
    }
  };

  const applyMut = useMutation({
    mutationFn: async () => {
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");
      const approvedRows = reconciled.filter((r) => selectedKeys.has(rowKey(r)));
      if (approvedRows.length === 0) {
        throw new Error("اختر بنداً واحداً مطابقاً على الأقل للاعتماد والحفظ.");
      }
      if (!projectId) throw new Error("اختر مشروعاً أولاً");
      return applyPricedBoqAnalysesToProject({
        projectId,
        userId,
        approvedRows,
        replaceExisting,
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["price_analysis", projectId] });
      qc.invalidateQueries({ queryKey: ["boq_items", projectId] });
      qc.invalidateQueries({ queryKey: ["boq_item_coverage", projectId] });
      toast.success(`تم اعتماد وحفظ تحليل ${res.appliedCount} بند في المشروع (تخطي ${res.skippedCount}).`);
      setOpen(false);
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const matchedCount = reconciled.filter((r) => r.matchedBoqItem !== null).length;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!projectId || boqItems.length === 0}>
          <FileSpreadsheet className="h-4 w-4 text-primary" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            معاينة واعتماد تحليلات المقايسة المسعّرة (Excel / فيفا)
          </DialogTitle>
          <DialogDescription>
            يستخرج الفاحص مراجع الخلايا والصيغ وموارد التحليل من أوراق التفصيل، ويقارنها ببنود المشروع قبل الاعتماد والحفظ.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 border rounded-lg p-3 bg-muted/20">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">1. ملف المقايسة المسعّرة (.xlsx) *</Label>
            <div className="flex items-center gap-2">
              <Input
                ref={pricedInputRef}
                type="file"
                accept=".xlsx,.xlsm"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const bytes = new Uint8Array(await f.arrayBuffer());
                  setPricedBytes(bytes);
                  setPricedFileName(f.name);
                  await runInspect(bytes, ownerBytes);
                }}
              />
              <Button type="button" variant="outline" size="sm" onClick={() => pricedInputRef.current?.click()}>
                <Upload className="h-3.5 w-3.5 ml-1.5" />
                {pricedFileName || "اختر ملف المقايسة المسعّرة"}
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">2. أصل المالك للمقارنة (اختياري — يكشف أي تعديل ببيانات المالك)</Label>
            <div className="flex items-center gap-2">
              <Input
                ref={ownerInputRef}
                type="file"
                accept=".xlsx,.xlsm"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const bytes = new Uint8Array(await f.arrayBuffer());
                  setOwnerBytes(bytes);
                  setOwnerFileName(f.name);
                  if (pricedBytes) await runInspect(pricedBytes, bytes);
                }}
              />
              <Button type="button" variant="outline" size="sm" onClick={() => ownerInputRef.current?.click()}>
                <Upload className="h-3.5 w-3.5 ml-1.5" />
                {ownerFileName || "اختر أصل المالك (اختياري)"}
              </Button>
            </div>
          </div>
        </div>

        {error && (
          <div className="flex items-center gap-2 p-2.5 rounded border border-destructive/40 bg-destructive/10 text-destructive text-xs">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {inspection && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="outline">الأوراق المتعرّف عليها: {inspection.recognizedSheetsCount}</Badge>
              <Badge variant="outline">إجمالي البنود: {inspection.items.length}</Badge>
              <Badge variant="outline" className="text-emerald-700">مطابق بالمشروع: {matchedCount}</Badge>
              <Badge variant="outline" className={STATUS_META.detail_matched.cls}>
                تفصيل مطابق: {inspection.counts.detail_matched}
              </Badge>
              <Badge variant="outline" className={STATUS_META.category_summary.cls}>
                مجمّع حسب الفئة: {inspection.counts.category_summary}
              </Badge>
              <Badge variant="outline" className={STATUS_META.needs_review.cls}>
                تحتاج مراجعة: {inspection.counts.needs_review}
              </Badge>
            </div>

            <div className="flex items-center justify-between text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                <span>تأكيد استبدال التحليل القائم للبنود المحددة</span>
              </label>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const all = new Set<string>();
                    for (const r of reconciled) {
                      if (r.matchedBoqItem && r.proposedResources.length > 0) all.add(rowKey(r));
                    }
                    setSelectedKeys(all);
                  }}
                >
                  تحديد كل المطابق
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedKeys(new Set())}>
                  إلغاء التحديد
                </Button>
              </div>
            </div>

            <div className="border rounded-lg overflow-x-auto max-h-80">
              <table className="w-full text-xs">
                <thead className="bg-muted/50 sticky top-0">
                  <tr>
                    <th className="p-2 text-right">اعتماد</th>
                    <th className="p-2 text-right">الورقة / البند</th>
                    <th className="p-2 text-right">الحالة</th>
                    <th className="p-2 text-right">الموارد</th>
                    <th className="p-2 text-left">مباشر حالي</th>
                    <th className="p-2 text-left">مباشر مقترح</th>
                    <th className="p-2 text-left">بيع مقترح</th>
                    <th className="p-2 text-right">المطابقة بالمشروع</th>
                  </tr>
                </thead>
                <tbody>
                  {reconciled.map((r) => {
                    const k = rowKey(r);
                    const meta = STATUS_META[r.extracted.classification];
                    const canSelect = Boolean(r.matchedBoqItem && r.proposedResources.length > 0);
                    return (
                      <tr key={k} className="border-t hover:bg-muted/20">
                        <td className="p-2">
                          <input
                            type="checkbox"
                            disabled={!canSelect}
                            checked={selectedKeys.has(k)}
                            onChange={(e) => {
                              const next = new Set(selectedKeys);
                              if (e.target.checked) next.add(k);
                              else next.delete(k);
                              setSelectedKeys(next);
                            }}
                          />
                        </td>
                        <td className="p-2">
                          <div className="font-mono font-semibold">{r.extracted.code}</div>
                          <div className="text-[11px] text-muted-foreground truncate max-w-[220px]">
                            {r.extracted.sheetName} · {r.extracted.description}
                          </div>
                        </td>
                        <td className="p-2">
                          <Badge variant="outline" className={meta.cls}>{meta.label}</Badge>
                          {r.extracted.flags.length > 0 && (
                            <div className="text-[10px] text-amber-700 mt-0.5">{r.extracted.flags.join(", ")}</div>
                          )}
                        </td>
                        <td className="p-2 font-mono">{r.proposedResources.length}</td>
                        <td className="p-2 text-left font-mono">{fmtSAR(r.originalDirectUnit)}</td>
                        <td className="p-2 text-left font-mono font-semibold">{fmtSAR(r.proposedDirectUnit)}</td>
                        <td className="p-2 text-left font-mono text-primary">{fmtSAR(r.proposedSellingUnit)}</td>
                        <td className="p-2">
                          {r.matchedBoqItem ? (
                            <span className="text-emerald-700 font-medium">
                              مطابق ({r.hasExistingAnalysis ? "يستبدل القائم" : "جديد"})
                            </span>
                          ) : (
                            <span className="text-muted-foreground">غير مطابق ببنود المشروع</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button>
          <Button
            onClick={() => applyMut.mutate()}
            disabled={selectedKeys.size === 0 || applyMut.isPending}
            className="gap-1.5"
          >
            <CheckCircle2 className="h-4 w-4" />
            {applyMut.isPending ? "جاري الحفظ..." : `اعتماد وحفظ المحدد (${selectedKeys.size})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
