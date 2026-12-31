import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useMemo } from "react";
import { z } from "zod";
import { estimationClient } from "@/lib/estimation-client";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormulaInput } from "@/components/formula/formula-components";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { FileDropZone } from "@/components/ui/file-drop-zone";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Check, Pencil, Plus, Search, Trash2, X, Boxes, Hammer, Truck, FileText, Filter } from "lucide-react";
import { fmtSAR } from "@/lib/format";
import { getShortItemTypeLabel } from "@/lib/item-type-label";
import { toast } from "sonner";
import type { Database } from "@/integrations/supabase/types";
import { useActiveCompanyId, useActiveProjectId } from "@/lib/active-project";
import {
  resolveActiveWorkspaceContext,
  resolveResourcePriceTier,
} from "@/lib/workspace-company-service";
import { FolderPlus } from "lucide-react";
import { useDivisions } from "@/lib/divisions";
import { CSI_DIVISIONS, csiDivisionCode, csiDivisionLabel } from "@/lib/csi-divisions";
import { useLanguage } from "@/lib/i18n";
import { useRegisterPageActions } from "@/lib/workspace-page-actions";
import { SupplierQuotesPanel } from "@/components/resources/supplier-quotes-panel";
import { listAllPriceEvidence, syncKnowledgeFromDatabase } from "@/lib/knowledge-library-service";
import { ProjectHierarchyTree, type HierarchySelection } from "@/components/knowledge/project-hierarchy-tree";
import { readWorkspaceViewState, writeWorkspaceViewState } from "@/lib/workspace-view-state";
import {
  detectAndRedactBankAccount,
  extractQuoteDraftFromFile,
  type ExtractedQuoteDraft,
} from "@/lib/quote-document-extractor";
import {
  inferResourceTypeFromText,
  saveUnifiedResourceAndQuote,
} from "@/lib/quote-document-service";
import { uploadQuoteDocumentAttachment } from "@/lib/submission-storage";

type ResourceRow = Database["public"]["Tables"]["resources"]["Row"] & {
  name_en?: string | null;
  division?: string | null;
};
type ResourceType = Database["public"]["Enums"]["resource_type"];
type QuotationTab =
  | "all"
  | "supplier_quotes"
  | "price_evidence"
  | "by_project"
  | "typical_assembly_offers"
  | "subcontractor"
  | "equipment"
  | "labor"
  | "material"
  | "general_requirements";

const VALID_QUOTATION_TABS: readonly QuotationTab[] = [
  "all",
  "supplier_quotes",
  "price_evidence",
  "by_project",
  "typical_assembly_offers",
  "subcontractor",
  "equipment",
  "labor",
  "material",
  "general_requirements",
];

export function normalizeQuotationTab(value: unknown): QuotationTab {
  if (typeof value === "string" && (VALID_QUOTATION_TABS as readonly string[]).includes(value)) {
    return value as QuotationTab;
  }
  return "all";
}

