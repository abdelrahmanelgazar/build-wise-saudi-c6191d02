import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Coins,
  ExternalLink,
  FileText,
  Home,
  Layers,
  Lock,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Save,
  Tag,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fmtNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Database } from "@/integrations/supabase/types";

type BoqRow = Database["public"]["Tables"]["boq_items"]["Row"];

export interface PaWorkspaceHeaderProps {
  boqItem: BoqRow;
  projects: Array<{ id: string; name: string }>;
  activeProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  language: "ar" | "en";
  direction: "rtl" | "ltr";
  isStandalone: boolean;
  from?: string | undefined;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenMobileSidebar?: (() => void) | undefined;
  hasPrevItem: boolean;
  hasNextItem: boolean;
  onPrevItem: () => void;
  onNextItem: () => void;
  directUnitCost: number;
  approvedUnitRate: number;
  itemsCount: number;
  isSaving: boolean;
  saveState?: "saved" | "dirty" | "saving" | "error" | undefined;
  isFrozen?: boolean | undefined;
  revisionLabel?: string | null | undefined;
  revisionState?: string | null | undefined;
  needsPricingCount?: number | undefined;
  onSaveRevision: () => void;
  onUpdateBoqSpecs: (patch: { description_ar?: string; note?: string }) => Promise<void> | void;
  onClickSellingCard: () => void;
}

/**
 * Unified 2-line Workspace Header + 4-Card KPI Strip for `/price-analysis`.
 * Eliminates duplicated item banners and keeps the first editable resource row visible above the fold at 1366x768.
 */
