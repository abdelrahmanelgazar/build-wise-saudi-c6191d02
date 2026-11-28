import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlignJustify,
  ArrowLeftRight,
  BookmarkPlus,
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database as DatabaseIcon,
  Download,
  FileSpreadsheet,
  Hammer,
  Handshake,
  HardHat,
  Layers,
  LayoutTemplate,
  MoreVertical,
  Plus,
  ShoppingBag,
  SlidersHorizontal,
  Tag,
  Tractor,
  Trash2,
  Truck,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { estimationClient } from "@/lib/estimation-client";
import { cn } from "@/lib/utils";
import { fmtNumber, fmtSAR } from "@/lib/format";
import { toast } from "sonner";
import { useActiveProjectId } from "@/lib/active-project";
import { computeDirectUnitCost, computePricingPhase2, roundTo } from "@/lib/estimation-calc";
import {
  analyzeAssemblyScopes,
  SCOPE_LABELS_AR,
  type AssemblyScopeTag,
  type ScopedAnalysisLine,
} from "@/lib/csi-assemblies-engine";
import {
  clearManualPriceForBoqItem,
  restoreImportedRateForBoqItem,
  syncBoqItemBreakdownFromPa,
  syncCoverageRecordFromAnalysis,
} from "@/lib/pa-sync";
import {
  computeLoadedResourceConsumption,
  evaluateParameterFormula,
  saveProjectAnalysisRevision,
  type AnalysisParameter,
} from "@/lib/rate-analysis-engine";
import type { Database } from "@/integrations/supabase/types";
import { ImportPaDialog } from "./import-pa-dialog";
import { SelectQuoteDialog } from "./select-quote-dialog";
import { SaveAnalysisTemplateDialog, PublishPriceEvidenceDialog } from "./knowledge-capture-dialogs";
import { PaBasisTab, PaReviewControlTab } from "./pa-parameters-panel";
import { PaWorkspaceHeader } from "./pa-workspace-header";
import { exportPriceAnalysis } from "@/lib/pa-export";
import { useLanguage } from "@/lib/i18n";

type BoqRow = Database["public"]["Tables"]["boq_items"]["Row"];
type PaItem = Database["public"]["Tables"]["price_analysis_items"]["Row"];
type Markup = Database["public"]["Tables"]["price_analysis_markup"]["Row"];
type ResourceType = Database["public"]["Enums"]["resource_type"];

type GroupKey = "material_primary" | "material_accessory" | "labor" | "equipment" | "subcontractor";
type CellStyles = Record<
  string,
  {
    bold?: boolean;
    italic?: boolean;
    align?: "right" | "center" | "left";
    fontSize?: number;
    note?: string;
    reuse_cycles?: number;
    material_category?: string;
    scope_tag?: string;
  }
>;

export interface PaGridProps {
  boqItem: BoqRow;
  projects?: Array<{ id: string; name: string }>;
  activeProjectId?: string | null;
  onSelectProject?: (projectId: string) => void;
  isStandalone?: boolean | undefined;
  from?: string | undefined;
  sidebarCollapsed?: boolean | undefined;
  onToggleSidebar?: (() => void) | undefined;
  onOpenMobileSidebar?: (() => void) | undefined;
  hasPrevItem?: boolean | undefined;
  hasNextItem?: boolean | undefined;
  onPrevItem?: (() => void) | undefined;
  onNextItem?: (() => void) | undefined;
  onOpenTemplateCaller?: (() => void) | undefined;
}

const PREF_STORAGE_KEY = "taqdiri:pa-workspace-prefs:v4";

