import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, FileText, Trash2, CheckCircle2, AlertTriangle, Clock, GitCompare, Columns3, Pencil, Paperclip, ExternalLink, Image as ImageIcon, Upload, Download, LayoutList, LayoutGrid, BarChart3, FolderUp } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { estimationClient } from "@/lib/estimation-client";
import { fmtSAR } from "@/lib/format";
import { getShortItemTypeLabel } from "@/lib/item-type-label";
import { ExcelColumnFilter, type ExcelFilterOption } from "@/components/ui/excel-column-filter";
import {
  computeQuoteRevisionImpact,
  SCOPE_LABELS_AR,
  type AssemblyScopeTag,
  type QuoteStatus,
} from "@/lib/csi-assemblies-engine";
import { syncBoqItemBreakdownFromPa } from "@/lib/pa-sync";
import { computeSha256Hex, readLocalArtifactBytes, uploadQuoteDocumentAttachment } from "@/lib/submission-storage";
import { normalizeSearchText } from "@/lib/unified-search";
import { SupplierPriceIntelligencePanel } from "@/components/resources/supplier-price-intelligence-panel";
import { supabase } from "@/integrations/supabase/client";
import {
  detectAndRedactBankAccount,
  extractQuoteDraftFromFile,
  type ExtractedQuoteDraft,
  type TriageLineDecision,
} from "@/lib/quote-document-extractor";
import {
  buildDraftItemsForUnifiedSave,
  inferResourceTypeFromText,
  inspectLegacyQuoteAttachment,
  readRolloutFeatureGates,
  saveUnifiedResourceAndQuote,
  uploadAndRegisterQuoteDocument,
  type ResourceType,
} from "@/lib/quote-document-service";
import { translateQuoteLinesServer } from "@/lib/ai-estimation-fn";
import { useActiveCompanyId } from "@/lib/active-project";
import { resolveActiveWorkspaceContext } from "@/lib/workspace-company-service";
import type { QuoteTranslationResult } from "@/lib/quote-translator";
import type { Database } from "@/integrations/supabase/types";

type SupplierQuote = Database["public"]["Tables"]["supplier_quotes"]["Row"];
type SupplierQuoteItem = Database["public"]["Tables"]["supplier_quote_items"]["Row"];
type ResourceRow = Database["public"]["Tables"]["resources"]["Row"];

