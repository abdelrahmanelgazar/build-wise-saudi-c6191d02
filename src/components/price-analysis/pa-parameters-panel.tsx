import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  BarChart3,
  CheckCircle2,
  Link2,
  Plus,
  ShieldAlert,
  Sliders,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { fmtNumber, fmtSAR } from "@/lib/format";
import { estimationClient } from "@/lib/estimation-client";
import { syncBoqItemBreakdownFromPa } from "@/lib/pa-sync";
import {
  computeCostControlVariance,
  evaluateParameterFormula,
  findParameterDependents,
  listCostControlMeasurements,
  previewParameterImpact,
  recordCostControlMeasurement,
  saveProjectCostBaseline,
  type AnalysisParameter,
  type CostControlMeasurementRecord,
} from "@/lib/rate-analysis-engine";
import { cn } from "@/lib/utils";
import type { Database } from "@/integrations/supabase/types";

type BoqRow = Database["public"]["Tables"]["boq_items"]["Row"];
type PaItem = Database["public"]["Tables"]["price_analysis_items"]["Row"];

export function PaBasisTab({
  boqItem,
  items,
  language = "ar",
  onParametersCommitted,
  onOpenRowFormula,
}: {
  boqItem: BoqRow;
  items: PaItem[];
  language?: "ar" | "en";
  onParametersCommitted?: () => void;
  onOpenRowFormula?: (rowId: string) => void;
}) {
  const isEn = language === "en";
  const [paramsList, setParamsList] = useState<AnalysisParameter[]>(() => {
    const raw = (boqItem as any).analysis_parameters;
    return Array.isArray(raw) ? raw : [];
  });
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [executionMode, setExecutionMode] = useState<"self_performed" | "subcontracted" | "mixed">(
    () => ((boqItem as any).execution_mode as "self_performed" | "subcontracted" | "mixed") || "self_performed",
  );
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState<string>("0.30");
  const [newUnit, setNewUnit] = useState("م");
  const [newSource, setNewSource] = useState("مواصفة المشروع");
  const [applyingParams, setApplyingParams] = useState(false);

  useEffect(() => {
    const raw = (boqItem as any).analysis_parameters;
    const list = Array.isArray(raw) ? (raw as AnalysisParameter[]) : [];
    setParamsList(list);
    const map: Record<string, string> = {};
    for (const p of list) map[p.name] = String(p.value ?? "");
    setDraftValues(map);
    setExecutionMode(((boqItem as any).execution_mode as any) || "self_performed");
  }, [boqItem.id, (boqItem as any).analysis_parameters, (boqItem as any).execution_mode]);

  const draftParameters: AnalysisParameter[] = useMemo(
    () =>
      paramsList.map((p) => {
        const raw = draftValues[p.name];
        const parsed = raw !== undefined && raw.trim() !== "" ? Number(raw) : p.value;
        return {
          ...p,
          value: parsed !== null && Number.isFinite(parsed) ? parsed : p.value,
        };
      }),
    [paramsList, draftValues],
  );

  const impactRows = useMemo(
    () =>
      previewParameterImpact({
        items: items.map((i) => ({
          id: i.id,
          description_ar: i.description_ar,
          resource_type: i.resource_type,
          quantity: Number(i.quantity ?? 0),
          waste_pct: i.waste_pct,
          unit_price: Number(i.unit_price ?? 0),
          formula_expression: (i as any).formula_expression ?? null,
          cell_styles: (i.cell_styles as Record<string, unknown> | null) ?? null,
        })),
        nextParameters: draftParameters,
      }),
    [items, draftParameters],
  );

  const staticImportedRows = useMemo(
    () =>
      items.filter(
        (i) =>
          !((i as any).formula_expression && String((i as any).formula_expression).trim()) &&
          Boolean((i as any).source_ref),
      ),
    [items],
  );

  const persistParamsOnly = async (next: AnalysisParameter[]) => {
    setParamsList(next);
    const nextDrafts: Record<string, string> = {};
    for (const p of next) nextDrafts[p.name] = String(p.value ?? "");
    setDraftValues(nextDrafts);
    try {
      await estimationClient
        .from("boq_items")
        .update({ analysis_parameters: next as any } as any)
        .eq("id", boqItem.id);
      onParametersCommitted?.();
    } catch {
      // keep responsive UI state
    }
  };

  const handleSaveExecutionMode = async (mode: "self_performed" | "subcontracted" | "mixed") => {
    setExecutionMode(mode);
    try {
      const { error } = await estimationClient
        .from("boq_items")
        .update({ execution_mode: mode } as any)
        .eq("id", boqItem.id);
      if (error) throw error;
      toast.success(isEn ? "Execution mode updated" : "تم تحديث طريقة التنفيذ");
      onParametersCommitted?.();
    } catch (e: any) {
      toast.error(e?.message || "تعذر حفظ طريقة التنفيذ");
    }
  };

  const handleAdd = () => {
    const clean = newName.trim().replace(/\s+/g, "_");
    if (!clean) {
      toast.error(isEn ? "Enter parameter name" : "أدخل اسم المعامل");
      return;
    }
    if (paramsList.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      toast.error(isEn ? "Parameter already exists" : "اسم المعامل موجود مسبقاً");
      return;
    }
    const next: AnalysisParameter[] = [
      ...paramsList,
      { name: clean, value: Number(newValue) || 0, unit: newUnit || "وحدة", source: newSource },
    ];
    void persistParamsOnly(next);
    setNewName("");
    toast.success(`تمت إضافة المعامل {${clean}}`);
  };

  const handleDelete = (name: string) => {
    const deps = findParameterDependents(
      name,
      items.map((i) => ({
        id: i.id,
        description_ar: i.description_ar,
        formula_expression: (i as any).formula_expression ?? null,
      })),
    );
    if (deps.length > 0) {
      toast.error(`لا يمكن حذف {${name}}: مستخدم في (${deps.length}) سطر (${deps[0]!.description_ar})`);
      return;
    }
    void persistParamsOnly(paramsList.filter((p) => p.name !== name));
  };

  const handleApplyParameterChanges = async () => {
    setApplyingParams(true);
    try {
      const paramMap: Record<string, AnalysisParameter> = {};
      for (const p of draftParameters) paramMap[p.name] = p;

      for (const row of items) {
        const expr = (row as any).formula_expression?.trim();
        if (!expr) continue;
        const nextQty = evaluateParameterFormula(expr, paramMap);
        const { error } = await estimationClient
          .from("price_analysis_items")
          .update({ quantity: nextQty } as any)
          .eq("id", row.id);
        if (error) throw error;
      }

      await estimationClient
        .from("boq_items")
        .update({ analysis_parameters: draftParameters as any } as any)
        .eq("id", boqItem.id);

      await syncBoqItemBreakdownFromPa(boqItem.id);
      setParamsList(draftParameters);
      toast.success(
        impactRows.length > 0
          ? `تم تحديث المعاملات وإعادة حساب (${impactRows.length}) مورد مرتبط بنجاح`
          : "تم حفظ قيم المعاملات",
      );
      onParametersCommitted?.();
    } catch (e: any) {
      toast.error(e?.message || "تعذر تطبيق المعاملات على المعادلات المرتبطة");
    } finally {
      setApplyingParams(false);
    }
  };

  const hasPendingParamEdits = draftParameters.some(
    (p, idx) => Number(p.value ?? 0) !== Number(paramsList[idx]?.value ?? 0),
  );

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
      {/* Execution Scope & Mode */}
      <div className="rounded-lg border border-border bg-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-sm text-foreground flex items-center gap-1.5">
              <Sliders className="h-4 w-4 text-primary" />
              {isEn ? "Execution Method & Engineering Basis" : "نطاق العمل وطريقة التنفيذ"}
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {isEn
                ? "Define self-performed vs subcontracted scope and design parameters driving resource consumption."
                : "تحديد أسلوب التنفيذ (ذاتي / مقاول باطن / مختلط) ومعاملات التصميم والتشغيل المرجعية."}
            </p>
          </div>
          <div className="w-56">
            <Label className="text-[10px] text-muted-foreground">{isEn ? "Execution Mode" : "طريقة التنفيذ"}</Label>
            <Select value={executionMode} onValueChange={(v) => handleSaveExecutionMode(v as any)}>
              <SelectTrigger className="mt-1 h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="self_performed">{isEn ? "Self-Performed" : "تنفيذ ذاتي (Self-Performed)"}</SelectItem>
                <SelectItem value="subcontracted">{isEn ? "Subcontracted" : "إسناد لمقاول باطن (Subcontracted)"}</SelectItem>
                <SelectItem value="mixed">{isEn ? "Mixed (Self + Sub)" : "مختلط (شدات مقاول / صب ذاتي)"}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* Design & Operational Parameters */}
      <div className="rounded-lg border border-border bg-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-sm text-foreground">
              {isEn ? "Design & Operational Parameters" : "معاملات التصميم والتشغيل"}
            </h3>
            <Badge variant="secondary" className="font-mono text-[10px]">
              {paramsList.length}
            </Badge>
          </div>
          {(hasPendingParamEdits || impactRows.length > 0) && (
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
              disabled={applyingParams}
              onClick={handleApplyParameterChanges}
            >
              {applyingParams
                ? isEn ? "Applying…" : "جاري التطبيق…"
                : isEn ? "Apply Parameter Changes" : "حفظ وتطبيق أثر المعاملات"}
            </Button>
          )}
        </div>

        {/* Add Parameter Bar */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/70 bg-muted/20 p-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={isEn ? "Name (e.g. thickness)" : "اسم المعامل (مثال: thickness)"}
            className="h-7 w-40 text-xs font-mono bg-background"
          />
          <Input
            type="number"
            step="0.01"
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            placeholder={isEn ? "Value" : "القيمة"}
            className="h-7 w-24 text-xs font-mono bg-background"
          />
          <Input
            value={newUnit}
            onChange={(e) => setNewUnit(e.target.value)}
            placeholder={isEn ? "Unit" : "الوحدة"}
            className="h-7 w-20 text-xs bg-background"
          />
          <Input
            value={newSource}
            onChange={(e) => setNewSource(e.target.value)}
            placeholder={isEn ? "Source" : "المصدر"}
            className="h-7 flex-1 min-w-[140px] text-xs bg-background"
          />
          <Button type="button" size="sm" className="h-7 text-xs gap-1" onClick={handleAdd}>
            <Plus className="h-3 w-3" /> {isEn ? "Add Parameter" : "إضافة معامل"}
          </Button>
        </div>

        {/* Parameter List */}
        {paramsList.length === 0 ? (
          <div className="rounded border border-dashed border-border p-4 text-center text-muted-foreground">
            {staticImportedRows.length > 0
              ? isEn
                ? `Imported ${staticImportedRows.length} static resource rows. Add design parameters above (e.g. thickness) or bind formulas.`
                : `قيم مستوردة ثابتة (${staticImportedRows.length} مورد) — أضف معاملات التصميم أعلاه أو اربط الموارد بمعادلات.`
              : isEn
                ? "No design parameters defined yet."
                : "لا توجد معاملات تصميم معرفة بعد. أضف معاملات مثل السُمك (thickness) أو الارتفاع لربطها بمعادلات الموارد."}
          </div>
        ) : (
          <div className="overflow-hidden rounded-md border border-border">
            <table className="w-full text-xs tabular-nums">
              <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-start">المعامل</th>
                  <th className="px-3 py-2 text-center">القيمة</th>
                  <th className="px-3 py-2 text-center">الوحدة</th>
                  <th className="px-3 py-2 text-start">المصدر</th>
                  <th className="px-3 py-2 text-center">حالة الربط</th>
                  <th className="px-2 py-2 text-center"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {paramsList.map((p) => {
                  const deps = findParameterDependents(
                    p.name,
                    items.map((i) => ({
                      id: i.id,
                      description_ar: i.description_ar,
                      formula_expression: (i as any).formula_expression ?? null,
                    })),
                  );
                  return (
                    <tr key={p.name} className="hover:bg-muted/20">
                      <td className="px-3 py-2 font-mono font-bold text-primary">{`{${p.name}}`}</td>
                      <td className="px-3 py-2 text-center">
                        <Input
                          type="number"
                          step="0.01"
                          value={draftValues[p.name] ?? String(p.value ?? 0)}
                          onChange={(e) =>
                            setDraftValues((prev) => ({ ...prev, [p.name]: e.target.value }))
                          }
                          className="h-7 w-24 mx-auto text-center font-mono text-xs bg-sky-50 dark:bg-sky-950/60 border-sky-400/40"
                        />
                      </td>
                      <td className="px-3 py-2 text-center text-muted-foreground">{p.unit}</td>
                      <td className="px-3 py-2 text-muted-foreground">{p.source || "—"}</td>
                      <td className="px-3 py-2 text-center">
                        {deps.length > 0 ? (
                          <Badge variant="secondary" className="text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                            <Link2 className="h-3 w-3 me-1" />
                            مربوط ({deps.length})
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] text-muted-foreground">
                            غير مربوط
                          </Badge>
                        )}
                      </td>
                      <td className="px-2 py-2 text-center">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-destructive"
                          onClick={() => handleDelete(p.name)}
                          title="حذف المعامل"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Live Impact Diff Preview */}
        {impactRows.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 font-semibold text-amber-700 dark:text-amber-300">
              <span className="flex items-center gap-1.5">
                <ArrowRightLeft className="h-4 w-4" />
                معاينة الموارد المتأثرة بتعديل المعاملات قبل الحفظ ({impactRows.length})
              </span>
            </div>
            <div className="space-y-1">
              {impactRows.map((imp) => (
                <div
                  key={imp.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-background/80 px-2.5 py-1.5 text-[11px] border border-border/60"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-foreground">{imp.description_ar}</span>
                    <span className="ms-2 font-mono text-[10px] text-primary">({imp.formula})</span>
                    {imp.error && <span className="ms-2 text-destructive">{imp.error}</span>}
                  </div>
                  <div className="flex items-center gap-3 font-mono shrink-0">
                    <span>
                      الصافي: {fmtNumber(imp.oldNetQty, 3)} ←{" "}
                      <strong className="text-primary">{fmtNumber(imp.newNetQty, 3)}</strong>
                    </span>
                    <span>
                      المحمّل: {fmtNumber(imp.oldLoadedQty, 3)} ←{" "}
                      <strong className="text-emerald-600">{fmtNumber(imp.newLoadedQty, 3)}</strong>
                    </span>
                    <span>
                      التكلفة: {fmtSAR(imp.oldUnitCost, language)} ←{" "}
                      <strong>{fmtSAR(imp.newUnitCost, language)}</strong>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Static Imported Resources Helper */}
        {staticImportedRows.length > 0 && onOpenRowFormula && (
          <div className="rounded-md border border-border bg-muted/20 p-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-muted-foreground">
              <strong className="text-foreground">قيم مستوردة ثابتة:</strong> توجد {staticImportedRows.length} سطور مستوردة بدون معادلة مرتبطة.
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px] gap-1"
              onClick={() => onOpenRowFormula(staticImportedRows[0]!.id)}
            >
              <Link2 className="h-3 w-3" />
              ربط أول مورد بمعادلة
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function PaReviewControlTab({
  boqItem,
  items,
  directUnitCost,
  scopeWarnings,
  coverageRecord,
  exceptionEvidenceInput,
  onChangeExceptionEvidence,
  onApproveException,
  approvingException,
  onFocusRow,
  language = "ar",
}: {
  boqItem: BoqRow;
  items: PaItem[];
  directUnitCost: number;
  scopeWarnings: Array<{ code: string; severity: string; message_ar: string }>;
  coverageRecord: any;
  exceptionEvidenceInput: string;
  onChangeExceptionEvidence: (val: string) => void;
  onApproveException: () => void;
  approvingException: boolean;
  onFocusRow: (rowId: string) => void;
  language?: "ar" | "en";
}) {
  const importedDirect = Number(boqItem.imported_unit_rate ?? 0);
  const importDiff = importedDirect > 0 ? directUnitCost - importedDirect : 0;

  // Field Cost-Control variance state (explicit string preserves 0 vs blank/missing measurement + inventory/returns)
  const [selectedResourceKey, setSelectedResourceKey] = useState<string>(() => items[0]?.id ?? "");
  const [measurementDate, setMeasurementDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [periodLabel, setPeriodLabel] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [costCode, setCostCode] = useState<string>(boqItem.item_no || "03-01");
  const [completedQty, setCompletedQty] = useState<number>(100);
  const [actualConsumedInput, setActualConsumedInput] = useState<string>("");
  const [returnedQtyInput, setReturnedQtyInput] = useState<string>("0");
  const [actualAvgPriceInput, setActualAvgPriceInput] = useState<string>("");
  const [savedMeasurements, setSavedMeasurements] = useState<CostControlMeasurementRecord[]>([]);
  const [savingMeasurement, setSavingMeasurement] = useState(false);

  useEffect(() => {
    void listCostControlMeasurements(boqItem.id).then(setSavedMeasurements);
  }, [boqItem.id]);

  const activeResource = items.find((i) => i.id === selectedResourceKey) ?? items[0];
  const isMissingActualQty = actualConsumedInput.trim() === "";
  const issuedQty = isMissingActualQty ? 0 : Math.max(0, Number(actualConsumedInput));
  const returnedQty = Math.max(0, Number(returnedQtyInput) || 0);
  const parsedActualQty = Math.max(0, issuedQty - returnedQty);
  const parsedActualPrice =
    actualAvgPriceInput.trim() === ""
      ? Number(activeResource?.unit_price ?? 0)
      : Number(actualAvgPriceInput);

  const handleSaveBaseline = async () => {
    if (!activeResource || !boqItem.project_id) return;
    const cycles = Math.max(1, Number((activeResource.cell_styles as any)?.reuse_cycles ?? 1) || 1);
    const baseQty =
      (Number(activeResource.quantity ?? 0) * (1 + Number(activeResource.waste_pct ?? 0) / 100)) / cycles;
    await saveProjectCostBaseline({
      projectId: boqItem.project_id,
      boqItemId: boqItem.id,
      resourceKey: activeResource.id,
      titleAr: activeResource.description_ar,
      unit: activeResource.unit,
      approvedQtyPerWorkUnit: baseQty,
      baseUnitPriceSar: Number(activeResource.unit_price ?? 0),
    });
    toast.success("تم اعتماد خط الأساس للرقابة الميدانية");
  };

  const handleRecordMeasurement = async () => {
    if (!activeResource || !boqItem.project_id || isMissingActualQty) {
      toast.error("أدخل الكمية المصروفة الفعلية أولاً (0 يقبل كصفر فعلي)");
      return;
    }
    setSavingMeasurement(true);
    try {
      const cycles = Math.max(1, Number((activeResource.cell_styles as any)?.reuse_cycles ?? 1) || 1);
      const baseQty =
        (Number(activeResource.quantity ?? 0) * (1 + Number(activeResource.waste_pct ?? 0) / 100)) / cycles;
      const rec = await recordCostControlMeasurement({
        projectId: boqItem.project_id,
        boqItemId: boqItem.id,
        resourceKey: activeResource.id,
        titleAr: activeResource.description_ar,
        unit: activeResource.unit,
        approvedQtyPerWorkUnit: baseQty,
        baseUnitPriceSar: Number(activeResource.unit_price ?? 0),
        costCode,
        periodLabel,
        measurementDate,
        completedWorkQty: completedQty,
        issuedQty,
        returnedQty,
        actualAvgUnitPrice: Number.isFinite(parsedActualPrice) ? parsedActualPrice : Number(activeResource.unit_price ?? 0),
      });
      setSavedMeasurements((prev) => [rec, ...prev.filter((m) => m.id !== rec.id)]);
      toast.success(`تم تسجيل قياس الفترة (${periodLabel}) بصافي استهلاك ${rec.actual_qty_consumed} ${activeResource.unit}`);
    } finally {
      setSavingMeasurement(false);
    }
  };

  const variancePreview = useMemo(() => {
    if (!activeResource || isMissingActualQty) return null;
    const baseRate = Number(activeResource.unit_price ?? 0);
    const cycles = Math.max(1, Number((activeResource.cell_styles as any)?.reuse_cycles ?? 1) || 1);
    const baseQty =
      (Number(activeResource.quantity ?? 0) * (1 + Number(activeResource.waste_pct ?? 0) / 100)) / cycles;
    return computeCostControlVariance({
      completedWorkQty: completedQty,
      baselines: [
        {
          resourceKey: activeResource.id,
          title_ar: activeResource.description_ar,
          unit: activeResource.unit,
          approvedQtyPerWorkUnit: baseQty,
          baseUnitPriceSar: baseRate,
        },
      ],
      actuals: [
        {
          resourceKey: activeResource.id,
          actualQtyConsumed: Number.isFinite(parsedActualQty) ? parsedActualQty : 0,
          actualAvgUnitPriceSar: Number.isFinite(parsedActualPrice) ? parsedActualPrice : baseRate,
        },
      ],
    });
  }, [activeResource, isMissingActualQty, completedQty, parsedActualQty, parsedActualPrice]);

  const quotedCount = items.filter((i) => Boolean(i.quote_item_id || i.supplier_quote_id)).length;
  const zeroRateCount = items.filter((i) => Number(i.unit_price ?? 0) <= 0).length;

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
      {/* 1. Status Separation Strip: Import vs Quote Certification vs Pricing Approval */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="rounded-lg border border-border bg-card p-3 space-y-1">
          <div className="text-[11px] text-muted-foreground">المباشر المحسوب مقابل المرجع الأصلي</div>
          <div className="font-mono text-sm font-bold text-foreground">{fmtSAR(directUnitCost, language)}</div>
          {importedDirect > 0 ? (
            <div className={cn("text-[11px] font-mono", Math.abs(importDiff) > 0.01 ? "text-amber-500" : "text-emerald-600")}>
              مرجع المصدر: {fmtSAR(importedDirect, language)} (الفرق: {importDiff >= 0 ? "+" : ""}{fmtSAR(importDiff, language)})
            </div>
          ) : (
            <div className="text-[11px] text-muted-foreground">لا يوجد مرجع استيراد مقارن لهذا البند</div>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-3 space-y-1">
          <div className="text-[11px] text-muted-foreground">حالة توثيق عروض الأسعار</div>
          <div className="font-mono text-sm font-bold text-foreground">
            {quotedCount} / {items.length} موثّق بعرض مورد
          </div>
          <div className="text-[11px] text-muted-foreground">
            {zeroRateCount > 0 ? `${zeroRateCount} مورد بسعر صفري يحتاج مراجعة` : "جميع الموارد لها سعر مباشر"}
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 space-y-1">
          <div className="text-[11px] text-muted-foreground">حالة اعتماد التسعير ونطاق المقاول</div>
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            {scopeWarnings.length === 0 ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-amber-500" />
            )}
            <span>
              {boqItem.pricing_status === "priced" ? "مسعّر ومحدّث" : "بانتظار استكمال التسعير"}
            </span>
          </div>
          <div className="text-[11px] text-muted-foreground">
            {coverageRecord?.evidence_note ? "النطاق موثّق ومعتمد" : `${scopeWarnings.length} ملاحظات نطاق`}
          </div>
        </div>
      </div>

      {/* 2. Scope Audit & Exception Approval */}
      {(scopeWarnings.length > 0 || coverageRecord?.evidence_note) && (
        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
          <h3 className="font-bold text-sm text-foreground">تدقيق النطاق وتغطية مقاول الباطن</h3>
          {scopeWarnings.map((w) => (
            <div
              key={w.code}
              className={cn(
                "flex items-center justify-between gap-2 rounded px-2.5 py-1.5",
                w.severity === "error"
                  ? "bg-destructive/15 text-destructive font-semibold"
                  : "bg-amber-500/10 text-amber-600 dark:text-amber-300",
              )}
            >
              <span>{w.message_ar}</span>
              <Badge variant="outline" className="text-[10px] shrink-0">{w.code}</Badge>
            </div>
          ))}
          {coverageRecord?.evidence_note && (
            <div className="flex items-center justify-between gap-2 rounded bg-emerald-500/10 px-2.5 py-1.5 text-emerald-700 dark:text-emerald-300">
              <span>توثيق الاعتماد: {coverageRecord.evidence_note}</span>
              <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600">مُوثَّق</Badge>
            </div>
          )}
          {scopeWarnings.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Input
                value={exceptionEvidenceInput}
                onChange={(e) => onChangeExceptionEvidence(e.target.value)}
                placeholder="سبب/دليل اعتماد الاستثناء أو فصل النطاق (مثلاً: الحديد مسعر ببند 03-02 المستقل)…"
                className="h-7 flex-1 min-w-[240px] text-[11px]"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-[11px]"
                disabled={approvingException || !exceptionEvidenceInput.trim()}
                onClick={onApproveException}
              >
                {approvingException ? "جاري الحفظ…" : "اعتماد وتوثيق الاستثناء"}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* 3. Resource Price Audit with direct jump back to exact row */}
      <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
        <h3 className="font-bold text-sm text-foreground">تدقيق مصدر السعر والانتقال المباشر للمورد</h3>
        {items.length === 0 ? (
          <div className="text-muted-foreground py-3 text-center">لا توجد موارد مسجلة بعد.</div>
        ) : (
          <div className="overflow-hidden rounded-md border border-border">
            <table className="w-full text-xs tabular-nums">
              <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-2.5 py-1.5 text-start">المورد</th>
                  <th className="px-2.5 py-1.5 text-center">السعر المباشر</th>
                  <th className="px-2.5 py-1.5 text-center">حالة التوثيق</th>
                  <th className="px-2.5 py-1.5 text-center">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {items.map((it) => {
                  const hasQuote = Boolean(it.quote_item_id || it.supplier_quote_id);
                  const hasSourceRef = Boolean((it as any).source_ref);
                  return (
                    <tr key={it.id} className="hover:bg-muted/20">
                      <td className="px-2.5 py-1.5 font-medium truncate max-w-[260px]">{it.description_ar}</td>
                      <td className="px-2.5 py-1.5 text-center font-mono">{fmtSAR(it.unit_price, language)}</td>
                      <td className="px-2.5 py-1.5 text-center">
                        {Number(it.unit_price ?? 0) <= 0 ? (
                          <Badge variant="destructive" className="text-[10px]">سعر مفقود / صفر</Badge>
                        ) : hasQuote ? (
                          <Badge className="bg-emerald-500/15 text-emerald-600 border-emerald-500/30 text-[10px]">عرض مورد موثّق</Badge>
                        ) : hasSourceRef ? (
                          <Badge variant="secondary" className="text-[10px]">مستورد من Excel</Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px]">مرجع تحليل داخلي</Badge>
                        )}
                      </td>
                      <td className="px-2.5 py-1.5 text-center">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 text-[11px] text-primary"
                          onClick={() => onFocusRow(it.id)}
                        >
                          فتح الصف في الموارد
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4. Cost-Control Baseline vs Actual Field Measurement */}
      {activeResource && (
        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-sm text-foreground">
              <BarChart3 className="h-4 w-4 text-primary" />
              <span>رقابة التكاليف: خط الأساس مقابل الاستهلاك والقياس الفعلي</span>
            </div>
            <Select value={activeResource.id} onValueChange={setSelectedResourceKey}>
              <SelectTrigger className="h-7 w-64 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {items.map((it, idx) => (
                  <SelectItem key={it.id} value={it.id} className="text-xs">
                    #{idx + 1} · {it.description_ar} ({it.unit})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <div>
              <Label className="text-[10px] text-muted-foreground">تاريخ القياس</Label>
              <Input
                type="date"
                value={measurementDate}
                onChange={(e) => setMeasurementDate(e.target.value)}
                className="mt-0.5 h-7 text-xs font-mono"
              />
            </div>
            <div>
              <Label className="text-[10px] text-muted-foreground">كود التكلفة</Label>
              <Input
                value={costCode}
                onChange={(e) => setCostCode(e.target.value)}
                className="mt-0.5 h-7 text-xs font-mono"
              />
            </div>
            <div>
              <Label className="text-[10px] text-muted-foreground">الكمية المنفذة ({boqItem.unit})</Label>
              <Input
                type="number"
                value={completedQty}
                onChange={(e) => setCompletedQty(Number(e.target.value) || 0)}
                className="mt-0.5 h-7 text-xs font-mono"
              />
            </div>
            <div>
              <Label className="text-[10px] text-muted-foreground">المصروف الفعلي ({activeResource.unit})</Label>
              <Input
                type="number"
                step="any"
                value={actualConsumedInput}
                onChange={(e) => setActualConsumedInput(e.target.value)}
                placeholder="أدخل الكمية (0 يقبل كصفر فعلي)"
                className="mt-0.5 h-7 text-xs font-mono"
              />
            </div>
            <div>
              <Label className="text-[10px] text-muted-foreground">المرتجع للمخزن</Label>
              <Input
                type="number"
                step="any"
                value={returnedQtyInput}
                onChange={(e) => setReturnedQtyInput(e.target.value)}
                className="mt-0.5 h-7 text-xs font-mono"
              />
            </div>
            <div>
              <Label className="text-[10px] text-muted-foreground">متوسط سعر الشراء الفعلي</Label>
              <Input
                type="number"
                step="any"
                value={actualAvgPriceInput}
                onChange={(e) => setActualAvgPriceInput(e.target.value)}
                placeholder={String(activeResource.unit_price)}
                className="mt-0.5 h-7 text-xs font-mono"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={handleSaveBaseline}>
              اعتماد خط الأساس للمورد
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white"
              disabled={savingMeasurement || isMissingActualQty}
              onClick={handleRecordMeasurement}
            >
              {savingMeasurement ? "جاري التسجيل…" : `حفظ قياس الفترة (${periodLabel})`}
            </Button>
          </div>
          {isMissingActualQty ? (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-600 dark:text-amber-300">
              قياس ناقص — أدخل الكمية المستهلكة الفعلية (يُحفظ 0 كاستهلاك فعلي صفري دون استبداله بالمخطط).
            </div>
          ) : variancePreview ? (
            <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono pt-2 border-t border-border/50">
              <span>التكلفة المسموحة للإنجاز: <strong>{fmtSAR(variancePreview.allowedCostTotalSar, language)}</strong></span>
              <span>
                انحراف الاستهلاك:{" "}
                <strong className={variancePreview.consumptionVarianceTotalSar > 0 ? "text-destructive" : "text-emerald-600"}>
                  {fmtSAR(variancePreview.consumptionVarianceTotalSar, language)}
                </strong>
              </span>
              <span>
                انحراف السعر:{" "}
                <strong className={variancePreview.priceVarianceTotalSar > 0 ? "text-destructive" : "text-emerald-600"}>
                  {fmtSAR(variancePreview.priceVarianceTotalSar, language)}
                </strong>
              </span>
              <span>
                صافي الانحراف ({measurementDate}): <strong className="text-primary">{fmtSAR(variancePreview.netVarianceTotalSar, language)}</strong>
              </span>
            </div>
          ) : null}

          {savedMeasurements.length > 0 && (
            <div className="pt-2 border-t border-border/50 space-y-1">
              <div className="text-[11px] font-semibold text-foreground">
                سجل قياسات الفترات المحفوظ ({savedMeasurements.length})
              </div>
              <div className="max-h-36 overflow-y-auto rounded border border-border">
                <table className="w-full text-[11px] tabular-nums">
                  <thead className="bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1 text-start">التاريخ</th>
                      <th className="px-2 py-1 text-center">الإنجاز</th>
                      <th className="px-2 py-1 text-center">صافي الفعلي</th>
                      <th className="px-2 py-1 text-center">انحراف الاستهلاك</th>
                      <th className="px-2 py-1 text-center">انحراف السعر</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/40">
                    {savedMeasurements.map((m) => (
                      <tr key={m.id}>
                        <td className="px-2 py-1 font-mono">{m.measurement_date}</td>
                        <td className="px-2 py-1 text-center font-mono">{fmtNumber(m.completed_work_qty, 2)}</td>
                        <td className="px-2 py-1 text-center font-mono">{fmtNumber(m.actual_qty_consumed, 2)}</td>
                        <td className="px-2 py-1 text-center font-mono">{fmtSAR(m.consumption_variance_sar, language)}</td>
                        <td className="px-2 py-1 text-center font-mono">{fmtSAR(m.price_variance_sar, language)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function PaParametersPanel({
  boqItem,
  items,
}: {
  boqItem: BoqRow;
  items: PaItem[];
}) {
  return <PaBasisTab boqItem={boqItem} items={items} />;
}
