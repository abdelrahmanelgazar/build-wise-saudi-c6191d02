import { Fragment, useEffect, useMemo, useRef, useState } from "react";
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
  Handshake,
  HardHat,
  Layers,
  LayoutTemplate,
  MoreVertical,
  Plus,
  RotateCcw,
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
import {
  computeDirectUnitCost,
  computeMaterialSplitCosts,
  computePricingPhase2,
  roundTo,
} from "@/lib/estimation-calc";
import {
  analyzeAssemblyScopes,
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
import { UomPicker } from "./uom-picker";
import { exportPriceAnalysis } from "@/lib/pa-export";
import { useLanguage } from "@/lib/i18n";

type BoqRow = Database["public"]["Tables"]["boq_items"]["Row"];
type PaItem = Database["public"]["Tables"]["price_analysis_items"]["Row"];
type Markup = Database["public"]["Tables"]["price_analysis_markup"]["Row"];
type ResourceType = Database["public"]["Enums"]["resource_type"];

type GroupKey =
  | "materials_root"
  | "material_primary"
  | "material_accessory"
  | "equipment"
  | "labor"
  | "subcontractor";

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

const DEFAULT_COL_WIDTHS = {
  resource: 280,
  unit: 80,
  net: 105,
  waste: 85,
  loaded: 120,
  rate: 105,
  cost: 120,
  notes: 170,
  actions: 44,
};

interface SheetDims {
  colWidths: Partial<typeof DEFAULT_COL_WIDTHS>;
  rowHeight: number;
  groupHeight: number;
  dirOverride: "auto" | "rtl" | "ltr";
}

function readWorkspacePrefs(): { displayScope?: "unit" | "total" } {
  try {
    return JSON.parse(localStorage.getItem(PREF_STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function readSheetDims(boqItemId: string): SheetDims {
  try {
    const raw = JSON.parse(localStorage.getItem(`taqdiri:pa-sheet-dims:v4:${boqItemId}`) ?? "{}");
    return {
      colWidths: raw.colWidths ?? {},
      rowHeight: Number(raw.rowHeight) || 38,
      groupHeight: Number(raw.groupHeight) || 34,
      dirOverride: raw.dirOverride === "rtl" || raw.dirOverride === "ltr" ? raw.dirOverride : "auto",
    };
  } catch {
    return { colWidths: {}, rowHeight: 38, groupHeight: 34, dirOverride: "auto" };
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
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");

  // Sheet dimensions & direction preferences persisted locally per boqItem
  const [sheetDims, setSheetDims] = useState<SheetDims>(() => readSheetDims(boqItem.id));
  useEffect(() => {
    setSheetDims(readSheetDims(boqItem.id));
  }, [boqItem.id]);

  useEffect(() => {
    try {
      localStorage.setItem(`taqdiri:pa-sheet-dims:v4:${boqItem.id}`, JSON.stringify(sheetDims));
    } catch {
      // ignore storage errors
    }
  }, [boqItem.id, sheetDims]);

  const effectiveSheetDir: "rtl" | "ltr" =
    sheetDims.dirOverride === "auto" ? direction : sheetDims.dirOverride;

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

  // Cross-tab synchronization listener
  useEffect(() => {
    if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
    const ch = new BroadcastChannel("taqdiri:domain-events");
    ch.onmessage = (ev) => {
      const msg = ev.data as { entity?: string; entityId?: string; projectId?: string };
      if (msg?.entity === "rate_analysis" && msg.entityId === boqItem.id) {
        void qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
        void qc.invalidateQueries({ queryKey: ["pa_markup", boqItem.id] });
        void qc.invalidateQueries({ queryKey: ["boq_items"] });
      }
    };
    return () => ch.close();
  }, [boqItem.id, qc]);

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

  const [collapsedGroups, setCollapsedGroups] = useState<Set<GroupKey>>(
    new Set(["equipment", "labor", "subcontractor"]),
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
    const equipment = items.filter((i) => i.resource_type === "equipment");
    const labor = items.filter((i) => i.resource_type === "labor");
    const subcontractor = items.filter((i) => i.resource_type === "subcontractor");
    return {
      material_primary: primaryMat,
      material_accessory: accessoryMat,
      equipment,
      labor,
      subcontractor,
    };
  }, [items]);

  useEffect(() => {
    if (items.length === 0) return;
    if (initCollapsedForItemRef.current === `${boqItem.id}:${items.length > 0}`) return;
    initCollapsedForItemRef.current = `${boqItem.id}:${items.length > 0}`;
    const nextCollapsed = new Set<GroupKey>();
    if (groupedItems.material_primary.length === 0) nextCollapsed.add("material_primary");
    if (groupedItems.material_accessory.length === 0) nextCollapsed.add("material_accessory");
    if (groupedItems.equipment.length === 0) nextCollapsed.add("equipment");
    if (groupedItems.labor.length === 0) nextCollapsed.add("labor");
    if (groupedItems.subcontractor.length === 0) nextCollapsed.add("subcontractor");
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

  const analysisParams: AnalysisParameter[] = useMemo(() => {
    const raw = (boqItem as any).analysis_parameters;
    return Array.isArray(raw) ? (raw as AnalysisParameter[]) : [];
  }, [boqItem]);

  // Mutations
  const updateMut = useMutation({
    mutationFn: async (vars: { id: string; patch: Partial<PaItem> }) => {
      setSaveState("saving");
      const { error } = await estimationClient
        .from("price_analysis_items")
        .update(vars.patch as any)
        .eq("id", vars.id);
      if (error) throw error;
      await syncBoqItemBreakdownFromPa(boqItem.id);
    },
    onSuccess: () => {
      setSaveState("saved");
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => {
      setSaveState("error");
      toast.error(e.message);
    },
  });

  const addMut = useMutation({
    mutationFn: async (opts: { type: ResourceType; materialCategory?: "primary" | "accessory" }) => {
      setSaveState("saving");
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
      setSaveState("saved");
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        next.delete("materials_root");
        next.delete(groupKey);
        return next;
      });
      setActiveTab("resources");
      setFocusedRowId(row.id);
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => {
      setSaveState("error");
      toast.error(e.message);
    },
  });

  const deleteMut = useMutation({
    mutationFn: async (id: string) => {
      setSaveState("saving");
      const { error } = await estimationClient.from("price_analysis_items").delete().eq("id", id);
      if (error) throw error;
      await syncBoqItemBreakdownFromPa(boqItem.id);
    },
    onSuccess: () => {
      setSaveState("saved");
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", activeProjectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
    },
    onError: (e: Error) => {
      setSaveState("error");
      toast.error(e.message);
    },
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
      setSaveState("saving");
      const expectedRev = Number((boqItem as any).analysis_revision ?? 1);
      return saveProjectAnalysisRevision({
        boqItemId: boqItem.id,
        expectedAnalysisRevision: expectedRev,
        projectId: activeProjectId,
        idempotencyKey: `pa-rev:${boqItem.id}:${expectedRev}:${items.length}:${roundTo(directCost, 4)}`,
      });
    },
    onSuccess: (res) => {
      setSaveState("saved");
      qc.invalidateQueries({ queryKey: ["boq_items"] });
      qc.invalidateQueries({ queryKey: ["pa_items", boqItem.id] });
      qc.invalidateQueries({ queryKey: ["pa_markup", boqItem.id] });
      toast.success(isEn ? `Saved revision v${res.newRevision}` : `تم حفظ مراجعة التحليل بنجاح (v${res.newRevision})`);
    },
    onError: (e: Error) => {
      setSaveState("error");
      toast.error(e.message);
    },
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
      const pMap: Record<string, AnalysisParameter> = {};
      for (const p of analysisParams) pMap[p.name] = p;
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

  // Column & Row Resize Handlers (Mouse + Keyboard arrows: 1px, Shift+Arrow: 10px)
  const getColW = (key: keyof typeof DEFAULT_COL_WIDTHS) =>
    sheetDims.colWidths[key] ?? DEFAULT_COL_WIDTHS[key];

  const startColResize = (key: keyof typeof DEFAULT_COL_WIDTHS, e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = getColW(key);
    const dirFactor = effectiveSheetDir === "rtl" ? -1 : 1;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(44, Math.min(600, startW + (ev.clientX - startX) * dirFactor));
      setSheetDims((d) => ({ ...d, colWidths: { ...d.colWidths, [key]: next } }));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleColResizeKey = (key: keyof typeof DEFAULT_COL_WIDTHS, e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    const dirFactor = effectiveSheetDir === "rtl" ? -1 : 1;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const delta = (e.key === "ArrowRight" ? 1 : -1) * dirFactor * step;
      setSheetDims((d) => ({
        ...d,
        colWidths: { ...d.colWidths, [key]: Math.max(44, Math.min(600, getColW(key) + delta)) },
      }));
    }
  };

  const startRowHeightResize = (target: "row" | "group", e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = target === "row" ? sheetDims.rowHeight : sheetDims.groupHeight;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(28, Math.min(96, startH + (ev.clientY - startY)));
      setSheetDims((d) =>
        target === "row" ? { ...d, rowHeight: next } : { ...d, groupHeight: next },
      );
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleRowResizeKey = (target: "row" | "group", e: React.KeyboardEvent) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const delta = e.key === "ArrowDown" ? step : -step;
      setSheetDims((d) => {
        const cur = target === "row" ? d.rowHeight : d.groupHeight;
        const next = Math.max(28, Math.min(96, cur + delta));
        return target === "row" ? { ...d, rowHeight: next } : { ...d, groupHeight: next };
      });
    }
  };

  const resetSheetDims = () => {
    setSheetDims({ colWidths: {}, rowHeight: 38, groupHeight: 34, dirOverride: "auto" });
    toast.success(isEn ? "Sheet dimensions restored" : "تمت استعادة أبعاد الجدول الافتراضية");
  };

  // Subtotals for groups (always computed so collapsed headers show totals!)
  const calcRowGroupTotal = (rows: PaItem[]) =>
    rows.reduce((s, r) => {
      const cycles = Number((r.cell_styles as any)?.reuse_cycles ?? 1) || 1;
      if (r.resource_type === "material") {
        const split = computeMaterialSplitCosts({
          quantity: Number(r.quantity ?? 0),
          unitPrice: Number(r.unit_price ?? 0),
          wastePct: Number(r.waste_pct ?? 0),
          reuseCycles: cycles,
        });
        return s + split.totalCost * multiplier;
      }
      const calc = computeLoadedResourceConsumption({
        resourceType: r.resource_type,
        netQty: Number(r.quantity ?? 0),
        wastePct: 0,
        reuseCycles: 1,
      });
      return s + calc.loadedQty * Number(r.unit_price ?? 0) * multiplier;
    }, 0);

  const primaryMatTotal = calcRowGroupTotal(groupedItems.material_primary);
  const accessoryMatTotal = calcRowGroupTotal(groupedItems.material_accessory);
  const allMaterialsTotal = primaryMatTotal + accessoryMatTotal;
  const equipmentTotal = calcRowGroupTotal(groupedItems.equipment);
  const laborTotal = calcRowGroupTotal(groupedItems.labor);
  const subcontractorTotal = calcRowGroupTotal(groupedItems.subcontractor);

  const totalMarkupPct = indirect + overhead + financing + insurance + risk + profit;
  const CollapseChevron = effectiveSheetDir === "rtl" ? ChevronLeft : ChevronRight;
  const basisNote =
    displayScope === "total"
      ? isEn ? `for ${fmtNumber(boqQuantity, 0)} ${boqItem.unit}` : `لكامل الكمية`
      : isEn ? `per ${boqItem.unit}` : `لكل وحدة`;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {/* 1. Unified 2-Line Header + 4 KPI Result Cards */}
      <PaWorkspaceHeader
        boqItem={boqItem}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={onSelectProject ?? (() => {})}
        language={language}
        direction={direction}
        isStandalone={isStandalone}
        from={from}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar ?? (() => {})}
        onOpenMobileSidebar={onOpenMobileSidebar}
        hasPrevItem={hasPrevItem}
        hasNextItem={hasNextItem}
        onPrevItem={onPrevItem ?? (() => {})}
        onNextItem={onNextItem ?? (() => {})}
        directUnitCost={directCost}
        approvedUnitRate={phase2.approvedUnitRate}
        itemsCount={items.length}
        isSaving={saveRevisionMut.isPending}
        saveState={saveState}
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
            {analysisParams.length > 0 && (
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-mono">
                {analysisParams.length}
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
          {/* Action Strip */}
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
                    {isEn ? "Primary Materials" : "مواد أساسية"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "material", materialCategory: "accessory" })}>
                    <Layers className="me-2 h-3.5 w-3.5 text-amber-500" />
                    {isEn ? "Accessories & Consumables" : "إكسسوارات ومواد استهلاكية"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "equipment" })}>
                    <Tractor className="me-2 h-3.5 w-3.5 text-amber-500" />
                    {isEn ? "Equipment" : "المعدات"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "labor" })}>
                    <HardHat className="me-2 h-3.5 w-3.5 text-sky-500" />
                    {isEn ? "Labor" : "العمالة"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addMut.mutate({ type: "subcontractor" })}>
                    <Handshake className="me-2 h-3.5 w-3.5 text-purple-500" />
                    {isEn ? "Subcontractor" : "مقاول الباطن (Subcontractor)"}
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

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 px-2 text-xs gap-1"
                    title={isEn ? "Save & Export" : "حفظ نموذج والتصدير"}
                  >
                    <MoreVertical className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">{isEn ? "Library & Export" : "المكتبة والتصدير"}</span>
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

            {/* Right controls: Sheet Direction + Restore Dims + Per Unit / Total Qty */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Select
                value={sheetDims.dirOverride}
                onValueChange={(v) =>
                  setSheetDims((d) => ({ ...d, dirOverride: v as "auto" | "rtl" | "ltr" }))
                }
              >
                <SelectTrigger className="h-7 w-24 text-[11px] bg-background" title="اتجاه ورقة الموارد">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">تلقائي</SelectItem>
                  <SelectItem value="rtl">RTL عربي</SelectItem>
                  <SelectItem value="ltr">LTR English</SelectItem>
                </SelectContent>
              </Select>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                onClick={resetSheetDims}
                title="استعادة الأبعاد الافتراضية"
              >
                <RotateCcw className="h-3 w-3" />
                <span className="hidden xl:inline">استعادة الأبعاد</span>
              </Button>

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
          </div>

          {/* Resource Tree Grid */}
          <div className="flex-1 overflow-auto" dir={effectiveSheetDir}>
            {items.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-12 text-center px-4">
                <p className="text-sm font-semibold text-foreground">
                  {isEn ? "No resources added to this item yet." : "البند غير مسعّر بعد — ابدأ بإضافة مورد أو استدعاء نموذج:"}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "material", materialCategory: "primary" })}>
                    <Plus className="h-3.5 w-3.5 text-primary" /> مواد أساسية
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "material", materialCategory: "accessory" })}>
                    <Plus className="h-3.5 w-3.5 text-amber-500" /> إكسسوارات ومواد استهلاكية
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "equipment" })}>
                    <Plus className="h-3.5 w-3.5 text-amber-500" /> المعدات
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "labor" })}>
                    <Plus className="h-3.5 w-3.5 text-sky-500" /> العمالة
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => addMut.mutate({ type: "subcontractor" })}>
                    <Plus className="h-3.5 w-3.5 text-purple-500" /> مقاول الباطن
                  </Button>
                </div>
              </div>
            ) : (
              <table className="w-full min-w-[960px] border-collapse text-xs tabular-nums">
                <thead className="sticky top-0 z-20 bg-slate-900 text-slate-100 border-b border-border text-[11px] font-bold">
                  <tr>
                    {(
                      [
                        { key: "resource", label: isEn ? "Resource" : "المورد", align: "text-start" },
                        { key: "unit", label: isEn ? "UOM" : "الوحدة", align: "text-center" },
                        { key: "net", label: isEn ? "Net Qty" : "الصافي", align: "text-center" },
                        { key: "waste", label: isEn ? "Waste" : "الهالك", align: "text-center" },
                        { key: "loaded", label: isEn ? "Loaded Qty" : displayScope === "total" ? "الكمية المحمّلة" : "الاستهلاك المحمّل", align: "text-center" },
                        { key: "rate", label: isEn ? "Unit Price" : "سعر المورد", align: "text-center" },
                        { key: "cost", label: isEn ? (displayScope === "total" ? "Total Cost" : "Unit Cost") : (displayScope === "total" ? "إجمالي التكلفة" : "تكلفة الوحدة"), align: "text-center" },
                        { key: "notes", label: isEn ? "Notes" : "ملاحظات", align: "text-start" },
                      ] as const
                    ).map((col) => (
                      <th
                        key={col.key}
                        style={{ width: getColW(col.key), minWidth: getColW(col.key) }}
                        className={cn("relative px-2.5 py-2 select-none", col.align)}
                      >
                        {col.label}
                        <span
                          role="separator"
                          tabIndex={0}
                          aria-label={`تحجيم عمود ${col.label}`}
                          onMouseDown={(e) => startColResize(col.key, e)}
                          onKeyDown={(e) => handleColResizeKey(col.key, e)}
                          className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-emerald-500/60 focus:bg-emerald-500 outline-none"
                        />
                      </th>
                    ))}
                    <th style={{ width: getColW("actions") }} className="px-1 py-2 text-center"></th>
                  </tr>
                </thead>
                <tbody>
                  {/* 1. Top-level Materials Root Group */}
                  <tr
                    style={{ height: sheetDims.groupHeight }}
                    className="bg-slate-900/70 border-y border-border"
                  >
                    <td colSpan={6} className="px-3 py-1">
                      <button
                        type="button"
                        onClick={() => toggleGroup("materials_root")}
                        aria-expanded={!collapsedGroups.has("materials_root")}
                        className="flex items-center gap-2 font-bold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary rounded px-1 py-0.5 w-full text-start"
                      >
                        {collapsedGroups.has("materials_root") ? (
                          <CollapseChevron className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />
                        )}
                        <Box className="h-4 w-4 text-emerald-400 shrink-0" />
                        <span>{isEn ? "Materials" : "المواد"}</span>
                        <span className="text-[11px] font-normal text-muted-foreground">
                          ({groupedItems.material_primary.length + groupedItems.material_accessory.length}) · {basisNote}
                        </span>
                      </button>
                    </td>
                    <td className="px-2 py-1 text-center font-mono font-bold text-emerald-400">
                      {fmtNumber(allMaterialsTotal, 2)}
                    </td>
                    <td colSpan={2} className="px-2 py-1 text-end relative">
                      <span
                        role="separator"
                        tabIndex={0}
                        aria-label="تحجيم ارتفاع المجموعات"
                        onMouseDown={(e) => startRowHeightResize("group", e)}
                        onKeyDown={(e) => handleRowResizeKey("group", e)}
                        className="absolute inset-x-0 bottom-0 h-1 cursor-row-resize hover:bg-emerald-500/50 outline-none"
                      />
                    </td>
                  </tr>

                  {!collapsedGroups.has("materials_root") && (
                    <>
                      <GroupRowsFragment
                        group={{
                          key: "material_primary",
                          labelAr: "مواد أساسية",
                          labelEn: "Primary Materials",
                          icon: <Box className="h-3.5 w-3.5 text-slate-300" />,
                        }}
                        isSubGroup
                        rows={groupedItems.material_primary}
                        isCollapsed={collapsedGroups.has("material_primary")}
                        onToggle={() => toggleGroup("material_primary")}
                        CollapseChevron={CollapseChevron}
                        groupTotal={primaryMatTotal}
                        basisNote={basisNote}
                        groupHeight={sheetDims.groupHeight}
                        rowHeight={sheetDims.rowHeight}
                        multiplier={multiplier}
                        displayScope={displayScope}
                        isEn={isEn}
                        language={language}
                        analysisParams={analysisParams}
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
                        onQuickAdd={() => addMut.mutate({ type: "material", materialCategory: "primary" })}
                        onStartRowResize={(e) => startRowHeightResize("row", e)}
                        onKeyRowResize={(e) => handleRowResizeKey("row", e)}
                      />

                      <GroupRowsFragment
                        group={{
                          key: "material_accessory",
                          labelAr: "إكسسوارات ومواد استهلاكية",
                          labelEn: "Accessories & Consumables",
                          icon: <Layers className="h-3.5 w-3.5 text-amber-300" />,
                        }}
                        isSubGroup
                        rows={groupedItems.material_accessory}
                        isCollapsed={collapsedGroups.has("material_accessory")}
                        onToggle={() => toggleGroup("material_accessory")}
                        CollapseChevron={CollapseChevron}
                        groupTotal={accessoryMatTotal}
                        basisNote={basisNote}
                        groupHeight={sheetDims.groupHeight}
                        rowHeight={sheetDims.rowHeight}
                        multiplier={multiplier}
                        displayScope={displayScope}
                        isEn={isEn}
                        language={language}
                        analysisParams={analysisParams}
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
                        onQuickAdd={() => addMut.mutate({ type: "material", materialCategory: "accessory" })}
                        onStartRowResize={(e) => startRowHeightResize("row", e)}
                        onKeyRowResize={(e) => handleRowResizeKey("row", e)}
                      />
                    </>
                  )}

                  {/* 2. Equipment -> 3. Labor -> 4. Subcontractor (Exact Line 189 order) */}
                  {(
                    [
                      {
                        key: "equipment" as GroupKey,
                        labelAr: "المعدات",
                        labelEn: "Equipment",
                        icon: <Tractor className="h-4 w-4 text-amber-400" />,
                        rows: groupedItems.equipment,
                        total: equipmentTotal,
                        addOpts: { type: "equipment" as ResourceType },
                      },
                      {
                        key: "labor" as GroupKey,
                        labelAr: "العمالة",
                        labelEn: "Labor",
                        icon: <HardHat className="h-4 w-4 text-sky-400" />,
                        rows: groupedItems.labor,
                        total: laborTotal,
                        addOpts: { type: "labor" as ResourceType },
                      },
                      {
                        key: "subcontractor" as GroupKey,
                        labelAr: "مقاول الباطن (Subcontractor)",
                        labelEn: "Subcontractor",
                        icon: <Handshake className="h-4 w-4 text-purple-400" />,
                        rows: groupedItems.subcontractor,
                        total: subcontractorTotal,
                        addOpts: { type: "subcontractor" as ResourceType },
                      },
                    ] as const
                  ).map((grp) => (
                    <GroupRowsFragment
                      key={grp.key}
                      group={grp}
                      rows={grp.rows}
                      isCollapsed={collapsedGroups.has(grp.key)}
                      onToggle={() => toggleGroup(grp.key)}
                      CollapseChevron={CollapseChevron}
                      groupTotal={grp.total}
                      basisNote={basisNote}
                      groupHeight={sheetDims.groupHeight}
                      rowHeight={sheetDims.rowHeight}
                      multiplier={multiplier}
                      displayScope={displayScope}
                      isEn={isEn}
                      language={language}
                      analysisParams={analysisParams}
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
                      onStartRowResize={(e) => startRowHeightResize("row", e)}
                      onKeyRowResize={(e) => handleRowResizeKey("row", e)}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* 4. Bottom Collapsible Selling Strip */}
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
                <Label>معادلة الكمية الصافية (مثال: =2/thickness أو =2*(3+0.5))</Label>
                <Input
                  value={rowFormulaDraft}
                  onChange={(e) => setRowFormulaDraft(e.target.value)}
                  placeholder="مثال: =2/thickness"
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
  isSubGroup = false,
  rows,
  isCollapsed,
  onToggle,
  CollapseChevron,
  groupTotal,
  basisNote,
  groupHeight,
  rowHeight,
  multiplier,
  displayScope,
  isEn,
  language,
  analysisParams,
  focusedRowId,
  selectedLineIds,
  onToggleLine,
  onUpdateRow,
  onToggleMatCategory,
  onDeleteRow,
  onOpenDetail,
  onQuickAdd,
  onStartRowResize,
  onKeyRowResize,
}: {
  group: { key: GroupKey; labelAr: string; labelEn: string; icon: React.ReactNode };
  isSubGroup?: boolean;
  rows: PaItem[];
  isCollapsed: boolean;
  onToggle: () => void;
  CollapseChevron: typeof ChevronLeft;
  groupTotal: number;
  basisNote: string;
  groupHeight: number;
  rowHeight: number;
  multiplier: number;
  displayScope: "unit" | "total";
  isEn: boolean;
  language: "ar" | "en";
  analysisParams: AnalysisParameter[];
  focusedRowId: string | null;
  selectedLineIds: Set<string>;
  onToggleLine: (id: string, checked: boolean) => void;
  onUpdateRow: (id: string, patch: Partial<PaItem>) => void;
  onToggleMatCategory: (id: string, cat: string) => void;
  onDeleteRow: (id: string) => void;
  onOpenDetail: (row: PaItem) => void;
  onQuickAdd: () => void;
  onStartRowResize: (e: React.MouseEvent) => void;
  onKeyRowResize: (e: React.KeyboardEvent) => void;
}) {
  return (
    <>
      <tr
        style={{ height: groupHeight }}
        className={cn(
          "border-y border-border/70",
          isSubGroup ? "bg-slate-800/35" : "bg-slate-800/55",
        )}
      >
        <td colSpan={6} className={cn("py-1", isSubGroup ? "ps-7 pe-3" : "px-3")}>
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
            <span className="text-[11px] font-normal text-muted-foreground">
              ({rows.length}) · {basisNote}
            </span>
          </button>
        </td>
        <td className="px-2 py-1 text-center font-mono font-bold text-foreground">
          {fmtNumber(groupTotal, 2)}
        </td>
        <td colSpan={2} className="px-2 py-1 text-end">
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
          const isMaterial = row.resource_type === "material";
          const waste = isMaterial ? Number(row.waste_pct ?? 0) : 0;
          const net = Number(row.quantity ?? 0);
          const unitRate = Number(row.unit_price ?? 0);
          const split = isMaterial
            ? computeMaterialSplitCosts({
                quantity: net,
                unitPrice: unitRate,
                wastePct: waste,
                reuseCycles: cycles,
              })
            : null;

          const loaded = split
            ? split.loadedQty
            : computeLoadedResourceConsumption({
                resourceType: row.resource_type,
                netQty: net,
                wastePct: 0,
                reuseCycles: 1,
              }).loadedQty;

          const displayedNet = (net / cycles) * multiplier;
          const displayedLoaded = loaded * multiplier;
          const displayedPrimaryCost = (split ? split.netCost : loaded * unitRate) * multiplier;
          const displayedWasteQty = (split ? split.wasteQty : 0) * multiplier;
          const displayedWasteCost = (split ? split.wasteCost : 0) * multiplier;

          const noteVal = (cs as any)?.note || row.line_note || "";
          const formulaExpr = (row as any).formula_expression as string | null | undefined;
          const matCat = row.material_category ?? ((cs as any)?.material_category as string | undefined) ?? "primary";

          const loadedTooltip = isMaterial
            ? `${fmtNumber(net, 3)} × (1 + ${waste}%)${cycles > 1 ? ` ÷ ${cycles} استخدامات` : ""}${
                displayScope === "total" ? ` × ${fmtNumber(multiplier, 2)}` : ""
              } = ${fmtNumber(displayedLoaded, 3)}`
            : `${fmtNumber(displayedLoaded, 3)}`;

          const costTooltip = split
            ? `صافي: ${fmtSAR(displayedPrimaryCost, language)}${waste > 0 ? ` + هالك: ${fmtSAR(displayedWasteCost, language)}` : ""}`
            : `${fmtNumber(displayedLoaded, 3)} × ${fmtNumber(unitRate, 2)} = ${fmtSAR(displayedPrimaryCost, language)}`;

          return (
            <Fragment key={row.id}>
              <tr
                data-row-id={row.id}
                style={{ height: rowHeight }}
                className={cn(
                  "group border-b border-border/40 hover:bg-muted/20 transition-colors",
                  focusedRowId === row.id && "ring-1 ring-inset ring-emerald-500 bg-emerald-500/5",
                )}
              >
                {/* 1. Resource */}
                <td className="px-2.5 py-1">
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

                {/* 2. Unit (Shared UOM Picker) */}
                <td className="px-1 py-1 text-center">
                  <UomPicker
                    value={row.unit}
                    quantity={net}
                    unitPrice={unitRate}
                    language={language}
                    onSelect={(next) => {
                      const patch: Partial<PaItem> = { unit: next.unit };
                      if (next.quantity !== undefined) patch.quantity = next.quantity;
                      if (next.unitPrice !== undefined) patch.unit_price = next.unitPrice;
                      onUpdateRow(row.id, patch);
                    }}
                  />
                </td>

                {/* 3. Net Qty (Number or =Formula + fx picker) */}
                <td className="px-1.5 py-1 text-center">
                  <InlineFormulaNumericPill
                    value={displayedNet}
                    formulaExpression={formulaExpr ?? null}
                    analysisParams={analysisParams}
                    readOnly={displayScope === "total"}
                    decimals={3}
                    onCommit={(val, expr) =>
                      onUpdateRow(row.id, {
                        quantity: val * cycles,
                        formula_expression: expr ?? null,
                      } as any)
                    }
                    title={formulaExpr ? `نابع من معادلة: ${formulaExpr}` : undefined}
                  />
                </td>

                {/* 4. Waste % */}
                <td className="px-1.5 py-1 text-center">
                  {isMaterial ? (
                    <InlineFormulaNumericPill
                      value={waste}
                      decimals={1}
                      suffix="%"
                      analysisParams={analysisParams}
                      onCommit={(val) => onUpdateRow(row.id, { waste_pct: Math.max(0, val) })}
                    />
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>

                {/* 5. Loaded Consumption */}
                <td className="px-1.5 py-1 text-center">
                  <div
                    title={loadedTooltip}
                    className="mx-auto flex h-7 w-24 items-center justify-center rounded border border-sky-400/40 bg-sky-200/90 dark:bg-sky-200 text-slate-900 font-mono text-xs font-bold cursor-help select-all"
                  >
                    {fmtNumber(displayedLoaded, 3)}
                  </div>
                </td>

                {/* 6. Unit Price */}
                <td className="px-1.5 py-1 text-center">
                  <InlineFormulaNumericPill
                    value={unitRate}
                    decimals={2}
                    analysisParams={analysisParams}
                    onCommit={(val) => onUpdateRow(row.id, { unit_price: Math.max(0, val) })}
                  />
                </td>

                {/* 7. Net Cost (or Unit Cost when no split waste) */}
                <td className="px-1.5 py-1 text-center">
                  <div
                    title={costTooltip}
                    className="mx-auto flex h-7 w-24 items-center justify-center rounded border border-sky-400/40 bg-sky-200/90 dark:bg-sky-200 text-slate-900 font-mono text-xs font-bold cursor-help select-all"
                  >
                    {fmtNumber(displayedPrimaryCost, 2)}
                  </div>
                </td>

                {/* 8. Notes + Reuse Cycles */}
                <td className="px-1.5 py-1">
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

                {/* 9. Actions + Row Height Resize Handle */}
                <td className="px-1 py-1 text-center relative">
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
                      {isMaterial && (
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
                  <span
                    role="separator"
                    tabIndex={0}
                    aria-label="تحجيم ارتفاع الصف"
                    onMouseDown={onStartRowResize}
                    onKeyDown={onKeyRowResize}
                    className="absolute inset-x-0 bottom-0 h-1 cursor-row-resize hover:bg-emerald-500/60 focus:bg-emerald-500 outline-none"
                  />
                </td>
              </tr>

              {/* Linked Split Waste Sub-row ("هالك — اسم المادة", Line 189–193) */}
              {isMaterial && waste > 0 && (
                <tr className="bg-amber-500/5 border-b border-border/40 text-[11px]">
                  <td className="ps-9 pe-2.5 py-1 text-amber-600 dark:text-amber-300 font-medium">
                    ↳ {isEn ? `Waste — ${row.description_ar}` : `هالك — ${row.description_ar}`}
                  </td>
                  <td className="px-1 py-1 text-center text-muted-foreground">{row.unit}</td>
                  <td className="px-1.5 py-1 text-center font-mono text-muted-foreground">
                    {fmtNumber(displayedWasteQty, 3)}
                  </td>
                  <td className="px-1.5 py-1 text-center">
                    <InlineFormulaNumericPill
                      value={waste}
                      decimals={1}
                      suffix="%"
                      analysisParams={analysisParams}
                      onCommit={(val) => onUpdateRow(row.id, { waste_pct: Math.max(0, val) })}
                    />
                  </td>
                  <td className="px-1.5 py-1 text-center font-mono text-muted-foreground">
                    {fmtNumber(displayedWasteQty, 3)}
                  </td>
                  <td className="px-1.5 py-1 text-center font-mono text-muted-foreground" title="سعر الهالك مرتبط بسعر المادة">
                    {fmtNumber(unitRate, 2)}
                  </td>
                  <td className="px-1.5 py-1 text-center font-mono font-bold text-amber-600 dark:text-amber-300">
                    {fmtNumber(displayedWasteCost, 2)}
                  </td>
                  <td className="px-1.5 py-1 text-[10px] text-muted-foreground">
                    {isEn ? "Linked waste (clear % to zero)" : "مرتبط بسعر المادة (امسح النسبة للتصفير)"}
                  </td>
                  <td className="px-1 py-1 text-center">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-5 w-5 text-muted-foreground hover:text-amber-600"
                      title="تصفير الهالك"
                      onClick={() => onUpdateRow(row.id, { waste_pct: 0 })}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
    </>
  );
}

function InlineFormulaNumericPill({
  value,
  formulaExpression = null,
  analysisParams = [],
  decimals = 2,
  suffix = "",
  readOnly = false,
  onCommit,
  title,
}: {
  value: number;
  formulaExpression?: string | null | undefined;
  analysisParams?: AnalysisParameter[] | undefined;
  decimals?: number;
  suffix?: string;
  readOnly?: boolean | undefined;
  onCommit: (next: number, nextFormula?: string | null) => void;
  title?: string | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(formulaExpression || String(value));
  const [fxOpen, setFxOpen] = useState(false);

  useEffect(() => {
    if (!editing) {
      setDraft(formulaExpression || String(value));
    }
  }, [value, formulaExpression, editing]);

  const commitDraft = (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed === "") {
      onCommit(0, null);
      setEditing(false);
      return;
    }
    if (trimmed.startsWith("=")) {
      const expr = trimmed.slice(1).trim();
      try {
        const pMap: Record<string, AnalysisParameter> = {};
        for (const p of analysisParams) pMap[p.name] = p;
        const evaluated = evaluateParameterFormula(expr, pMap);
        onCommit(evaluated, `=${expr}`);
        setEditing(false);
      } catch (e: any) {
        toast.error(e?.message || "صيغة معادلة غير صالحة");
      }
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      toast.error("أدخل رقماً صالحاً أو معادلة تبدأ بـ =");
      return;
    }
    if (Math.abs(parsed - value) > 1e-9 || formulaExpression) {
      onCommit(parsed, null);
    }
    setEditing(false);
  };

  if (editing && !readOnly) {
    return (
      <div className="mx-auto flex items-center justify-center gap-0.5 w-28">
        <Input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (!fxOpen) commitDraft(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitDraft(draft);
            }
            if (e.key === "Escape") {
              setDraft(formulaExpression || String(value));
              setEditing(false);
            }
          }}
          className="h-7 flex-1 px-1 text-center font-mono text-xs font-bold bg-white text-slate-900 border-primary"
          dir="ltr"
        />
        {analysisParams.length > 0 && (
          <Popover open={fxOpen} onOpenChange={setFxOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                className="h-7 px-1 rounded bg-sky-600 text-white font-mono text-[10px] font-bold shrink-0"
                title="إدراج معامل (fx)"
              >
                fx
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-44 p-1.5 text-xs" align="center">
              <div className="text-[10px] font-semibold text-muted-foreground px-1.5 py-1">
                اختر معاملاً لإدراجه:
              </div>
              {analysisParams.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const next = draft.startsWith("=") ? `${draft}${p.name}` : `=${p.name}`;
                    setDraft(next);
                    setFxOpen(false);
                  }}
                  className="w-full flex items-center justify-between rounded px-2 py-1 hover:bg-accent text-start font-mono text-[11px]"
                >
                  <span className="text-primary font-bold">{`{${p.name}}`}</span>
                  <span className="text-muted-foreground">{p.value}</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={readOnly}
      onClick={() => !readOnly && setEditing(true)}
      title={title ?? (readOnly ? "بدّل إلى «لكل وحدة» للتعديل" : "انقر لتعديل الرقم أو كتابة صيغة (=...)")}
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
