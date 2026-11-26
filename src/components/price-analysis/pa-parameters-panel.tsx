import { useMemo, useState } from "react";
import { Calculator, ChevronDown, ChevronRight, Plus, Trash2, AlertTriangle, BarChart3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { fmtSAR } from "@/lib/format";
import { estimationClient } from "@/lib/estimation-client";
import {
  computeCostControlVariance,
  findParameterDependents,
  type AnalysisParameter,
} from "@/lib/rate-analysis-engine";
import type { Database } from "@/integrations/supabase/types";

type BoqRow = Database["public"]["Tables"]["boq_items"]["Row"];
type PaItem = Database["public"]["Tables"]["price_analysis_items"]["Row"];

export function PaParametersPanel({
  boqItem,
  items,
}: {
  boqItem: BoqRow;
  items: PaItem[];
}) {
  const [open, setOpen] = useState(false);
  const [paramsList, setParamsList] = useState<AnalysisParameter[]>(() => {
    const raw = (boqItem as any).analysis_parameters;
    return Array.isArray(raw) ? raw : [];
  });
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState<string>("1");
  const [newUnit, setNewUnit] = useState("م");
  const [newSource, setNewSource] = useState("مواصفة المشروع");

  // Cost-control quick check state
  const [showVariance, setShowVariance] = useState(false);
  const [completedQty, setCompletedQty] = useState<number>(100);
  const [actualConsumedQty, setActualConsumedQty] = useState<number>(0);
  const [actualAvgPrice, setActualAvgPrice] = useState<number>(0);

  const primaryResource = items[0];
  const variancePreview = useMemo(() => {
    if (!primaryResource) return null;
    const baseRate = Number(primaryResource.unit_price ?? 0);
    const baseQty = Number(primaryResource.quantity ?? 0) * (1 + Number(primaryResource.waste_pct ?? 0) / 100);
    return computeCostControlVariance({
      completedWorkQty: completedQty,
      baselines: [
        {
          resourceKey: primaryResource.id,
          title_ar: primaryResource.description_ar,
          unit: primaryResource.unit,
          approvedQtyPerWorkUnit: baseQty,
          baseUnitPriceSar: baseRate,
        },
      ],
      actuals: [
        {
          resourceKey: primaryResource.id,
          actualQtyConsumed: actualConsumedQty || completedQty * baseQty,
          actualAvgUnitPriceSar: actualAvgPrice || baseRate,
        },
      ],
    });
  }, [primaryResource, completedQty, actualConsumedQty, actualAvgPrice]);

  const persistParams = async (next: AnalysisParameter[]) => {
    setParamsList(next);
    try {
      await estimationClient
        .from("boq_items")
        .update({ analysis_parameters: next as any } as any)
        .eq("id", boqItem.id);
    } catch {
      // local state updated
    }
  };

  const handleAdd = () => {
    const clean = newName.trim().replace(/\s+/g, "_");
    if (!clean) {
      toast.error("أدخل اسم المعامل");
      return;
    }
    if (paramsList.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      toast.error("اسم المعامل موجود مسبقاً");
      return;
    }
    const next: AnalysisParameter[] = [
      ...paramsList,
      { name: clean, value: Number(newValue) || 0, unit: newUnit || "وحدة", source: newSource },
    ];
    void persistParams(next);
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
    void persistParams(paramsList.filter((p) => p.name !== name));
  };

  return (
    <div className="border-t border-border/60 bg-muted/20 px-4 py-1.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 font-semibold text-foreground hover:text-primary"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Calculator className="h-3.5 w-3.5 text-primary" />
          <span>معاملات التصميم والرقابة (Parameters & Cost-Control)</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-mono">
            {paramsList.length}
          </Badge>
        </button>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 text-[11px] gap-1"
          onClick={() => {
            setOpen(true);
            setShowVariance((v) => !v);
          }}
        >
          <BarChart3 className="h-3 w-3" />
          {showVariance ? "إخفاء قياس الانحراف" : "قياس انحراف الرقابة"}
        </Button>
      </div>

      {open && (
        <div className="mt-2 space-y-2 pb-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="اسم المعامل (مثال: thickness)"
              className="h-7 w-40 text-xs font-mono"
            />
            <Input
              type="number"
              step="0.01"
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder="القيمة"
              className="h-7 w-24 text-xs font-mono"
            />
            <Input
              value={newUnit}
              onChange={(e) => setNewUnit(e.target.value)}
              placeholder="الوحدة"
              className="h-7 w-20 text-xs"
            />
            <Input
              value={newSource}
              onChange={(e) => setNewSource(e.target.value)}
              placeholder="المصدر"
              className="h-7 w-36 text-xs"
            />
            <Button type="button" size="sm" className="h-7 text-xs gap-1" onClick={handleAdd}>
              <Plus className="h-3 w-3" /> إضافة معامل
            </Button>
          </div>

          {paramsList.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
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
                  <div key={p.name} className="flex items-center gap-1.5 rounded border border-border bg-card px-2 py-1 text-[11px]">
                    <span className="font-mono font-bold text-primary">{`{${p.name}}`}</span>
                    <span>= {p.value} {p.unit}</span>
                    {deps.length > 0 && (
                      <Badge variant="outline" className="h-4 px-1 text-[9px]" title="مستخدم في معادلات السطور">
                        <AlertTriangle className="h-2.5 w-2.5 me-0.5 text-amber-500" />
                        {deps.length}
                      </Badge>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDelete(p.name)}
                      className="text-muted-foreground hover:text-destructive"
                      title="حذف المعامل"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {showVariance && variancePreview && primaryResource && (
            <div className="rounded border border-border bg-card p-2.5 space-y-2 text-[11px]">
              <div className="font-semibold text-foreground">
                حاسبة انحراف الرقابة الميدانية للمورد الرئيسي ({primaryResource.description_ar})
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <span className="text-[10px] text-muted-foreground">الإنتاج المنجز ({boqItem.unit})</span>
                  <Input
                    type="number"
                    value={completedQty}
                    onChange={(e) => setCompletedQty(Number(e.target.value) || 0)}
                    className="mt-0.5 h-7 text-xs font-mono"
                  />
                </div>
                <div>
                  <span className="text-[10px] text-muted-foreground">الاستهلاك الفعلي ({primaryResource.unit})</span>
                  <Input
                    type="number"
                    value={actualConsumedQty}
                    onChange={(e) => setActualConsumedQty(Number(e.target.value) || 0)}
                    placeholder="تلقائي = المسموح"
                    className="mt-0.5 h-7 text-xs font-mono"
                  />
                </div>
                <div>
                  <span className="text-[10px] text-muted-foreground">متوسط سعر الشراء الفعلي</span>
                  <Input
                    type="number"
                    value={actualAvgPrice}
                    onChange={(e) => setActualAvgPrice(Number(e.target.value) || 0)}
                    placeholder={String(primaryResource.unit_price)}
                    className="mt-0.5 h-7 text-xs font-mono"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono pt-1 border-t border-border/50">
                <span>المسموح: <strong>{fmtSAR(variancePreview.allowedCostTotalSar)}</strong></span>
                <span>انحراف الاستهلاك: <strong className={variancePreview.consumptionVarianceTotalSar > 0 ? "text-destructive" : "text-emerald-600"}>{fmtSAR(variancePreview.consumptionVarianceTotalSar)}</strong></span>
                <span>انحراف السعر: <strong className={variancePreview.priceVarianceTotalSar > 0 ? "text-destructive" : "text-emerald-600"}>{fmtSAR(variancePreview.priceVarianceTotalSar)}</strong></span>
                <span>صافي الانحراف: <strong className="text-primary">{fmtSAR(variancePreview.netVarianceTotalSar)}</strong></span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
