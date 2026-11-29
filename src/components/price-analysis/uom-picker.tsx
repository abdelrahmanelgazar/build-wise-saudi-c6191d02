import { useMemo, useState } from "react";
import { Check, Plus, Ruler, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  previewUomConversion,
  registerCustomProjectUom,
  resolveCanonicalUom,
  searchUoms,
} from "@/lib/uom-registry";
import { fmtNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export function UomPicker({
  value,
  quantity = 0,
  unitPrice = 0,
  language = "ar",
  onSelect,
}: {
  value: string;
  quantity?: number;
  unitPrice?: number;
  language?: "ar" | "en";
  onSelect: (next: { unit: string; quantity?: number; unitPrice?: number }) => void;
}) {
  const isEn = language === "en";
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const [packWeightInput, setPackWeightInput] = useState("50");

  const canonical = useMemo(() => resolveCanonicalUom(value), [value]);
  const matches = useMemo(() => searchUoms(query), [query, open]);

  const conversionPreview = useMemo(() => {
    if (!pendingTarget) return null;
    return previewUomConversion({
      fromUom: value,
      toUom: pendingTarget,
      quantity,
      unitPrice,
      ...(Number(packWeightInput) > 0 ? { packWeight: Number(packWeightInput) } : {}),
    });
  }, [pendingTarget, value, quantity, unitPrice, packWeightInput]);

  const handleChoose = (code: string) => {
    if (code === value) {
      setOpen(false);
      return;
    }
    const hasNumbers = quantity > 0 && unitPrice > 0;
    const prev = previewUomConversion({ fromUom: value, toUom: code, quantity, unitPrice });
    if (hasNumbers && (prev.compatible || prev.requiresPackWeight)) {
      setPendingTarget(code);
      return;
    }
    onSelect({ unit: code });
    setOpen(false);
  };

  const handleConfirmConversion = (applyConvertedNumbers: boolean) => {
    if (!pendingTarget || !conversionPreview) return;
    if (applyConvertedNumbers && conversionPreview.compatible) {
      onSelect({
        unit: pendingTarget,
        quantity: conversionPreview.newQuantity,
        unitPrice: conversionPreview.newUnitPrice,
      });
    } else {
      onSelect({ unit: pendingTarget });
    }
    setPendingTarget(null);
    setOpen(false);
  };

  const handleAddCustom = () => {
    const code = customCode.trim();
    if (!code) return;
    const def = registerCustomProjectUom({ code, nameAr: code, nameEn: code });
    setCustomCode("");
    handleChoose(def.code);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPendingTarget(null);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={
            canonical
              ? `${canonical.nameAr} (${canonical.nameEn}) — ${canonical.dimension}`
              : value
          }
          className="mx-auto inline-flex h-7 items-center gap-1 rounded px-2 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
        >
          <span className="font-medium">{value || "—"}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2.5 text-xs" align="center" dir={isEn ? "ltr" : "rtl"}>
        {pendingTarget && conversionPreview ? (
          <div className="space-y-2.5">
            <div className="font-bold text-foreground flex items-center gap-1.5">
              <Ruler className="h-3.5 w-3.5 text-primary" />
              <span>{isEn ? `Convert ${value} → ${pendingTarget}` : `معاينة تحويل الوحدة: ${value} ← ${pendingTarget}`}</span>
            </div>
            {conversionPreview.requiresPackWeight && (
              <div className="space-y-1">
                <label className="text-[11px] text-muted-foreground block">
                  {isEn ? "Package weight (kg)" : "وزن العبوة المعتمد (كجم)"}
                </label>
                <Input
                  type="number"
                  value={packWeightInput}
                  onChange={(e) => setPackWeightInput(e.target.value)}
                  className="h-7 text-xs font-mono"
                />
              </div>
            )}
            {conversionPreview.compatible ? (
              <div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2 space-y-1 text-[11px] font-mono">
                <div>الكمية: {fmtNumber(quantity, 3)} ← <strong>{fmtNumber(conversionPreview.newQuantity, 3)}</strong></div>
                <div>السعر: {fmtNumber(unitPrice, 2)} ← <strong>{fmtNumber(conversionPreview.newUnitPrice, 2)}</strong></div>
                <div className="text-emerald-600 dark:text-emerald-400">
                  التكلفة ثابتة: {fmtNumber(conversionPreview.costAfter, 2)}
                </div>
              </div>
            ) : (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-600">
                وحدتان غير متجانستين — سيتم تغيير رمز الوحدة دون تعديل الكمية.
              </div>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <Button type="button" size="sm" variant="ghost" className="h-7 text-[11px]" onClick={() => setPendingTarget(null)}>
                رجوع
              </Button>
              {conversionPreview.compatible && (
                <Button type="button" size="sm" className="h-7 text-[11px]" onClick={() => handleConfirmConversion(true)}>
                  تحويل مع ثبات التكلفة
                </Button>
              )}
              <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => handleConfirmConversion(false)}>
                تغيير الرمز فقط
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isEn ? "Search UOM (m3, kg, ton…)" : "ابحث: متر مكعب، m3، كجم، طن…"}
                className="h-7 ps-7 text-xs"
                autoFocus
              />
            </div>

            <div className="max-h-48 overflow-y-auto space-y-0.5">
              {matches.map((u) => {
                const isActive = canonical?.id === u.id || value === u.code;
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => handleChoose(u.code)}
                    className={cn(
                      "w-full flex items-center justify-between rounded px-2 py-1 text-start hover:bg-accent transition-colors",
                      isActive && "bg-primary/10 text-primary font-semibold",
                    )}
                  >
                    <span className="truncate">
                      {isEn ? u.nameEn : u.nameAr}
                      <span className="ms-1.5 text-[10px] text-muted-foreground font-mono">({u.symbolAr})</span>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 font-mono">
                        {u.code}
                      </Badge>
                      {isActive && <Check className="h-3 w-3 text-primary" />}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 pt-1.5 border-t border-border/60">
              <Input
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value)}
                placeholder={isEn ? "Add custom unit…" : "وحدة مشروع جديدة…"}
                className="h-7 text-[11px]"
              />
              <Button type="button" size="sm" variant="outline" className="h-7 px-2" onClick={handleAddCustom}>
                <Plus className="h-3 w-3" />
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
