import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  Eye,
  Layers,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CSI_DIVISIONS } from "@/lib/csi-divisions";
import { getAllBreakdownTemplates, type BreakdownResourceType } from "@/lib/breakdown-library";
import { isReusableMaterialResource } from "@/lib/estimation-calc";
import { FormulaBar, FormulaInput, type FormulaRefOption } from "@/components/formula/formula-components";
import {
  COLUMN_BY_FIELD,
  FIELD_COLUMN_MAP,
  FORMULA_ENGINE_VERSION,
  evaluateUnifiedFormula,
  type FormulaEvalResult,
  type FormulaFieldKey,
  type RowFormulaMap,
} from "@/lib/formula-engine";
import {
  computeSingleDraftLineCost,
  computeTemplateDraftCosts,
  convertTemplateToDraft,
  diffTemplateDrafts,
  loadSavedTemplateDraftAsync,
  mergeSubAssemblyIntoDraft,
  resolveTemplateById,
  saveTemplateDraftAtomic,
  type TemplateDraftRecord,
  type TemplateResourceDraftLine,
} from "@/lib/template-draft-engine";
import { useLanguage } from "@/lib/i18n";
import { fmtNumber, fmtSAR } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ShoppingBag } from "lucide-react";
import { TemplateQuotePickerDialog } from "@/components/price-analysis/template-quote-picker-dialog";

const searchSchema = z.object({
  mode: z.enum(["edit", "duplicate", "new"]).optional(),
});

export const Route = createFileRoute("/_authenticated/item-breakdown-library_/edit/$templateId")({
  validateSearch: searchSchema,
  head: () => ({
    meta: [{ title: "محرر نماذج المكتبة — تقديري | Template Editor" }],
  }),
  component: LibraryTemplateEditorPage,
});

const CATEGORY_ORDER: Array<{ key: BreakdownResourceType; labelAr: string; labelEn: string }> = [
  { key: "material", labelAr: "المواد الأساسية والإكسسوارات", labelEn: "Materials & Accessories" },
  { key: "equipment", labelAr: "المعدات", labelEn: "Equipment" },
  { key: "labor", labelAr: "العمالة", labelEn: "Labor" },
  { key: "subcontractor", labelAr: "مقاولو الباطن", labelEn: "Subcontractors" },
  { key: "quality_control", labelAr: "الاختبارات وضبط الجودة", labelEn: "QA / QC Testing" },
];