const resourcesSearchSchema = z.object({
  tab: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/_authenticated/resources")({
  head: () => ({ meta: [{ title: 'عروض الأسعار — تقديري' }, { name: "description", content: 'منصة تقديري لإدارة عروض أسعار الموردين ومقاولي الباطن وتصنيف CSI MasterFormat في السوق السعودي.' }, { property: "og:title", content: 'عروض الأسعار — تقديري' }, { property: "og:description", content: 'منصة تقديري لإدارة عروض أسعار الموردين ومقاولي الباطن وتصنيف CSI MasterFormat في السوق السعودي.' }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" }] }),
  validateSearch: resourcesSearchSchema,
  component: ResourcesPage,
});

const TAB_GROUPS: Array<{
  groupKey: string;
  defaultGroupLabel: string;
  items: QuotationTab[];
}> = [
  {
    groupKey: "resources.groupGeneral",
    defaultGroupLabel: "عام",
    items: ["all"],
  },
  {
    groupKey: "resources.groupQuotationViews",
    defaultGroupLabel: "طرق عرض الأسعار",
    items: ["supplier_quotes", "price_evidence", "by_project", "typical_assembly_offers"],
  },
  {
    groupKey: "resources.groupResourceCategories",
    defaultGroupLabel: "فئات الموارد",
    items: ["material", "labor", "equipment", "subcontractor", "general_requirements"],
  },
];

const TAB_CONFIG: Record<QuotationTab, { labelKey: string; defaultLabel: string; icon: typeof Boxes; color: string; resourceType: ResourceType }> = {
  all: { labelKey: "resources.tabAll", defaultLabel: "عام (الكل)", icon: Boxes, color: "text-foreground", resourceType: "material" },
  supplier_quotes: { labelKey: "resources.tabSupplierQuotes", defaultLabel: "عروض الموردين الفعلية", icon: FileText, color: "text-emerald-600 dark:text-emerald-400", resourceType: "material" },
  price_evidence: { labelKey: "resources.tabPriceEvidence", defaultLabel: "الأسعار المرجعية (من تحليل)", icon: FileText, color: "text-amber-600 dark:text-amber-400", resourceType: "material" },
  by_project: { labelKey: "resources.tabByProject", defaultLabel: "عروض حسب المشروع", icon: FileText, color: "text-primary", resourceType: "material" },
  typical_assembly_offers: { labelKey: "resources.tabTypicalOffers", defaultLabel: "عروض النماذج النمطية", icon: Boxes, color: "text-chart-4", resourceType: "subcontractor" },
  subcontractor: { labelKey: "resources.tabSubcontractor", defaultLabel: "مقاولو الباطن", icon: Truck, color: "text-chart-4", resourceType: "subcontractor" },
  equipment: { labelKey: "resources.tabEquipment", defaultLabel: "المعدات", icon: Truck, color: "text-primary", resourceType: "equipment" },
  labor: { labelKey: "resources.tabLabour", defaultLabel: "العمالة", icon: Hammer, color: "text-chart-3", resourceType: "labor" },
  material: { labelKey: "resources.tabMaterials", defaultLabel: "المواد", icon: Boxes, color: "text-chart-2", resourceType: "material" },
  general_requirements: { labelKey: "resources.tabGeneralRequirements", defaultLabel: "المتطلبات العامة للمشروع", icon: FileText, color: "text-amber-600 dark:text-amber-400", resourceType: "material" },
};

function ResourcesPage() {
  const { t, language } = useLanguage();
  const navigate = useNavigate({ from: Route.fullPath });
  const { tab: rawSearchTab } = Route.useSearch();
  const savedResView = readWorkspaceViewState<{ tab?: QuotationTab }>({ page: "resources" });
  const activeTab = rawSearchTab ? normalizeQuotationTab(rawSearchTab) : savedResView?.tab ?? "all";
  const [tab, setTab] = useState<QuotationTab>(activeTab);

  useEffect(() => {
    writeWorkspaceViewState({ page: "resources" }, { tab });
  }, [tab]);
  const [search, setSearch] = useState("");
  const [selectedDivisionFilter, setSelectedDivisionFilter] = useState<string>("all");
  const [hasDirtyForm, setHasDirtyForm] = useState(false);
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  const activeCompanyId = useActiveCompanyId();
  const { divisions, rename, remove, labelFor } = useDivisions(projectId);

  const { data: workspaceCtx } = useQuery({
    queryKey: ["active-workspace-context"],
    queryFn: () => resolveActiveWorkspaceContext(),
  });

  const { data: activeProject } = useQuery({
    queryKey: ["resources_active_project", projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data } = await estimationClient
        .from("projects")
        .select("id, company_id, workspace_id")
        .eq("id", projectId!)
        .maybeSingle();
      return (data as { id: string; company_id?: string | null; workspace_id?: string | null } | null) ?? null;
    },
  });

  const effectiveCompanyId = activeProject?.company_id ?? activeCompanyId ?? null;
  const effectiveWorkspaceId = activeProject?.workspace_id ?? workspaceCtx?.workspaceId ?? null;

  useEffect(() => {
    setTab(normalizeQuotationTab(rawSearchTab));
  }, [rawSearchTab]);

  useRegisterPageActions({
    pageKey: "resources",
    hasEditableState: true,
    isDirty: hasDirtyForm,
    queryKeys: [
      ["resources", projectId],
      ["supplier_quotes_project", projectId],
      ["knowledge_price_evidence_view", projectId],
    ],
    onSave: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["resources", projectId] }),
        qc.invalidateQueries({ queryKey: ["supplier_quotes_project", projectId] }),
        qc.invalidateQueries({ queryKey: ["knowledge_price_evidence_view", projectId] }),
      ]);
    },
  });

  const handleCategoryChange = (nextRaw: string) => {
    const nextTab = normalizeQuotationTab(nextRaw);
    if (nextTab === tab) return;
    if (hasDirtyForm && typeof window !== "undefined") {
      const ok = window.confirm(
        t("common.unsavedConfirm", "توجد تعديلات غير محفوظة. هل تريد المتابعة وتغيير الفئة؟"),
      );
      if (!ok) return;
      setHasDirtyForm(false);
    }
    setTab(nextTab);
    void navigate({
      search: (prev) => ({ ...prev, tab: nextTab }),
      replace: false,
    });
  };

  const { data: resources = [], isLoading } = useQuery({
    queryKey: ["resources", projectId, effectiveWorkspaceId ?? "auto", effectiveCompanyId ?? "all"],
    enabled: !!projectId,
    queryFn: async () => {
      if (!projectId) throw new Error("اختر مشروعاً أولاً");
      let query = estimationClient
        .from("resources")
        .select("*")
        .order("division", { ascending: true, nullsFirst: false })
        .order("code", { ascending: true });
      if (effectiveWorkspaceId) {
        query = query.eq("workspace_id", effectiveWorkspaceId);
      }
      const { data, error } = await query;
      if (error) throw error;
      const allRows = ((data as unknown) as Array<ResourceRow & { company_id?: string | null; workspace_id?: string | null; archived_at?: string | null }> | null) ?? [];
      // Strictly isolate per-company resources + shared workspace base (company_id == null && project_id == null)
      return allRows.filter((r) => {
        if (r.archived_at) return false;
        if (r.project_id === projectId) {
          return !effectiveCompanyId || !r.company_id || r.company_id === effectiveCompanyId;
        }
        if (r.project_id != null && r.project_id !== projectId) return false;
        if (r.company_id != null) {
          return Boolean(effectiveCompanyId && r.company_id === effectiveCompanyId);
        }
        return !effectiveWorkspaceId || r.workspace_id === effectiveWorkspaceId;
      }) as ResourceRow[];
    },
  });

  const ofType = useMemo(() => {
    if (tab === "all") return resources;
    if (tab === "general_requirements") {
      return resources.filter((r) => csiDivisionCode(r.division) === "01" || r.code?.startsWith("01-") || r.name_ar.includes("متطلبات عامة") || r.name_ar.includes("مكتب الموقع"));
    }
    return resources.filter((r) => r.type === tab);
  }, [resources, tab]);

  const filtered = useMemo(() => {
    return ofType.filter((r) => {
      const matchSearch =
        !search ||
        r.name_ar.includes(search) ||
        (r.name_en && r.name_en.toLowerCase().includes(search.toLowerCase())) ||
        (r.code ?? "").toLowerCase().includes(search.toLowerCase());

      const matchDiv = selectedDivisionFilter === "all" ||
        (csiDivisionCode(r.division) ?? r.division) === selectedDivisionFilter;
      return matchSearch && matchDiv;
    });
  }, [ofType, search, selectedDivisionFilter]);

  // Group filtered by division, include every catalog division even when empty
  const grouped = useMemo(() => {
    const map = new Map<string, ResourceRow[]>();
    for (const d of divisions) {
      if (selectedDivisionFilter === "all" || d.code === selectedDivisionFilter) {
        map.set(d.code, []);
      }
    }
    for (const r of filtered) {
      const k = csiDivisionCode(r.division) ?? r.division ?? "";
      if (!map.has(k)) map.set(k, []);
      map.get(k)?.push(r);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      if (a === "") return 1;
      if (b === "") return -1;
      return a.localeCompare(b);
    });
  }, [filtered, divisions, selectedDivisionFilter]);

  const delMut = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await estimationClient.from("resources").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(t("resources.deletedSuccess", "تم الحذف"));
      qc.invalidateQueries({ queryKey: ["resources"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const { data: supplierQuotesMeta = [] } = useQuery({
    queryKey: ["supplier_quotes_counts", projectId, effectiveWorkspaceId ?? "auto", effectiveCompanyId ?? "all"],
    enabled: !!projectId,
    queryFn: async () => {
      try {
        let query = estimationClient
          .from("supplier_quotes")
          .select("id, scope, company_id, workspace_id, project_id, status, validity_date, archived_at");
        if (effectiveCompanyId) {
          query = query.eq("company_id", effectiveCompanyId);
        } else if (effectiveWorkspaceId) {
          query = query.eq("workspace_id", effectiveWorkspaceId);
        } else {
          query = query.eq("project_id", projectId!);
        }
        const { data } = await query;
        return (((data as Array<Record<string, any>>) ?? [])).filter(
          (q) => !q["archived_at"] && (!effectiveCompanyId || q["company_id"] === effectiveCompanyId),
        );
      } catch {
        return [] as Array<Record<string, any>>;
      }
    },
  });

  const { data: companyQuoteItems = [] } = useQuery({
    queryKey: [
      "supplier_quote_items_tier",
      projectId,
      effectiveCompanyId ?? "all",
      supplierQuotesMeta.map((q) => String(q["id"])).join(","),
    ],
    enabled: !!projectId && supplierQuotesMeta.length > 0,
    queryFn: async () => {
      try {
        const quoteIds = supplierQuotesMeta.map((q) => String(q["id"]));
        const query = estimationClient
          .from("supplier_quote_items")
          .select("id, quote_id, resource_id, specification, pricing_unit, unit_price, original_unit_price");
        const { data } =
          typeof (query as any).in === "function"
            ? await (query as any).in("quote_id", quoteIds)
            : await query;
        const idSet = new Set(quoteIds);
        return (((data as Array<Record<string, any>>) ?? [])).filter((qi) =>
          idSet.has(String(qi["quote_id"])),
        );
      } catch {
        return [] as Array<Record<string, any>>;
      }
    },
  });

  const { data: dbEvidenceRows = [] } = useQuery({
    queryKey: ["knowledge_price_evidence_view", projectId],
    enabled: !!projectId,
    queryFn: async () => {
      try {
        await syncKnowledgeFromDatabase();
        const { data } = await (estimationClient as any)
          .from("knowledge_price_evidence")
          .select("id, scope, source_type, project_id");
        return (data as Array<{ id: string; scope?: string | null; source_type?: string | null; project_id?: string | null }>) ?? [];
      } catch {
        return [] as Array<{ id: string; scope?: string | null; source_type?: string | null; project_id?: string | null }>;
      }
    },
  });

  const projectSupplierQuotesCount = useMemo(
    () => supplierQuotesMeta.filter((q) => q["project_id"] === projectId).length,
    [supplierQuotesMeta, projectId],
  );

  const countsByTab = useMemo((): Record<QuotationTab, number> => {
    const localEvidence = listAllPriceEvidence();
    const seenIds = new Set<string>(localEvidence.map((e) => e.id));
    const combinedEvidence = [
      ...localEvidence.map((e) => ({ id: e.id, scope: e.scope, project_id: e.project_id ?? null })),
      ...dbEvidenceRows
        .filter((d) => !seenIds.has(d.id))
        .map((d) => ({ id: d.id, scope: d.scope ?? "project", project_id: d.project_id ?? null })),
    ];

    return {
      all: resources.length,
      supplier_quotes: projectSupplierQuotesCount,
      price_evidence: combinedEvidence.length,
      by_project:
        combinedEvidence.filter((e) => e.scope === "project" || e.project_id === projectId).length +
        supplierQuotesMeta.filter((q) => q["project_id"] === projectId && (q["scope"] ?? "project") === "project").length,
      typical_assembly_offers:
        combinedEvidence.filter((e) => e.scope === "typical_assembly").length +
        supplierQuotesMeta.filter((q) => q["project_id"] === projectId && q["scope"] === "typical_assembly").length,
      material: resources.filter((r) => r.type === "material").length,
      labor: resources.filter((r) => r.type === "labor").length,
      equipment: resources.filter((r) => r.type === "equipment").length,
      subcontractor: resources.filter((r) => r.type === "subcontractor").length,
      general_requirements: resources.filter(
        (r) => csiDivisionCode(r.division) === "01" || r.code?.startsWith("01-"),
      ).length,
    };
  }, [resources, supplierQuotesMeta, projectSupplierQuotesCount, dbEvidenceRows, projectId]);

  const currentTabConfig = TAB_CONFIG[tab];
  const dir = language === "en" ? "ltr" : "rtl";

  if (!projectId) {
    return (
      <div className="p-6">
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
          <FolderPlus className="mx-auto h-10 w-10 text-muted-foreground opacity-50" />
          <h2 className="mt-3 text-lg font-semibold">{t("resources.selectProjectPrompt", "اختر مشروعاً")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("resources.selectProjectDesc", "عروض الأسعار خاصة بكل مشروع. اختر مشروعاً من القائمة الجانبية للبدء.")}
          </p>
          <Link to="/projects" className="mt-4 inline-block">
            <Button>{t("boq.goToProjects", "الذهاب للمشاريع")}</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 space-y-6 overflow-x-hidden" dir={dir}>
      <PageHeader
        title={t("resources.title", "عروض الأسعار")}
        subtitle={t("resources.subtitle", "إدارة عروض أسعار الموردين ومقاولي الباطن وتصنيف CSI MasterFormat — تستخدم في تسعير البنود.")}
        action={
          <NewResourceDialog
            defaultType={currentTabConfig.resourceType}
            defaultDivision={tab === "general_requirements" ? "01" : undefined}
            companyId={effectiveCompanyId}
            workspaceId={effectiveWorkspaceId}
            onDirtyChange={setHasDirtyForm}
          />
        }
      />

      <Tabs
        value={tab}
        onValueChange={handleCategoryChange}
        dir={language === "ar" ? "rtl" : "ltr"}
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto min-w-0">
            <div className="flex items-center gap-2 bg-card border border-border rounded-md px-2.5 py-1 w-full sm:w-auto min-w-0">
              <Label htmlFor="resources-category-select" className="text-xs text-muted-foreground whitespace-nowrap font-medium">
                {t("resources.viewCategory", "عرض الفئة")}:
              </Label>
              <Select value={tab} onValueChange={handleCategoryChange} dir={dir}>
                <SelectTrigger
                  id="resources-category-select"
                  aria-label={t("resources.viewCategory", "عرض الفئة")}
                  className="h-7 min-w-0 flex-1 sm:min-w-[220px] sm:flex-initial border-0 bg-transparent px-1 text-xs font-medium focus:ring-0"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-80 text-xs max-w-[calc(100vw-2rem)]" dir={dir}>
                  {TAB_GROUPS.map((group, gIdx) => (
                    <div key={group.groupKey}>
                      {gIdx > 0 && <SelectSeparator />}
                      <SelectGroup>
                        <SelectLabel className="text-[11px] text-muted-foreground font-semibold">
                          {t(group.groupKey as any, group.defaultGroupLabel)}
                        </SelectLabel>
                        {group.items.map((tKey) => {
                          const cfg = TAB_CONFIG[tKey];
                          return (
                            <SelectItem key={tKey} value={tKey} className="text-xs">
                              <span className="flex items-center justify-between gap-3 w-full">
                                <span>{t(cfg.labelKey as any, cfg.defaultLabel)}</span>
                                <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-mono">
                                  {countsByTab[tKey]}
                                </Badge>
                              </span>
                            </SelectItem>
                          );
                        })}
                      </SelectGroup>
                    </div>
                  ))}
                </SelectContent>
              </Select>
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px] font-mono">
                {countsByTab[tab]}
              </Badge>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="flex items-center gap-1.5 bg-card border border-border rounded-md px-2 py-1">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-xs text-muted-foreground whitespace-nowrap font-medium">CSI:</span>
              <Select value={selectedDivisionFilter} onValueChange={setSelectedDivisionFilter}>
                <SelectTrigger className="h-7 border-0 bg-transparent text-xs p-1 focus:ring-0">
                  <SelectValue placeholder={t("common.allDivisions", "جميع الأقسام")} />
                </SelectTrigger>
                <SelectContent className="max-h-60 text-xs">
                  <SelectItem value="all">{t("common.allDivisions", "جميع أقسام CSI")}</SelectItem>
                  {CSI_DIVISIONS.map((d) => (
                    <SelectItem key={d.code} value={d.code}>
                      {d.code} — {language === "en" ? d.name_en : d.name_ar}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("resources.searchPlaceholder", "ابحث بالاسم، المورد، أو الكود…")}
                className="h-8 ps-8 text-xs"
              />
            </div>
          </div>
        </div>

        <SupplierQuotesPanel
          key={`${projectId}:${effectiveCompanyId ?? "none"}`}
          projectId={projectId}
          companyId={effectiveCompanyId}
          workspaceId={effectiveWorkspaceId}
          resources={resources}
          searchQuery={search}
          showRegister={
            tab === "supplier_quotes" ||
            tab === "by_project" ||
            tab === "material" ||
            tab === "labor" ||
            tab === "equipment" ||
            tab === "subcontractor" ||
            tab === "general_requirements"
          }
          filterResourceType={
            tab === "material" ||
            tab === "labor" ||
            tab === "equipment" ||
            tab === "subcontractor" ||
            tab === "general_requirements"
              ? tab
              : null
          }
          attachmentLabel={language === "en" ? "Supplier quotation document (PDF / Excel / image)" : "مرفق مستند عرض المورد (PDF / Excel / صورة)"}
        />

        <TabsContent value="price_evidence" className="space-y-4">
          <PriceEvidenceLibraryView
            mode="price_evidence"
            projectId={projectId}
            search={search}
            csiFilter={selectedDivisionFilter}
          />
        </TabsContent>

        <TabsContent value="by_project" className="space-y-4">
          <PriceEvidenceLibraryView
            mode="by_project"
            projectId={projectId}
            search={search}
            csiFilter={selectedDivisionFilter}
          />
        </TabsContent>

        <TabsContent value="typical_assembly_offers" className="space-y-4">
          <PriceEvidenceLibraryView
            mode="typical_assembly_offers"
            projectId={projectId}
            search={search}
            csiFilter={selectedDivisionFilter}
          />
        </TabsContent>

        {(Object.keys(TAB_CONFIG) as QuotationTab[])
          .filter((k) => !["supplier_quotes", "price_evidence", "by_project", "typical_assembly_offers"].includes(k))
          .map((tKey) => (
          <TabsContent key={tKey} value={tKey} className="space-y-4">
            {isLoading && (
              <div className="rounded-lg border border-border bg-card p-8 text-center text-muted-foreground">
                {t("common.loading", "جاري التحميل…")}
              </div>
            )}
            {!isLoading && filtered.length === 0 && (
              <div className="rounded-lg border border-dashed border-border bg-card p-12 text-center text-muted-foreground">
                {t("resources.emptySection", "لا توجد عناصر في هذا القسم بعد. أضف أول عنصر باستخدام زر «إضافة مورد».")}
              </div>
            )}
            {!isLoading &&
              grouped
                .filter(([_, rows]) => rows.length > 0 || selectedDivisionFilter !== "all")
                .map(([divCode, rows]) => (
                  <div key={divCode || "none"} className="overflow-hidden rounded-lg border border-border bg-card">
                    <DivisionHeader
                      code={divCode}
                      count={rows.length}
                      labelFor={labelFor}
                      onRename={rename}
                      onRemove={(c: string) => {
                        if (rows.length > 0) {
                          toast.error(t("resources.cannotDeleteDiv", "لا يمكن حذف قسم يحتوي على عناصر"));
                          return;
                        }
                        if (confirm(t("resources.deleteDivConfirm", `حذف القسم ${c}؟`))) remove(c);
                      }}
                    />
                    {rows.length > 0 ? (
                      <table className="w-full text-sm tabular-nums">
                        <thead className="bg-muted/20 text-xs uppercase text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2 text-start font-medium">{t("resources.colCode", "الكود")}</th>
                            <th className="px-4 py-2 text-start font-medium">نوع الصنف</th>
                            <th className="px-4 py-2 text-start font-medium">{t("resources.colName", "الاسم / التوصيف")}</th>
                            <th className="px-4 py-2 text-start font-medium">{t("common.unit", "الوحدة")}</th>
                            <th className="px-4 py-2 text-start font-medium">مصدر السعر (3-Tier)</th>
                            <th className="px-4 py-2 text-start font-medium">{t("resources.colRate", "سعر الوحدة")}</th>
                            <th className="px-4 py-2 text-center font-medium">{t("resources.colActions", "إجراءات")}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {rows.map((r) => {
                            const tier = resolveResourcePriceTier({
                              resource: r,
                              projectId,
                              companyId: effectiveCompanyId,
                              workspaceId: effectiveWorkspaceId,
                              resources: resources as any[],
                              supplierQuotes: supplierQuotesMeta,
                              supplierQuoteItems: companyQuoteItems,
                            });
                            const badgeCls =
                              tier.tier === "company_custom"
                                ? "border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300"
                                : tier.tier === "workspace_base"
                                  ? "border-slate-500/40 bg-muted text-muted-foreground"
                                  : tier.tier === "needs_pricing"
                                    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
                            return (
                              <tr key={r.id} className="hover:bg-muted/20">
                                <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                                  {r.code ?? "—"}
                                </td>
                                <td className="px-4 py-2.5 whitespace-nowrap">
                                  <Badge variant="secondary" className="text-[10px] font-medium">
                                    {getShortItemTypeLabel({
                                      text: language === "en" && r.name_en ? r.name_en : r.name_ar,
                                      resourceType: r.type,
                                    })}
                                  </Badge>
                                </td>
                                <td className="px-4 py-2.5 font-medium text-foreground">
                                  {language === "en" && r.name_en ? r.name_en : r.name_ar}
                                </td>
                                <td className="px-4 py-2.5 text-muted-foreground">{r.unit}</td>
                                <td className="px-4 py-2.5">
                                  <Badge variant="outline" className={`text-[10px] ${badgeCls}`}>
                                    {tier.sourceLabelAr}
                                  </Badge>
                                </td>
                                <td className="px-4 py-2.5 font-semibold text-primary">
                                  {tier.unitPrice != null ? fmtSAR(tier.unitPrice, language) : "بحاجة إلى تسعير"}
                                </td>
                                <td className="px-4 py-2.5">
                                  <div className="flex items-center justify-center gap-1">
                                    <EditResourceDialog resource={r} />
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                      onClick={() => {
                                        if (confirm(t("resources.deleteResourceConfirm", `حذف المورد «${r.name_ar}»؟`))) delMut.mutate(r.id);
                                      }}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <div className="p-3 text-center text-xs text-muted-foreground">
                        لا توجد عناصر في هذا القسم
                      </div>
                    )}
                  </div>
                ))}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
        {subtitle && (
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{subtitle}</p>
        )}
      </div>
      {action}
    </div>
  );
}

function PriceEvidenceLibraryView({
  mode,
  projectId,
  search,
  csiFilter,
}: {
  mode: "price_evidence" | "by_project" | "typical_assembly_offers";
  projectId: string;
  search: string;
  csiFilter: string;
}) {
  const [hierarchy, setHierarchy] = useState<HierarchySelection>({
    companyName: null,
    ownerName: null,
    projectId: mode === "by_project" ? projectId : null,
    projectName: null,
    tenderId: null,
    tenderTitle: null,
  });

  const activeFilterProjectId = mode === "by_project" ? (hierarchy.projectId ?? undefined) : undefined;

  const entries = useMemo(
    () =>
      listAllPriceEvidence({
        ...(activeFilterProjectId ? { projectId: activeFilterProjectId } : {}),
        ...(mode === "by_project" ? { scope: "project" as const } : {}),
        ...(mode === "typical_assembly_offers" ? { scope: "typical_assembly" as const } : {}),
        csiDivision: csiFilter,
        search,
      }),
    [mode, activeFilterProjectId, search, csiFilter],
  );

  return (
    <div className="space-y-3">
      {mode === "by_project" && <ProjectHierarchyTree selected={hierarchy} onSelect={setHierarchy} />}
      <div className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-bold">
          {mode === "price_evidence"
            ? "الأسعار المرجعية والتاريخية (من تحليل الأسعار — منفصلة عن عروض الموردين)"
            : mode === "by_project"
              ? "أسعار وعروض حسب المشروع"
              : "عروض النماذج النمطية (مثل توريد تسوير Plywood 3 م ولافتات مشروع)"}
        </h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          يحافظ السجل على مصدر السعر (عرض مورد موثق أم مرجع داخلي من تحليل) وحالة الضريبة والصلاحية دون تكرار.
        </p>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
          لا توجد سجلات مضافة هنا بعد — استخدم زر «إضافة لمكتبة الأسعار» داخل شاشة تحليل الأسعار لإضافة موارد موثقة.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-xs tabular-nums">
            <thead className="bg-muted/40">
              <tr>
                <th className="p-2.5 text-start">نوع الصنف</th>
                <th className="p-2.5 text-start">المورد / الوصف</th>
                <th className="p-2.5 text-center">الأصل والموثوقية</th>
                <th className="p-2.5 text-center">المشروع المصدر</th>
                <th className="p-2.5 text-center">القسم CSI</th>
                <th className="p-2.5 text-center">الوحدة</th>
                <th className="p-2.5 text-center">التكلفة المباشرة</th>
                <th className="p-2.5 text-center">الضريبة والتاريخ</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="p-2.5 whitespace-nowrap">
                    <Badge variant="secondary" className="text-[10px] font-medium">
                      {getShortItemTypeLabel({
                        text: entry.title_ar,
                        resourceType: entry.source_type === "supplier_quote" ? "subcontractor" : "material",
                      })}
                    </Badge>
                  </td>
                  <td className="p-2.5 font-medium">
                    <div>{entry.title_ar}</div>
                    {entry.linked_assembly_code && (
                      <div className="text-[10px] text-primary font-mono">{entry.linked_assembly_code}</div>
                    )}
                  </td>
                  <td className="p-2.5 text-center">
                    <Badge variant={entry.source_type === "supplier_quote" ? "default" : "secondary"} className="text-[10px]">
                      {entry.source_type === "supplier_quote" ? "عرض مورد موثّق" : "مرجع داخلي من تحليل"}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-center text-muted-foreground">{entry.project_name || "—"}</td>
                  <td className="p-2.5 text-center font-mono">{entry.csi_division}</td>
                  <td className="p-2.5 text-center">{entry.unit}</td>
                  <td className="p-2.5 text-center font-mono font-bold text-primary">{fmtSAR(entry.direct_unit_price)}</td>
                  <td className="p-2.5 text-center text-[10px] text-muted-foreground">
                    {entry.tax_basis === "included" ? "شامل VAT" : entry.tax_basis === "excluded" ? "قبل VAT" : "غير محدد"}
                    {" · "}
                    <span className="font-mono">{entry.price_date}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function NewResourceDialog({
  defaultType,
  defaultDivision,
  companyId,
  workspaceId,
  onDirtyChange,
}: {
  defaultType: ResourceType;
  defaultDivision?: string | undefined;
  companyId?: string | null;
  workspaceId?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  return (
    <ResourceFormDialog
      mode="create"
      defaultType={defaultType}
      defaultDivision={defaultDivision}
      companyId={companyId ?? null}
      workspaceId={workspaceId ?? null}
      onDirtyChange={onDirtyChange}
    />
  );
}

function EditResourceDialog({ resource }: { resource: ResourceRow }) {
  return <ResourceFormDialog mode="edit" resource={resource} />;
}

function ResourceFormDialog({
  mode,
  resource,
  defaultType,
  defaultDivision,
  companyId: propCompanyId,
  workspaceId: propWorkspaceId,
  onDirtyChange,
}: {
  mode: "create" | "edit";
  resource?: ResourceRow;
  defaultType?: ResourceType;
  defaultDivision?: string | undefined;
  companyId?: string | null;
  workspaceId?: string | null;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<ResourceType>(resource?.type ?? defaultType ?? "material");
  const [division, setDivision] = useState<string>(resource?.division ?? defaultDivision ?? "");
  const [code, setCode] = useState(resource?.code ?? "");
  const [name, setName] = useState(resource?.name_ar ?? "");
  const [unit, setUnit] = useState(resource?.unit ?? "");
  const [price, setPrice] = useState<string>(String(resource?.unit_price ?? ""));
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docMode, setDocMode] = useState<"attach_only" | "extract_lines">("attach_only");
  const [extracting, setExtracting] = useState(false);
  const [extractedDraft, setExtractedDraft] = useState<ExtractedQuoteDraft | null>(null);
  const [extraImportIds, setExtraImportIds] = useState<Record<string, boolean>>({});
  const [extraLineTypes, setExtraLineTypes] = useState<Record<string, ResourceType>>({});
  const [pendingOpKey, setPendingOpKey] = useState<string>(() => crypto.randomUUID());
  const qc = useQueryClient();
  const projectId = useActiveProjectId();

  useEffect(() => {
    onDirtyChange?.(open && (Boolean(name.trim()) || Boolean(unit.trim()) || Number(price) > 0 || Boolean(docFile)));
  }, [open, name, unit, price, docFile, onDirtyChange]);

  async function handleSelectDoc(file: File | null, modeChoice = docMode) {
    setDocFile(file);
    setExtractedDraft(null);
    setExtraImportIds({});
    setExtraLineTypes({});
    if (!file || modeChoice !== "extract_lines") return;
    setExtracting(true);
    try {
      const draft = await extractQuoteDraftFromFile(file);
      setExtractedDraft(draft);
      const types: Record<string, ResourceType> = {};
      for (const l of draft.lines) {
        types[l.id] = inferResourceTypeFromText(l.description);
      }
      setExtraLineTypes(types);
    } catch {
      toast.error("تعذر استخراج السطور تلقائياً — يمكنك حفظ المورد يدوياً مع إرفاق المستند");
    } finally {
      setExtracting(false);
    }
  }

  const mut = useMutation({
    mutationFn: async () => {
      const { data: userData } = await estimationClient.auth.getUser();
      const user_id = userData.user?.id;
      if (!user_id) throw new Error("غير مسجل دخول");
      if (!projectId) throw new Error("اختر مشروعاً أولاً");
      const resolvedWsId =
        propWorkspaceId ?? (await resolveActiveWorkspaceContext()).workspaceId;
      const payload = {
        type,
        division: division || null,
        code: code || null,
        name_ar: name,
        unit,
        unit_price: price.trim() === "" ? null : Number(price),
      };
      if (mode === "edit" && resource) {
        const { error } = await estimationClient.from("resources").update(payload).eq("id", resource.id);
        if (error) throw error;
      } else {
        const resourceId = crypto.randomUUID();
        if (!docFile) {
          const { error } = await estimationClient
            .from("resources")
            .insert({
              ...payload,
              id: resourceId,
              workspace_id: resolvedWsId,
              company_id: propCompanyId ?? null,
              user_id,
              project_id: projectId,
            });
          if (error) throw error;
        } else {
          const quoteId = crypto.randomUUID();
          const stored = await uploadQuoteDocumentAttachment({
            projectId,
            quoteId,
            file: docFile,
          });

          const selectedExtra =
            docMode === "extract_lines" && extractedDraft
              ? extractedDraft.lines.filter(
                  (l) =>
                    extraImportIds[l.id] &&
                    l.rawUnitPrice !== null &&
                    !detectAndRedactBankAccount(l.description, { hasProductCodeAndPriceColumns: true }).isBankLine,
                )
              : [];

          await saveUnifiedResourceAndQuote({
            projectId,
            workspaceId: resolvedWsId,
            companyId: propCompanyId ?? null,
            userId: user_id,
            idempotencyKey: pendingOpKey,
            resource: {
              id: resourceId,
              type,
              division: division || null,
              code: code || null,
              nameAr: name,
              unit,
              unitPrice: Number(price) || 0,
            },
            quote: {
              id: quoteId,
              supplierName: extractedDraft?.supplierName || "مورد مرفق من الإضافة السريعة",
              quoteNo: extractedDraft?.quoteNo || `RES-${Date.now().toString().slice(-5)}`,
              status: "quoted",
              deliveryTerms: "مستند مرفق من الإضافة السريعة",
              versionNo: 1,
            },
            stagedDocument: {
              storagePath: stored.storagePath,
              sha256: stored.sha256,
              byteSize: stored.byteSize,
              fileName: docFile.name,
              mimeType: docFile.type || "application/octet-stream",
            },
            items: [
              {
                id: `primary-${resourceId}`,
                decision: "approved",
                specification: name,
                pricingUnit: unit || "وحدة",
                resourceType: type,
                packSize: 1,
                packPrice: Number(price) || 0,
                originalUnitPrice: Number(price) || 0,
                deliveryScope: "supply_only",
                taxBasis: extractedDraft?.taxBasis ?? "unknown",
                evidence: { pageNumber: 1, rowNumber: 1, rawText: name },
              },
              ...selectedExtra.map((l) => ({
                id: l.id,
                decision: "approved" as const,
                specification: l.description,
                pricingUnit: l.unit || "وحدة",
                resourceType: extraLineTypes[l.id] ?? inferResourceTypeFromText(l.description),
                packSize: 1,
                packPrice: Number(l.rawUnitPrice ?? 0),
                originalUnitPrice: l.rawUnitPrice,
                deliveryScope: "supply_only" as const,
                taxBasis: l.taxBasis,
                evidence: l.evidence,
              })),
            ],
          });
        }
      }
      setDocFile(null);
      setExtractedDraft(null);
      setExtraImportIds({});
      setPendingOpKey(crypto.randomUUID());
    },
    onSuccess: () => {
      toast.success(mode === "edit" ? "تم تحديث المورد" : "تمت إضافة المورد");
      qc.invalidateQueries({ queryKey: ["resources"] });
      qc.invalidateQueries({ queryKey: ["supplier_quotes_project", projectId] });
      qc.invalidateQueries({ queryKey: ["supplier_quote_items_project", projectId] });
      setOpen(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {mode === "create" ? (
          <Button size="sm" className="gap-1.5">
            <Plus className="h-4 w-4" />
            إضافة مورد
          </Button>
        ) : (
          <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground">
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent dir="rtl">
        <DialogHeader>
          <DialogTitle>{mode === "edit" ? "تعديل المورد" : "إضافة مورد جديد"}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>النوع</Label>
              <Select value={type} onValueChange={(v) => setType(v as ResourceType)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="material">مواد</SelectItem>
                  <SelectItem value="labor">عمالة</SelectItem>
                  <SelectItem value="equipment">معدات</SelectItem>
                  <SelectItem value="subcontractor">مقاول باطن</SelectItem>
                  <SelectItem value="quality_control">ضبط جودة</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>الكود</Label>
              <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="M001" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>القسم</Label>
            <Select value={division || "none"} onValueChange={(v) => setDivision(v === "none" ? "" : v)}>
              <SelectTrigger>
                <SelectValue placeholder="اختر القسم" />
              </SelectTrigger>
              <SelectContent className="max-h-[300px]">
                <SelectItem value="none">— بدون قسم —</SelectItem>
                {division && !CSI_DIVISIONS.some((d) => d.code === division) && (
                  <SelectItem value={division}>{csiDivisionLabel(division, "ar")}</SelectItem>
                )}
                {CSI_DIVISIONS.map((d) => (
                  <SelectItem key={d.code} value={d.code}>
                    القسم {d.code}{d.name_ar ? ` - ${d.name_ar}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>الاسم بالعربية</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>الوحدة</Label>
              <Input
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="م³ / ساعة / طن"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>سعر الوحدة (ر.س)</Label>
              <FormulaInput
                value={price === "" ? null : Number(price)}
                unitLabel="ر.س"
                targetField="unit_price"
                onCommit={({ numericValue }) => setPrice(String(numericValue))}
                onError={(msg) => toast.error(msg)}
                className="w-full"
              />
            </div>
          </div>
          {mode === "create" && (
            <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-3">
              <Label className="text-xs font-semibold">
                مرفق مستند عرض المورد (PDF / Excel / صورة) — اختياري
              </Label>
              <FileDropZone
                accept=".pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg"
                label="اسحب مستند عرض المورد هنا أو انقر للاختيار"
                hint="PDF, Excel, CSV, TXT, صورة"
                selectedFiles={docFile ? [{ name: docFile.name }] : []}
                onFilesSelected={(files) => void handleSelectDoc(files[0] ?? null)}
              />
              {docFile && (
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="new_res_doc_mode"
                      checked={docMode === "attach_only"}
                      onChange={() => {
                        setDocMode("attach_only");
                        setExtractedDraft(null);
                      }}
                    />
                    <span>إرفاق الأصل فقط</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="new_res_doc_mode"
                      checked={docMode === "extract_lines"}
                      onChange={() => {
                        setDocMode("extract_lines");
                        void handleSelectDoc(docFile, "extract_lines");
                      }}
                    />
                    <span>استخراج بنود من الملف</span>
                  </label>
                </div>
              )}
              {extracting && <p className="text-[11px] text-primary">جاري استخراج السطور وبصمة SHA-256...</p>}
              {extractedDraft && extractedDraft.lines.length > 0 && (
                <div className="max-h-36 overflow-y-auto space-y-1 pt-1 text-[11px]">
                  {extractedDraft.lines
                    .filter((l) => !detectAndRedactBankAccount(l.description, { hasProductCodeAndPriceColumns: true }).isBankLine)
                    .map((l) => (
                      <div key={l.id} className="flex items-center justify-between gap-2 rounded bg-background/80 px-2 py-1">
                        <label className="flex items-center gap-1.5 min-w-0 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(extraImportIds[l.id])}
                            onChange={(e) => setExtraImportIds((p) => ({ ...p, [l.id]: e.target.checked }))}
                          />
                          <span className="truncate">{l.description} ({l.unit})</span>
                        </label>
                        <span className="font-mono shrink-0">{l.effectiveComparisonRate ?? l.rawUnitPrice ?? "—"} ر.س</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[10px]"
                          onClick={() => {
                            setName(l.description);
                            setUnit(l.unit || "وحدة");
                            if (l.effectiveComparisonRate ?? l.rawUnitPrice) {
                              setPrice(String(l.effectiveComparisonRate ?? l.rawUnitPrice));
                            }
                            setType(inferResourceTypeFromText(l.description));
                          }}
                        >
                          تعبئة المورد
                        </Button>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            إلغاء
          </Button>
          <Button onClick={() => mut.mutate()} disabled={mut.isPending || !name || !unit}>
            {mut.isPending ? "جاري الحفظ…" : "حفظ"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DivisionHeader({
  code,
  count,
  labelFor,
  onRename,
  onRemove,
}: {
  code: string;
  count: number;
  labelFor: (code: string | null | undefined) => string | null;
  onRename: (code: string, name: string) => void;
  onRemove: (code: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const initial = labelFor(code) ?? "بدون قسم";
  // Extract just the name portion for editing
  const currentName = (() => {
    if (!code) return "";
    const label = labelFor(code);
    if (!label) return "";
    const dash = label.indexOf(" - ");
    return dash >= 0 ? label.slice(dash + 3) : "";
  })();
  const [value, setValue] = useState(currentName);

  if (!code) {
    return (
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
        <h3 className="text-sm font-semibold text-foreground">بدون قسم</h3>
        <Badge variant="secondary" className="h-5 bg-background/60 px-2 text-[10px] font-normal">
          {count}
        </Badge>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
      {editing ? (
        <div className="flex flex-1 items-center gap-2">
          <span className="text-sm font-semibold text-foreground">القسم {code}</span>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="اسم القسم (اختياري)"
            className="h-7 max-w-xs text-sm"
            autoFocus
          />
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-primary"
            onClick={() => {
              onRename(code, value.trim());
              setEditing(false);
            }}
          >
            <Check className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground"
            onClick={() => {
              setValue(currentName);
              setEditing(false);
            }}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ) : (
        <h3 className="text-sm font-semibold text-foreground">{initial}</h3>
      )}
      <div className="flex items-center gap-1">
        <Badge variant="secondary" className="h-5 bg-background/60 px-2 text-[10px] font-normal">
          {count}
        </Badge>
        {!editing && (
          <>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 text-muted-foreground"
              onClick={() => {
                setValue(currentName);
                setEditing(true);
              }}
              title="تعديل اسم القسم"
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 text-muted-foreground hover:text-destructive"
              onClick={() => onRemove(code)}
              title="حذف القسم"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