export function PaWorkspaceHeader({
  boqItem,
  projects,
  activeProjectId,
  onSelectProject,
  language,
  direction,
  isStandalone,
  from,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenMobileSidebar,
  hasPrevItem,
  hasNextItem,
  onPrevItem,
  onNextItem,
  directUnitCost,
  approvedUnitRate,
  itemsCount,
  isSaving,
  saveState,
  isFrozen = false,
  revisionLabel,
  revisionState,
  needsPricingCount = 0,
  onSaveRevision,
  onUpdateBoqSpecs,
  onClickSellingCard,
}: PaWorkspaceHeaderProps) {
  const isEn = language === "en";
  const [specDialogOpen, setSpecDialogOpen] = useState(false);
  const [draftDescAr, setDraftDescAr] = useState(boqItem.description_ar ?? "");
  const [draftNote, setDraftNote] = useState(
    boqItem.note || ((boqItem.cell_styles as Record<string, unknown> | null)?.["note"] as string) || "",
  );
  const [savingSpecs, setSavingSpecs] = useState(false);

  const qty = Number(boqItem.quantity ?? 0);
  const unitLabel = boqItem.unit || (isEn ? "unit" : "وحدة");
  const curSymbol = isEn ? "SAR" : "ر.س";
  const revision = Number((boqItem as any).analysis_revision ?? 1);
  const primaryTitle = isEn && boqItem.description_en ? boqItem.description_en : boqItem.description_ar;
  const totalDirect = directUnitCost * qty;
  const totalSelling = approvedUnitRate * qty;

  const isPriced =
    Boolean(boqItem.is_included_elsewhere) ||
    Number(boqItem.manual_unit_price ?? 0) > 0 ||
    (itemsCount > 0 && directUnitCost > 0) ||
    boqItem.pricing_status === "priced";

  const SepChevron = direction === "rtl" ? ChevronLeft : ChevronRight;

  const handleOpenSpecs = () => {
    setDraftDescAr(boqItem.description_ar ?? "");
    setDraftNote(
      boqItem.note || ((boqItem.cell_styles as Record<string, unknown> | null)?.["note"] as string) || "",
    );
    setSpecDialogOpen(true);
  };

  const handleSaveSpecs = async () => {
    setSavingSpecs(true);
    try {
      await onUpdateBoqSpecs({ description_ar: draftDescAr, note: draftNote });
      setSpecDialogOpen(false);
    } finally {
      setSavingSpecs(false);
    }
  };

  return (
    <div className="border-b border-border bg-card px-3 py-2 space-y-2 shrink-0">
      {/* Row 1: Breadcrumb & Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          {!isStandalone && onOpenMobileSidebar && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-7 w-7 lg:hidden shrink-0"
              onClick={onOpenMobileSidebar}
              aria-label={isEn ? "Show BOQ items" : "إظهار بنود المقايسة"}
            >
              <Menu className="h-3.5 w-3.5" />
            </Button>
          )}

          {!isStandalone && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onToggleSidebar}
              className="h-7 gap-1 px-2 text-[11px] hidden lg:inline-flex shrink-0"
              title={sidebarCollapsed ? "إظهار بنود جدول الكميات" : "طي القائمة الجانبية"}
            >
              {sidebarCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5 text-primary dark:text-blue-400" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
              <span>{isEn ? "BOQ List" : "بنود المقايسة"}</span>
            </Button>
          )}

          <nav className="flex items-center gap-1 text-[11px] text-muted-foreground min-w-0">
            <Link to="/projects" className="inline-flex items-center gap-1 hover:text-primary dark:hover:text-blue-400 shrink-0">
              <Home className="h-3 w-3" />
              <span>{isEn ? "Projects" : "المشاريع"}</span>
            </Link>
            <SepChevron className="h-3 w-3 shrink-0 opacity-70" />
            <Select value={activeProjectId ?? ""} onValueChange={onSelectProject}>
              <SelectTrigger className="h-6 border-0 bg-transparent px-1.5 py-0 text-[11px] font-semibold text-foreground shadow-none hover:bg-muted/60 w-auto max-w-[200px]">
                <SelectValue placeholder={isEn ? "Project" : "المشروع"} />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <SepChevron className="h-3 w-3 shrink-0 opacity-70" />
            <Link to="/boq" className="hover:text-primary dark:hover:text-blue-400 shrink-0 hidden sm:inline">
              {isEn ? "Rate Analysis" : "تحليل الأسعار"}
            </Link>
            <SepChevron className="h-3 w-3 shrink-0 opacity-70 hidden sm:inline" />
            <span className="font-mono font-bold text-primary dark:text-blue-400 shrink-0">{boqItem.item_no}</span>
          </nav>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isStandalone && (
            <div className="flex items-center gap-1 me-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px] gap-1"
                disabled={!hasPrevItem}
                onClick={onPrevItem}
                title={isEn ? "Previous item" : "البند السابق"}
              >
                <ChevronRight className="h-3 w-3 rtl:rotate-0 ltr:rotate-180" />
                <span className="hidden md:inline">{isEn ? "Prev" : "السابق"}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px] gap-1"
                disabled={!hasNextItem}
                onClick={onNextItem}
                title={isEn ? "Next item" : "البند التالي"}
              >
                <span className="hidden md:inline">{isEn ? "Next" : "التالي"}</span>
                <ChevronLeft className="h-3 w-3 rtl:rotate-0 ltr:rotate-180" />
              </Button>
            </div>
          )}

          <Link to="/boq">
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[11px] text-muted-foreground">
              {isEn ? "BOQ" : "المقايسة"}
            </Button>
          </Link>
        </div>
      </div>

      {/* Row 2: Single-Line Item Title + Quantity + Status + Top Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Badge
            variant="outline"
            className="font-mono text-xs font-bold px-2 py-0.5 shrink-0 bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30"
          >
            {boqItem.item_no}
          </Badge>
          <h1
            className="text-sm sm:text-base font-bold text-foreground truncate min-w-0"
            title={primaryTitle || undefined}
          >
            {primaryTitle}
          </h1>
          <Badge variant="secondary" className="font-mono text-[11px] px-2 py-0.5 shrink-0">
            {isEn ? "Qty:" : "الكمية:"} {fmtNumber(qty, 2)} {unitLabel}
          </Badge>
          <Badge
            variant={saveState === "error" ? "destructive" : isPriced ? "secondary" : "outline"}
            className={cn(
              "text-[10px] px-1.5 py-0.5 shrink-0 font-mono",
              saveState === "error"
                ? ""
                : saveState === "dirty"
                  ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                  : isPriced
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                    : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30",
            )}
          >
            {saveState === "saving"
              ? (isEn ? "Saving…" : "جاري الحفظ…")
              : saveState === "error"
                ? (isEn ? "Save failed — Retry" : "فشل الحفظ")
                : saveState === "dirty"
                  ? (isEn ? `Draft v${revision}` : `مسودة v${revision}`)
                  : isPriced
                    ? (isEn ? `Saved v${revision}` : `محفوظ v${revision}`)
                    : (isEn ? "Unpriced" : "غير مسعّر")}
          </Badge>
          {isFrozen && (
            <Badge
              variant="outline"
              data-testid="pa-frozen-badge"
              title={
                isEn
                  ? `Revision ${revisionLabel ?? ""} (${revisionState ?? "approved"}) is frozen and read-only.`
                  : `الإصدار ${revisionLabel ?? ""} (${revisionState ?? "معتمد"}) مجمّد ومقفل للتعديل.`
              }
              className="gap-1 text-[10px] px-2 py-0.5 shrink-0 bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40 font-semibold"
            >
              <Lock className="h-3 w-3 shrink-0" />
              <span>
                {isEn
                  ? `${revisionLabel ? `${revisionLabel} ` : ""}Frozen (Read-Only)`
                  : `${revisionLabel ? `${revisionLabel} ` : ""}مجمّد (للقراءة فقط)`}
              </span>
            </Badge>
          )}
          {needsPricingCount > 0 && (
            <Badge
              variant="outline"
              className="gap-1 text-[10px] px-2 py-0.5 shrink-0 bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/35 font-semibold"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span>
                {isEn
                  ? `${needsPricingCount} needs pricing`
                  : `${needsPricingCount} بحاجة إلى تسعير`}
              </span>
            </Badge>
          )}
        </div>

        {/* Actions matching visual reference: كامل المواصفة · فتح في صفحة مستقلة · حفظ */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs"
            onClick={handleOpenSpecs}
          >
            <FileText className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{isEn ? "Full Spec" : "كامل المواصفة"}</span>
          </Button>

          {isStandalone || from === "boq" ? (
            <Link to="/boq">
              <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                <ArrowRight className="h-3.5 w-3.5" />
                <span>{isEn ? "Back to BOQ" : "العودة إلى المقايسة"}</span>
              </Button>
            </Link>
          ) : (
            <a
              href={`/price-analysis?item=${encodeURIComponent(boqItem.id)}&standalone=1&from=boq`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                <ExternalLink className="h-3.5 w-3.5" />
                <span>{isEn ? "Open Standalone" : "فتح في صفحة مستقلة"}</span>
              </Button>
            </a>
          )}

          <Button
            type="button"
            size="sm"
            onClick={onSaveRevision}
            disabled={isSaving || isFrozen}
            title={
              isFrozen
                ? isEn
                  ? "Approved/frozen revisions cannot be modified."
                  : "الإصدار المعتمد مجمّد ولا يمكن تعديله."
                : undefined
            }
            className="h-8 gap-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-50"
          >
            {isFrozen ? <Lock className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
            <span>
              {isFrozen
                ? isEn
                  ? "Frozen"
                  : "مجمّد"
                : isSaving
                  ? isEn
                    ? "Saving…"
                    : "جاري الحفظ…"
                  : isEn
                    ? "Save"
                    : "حفظ"}
            </span>
          </Button>
        </div>
      </div>

      {/* 4 KPI Result Cards Strip (Line 185: Direct Cost · Total Item Direct · Selling Rate · Total Amount) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <div className="rounded-lg border border-border bg-background px-3 py-2 flex flex-col justify-between shadow-xs">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{isEn ? "Direct Cost" : "التكلفة المباشرة"}</span>
            <Calculator className="h-3.5 w-3.5 text-muted-foreground" />
          </div>
          <div className="mt-1 font-mono text-sm sm:text-base font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {fmtNumber(directUnitCost, 2)}{" "}
            <span className="text-[11px] font-medium text-emerald-700/85 dark:text-emerald-300/85">
              {curSymbol}/{unitLabel}
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-background px-3 py-2 flex flex-col justify-between shadow-xs">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{isEn ? "Total Item Direct Cost" : "إجمالي التكلفة المباشرة للبند"}</span>
            <Layers className="h-3.5 w-3.5 text-muted-foreground" />
          </div>
          <div className="mt-1 font-mono text-sm sm:text-base font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {fmtNumber(totalDirect, 2)}{" "}
            <span className="text-[11px] font-medium text-emerald-700/85 dark:text-emerald-300/85">{curSymbol}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClickSellingCard}
          title={isEn ? "Click to inspect 6 markups & rounding" : "اضغط لكشف التحميلات الست وأثر التقريب وقاعدة الحساب"}
          className="text-start rounded-lg border border-border bg-background px-3 py-2 flex flex-col justify-between shadow-xs hover:border-emerald-500/50 hover:bg-emerald-500/5 transition-colors"
        >
          <div className="flex items-center justify-between w-full text-[11px] text-muted-foreground">
            <span>{isEn ? "Selling Rate" : "فئة البيع"}</span>
            <Tag className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-300" />
          </div>
          <div className="mt-1 font-mono text-sm sm:text-base font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {fmtNumber(approvedUnitRate, 0)}{" "}
            <span className="text-[11px] font-medium text-emerald-700/85 dark:text-emerald-300/85">
              {curSymbol}/{unitLabel}
            </span>
          </div>
        </button>

        <div className="rounded-lg border border-border bg-background px-3 py-2 flex flex-col justify-between shadow-xs">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{isEn ? "Total Amount" : "إجمالي قيمة البند (Amount)"}</span>
            <Coins className="h-3.5 w-3.5 text-muted-foreground" />
          </div>
          <div className="mt-1 font-mono text-sm sm:text-base font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {fmtNumber(totalSelling, 0)}{" "}
            <span className="text-[11px] font-medium text-emerald-700/85 dark:text-emerald-300/85">{curSymbol}</span>
          </div>
        </div>
      </div>

      {/* Full Specification & Notes Dialog ("كامل المواصفة") */}
      <Dialog open={specDialogOpen} onOpenChange={setSpecDialogOpen}>
        <DialogContent className="max-w-2xl" dir={direction}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Badge variant="outline" className="font-mono">{boqItem.item_no}</Badge>
              <span>{isEn ? "Full Item Specification & Notes" : "كامل مواصفة البند والملاحظات"}</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              {isEn ? "Edit BOQ item description and contract notes without crowding the grid." : "مراجعة وتحرير التوصيف الكامل والملاحظات المرجعية دون استهلاك مساحة جدول التحليل."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="grid gap-1.5">
              <Label>{isEn ? "Description (Arabic)" : "التوصيف الكامل (عربي)"}</Label>
              <Textarea
                rows={4}
                value={draftDescAr}
                onChange={(e) => setDraftDescAr(e.target.value)}
                className="text-xs"
              />
            </div>
            {boqItem.description_en && (
              <div className="grid gap-1.5">
                <Label>{isEn ? "Description (English)" : "التوصيف الإنجليزي المرجعي"}</Label>
                <div className="rounded border border-border bg-muted/30 p-2.5 text-xs text-muted-foreground" dir="ltr">
                  {boqItem.description_en}
                </div>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label>{isEn ? "Item Notes" : "ملاحظات البند والمحذوفات/الاستثناءات"}</Label>
              <Textarea
                rows={2}
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                placeholder={isEn ? "Contract scope or exclusion notes..." : "ملاحظات النطاق والمشمولات والاستثناءات…"}
                className="text-xs"
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setSpecDialogOpen(false)}>
              {isEn ? "Close" : "إغلاق"}
            </Button>
            <Button type="button" size="sm" disabled={savingSpecs} onClick={handleSaveSpecs}>
              {savingSpecs ? (isEn ? "Saving…" : "جاري الحفظ…") : (isEn ? "Save Changes" : "حفظ المواصفة")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
