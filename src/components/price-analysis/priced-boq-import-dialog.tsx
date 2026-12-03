import { readBoqScope } from "@/lib/boq-scope-read";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Upload, CheckCircle2, AlertTriangle, PlusCircle } from "lucide-react";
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
import { useActiveProjectId, useActiveTenderId } from "@/lib/active-project";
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
import { saveColumnMappingOverride, type ColumnSemanticRole } from "@/lib/boq-format-generalizer";

type WizardStage = "read_file" | "load_study" | "match" | "reconcile" | "approve";

const STAGES: Array<{ id: WizardStage; label: string }> = [
  { id: "read_file", label: "1. قراءة الملف" },
  { id: "load_study", label: "2. بنود الدراسة" },
  { id: "match", label: "3. المطابقة" },
  { id: "reconcile", label: "4. مصالحة التكلفة" },
  { id: "approve", label: "5. اعتماد" },
];

const STATUS_META: Record<PricedItemClassification, { label: string; cls: string }> = {
  detail_matched: { label: "تفصيل مطابق", cls: "bg-emerald-500/10 text-emerald-700 border-emerald-500/30" },
  category_summary: { label: "تكلفة مجمعة حسب الفئة", cls: "bg-sky-500/10 text-sky-700 border-sky-500/30" },
  selling_only: { label: "فئة بيع فقط", cls: "bg-violet-500/10 text-violet-700 border-violet-500/30" },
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
  const [stage, setStage] = useState<WizardStage>("read_file");
  const [inspection, setInspection] = useState<PricedBoqInspectionResult | null>(null);
  const [reconciled, setReconciled] = useState<ReconciledPricedBoqRow[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [pricedFileName, setPricedFileName] = useState("");
  const [ownerFileName, setOwnerFileName] = useState("");
  const [ownerBytes, setOwnerBytes] = useState<Uint8Array | undefined>(undefined);
  const [pricedBytes, setPricedBytes] = useState<Uint8Array | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [localStudyItems, setLocalStudyItems] = useState<ProjectBoqCandidate[]>(boqItems);
  const pricedInputRef = useRef<HTMLInputElement | null>(null);
  const ownerInputRef = useRef<HTMLInputElement | null>(null);
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  const tenderId = useActiveTenderId();

  useEffect(() => {
    setLocalStudyItems(boqItems);
  }, [boqItems]);

  // Clear stale preview state when project or tender scope changes
  useEffect(() => {
    setInspection(null);
    setReconciled([]);
    setSelectedKeys(new Set());
    setStage("read_file");
    setError(null);
  }, [projectId, tenderId]);

  const rowKey = (r: ReconciledPricedBoqRow) => `${r.extracted.sheetName}::${r.extracted.row}::${r.extracted.code}`;

  const runInspect = async (
    pBytes: Uint8Array,
    oBytes?: Uint8Array,
    overrideStudyItems?: ProjectBoqCandidate[],
  ) => {
    setError(null);
    setStage("read_file");
    try {
      const result = await parsePricedBoqAnalysisWorkbook({
        pricedBytes: pBytes,
        ...(oBytes ? { ownerBytes: oBytes } : {}),
      });
      if (result.items.length === 0) {
        throw new Error(
          "لم يتم التعرّف على صفوف مقايسة مسعّرة (راجع عناوين رقم البند والكمية والتكلفة المباشرة أو أعمدة فئات التكلفة مع الإجمالي).",
        );
      }
      if (!projectId) throw new Error("اختر مشروعاً أولاً");
      setStage("load_study");
      const activeStudy = overrideStudyItems ?? localStudyItems;
      const paExisting = await readBoqScope("price_analysis_items", "boq_item_id,tender_id", projectId, tenderId);
      const existingIds = new Set(
        ((paExisting as Array<{ boq_item_id: string }> | null) ?? []).map((x) => x.boq_item_id),
      );
      setStage("match");
      const rows = reconcilePricedBoqWithProject({
        inspection: result,
        boqItems: activeStudy,
        existingAnalysisItemIds: existingIds,
      });
      setInspection(result);
      setReconciled(rows);
      setStage("reconcile");
      const defaults = new Set<string>();
      for (const r of rows) {
        if (r.eligibleForSave) defaults.add(rowKey(r));
      }
      setSelectedKeys(defaults);
    } catch (err) {
      setInspection(null);
      setReconciled([]);
      setError((err as Error).message);
    }
  };

  // Allows importing the extracted owner BOQ items directly when the active study is empty
  const seedStudyFromFileMut = useMutation({
    mutationFn: async () => {
      if (!projectId || !inspection) throw new Error("اقرأ الملف واختر المشروع أولاً");
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");

      const toInsert = inspection.items.map((it, idx) => ({
        project_id: projectId,
        tender_id: tenderId || null,
        user_id: userId,
        item_no: it.code,
        description_ar: it.description || it.code,
        unit: it.unit || "وحدة",
        quantity: it.quantity,
        sheet_name: it.sheetName,
        excel_row_index: it.row,
        is_group: false,
        level: 1,
        sort_order: idx + 1,
      }));
      const { data: inserted, error: insErr } = await estimationClient
        .from("boq_items")
        .insert(toInsert as any)
        .select("id, item_no, description_ar, unit, quantity, sheet_name, tender_id, is_group");
      if (insErr) throw insErr;
      return (inserted as ProjectBoqCandidate[] | null) ?? [];
    },
    onSuccess: async (insertedRows) => {
      setLocalStudyItems(insertedRows);
      await qc.invalidateQueries({ queryKey: ["boq_items", projectId] });
      toast.success(`تم استيراد ${insertedRows.length} بند مالك إلى الدراسة وجارٍ إعادة المطابقة تلقائياً.`);
      if (pricedBytes) {
        await runInspect(pricedBytes, ownerBytes, insertedRows);
      }
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const applyMut = useMutation({
    mutationFn: async () => {
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");
      if (!projectId) throw new Error("اختر مشروعاً أولاً");
      const approvedRows = reconciled.filter((r) => r.eligibleForSave && selectedKeys.has(rowKey(r)));
      if (approvedRows.length === 0) {
        throw new Error("اختر بنداً واحداً صالحاً للحفظ على الأقل.");
      }
      setStage("approve");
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

  const studyLeafCount = localStudyItems.filter((b) => !b.is_group).length;
  const matchedCount = reconciled.filter((r) => r.matchedBoqItem !== null).length;
  const eligibleCount = reconciled.filter((r) => r.eligibleForSave).length;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!projectId}>
          <FileSpreadsheet className="h-4 w-4 text-primary" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" dir="rtl">
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            معاينة واعتماد تحليلات المقايسة المسعّرة (Excel / فيفا)
          </DialogTitle>
          <DialogDescription>
            يتتبع المحلل مراجع الخلايا والصيغ وموارد التفصيل بدقة لكل بند، ويطبّق بوابة مالية موحدة قبل الاعتماد والحفظ.
          </DialogDescription>
        </DialogHeader>

        {/* Stage Indicator */}
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {STAGES.map((s) => (
            <Badge key={s.id} variant={stage === s.id ? "default" : "outline"}>
              {s.label}
            </Badge>
          ))}
        </div>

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
          <div className="flex items-center justify-between gap-2 p-2.5 rounded border border-destructive/40 bg-destructive/10 text-destructive text-xs">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            {pricedBytes && (
              <Button type="button" size="sm" variant="outline" onClick={() => runInspect(pricedBytes, ownerBytes)}>
                إعادة المحاولة
              </Button>
            )}
          </div>
        )}

        {inspection && (
          <div className="space-y-3">
            {/* Independent Counters */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="outline">الأوراق: {inspection.recognizedSheetsCount}</Badge>
              <Badge variant="outline">المستخرج من الملف: {inspection.items.length}</Badge>
              <Badge variant="outline">الموجود بالدراسة: {studyLeafCount}</Badge>
              <Badge variant="outline" className="text-sky-700">المطابق: {matchedCount}</Badge>
              <Badge variant="outline" className="text-emerald-700">الصالح للحفظ: {eligibleCount}</Badge>
              <Badge variant="outline" className={STATUS_META.detail_matched.cls}>
                تفصيل مطابق: {inspection.counts.detail_matched}
              </Badge>
              <Badge variant="outline" className={STATUS_META.category_summary.cls}>
                مجمّع فئات: {inspection.counts.category_summary}
              </Badge>
              <Badge variant="outline" className={STATUS_META.selling_only.cls}>
                بيع فقط: {inspection.counts.selling_only}
              </Badge>
              <Badge variant="outline" className={STATUS_META.needs_review.cls}>
                تحتاج مراجعة: {inspection.counts.needs_review}
              </Badge>
            </div>

            {/* Ambiguity & Saved Column Mapping Override */}
            {inspection.discoveredBlocks.some((b) => b.ambiguities.length > 0) && (
              <div className="p-2.5 rounded-lg border border-sky-500/40 bg-sky-500/5 text-xs space-y-2">
                <div className="font-semibold text-sky-900">
                  تعارض/غموض في دور عمود — اختر التفسير المعتمد ليُحفظ ببصمة القالب:
                </div>
                {inspection.discoveredBlocks.flatMap((blk) =>
                  blk.ambiguities.map((amb) => (
                    <div key={`${blk.structuralFingerprint}-${amb.columnLetter}`} className="flex flex-wrap items-center gap-2">
                      <span>
                        ورقة <b>{blk.sheetName}</b> · عمود <b>{amb.columnLetter}</b> ({amb.headerLabel}) · عينة: <b>{String(amb.sampleValue ?? "—")}</b>
                      </span>
                      {([amb.interpretationA, amb.interpretationB] as ColumnSemanticRole[]).map((role) => (
                        <Button
                          key={role}
                          type="button"
                          size="sm"
                          variant={blk.columns[role] === amb.columnLetter ? "default" : "outline"}
                          className="h-6 px-2 text-[11px]"
                          onClick={async () => {
                            const nextOv: Partial<Record<ColumnSemanticRole, string>> = {
                              [role]: amb.columnLetter,
                            };
                            if (role === "direct_unit") nextOv.selling_rate = "";
                            saveColumnMappingOverride({
                              fingerprint: blk.structuralFingerprint,
                              sheetName: blk.sheetName,
                              overrides: nextOv,
                              savedAt: new Date().toISOString(),
                            });
                            toast.success("تم حفظ خريطة العمود لهذه البصمة وإعادة الفحص");
                            if (pricedBytes) await runInspect(pricedBytes, ownerBytes);
                          }}
                        >
                          {role === "selling_rate" ? "فئة بيع (Selling Rate)" : "تكلفة مباشرة (Direct Cost)"}
                        </Button>
                      ))}
                    </div>
                  )),
                )}
              </div>
            )}

            {/* Empty Study Recovery Banner */}
            {studyLeafCount === 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs">
                <div>
                  <div className="font-semibold text-amber-800">لا توجد بنود مالك في هذه الدراسة حالياً</div>
                  <div className="text-muted-foreground">
                    يمكنك استيراد بنود المالك ({inspection.items.length} بنداً عبر {inspection.recognizedSheetsCount} ورقة) إلى هذه الدراسة ثم إعادة المطابقة تلقائياً.
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => seedStudyFromFileMut.mutate()}
                  disabled={seedStudyFromFileMut.isPending}
                  className="gap-1.5"
                >
                  <PlusCircle className="h-3.5 w-3.5" />
                  {seedStudyFromFileMut.isPending ? "جاري الاستيراد..." : "استيراد بنود المالك إلى هذه الدراسة"}
                </Button>
              </div>
            )}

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
                      if (r.eligibleForSave) all.add(rowKey(r));
                    }
                    setSelectedKeys(all);
                  }}
                >
                  تحديد كل الصالح للحفظ ({eligibleCount})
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
                    <th className="p-2 text-left">مباشر Excel</th>
                    <th className="p-2 text-left">مباشر الموارد</th>
                    <th className="p-2 text-left">فرق التحليل</th>
                    <th className="p-2 text-left">مباشر الدراسة</th>
                    <th className="p-2 text-left">بيع مقترح</th>
                    <th className="p-2 text-right">الأهلية والمطابقة</th>
                  </tr>
                </thead>
                <tbody>
                  {reconciled.map((r) => {
                    const k = rowKey(r);
                    const meta = STATUS_META[r.extracted.classification];
                    return (
                      <tr key={k} className="border-t hover:bg-muted/20">
                        <td className="p-2">
                          <input
                            type="checkbox"
                            disabled={!r.eligibleForSave}
                            checked={r.eligibleForSave && selectedKeys.has(k)}
                            onChange={(e) => {
                              if (!r.eligibleForSave) return;
                              const next = new Set(selectedKeys);
                              if (e.target.checked) next.add(k);
                              else next.delete(k);
                              setSelectedKeys(next);
                            }}
                          />
                        </td>
                        <td className="p-2">
                          <div className="font-mono font-semibold">{r.extracted.code}</div>
                          <div className="text-[11px] text-muted-foreground truncate max-w-[200px]">
                            {r.extracted.sheetName} · {r.extracted.description}
                          </div>
                        </td>
                        <td className="p-2">
                          <Badge variant="outline" className={meta.cls}>{meta.label}</Badge>
                          {r.extracted.flags.length > 0 && (
                            <div className="text-[10px] text-amber-700 mt-0.5">
                              {r.extracted.traceStopReason || r.extracted.flags.join(", ")}
                            </div>
                          )}
                        </td>
                        <td className="p-2 font-mono">{r.proposedResources.length}</td>
                        <td className="p-2 text-left font-mono">
                          {r.extracted.directUnitCost != null ? fmtSAR(r.extracted.directUnitCost) : "—"}
                        </td>
                        <td className="p-2 text-left font-mono font-semibold">
                          <div>{fmtSAR(r.proposedDirectUnit)}</div>
                          {Math.abs(r.directDiscrepancy) > 0.01 && (
                            <div className="text-[10px] text-amber-700 font-normal">
                              فرق: {fmtSAR(r.directDiscrepancy)} (أثر: {fmtSAR(r.directDiscrepancyImpactSar)})
                            </div>
                          )}
                        </td>
                        <td className="p-2 text-left">
                          {r.extracted.directUnitCost == null ? "—" : (
                            <details>
                              <summary className="cursor-pointer font-mono">{fmtSAR(r.extracted.directUnitCost - r.proposedDirectUnit)}</summary>
                              <div className="min-w-56 space-y-1 text-right text-[11px]">
                                <div>{r.extracted.directSource ? `${r.extracted.directSource.sheet}!${r.extracted.directSource.cell}` : "المباشر محسوب من فئات المصدر"}</div>
                                {r.extracted.directSource?.formula && <div dir="ltr" className="break-all">={r.extracted.directSource.formula}</div>}
                                {r.extracted.resources.map((resource, index) => (
                                  <div key={`${resource.sourceCell}-${index}`}>
                                    {resource.description} · {resource.sourceCell} · {fmtSAR(resource.amount)}
                                    {resource.amountFormula && <div dir="ltr" className="break-all">={resource.amountFormula}</div>}
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                        </td>
                        <td className="p-2 text-left font-mono">
                          {r.originalDirectUnit != null ? fmtSAR(r.originalDirectUnit) : "لا يوجد بند مقابل"}
                        </td>
                        <td className="p-2 text-left font-mono text-primary">{fmtSAR(r.proposedSellingUnit)}</td>
                        <td className="p-2">
                          {r.eligibleForSave ? (
                            <span className="text-emerald-700 font-medium">
                              صالح ({r.hasExistingAnalysis ? "يستبدل القائم" : "جديد"})
                            </span>
                          ) : (
                            <span className="text-amber-700 text-[11px]">
                              {r.ineligibleReason || "غير مؤهل"}
                            </span>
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