export function SupplierQuotesPanel({
  projectId,
  companyId: propCompanyId,
  workspaceId: propWorkspaceId,
  resources,
  searchQuery = "",
  showRegister = true,
  filterResourceType = null,
  attachmentLabel = "مرفق مستند عرض المورد (PDF / Excel / صورة)",
}: {
  projectId: string;
  companyId?: string | null;
  workspaceId?: string | null;
  resources: ResourceRow[];
  searchQuery?: string;
  showRegister?: boolean;
  filterResourceType?: string | null;
  attachmentLabel?: string;
}) {
  const activeCompanyId = useActiveCompanyId();
  const effectiveCompanyId = propCompanyId !== undefined ? propCompanyId : activeCompanyId;
  const qc = useQueryClient();
  const [newQuoteOpen, setNewQuoteOpen] = useState(false);
  const [supplierName, setSupplierName] = useState("");
  const [quoteNo, setQuoteNo] = useState("");
  const [city, setCity] = useState("الرياض");
  const [quoteDate, setQuoteDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [validityDate, setValidityDate] = useState("");
  const [status, setStatus] = useState<QuoteStatus>("quoted");
  const [vatIncluded, setVatIncluded] = useState(false);
  const [transportIncluded, setTransportIncluded] = useState(true);
  const [deliveryTerms, setDeliveryTerms] = useState("تسليم موقع المشروع");
  const [workType, setWorkType] = useState("");
  const [workTypeFilter, setWorkTypeFilter] = useState<string>("all");
  const [viewScope, setViewScope] = useState<"project" | "all">("all");
  const [displayMode, setDisplayMode] = useState<"table" | "cards" | "intelligence">("table");
  const [batchUploading, setBatchUploading] = useState(false);
  const [colCompanyFilter, setColCompanyFilter] = useState<string[]>([]);
  const [colProjectFilter, setColProjectFilter] = useState<string[]>([]);
  const [colSupplierFilter, setColSupplierFilter] = useState<string[]>([]);
  const [colWorkTypeFilter, setColWorkTypeFilter] = useState<string[]>([]);
  const [colItemTypeFilter, setColItemTypeFilter] = useState<string[]>([]);
  const [colDescFilter, setColDescFilter] = useState<string>("");
  const [colScopeFilter, setColScopeFilter] = useState<string[]>([]);
  const [colStatusFilter, setColStatusFilter] = useState<string[]>([]);
  const [colQuoteDateFilter, setColQuoteDateFilter] = useState<string[]>([]);

  const GRID_COLS = useMemo(
    () =>
      [
        { key: "company", label: "الشركة", defaultWidth: 160 },
        { key: "project", label: "المشروع", defaultWidth: 185 },
        { key: "supplier", label: "المورد / رقم العرض", defaultWidth: 180 },
        { key: "quoteDate", label: "تاريخ العرض", defaultWidth: 115 },
        { key: "workType", label: "نوع الأعمال", defaultWidth: 165 },
        { key: "itemType", label: "نوع الصنف", defaultWidth: 120 },
        { key: "description", label: "المواصفة / الوصف", defaultWidth: 320 },
        { key: "scope", label: "النطاق", defaultWidth: 115 },
        { key: "unit", label: "الوحدة", defaultWidth: 85 },
        { key: "unitPrice", label: "سعر الوحدة", defaultWidth: 110 },
        { key: "status", label: "الحالة", defaultWidth: 105 },
      ] as const,
    [],
  );

  const [hiddenCols, setHiddenCols] = useState<string[]>(() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("taqdiri_quotes_hidden_cols_v1") : null;
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("taqdiri_quotes_col_widths_v1") : null;
      return raw ? (JSON.parse(raw) as Record<string, number>) : {};
    } catch {
      return {};
    }
  });
  const [rowHeight, setRowHeight] = useState<number>(() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("taqdiri_quotes_row_height_v1") : null;
      const num = raw ? Number(raw) : 44;
      return Number.isFinite(num) && num >= 28 && num <= 140 ? num : 44;
    } catch {
      return 44;
    }
  });

  function toggleColVisibility(key: string) {
    setHiddenCols((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        window.localStorage.setItem("taqdiri_quotes_hidden_cols_v1", JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  function showAllCols() {
    setHiddenCols([]);
    try {
      window.localStorage.setItem("taqdiri_quotes_hidden_cols_v1", "[]");
    } catch {
      // ignore
    }
  }

  function updateRowHeight(next: number) {
    const clamped = Math.max(28, Math.min(140, next));
    setRowHeight(clamped);
    try {
      window.localStorage.setItem("taqdiri_quotes_row_height_v1", String(clamped));
    } catch {
      // ignore
    }
  }

  function startColResize(key: string, defaultWidth: number, e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colWidths[key] ?? defaultWidth;
    const isRtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";

    const onMove = (ev: MouseEvent) => {
      const delta = isRtl ? startX - ev.clientX : ev.clientX - startX;
      const nextW = Math.max(70, Math.min(720, Math.round(startW + delta)));
      setColWidths((prev) => {
        const updated = { ...prev, [key]: nextW };
        try {
          window.localStorage.setItem("taqdiri_quotes_col_widths_v1", JSON.stringify(updated));
        } catch {
          // ignore
        }
        return updated;
      });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  const isColVisible = (key: string) => !hiddenCols.includes(key);
  const colWidthStyle = (key: string, defaultWidth: number) => ({
    width: `${colWidths[key] ?? defaultWidth}px`,
    minWidth: `${Math.min(colWidths[key] ?? defaultWidth, 720)}px`,
  });
  const [quoteAttachmentFile, setQuoteAttachmentFile] = useState<File | null>(null);
  const [importLines, setImportLines] = useState(true);
  const [extractedDraft, setExtractedDraft] = useState<ExtractedQuoteDraft | null>(null);
  const [extractingDraft, setExtractingDraft] = useState(false);
  const [ocrProgressMessage, setOcrProgressMessage] = useState<string>("");
  const [draftTranslations, setDraftTranslations] = useState<Record<string, QuoteTranslationResult>>({});
  const [translatingDraft, setTranslatingDraft] = useState(false);
  const [lineResourceTypes, setLineResourceTypes] = useState<Record<string, ResourceType>>({});
  const [lineDecisions, setLineDecisions] = useState<Record<string, TriageLineDecision>>({});
  const [pendingOpKey, setPendingOpKey] = useState<string>(() => crypto.randomUUID());
  const [stagedUpload, setStagedUpload] = useState<{
    quoteId: string;
    storagePath: string;
    sha256: string;
    byteSize: number;
    fileName: string;
    mimeType: string;
  } | null>(null);
  const rolloutGates = readRolloutFeatureGates();

  async function handleTranslateDraft(targetLang: "ar" | "en") {
    if (!extractedDraft || extractedDraft.lines.length === 0) return;
    setTranslatingDraft(true);
    try {
      const safeLines = extractedDraft.lines
        .filter((l) => !detectAndRedactBankAccount(l.description).isBankLine)
        .map((l) => ({ id: l.id, text: l.description }));
      const res = await translateQuoteLinesServer({
        data: { targetLang, lines: safeLines },
      });
      const map: Record<string, QuoteTranslationResult> = {};
      for (const r of res.results) {
        map[r.id] = r;
      }
      setDraftTranslations(map);
      const mismatchCount = res.results.filter((r) => r.verificationStatus === "numeric_mismatch").length;
      if (mismatchCount > 0) {
        toast.warning(`تمت الترجمة مع تنبيه اختلاف أرقام في ${mismatchCount} سطر — يرجى المراجعة`);
      } else {
        toast.success("تمت الترجمة الفنية والتحقق من تطابق الأرقام والوحدات");
      }
    } catch {
      toast.error("تعذرت الترجمة — يظل النص الأصلي متاحاً ويمكنك إعادة المحاولة");
    } finally {
      setTranslatingDraft(false);
    }
  }

  async function handleSelectQuoteFile(file: File | null) {
    setQuoteAttachmentFile(file);
    setExtractedDraft(null);
    setDraftTranslations({});
    setLineResourceTypes({});
    setLineDecisions({});
    setStagedUpload(null);
    setOcrProgressMessage("");
    if (!file || !importLines || !rolloutGates.quoteExtractionEnabled) return;
    setExtractingDraft(true);
    try {
      const draft = await extractQuoteDraftFromFile(file, [], (ev) => {
        setOcrProgressMessage(ev.message);
      });
      setExtractedDraft(draft);
      const nextTypes: Record<string, ResourceType> = {};
      const nextDecisions: Record<string, TriageLineDecision> = {};
      for (const l of draft.lines) {
        nextTypes[l.id] = inferResourceTypeFromText(l.description);
        const isBank = detectAndRedactBankAccount(l.description, { hasProductCodeAndPriceColumns: true }).isBankLine;
        if (isBank) {
          nextDecisions[l.id] = "excluded";
        } else {
          // Never auto-approve extracted prices; require explicit engineer review & approval.
          nextDecisions[l.id] = "needs_review";
        }
      }
      setLineResourceTypes(nextTypes);
      setLineDecisions(nextDecisions);
      if (draft.supplierName && !supplierName.trim()) setSupplierName(draft.supplierName);
      if (draft.quoteNo && !quoteNo.trim()) setQuoteNo(draft.quoteNo);
      if (draft.taxBasis === "included") setVatIncluded(true);
      if (draft.taxBasis === "excluded") setVatIncluded(false);
    } catch {
      toast.error("تعذر تحليل ملف العرض تلقائياً، يمكنك الحفظ وإدخال البنود يدوياً.");
    } finally {
      setExtractingDraft(false);
      setOcrProgressMessage("");
    }
  }

  // New line item modal state
  const [addItemForQuoteId, setAddItemForQuoteId] = useState<string | null>(null);
  const [spec, setSpec] = useState("");
  const [pricingUnit, setPricingUnit] = useState("م³");
  const [packSize, setPackSize] = useState(1);
  const [packPrice, setPackPrice] = useState(0);
  const [wastePct, setWastePct] = useState(3);
  const [scopeTag, setScopeTag] = useState<AssemblyScopeTag>("concrete_supply");
  const [minOrderCharge, setMinOrderCharge] = useState(0);
  const [shiftHours, setShiftHours] = useState(8);
  const [linkedResourceId, setLinkedResourceId] = useState<string>("none");

  // Quote revision & Delta Impact Preview state (§6 & §2)
  const [reviseTarget, setReviseTarget] = useState<{ quote: SupplierQuote; item: SupplierQuoteItem } | null>(null);
  const [revisedPackPrice, setRevisedPackPrice] = useState<number>(0);
  const [applyToDraftPa, setApplyToDraftPa] = useState<boolean>(true);

  // Edit existing quote header state
  const [editingQuote, setEditingQuote] = useState<SupplierQuote | null>(null);
  const [editSupplierName, setEditSupplierName] = useState("");
  const [editQuoteNo, setEditQuoteNo] = useState("");
  const [editWorkType, setEditWorkType] = useState("");
  const [editCity, setEditCity] = useState("");
  const [editQuoteDate, setEditQuoteDate] = useState("");
  const [editValidityDate, setEditValidityDate] = useState("");
  const [editStatus, setEditStatus] = useState<QuoteStatus>("quoted");
  const [editDeliveryTerms, setEditDeliveryTerms] = useState("");
  const [editTransportIncluded, setEditTransportIncluded] = useState(false);
  const [editVatIncluded, setEditVatIncluded] = useState(false);

  // Edit existing quote item state
  const [editingItem, setEditingItem] = useState<{ quote: SupplierQuote; item: SupplierQuoteItem } | null>(null);
  const [editItemSpec, setEditItemSpec] = useState("");
  const [editItemScopeTag, setEditItemScopeTag] = useState("");
  const [editItemResourceType, setEditItemResourceType] = useState<ResourceType>("material");
  const [editItemDeliveryScope, setEditItemDeliveryScope] = useState<"supply_only" | "install_only" | "supply_and_install">("supply_only");
  const [editItemUnit, setEditItemUnit] = useState("");
  const [editItemPrice, setEditItemPrice] = useState<number>(0);
  const [editItemWaste, setEditItemWaste] = useState<number>(0);
  const [editItemMinCharge, setEditItemMinCharge] = useState<number>(0);
  const [editItemShiftHours, setEditItemShiftHours] = useState<number>(8);
  const [editItemTerms, setEditItemTerms] = useState("");

  // Attachments / Images viewer & uploader state
  const [attachmentsQuote, setAttachmentsQuote] = useState<SupplierQuote | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ url: string; name: string; mime: string } | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);

  function openEditQuoteModal(q: SupplierQuote) {
    setEditingQuote(q);
    setEditSupplierName(q.supplier_name ?? "");
    setEditQuoteNo(q.quote_no ?? "");
    setEditWorkType(q.work_type ?? "");
    setEditCity(q.city ?? "");
    setEditQuoteDate(q.quote_date ?? "");
    setEditValidityDate(q.validity_date ?? "");
    setEditStatus((q.status as QuoteStatus) || "quoted");
    setEditDeliveryTerms(q.delivery_terms ?? "");
    setEditTransportIncluded(Boolean(q.transport_included));
    setEditVatIncluded(Boolean(q.vat_included));
  }

  function openEditItemModal(q: SupplierQuote, it: SupplierQuoteItem) {
    setEditingItem({ quote: q, item: it });
    setEditItemSpec(it.specification ?? "");
    setEditItemScopeTag(it.scope_tag ?? "");
    setEditItemResourceType((it.resource_type as ResourceType) || "material");
    const ds = it.delivery_scope;
    setEditItemDeliveryScope(
      ds === "install_only" || ds === "supply_and_install" ? ds : "supply_only",
    );
    setEditItemUnit(it.pricing_unit ?? "");
    setEditItemPrice(Number(it.unit_price) || 0);
    setEditItemWaste(Number(it.waste_pct) || 0);
    setEditItemMinCharge(Number(it.min_order_charge) || 0);
    setEditItemShiftHours(Number(it.shift_hours) || 8);
    setEditItemTerms(it.terms ?? "");
  }

  const { data: allCompanies = [] } = useQuery({
    queryKey: ["supplier_quotes_companies_lookup"],
    enabled: showRegister,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("companies")
        .select("id, name")
        .order("name", { ascending: true });
      if (error) return [] as Array<{ id: string; name: string }>;
      return (data as Array<{ id: string; name: string }>) ?? [];
    },
  });

  const { data: allProjects = [] } = useQuery({
    queryKey: ["supplier_quotes_projects_lookup"],
    enabled: showRegister,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("projects")
        .select("id, name, company_id")
        .order("name", { ascending: true });
      if (error) return [] as Array<{ id: string; name: string; company_id: string | null }>;
      return (data as Array<{ id: string; name: string; company_id: string | null }>) ?? [];
    },
  });

  const companyNameById = useMemo(
    () => new Map(allCompanies.map((c) => [c.id, c.name])),
    [allCompanies],
  );
  const projectNameById = useMemo(
    () => new Map(allProjects.map((p) => [p.id, p.name])),
    [allProjects],
  );

  const { data: quotes = [], isLoading } = useQuery({
    queryKey: [
      "supplier_quotes_project",
      viewScope === "all" ? "__all__" : projectId,
      viewScope === "all" ? "__all__" : (effectiveCompanyId ?? "all"),
    ],
    enabled: showRegister && (viewScope === "all" || !!projectId),
    queryFn: async () => {
      let query = estimationClient
        .from("supplier_quotes")
        .select("*")
        .order("created_at", { ascending: false });
      if (viewScope === "project") {
        query = query.eq("project_id", projectId);
        if (effectiveCompanyId) {
          query = query.eq("company_id", effectiveCompanyId);
        }
      }
      const { data, error } = await query;
      if (error) throw error;
      return (((data as unknown) as Array<SupplierQuote & { archived_at?: string | null }> | null) ?? []).filter(
        (q) => !q.archived_at,
      );
    },
  });

  const { data: quoteItems = [] } = useQuery({
    queryKey: ["supplier_quote_items_project", viewScope === "all" ? "__all__" : projectId, quotes.map((q) => q.id).join(",")],
    enabled: showRegister && quotes.length > 0,
    queryFn: async () => {
      const ids = new Set(quotes.map((q) => q.id));
      const { data, error } = await estimationClient.from("supplier_quote_items").select("*");
      if (error) throw error;
      return ((data as SupplierQuoteItem[]) ?? []).filter((it) => ids.has(it.quote_id));
    },
  });

  const flatRows = useMemo(() => {
    const qMap = new Map(quotes.map((q) => [q.id, q]));
    return quoteItems
      .map((it) => {
        const q = qMap.get(it.quote_id);
        if (!q) return null;
        const companyName = (q.company_id && companyNameById.get(q.company_id)) || "—";
        const projectName = (q.project_id && projectNameById.get(q.project_id)) || "—";
        const itemTypeLabel = getShortItemTypeLabel({
          text: it.specification,
          workType: q.work_type,
          resourceType: it.resource_type,
        });
        const scopeLabel =
          it.delivery_scope === "supply_and_install"
            ? "توريد وتركيب"
            : it.delivery_scope === "install_only"
              ? "تركيب فقط"
              : it.scope_tag === "subcontract_package"
                ? "حزمة مقاول باطن"
                : it.delivery_scope === "supply_only"
                  ? "توريد فقط"
                  : (SCOPE_LABELS_AR[(it.scope_tag as AssemblyScopeTag) ?? "general"] ?? it.scope_tag ?? "عام");
        const statusLabel =
          q.status === "quoted"
            ? "عرض معتمد"
            : q.status === "reference"
              ? "مرجعي"
              : q.status === "expired"
                ? "منتهي"
                : q.status;
        return { it, q, companyName, projectName, itemTypeLabel, scopeLabel, statusLabel };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .filter((r) => {
        if (!filterResourceType) return true;
        const isGeneralItem =
          r.itemTypeLabel === "نقل ومبيت" ||
          r.itemTypeLabel === "تسوير وتجهيز" ||
          r.it.resource_type === "quality_control";
        if (filterResourceType === "general_requirements") return isGeneralItem;
        if (filterResourceType === "subcontractor") return r.it.resource_type === "subcontractor" && !isGeneralItem;
        return r.it.resource_type === filterResourceType;
      });
  }, [quotes, quoteItems, companyNameById, projectNameById, filterResourceType]);

  const countOptions = (values: string[]): ExcelFilterOption[] => {
    const map = new Map<string, number>();
    for (const v of values) {
      map.set(v, (map.get(v) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b, "ar"))
      .map(([value, count]) => ({ value, count }));
  };

  const filterOptions = useMemo(() => {
    const projectBase =
      colCompanyFilter.length === 0
        ? flatRows
        : flatRows.filter((r) => colCompanyFilter.includes(r.companyName));
    return {
      companies: countOptions(flatRows.map((r) => r.companyName).filter((v) => v !== "—")),
      projects: countOptions(projectBase.map((r) => r.projectName).filter((v) => v !== "—")),
      suppliers: countOptions(flatRows.map((r) => r.q.supplier_name).filter(Boolean)),
      quoteDates: countOptions(flatRows.map((r) => (r.q.quote_date ?? "").trim() || "غير محدد")),
      workTypes: countOptions(flatRows.map((r) => (r.q.work_type ?? "").trim() || "غير محدد")),
      itemTypes: countOptions(flatRows.map((r) => r.itemTypeLabel).filter(Boolean)),
      scopes: countOptions(flatRows.map((r) => r.scopeLabel).filter(Boolean)),
      statuses: countOptions(flatRows.map((r) => r.statusLabel).filter(Boolean)),
    };
  }, [flatRows, colCompanyFilter]);

  const filteredFlatRows = useMemo(() => {
    const descNeedle = colDescFilter.trim().toLowerCase();
    const globalNeedle = normalizeSearchText(searchQuery);
    return flatRows.filter((r) => {
      if (colCompanyFilter.length > 0 && !colCompanyFilter.includes(r.companyName)) return false;
      if (colProjectFilter.length > 0 && !colProjectFilter.includes(r.projectName)) return false;
      if (colSupplierFilter.length > 0 && !colSupplierFilter.includes(r.q.supplier_name)) return false;
      const qd = (r.q.quote_date ?? "").trim() || "غير محدد";
      if (colQuoteDateFilter.length > 0 && !colQuoteDateFilter.includes(qd)) return false;
      const wt = (r.q.work_type ?? "").trim() || "غير محدد";
      if (colWorkTypeFilter.length > 0 && !colWorkTypeFilter.includes(wt)) return false;
      if (colItemTypeFilter.length > 0 && !colItemTypeFilter.includes(r.itemTypeLabel)) return false;
      if (colScopeFilter.length > 0 && !colScopeFilter.includes(r.scopeLabel)) return false;
      if (colStatusFilter.length > 0 && !colStatusFilter.includes(r.statusLabel)) return false;
      if (
        descNeedle &&
        !`${r.it.specification} ${r.q.supplier_name} ${r.q.quote_no ?? ""}`.toLowerCase().includes(descNeedle)
      ) {
        return false;
      }
      if (globalNeedle) {
        const hay = normalizeSearchText(
          `${r.companyName} ${r.projectName} ${r.q.supplier_name} ${r.q.quote_no ?? ""} ${r.q.work_type ?? ""} ${r.q.city ?? ""} ${r.itemTypeLabel} ${r.it.specification} ${r.scopeLabel} ${r.it.pricing_unit}`,
        );
        if (!hay.includes(globalNeedle)) return false;
      }
      return true;
    });
  }, [
    flatRows,
    searchQuery,
    colCompanyFilter,
    colProjectFilter,
    colSupplierFilter,
    colQuoteDateFilter,
    colWorkTypeFilter,
    colItemTypeFilter,
    colScopeFilter,
    colStatusFilter,
    colDescFilter,
  ]);

  const createQuoteMut = useMutation({
    mutationFn: async () => {
      if (!supplierName.trim()) throw new Error("أدخل اسم المورد / المقاول");
      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");

      // Retain staged artifact & quoteId across retries if save previously failed (§3 line 25)
      let currentStaged = stagedUpload;
      const targetQuoteId = currentStaged?.quoteId ?? crypto.randomUUID();
      if (quoteAttachmentFile && !currentStaged) {
        const stored = await uploadQuoteDocumentAttachment({
          projectId,
          quoteId: targetQuoteId,
          file: quoteAttachmentFile,
        });
        currentStaged = {
          quoteId: targetQuoteId,
          storagePath: stored.storagePath,
          sha256: stored.sha256,
          byteSize: stored.byteSize,
          fileName: quoteAttachmentFile.name,
          mimeType: quoteAttachmentFile.type || "application/octet-stream",
        };
        setStagedUpload(currentStaged);
      }

      const draftItems =
        importLines && extractedDraft && extractedDraft.lines.length > 0
          ? buildDraftItemsForUnifiedSave(
              extractedDraft.lines,
              lineDecisions,
              lineResourceTypes,
              draftTranslations,
            )
          : [];

      const resolvedWorkspaceId =
        propWorkspaceId ?? (await resolveActiveWorkspaceContext()).workspaceId;

      const res = await saveUnifiedResourceAndQuote({
        projectId,
        workspaceId: resolvedWorkspaceId,
        companyId: effectiveCompanyId ?? null,
        userId,
        idempotencyKey: pendingOpKey,
        quote: {
          id: targetQuoteId,
          supplierName: supplierName.trim(),
          quoteNo: quoteNo.trim() || `SQ-${Date.now().toString().slice(-5)}`,
          city: city.trim() || "الرياض",
          quoteDate: quoteDate || null,
          validityDate: validityDate || null,
          status,
          vatIncluded,
          transportIncluded,
          deliveryTerms: deliveryTerms.trim() || "تسليم موقع المشروع",
          workType: workType.trim() || null,
          versionNo: 1,
        },
        stagedDocument: currentStaged
          ? {
              storagePath: currentStaged.storagePath,
              sha256: currentStaged.sha256,
              byteSize: currentStaged.byteSize,
              fileName: currentStaged.fileName,
              mimeType: currentStaged.mimeType,
            }
          : null,
        items: draftItems,
        ...(extractedDraft?.triageLines ? { triageLines: extractedDraft.triageLines } : {}),
      });

      setQuoteAttachmentFile(null);
      setStagedUpload(null);
      setExtractedDraft(null);
      setDraftTranslations({});
      setLineResourceTypes({});
      setLineDecisions({});
      setWorkType("");
      setPendingOpKey(crypto.randomUUID());
      return res.savedItemsCount;
    },
    onSuccess: (savedItemsCount) => {
      toast.success(
        savedItemsCount > 0
          ? `تم اعتماد وحفظ العرض مع ${savedItemsCount} أصناف بنجاح`
          : "تم حفظ العرض للأرشفة بنجاح (0 أصناف)",
      );
      qc.invalidateQueries({ queryKey: ["supplier_quotes_project"] });
      qc.invalidateQueries({ queryKey: ["supplier_quotes_dialog"] });
      setNewQuoteOpen(false);
      setSupplierName("");
      setQuoteNo("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addItemMut = useMutation({
    mutationFn: async () => {
      if (!addItemForQuoteId || !spec.trim()) throw new Error("أدخل وصف بند العرض");
      const safePack = packSize > 0 ? packSize : 1;
      const computedUnitPrice = packPrice / safePack;
      const { error } = await estimationClient.from("supplier_quote_items").insert({
        quote_id: addItemForQuoteId,
        resource_id: linkedResourceId === "none" ? null : linkedResourceId,
        specification: spec.trim(),
        pricing_unit: pricingUnit.trim() || "م³",
        pack_size: safePack,
        pack_price: packPrice,
        unit_price: computedUnitPrice,
        waste_pct: wastePct,
        scope_tag: scopeTag,
        min_order_charge: minOrderCharge,
        shift_hours: shiftHours,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("تم إضافة سطر عرض السعر وربطه بقاموس الموارد");
      qc.invalidateQueries({ queryKey: ["supplier_quote_items_project"] });
      qc.invalidateQueries({ queryKey: ["supplier_quote_items_dialog"] });
      setAddItemForQuoteId(null);
      setSpec("");
      setPackPrice(0);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateQuoteStatusMut = useMutation({
    mutationFn: async ({ id, nextStatus }: { id: string; nextStatus: QuoteStatus }) => {
      const { data, error } = await estimationClient
        .from("supplier_quotes")
        .update({ status: nextStatus })
        .eq("id", id)
        .select("id, status");
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error("لم يتم تحديث حالة العرض (تحقق من صلاحية التعديل على الشركة أو المشروع).");
      }
      return data[0];
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["supplier_quotes_project"] });
      qc.invalidateQueries({ queryKey: ["supplier_quotes_dialog"] });
      toast.success("تم تحديث حالة صلاحية العرض");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateQuoteHeaderMut = useMutation({
    mutationFn: async () => {
      if (!editingQuote) return;
      if (!editSupplierName.trim()) throw new Error("يرجى إدخال اسم المورد");
      const { data, error } = await estimationClient
        .from("supplier_quotes")
        .update({
          supplier_name: editSupplierName.trim(),
          quote_no: editQuoteNo.trim() || null,
          work_type: editWorkType.trim() || null,
          city: editCity.trim() || null,
          quote_date: editQuoteDate || null,
          validity_date: editValidityDate || null,
          status: editStatus,
          delivery_terms: editDeliveryTerms.trim() || null,
          transport_included: editTransportIncluded,
          vat_included: editVatIncluded,
        })
        .eq("id", editingQuote.id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error("لم يتم حفظ التعديلات (تحقق من صلاحية التعديل على الشركة أو المشروع).");
      }
    },
    onSuccess: () => {
      toast.success("تم حفظ تعديلات عرض السعر");
      qc.invalidateQueries({ queryKey: ["supplier_quotes_project"] });
      qc.invalidateQueries({ queryKey: ["supplier_quotes_dialog"] });
      setEditingQuote(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateQuoteItemMut = useMutation({
    mutationFn: async () => {
      if (!editingItem) return;
      if (!editItemSpec.trim()) throw new Error("يرجى إدخال المواصفة");
      const unitPrice = Number(editItemPrice) || 0;
      const packSizeNow = Number(editingItem.item.pack_size) > 0 ? Number(editingItem.item.pack_size) : 1;
      const { error } = await estimationClient
        .from("supplier_quote_items")
        .update({
          specification: editItemSpec.trim(),
          scope_tag: editItemScopeTag.trim() || null,
          resource_type: editItemResourceType,
          delivery_scope: editItemDeliveryScope,
          pricing_unit: editItemUnit.trim() || editingItem.item.pricing_unit,
          base_unit: editItemUnit.trim() || editingItem.item.base_unit,
          unit_price: unitPrice,
          pack_price: unitPrice * packSizeNow,
          waste_pct: Number(editItemWaste) || 0,
          min_order_charge: Number(editItemMinCharge) || 0,
          shift_hours: Number(editItemShiftHours) || 8,
          terms: editItemTerms.trim() || null,
        })
        .eq("id", editingItem.item.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("تم تحديث بند عرض السعر");
      qc.invalidateQueries({ queryKey: ["supplier_quote_items_project"] });
      qc.invalidateQueries({ queryKey: ["supplier_quote_items_dialog"] });
      setEditingItem(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const { data: attachedDocs = [], isLoading: loadingAttachedDocs } = useQuery({
    queryKey: ["supplier_quote_docs", attachmentsQuote?.id],
    enabled: !!attachmentsQuote,
    queryFn: async () => {
      if (!attachmentsQuote) return [];
      const { data, error } = await estimationClient
        .from("supplier_quote_documents")
        .select("id, original_file_name, mime_type, object_key, file_sha256, file_role, upload_status, created_at")
        .eq("quote_id", attachmentsQuote.id)
        .order("created_at", { ascending: false });
      if (error) return [];
      return (data as Array<{
        id: string;
        original_file_name: string;
        mime_type: string | null;
        object_key: string;
        file_sha256: string;
        file_role: string;
        upload_status: string;
        created_at: string;
      }>) ?? [];
    },
  });

  async function handleBatchAttachBySha256(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setBatchUploading(true);
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const uid = userRes.user?.id;
      if (!uid) throw new Error("يرجى تسجيل الدخول لرفع المرفقات.");
      const ctx = await resolveActiveWorkspaceContext();
      const shaMap = new Map<string, SupplierQuote>();
      for (const q of quotes) {
        if (q.source_sha256) shaMap.set(q.source_sha256.trim().toUpperCase(), q);
      }
      let attached = 0;
      let unmatched = 0;
      const failed: string[] = [];
      for (const file of Array.from(fileList)) {
        try {
          const buf = await file.arrayBuffer();
          const hash = (await computeSha256Hex(new Uint8Array(buf))).toUpperCase();
          const match = shaMap.get(hash);
          if (!match) {
            unmatched += 1;
            continue;
          }
          await uploadAndRegisterQuoteDocument({
            workspaceId: propWorkspaceId || match.workspace_id || ctx.workspaceId,
            projectId: match.project_id || projectId,
            quoteId: match.id,
            userId: uid,
            file,
            fileRole: file.type.startsWith("image/") ? "supporting_evidence" : "primary_quote",
          });
          attached += 1;
        } catch (err) {
          failed.push(`${file.name}: ${err instanceof Error ? err.message : "خطأ"}`);
        }
      }
      if (attached > 0) {
        toast.success(`تم إرفاق ${attached} ملف مطابق تلقائيًا ببصمة SHA-256${unmatched > 0 ? ` (${unmatched} غير مطابق)` : ""}`);
        qc.invalidateQueries({ queryKey: ["supplier_quote_docs"] });
      } else {
        toast.info(`لم يتطابق أي ملف من ${fileList.length} مع بصمات SHA-256 المسجّلة.`);
      }
      if (failed.length > 0) {
        toast.error(`تعذر رفع ${failed.length} ملف: ${failed[0]}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر الربط التلقائي للمرفقات");
    } finally {
      setBatchUploading(false);
    }
  }

  async function handleDownloadAttachedDoc(doc: {
    object_key: string;
    original_file_name: string;
    mime_type: string | null;
  }) {
    const mime = doc.mime_type || "application/octet-stream";
    try {
      let url = "";
      let revoke = false;
      if (doc.object_key.startsWith("local://")) {
        const local = readLocalArtifactBytes(doc.object_key);
        if (!local) {
          toast.error("الملف المحلي غير متوفر في هذه الجلسة.");
          return;
        }
        const copy = new Uint8Array(local.bytes.byteLength);
        copy.set(local.bytes);
        url = URL.createObjectURL(new Blob([copy], { type: mime }));
        revoke = true;
      } else {
        const { data, error } = await supabase.storage
          .from("tender-documents")
          .createSignedUrl(doc.object_key, 300, { download: doc.original_file_name });
        if (error || !data?.signedUrl) {
          toast.error(error?.message || "تعذر إنشاء رابط تحميل للمرفق.");
          return;
        }
        url = data.signedUrl;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.original_file_name;
      a.target = "_blank";
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (revoke) {
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر تحميل المرفق");
    }
  }

  async function handlePreviewAttachedDoc(doc: {
    object_key: string;
    original_file_name: string;
    mime_type: string | null;
  }) {
    const mime = doc.mime_type || "application/octet-stream";
    try {
      if (doc.object_key.startsWith("local://")) {
        const local = readLocalArtifactBytes(doc.object_key);
        if (!local) {
          toast.error("الملف المحلي غير متوفر في هذه الجلسة.");
          return;
        }
        const copy = new Uint8Array(local.bytes.byteLength);
        copy.set(local.bytes);
        const blob = new Blob([copy], { type: mime });
        const url = URL.createObjectURL(blob);
        setPreviewDoc({ url, name: doc.original_file_name, mime });
        return;
      }
      const { data, error } = await supabase.storage
        .from("tender-documents")
        .createSignedUrl(doc.object_key, 300);
      if (error || !data?.signedUrl) {
        toast.error(error?.message || "تعذر إنشاء رابط معاينة للمرفق.");
        return;
      }
      setPreviewDoc({ url: data.signedUrl, name: doc.original_file_name, mime });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر فتح المرفق");
    }
  }

  async function handleUploadDocToExistingQuote(file: File | null) {
    if (!file || !attachmentsQuote) return;
    setUploadingAttachment(true);
    try {
      const ctx = await resolveActiveWorkspaceContext();
      const wsId = propWorkspaceId || attachmentsQuote.workspace_id || ctx.workspaceId;
      const projId = attachmentsQuote.project_id || projectId;
      const { data: userRes } = await supabase.auth.getUser();
      const uid = userRes.user?.id;
      if (!uid) {
        throw new Error("يرجى تسجيل الدخول لرفع المرفقات.");
      }
      await uploadAndRegisterQuoteDocument({
        workspaceId: wsId,
        projectId: projId,
        quoteId: attachmentsQuote.id,
        userId: uid,
        file,
        fileRole: file.type.startsWith("image/") ? "supporting_evidence" : "primary_quote",
      });
      toast.success(`تم إرفاق الملف: ${file.name}`);
      qc.invalidateQueries({ queryKey: ["supplier_quote_docs", attachmentsQuote.id] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر رفع المرفق");
    } finally {
      setUploadingAttachment(false);
    }
  }

  const deleteQuoteMut = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await estimationClient.from("supplier_quotes").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["supplier_quotes_project"] });
      toast.success("تم حذف عرض المورد");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const { data: linkedPaForRevision = [] } = useQuery({
    queryKey: ["linked_pa_revision", reviseTarget?.item.id],
    enabled: !!reviseTarget,
    queryFn: async () => {
      if (!reviseTarget) return [];
      const { data, error } = await estimationClient
        .from("price_analysis_items")
        .select("*")
        .eq("quote_item_id", reviseTarget.item.id);
      if (error) return [];
      return data ?? [];
    },
  });

  const revisedUnitPrice = useMemo(() => {
    if (!reviseTarget) return 0;
    const pack = reviseTarget.item.pack_size > 0 ? reviseTarget.item.pack_size : 1;
    return revisedPackPrice / pack;
  }, [reviseTarget, revisedPackPrice]);

  const revisionImpact = useMemo(
    () =>
      computeQuoteRevisionImpact(
        linkedPaForRevision.map((r) => ({
          id: r.id,
          boq_item_id: r.boq_item_id,
          description_ar: r.description_ar,
          resource_type: r.resource_type,
          quantity: r.quantity,
          waste_pct: r.waste_pct,
          unit_price: r.unit_price,
        })),
        revisedUnitPrice,
      ),
    [linkedPaForRevision, revisedUnitPrice],
  );

  const createRevisionMut = useMutation({
    mutationFn: async () => {
      if (!reviseTarget) return;
      const { quote, item } = reviseTarget;
      const nextVersion = (quote.version_no ?? 1) + 1;

      const { data: newQuote, error: qErr } = await estimationClient
        .from("supplier_quotes")
        .insert({
          workspace_id: quote.workspace_id,
          company_id: (quote as any).company_id ?? effectiveCompanyId ?? null,
          project_id: quote.project_id,
          supplier_name: quote.supplier_name,
          quote_no: quote.quote_no,
          quote_date: new Date().toISOString().slice(0, 10),
          validity_date: quote.validity_date,
          city: quote.city,
          currency: quote.currency,
          status: "quoted",
          vat_included: quote.vat_included,
          transport_included: quote.transport_included,
          delivery_terms: quote.delivery_terms,
          version_no: nextVersion,
          created_by: quote.created_by,
        })
        .select()
        .single();
      if (qErr) throw qErr;

      const { data: newItem, error: itErr } = await estimationClient
        .from("supplier_quote_items")
        .insert({
          quote_id: newQuote.id,
          resource_id: item.resource_id,
          specification: item.specification,
          pricing_unit: item.pricing_unit,
          pack_size: item.pack_size,
          pack_price: revisedPackPrice,
          unit_price: revisedUnitPrice,
          waste_pct: item.waste_pct,
          scope_tag: item.scope_tag,
          min_order_charge: item.min_order_charge,
          shift_hours: item.shift_hours,
          terms: item.terms,
        })
        .select()
        .single();
      if (itErr) throw itErr;

      // Update active draft price_analysis_items ONLY when user opts in; historical tender_submissions stay immutable
      if (applyToDraftPa && linkedPaForRevision.length > 0) {
        const affectedBoqIds = new Set<string>();
        for (const paRow of linkedPaForRevision) {
          affectedBoqIds.add(paRow.boq_item_id);
          await estimationClient
            .from("price_analysis_items")
            .update({
              supplier_quote_id: newQuote.id,
              quote_item_id: newItem.id,
              quote_id: newQuote.id,
              quote_version: nextVersion,
              unit_price: Number(revisedUnitPrice.toFixed(2)),
              copied_unit_price: revisedUnitPrice,
            })
            .eq("id", paRow.id);
        }
        for (const boqId of affectedBoqIds) {
          await syncBoqItemBreakdownFromPa(boqId);
        }
      }
    },
    onSuccess: () => {
      toast.success("تم إصدار نسخة العرض المنقحة ومعاينة/تحديث المسودة بنجاح (الإصدارات المقدمة السابقة محفوظة دون تغيير)");
      qc.invalidateQueries({ queryKey: ["supplier_quotes_project"] });
      qc.invalidateQueries({ queryKey: ["supplier_quote_items_project"] });
      qc.invalidateQueries({ queryKey: ["pa_items"] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", projectId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
      setReviseTarget(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className={showRegister ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-4" : "flex"}>
        {showRegister && <div>
          <h2 className="text-sm font-bold flex items-center gap-2">
            <FileText className="h-4 w-4 text-primary" />
            سجل عروض الموردين الموثّقة (Supplier Quotes & Line Provenance)
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            إدارة عروض الموردين بتواريخ الصلاحية والمدينة وشروط النقل والحد الأدنى للطلب/الوردية — متاحة مباشرة للاستدعاء في تحليل الأسعار.
          </p>
        </div>}

        <Dialog open={newQuoteOpen} onOpenChange={setNewQuoteOpen}>
          <DialogTrigger asChild>
            <Button size="sm" className="gap-1.5 text-xs">
              <Plus className="h-3.5 w-3.5" />
              {attachmentLabel}
            </Button>
          </DialogTrigger>
          <DialogContent dir="rtl" className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>تسجيل عرض سعر مورد / مقاول</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 text-xs py-2">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label>اسم المورد / المحطة / المقاول</Label>
                  <Input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder="مثلاً: شركة الخرسانة الجاهزة المتحدة" className="mt-1 h-8 text-xs" />
                </div>
                <div>
                  <Label>رقم العرض المرجعي</Label>
                  <Input value={quoteNo} onChange={(e) => setQuoteNo(e.target.value)} placeholder="SQ-2026-001" className="mt-1 h-8 text-xs" />
                </div>
                <div>
                  <Label>المدينة</Label>
                  <Input value={city} onChange={(e) => setCity(e.target.value)} className="mt-1 h-8 text-xs" />
                </div>
                <div>
                  <Label>حالة العرض</Label>
                  <Select value={status} onValueChange={(v) => setStatus(v as QuoteStatus)}>
                    <SelectTrigger className="mt-1 h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="quoted">عرض مورد معتمد (Quoted)</SelectItem>
                      <SelectItem value="reference">مرجعي استرشادي (Reference)</SelectItem>
                      <SelectItem value="expired">منتهي الصلاحية (Expired)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>تاريخ العرض</Label>
                  <Input type="date" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} className="mt-1 h-8 text-xs" />
                </div>
                <div>
                  <Label>صالح حتى تاريخ</Label>
                  <Input type="date" value={validityDate} onChange={(e) => setValidityDate(e.target.value)} className="mt-1 h-8 text-xs" />
                </div>
              </div>
              <div>
                <Label>نوع الأعمال / عنوان الصنف</Label>
                <Input
                  value={workType}
                  onChange={(e) => setWorkType(e.target.value)}
                  list="supplier-quote-work-type-options"
                  placeholder="مثلاً: قواطع وأبواب فينوليك HPL، أعمال معدنية، تركيب أرضيات تيرازو"
                  className="mt-1 h-8 text-xs"
                />
                <datalist id="supplier-quote-work-type-options">
                  <option value="قواطع وأبواب فينوليك HPL" />
                  <option value="أعمال معدنية" />
                  <option value="أعمال تركيب أرضيات تيرازو" />
                  <option value="أعمال توريد وتركيب" />
                </datalist>
              </div>
              <div>
                <Label>شروط التوريد والتسليم</Label>
                <Input value={deliveryTerms} onChange={(e) => setDeliveryTerms(e.target.value)} className="mt-1 h-8 text-xs" />
              </div>
              <div>
                <label className="mb-2 flex items-center gap-2">
                  <input type="checkbox" checked={importLines} disabled={extractingDraft || translatingDraft || createQuoteMut.isPending}
                    onChange={(e) => { setImportLines(e.target.checked); void handleSelectQuoteFile(null); }} />
                  استخراج بنود من الملف (ألغِ الاختيار لإرفاق المستند فقط)
                </label>
                <Label htmlFor="supplier-quote-file">{attachmentLabel}</Label>
                <FileDropZone
                  key={String(importLines)}
                  disabled={extractingDraft || translatingDraft || createQuoteMut.isPending}
                  accept=".pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg"
                  label="اسحب عرض المورد هنا أو انقر للاختيار"
                  hint="PDF, XLSX, XLS, CSV, TXT, PNG, JPG"
                  onFilesSelected={(files) => void handleSelectQuoteFile(files[0] ?? null)}
                  className="mt-1"
                />
                {extractingDraft && (
                  <p className="mt-1 text-[11px] text-primary">
                    {ocrProgressMessage || "جاري استخراج بنود العرض وبصمة SHA-256..."}
                  </p>
                )}
                {extractedDraft && (
                  <div className="mt-2 rounded-md border border-border/60 bg-muted/20 p-2 text-[11px] space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        المسودة المستخرجة ({extractedDraft.lines.length} سطر) ·{" "}
                        <span className="font-mono text-[10px]">SHA-256: {extractedDraft.sha256.slice(0, 12)}</span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        {typeof extractedDraft.ocrConfidence === "number" && (
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${
                              extractedDraft.ocrConfidence >= 80
                                ? "border-emerald-500/40 text-emerald-600"
                                : "border-amber-500/40 text-amber-600"
                            }`}
                          >
                            دقة OCR: {extractedDraft.ocrConfidence}%
                          </Badge>
                        )}
                        <Badge variant="outline" className="text-[10px]">
                          الضريبة: {extractedDraft.taxBasis === "included" ? "شاملة" : extractedDraft.taxBasis === "excluded" ? "غير شاملة" : "غير محددة"}
                        </Badge>
                        {extractedDraft.lines.length > 0 && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[10px]"
                            onClick={() => void handleTranslateDraft("ar")}
                            disabled={translatingDraft}
                          >
                            {translatingDraft ? "جاري الترجمة…" : "ترجمة فنية (AR)"}
                          </Button>
                        )}
                      </div>
                    </div>
                    {extractedDraft.warnings.map((w, i) => (
                      <p key={i} className="text-amber-600">{w}</p>
                    ))}
                    {extractedDraft.lines.length > 0 && (
                      <div className="max-h-36 overflow-y-auto space-y-1 pt-1">
                        {extractedDraft.lines.map((l) => (
                          <div
                            key={l.id}
                            className={`flex items-center justify-between gap-2 rounded px-2 py-1 ${
                              l.needsReview ? "bg-amber-500/10 border border-amber-500/30" : "bg-background/60"
                            }`}
                            title={l.reviewReason ?? l.evidence.rawText}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium">
                                {l.description} ({l.unit})
                              </div>
                              {draftTranslations[l.id] && (
                                <div
                                  className={`text-[10px] truncate ${
                                    draftTranslations[l.id]!.verificationStatus === "numeric_mismatch"
                                      ? "text-destructive"
                                      : "text-emerald-600"
                                  }`}
                                >
                                  {draftTranslations[l.id]!.translatedText}
                                  {draftTranslations[l.id]!.verificationStatus === "numeric_mismatch"
                                    ? ` · ⚠️ ${draftTranslations[l.id]!.mismatchDetails[0] ?? "اختلاف أرقام"}`
                                    : " · ✓ أرقام متطابقة"}
                                </div>
                              )}
                              {l.reviewReason && (
                                <div className="text-[10px] text-amber-600 truncate">{l.reviewReason}</div>
                              )}
                            </div>
                            <span className="shrink-0 font-mono">
                              {l.effectiveComparisonRate ?? l.rawUnitPrice ?? "—"} ر.س
                              {l.evidence.cellRef ? ` [${l.evidence.cellRef}]` : l.evidence.pageNumber ? ` [ص${l.evidence.pageNumber}]` : ""}
                            </span>
                            <select
                              aria-label="نوع المورد"
                              value={lineResourceTypes[l.id] ?? inferResourceTypeFromText(l.description)}
                              onChange={(e) =>
                                setLineResourceTypes((prev) => ({ ...prev, [l.id]: e.target.value as ResourceType }))
                              }
                              className="h-6 rounded border border-border/70 bg-background px-1 text-[10px]"
                            >
                              <option value="material">مادة</option>
                              <option value="equipment">معدة</option>
                              <option value="labor">عمالة</option>
                              <option value="subcontractor">مقاول باطن</option>
                              <option value="quality_control">ضبط جودة</option>
                            </select>
                            <select
                              aria-label="قرار السطر"
                              value={lineDecisions[l.id] ?? "suggested"}
                              onChange={(e) =>
                                setLineDecisions((prev) => ({
                                  ...prev,
                                  [l.id]: e.target.value as TriageLineDecision,
                                }))
                              }
                              className={`h-6 rounded px-1.5 text-[10px] border ${
                                lineDecisions[l.id] === "approved"
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600"
                                  : lineDecisions[l.id] === "needs_review"
                                    ? "border-amber-500/40 bg-amber-500/10 text-amber-600"
                                    : "border-border text-muted-foreground"
                              }`}
                            >
                              <option value="approved">معتمد</option>
                              <option value="suggested">مقترح</option>
                              <option value="needs_review">يحتاج مراجعة</option>
                              <option value="excluded">مستبعد</option>
                            </select>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-4 pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={transportIncluded} onChange={(e) => setTransportIncluded(e.target.checked)} />
                  <span>يشمل النقل والتوصيل للموقع</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={vatIncluded} onChange={(e) => setVatIncluded(e.target.checked)} />
                  <span>السعر شامل الضريبة VAT 15%</span>
                </label>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setNewQuoteOpen(false)}>إلغاء</Button>
              <Button size="sm" onClick={() => createQuoteMut.mutate()} disabled={createQuoteMut.isPending || extractingDraft || translatingDraft}>
                {createQuoteMut.isPending
                  ? "جاري الحفظ…"
                  : extractedDraft && importLines
                    ? extractedDraft.lines.filter((l) => l.rawUnitPrice !== null && lineDecisions[l.id] === "approved").length > 0
                      ? `اعتماد وإضافة ${extractedDraft.lines.filter((l) => l.rawUnitPrice !== null && lineDecisions[l.id] === "approved").length} أصناف`
                      : "حفظ العرض للأرشفة (0 أصناف)"
                    : "حفظ العرض"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {showRegister && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground me-1">نطاق العرض:</span>
            <Button
              type="button"
              size="sm"
              variant={viewScope === "all" ? "default" : "outline"}
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setViewScope("all")}
            >
              كل الشركات والمشاريع ({quotes.length && viewScope === "all" ? `${quotes.length} عروض` : "قاعدة البيانات"})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewScope === "project" ? "default" : "outline"}
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setViewScope("project")}
            >
              المشروع الحالي فقط
            </Button>
            {viewScope === "all" && (
              <div className="flex items-center gap-0.5 rounded border border-border bg-background p-0.5 ms-1">
                <Button
                  type="button"
                  size="sm"
                  variant={displayMode === "table" ? "default" : "ghost"}
                  className="h-6 px-2 text-[11px] gap-1"
                  onClick={() => setDisplayMode("table")}
                >
                  <LayoutList className="h-3 w-3" /> جدول
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={displayMode === "cards" ? "default" : "ghost"}
                  className="h-6 px-2 text-[11px] gap-1"
                  onClick={() => setDisplayMode("cards")}
                >
                  <LayoutGrid className="h-3 w-3" /> بطاقات
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={displayMode === "intelligence" ? "default" : "ghost"}
                  className="h-6 px-2 text-[11px] gap-1"
                  onClick={() => setDisplayMode("intelligence")}
                >
                  <BarChart3 className="h-3 w-3" /> ذكاء الأسعار
                </Button>
              </div>
            )}
            <label className="inline-flex h-7 cursor-pointer items-center gap-1 rounded border border-border bg-background px-2.5 text-[11px] font-medium hover:bg-muted/60">
              <FolderUp className="h-3.5 w-3.5 text-primary" />
              <span>{batchUploading ? "جاري الربط…" : "ربط المرفقات (SHA-256)"}</span>
              <input
                type="file"
                multiple
                accept=".pdf,.xlsx,.xls,.csv,.docx,image/*"
                className="sr-only"
                disabled={batchUploading}
                onChange={(e) => {
                  void handleBatchAttachBySha256(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          {viewScope === "all" && displayMode === "table" && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <span>النتائج: {filteredFlatRows.length} من {flatRows.length} بند</span>

              {/* Row height controls */}
              <div className="flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5">
                <span className="text-[10px]">ارتفاع الصف:</span>
                {[
                  { label: "مضغوط", h: 32 },
                  { label: "عادي", h: 44 },
                  { label: "مريح", h: 64 },
                  { label: "واسع", h: 88 },
                ].map((p) => (
                  <button
                    key={p.h}
                    type="button"
                    onClick={() => updateRowHeight(p.h)}
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      rowHeight === p.h ? "bg-primary text-primary-foreground" : "hover:bg-muted"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Hide / Unhide columns */}
              <Popover>
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" size="sm" className="h-6 gap-1 px-2 text-[11px]">
                    <Columns3 className="h-3 w-3" />
                    <span>الأعمدة{hiddenCols.length > 0 ? ` (${GRID_COLS.length - hiddenCols.length}/${GRID_COLS.length})` : ""}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent dir="rtl" align="end" className="w-56 p-2.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between text-[11px] font-semibold">
                    <span>إظهار / إخفاء الأعمدة</span>
                    {hiddenCols.length > 0 && (
                      <button type="button" onClick={showAllCols} className="text-[10px] text-primary hover:underline">
                        إظهار الكل
                      </button>
                    )}
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-1">
                    {GRID_COLS.map((c) => (
                      <label
                        key={c.key}
                        className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-muted/50 text-[11px]"
                      >
                        <Checkbox
                          checked={isColVisible(c.key)}
                          onCheckedChange={() => toggleColVisibility(c.key)}
                        />
                        <span>{c.label}</span>
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setColWidths({});
                      try {
                        window.localStorage.removeItem("taqdiri_quotes_col_widths_v1");
                      } catch {
                        // ignore
                      }
                    }}
                    className="w-full rounded border border-border py-1 text-[10px] text-muted-foreground hover:bg-muted"
                  >
                    إعادة ضبط عرض الأعمدة
                  </button>
                </PopoverContent>
              </Popover>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => {
                  setColCompanyFilter([]);
                  setColProjectFilter([]);
                  setColSupplierFilter([]);
                  setColQuoteDateFilter([]);
                  setColWorkTypeFilter([]);
                  setColItemTypeFilter([]);
                  setColDescFilter("");
                  setColScopeFilter([]);
                  setColStatusFilter([]);
                }}
              >
                مسح الفلاتر
              </Button>
            </div>
          )}
        </div>
      )}

      {showRegister && (isLoading ? (
        <div className="p-8 text-center text-xs text-muted-foreground">جاري تحميل عروض الموردين…</div>
      ) : quotes.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
          لا توجد عروض موردين مسجلة في هذا النطاق بعد. اضغط «إضافة عرض مورد موثّق» للبدء.
        </div>
      ) : viewScope === "all" && displayMode === "intelligence" ? (
        <SupplierPriceIntelligencePanel
          quotes={quotes}
          quoteItems={quoteItems}
          companyNameById={companyNameById}
          projectNameById={projectNameById}
          searchQuery={searchQuery}
          onOpenAttachments={(q) => {
            setAttachmentsQuote(q);
            setPreviewDoc(null);
          }}
        />
      ) : viewScope === "all" && displayMode === "table" ? (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full table-fixed text-xs">
            <thead className="bg-muted/40 text-[11px] font-semibold">
              <tr>
                {isColVisible("company") && (
                  <th style={colWidthStyle("company", 160)} className="relative p-2 text-start whitespace-nowrap select-none">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">الشركة</span>
                      <ExcelColumnFilter
                        label="الشركة"
                        options={filterOptions.companies}
                        selected={colCompanyFilter}
                        onChange={(next) => {
                          setColCompanyFilter(next);
                          setColProjectFilter([]);
                        }}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("company", 160, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("project") && (
                  <th style={colWidthStyle("project", 185)} className="relative p-2 text-start whitespace-nowrap select-none">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">المشروع</span>
                      <ExcelColumnFilter
                        label="المشروع"
                        options={filterOptions.projects}
                        selected={colProjectFilter}
                        onChange={setColProjectFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("project", 185, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("supplier") && (
                  <th style={colWidthStyle("supplier", 180)} className="relative p-2 text-start whitespace-nowrap select-none">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">المورد / رقم العرض</span>
                      <ExcelColumnFilter
                        label="المورد"
                        options={filterOptions.suppliers}
                        selected={colSupplierFilter}
                        onChange={setColSupplierFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("supplier", 180, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("quoteDate") && (
                  <th style={colWidthStyle("quoteDate", 115)} className="relative p-2 text-center whitespace-nowrap select-none">
                    <div className="flex items-center justify-center gap-1">
                      <span className="truncate">تاريخ العرض</span>
                      <ExcelColumnFilter
                        label="تاريخ العرض"
                        options={filterOptions.quoteDates}
                        selected={colQuoteDateFilter}
                        onChange={setColQuoteDateFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("quoteDate", 115, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("workType") && (
                  <th style={colWidthStyle("workType", 165)} className="relative p-2 text-start whitespace-nowrap select-none">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">نوع الأعمال</span>
                      <ExcelColumnFilter
                        label="نوع الأعمال"
                        options={filterOptions.workTypes}
                        selected={colWorkTypeFilter}
                        onChange={setColWorkTypeFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("workType", 165, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("itemType") && (
                  <th style={colWidthStyle("itemType", 120)} className="relative p-2 text-start whitespace-nowrap select-none">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">نوع الصنف</span>
                      <ExcelColumnFilter
                        label="نوع الصنف"
                        options={filterOptions.itemTypes}
                        selected={colItemTypeFilter}
                        onChange={setColItemTypeFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("itemType", 120, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("description") && (
                  <th style={colWidthStyle("description", 320)} className="relative p-2 text-start select-none">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">المواصفة / الوصف</span>
                      <Input
                        value={colDescFilter}
                        onChange={(e) => setColDescFilter(e.target.value)}
                        placeholder="بحث نصي..."
                        className="h-6 max-w-[140px] text-[10px] font-normal bg-background"
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("description", 320, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("scope") && (
                  <th style={colWidthStyle("scope", 115)} className="relative p-2 text-center whitespace-nowrap select-none">
                    <div className="flex items-center justify-center gap-1">
                      <span className="truncate">النطاق</span>
                      <ExcelColumnFilter
                        label="النطاق"
                        options={filterOptions.scopes}
                        selected={colScopeFilter}
                        onChange={setColScopeFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("scope", 115, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("unit") && (
                  <th style={colWidthStyle("unit", 85)} className="relative p-2 text-center whitespace-nowrap select-none">
                    الوحدة
                    <div
                      onMouseDown={(e) => startColResize("unit", 85, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("unitPrice") && (
                  <th style={colWidthStyle("unitPrice", 110)} className="relative p-2 text-center whitespace-nowrap select-none">
                    سعر الوحدة
                    <div
                      onMouseDown={(e) => startColResize("unitPrice", 110, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                {isColVisible("status") && (
                  <th style={colWidthStyle("status", 125)} className="relative p-2 text-center whitespace-nowrap select-none">
                    <div className="flex items-center justify-center gap-1">
                      <span className="truncate">الحالة</span>
                      <ExcelColumnFilter
                        label="الحالة"
                        options={filterOptions.statuses}
                        selected={colStatusFilter}
                        onChange={setColStatusFilter}
                      />
                    </div>
                    <div
                      onMouseDown={(e) => startColResize("status", 125, e)}
                      className="absolute inset-y-0 end-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                )}
                <th className="w-[104px] p-2 text-center whitespace-nowrap select-none">
                  إجراءات
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredFlatRows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(2, GRID_COLS.length - hiddenCols.length + 1)} className="p-8 text-center text-muted-foreground">
                    لا توجد بنود مطابقة للفلاتر المختارة.
                  </td>
                </tr>
              ) : (
                filteredFlatRows.map(({ it, q, companyName, projectName, itemTypeLabel, scopeLabel }) => (
                  <tr key={it.id} style={{ height: `${rowHeight}px` }} className="hover:bg-muted/20">
                    {isColVisible("company") && (
                      <td className="p-2 truncate font-medium" title={companyName}>{companyName}</td>
                    )}
                    {isColVisible("project") && (
                      <td className="p-2 truncate" title={projectName}>{projectName}</td>
                    )}
                    {isColVisible("supplier") && (
                      <td className="p-2 truncate" title={q.supplier_name}>
                        <div className="truncate font-medium">{q.supplier_name}</div>
                        <div className="truncate text-[10px] font-mono text-muted-foreground">{q.quote_no ?? "—"}</div>
                      </td>
                    )}
                    {isColVisible("quoteDate") && (
                      <td className="p-2 text-center font-mono text-[11px] whitespace-nowrap text-muted-foreground">
                        {q.quote_date ?? "—"}
                      </td>
                    )}
                    {isColVisible("workType") && (
                      <td className="p-2 truncate">
                        {q.work_type ? (
                          <Badge variant="outline" className="max-w-full truncate text-[10px]">{q.work_type}</Badge>
                        ) : "—"}
                      </td>
                    )}
                    {isColVisible("itemType") && (
                      <td className="p-2 whitespace-nowrap">
                        <Badge variant="secondary" className="text-[10px] whitespace-nowrap font-medium">{itemTypeLabel}</Badge>
                      </td>
                    )}
                    {isColVisible("description") && (
                      <td className="p-2 font-medium align-middle" title={it.specification}>{it.specification}</td>
                    )}
                    {isColVisible("scope") && (
                      <td className="p-2 text-center whitespace-nowrap">
                        <Badge variant="outline" className="text-[10px] whitespace-nowrap">{scopeLabel}</Badge>
                      </td>
                    )}
                    {isColVisible("unit") && (
                      <td className="p-2 text-center whitespace-nowrap">{it.pack_size} {it.pricing_unit}</td>
                    )}
                    {isColVisible("unitPrice") && (
                      <td className="p-2 text-center font-bold text-primary whitespace-nowrap">{fmtSAR(it.unit_price)}</td>
                    )}
                    {isColVisible("status") && (
                      <td className="p-2 text-center whitespace-nowrap">
                        <Select
                          value={q.status}
                          onValueChange={(v) => updateQuoteStatusMut.mutate({ id: q.id, nextStatus: v as QuoteStatus })}
                        >
                          <SelectTrigger
                            className={`h-6 w-[108px] text-[10px] mx-auto ${
                              q.status === "quoted"
                                ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                                : q.status === "reference"
                                  ? "border-amber-500/40 text-amber-700 dark:text-amber-300"
                                  : "border-destructive/50 text-destructive"
                            }`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="quoted">عرض معتمد</SelectItem>
                            <SelectItem value="reference">مرجعي</SelectItem>
                            <SelectItem value="expired">منتهي</SelectItem>
                          </SelectContent>
                        </Select>
                      </td>
                    )}
                    <td className="p-2 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-0.5">
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-primary"
                          title="المرفقات والصور"
                          onClick={() => {
                            setAttachmentsQuote(q);
                            setPreviewDoc(null);
                          }}
                        >
                          <Paperclip className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-primary"
                          title="تعديل البند"
                          onClick={() => openEditItemModal(q, it)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-primary"
                          title="تعديل بيانات العرض"
                          onClick={() => openEditQuoteModal(q)}
                        >
                          <FileText className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-3">
          {(() => {
            const workTypes = Array.from(
              new Set(quotes.map((q) => (q.work_type ?? "").trim()).filter(Boolean)),
            );
            if (workTypes.length === 0) return null;
            return (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-muted-foreground me-1">نوع الأعمال:</span>
                <Button
                  type="button"
                  size="sm"
                  variant={workTypeFilter === "all" ? "default" : "outline"}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setWorkTypeFilter("all")}
                >
                  الكل ({quotes.length})
                </Button>
                {workTypes.map((wt) => (
                  <Button
                    key={wt}
                    type="button"
                    size="sm"
                    variant={workTypeFilter === wt ? "default" : "outline"}
                    className="h-6 px-2 text-[11px]"
                    onClick={() => setWorkTypeFilter(wt)}
                  >
                    {wt} ({quotes.filter((q) => (q.work_type ?? "").trim() === wt).length})
                  </Button>
                ))}
              </div>
            );
          })()}
          {quotes
            .filter((q) => workTypeFilter === "all" || (q.work_type ?? "").trim() === workTypeFilter)
            .filter((q) => {
              const gNeedle = normalizeSearchText(searchQuery);
              if (!gNeedle) return true;
              const itemsText = quoteItems
                .filter((it) => it.quote_id === q.id)
                .map((it) => it.specification)
                .join(" ");
              const comp = q.company_id ? (companyNameById.get(q.company_id) ?? "") : "";
              const proj = q.project_id ? (projectNameById.get(q.project_id) ?? "") : "";
              return normalizeSearchText(
                `${q.supplier_name} ${q.quote_no ?? ""} ${q.work_type ?? ""} ${q.city ?? ""} ${comp} ${proj} ${itemsText}`,
              ).includes(gNeedle);
            })
            .map((q) => {
            const items = quoteItems.filter((it) => it.quote_id === q.id);
            return (
              <Card key={q.id} className="border-border">
                <CardHeader className="p-4 pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-bold flex flex-wrap items-center gap-2">
                      <span>{q.supplier_name}</span>
                      {q.work_type && (
                        <Badge variant="secondary" className="text-[10px] font-medium">
                          {q.work_type}
                        </Badge>
                      )}
                      <Badge variant="outline" className="font-mono text-[10px]">{q.quote_no ?? "—"} · v{q.version_no}</Badge>
                      {q.status === "quoted" && (
                        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 text-[10px] gap-1">
                          <CheckCircle2 className="h-3 w-3" /> عرض معتمد
                        </Badge>
                      )}
                      {q.status === "reference" && (
                        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[10px] gap-1">
                          <AlertTriangle className="h-3 w-3" /> مرجعي
                        </Badge>
                      )}
                      {q.status === "expired" && (
                        <Badge variant="destructive" className="text-[10px] gap-1">
                          <Clock className="h-3 w-3" /> منتهي الصلاحية
                        </Badge>
                      )}
                    </CardTitle>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      المدينة: {q.city ?? "—"} · التاريخ: {q.quote_date ?? "—"} · الصلاحية: {q.validity_date ?? "مفتوحة"} ·{" "}
                      {q.transport_included ? "شامل النقل" : "غير شامل النقل"} · {q.vat_included ? "شامل الضريبة" : "غير شامل الضريبة"}
                      {(() => {
                        const att = inspectLegacyQuoteAttachment(q.delivery_terms, q.id);
                        return att.status !== "no_attachment" ? ` · ${att.statusLabelAr}` : "";
                      })()}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Select
                      value={q.status}
                      onValueChange={(v) => updateQuoteStatusMut.mutate({ id: q.id, nextStatus: v as QuoteStatus })}
                    >
                      <SelectTrigger className="h-7 w-[125px] text-[11px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="quoted">عرض معتمد</SelectItem>
                        <SelectItem value="reference">مرجعي</SelectItem>
                        <SelectItem value="expired">منتهي</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] gap-1"
                      onClick={() => {
                        setAttachmentsQuote(q);
                        setPreviewDoc(null);
                      }}
                    >
                      <Paperclip className="h-3 w-3" /> المرفقات
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] gap-1"
                      onClick={() => openEditQuoteModal(q)}
                    >
                      <Pencil className="h-3 w-3" /> تعديل
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-[11px] gap-1" onClick={() => setAddItemForQuoteId(q.id)}>
                      <Plus className="h-3 w-3" /> سطر عرض
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      onClick={() => deleteQuoteMut.mutate(q.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </CardHeader>

                <CardContent className="p-4 pt-2">
                  {items.length === 0 ? (
                    <div className="text-[11px] text-muted-foreground border rounded p-3 text-center">
                      لا توجد بنود داخل هذا العرض بعد — أضف سطراً لربطه بالتحليل والكميات.
                    </div>
                  ) : (
                    <table className="w-full text-xs border rounded">
                      <thead className="bg-muted/30 text-[11px]">
                        <tr>
                          <th className="p-2 text-start">نوع الصنف</th>
                          <th className="p-2 text-start">المواصفة</th>
                          <th className="p-2 text-center">النطاق</th>
                          <th className="p-2 text-center">الوحدة / العبوة</th>
                          <th className="p-2 text-center">سعر الوحدة</th>
                          <th className="p-2 text-center">الهالك %</th>
                          <th className="p-2 text-center">حد أدنى / وردية</th>
                          <th className="p-2 text-center">مراجعة السعر</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {items.map((it) => (
                          <tr key={it.id}>
                            <td className="p-2 whitespace-nowrap">
                              <Badge variant="secondary" className="text-[10px] font-medium">
                                {getShortItemTypeLabel({
                                  text: it.specification,
                                  workType: q.work_type,
                                  resourceType: it.resource_type,
                                })}
                              </Badge>
                            </td>
                            <td className="p-2 font-medium">{it.specification}</td>
                            <td className="p-2 text-center whitespace-nowrap">
                              <Badge variant="outline" className="text-[10px] whitespace-nowrap">
                                {it.delivery_scope === "supply_and_install"
                                  ? "توريد وتركيب"
                                  : it.delivery_scope === "install_only"
                                    ? "تركيب فقط"
                                    : it.scope_tag === "subcontract_package"
                                      ? "حزمة مقاول باطن"
                                      : it.delivery_scope === "supply_only"
                                        ? "توريد فقط"
                                        : (SCOPE_LABELS_AR[(it.scope_tag as AssemblyScopeTag) ?? "general"] ?? it.scope_tag ?? "عام")}
                              </Badge>
                            </td>
                            <td className="p-2 text-center whitespace-nowrap">{it.pack_size} {it.pricing_unit}</td>
                            <td className="p-2 text-center font-bold text-primary whitespace-nowrap">{fmtSAR(it.unit_price)}</td>
                            <td className="p-2 text-center">{it.waste_pct}%</td>
                            <td className="p-2 text-center text-muted-foreground">
                              {it.min_order_charge > 0 ? `${fmtSAR(it.min_order_charge)}` : "—"} / {it.shift_hours} س
                            </td>
                            <td className="p-2 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6 text-muted-foreground hover:text-primary"
                                  title="تعديل البند"
                                  onClick={() => openEditItemModal(q, it)}
                                >
                                  <Pencil className="h-3 w-3" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 text-[10px] gap-1 text-primary"
                                  onClick={() => {
                                    setReviseTarget({ quote: q, item: it });
                                    setRevisedPackPrice(Number(it.pack_price) > 0 ? Number(it.pack_price) : Number(it.unit_price));
                                  }}
                                >
                                  <GitCompare className="h-3 w-3" />
                                  مراجعة وأثر
                                </Button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      ))}

      {/* Add Quote Line Item Modal */}
      <Dialog open={!!addItemForQuoteId} onOpenChange={(o) => { if (!o) setAddItemForQuoteId(null); }}>
        <DialogContent dir="rtl" className="max-w-lg">
          <DialogHeader>
            <DialogTitle>إضافة سطر عرض سعر مورد</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs py-2">
            <div>
              <Label>وصف ومواصفة السطر</Label>
              <Input value={spec} onChange={(e) => setSpec(e.target.value)} placeholder="مثلاً: خرسانة جاهزة C40 SRC محطة شمال الرياض" className="mt-1 h-8 text-xs" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>النطاق الهندسي (Scope Tag)</Label>
                <Select value={scopeTag} onValueChange={(v) => setScopeTag(v as AssemblyScopeTag)}>
                  <SelectTrigger className="mt-1 h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(SCOPE_LABELS_AR).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>ربط بمورد في القاموس (اختياري)</Label>
                <Select value={linkedResourceId} onValueChange={setLinkedResourceId}>
                  <SelectTrigger className="mt-1 h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">بدون ربط مباشر</SelectItem>
                    {resources.map((r) => (
                      <SelectItem key={r.id} value={r.id}>{r.name_ar} ({r.unit})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>وحدة التسعير</Label>
                <Input value={pricingUnit} onChange={(e) => setPricingUnit(e.target.value)} className="mt-1 h-8 text-xs" />
              </div>
              <div>
                <Label>حجم العبوة</Label>
                <Input type="number" step="0.01" value={packSize} onChange={(e) => setPackSize(Number(e.target.value) || 1)} className="mt-1 h-8 text-xs" />
              </div>
              <div>
                <Label>سعر العبوة / الوحدة (ر.س)</Label>
                <Input type="number" step="0.01" value={packPrice} onChange={(e) => setPackPrice(Number(e.target.value) || 0)} className="mt-1 h-8 text-xs" />
              </div>
              <div>
                <Label>الهالك %</Label>
                <Input type="number" step="0.5" value={wastePct} onChange={(e) => setWastePct(Number(e.target.value) || 0)} className="mt-1 h-8 text-xs" />
              </div>
              <div>
                <Label>حد أدنى للطلب/المضخة (ر.س)</Label>
                <Input type="number" step="50" value={minOrderCharge} onChange={(e) => setMinOrderCharge(Number(e.target.value) || 0)} className="mt-1 h-8 text-xs" />
              </div>
              <div>
                <Label>ساعات الوردية</Label>
                <Input type="number" step="1" value={shiftHours} onChange={(e) => setShiftHours(Number(e.target.value) || 8)} className="mt-1 h-8 text-xs" />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setAddItemForQuoteId(null)}>إلغاء</Button>
            <Button size="sm" onClick={() => addItemMut.mutate()} disabled={addItemMut.isPending}>
              {addItemMut.isPending ? "جاري الإضافة…" : "إضافة السطر"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quote Revision & Delta Impact Preview Modal (§6 / §2 Plan) */}
      <Dialog open={!!reviseTarget} onOpenChange={(o) => { if (!o) setReviseTarget(null); }}>
        <DialogContent dir="rtl" className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <GitCompare className="h-4 w-4 text-primary" />
              إصدار مراجعة جديدة لعرض المورد ومعاينة الأثر على المسودة
            </DialogTitle>
          </DialogHeader>
          {reviseTarget && (
            <div className="space-y-3 text-xs py-2">
              <div className="rounded border bg-muted/30 p-3 space-y-1">
                <div className="font-bold">{reviseTarget.item.specification}</div>
                <div className="text-muted-foreground">
                  العرض الحالي: {reviseTarget.quote.supplier_name} (v{reviseTarget.quote.version_no}) · السعر الحالي للوحدة:{" "}
                  <strong>{fmtSAR(reviseTarget.item.unit_price)}</strong>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>سعر العبوة / الوحدة الجديد (ر.س)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={revisedPackPrice}
                    onChange={(e) => setRevisedPackPrice(Number(e.target.value) || 0)}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div className="rounded border p-2 bg-primary/5 flex flex-col justify-center">
                  <span className="text-[10px] text-muted-foreground">سعر الوحدة الجديد المحسوب</span>
                  <strong className="font-mono text-sm text-primary">{fmtSAR(revisedUnitPrice)}</strong>
                </div>
              </div>

              <div className="rounded border p-3 space-y-2">
                <div className="flex items-center justify-between font-semibold">
                  <span>الأسطر المتأثرة في مسودة المشروع: {revisionImpact.affectedLinesCount}</span>
                  <span className={revisionImpact.totalDirectUnitDelta >= 0 ? "text-amber-600" : "text-emerald-600"}>
                    فرق التكلفة المباشرة: {revisionImpact.totalDirectUnitDelta >= 0 ? "+" : ""}
                    {fmtSAR(revisionImpact.totalDirectUnitDelta)}
                  </span>
                </div>
                {revisionImpact.lines.length > 0 && (
                  <div className="max-h-36 overflow-y-auto divide-y text-[11px]">
                    {revisionImpact.lines.map((ln) => (
                      <div key={ln.paItemId} className="py-1 flex items-center justify-between gap-2">
                        <span className="truncate">{ln.description_ar}</span>
                        <span className="font-mono shrink-0">
                          {fmtSAR(ln.oldUnitPrice)} ← <strong>{fmtSAR(ln.newUnitPrice)}</strong> (Δ{" "}
                          {ln.lineDirectDelta >= 0 ? "+" : ""}
                          {ln.lineDirectDelta.toFixed(2)})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <label className="flex items-center gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyToDraftPa}
                    onChange={(e) => setApplyToDraftPa(e.target.checked)}
                  />
                  <span>اعتماد وتطبيق السعر الجديد على المسودة النشطة فقط (الإصدارات المقدمة تبقى ثابتة)</span>
                </label>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setReviseTarget(null)}>إلغاء</Button>
            <Button size="sm" disabled={createRevisionMut.isPending} onClick={() => createRevisionMut.mutate()}>
              {createRevisionMut.isPending ? "جاري الإصدار…" : "إصدار النسخة الجديدة"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Existing Quote Header Modal */}
      <Dialog open={!!editingQuote} onOpenChange={(o) => { if (!o) setEditingQuote(null); }}>
        <DialogContent dir="rtl" className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Pencil className="h-4 w-4 text-primary" />
              تعديل بيانات عرض السعر
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 text-xs py-2">
            <div className="col-span-2">
              <Label>اسم المورد</Label>
              <Input value={editSupplierName} onChange={(e) => setEditSupplierName(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>رقم العرض</Label>
              <Input value={editQuoteNo} onChange={(e) => setEditQuoteNo(e.target.value)} className="mt-1 h-8 text-xs font-mono" />
            </div>
            <div>
              <Label>المدينة</Label>
              <Input value={editCity} onChange={(e) => setEditCity(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div className="col-span-2">
              <Label>نوع الأعمال</Label>
              <Input value={editWorkType} onChange={(e) => setEditWorkType(e.target.value)} className="mt-1 h-8 text-xs" placeholder="مثال: قواطع وأبواب فينوليك HPL" />
            </div>
            <div>
              <Label>تاريخ العرض</Label>
              <Input type="date" value={editQuoteDate} onChange={(e) => setEditQuoteDate(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>تاريخ انتهاء الصلاحية</Label>
              <Input type="date" value={editValidityDate} onChange={(e) => setEditValidityDate(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div className="col-span-2">
              <Label>حالة العرض</Label>
              <Select value={editStatus} onValueChange={(v) => setEditStatus(v as QuoteStatus)}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="quoted">عرض معتمد</SelectItem>
                  <SelectItem value="reference">مرجعي</SelectItem>
                  <SelectItem value="expired">منتهي الصلاحية</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2">
              <Label>الشروط والملاحظات</Label>
              <Input value={editDeliveryTerms} onChange={(e) => setEditDeliveryTerms(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={editTransportIncluded} onCheckedChange={(c) => setEditTransportIncluded(Boolean(c))} />
              <span>شامل النقل</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={editVatIncluded} onCheckedChange={(c) => setEditVatIncluded(Boolean(c))} />
              <span>شامل ضريبة القيمة المضافة</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditingQuote(null)}>إلغاء</Button>
            <Button size="sm" disabled={updateQuoteHeaderMut.isPending} onClick={() => updateQuoteHeaderMut.mutate()}>
              {updateQuoteHeaderMut.isPending ? "جاري الحفظ…" : "حفظ التعديلات"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Existing Quote Item Modal */}
      <Dialog open={!!editingItem} onOpenChange={(o) => { if (!o) setEditingItem(null); }}>
        <DialogContent dir="rtl" className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Pencil className="h-4 w-4 text-primary" />
              تعديل بند عرض السعر
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 text-xs py-2">
            <div className="col-span-2">
              <Label>المواصفة / الوصف</Label>
              <Input value={editItemSpec} onChange={(e) => setEditItemSpec(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>التصنيف / نوع المورد</Label>
              <Select value={editItemResourceType} onValueChange={(v) => setEditItemResourceType(v as ResourceType)}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="material">مواد</SelectItem>
                  <SelectItem value="labor">عمالة</SelectItem>
                  <SelectItem value="equipment">معدات</SelectItem>
                  <SelectItem value="subcontractor">مقاول باطن</SelectItem>
                  <SelectItem value="general_requirements">متطلبات عامة</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>نطاق التوريد والتركيب</Label>
              <Select value={editItemDeliveryScope} onValueChange={(v) => setEditItemDeliveryScope(v as "supply_only" | "install_only" | "supply_and_install")}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="supply_only">توريد فقط</SelectItem>
                  <SelectItem value="install_only">تركيب فقط</SelectItem>
                  <SelectItem value="supply_and_install">توريد وتركيب</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>وحدة القياس</Label>
              <Input value={editItemUnit} onChange={(e) => setEditItemUnit(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>سعر الوحدة (ر.س)</Label>
              <Input type="number" step="0.01" value={editItemPrice} onChange={(e) => setEditItemPrice(Number(e.target.value) || 0)} className="mt-1 h-8 text-xs font-mono" />
            </div>
            <div>
              <Label>وسم النطاق (اختياري)</Label>
              <Input value={editItemScopeTag} onChange={(e) => setEditItemScopeTag(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>الهالك %</Label>
              <Input type="number" step="0.5" value={editItemWaste} onChange={(e) => setEditItemWaste(Number(e.target.value) || 0)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>الحد الأدنى للطلب (ر.س)</Label>
              <Input type="number" step="1" value={editItemMinCharge} onChange={(e) => setEditItemMinCharge(Number(e.target.value) || 0)} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label>ساعات الوردية</Label>
              <Input type="number" step="1" value={editItemShiftHours} onChange={(e) => setEditItemShiftHours(Number(e.target.value) || 8)} className="mt-1 h-8 text-xs" />
            </div>
            <div className="col-span-2">
              <Label>ملاحظات البند</Label>
              <Input value={editItemTerms} onChange={(e) => setEditItemTerms(e.target.value)} className="mt-1 h-8 text-xs" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditingItem(null)}>إلغاء</Button>
            <Button size="sm" disabled={updateQuoteItemMut.isPending} onClick={() => updateQuoteItemMut.mutate()}>
              {updateQuoteItemMut.isPending ? "جاري الحفظ…" : "حفظ البند"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Attachments & Images Viewer / Uploader Modal */}
      <Dialog open={!!attachmentsQuote} onOpenChange={(o) => { if (!o) { setAttachmentsQuote(null); setPreviewDoc(null); } }}>
        <DialogContent dir="rtl" className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Paperclip className="h-4 w-4 text-primary" />
              المرفقات والصور — {attachmentsQuote?.supplier_name}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-xs py-2">
            <div className="rounded-md border border-dashed p-3 bg-muted/20 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold">إرفاق صورة أو PDF أو Excel لهذا العرض</div>
                <div className="text-[11px] text-muted-foreground">
                  يدعم صور PNG / JPG / WEBP وملفات PDF وExcel مع التحقق من البصمة الرقمية SHA-256.
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 rounded-md border bg-primary text-primary-foreground px-3 py-1.5 text-xs font-medium cursor-pointer hover:opacity-90">
                <Upload className="h-3.5 w-3.5" />
                {uploadingAttachment ? "جاري الرفع…" : "اختيار ملف / صورة"}
                <input
                  type="file"
                  accept="image/*,.pdf,.xlsx,.xls,.csv,.docx"
                  className="sr-only"
                  disabled={uploadingAttachment}
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    void handleUploadDocToExistingQuote(f);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>

            {loadingAttachedDocs ? (
              <div className="text-center text-muted-foreground py-4">جاري تحميل المرفقات…</div>
            ) : attachedDocs.length === 0 ? (
              <div className="rounded border p-4 text-center text-muted-foreground">
                لا توجد صور أو ملفات مرفوعة لهذا العرض بعد. يمكنك رفع أصل العرض أو صوره من الزر أعلاه.
                {attachmentsQuote?.source_sha256 && (
                  <div className="mt-2 font-mono text-[10px]">
                    SHA-256 المسجّل: {attachmentsQuote.source_sha256.slice(0, 16)}…
                  </div>
                )}
              </div>
            ) : (
              <div className="divide-y rounded border">
                {attachedDocs.map((doc) => {
                  const isImg = (doc.mime_type || "").startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(doc.original_file_name);
                  return (
                    <div key={doc.id} className="p-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {isImg ? (
                          <ImageIcon className="h-4 w-4 text-primary shrink-0" />
                        ) : (
                          <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium truncate">{doc.original_file_name}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">
                            {doc.file_sha256.slice(0, 12)}… · {doc.upload_status}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-[11px] gap-1"
                          onClick={() => void handlePreviewAttachedDoc(doc)}
                        >
                          <ExternalLink className="h-3 w-3" /> معاينة
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7 text-[11px] gap-1"
                          onClick={() => void handleDownloadAttachedDoc(doc)}
                        >
                          <Download className="h-3 w-3" /> تحميل
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {previewDoc && (
              <div className="rounded border p-2 bg-muted/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium truncate">{previewDoc.name}</span>
                  <a
                    href={previewDoc.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline shrink-0"
                  >
                    <ExternalLink className="h-3 w-3" /> فتح في تبويب جديد
                  </a>
                </div>
                {previewDoc.mime.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(previewDoc.name) ? (
                  <img
                    src={previewDoc.url}
                    alt={previewDoc.name}
                    className="max-h-[420px] w-full object-contain rounded border bg-background"
                  />
                ) : (
                  <iframe
                    src={previewDoc.url}
                    title={previewDoc.name}
                    className="w-full h-[420px] rounded border bg-background"
                  />
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => { setAttachmentsQuote(null); setPreviewDoc(null); }}>إغلاق</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