function LibraryTemplateEditorPage() {
  const { templateId } = Route.useParams();
  const { mode = "edit" } = Route.useSearch();
  const navigate = useNavigate();
  const { language } = useLanguage();
  const isEn = language === "en";

  const [draft, setDraft] = useState<TemplateDraftRecord | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<TemplateResourceDraftLine[][]>([]);
  const [redoStack, setRedoStack] = useState<TemplateResourceDraftLine[][]>([]);
  const [trialQty, setTrialQty] = useState<number>(1);
  const [collapsedCats, setCollapsedCats] = useState<Set<BreakdownResourceType>>(new Set());
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [subAssemblyOpen, setSubAssemblyOpen] = useState(false);
  const [subQuery, setSubQuery] = useState("");
  const [focusLineId, setFocusLineId] = useState<string | null>(null);
  const [uomChanged, setUomChanged] = useState(false);
  const [showFormulas, setShowFormulas] = useState(false);
  const [activeFormulaCell, setActiveFormulaCell] = useState<{
    lineId: string;
    field: FormulaFieldKey;
    cellAddress: string;
    draft: string;
    unitLabel?: string | undefined;
    preview: FormulaEvalResult | null;
  } | null>(null);
  const [quotePickerTarget, setQuotePickerTarget] = useState<{
    lineId: string;
    label: string;
    resourceType: string;
  } | null>(null);
  const [displayScope, setDisplayScope] = useState<"per_unit" | "boq_total">("per_unit");
  const [boqSampleQty, setBoqSampleQty] = useState<number>(100);
  const scopeMultiplier = displayScope === "boq_total" ? (boqSampleQty > 0 ? boqSampleQty : 1) : 1;
  const rowRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Ordered resource row index (1-based, excluding category headers per §5.1)
  const orderedLines = useMemo(() => draft?.lines ?? [], [draft?.lines]);
  const lineIndexById = useMemo(() => {
    const map = new Map<string, number>();
    orderedLines.forEach((l, idx) => map.set(l.resourceLineId, idx + 1));
    return map;
  }, [orderedLines]);

  const resolveTemplateCell = (ref: string, targetField?: FormulaFieldKey): number => {
    const clean = ref.replace(/\$/g, "").trim();
    const cm = clean.match(/^([A-E])(\d+)$/i);
    if (cm) {
      const col = cm[1]!.toUpperCase();
      const rowNum = parseInt(cm[2]!, 10);
      const field = FIELD_COLUMN_MAP[col];
      const line = orderedLines[rowNum - 1];
      if (!line || !field) throw new Error(`MISSING_REFERENCE: المرجع (${ref}) غير موجود.`);
      const raw = line[field as keyof TemplateResourceDraftLine];
      const num = raw === null || raw === undefined ? 0 : Number(raw);
      return targetField === "waste_pct" && field === "waste_pct" ? num : num;
    }
    const fm = clean.match(/^R(\d+)\.(quantity|waste_pct|reuse_cycles|unit_price|productivity)$/i);
    if (fm) {
      const rowNum = parseInt(fm[1]!, 10);
      const field = fm[2]!.toLowerCase() as FormulaFieldKey;
      const line = orderedLines[rowNum - 1];
      if (!line) throw new Error(`MISSING_REFERENCE: السطر (${rowNum}) غير موجود.`);
      const raw = line[field as keyof TemplateResourceDraftLine];
      return raw === null || raw === undefined ? 0 : Number(raw);
    }
    throw new Error(`MISSING_REFERENCE: المرجع (${ref}) غير معرف.`);
  };

  const formulaRefOptions = useMemo<FormulaRefOption[]>(() => {
    return orderedLines.slice(0, 60).map((l, idx) => ({
      token: `${COLUMN_BY_FIELD.unit_price}${idx + 1}`,
      label: `R${idx + 1} · ${l.description_ar || l.description_en || "مورد"} (سعر الوحدة)`,
      value: Number(l.unit_price ?? 0),
    }));
  }, [orderedLines]);

  const applyFormulaCommit = (
    lineId: string,
    field: FormulaFieldKey,
    numericValue: number,
    formulaSource: string | null,
    evalResult: FormulaEvalResult,
  ) => {
    mutateLines((prev) =>
      prev.map((x) => {
        if (x.resourceLineId !== lineId) return x;
        const nextFormulas: RowFormulaMap = { ...(x.formulas ?? {}) };
        if (formulaSource) {
          nextFormulas[field] = {
            source: formulaSource,
            refs: evalResult.refs,
            ...(field === "waste_pct" ? { percentMode: evalResult.percentMode ?? "points" } : {}),
            engineVersion: FORMULA_ENGINE_VERSION,
          };
        } else {
          delete nextFormulas[field];
        }
        const patch: Partial<TemplateResourceDraftLine> = {
          formulas: Object.keys(nextFormulas).length > 0 ? nextFormulas : undefined,
        };
        if (field === "quantity") patch.quantity = numericValue;
        else if (field === "waste_pct") patch.waste_pct = Math.max(0, numericValue);
        else if (field === "reuse_cycles") patch.reuse_cycles = Math.max(1, Math.round(numericValue));
        else if (field === "unit_price") {
          patch.unit_price = numericValue;
          patch.priceSource = { sourceKind: "manual" };
        }
        return { ...x, ...patch };
      }),
    );
  };

  useEffect(() => {
    let cancelled = false;
    async function loadDraft() {
      try {
        setLoadError(null);
        if (mode === "new" || templateId === "new") {
          if (!cancelled) setDraft(convertTemplateToDraft({ template: null, mode: "new" }));
          return;
        }
        const savedDraft = mode === "edit" ? await loadSavedTemplateDraftAsync(templateId) : null;
        if (cancelled) return;
        if (savedDraft) {
          setDraft(savedDraft);
          return;
        }
        const source = resolveTemplateById(templateId);
        if (!source) {
          setLoadError(isEn ? "Template not found or access denied." : "تعذر العثور على النموذج أو لا تملك صلاحية تحريره.");
          return;
        }
        setDraft(convertTemplateToDraft({ template: source, mode }));
      } catch (err: any) {
        if (!cancelled) setLoadError(err?.message || "تعذر تحميل النموذج");
      }
    }
    void loadDraft();
    return () => {
      cancelled = true;
    };
  }, [templateId, mode, isEn]);

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (saveState === "dirty") {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [saveState]);

  const costs = useMemo(
    () => (draft ? computeTemplateDraftCosts(draft.lines, trialQty) : null),
    [draft, trialQty],
  );

  const diff = useMemo(
    () => (draft ? diffTemplateDrafts(draft.baselineLines, draft.lines) : null),
    [draft],
  );

  const allTemplates = useMemo(() => getAllBreakdownTemplates(), []);
  const subCandidates = useMemo(() => {
    const q = subQuery.trim().toLowerCase();
    return allTemplates
      .filter((t) => !q || `${t.code} ${t.title_ar} ${t.title_en}`.toLowerCase().includes(q))
      .slice(0, 12);
  }, [allTemplates, subQuery]);

  function mutateLines(updater: (prev: TemplateResourceDraftLine[]) => TemplateResourceDraftLine[]) {
    setDraft((cur) => {
      if (!cur) return cur;
      setUndoStack((u) => [...u.slice(-24), cur.lines]);
      setRedoStack([]);
      setSaveState("dirty");
      return { ...cur, lines: updater(cur.lines) };
    });
  }

  function handleUndo() {
    if (!draft || undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1]!;
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, draft.lines]);
    setDraft({ ...draft, lines: prev });
    setSaveState("dirty");
  }

  function handleRedo() {
    if (!draft || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, draft.lines]);
    setDraft({ ...draft, lines: next });
    setSaveState("dirty");
  }

  function addLine(resourceType: BreakdownResourceType) {
    const newId = `rline-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    mutateLines((prev) => [
      ...prev,
      {
        resourceLineId: newId,
        sortOrder: prev.length + 1,
        resource_type: resourceType,
        material_category: "primary",
        description_ar: "مورد جديد",
        description_en: "New Resource",
        unit: draft?.unit || "وحدة",
        quantity: 1,
        unit_price: null,
        waste_pct: 0,
        is_waste_inclusive: false,
        reuse_cycles: 1,
        productivity: null,
        priceSource: { sourceKind: "manual" },
      },
    ]);
    setFocusLineId(newId);
  }

  async function handleSave(approve: boolean) {
    if (!draft) return;
    if (!draft.code.trim() || !draft.unit.trim() || !(draft.title_ar.trim() || draft.title_en.trim())) {
      toast.error("يرجى استكمال الكود والوحدة واسم النموذج أولاً.");
      return;
    }
    if (approve && uomChanged) {
      toast.warning("تم تغيير وحدة القياس — تأكد من مراجعة جميع معدلات الاستهلاك قبل الاعتماد.");
    }
    setSaveState("saving");
    setSaveErrorMsg(null);
    try {
      const opId = `op-${draft.templateId}-rev${draft.revision}-${approve ? "approve" : "draft"}`;
      const res = await saveTemplateDraftAtomic({
        draft,
        expectedRevision: draft.revision,
        operationId: opId,
        approve,
      });
      setDraft(res.savedDraft);
      setSaveState("saved");
      setUomChanged(false);
      toast.success(
        approve
          ? `تم اعتماد الإصدار v${res.savedDraft.baseVersionNo} في مكتبة التكلفة المباشرة بنجاح.`
          : `تم حفظ مسودة النموذج (مراجعة ${res.savedDraft.revision}).`,
      );
      if (approve && mode !== "edit") {
        void navigate({
          to: "/item-breakdown-library/edit/$templateId",
          params: { templateId: res.savedDraft.templateId },
          search: { mode: "edit" },
          replace: true,
        });
      }
    } catch (err: any) {
      setSaveState("error");
      setSaveErrorMsg(err?.message || "تعذر الحفظ");
      toast.error(err?.message || "تعذر الحفظ");
    }
  }

  if (loadError) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <Card className="border-destructive/40 bg-destructive/5">
          <CardHeader>
            <CardTitle className="text-destructive text-base flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              {loadError}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Link to="/item-breakdown-library">
              <Button variant="outline">العودة إلى مكتبة نماذج البنود</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!draft || !costs || !diff) {
    return <div className="p-6 text-xs text-muted-foreground">جاري تحميل محرر النموذج...</div>;
  }

  return (
    <div className="min-h-screen bg-background pb-12" dir={isEn ? "ltr" : "rtl"}>
      {/* Fixed Workspace Header */}
      <div className="sticky top-0 z-20 border-b border-border bg-card/95 backdrop-blur px-6 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Link to="/item-breakdown-library" className="hover:text-primary flex items-center gap-1">
                <ArrowRight className="h-3.5 w-3.5" />
                مكتبة نماذج البنود (التكلفة المباشرة فقط)
              </Link>
              <span>/</span>
              <span className="font-mono font-semibold text-foreground">{draft.code}</span>
              <Badge variant="outline" className="text-[10px]">
                v{draft.baseVersionNo} · {draft.status === "approved" ? "معتمد" : "مسودة مكتبة"}
              </Badge>
              <Badge
                variant={saveState === "error" ? "destructive" : saveState === "dirty" ? "secondary" : "outline"}
                className="text-[10px]"
              >
                {saveState === "saved" ? "محفوظ" : saveState === "dirty" ? "تغييرات غير محفوظة" : saveState === "saving" ? "جاري الحفظ..." : "خطأ في الحفظ"}
              </Badge>
            </div>
            <h1 className="text-base font-bold">{draft.title_ar}</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {saveErrorMsg && (
              <span className="text-xs text-destructive font-medium">{saveErrorMsg}</span>
            )}
            <Button type="button" variant="outline" size="sm" onClick={() => setDiffOpen(true)}>
              <Eye className="ml-1.5 h-3.5 w-3.5" />
              مراجعة التغييرات ({diff.lines.filter((l) => l.changeKind !== "unchanged").length})
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={saveState === "saving"} onClick={() => void handleSave(false)}>
              <Save className="ml-1.5 h-3.5 w-3.5" />
              حفظ مسودة
            </Button>
            <Button type="button" size="sm" disabled={saveState === "saving"} onClick={() => void handleSave(true)}>
              <Check className="ml-1.5 h-3.5 w-3.5" />
              اعتماد الإصدار
            </Button>
          </div>
        </div>
      </div>

      <div className="p-6 space-y-4 max-w-[1400px] mx-auto">
        {/* Cost Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6 text-xs">
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-muted-foreground">المباشر قبل التعديل</div>
            <div className="text-sm font-bold mt-0.5">{fmtSAR(diff.baselineDirectCost, language)}</div>
          </div>
          <div className="rounded-md border border-primary/40 bg-primary/5 p-3">
            <div className="text-muted-foreground">المباشر بعد التعديل / {draft.unit}</div>
            <div className="text-sm font-bold text-primary mt-0.5">{fmtSAR(costs.directUnitCost, language)}</div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-muted-foreground">الفرق بالريال والنسبة</div>
            <div className="text-sm font-bold mt-0.5">
              {diff.deltaSar >= 0 ? "+" : ""}
              {fmtSAR(diff.deltaSar, language)}
              {diff.deltaPct !== null && (
                <span className="text-[11px] text-muted-foreground mr-1">({diff.deltaPct}%)</span>
              )}
            </div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-muted-foreground">مواد (أساسي / إكسسوار)</div>
            <div className="text-xs font-bold mt-1">
              {fmtNumber(costs.primaryMaterialCost)} / {fmtNumber(costs.accessoryMaterialCost)} ر.س
            </div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-muted-foreground">موارد ناقصة السعر</div>
            <div className={cn("text-sm font-bold mt-0.5", costs.missingPriceCount > 0 ? "text-amber-600" : "text-emerald-600")}>
              {costs.missingPriceCount}
            </div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-muted-foreground flex items-center justify-between gap-1">
              <span>كمية تجربة</span>
              <Input
                type="number"
                min={0}
                value={trialQty}
                onChange={(e) => setTrialQty(Math.max(0, Number(e.target.value) || 0))}
                className="h-6 w-20 text-xs text-center"
              />
            </div>
            <div className="text-sm font-bold mt-1">{fmtSAR(costs.trialTotalCost, language)}</div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
          {CATEGORY_ORDER.map((c) => (
            <Button key={c.key} type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => addLine(c.key)}>
              <Plus className="ml-1 h-3 w-3" />
              {isEn ? c.labelEn : c.labelAr}
            </Button>
          ))}
          <Button type="button" size="sm" variant="secondary" className="h-7 text-[11px]" onClick={() => setSubAssemblyOpen(true)}>
            <Layers className="ml-1 h-3 w-3" />
            استدعاء مكونات نموذج آخر
          </Button>
          <div className="mr-auto flex items-center gap-1">
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2" disabled={undoStack.length === 0} onClick={handleUndo}>
              <Undo2 className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2" disabled={redoStack.length === 0} onClick={handleRedo}>
              <Redo2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Shared Resource Table Grouped by Category */}
        <Card
          className="border-border/70 overflow-hidden"
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === "`") {
              e.preventDefault();
              setShowFormulas((v) => !v);
            }
          }}
        >
          <div className="border-b border-border/60 p-2 bg-muted/20">
            <FormulaBar
              cellAddress={activeFormulaCell?.cellAddress ?? ""}
              draft={activeFormulaCell?.draft ?? ""}
              unitLabel={activeFormulaCell?.unitLabel}
              preview={activeFormulaCell?.preview ?? null}
              showFormulas={showFormulas}
              onToggleShowFormulas={() => setShowFormulas((v) => !v)}
              isRtl={!isEn}
              disabled={!activeFormulaCell}
              onDraftChange={(val) => {
                if (!activeFormulaCell) return;
                setActiveFormulaCell({
                  ...activeFormulaCell,
                  draft: val,
                  preview: evaluateUnifiedFormula(val, {
                    resolveCell: resolveTemplateCell,
                    targetField: activeFormulaCell.field,
                  }),
                });
              }}
              onCommit={() => {
                if (!activeFormulaCell) return;
                const res = evaluateUnifiedFormula(activeFormulaCell.draft, {
                  resolveCell: resolveTemplateCell,
                  targetField: activeFormulaCell.field,
                });
                if (!res.ok || res.value === null) {
                  toast.error(res.errorMessage || "معادلة غير صالحة");
                  return;
                }
                applyFormulaCommit(
                  activeFormulaCell.lineId,
                  activeFormulaCell.field,
                  res.value,
                  res.isFormula ? activeFormulaCell.draft.trim() : null,
                  res,
                );
              }}
              onCancel={() => setActiveFormulaCell(null)}
              onOpenPicker={() => {
                if (!activeFormulaCell && orderedLines[0]) {
                  const first = orderedLines[0];
                  setActiveFormulaCell({
                    lineId: first.resourceLineId,
                    field: "unit_price",
                    cellAddress: "D1",
                    draft: first.formulas?.unit_price?.source ?? String(first.unit_price ?? ""),
                    unitLabel: "ر.س",
                    preview: null,
                  });
                }
              }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border/50 bg-muted/20 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground text-[11px]">أساس عرض التحليل:</span>
              <Button
                type="button"
                size="sm"
                variant={displayScope === "per_unit" ? "default" : "outline"}
                className="h-6 px-2.5 text-[11px]"
                onClick={() => setDisplayScope("per_unit")}
              >
                لكل وحدة واحدة (1 {draft.unit || "وحدة"})
              </Button>
              <Button
                type="button"
                size="sm"
                variant={displayScope === "boq_total" ? "default" : "outline"}
                className="h-6 px-2.5 text-[11px]"
                onClick={() => setDisplayScope("boq_total")}
              >
                إجمالي كمية المقايسة
              </Button>
              {displayScope === "boq_total" && (
                <label className="flex items-center gap-1 ms-1 text-[11px]">
                  <span className="text-muted-foreground">كمية المقايسة:</span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={boqSampleQty}
                    onChange={(e) => setBoqSampleQty(Number(e.target.value) || 0)}
                    className="h-6 w-20 bg-background text-center text-[11px] font-mono"
                  />
                  <span className="text-muted-foreground">{draft.unit || "وحدة"}</span>
                </label>
              )}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {displayScope === "boq_total"
                ? `يُعرض الإجمالي مضروبًا في ${scopeMultiplier} (ويُحفظ النموذج أساسًا لكل 1 وحدة)`
                : "تحليل السعر الأساسي محفوظ لكل 1 وحدة"}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-muted/50 border-b border-border sticky top-0">
                <tr>
                  <th className="p-2 text-right">المورد</th>
                  <th className="p-2 text-center w-24">الفئة الفرعية</th>
                  <th className="p-2 text-center w-20">الوحدة</th>
                  <th className="p-2 text-center w-24">الكمية / الصافي</th>
                  <th className="p-2 text-center w-20">الهالك %</th>
                  <th className="p-2 text-center w-20">شامل الهالك</th>
                  <th className="p-2 text-center w-28">عدد مرات الاستخدام</th>
                  <th className="p-2 text-center w-28">سعر الوحدة</th>
                  <th className="p-2 text-center w-28">التكلفة / وحدة</th>
                  <th className="p-2 text-center w-24">إجراء</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORY_ORDER.map((cat) => {
                  const catLines = draft.lines.filter((l) => l.resource_type === cat.key);
                  const catTotal =
                    cat.key === "material"
                      ? costs.materialTotalCost
                      : cat.key === "equipment"
                        ? costs.equipmentCost
                        : cat.key === "labor"
                          ? costs.laborCost
                          : cat.key === "subcontractor"
                            ? costs.subcontractorCost
                            : costs.qualityControlCost;
                  const isCollapsed = collapsedCats.has(cat.key);
                  return (
                    <Fragment key={cat.key}>
                      <tr
                        className="bg-muted/30 border-b border-border/60 cursor-pointer font-semibold"
                        onClick={() =>
                          setCollapsedCats((prev) => {
                            const next = new Set(prev);
                            if (next.has(cat.key)) next.delete(cat.key);
                            else next.add(cat.key);
                            return next;
                          })
                        }
                      >
                        <td colSpan={8} className="p-2">
                          <span className="inline-flex items-center gap-1.5">
                            {isCollapsed ? <ChevronLeft className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            {isEn ? cat.labelEn : cat.labelAr} ({catLines.length})
                          </span>
                        </td>
                        <td className="p-2 text-center font-bold text-primary">{fmtSAR(catTotal, language)}</td>
                        <td />
                      </tr>
                      {!isCollapsed &&
                        catLines.map((line) => {
                          const lineCost = computeSingleDraftLineCost(line);
                          return (
                            <tr
                              key={line.resourceLineId}
                              className={cn(
                                "border-b border-border/40 hover:bg-muted/20",
                                focusLineId === line.resourceLineId && "bg-amber-500/10",
                              )}
                            >
                              <td className="p-1.5 min-w-56">
                                <div className="flex items-center gap-1.5">
                                  <Input
                                    ref={(el) => {
                                      rowRefs.current[line.resourceLineId] = el;
                                    }}
                                    value={line.description_ar}
                                    onChange={(e) =>
                                      mutateLines((prev) =>
                                        prev.map((x) =>
                                          x.resourceLineId === line.resourceLineId
                                            ? { ...x, description_ar: e.target.value }
                                            : x,
                                        ),
                                      )
                                    }
                                    className="h-7 text-xs flex-1"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setQuotePickerTarget({
                                        lineId: line.resourceLineId,
                                        label: line.description_ar,
                                        resourceType: line.resource_type,
                                      })
                                    }
                                    title="استدعاء من مكتبة عروض الأسعار (تحديث السعر والوحدة)"
                                    aria-label="استدعاء من مكتبة عروض الأسعار"
                                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 transition-colors"
                                  >
                                    <ShoppingBag className="h-3 w-3" />
                                  </button>
                                </div>
                              </td>
                              <td className="p-1.5 text-center">
                                {line.resource_type === "material" ? (
                                  <select
                                    className="h-7 rounded border border-border bg-background px-1 text-[11px]"
                                    value={line.material_category}
                                    onChange={(e) =>
                                      mutateLines((prev) =>
                                        prev.map((x) =>
                                          x.resourceLineId === line.resourceLineId
                                            ? { ...x, material_category: e.target.value as "primary" | "accessory" }
                                            : x,
                                        ),
                                      )
                                    }
                                  >
                                    <option value="primary">أساسي</option>
                                    <option value="accessory">إكسسوار</option>
                                  </select>
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </td>
                              <td className="p-1.5">
                                <Input
                                  value={line.unit}
                                  onChange={(e) =>
                                    mutateLines((prev) =>
                                      prev.map((x) =>
                                        x.resourceLineId === line.resourceLineId ? { ...x, unit: e.target.value } : x,
                                      ),
                                    )
                                  }
                                  className="h-7 text-xs text-center"
                                />
                              </td>
                              <td className="p-1.5">
                                <FormulaInput
                                  value={line.quantity}
                                  formulaSource={line.formulas?.quantity?.source}
                                  cellAddress={`A${lineIndexById.get(line.resourceLineId) ?? 1}`}
                                  unitLabel={line.unit}
                                  targetField="quantity"
                                  resolveCell={resolveTemplateCell}
                                  refOptions={formulaRefOptions}
                                  showFormulas={showFormulas}
                                  isRtl={!isEn}
                                  onFocusCell={(info) =>
                                    setActiveFormulaCell({ lineId: line.resourceLineId, field: "quantity", ...info })
                                  }
                                  onCommit={({ numericValue, formulaSource, evalResult }) =>
                                    applyFormulaCommit(line.resourceLineId, "quantity", numericValue, formulaSource, evalResult)
                                  }
                                  onError={(msg) => toast.error(msg)}
                                />
                                {displayScope === "boq_total" && (
                                  <div className="mt-0.5 text-center text-[10px] font-mono text-primary">
                                    الإجمالي: {fmtNumber(Number(line.quantity ?? 0) * scopeMultiplier)} {line.unit}
                                  </div>
                                )}
                              </td>
                              <td className="p-1.5">
                                <FormulaInput
                                  value={line.waste_pct}
                                  formulaSource={line.formulas?.waste_pct?.source}
                                  percentMode={line.formulas?.waste_pct?.percentMode ?? "points"}
                                  cellAddress={`B${lineIndexById.get(line.resourceLineId) ?? 1}`}
                                  unitLabel="%"
                                  targetField="waste_pct"
                                  resolveCell={resolveTemplateCell}
                                  refOptions={formulaRefOptions}
                                  showFormulas={showFormulas}
                                  isRtl={!isEn}
                                  onFocusCell={(info) =>
                                    setActiveFormulaCell({ lineId: line.resourceLineId, field: "waste_pct", ...info })
                                  }
                                  onCommit={({ numericValue, formulaSource, evalResult }) =>
                                    applyFormulaCommit(line.resourceLineId, "waste_pct", numericValue, formulaSource, evalResult)
                                  }
                                  onError={(msg) => toast.error(msg)}
                                />
                              </td>
                              <td className="p-1.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={line.is_waste_inclusive}
                                  onChange={(e) =>
                                    mutateLines((prev) =>
                                      prev.map((x) =>
                                        x.resourceLineId === line.resourceLineId
                                          ? { ...x, is_waste_inclusive: e.target.checked }
                                          : x,
                                      ),
                                    )
                                  }
                                />
                              </td>
                              <td className="p-1.5">
                                {isReusableMaterialResource(line) ? (
                                  <FormulaInput
                                    value={line.reuse_cycles}
                                    formulaSource={line.formulas?.reuse_cycles?.source}
                                    cellAddress={`C${lineIndexById.get(line.resourceLineId) ?? 1}`}
                                    unitLabel={isEn ? "uses" : "استخدام"}
                                    targetField="reuse_cycles"
                                    resolveCell={resolveTemplateCell}
                                    refOptions={formulaRefOptions}
                                    showFormulas={showFormulas}
                                    isRtl={!isEn}
                                    onFocusCell={(info) =>
                                      setActiveFormulaCell({ lineId: line.resourceLineId, field: "reuse_cycles", ...info })
                                    }
                                    onCommit={({ numericValue, formulaSource, evalResult }) =>
                                      applyFormulaCommit(line.resourceLineId, "reuse_cycles", numericValue, formulaSource, evalResult)
                                    }
                                    onError={(msg) => toast.error(msg)}
                                  />
                                ) : (
                                  <Input
                                    type="number"
                                    value={1}
                                    disabled
                                    title="مثبّت على 1 — هذا المورد يُستهلك أو يُحاسب مرة واحدة"
                                    className="h-7 text-xs text-center bg-muted/40 text-muted-foreground cursor-not-allowed"
                                  />
                                )}
                              </td>
                              <td className="p-1.5">
                                <FormulaInput
                                  value={line.unit_price}
                                  formulaSource={line.formulas?.unit_price?.source}
                                  cellAddress={`D${lineIndexById.get(line.resourceLineId) ?? 1}`}
                                  unitLabel="ر.س"
                                  targetField="unit_price"
                                  placeholder="سعر مطلوب"
                                  resolveCell={resolveTemplateCell}
                                  refOptions={formulaRefOptions}
                                  showFormulas={showFormulas}
                                  isRtl={!isEn}
                                  onFocusCell={(info) =>
                                    setActiveFormulaCell({ lineId: line.resourceLineId, field: "unit_price", ...info })
                                  }
                                  onCommit={({ numericValue, formulaSource, evalResult }) =>
                                    applyFormulaCommit(line.resourceLineId, "unit_price", numericValue, formulaSource, evalResult)
                                  }
                                  onError={(msg) => toast.error(msg)}
                                />
                              </td>
                              <td className="p-1.5 text-center font-semibold">
                                {fmtNumber(lineCost * scopeMultiplier)}
                              </td>
                              <td className="p-1.5 text-center">
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 w-6 p-0"
                                    onClick={() =>
                                      mutateLines((prev) => [
                                        ...prev,
                                        { ...line, resourceLineId: `rline-${Date.now()}`, sortOrder: prev.length + 1 },
                                      ])
                                    }
                                  >
                                    <Copy className="h-3 w-3" />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 w-6 p-0 text-destructive"
                                    onClick={() =>
                                      mutateLines((prev) => prev.filter((x) => x.resourceLineId !== line.resourceLineId))
                                    }
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Analysis Basis Panel */}
        <Card className="border-border/70">
          <CardHeader className="py-3 px-4 border-b border-border/50">
            <CardTitle className="text-xs font-bold">أساس التحليل وبيانات النموذج (Direct Cost Basis)</CardTitle>
          </CardHeader>
          <CardContent className="p-4 grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
            <div>
              <div className="text-muted-foreground mb-1">الكود</div>
              <Input
                value={draft.code}
                onChange={(e) => {
                  setDraft({ ...draft, code: e.target.value });
                  setSaveState("dirty");
                }}
                className="h-8 text-xs font-mono"
              />
            </div>
            <div>
              <div className="text-muted-foreground mb-1">وحدة القياس {uomChanged && <span className="text-amber-600">(راجع المعدلات)</span>}</div>
              <Input
                value={draft.unit}
                onChange={(e) => {
                  setDraft({ ...draft, unit: e.target.value });
                  setUomChanged(true);
                  setSaveState("dirty");
                }}
                className="h-8 text-xs"
              />
            </div>
            <div>
              <div className="text-muted-foreground mb-1">قسم CSI</div>
              <select
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs"
                value={draft.division}
                onChange={(e) => {
                  setDraft({ ...draft, division: e.target.value });
                  setSaveState("dirty");
                }}
              >
                {CSI_DIVISIONS.map((d) => {
                  const val = `Div. ${d.code} - ${d.name_en}`;
                  return (
                    <option key={d.code} value={val}>
                      {d.code} — {d.name_ar}
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <div className="text-muted-foreground mb-1">طريقة التنفيذ</div>
              <Input
                value={draft.execution_method ?? ""}
                onChange={(e) => {
                  setDraft({ ...draft, execution_method: e.target.value });
                  setSaveState("dirty");
                }}
                className="h-8 text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <div className="text-muted-foreground mb-1">اسم النموذج (عربي)</div>
              <Input
                value={draft.title_ar}
                onChange={(e) => {
                  setDraft({ ...draft, title_ar: e.target.value });
                  setSaveState("dirty");
                }}
                className="h-8 text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <div className="text-muted-foreground mb-1">اسم النموذج (إنجليزي)</div>
              <Input
                value={draft.title_en}
                onChange={(e) => {
                  setDraft({ ...draft, title_en: e.target.value });
                  setSaveState("dirty");
                }}
                className="h-8 text-xs"
              />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Diff Review Modal */}
      <Dialog open={diffOpen} onOpenChange={setDiffOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>مراجعة التغييرات على التكلفة المباشرة</DialogTitle>
            <DialogDescription>
              الأساس: {fmtSAR(diff.baselineDirectCost, language)} ← الحالي: {fmtSAR(diff.currentDirectCost, language)} (الفرق: {diff.deltaSar >= 0 ? "+" : ""}{fmtSAR(diff.deltaSar, language)})
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 max-h-80 overflow-y-auto text-xs">
            {diff.lines
              .filter((l) => l.changeKind !== "unchanged")
              .map((l) => (
                <div
                  key={l.resourceLineId}
                  onClick={() => {
                    setFocusLineId(l.resourceLineId);
                    setDiffOpen(false);
                    rowRefs.current[l.resourceLineId]?.focus();
                  }}
                  className="flex items-center justify-between gap-2 rounded border border-border/60 p-2 cursor-pointer hover:bg-muted/40"
                >
                  <div>
                    <div className="font-semibold">{l.descriptionAr}</div>
                    <div className="text-[10px] text-muted-foreground">{l.changeKind} · {l.changedFields.join(", ")}</div>
                  </div>
                  <div className={cn("font-bold", l.deltaCost >= 0 ? "text-amber-600" : "text-emerald-600")}>
                    {l.deltaCost >= 0 ? "+" : ""}{fmtSAR(l.deltaCost, language)}
                  </div>
                </div>
              ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiffOpen(false)}>إغلاق</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sub-Assembly Merge Modal */}
      <Dialog open={subAssemblyOpen} onOpenChange={setSubAssemblyOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>استدعاء مكونات نموذج آخر</DialogTitle>
            <DialogDescription>يتحقق النظام من الوحدة ومنع المرجع الدائري وتكرار الموارد قبل الدمج.</DialogDescription>
          </DialogHeader>
          <Input
            placeholder="بحث بالكود أو الاسم..."
            value={subQuery}
            onChange={(e) => setSubQuery(e.target.value)}
            className="h-8 text-xs"
          />
          <div className="space-y-1.5 max-h-72 overflow-y-auto text-xs">
            {subCandidates.map((tpl) => (
              <div key={tpl.id} className="flex items-center justify-between gap-2 rounded border border-border/60 p-2">
                <div className="truncate">
                  <span className="font-mono text-muted-foreground">{tpl.code}</span> — {tpl.title_ar} ({tpl.unit})
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px]"
                  onClick={() => {
                    const merged = mergeSubAssemblyIntoDraft({
                      currentTemplateId: draft.templateId,
                      targetUnit: draft.unit,
                      currentLines: draft.lines,
                      sourceTemplate: tpl,
                    });
                    if (!merged.ok) {
                      toast.error(merged.error);
                      return;
                    }
                    mutateLines(() => merged.mergedLines);
                    merged.warnings.forEach((w) => toast.warning(w));
                    toast.success(`تم دمج مكونات ${tpl.code} (تخطي ${merged.skippedDuplicates} مكرراً).`);
                    setSubAssemblyOpen(false);
                  }}
                >
                  دمج
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <TemplateQuotePickerDialog
        open={!!quotePickerTarget}
        onOpenChange={(o) => {
          if (!o) setQuotePickerTarget(null);
        }}
        targetLabel={quotePickerTarget?.label ?? null}
        defaultResourceType={quotePickerTarget?.resourceType ?? null}
        onSelect={(picked) => {
          if (!quotePickerTarget) return;
          const targetId = quotePickerTarget.lineId;
          mutateLines((prev) =>
            prev.map((x) =>
              x.resourceLineId === targetId
                ? {
                    ...x,
                    description_ar: picked.descriptionAr,
                    unit: picked.unit,
                    quantity: picked.quantity,
                    unit_price: picked.unitPrice,
                    priceSource: {
                      sourceKind: "supplier_quote",
                      supplierQuoteId: picked.supplierQuoteId,
                      supplierName: picked.supplierName,
                      ...(picked.quoteNo ? { quoteNo: picked.quoteNo } : {}),
                    } as any,
                  }
                : x,
            ),
          );
          toast.success(`تم تحديث السعر (${picked.unitPrice} ر.س / ${picked.unit}) من ${picked.supplierName}`);
          setQuotePickerTarget(null);
        }}
      />
    </div>
  );
}