function readWorkspacePrefs(): { displayScope?: "unit" | "total" } {
  try {
    return JSON.parse(localStorage.getItem(PREF_STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function getResourceRowIcon(item: PaItem, groupKey: GroupKey) {
  const desc = `${item.description_ar ?? ""} ${item.description_en ?? ""}`.toLowerCase();
  if (groupKey === "labor") return <HardHat className="h-4 w-4 text-sky-400 shrink-0" />;
  if (groupKey === "equipment") return <Tractor className="h-4 w-4 text-amber-400 shrink-0" />;
  if (groupKey === "subcontractor") return <Handshake className="h-4 w-4 text-purple-400 shrink-0" />;
  if (desc.includes("خرسان") || desc.includes("concrete") || desc.includes("جاهز")) {
    return <Truck className="h-4 w-4 text-slate-300 shrink-0" />;
  }
  if (desc.includes("حديد") || desc.includes("تسليح") || desc.includes("rebar") || desc.includes("steel")) {
    return <AlignJustify className="h-4 w-4 text-slate-300 shrink-0 -rotate-45" />;
  }
  if (
    groupKey === "material_accessory" ||
    desc.includes("بلاي وود") ||
    desc.includes("شد") ||
    desc.includes("خشب") ||
    desc.includes("formwork") ||
    desc.includes("plywood")
  ) {
    return <Layers className="h-4 w-4 text-amber-300 shrink-0" />;
  }
  return <Box className="h-4 w-4 text-slate-300 shrink-0" />;
}

export function PaGrid({
  boqItem,
  projects = [],
  activeProjectId: propProjectId,
  onSelectProject,
  isStandalone = false,
  from,
  sidebarCollapsed = false,
  onToggleSidebar,
  onOpenMobileSidebar,
  hasPrevItem = false,
  hasNextItem = false,
  onPrevItem,
  onNextItem,
  onOpenTemplateCaller,
}: PaGridProps) {
  const qc = useQueryClient();
  const activeProjectId = propProjectId ?? useActiveProjectId();
  const { t, language, direction } = useLanguage();
  const isEn = language === "en";

  const [activeTab, setActiveTab] = useState<"resources" | "basis" | "review">("resources");
  const [displayScope, setDisplayScope] = useState<"unit" | "total">(() => {
    const prefs = readWorkspacePrefs();
    return prefs.displayScope === "total" ? "total" : "unit";
  });
  const [sellingDrawerOpen, setSellingDrawerOpen] = useState(false);

  const [quoteDialogOpen, setQuoteDialogOpen] = useState(false);
  const [quoteDialogType, setQuoteDialogType] = useState<ResourceType>("material");
  const [saveTemplateDialogOpen, setSaveTemplateDialogOpen] = useState(false);
  const [publishPriceDialogOpen, setPublishPriceDialogOpen] = useState(false);
  const [selectedLineIds, setSelectedLineIds] = useState<Set<string>>(new Set());
  const [exceptionEvidenceInput, setExceptionEvidenceInput] = useState("");
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const [editingRowDetail, setEditingRowDetail] = useState<PaItem | null>(null);
  const [rowFormulaDraft, setRowFormulaDraft] = useState("");
  const [rowReuseCyclesDraft, setRowReuseCyclesDraft] = useState("1");
  const [rowProductivityDraft, setRowProductivityDraft] = useState("0");

  useEffect(() => {
    try {
      localStorage.setItem(PREF_STORAGE_KEY, JSON.stringify({ displayScope }));
    } catch {
      // ignore storage quota errors
    }
  }, [displayScope]);

  const { data: items = [] } = useQuery({
    queryKey: ["pa_items", boqItem.id],
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_items")
        .select("*")
        .eq("boq_item_id", boqItem.id)
        .order("sort_order")
        .order("created_at");
      if (error) throw error;
      return data as PaItem[];
    },
  });

  const { data: markup } = useQuery({
    queryKey: ["pa_markup", boqItem.id],
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("price_analysis_markup")
        .select("*")
        .eq("boq_item_id", boqItem.id)
        .maybeSingle();
      if (error) throw error;
      return data as Markup | null;
    },
  });

  const { data: coverageRecord } = useQuery({
    queryKey: ["assembly_coverage_record", boqItem.id, activeProjectId],
    enabled: !!activeProjectId,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("assembly_coverage_records")
        .select("*")
        .eq("boq_item_id", boqItem.id)
        .maybeSingle();
      if (error) return null;
      return data as Database["public"]["Tables"]["assembly_coverage_records"]["Row"] | null;
    },
  });

  // Auto-open groups that actually contain rows on item switch; keep empty sections collapsed
  const [collapsedGroups, setCollapsedGroups] = useState<Set<GroupKey>>(
    new Set(["labor", "equipment", "subcontractor"]),
  );
  const initCollapsedForItemRef = useRef<string>("");

  const groupedItems = useMemo(() => {
    const primaryMat = items.filter(
      (i) =>
        i.resource_type === "material" &&
        ((i.material_category ?? (i.cell_styles as any)?.material_category) !== "accessory"),
    );
    const accessoryMat = items.filter(
      (i) =>
        i.resource_type === "material" &&
        ((i.material_category ?? (i.cell_styles as any)?.material_category) === "accessory"),
    );
    const labor = items.filter((i) => i.resource_type === "labor");
    const equipment = items.filter((i) => i.resource_type === "equipment");
    const subcontractor = items.filter((i) => i.resource_type === "subcontractor");
    return {
      material_primary: primaryMat,
      material_accessory: accessoryMat,
      labor,
      equipment,
      subcontractor,
    };
  }, [items]);

  useEffect(() => {
    if (items.length === 0) return;
    if (initCollapsedForItemRef.current === `${boqItem.id}:${items.length > 0}`) return;
    initCollapsedForItemRef.current = `${boqItem.id}:${items.length > 0}`;
    const nextCollapsed = new Set<GroupKey>();
    (Object.keys(groupedItems) as GroupKey[]).forEach((k) => {
      if (groupedItems[k].length === 0) nextCollapsed.add(k);
    });
    setCollapsedGroups(nextCollapsed);
  }, [boqItem.id, items.length, groupedItems]);

  const toggleGroup = (k: GroupKey) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  // Calculations
  const directBreakdown = useMemo(() => computeDirectUnitCost(items as any), [items]);
  const directCost = directBreakdown.directUnitCost;
  const boqQuantity = Math.max(0, Number(boqItem.quantity ?? 0));
  const multiplier = displayScope === "total" ? (boqQuantity > 0 ? boqQuantity : 1) : 1;

  const indirect = Number(markup?.indirect_pct ?? 0);
  const overhead = Number(markup?.overhead_pct ?? 0);
  const financing = Number((markup as any)?.financing_pct ?? 0);
  const insurance = Number((markup as any)?.insurance_pct ?? 0);
  const risk = Number(markup?.risk_pct ?? 0);
  const profit = Number(markup?.profit_pct ?? 0);
  const pricingPolicy =
    ((markup as any)?.pricing_policy as "additive_v2" | "cascaded_v1" | "cascaded_sheet_v1") ?? "additive_v2";

  const phase2 = useMemo(
    () =>
      computePricingPhase2({
        directUnitCost: directCost,
        quantity: Number(boqItem.quantity ?? 1),
        markups: {
          indirect_pct: indirect,
          overhead_pct: overhead,
          financing_pct: financing,
          insurance_pct: insurance,
          risk_pct: risk,
          profit_pct: profit,
          pricing_policy: pricingPolicy,
          round_up_rate: (markup as any)?.round_up_rate ?? true,
        },
        manualSellingPrice: (markup as any)?.manual_unit_price ?? (boqItem as any)?.manual_unit_price ?? null,
      }),
    [directCost, boqItem, indirect, overhead, financing, insurance, risk, profit, pricingPolicy, markup],
  );

  const scopeAudit = useMemo(
    () =>
      analyzeAssemblyScopes(
        items.map((it) => {
          const cs = (it.cell_styles ?? {}) as Record<string, unknown>;
          return {
            ...(it as unknown as ScopedAnalysisLine),
            is_split_pour: Boolean(cs["is_split_pour"]),
            allocated_qty: typeof cs["allocated_qty"] === "number" ? cs["allocated_qty"] : null,
          };
        }),
        { boqQuantity },
      ),
    [items, boqQuantity],
  );

  // Mutations
  const updateMut = useMutation({
    mutationFn: async (vars: { id: string; patch: Partial<PaItem> }) => {
      const { error } = await estimationClient
        .from("price_analysis_items")
        .update(vars.patch as any)
        .eq("id", vars.id);
      if (error) throw error;
      await syncBoqItemBreakdownFromPa(boqItem.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addMut = useMutation({
    mutationFn: async (opts: { type: ResourceType; materialCategory?: "primary" | "accessory" }) => {
      const { type, materialCategory } = opts;
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");
      const maxSort = items.reduce((m, i) => Math.max(m, i.sort_order ?? 0), 0);
      const isAccessory = type === "material" && materialCategory === "accessory";
      const { data, error } = await estimationClient
        .from("price_analysis_items")
        .insert({
          boq_item_id: boqItem.id,
          user_id: userId,
          project_id: activeProjectId,
          resource_type: type,
          description_ar: isAccessory ? "إكسسوار / مادة استهلاكية جديدة" : `مكوّن جديد`,
          unit: type === "material" ? (isAccessory ? "م²" : "م³") : type === "labor" ? "يومية" : type === "equipment" ? "ساعة" : "مقطوعية",
          quantity: 1,
          waste_pct: 0,
          unit_price: 0,
          sort_order: maxSort + 1,
          material_category: type === "material" ? (materialCategory ?? "primary") : null,
          cell_styles: (type === "material" ? { material_category: materialCategory ?? "primary" } : null) as any,
        })
        .select()
        .single();
      if (error) throw error;
      await syncBoqItemBreakdownFromPa(boqItem.id);
      return {
        row: data as PaItem,
        groupKey: (type === "material" ? (isAccessory ? "material_accessory" : "material_primary") : type) as GroupKey,
      };
    },
    onSuccess: ({ row, groupKey }) => {
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        next.delete(groupKey);
        return next;
      });
      setActiveTab("resources");
      setFocusedRowId(row.id);
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteMut = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await estimationClient.from("price_analysis_items").delete().eq("id", id);
      if (error) throw error;
      await syncBoqItemBreakdownFromPa(boqItem.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleMaterialCategoryMut = useMutation({
    mutationFn: async ({ id, currentCat }: { id: string; currentCat: string }) => {
      const item = items.find((i) => i.id === id);
      const cellStyles = (item?.cell_styles ?? {}) as Record<string, unknown>;
      const nextCat = currentCat === "accessory" ? "primary" : "accessory";
      const nextStyles = { ...cellStyles, material_category: nextCat };
      const { error } = await estimationClient
        .from("price_analysis_items")
        .update({ material_category: nextCat, cell_styles: nextStyles as any })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(isEn ? "Updated category" : "تم تحديث تصنيف المادة");
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
    },
  });

  const approveExceptionMut = useMutation({
    mutationFn: async (evidenceNote: string) => {
      if (!evidenceNote.trim()) throw new Error("أدخل مبرر ومرجع اعتماد الاستثناء");
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");
      await syncCoverageRecordFromAnalysis({
        projectId: activeProjectId,
        boqItemId: boqItem.id,
        userId,
        includedScopes: scopeAudit.includedScopes,
        excludedScopes: scopeAudit.excludedStructuralScopes,
        evidenceNote: `اعتماد استثناء النطاق: ${evidenceNote.trim()}`,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assembly_coverage_record", boqItem.id, activeProjectId] });
      setExceptionEvidenceInput("");
      toast.success("تم توثيق اعتماد استثناء النطاق في سجل المشروع");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saveRevisionMut = useMutation({
    mutationFn: async () => {
      const expectedRev = Number((boqItem as any).analysis_revision ?? 1);
      return saveProjectAnalysisRevision({
        boqItemId: boqItem.id,
        expectedAnalysisRevision: expectedRev,
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["boq_items"] });
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_markup", boqItem.id] });
      toast.success(isEn ? `Saved revision v${res.newRevision}` : `تم حفظ مراجعة التحليل بنجاح (v${res.newRevision})`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateBoqSpecs = async ({ description_ar, note }: { description_ar?: string; note?: string }) => {
    const patch: Record<string, unknown> = {};
    if (description_ar !== undefined) patch["description_ar"] = description_ar;
    if (note !== undefined) {
      patch["note"] = note;
      patch["cell_styles"] = { ...((boqItem.cell_styles as Record<string, unknown>) ?? {}), note };
    }
    const { error } = await estimationClient.from("boq_items").update(patch as any).eq("id", boqItem.id);
    if (error) throw error;
    await qc.invalidateQueries({ queryKey: ["boq_items"] });
    toast.success(isEn ? "Specification updated" : "تم تحديث مواصفة البند والملاحظات");
  };

  const openRowDetail = (row: PaItem) => {
    setEditingRowDetail(row);
    setFocusedRowId(row.id);
    setRowFormulaDraft(String((row as any).formula_expression ?? ""));
    setRowReuseCyclesDraft(String((row.cell_styles as any)?.reuse_cycles ?? 1));
    setRowProductivityDraft(String(row.productivity ?? 0));
  };

  const saveRowDetail = async () => {
    if (!editingRowDetail) return;
    const cycles = Math.max(1, Number(rowReuseCyclesDraft) || 1);
    const prevStyles = ((editingRowDetail.cell_styles ?? {}) as Record<string, unknown>);
    const nextStyles = { ...prevStyles, reuse_cycles: cycles };
    let nextQty = Number(editingRowDetail.quantity ?? 0);

    const expr = rowFormulaDraft.trim();
    if (expr) {
      const rawParams = Array.isArray((boqItem as any).analysis_parameters)
        ? ((boqItem as any).analysis_parameters as AnalysisParameter[])
        : [];
      const pMap: Record<string, AnalysisParameter> = {};
      for (const p of rawParams) pMap[p.name] = p;
      nextQty = evaluateParameterFormula(expr, pMap);
    }

    await updateMut.mutateAsync({
      id: editingRowDetail.id,
      patch: {
        formula_expression: expr || null,
        quantity: nextQty,
        productivity: Number(rowProductivityDraft) || 0,
        cell_styles: nextStyles as any,
      } as any,
    });
    const focusId = editingRowDetail.id;
    setEditingRowDetail(null);
    setFocusedRowId(focusId);
    toast.success(isEn ? "Row formula and parameters updated" : "تم تحديث تفاصيل السطر والمعادلة");
  };

  const updateMarkupPolicyMut = useMutation({
    mutationFn: async (policy: "additive_v2" | "cascaded_sheet_v1" | "cascaded_v1") => {
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");
      if (markup) {
        const { error } = await estimationClient
          .from("price_analysis_markup")
          .update({ pricing_policy: policy } as any)
          .eq("boq_item_id", boqItem.id);
        if (error) throw error;
      } else {
        const { error } = await estimationClient.from("price_analysis_markup").insert({
          boq_item_id: boqItem.id,
          user_id: userId,
          project_id: activeProjectId,
          pricing_policy: policy,
        } as any);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pa_markup", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_markup_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
  });

  const GROUPS: Array<{
    key: GroupKey;
    labelAr: string;
    labelEn: string;
    icon: React.ReactNode;
    addOpts: { type: ResourceType; materialCategory?: "primary" | "accessory" };
  }> = [
      {
        key: "material_primary",
        labelAr: "مواد أساسية",
        labelEn: "Primary Materials",
        icon: <Box className="h-4 w-4 text-slate-300" />,
        addOpts: { type: "material", materialCategory: "primary" },
      },
      {
        key: "material_accessory",
        labelAr: "إكسسوارات ومواد استهلاكية",
        labelEn: "Accessories & Consumables",
        icon: <Layers className="h-4 w-4 text-amber-300" />,
        addOpts: { type: "material", materialCategory: "accessory" },
      },
      {
        key: "labor",
        labelAr: "عمالة",
        labelEn: "Labor",
        icon: <HardHat className="h-4 w-4 text-sky-400" />,
        addOpts: { type: "labor" },
      },
      {
        key: "equipment",
        labelAr: "معدات",
        labelEn: "Equipment",
        icon: <Tractor className="h-4 w-4 text-amber-400" />,
        addOpts: { type: "equipment" },
      },
      {
        key: "subcontractor",
        labelAr: "مقاول باطن",
        labelEn: "Subcontractor",
        icon: <Handshake className="h-4 w-4 text-purple-400" />,
        addOpts: { type: "subcontractor" },
      },
    ];

  const paramCount = Array.isArray((boqItem as any).analysis_parameters)
    ? ((boqItem as any).analysis_parameters as unknown[]).length
    : 0;
  const totalMarkupPct = indirect + overhead + financing + insurance + risk + profit;
  const CollapseChevron = direction === "rtl" ? ChevronLeft : ChevronRight;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {/* 1. Unified 2-Line Header + 4 KPI Result Cards */}
      <PaWorkspaceHeader
        boqItem={boqItem}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={onSelectProject ?? (() => { })}
        language={language}
        direction={direction}
        isStandalone={isStandalone}
        from={from}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar ?? (() => { })}
        onOpenMobileSidebar={onOpenMobileSidebar}
        hasPrevItem={hasPrevItem}
        hasNextItem={hasNextItem}
        onPrevItem={onPrevItem ?? (() => { })}
        onNextItem={onNextItem ?? (() => { })}
        directUnitCost={directCost}
        approvedUnitRate={phase2.approvedUnitRate}
        itemsCount={items.length}
        isSaving={saveRevisionMut.isPending}
        onSaveRevision={() => saveRevisionMut.mutate()}
        onUpdateBoqSpecs={updateBoqSpecs}
        onClickSellingCard={() => {
          setActiveTab("resources");
          setSellingDrawerOpen((v) => !v);
        }}
      />

      {/* 2. Three Primary Workspace Tabs */}
      <div className="border-b border-border bg-card/60 px-3 py-1.5 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={activeTab === "resources" ? "default" : "outline"}
            onClick={() => setActiveTab("resources")}
            className={cn(
              "h-8 px-4 text-xs font-semibold gap-1.5",
              activeTab === "resources" && "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600",
            )}
          >
            <span>{isEn ? "Resources" : "الموارد"}</span>
            <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-mono bg-black/20 text-inherit">
              {items.length}
            </Badge>
          </Button>

          <Button
            type="button"
            size="sm"
            variant={activeTab === "basis" ? "default" : "outline"}
            onClick={() => setActiveTab("basis")}
            className={cn(
              "h-8 px-4 text-xs font-semibold gap-1.5",
              activeTab === "basis" && "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600",
            )}
          >
            <span>{isEn ? "Analysis Basis" : "أساس التحليل"}</span>
            {paramCount > 0 && (
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-mono">
                {paramCount}
              </Badge>
            )}
          </Button>

          <Button
            type="button"
            size="sm"
            variant={activeTab === "review" ? "default" : "outline"}
            onClick={() => setActiveTab("review")}
            className={cn(
              "h-8 px-4 text-xs font-semibold gap-1.5",
              activeTab === "review" && "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600",
            )}
          >
            <span>{isEn ? "Review & Control" : "المراجعة والرقابة"}</span>
            {scopeAudit.warnings.length > 0 && (
              <Badge variant="destructive" className="h-4 px-1.5 text-[10px] font-mono">
                {scopeAudit.warnings.length}
              </Badge>
            )}
          </Button>
        </div>

        {/* Manual or imported pricing status chip if active */}
        <div className="hidden sm:flex items-center gap-1.5 text-[11px]">
          {Number(boqItem.manual_unit_price ?? 0) > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[11px] text-amber-500"
              onClick={async () => {
                await clearManualPriceForBoqItem(boqItem.id);
                await qc.invalidateQueries({ queryKey: ["boq_items"] });
                toast.success("تم إلغاء السعر اليدوي والعودة إلى التحليل");
              }}
            >
              إلغاء السعر اليدوي
            </Button>
          )}
          {items.length === 0 && Number(boqItem.imported_unit_rate ?? 0) > 0 && boqItem.rate_source !== "imported" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[11px] text-primary"
              onClick={async () => {
                await restoreImportedRateForBoqItem(boqItem.id);
                await qc.invalidateQueries({ queryKey: ["boq_items"] });
                toast.success("تمت استعادة السعر المستورد كمرجع نشط");
              }}
            >
              استعادة السعر المستورد ({fmtSAR(Number(boqItem.imported_unit_rate), language)})
            </Button>
          )}
        </div>
      </div>

      {/* 3. Tab Content */}
      {activeTab === "basis" && (
        <PaBasisTab
          boqItem={boqItem}
          items={items}
          language={language}
          onParametersCommitted={() => {
            qc.invalidateQueries({ queryKey: ["boq_items"] });
            qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
          }}
          onOpenRowFormula={(rowId) => {
            const found = items.find((i) => i.id === rowId);
            if (found) openRowDetail(found);
          }}
        />
      )}

      {activeTab === "review" && (
        <PaReviewControlTab
          boqItem={boqItem}
          items={items}
          directUnitCost={directCost}
          scopeWarnings={scopeAudit.warnings}
          coverageRecord={coverageRecord}
          exceptionEvidenceInput={exceptionEvidenceInput}
          onChangeExceptionEvidence={setExceptionEvidenceInput}
          onApproveException={() => approveExceptionMut.mutate(exceptionEvidenceInput)}
          approvingException={approveExceptionMut.isPending}
          onFocusRow={(rowId) => {
            setActiveTab("resources");
            setFocusedRowId(rowId);
          }}
          language={language}
        />
      )}

      {activeTab === "resources" && (
        <>
          {/* Action Strip matching reference: + إضافة مورد · اختيار من عروض الأسعار · استيراد Excel · استدعاء نموذج ··· | لكل وحدة / لكامل الكمية */}
          <div className="border-b border-border bg-card/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    className="h-8 gap-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{isEn ? "Add Resource" : "إضافة مورد"}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "material", materialCategory: "primary" })}>
                    <Box className="me-2 h-3.5 w-3.5 text-primary" />
                    {isEn ? "Primary Material" : "مادة أساسية (خرسانة / حديد)"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "material", materialCategory: "accessory" })}>
                    <Layers className="me-2 h-3.5 w-3.5 text-amber-500" />
                    {isEn ? "Accessories & Consumables" : "إكسسوارات ومواد استهلاكية"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "labor" })}>
                    <HardHat className="me-2 h-3.5 w-3.5 text-sky-500" />
                    {isEn ? "Labor" : "عمالة"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "equipment" })}>
                    <Tractor className="me-2 h-3.5 w-3.5 text-amber-500" />
                    {isEn ? "Equipment" : "معدات"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "subcontractor" })}>
                    <Handshake className="me-2 h-3.5 w-3.5 text-purple-500" />
                    {isEn ? "Subcontractor" : "مقاول باطن"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs"
                onClick={() => {
                  setQuoteDialogType("material");
                  setQuoteDialogOpen(true);
                }}
              >
                <ShoppingBag className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{isEn ? "Pick from Quotes" : "اختيار من عروض الأسعار"}</span>
              </Button>

              <ImportPaDialog boqItemId={boqItem.id} triggerLabel={isEn ? "Import Excel" : "استيراد Excel"} />

              {onOpenTemplateCaller && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs"
                  onClick={onOpenTemplateCaller}
                >
                  <LayoutTemplate className="h-3.5 w-3.5 text-primary" />
                  <span>{isEn ? "Call Template" : "استدعاء نموذج"}</span>
                </Button>
              )}

              {/* Secondary Save/Publish/Export Menu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 px-2 text-xs gap-1"
                    title={isEn ? "More Actions" : "حفظ نموذج والتصدير"}
                  >
                    <MoreVertical className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">{isEn ? "Save & Export" : "المكتبة والتصدير"}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem
                    disabled={items.length === 0}
                    onClick={() => setSaveTemplateDialogOpen(true)}
                  >
                    <BookmarkPlus className="me-2 h-3.5 w-3.5 text-primary" />
                    {t("knowledge.saveAsTemplate", "حفظ البند كنموذج")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={items.length === 0}
                    onClick={() => setPublishPriceDialogOpen(true)}
                  >
                    <DatabaseIcon className="me-2 h-3.5 w-3.5 text-emerald-500" />
                    {selectedLineIds.size > 0
                      ? `إضافة (${selectedLineIds.size}) لمكتبة الأسعار`
                      : t("knowledge.publishToPriceLibrary", "إضافة لمكتبة الأسعار")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => exportPriceAnalysis(boqItem, items, markup ?? null, undefined, language, "tender_commercial")}
                  >
                    <Download className="me-2 h-3.5 w-3.5" />
                    {isEn ? "Export Rate Build-Up (Tender)" : "تصدير Excel (تقرير المنافسة التجاري)"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => exportPriceAnalysis(boqItem, items, null, undefined, language, "library_direct_only")}
                  >
                    <FileSpreadsheet className="me-2 h-3.5 w-3.5 text-emerald-500" />
                    {isEn ? "Export Direct Cost Only" : "تصدير Excel (التكلفة المباشرة فقط)"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {/* Unit vs Total Quantity Toggle */}
            <div
              role="group"
              aria-label={isEn ? "Quantity Display Basis" : "نطاق عرض الكمية"}
              className="flex items-center rounded-md border border-border bg-background/80 p-0.5 text-[11px]"
            >
              <button
                type="button"
                onClick={() => setDisplayScope("unit")}
                className={cn(
                  "rounded px-2.5 py-1 font-medium transition-colors flex items-center gap-1.5",
                  displayScope === "unit"
                    ? "bg-emerald-600/20 text-emerald-500 border border-emerald-500/40"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span className={cn("h-2 w-2 rounded-full", displayScope === "unit" ? "bg-emerald-500" : "bg-muted-foreground/40")} />
                <span>{isEn ? "Per Unit" : "لكل وحدة"}</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayScope("total")}
                className={cn(
                  "rounded px-2.5 py-1 font-medium transition-colors flex items-center gap-1.5",
                  displayScope === "total"
                    ? "bg-emerald-600/20 text-emerald-500 border border-emerald-500/40"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span className={cn("h-2 w-2 rounded-full", displayScope === "total" ? "bg-emerald-500" : "bg-muted-foreground/40")} />
                <span>
                  {isEn ? `Total Qty (${fmtNumber(boqQuantity, 0)})` : `لكامل الكمية (${fmtNumber(boqQuantity, 0)})`}
                </span>
              </button>
            </div>
          </div>

          {/* Resource Scrollable Table — Immediately Visible Above the Fold at 1366x768 */}
          <div className="flex-1 overflow-auto">
            {items.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-12 text-center px-4">
                <p className="text-sm font-semibold text-foreground">
                  {isEn ? "No resources added to this item yet." : "البند غير مسعّر بعد — ابدأ بإضافة مورد أو استدعاء نموذج:"}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "material", materialCategory: "primary" })}>
                    <Plus className="h-3.5 w-3.5 text-primary" /> مادة أساسية
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "material", materialCategory: "accessory" })}>
                    <Plus className="h-3.5 w-3.5 text-amber-500" /> إكسسوارات ومواد استهلاكية
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "labor" })}>
                    <Plus className="h-3.5 w-3.5 text-sky-500" /> عمالة
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "equipment" })}>
                    <Plus className="h-3.5 w-3.5 text-amber-500" /> معدات
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "subcontractor" })}>
                    <Plus className="h-3.5 w-3.5 text-purple-500" /> مقاول باطن
                  </Button>
                </div>
              </div>
            ) : (
              <table className="w-full min-w-[920px] border-collapse text-xs tabular-nums">
                <thead className="sticky top-0 z-20 bg-slate-900 text-slate-100 border-b border-border text-[11px] font-bold">
                  <tr>
                    <th className="px-3 py-2 text-start w-[28%]">{isEn ? "Resource" : "المورد"}</th>
                    <th className="px-2 py-2 text-center w-[7%]">{isEn ? "Unit" : "الوحدة"}</th>
                    <th className="px-2 py-2 text-center w-[10%]">{isEn ? "Net Qty" : "الصافي"}</th>
                    <th className="px-2 py-2 text-center w-[8%]">{isEn ? "Waste" : "الهالك"}</th>
                    <th className="px-2 py-2 text-center w-[12%]">
                      {isEn ? "Loaded Qty" : displayScope === "total" ? "الكمية المحمّلة" : "الاستهلاك المحمّل"}
                    </th>
                    <th className="px-2 py-2 text-center w-[10%]">{isEn ? "Rate" : "سعر المورد"}</th>
                    <th className="px-2 py-2 text-center w-[11%]">
                      {isEn
                        ? displayScope === "total" ? "Total Cost" : "Unit Cost"
                        : displayScope === "total" ? "إجمالي التكلفة" : "تكلفة الوحدة"}
                    </th>
                    <th className="px-2 py-2 text-start w-[14%]">{isEn ? "Notes" : "ملاحظات"}</th>
                    <th className="px-1 py-2 text-center w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {GROUPS.map((grp) => {
                    const rows = groupedItems[grp.key];
                    const isCollapsed = collapsedGroups.has(grp.key);
                    const groupTotal = rows.reduce((s, r) => {
                      const cycles = Number((r.cell_styles as any)?.reuse_cycles ?? 1) || 1;
                      const calc = computeLoadedResourceConsumption({
                        resourceType: r.resource_type,
                        netQty: Number(r.quantity ?? 0),
                        wastePct: Number(r.waste_pct ?? 0),
                        reuseCycles: cycles,
                      });
                      return s + calc.loadedQty * Number(r.unit_price ?? 0) * multiplier;
                    }, 0);

                    return (
                      <GroupRowsFragment
                        key={grp.key}
                        group={grp}
                        rows={rows}
                        isCollapsed={isCollapsed}
                        onToggle={() => toggleGroup(grp.key)}
                        CollapseChevron={CollapseChevron}
                        groupTotal={groupTotal}
                        multiplier={multiplier}
                        displayScope={displayScope}
                        isEn={isEn}
                        language={language}
                        focusedRowId={focusedRowId}
                        selectedLineIds={selectedLineIds}
                        onToggleLine={(id, checked) => {
                          setSelectedLineIds((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(id);
                            else next.delete(id);
                            return next;
                          });
                        }}
                        onUpdateRow={(id, patch) => updateMut.mutate({ id, patch })}
                        onToggleMatCategory={(id, cat) => toggleMaterialCategoryMut.mutate({ id, currentCat: cat })}
                        onDeleteRow={(id) => deleteMut.mutate(id)}
                        onOpenDetail={openRowDetail}
                        onQuickAdd={() => addMut.mutate(grp.addOpts)}
                      />
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* 4. Bottom Collapsible Selling Strip ("تفاصيل سعر البيع" — Collapsed by Default) */}
      <div className="border-t border-border bg-card/90 shrink-0">
        <button
          type="button"
          onClick={() => setSellingDrawerOpen((v) => !v)}
          aria-expanded={sellingDrawerOpen}
          className="w-full px-4 py-2 flex flex-wrap items-center justify-between gap-2 hover:bg-muted/30 transition-colors text-xs"
        >
          <div className="flex items-center gap-2 font-bold text-foreground">
            {sellingDrawerOpen ? <ChevronDown className="h-4 w-4 text-primary" /> : <CollapseChevron className="h-4 w-4 text-primary" />}
            <Tag className="h-3.5 w-3.5 text-emerald-500" />
            <span>{isEn ? "Selling Rate Details & Markups" : "تفاصيل سعر البيع"}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-muted-foreground">
            <span>{isEn ? "Markups:" : "إجمالي التحميلات:"} <strong className="text-foreground">{roundTo(totalMarkupPct, 2)}%</strong></span>
            <span>{isEn ? "Raw:" : "الخام:"} <strong className="text-foreground">{fmtSAR(phase2.rawUnitSellingPrice, language)}</strong></span>
            <span>
              {isEn ? "Approved (ROUNDUP):" : "فئة البيع المعتمدة:"}{" "}
              <strong className="text-emerald-500">{fmtSAR(phase2.approvedUnitRate, language)}</strong>
            </span>
          </div>
        </button>

        {sellingDrawerOpen && (
          <div className="border-t border-border/60 bg-secondary/25 px-4 py-3 space-y-2.5 text-xs tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/40">
              <span className="text-[11px] text-muted-foreground">
                {isEn ? "Pricing Policy" : "سياسة احتساب التحميلات"}
              </span>
              <Select
                value={pricingPolicy}
                onValueChange={(v) => updateMarkupPolicyMut.mutate(v as any)}
              >
                <SelectTrigger className="h-7 w-64 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="additive_v2">{isEn ? "Taqdiri Additive (Direct × (1 + Σ%))" : "سياسة تقديري التجميعية (Additive V2)"}</SelectItem>
                  <SelectItem value="cascaded_sheet_v1">{isEn ? "Cascaded Sheet (F96 × Risk × Profit)" : "سياسة الشيت المرجعي المتدرجة (Cascaded)"}</SelectItem>
                  <SelectItem value="cascaded_v1">{isEn ? "Legacy Cascaded (V1)" : "سياسة قديمة متسلسلة (V1)"}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 md:grid-cols-4">
              <SumLine label={t("pa.directCostLabel", "التكلفة المباشرة")} value={fmtSAR(directCost, language)} />
              <MarkupLine label={t("pa.indirectLabel", "تكلفة غير مباشرة")} pct={indirect} value={phase2.indirectVal} field="indirect_pct" boqItemId={boqItem.id} markup={markup} projectId={activeProjectId} lang={language} />
              <MarkupLine label={t("pa.overheadLabel", "مصاريف عامة")} pct={overhead} value={phase2.overheadVal} field="overhead_pct" boqItemId={boqItem.id} markup={markup} projectId={activeProjectId} lang={language} />
              <MarkupLine label={isEn ? "Financing" : "التمويل"} pct={financing} value={phase2.financingVal} field="financing_pct" boqItemId={boqItem.id} markup={markup} projectId={activeProjectId} lang={language} />
              <MarkupLine label={isEn ? "Insurance & Bonds" : "التأمين والضمانات"} pct={insurance} value={phase2.insuranceVal} field="insurance_pct" boqItemId={boqItem.id} markup={markup} projectId={activeProjectId} lang={language} />
              <MarkupLine label={t("pa.riskLabel", "المخاطر")} pct={risk} value={phase2.riskVal} field="risk_pct" boqItemId={boqItem.id} markup={markup} projectId={activeProjectId} lang={language} />
              <MarkupLine label={t("pa.profitLabel", "الربح")} pct={profit} value={phase2.profitVal} field="profit_pct" boqItemId={boqItem.id} markup={markup} projectId={activeProjectId} lang={language} />
              <SumLine label={isEn ? "Raw Before Roundup" : "سعر البيع الخام قبل التقريب"} value={fmtSAR(phase2.rawUnitSellingPrice, language)} />
              <SumLine label={isEn ? "ROUNDUP Impact" : "أثر تقريب الفئة (ROUNDUP)"} value={`+${fmtSAR(phase2.roundingDifferencePerUnit, language)}`} />
            </div>
          </div>
        )}
      </div>

      {/* Dialogs */}
      <SelectQuoteDialog
        open={quoteDialogOpen}
        onOpenChange={setQuoteDialogOpen}
        boqItemId={boqItem.id}
        projectId={activeProjectId}
        defaultType={quoteDialogType}
      />

      <SaveAnalysisTemplateDialog
        open={saveTemplateDialogOpen}
        onOpenChange={setSaveTemplateDialogOpen}
        boqItem={boqItem}
        projectId={activeProjectId}
        onSaved={() => {
          qc.invalidateQueries({ queryKey: ["knowledge_templates"] });
        }}
      />

      <PublishPriceEvidenceDialog
        open={publishPriceDialogOpen}
        onOpenChange={setPublishPriceDialogOpen}
        boqItem={boqItem}
        projectId={activeProjectId}
        selectedLines={selectedLineIds.size > 0 ? items.filter((i) => selectedLineIds.has(i.id)) : items}
        onPublished={() => {
          setSelectedLineIds(new Set());
          qc.invalidateQueries({ queryKey: ["knowledge_price_evidence"] });
        }}
      />

      {/* Row Formula, Source & Reuse Cycles Inspector */}
      <Dialog open={!!editingRowDetail} onOpenChange={(o) => !o && setEditingRowDetail(null)}>
        <DialogContent className="max-w-lg" dir={direction}>
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-primary" />
              <span>{isEn ? "Resource Formula, Source & Cycles" : "تفاصيل السطر والمعادلة والمصدر"}</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              {editingRowDetail?.description_ar}
            </DialogDescription>
          </DialogHeader>
          {editingRowDetail && (
            <div className="space-y-3 text-xs">
              <div className="rounded border border-border bg-muted/30 p-2.5 space-y-1 text-[11px]">
                <div>
                  المصدر:{" "}
                  <strong>
                    {editingRowDetail.quote_item_id || editingRowDetail.supplier_quote_id
                      ? "عرض سعر مورد موثق"
                      : (editingRowDetail as any).source_ref?.fileName
                        ? `ملف Excel (${(editingRowDetail as any).source_ref.fileName})`
                        : "إدخال / مرجع داخلي"}
                  </strong>
                </div>
                <div>الوحدة الحالية: <strong>{editingRowDetail.unit}</strong></div>
              </div>

              <div className="grid gap-1.5">
                <Label>معادلة الكمية الصافية (مثال: 2 / thickness)</Label>
                <Input
                  value={rowFormulaDraft}
                  onChange={(e) => setRowFormulaDraft(e.target.value)}
                  placeholder="مثال: 2 / thickness أو 1.00"
                  className="h-8 font-mono text-xs"
                  dir="ltr"
                />
              </div>

              {editingRowDetail.resource_type === "material" ? (
                <div className="grid gap-1.5">
                  <Label>عدد دورات الاستخدام (للشدات وإعادة الاستعمال، الافتراضي 1)</Label>
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    value={rowReuseCyclesDraft}
                    onChange={(e) => setRowReuseCyclesDraft(e.target.value)}
                    className="h-8 font-mono text-xs"
                  />
                </div>
              ) : (
                <div className="grid gap-1.5">
                  <Label>الإنتاجية المرجعية (Productivity)</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={rowProductivityDraft}
                    onChange={(e) => setRowProductivityDraft(e.target.value)}
                    className="h-8 font-mono text-xs"
                  />
                </div>
              )}
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditingRowDetail(null)}>
              إلغاء
            </Button>
            <Button type="button" size="sm" onClick={saveRowDetail}>
              حفظ والعودة للصف
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function GroupRowsFragment({
  group,
  rows,
  isCollapsed,
  onToggle,
  CollapseChevron,
  groupTotal,
  multiplier,
  displayScope,
  isEn,
  language,
  focusedRowId,
  selectedLineIds,
  onToggleLine,
  onUpdateRow,
  onToggleMatCategory,
  onDeleteRow,
  onOpenDetail,
  onQuickAdd,
}: {
  group: { key: GroupKey; labelAr: string; labelEn: string; icon: React.ReactNode };
  rows: PaItem[];
  isCollapsed: boolean;
  onToggle: () => void;
  CollapseChevron: typeof ChevronLeft;
  groupTotal: number;
  multiplier: number;
  displayScope: "unit" | "total";
  isEn: boolean;
  language: "ar" | "en";
  focusedRowId: string | null;
  selectedLineIds: Set<string>;
  onToggleLine: (id: string, checked: boolean) => void;
  onUpdateRow: (id: string, patch: Partial<PaItem>) => void;
  onToggleMatCategory: (id: string, cat: string) => void;
  onDeleteRow: (id: string) => void;
  onOpenDetail: (row: PaItem) => void;
  onQuickAdd: () => void;
}) {
  return (
    <>
      <tr className="bg-slate-800/45 border-y border-border/70">
        <td colSpan={6} className="px-3 py-1.5">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!isCollapsed}
            className="flex items-center gap-2 font-bold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary rounded px-1 py-0.5 w-full text-start"
          >
            {isCollapsed ? (
              <CollapseChevron className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />
            )}
            {group.icon}
            <span>{isEn ? group.labelEn : group.labelAr}</span>
            <span className="text-[11px] font-normal text-muted-foreground">({rows.length})</span>
          </button>
        </td>
        <td className="px-2 py-1.5 text-center font-mono font-bold text-foreground">
          {groupTotal > 0 ? fmtNumber(groupTotal, 2) : ""}
        </td>
        <td colSpan={2} className="px-2 py-1.5 text-end">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[10px] text-muted-foreground hover:text-primary"
            onClick={onQuickAdd}
          >
            <Plus className="h-3 w-3 me-0.5" />
            {isEn ? "Add" : "إضافة"}
          </Button>
        </td>
      </tr>

      {!isCollapsed &&
        rows.map((row) => {
          const cs = (row.cell_styles ?? {}) as CellStyles;
          const cycles = Number((cs as any)?.reuse_cycles ?? 1) || 1;
          const waste = row.resource_type === "material" ? Number(row.waste_pct ?? 0) : 0;
          const net = Number(row.quantity ?? 0);
          const loaded = computeLoadedResourceConsumption({
            resourceType: row.resource_type,
            netQty: net,
            wastePct: waste,
            reuseCycles: cycles,
          }).loadedQty;
          const displayedNet = net * multiplier;
          const displayedLoaded = loaded * multiplier;
          const unitRate = Number(row.unit_price ?? 0);
          const displayedCost = displayedLoaded * unitRate;
          const noteVal = (cs as any)?.note || row.line_note || "";
          const formulaExpr = (row as any).formula_expression as string | null | undefined;
          const matCat = row.material_category ?? ((cs as any)?.material_category as string | undefined) ?? "primary";

          const loadedTooltip =
            row.resource_type === "material"
              ? `${fmtNumber(net, 3)} × (1 + ${waste}%)${cycles > 1 ? ` ÷ ${cycles} استخدامات` : ""}${displayScope === "total" ? ` × ${fmtNumber(multiplier, 2)}` : ""
              } = ${fmtNumber(displayedLoaded, 3)}`
              : `${fmtNumber(displayedLoaded, 3)}`;

          const costTooltip = `${fmtNumber(displayedLoaded, 3)} × ${fmtNumber(unitRate, 2)} = ${fmtSAR(displayedCost, language)}`;

          return (
            <tr
              key={row.id}
              data-row-id={row.id}
              className={cn(
                "group border-b border-border/40 hover:bg-muted/20 transition-colors",
                focusedRowId === row.id && "ring-1 ring-inset ring-emerald-500 bg-emerald-500/5",
              )}
            >
              {/* 1. Resource */}
              <td className="px-2.5 py-1.5">
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={selectedLineIds.has(row.id)}
                    onCheckedChange={(checked) => onToggleLine(row.id, Boolean(checked))}
                    aria-label={`تحديد ${row.description_ar}`}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  {getResourceRowIcon(row, group.key)}
                  <InlineTextCell
                    value={row.description_ar}
                    onCommit={(val) => onUpdateRow(row.id, { description_ar: val || "—" })}
                    className="font-medium text-foreground flex-1"
                  />
                  {formulaExpr && (
                    <Badge
                      variant="outline"
                      title={`معادلة: ${formulaExpr}`}
                      className="text-[9px] px-1 py-0 h-4 font-mono text-sky-400 border-sky-400/40 shrink-0"
                    >
                      fx
                    </Badge>
                  )}
                </div>
              </td>

              {/* 2. Unit */}
              <td className="px-1.5 py-1.5 text-center">
                <InlineTextCell
                  value={row.unit}
                  onCommit={(val) => onUpdateRow(row.id, { unit: val || "وحدة" })}
                  className="text-center text-muted-foreground"
                />
              </td>

              {/* 3. Net Qty (Editable, light-blue numeric pill) */}
              <td className="px-1.5 py-1.5 text-center">
                <InlineNumericPill
                  value={displayedNet}
                  readOnly={displayScope === "total"}
                  decimals={3}
                  onCommit={(val) => onUpdateRow(row.id, { quantity: val })}
                  title={formulaExpr ? `نابع من معادلة: ${formulaExpr}` : undefined}
                />
              </td>

              {/* 4. Waste % */}
              <td className="px-1.5 py-1.5 text-center">
                {row.resource_type === "material" ? (
                  <InlineNumericPill
                    value={waste}
                    decimals={1}
                    suffix="%"
                    onCommit={(val) => onUpdateRow(row.id, { waste_pct: Math.max(0, val) })}
                  />
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>

              {/* 5. Loaded Consumption (Calculated, read-only with explanatory tooltip) */}
              <td className="px-1.5 py-1.5 text-center">
                <div
                  title={loadedTooltip}
                  className="mx-auto flex h-7 w-24 items-center justify-center rounded border border-sky-400/40 bg-sky-200/90 dark:bg-sky-200 text-slate-900 font-mono text-xs font-bold cursor-help select-all"
                >
                  {fmtNumber(displayedLoaded, 3)}
                </div>
              </td>

              {/* 6. Unit Price (Editable, light-blue numeric pill) */}
              <td className="px-1.5 py-1.5 text-center">
                <InlineNumericPill
                  value={unitRate}
                  decimals={2}
                  onCommit={(val) => onUpdateRow(row.id, { unit_price: Math.max(0, val) })}
                />
              </td>

              {/* 7. Unit / Total Cost (Calculated, read-only with explanatory tooltip) */}
              <td className="px-1.5 py-1.5 text-center">
                <div
                  title={costTooltip}
                  className="mx-auto flex h-7 w-24 items-center justify-center rounded border border-sky-400/40 bg-sky-200/90 dark:bg-sky-200 text-slate-900 font-mono text-xs font-bold cursor-help select-all"
                >
                  {fmtNumber(displayedCost, 2)}
                </div>
              </td>

              {/* 8. Notes + Reuse Cycles Pill */}
              <td className="px-1.5 py-1.5">
                <div className="flex items-center gap-1">
                  {cycles > 1 && (
                    <button
                      type="button"
                      onClick={() => onOpenDetail(row)}
                      className="rounded border border-sky-400/40 bg-sky-200/90 px-2 py-0.5 text-[10px] font-bold text-slate-900 shrink-0"
                    >
                      {cycles} استخدامات
                    </button>
                  )}
                  <InlineTextCell
                    value={noteVal}
                    placeholder="—"
                    onCommit={(val) => {
                      const nextStyles = { ...cs, note: val };
                      onUpdateRow(row.id, { line_note: val || null, cell_styles: nextStyles as any });
                    }}
                    className="text-muted-foreground flex-1 text-[11px]"
                  />
                </div>
              </td>

              {/* 9. Row Menu */}
              <td className="px-1 py-1.5 text-center">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                      aria-label="خيارات السطر"
                    >
                      <MoreVertical className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onOpenDetail(row)}>
                      <SlidersHorizontal className="me-2 h-3.5 w-3.5 text-primary" />
                      تفاصيل المعادلة والمصدر والدورات
                    </DropdownMenuItem>
                    {row.resource_type === "material" && (
                      <DropdownMenuItem onClick={() => onToggleMatCategory(row.id, matCat)}>
                        <ArrowLeftRight className="me-2 h-3.5 w-3.5" />
                        {matCat === "accessory" ? "نقل إلى مواد أساسية" : "نقل إلى إكسسوارات ومواد استهلاكية"}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive" onClick={() => onDeleteRow(row.id)}>
                      <Trash2 className="me-2 h-3.5 w-3.5" />
                      حذف المورد
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </td>
            </tr>
          );
        })}
    </>
  );
}

function InlineNumericPill({
  value,
  decimals = 2,
  suffix = "",
  readOnly = false,
  onCommit,
  title,
}: {
  value: number;
  decimals?: number;
  suffix?: string;
  readOnly?: boolean | undefined;
  onCommit: (next: number) => void;
  title?: string | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  if (editing && !readOnly) {
    return (
      <Input
        autoFocus
        type="number"
        step="any"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const parsed = Number(draft);
          if (Number.isFinite(parsed) && Math.abs(parsed - value) > 1e-9) {
            onCommit(parsed);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(String(value));
            setEditing(false);
          }
        }}
        className="h-7 w-24 mx-auto text-center font-mono text-xs font-bold bg-white text-slate-900 border-primary"
      />
    );
  }

  return (
    <button
      type="button"
      disabled={readOnly}
      onClick={() => !readOnly && setEditing(true)}
      title={title ?? (readOnly ? "بدّل إلى «لكل وحدة» للتعديل" : "انقر للتعديل")}
      className={cn(
        "mx-auto flex h-7 min-w-[64px] w-24 items-center justify-center rounded border border-sky-400/50 bg-sky-100/95 dark:bg-sky-200 px-1.5 font-mono text-xs font-bold text-slate-900 transition-colors",
        !readOnly && "hover:border-primary hover:bg-sky-50 cursor-pointer",
        readOnly && "opacity-85 cursor-default",
      )}
    >
      {fmtNumber(value, decimals)}
      {suffix}
    </button>
  );
}

function InlineTextCell({
  value,
  placeholder = "—",
  onCommit,
  className,
}: {
  value: string;
  placeholder?: string;
  onCommit: (next: string) => void;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  if (editing) {
    return (
      <Input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (draft !== value) onCommit(draft);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(value);
            setEditing(false);
          }
        }}
        className="h-7 text-xs px-1.5 bg-background"
      />
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => setEditing(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setEditing(true);
        }
      }}
      title="انقر للتحرير"
      className={cn("cursor-pointer rounded px-1 py-0.5 hover:bg-muted/40 truncate", className)}
    >
      {value || placeholder}
    </div>
  );
}

function SumLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold text-foreground">{value}</span>
    </div>
  );
}

function MarkupLine({
  label,
  pct,
  value,
  field,
  boqItemId,
  markup,
  projectId,
  lang,
}: {
  label: string;
  pct: number;
  value: number;
  field: "indirect_pct" | "overhead_pct" | "financing_pct" | "insurance_pct" | "risk_pct" | "profit_pct";
  boqItemId: string;
  markup: Markup | null | undefined;
  projectId: string | null;
  lang?: "ar" | "en";
}) {
  const qc = useQueryClient();
  const mut = useMutation({
    mutationFn: async (newPct: number) => {
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");
      if (markup) {
        const { error } = await estimationClient
          .from("price_analysis_markup")
          .update({ [field]: newPct } as Partial<Markup>)
          .eq("boq_item_id", boqItemId);
        if (error) throw error;
      } else {
        const { error } = await estimationClient.from("price_analysis_markup").insert({
          boq_item_id: boqItemId,
          user_id: userId,
          project_id: projectId,
          indirect_pct: field === "indirect_pct" ? newPct : 0,
          overhead_pct: field === "overhead_pct" ? newPct : 0,
          financing_pct: field === "financing_pct" ? newPct : 0,
          insurance_pct: field === "insurance_pct" ? newPct : 0,
          risk_pct: field === "risk_pct" ? newPct : 0,
          profit_pct: field === "profit_pct" ? newPct : 0,
        } as any);
        if (error) throw error;
      }
      await syncBoqItemBreakdownFromPa(boqItemId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pa_markup", boqItemId] });
      qc.invalidateQueries({ queryKey: ["pa_markup_project", projectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {label}
        <Input
          type="number"
          step="0.5"
          defaultValue={pct}
          onBlur={(e) => {
            const v = Number(e.target.value);
            if (v !== pct) mut.mutate(v);
          }}
          className="h-6 w-14 px-1.5 text-center text-xs"
        />
        <span className="text-[10px] text-muted-foreground">%</span>
      </span>
      <span className="font-semibold text-foreground">{fmtSAR(value, lang)}</span>
    </div>
  );
}
