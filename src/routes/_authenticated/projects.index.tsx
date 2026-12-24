import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { useRegisterPageActions } from "@/lib/workspace-page-actions";
import { estimationClient } from "@/lib/estimation-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  FolderPlus,
  Plus,
  Search,
  Trash2,
  FileText,
  LayoutGrid,
  Clock,
  Kanban,
  Building2,
  ExternalLink,
  Calendar,
  ArrowRight,
  AlertTriangle,
  Link2,
} from "lucide-react";
import { fmtSAR } from "@/lib/format";
import { toast } from "sonner";
import { build60ItemSampleProject } from "@/lib/sample-project-generator";
import { setActiveProjectId, useActiveCompanyId } from "@/lib/active-project";
import type { Database } from "@/integrations/supabase/types";
import { useLanguage } from "@/lib/i18n";
import type { Client, Tender, TenderStatus } from "@/types/client-tender";
import { TENDER_STATUS_META } from "@/types/client-tender";
import { transitionTenderStatus } from "@/lib/client-tender-service";
import { readWorkspaceViewState, writeWorkspaceViewState } from "@/lib/workspace-view-state";
import {
  createProjectScoped,
  linkExistingClientToCompany,
  linkLegacyProject,
  listAuthorizedCompanies,
  listCompanyClientLinks,
  listOrphanLegacyClients,
  listUnlinkedLegacyProjects,
  resolveActiveWorkspaceContext,
  type CompanyClientLinkRecord,
  type LegacyUnlinkedProject,
} from "@/lib/workspace-company-service";
import { ProjectFormDialog } from "@/components/workspace/project-form-dialog";
import { CompanyFormDialog } from "@/components/workspace/company-form-dialog";
import { NewClientDialog } from "@/components/clients/new-client-dialog";
import {
  clearNewSearchParam,
  subscribeWorkspaceCommand,
} from "@/lib/workspace-nav-commands";

type Project = Database["public"]["Tables"]["projects"]["Row"];
type Status = Database["public"]["Enums"]["project_status"];

const STATUS_META: Record<Status, { label: string; cls: string }> = {
  studying: { label: "قيد الدراسة", cls: "bg-muted/60 text-muted-foreground border-border" },
  submitted_to_medial_man: { label: "مُرسل للوسيط (GM)", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30" },
  submitted_to_client: { label: "مُرسل للعميل", cls: "bg-primary/15 text-primary border-primary/30" },
  waiting_for_reply: { label: "بانتظار الرد", cls: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-300 border-yellow-500/30" },
  inquiries_sent: { label: "استفسارات للعميل", cls: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30" },
  answers_received: { label: "ردود مستلمة - دراسة", cls: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30" },
  on_hold: { label: "مُعلّق", cls: "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30" },
  client_rejected: { label: "رفض العميل", cls: "bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30" },
  construction_ongoing: { label: "تنفيذ جاري", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30" },
  construction_complete: { label: "تنفيذ مكتمل", cls: "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30" },
  finished: { label: "منتهي", cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30" },
  closed: { label: "مغلق", cls: "bg-muted/60 text-muted-foreground border-border" },
};

const projectsSearchSchema = z.object({
  company: z.string().optional(),
  companyId: z.string().optional(),
  clientId: z.string().optional(),
  new: z.union([z.string(), z.number()]).optional(),
  needsLinking: z.union([z.string(), z.number()]).optional(),
});

export const Route = createFileRoute("/_authenticated/projects/")({
  head: () => ({
    meta: [
      { title: "سجل المشاريع والمنافسات — تقديري" },
      {
        name: "description",
        content: "إدارة المشاريع والمنافسات، عروض البطاقات، وPipeline متابعة العطاءات في السوق السعودي.",
      },
    ],
  }),
  validateSearch: projectsSearchSchema,
  component: ProjectsIndex,
});

function ProjectsIndex() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const activeCompanyId = useActiveCompanyId();
  const { t, language, direction: dir } = useLanguage();
  const {
    company: urlCompany,
    companyId: urlCompanyId,
    clientId: urlClientId,
    new: urlNew,
    needsLinking: urlNeedsLinking,
  } = Route.useSearch();

  const savedProjectsView = readWorkspaceViewState<{
    viewMode?: "table" | "cards" | "tenders" | "pipeline" | "needs_linking";
    search?: string;
    statusFilter?: Status | "all";
    clientFilter?: string;
    groupByClient?: boolean;
  }>({ page: "projects" });

  const [viewMode, setViewMode] = useState<"table" | "cards" | "tenders" | "pipeline" | "needs_linking">(
    urlNeedsLinking ? "needs_linking" : savedProjectsView?.viewMode ?? "cards",
  );

  useEffect(() => {
    if (urlNeedsLinking) {
      setViewMode("needs_linking");
    }
  }, [urlNeedsLinking]);

  const [search, setSearch] = useState(
    urlCompany && urlCompany !== "شركة غير محددة" ? urlCompany : savedProjectsView?.search ?? "",
  );

  useEffect(() => {
    if (urlCompany !== undefined) {
      setSearch(urlCompany === "شركة غير محددة" ? "" : urlCompany);
    }
  }, [urlCompany]);

  const [newProjectOpen, setNewProjectOpen] = useState(Boolean(urlNew));
  const [commandPrefill, setCommandPrefill] = useState<{
    companyId?: string | null;
    clientId?: string | null;
  }>({});

  useEffect(() => {
    if (urlNew) {
      setNewProjectOpen(true);
    }
  }, [urlNew]);

  useEffect(() => {
    return subscribeWorkspaceCommand((cmd) => {
      if (cmd.type === "new-project") {
        setCommandPrefill({
          companyId: cmd.companyId ?? null,
          clientId: cmd.clientId ?? null,
        });
        setNewProjectOpen(true);
      }
    });
  }, []);

  useRegisterPageActions({
    pageKey: "projects",
    hasEditableState: true,
    queryKeys: [["projects"], ["clients"], ["tenders"], ["unlinked-legacy-projects"]],
    onSave: async () => {
      await qc.invalidateQueries({ queryKey: ["projects"] });
    },
  });

  const [statusFilter, setStatusFilter] = useState<Status | "all">(
    savedProjectsView?.statusFilter ?? "all",
  );
  const [clientFilter, setClientFilter] = useState<string>(
    savedProjectsView?.clientFilter ?? "all",
  );
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [groupByClient, setGroupByClient] = useState(savedProjectsView?.groupByClient ?? false);

  useEffect(() => {
    writeWorkspaceViewState(
      { page: "projects" },
      { viewMode, search, statusFilter, clientFilter, groupByClient },
    );
  }, [viewMode, search, statusFilter, clientFilter, groupByClient]);

  const [expandedClients, setExpandedClients] = useState<Set<string>>(new Set());

  // Transition dialog state
  const [transitioningTender, setTransitioningTender] = useState<Tender | null>(null);
  const [targetStatus, setTargetStatus] = useState<TenderStatus>("submitted");
  const [transitionReason, setTransitionReason] = useState("");

  // Sample 60-item project scope prompt dialog
  const [sampleDialogOpen, setSampleDialogOpen] = useState(false);

  // Legacy project link modal state
  const [linkingLegacyProject, setLinkingLegacyProject] = useState<LegacyUnlinkedProject | null>(null);

  const { data: workspaceCtx } = useQuery({
    queryKey: ["active-workspace-context"],
    queryFn: () => resolveActiveWorkspaceContext(),
  });

  const workspaceId = workspaceCtx?.workspaceId;
  const effectiveCompanyId = urlCompanyId ?? activeCompanyId ?? null;

  const { data: projects = [], isLoading: projectsLoading } = useQuery({
    queryKey: ["projects", workspaceId ?? "auto"],
    queryFn: async () => {
      let query = estimationClient
        .from("projects")
        .select("*")
        .order("project_no", { ascending: false });
      if (workspaceId) {
        query = query.eq("workspace_id", workspaceId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return data as Project[];
    },
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", workspaceId ?? "auto"],
    queryFn: async () => {
      let query = estimationClient.from("clients").select("*");
      if (workspaceId) {
        query = query.eq("workspace_id", workspaceId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return (((data as unknown) as Array<Client & { archived_at?: string | null }> | null) ?? []).filter(
        (c) => c.status !== "archived" && !c.archived_at,
      );
    },
  });

  const { data: companies = [] } = useQuery({
    queryKey: ["companies", workspaceId ?? "auto"],
    enabled: Boolean(workspaceCtx),
    queryFn: () =>
      listAuthorizedCompanies({
        ...(workspaceId ? { workspaceId } : {}),
        ...(workspaceCtx?.allowedCompanyIds
          ? { allowedCompanyIds: workspaceCtx.allowedCompanyIds }
          : {}),
      }),
  });

  const { data: unlinkedProjects = [] } = useQuery({
    queryKey: ["unlinked-legacy-projects", workspaceId ?? "auto"],
    enabled: Boolean(workspaceCtx),
    queryFn: () => listUnlinkedLegacyProjects(workspaceId ? { workspaceId } : undefined),
  });

  const { data: orphanClients = [] } = useQuery({
    queryKey: ["orphan-legacy-clients"],
    enabled: Boolean(workspaceCtx),
    queryFn: () => listOrphanLegacyClients(),
  });

  const { data: tenders = [] } = useQuery({
    queryKey: ["tenders"],
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("tenders")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return ((data as unknown) as Tender[] | null) ?? [];
    },
  });

  const updateNoMut = useMutation({
    mutationFn: async ({ id, project_no }: { id: string; project_no: number | null }) => {
      const { error } = await estimationClient
        .from("projects")
        .update({ project_no } as any)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(t("projects.noUpdated", "تم تحديث رقم المشروع"));
      qc.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const delMut = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await estimationClient.from("projects").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(t("projects.deletedSuccess", "تم حذف المشروع"));
      qc.invalidateQueries({ queryKey: ["projects"] });
      qc.invalidateQueries({ queryKey: ["unlinked-legacy-projects"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const transitionMut = useMutation({
    mutationFn: async () => {
      if (!transitioningTender) return;
      await transitionTenderStatus(
        transitioningTender.id,
        transitioningTender.status,
        targetStatus,
        transitionReason,
      );
    },
    onSuccess: () => {
      toast.success("تم تحديث حالة المنافسة وتسجيل سبب القرار");
      qc.invalidateQueries({ queryKey: ["tenders"] });
      setTransitioningTender(null);
      setTransitionReason("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Scope projects strictly by activeCompanyId when selected
  const companyScopedProjects = useMemo(() => {
    if (!effectiveCompanyId) return projects;
    return projects.filter((p) => (p as any).company_id === effectiveCompanyId);
  }, [projects, effectiveCompanyId]);

  const scopedTenders = useMemo(() => {
    if (!effectiveCompanyId) return tenders;
    const ids = new Set(companyScopedProjects.map((p) => p.id));
    return tenders.filter((td) => ids.has(td.project_id));
  }, [tenders, effectiveCompanyId, companyScopedProjects]);

  const filteredProjects = useMemo(() => {
    return companyScopedProjects
      .filter((p) => statusFilter === "all" || p.status === statusFilter)
      .filter((p) => {
        if (clientFilter === "all") return true;
        return (p as any).client_id === clientFilter || p.client_name === clientFilter;
      })
      .filter((p) => {
        const subDate = p.last_submit_date || (p as any).submission_date;
        if (!subDate) return !dateFrom && !dateTo;
        if (dateFrom && subDate < dateFrom) return false;
        if (dateTo && subDate > dateTo) return false;
        return true;
      })
      .filter((p) => {
        if (!search) return true;
        const s = search.toLowerCase();
        return (
          p.name.toLowerCase().includes(s) ||
          ((p as any).company_name ?? "").toLowerCase().includes(s) ||
          (p.client_name ?? "").toLowerCase().includes(s) ||
          (p.location ?? "").toLowerCase().includes(s) ||
          ((p as any).code ?? "").toLowerCase().includes(s) ||
          ((p as any).area ?? "").toLowerCase().includes(s)
        );
      });
  }, [companyScopedProjects, statusFilter, clientFilter, dateFrom, dateTo, search]);

  const projectsByClient = useMemo(() => {
    const map = new Map<string, { clientName: string; clientId?: string; projects: Project[] }>();
    filteredProjects.forEach((p) => {
      const name = p.client_name?.trim() || "عملاء غير مصنفين";
      const id = (p as any).client_id;
      if (!map.has(name)) {
        map.set(name, { clientName: name, clientId: id, projects: [] });
      }
      map.get(name)!.projects.push(p);
    });
    return Array.from(map.values());
  }, [filteredProjects]);

  const toggleClientGroup = (name: string) => {
    setExpandedClients((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const ChevronIcon = dir === "rtl" ? ChevronLeft : ChevronRight;
  const needsLinkingTotal = unlinkedProjects.length + orphanClients.length;

  return (
    <div className="p-6 space-y-6 bg-background text-foreground">
      {/* Top Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
            <FolderPlus className="h-7 w-7 text-primary" />
            <span>{t("projects.title", "المشاريع والمنافسات")}</span>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            إدارة سجل المشاريع، بطاقات التفاصيل، وسجل ومراحل المنافسات (Pipeline).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link to="/clients">
            <Button variant="outline" className="gap-2">
              <Building2 className="h-4 w-4" />
              <span>إدارة العملاء</span>
            </Button>
          </Link>
          <Button
            variant="outline"
            className="gap-2"
            onClick={() => setSampleDialogOpen(true)}
          >
            <FolderPlus className="h-4 w-4 text-primary" />
            <span>مشروع تجريبي (60 بنداً)</span>
          </Button>
          <Button className="gap-2" onClick={() => setNewProjectOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>{t("projects.newProject", "مشروع جديد")}</span>
          </Button>
        </div>
      </div>

      {/* Needs Linking Banner */}
      {needsLinkingTotal > 0 && viewMode !== "needs_linking" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
          <div className="flex items-center gap-2.5 text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>مشاريع بحاجة إلى ربط:</strong> يوجد {unlinkedProjects.length} مشروع قديم غير مربوط
              بشركة وعميل{orphanClients.length > 0 ? ` و${orphanClients.length} عميل غير مرتبط` : ""}.
            </span>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs border-amber-500/40 bg-background"
            onClick={() => setViewMode("needs_linking")}
          >
            عرض «مشاريع بحاجة إلى ربط»
          </Button>
        </div>
      )}

      {/* Main Tabs Navigation */}
      <Tabs value={viewMode} onValueChange={(v) => setViewMode(v as any)} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <TabsList className="bg-muted/60 p-1">
            <TabsTrigger value="cards" className="gap-2 text-xs">
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>بطاقات المشاريع (الافتراضي)</span>
            </TabsTrigger>
            <TabsTrigger value="table" className="gap-2 text-xs">
              <FileText className="h-3.5 w-3.5" />
              <span>جدول المشاريع</span>
            </TabsTrigger>
            <TabsTrigger value="tenders" className="gap-2 text-xs">
              <Clock className="h-3.5 w-3.5" />
              <span>سجل المنافسات ({scopedTenders.length})</span>
            </TabsTrigger>
            <TabsTrigger value="pipeline" className="gap-2 text-xs">
              <Kanban className="h-3.5 w-3.5" />
              <span>لوحة المراحل Pipeline</span>
            </TabsTrigger>
            <TabsTrigger value="needs_linking" className="gap-2 text-xs">
              <Link2 className="h-3.5 w-3.5" />
              <span>مشاريع بحاجة إلى ربط</span>
              {needsLinkingTotal > 0 && (
                <Badge variant="destructive" className="h-4 px-1.5 text-[10px] font-mono">
                  {needsLinkingTotal}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>

          {(viewMode === "table" || viewMode === "tenders") && (
            <Button
              variant={groupByClient ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setGroupByClient(!groupByClient)}
              className="gap-1.5 text-xs h-8 border border-border"
            >
              <Building2 className="h-3.5 w-3.5 text-primary" />
              <span>{groupByClient ? "إلغاء التجميع" : "تجميع حسب العميل"}</span>
            </Button>
          )}
        </div>

        {/* Filter and Search Bar */}
        {viewMode !== "needs_linking" && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full max-w-sm">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ابحث بالاسم أو الكود أو العميل أو الموقع…"
                className="h-9 ps-9"
              />
            </div>

            <Select value={clientFilter} onValueChange={setClientFilter}>
              <SelectTrigger className="h-9 w-44">
                <SelectValue placeholder="تصفية بالعميل" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل العملاء</SelectItem>
                {clients.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
              <SelectTrigger className="h-9 w-40">
                <SelectValue placeholder="الحالة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("projects.allStatuses", "كل الحالات")}</SelectItem>
                {(Object.keys(STATUS_META) as Status[]).map((s) => (
                  <SelectItem key={s} value={s}>
                    {t(`status.${s}`, STATUS_META[s].label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/40 p-1 rounded-md border border-border">
              <Calendar className="h-3.5 w-3.5 ms-1" />
              <span className="text-[11px]">التقديم من:</span>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="h-7 w-32 text-xs p-1"
              />
              <span className="text-[11px]">إلى:</span>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="h-7 w-32 text-xs p-1"
              />
            </div>

            <div className="text-xs text-muted-foreground">
              {filteredProjects.length} من {companyScopedProjects.length} مشروع
            </div>
          </div>
        )}

        {/* 1. Projects Table View */}
        <TabsContent value="table" className="mt-0">
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[1400px] text-start text-xs">
              <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-3 font-medium">No</th>
                  <th className="px-3 py-3 font-medium">Code</th>
                  <th className="px-3 py-3 font-medium">{t("projects.client", "الشركة")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.projectOwner", "العميل / المالك")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.name", "اسم المشروع")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.location", "الموقع")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.area", "المنطقة")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.scopeOfWork", "نطاق العمل")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.contractType", "نوع التعاقد")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.tenderEntryDate", "دخول المناقصة")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.lastSubmitDate", "آخر تقديم")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.lastRfiDate", "آخر استفسارات")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.duration", "مدة المشروع")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.status", "الحالة")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.notes", "ملاحظات")}</th>
                  <th className="px-3 py-3 font-medium">{t("projects.value", "القيمة")} ({t("currency.sar", "ر.س")})</th>
                  <th className="px-3 py-3 font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {projectsLoading && (
                  <tr>
                    <td colSpan={17} className="px-4 py-8 text-center text-muted-foreground">
                      {t("common.loading", "جاري التحميل…")}
                    </td>
                  </tr>
                )}
                {!projectsLoading && filteredProjects.length === 0 && (
                  <tr>
                    <td colSpan={17} className="px-4 py-12 text-center text-muted-foreground">
                      <FolderPlus className="mx-auto mb-2 h-8 w-8 opacity-40" />
                      <div>{t("projects.noProjects", "لا توجد مشاريع — أضف مشروعك الأول للبدء")}</div>
                    </td>
                  </tr>
                )}

                {!groupByClient &&
                  filteredProjects.map((p: any) =>
                    renderProjectRow(p, t, language, ChevronIcon, updateNoMut, setActiveProjectId, delMut),
                  )}

                {groupByClient &&
                  projectsByClient.map((group) => {
                    const isExpanded = !expandedClients.has(group.clientName);
                    return (
                      <tbody key={group.clientName} className="divide-y divide-border">
                        <tr
                          onClick={() => toggleClientGroup(group.clientName)}
                          className="bg-muted/60 hover:bg-muted/80 cursor-pointer font-bold select-none"
                        >
                          <td colSpan={17} className="px-3 py-2 text-primary">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                                <Building2 className="h-4 w-4" />
                                <span>{group.clientName}</span>
                                <Badge variant="outline" className="text-[10px] font-mono px-1.5 py-0 bg-background">
                                  {group.projects.length} مشاريع
                                </Badge>
                              </div>
                              {group.clientId && (
                                <Link
                                  to="/clients/$clientId"
                                  params={{ clientId: group.clientId }}
                                  onClick={(e) => e.stopPropagation()}
                                  className="text-[11px] text-muted-foreground hover:text-primary hover:underline flex items-center gap-1"
                                >
                                  <span>فتح ملف العميل</span>
                                  <ExternalLink className="h-3 w-3" />
                                </Link>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded &&
                          group.projects.map((p: any) =>
                            renderProjectRow(p, t, language, ChevronIcon, updateNoMut, setActiveProjectId, delMut),
                          )}
                      </tbody>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </TabsContent>

        {/* 2. Project Cards View */}
        <TabsContent value="cards" className="mt-0">
          {filteredProjects.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground border border-dashed border-border bg-card rounded-lg">
              لا توجد مشاريع مطابقة للخيارات.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filteredProjects.map((p: any) => {
                const m = STATUS_META[p.status as Status] ?? { label: p.status ?? "—", cls: "bg-muted" };
                const subDate = p.last_submit_date || p.submission_date || "غير محدد";
                const isUnlinked = !p.company_id || !p.client_id || !p.company_client_link_id;

                return (
                  <Card
                    key={p.id}
                    className="group flex flex-col justify-between transition-all hover:border-primary/50 hover:shadow-md bg-card border-border"
                  >
                    <CardHeader className="pb-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-primary bg-primary/10 px-2 py-0.5 rounded border border-primary/20">
                          {p.code || `NO-${p.project_no || "1"}`}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {isUnlinked && (
                            <Badge variant="outline" className="text-[10px] border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                              بحاجة إلى ربط
                            </Badge>
                          )}
                          <Badge variant="outline" className={m.cls}>
                            {t(`status.${p.status}`, m.label)}
                          </Badge>
                        </div>
                      </div>

                      <Link
                        to="/projects/$projectId"
                        params={{ projectId: p.id }}
                        onClick={() => setActiveProjectId(p.id)}
                        className="block group-hover:text-primary transition-colors"
                      >
                        <CardTitle className="text-base font-bold leading-snug line-clamp-2 text-foreground">
                          {p.name}
                        </CardTitle>
                      </Link>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <Badge variant="outline" className="text-[10px] bg-muted/40 font-normal">
                          الشركة: {p.company_name || "غير محدد"}
                        </Badge>
                        {p.client_name ? (
                          <div className="flex items-center gap-1">
                            <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span className="truncate font-medium text-foreground">العميل: {p.client_name}</span>
                          </div>
                        ) : null}
                      </div>
                    </CardHeader>

                    <CardContent className="space-y-3 pt-0">
                      <div className="grid grid-cols-2 gap-2 text-xs border-t border-border/50 pt-2.5">
                        <div>
                          <span className="text-[11px] text-muted-foreground block">آخر موعد تقديم:</span>
                          <span className="font-mono font-medium text-foreground flex items-center gap-1 mt-0.5">
                            <Clock className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                            {subDate}
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-muted-foreground block">نطاق العمل:</span>
                          <span className="font-medium text-foreground truncate block mt-0.5">
                            {p.scope_of_work || "Turnkey"}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-border/40 text-xs">
                        <div>
                          <span className="text-[10px] text-muted-foreground block">القيمة التقديرية:</span>
                          <span className="font-mono font-bold text-sm text-primary">
                            {p.estimated_value ? fmtSAR(Number(p.estimated_value), language) : "غير محدد"}
                          </span>
                        </div>

                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: p.id }}
                          onClick={() => setActiveProjectId(p.id)}
                        >
                          <Button size="sm" variant="ghost" className="gap-1 text-xs h-7 px-2">
                            <span>فتح المشروع</span>
                            <ExternalLink className="h-3 w-3" />
                          </Button>
                        </Link>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* 3. Tenders Register View */}
        <TabsContent value="tenders" className="mt-0">
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[1200px] text-start text-xs">
              <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-3 font-medium">رقم المنافسة / المرجع</th>
                  <th className="px-3 py-3 font-medium">اسم المنافسة / المشروع</th>
                  <th className="px-3 py-3 font-medium">الجهة المالكة (العميل)</th>
                  <th className="px-3 py-3 font-medium">الحزمة / النطاق</th>
                  <th className="px-3 py-3 font-medium">المسؤول</th>
                  <th className="px-3 py-3 font-medium">موعد الإقفال والتقديم</th>
                  <th className="px-3 py-3 font-medium">الحالة الحالية</th>
                  <th className="px-3 py-3 font-medium">القيمة التقديرية</th>
                  <th className="px-3 py-3 text-end font-medium">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {scopedTenders.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-muted-foreground">
                      لا توجد منافسات مسجلة بعد.
                    </td>
                  </tr>
                ) : (
                  scopedTenders.map((td) => {
                    const statusMeta = TENDER_STATUS_META[td.status] ?? { label: td.status, cls: "bg-muted" };
                    return (
                      <tr key={td.id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-3 py-3 font-mono font-bold text-primary">{td.tender_no}</td>
                        <td className="px-3 py-3 font-medium text-foreground">
                          <Link
                            to="/projects/$projectId"
                            params={{ projectId: td.project_id }}
                            onClick={() => setActiveProjectId(td.project_id)}
                            className="hover:underline hover:text-primary flex items-center gap-1"
                          >
                            <span>{td.title}</span>
                            <ExternalLink className="h-3 w-3 opacity-50" />
                          </Link>
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">{td.client_name || "—"}</td>
                        <td className="px-3 py-3 text-muted-foreground">{td.package_name || "—"}</td>
                        <td className="px-3 py-3 text-muted-foreground">{td.responsible_person || "—"}</td>
                        <td className="px-3 py-3 font-mono">{td.submission_deadline || "غير محدد"}</td>
                        <td className="px-3 py-3">
                          <Badge variant="outline" className={statusMeta.cls}>
                            {statusMeta.label}
                          </Badge>
                        </td>
                        <td className="px-3 py-3 font-mono font-bold text-primary">
                          {td.estimated_value ? fmtSAR(td.estimated_value, language) : "غير محدد"}
                        </td>
                        <td className="px-3 py-3 text-end">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setTransitioningTender(td);
                              setTargetStatus(td.status);
                            }}
                            className="h-7 text-xs gap-1"
                          >
                            <span>تغيير الحالة</span>
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </TabsContent>

        {/* 4. Kanban Pipeline View */}
        <TabsContent value="pipeline" className="mt-0">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 overflow-x-auto pb-4">
            {(Object.keys(TENDER_STATUS_META) as TenderStatus[]).map((st) => {
              const meta = TENDER_STATUS_META[st];
              const stageTenders = scopedTenders.filter((td) => td.status === st);
              const stageValue = stageTenders.reduce((s, td) => s + (td.estimated_value || 0), 0);

              return (
                <div key={st} className="flex flex-col rounded-lg border border-border bg-card p-2.5 min-w-[210px]">
                  <div className="flex items-center justify-between border-b border-border pb-2 mb-2">
                    <span className="font-semibold text-xs text-foreground truncate">{meta.label}</span>
                    <Badge variant="secondary" className="font-mono text-[10px] px-1.5 py-0">
                      {stageTenders.length}
                    </Badge>
                  </div>

                  {stageValue > 0 && (
                    <div className="text-[10px] font-mono text-muted-foreground mb-2">
                      {fmtSAR(stageValue, language)}
                    </div>
                  )}

                  <div className="flex-1 space-y-2 overflow-y-auto max-h-[600px]">
                    {stageTenders.length === 0 ? (
                      <div className="py-8 text-center text-[11px] text-muted-foreground/60 border border-dashed border-border rounded">
                        فارغ
                      </div>
                    ) : (
                      stageTenders.map((td) => (
                        <div
                          key={td.id}
                          className="rounded-md border border-border bg-background p-2.5 shadow-xs space-y-2 hover:border-primary/50 transition-colors"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono text-[10px] font-bold text-primary">{td.tender_no}</span>
                            <span className="text-[10px] font-mono text-muted-foreground truncate">
                              {td.submission_deadline || ""}
                            </span>
                          </div>

                          <Link
                            to="/projects/$projectId"
                            params={{ projectId: td.project_id }}
                            onClick={() => setActiveProjectId(td.project_id)}
                            className="font-medium text-xs text-foreground hover:text-primary line-clamp-2 block"
                          >
                            {td.title}
                          </Link>

                          {td.client_name && (
                            <div className="text-[11px] text-muted-foreground truncate">
                              {td.client_name}
                            </div>
                          )}

                          <div className="flex items-center justify-between pt-1 border-t border-border/40 text-[11px]">
                            <span className="font-mono font-bold text-primary">
                              {td.estimated_value ? fmtSAR(td.estimated_value, language) : "—"}
                            </span>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => {
                                setTransitioningTender(td);
                                setTargetStatus(td.status);
                              }}
                              className="h-6 w-6"
                              title="تحديث المرحلة"
                            >
                              <ArrowRight className="h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </TabsContent>

        {/* 5. Needs Linking View («مشاريع بحاجة إلى ربط») */}
        <TabsContent value="needs_linking" className="mt-0 space-y-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Link2 className="h-4 w-4 text-primary" />
              <span>مشاريع بحاجة إلى ربط ({unlinkedProjects.length})</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-1">
              المشاريع والعملاء القدامى غير المكتمل ربطهم بشركة وعميل وعلاقة ربط مستقلة. اربط كل مشروع بالشركة والعميل الصحيحين لتفعيل العزل والتسعير ثلاثي المستويات.
            </p>
          </div>

          {unlinkedProjects.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center text-xs text-muted-foreground">
              جميع المشاريع في مساحة العمل مربوطة بشكل سليم بالشركات والعملاء.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <table className="w-full text-start text-xs">
                <thead className="bg-muted/50 border-b border-border text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 font-medium">اسم المشروع</th>
                    <th className="px-3 py-2.5 font-medium">الكود</th>
                    <th className="px-3 py-2.5 font-medium">الشركة النصية السابقة</th>
                    <th className="px-3 py-2.5 font-medium">العميل النصي السابق</th>
                    <th className="px-3 py-2.5 font-medium">السبب</th>
                    <th className="px-3 py-2.5 font-medium">القيمة التقديرية</th>
                    <th className="px-3 py-2.5 text-end font-medium">الإجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {unlinkedProjects.map((up) => (
                    <tr key={up.id} className="hover:bg-muted/30">
                      <td className="px-3 py-2.5 font-semibold text-foreground">{up.name}</td>
                      <td className="px-3 py-2.5 font-mono text-muted-foreground">{up.code || "—"}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{up.company_name || "غير محدد"}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{up.client_name || "غير محدد"}</td>
                      <td className="px-3 py-2.5">
                        <Badge variant="outline" className="text-[10px] border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                          {up.reason === "missing_company_and_client"
                            ? "ناقص الشركة والعميل"
                            : up.reason === "missing_company"
                              ? "ناقص الشركة"
                              : up.reason === "missing_client"
                                ? "ناقص العميل"
                                : "ناقص رابط الشركة-العميل"}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 font-mono">
                        {up.estimated_value != null ? fmtSAR(up.estimated_value, language) : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-end">
                        <Button
                          size="sm"
                          variant="default"
                          className="h-7 text-xs gap-1"
                          onClick={() => setLinkingLegacyProject(up)}
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          <span>ربط بالشركة والعميل</span>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {orphanClients.length > 0 && (
            <div className="rounded-lg border border-border bg-card p-4 space-y-3">
              <h3 className="text-xs font-bold text-foreground">
                عملاء غير مرتبطين بمساحة عمل أو شركة ({orphanClients.length})
              </h3>
              <div className="space-y-2">
                {orphanClients.map((oc) => (
                  <div
                    key={oc.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-foreground">{oc.name}</span>{" "}
                      <span className="font-mono text-muted-foreground">({oc.code})</span>
                    </div>
                    {companies.length > 0 && (
                      <div className="flex items-center gap-2">
                        <Select
                          onValueChange={async (targetCompId) => {
                            try {
                              await linkExistingClientToCompany({
                                ...(workspaceId ? { workspaceId } : {}),
                                companyId: targetCompId,
                                clientId: oc.id,
                              });
                              toast.success(`تم ربط العميل "${oc.name}" بالشركة بنجاح`);
                              await qc.invalidateQueries({ queryKey: ["orphan-legacy-clients"] });
                              await qc.invalidateQueries({ queryKey: ["clients"] });
                            } catch (e: any) {
                              toast.error(e?.message || "تعذر ربط العميل");
                            }
                          }}
                        >
                          <SelectTrigger className="h-7 w-48 text-xs">
                            <SelectValue placeholder="اختر شركة للربط…" />
                          </SelectTrigger>
                          <SelectContent>
                            {companies.map((c) => (
                              <SelectItem key={c.id} value={c.id}>
                                {c.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* New Project Form Dialog */}
      <ProjectFormDialog
        open={newProjectOpen}
        onOpenChange={(nextOpen) => {
          setNewProjectOpen(nextOpen);
          if (!nextOpen) {
            setCommandPrefill({});
            clearNewSearchParam({
              navigate: navigate as any,
              pathname: "/projects",
              keys: ["new", "companyId", "clientId"],
            });
          }
        }}
        defaultCompanyId={commandPrefill.companyId ?? urlCompanyId ?? effectiveCompanyId}
        defaultClientId={commandPrefill.clientId ?? urlClientId ?? null}
        {...(workspaceId ? { workspaceId } : {})}
      />

      {/* Sample 60-Item Project Scoped Dialog */}
      <SampleProjectScopeDialog
        open={sampleDialogOpen}
        onOpenChange={setSampleDialogOpen}
        defaultCompanyId={effectiveCompanyId}
        {...(workspaceId ? { workspaceId } : {})}
      />

      {/* Legacy Project Linking Modal */}
      <LinkLegacyProjectModal
        project={linkingLegacyProject}
        onOpenChange={(o) => {
          if (!o) setLinkingLegacyProject(null);
        }}
        companies={companies}
        clients={clients}
        {...(workspaceId ? { workspaceId } : {})}
      />

      {/* Transition Dialog */}
      {transitioningTender && (
        <Dialog open={!!transitioningTender} onOpenChange={() => setTransitioningTender(null)}>
          <DialogContent className="max-w-md bg-card text-foreground border-border" dir="rtl">
            <DialogHeader>
              <DialogTitle>تغيير مرحلة المنافسة / اتخاذ القرار</DialogTitle>
              <DialogDescription>
                {transitioningTender.tender_no} — {transitioningTender.title}
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-2">
              <div className="grid gap-1.5">
                <Label>المرحلة الجديدة:</Label>
                <Select value={targetStatus} onValueChange={(v) => setTargetStatus(v as TenderStatus)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(TENDER_STATUS_META) as TenderStatus[]).map((s) => (
                      <SelectItem key={s} value={s}>
                        {TENDER_STATUS_META[s].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <Label>سبب القرار / الملاحظات الموثقة (مطلوب لاتخاذ القرار):</Label>
                <Textarea
                  rows={3}
                  value={transitionReason}
                  onChange={(e) => setTransitionReason(e.target.value)}
                  placeholder="مثال: تقديم العرض بقيمة 10,300,000 ريال، أو استلام ملحق تمديد، أو اعتذار لعدم توفر الموارد…"
                />
              </div>
            </div>

            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={() => setTransitioningTender(null)}>
                إلغاء
              </Button>
              <Button onClick={() => transitionMut.mutate()} disabled={transitionMut.isPending}>
                {transitionMut.isPending ? "جاري التسجيل…" : "تأكيد وتوثيق الانتقال"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function SampleProjectScopeDialog({
  open,
  onOpenChange,
  defaultCompanyId,
  workspaceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCompanyId?: string | null;
  workspaceId?: string;
}) {
  const qc = useQueryClient();
  const [companyId, setCompanyId] = useState<string>(defaultCompanyId ?? "");
  const [clientId, setClientId] = useState<string>("");
  const [companyClientLinkId, setCompanyClientLinkId] = useState<string>("");
  const [links, setLinks] = useState<CompanyClientLinkRecord[]>([]);
  const [nestedCompanyOpen, setNestedCompanyOpen] = useState(false);
  const [nestedClientOpen, setNestedClientOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const tokenRef = useRef(0);

  const { data: companies = [] } = useQuery({
    queryKey: ["authorized-companies", workspaceId ?? "auto"],
    enabled: open,
    queryFn: () => listAuthorizedCompanies(workspaceId ? { workspaceId } : undefined),
  });

  const loadLinks = useCallback(async (compId: string, preferredClientId?: string | null) => {
    abortRef.current?.abort();
    if (!compId) {
      tokenRef.current += 1;
      setLinks([]);
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    tokenRef.current += 1;
    const tok = tokenRef.current;

    try {
      const list = await listCompanyClientLinks(compId, {
        signal: ctrl.signal,
        requestToken: tok,
        getLatestToken: () => tokenRef.current,
      });
      if (ctrl.signal.aborted || tok !== tokenRef.current) return;
      setLinks(list);
      if (preferredClientId) {
        const hit = list.find((l) => l.client_id === preferredClientId);
        if (hit) {
          setClientId(hit.client_id);
          setCompanyClientLinkId(hit.id);
        }
      }
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setLinks([]);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (defaultCompanyId) {
      setCompanyId(defaultCompanyId);
      void loadLinks(defaultCompanyId, null);
    }
  }, [open, defaultCompanyId, loadLinks]);

  const handleSelectCompany = (nextId: string) => {
    setCompanyId(nextId);
    setClientId("");
    setCompanyClientLinkId("");
    setLinks([]);
    void loadLinks(nextId, null);
  };

  const createMut = useMutation({
    mutationFn: async () => {
      if (!companyId || !clientId || !companyClientLinkId) {
        throw new Error("يجب اختيار الشركة والعميل المرتبط بها قبل إنشاء المشروع التجريبي.");
      }
      const { data: userData } = await estimationClient.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) throw new Error("يجب تسجيل الدخول أولاً.");

      const proj = await createProjectScoped({
        name: `مشروع تجريبي متكامل (60 بنداً) — ${new Date().toISOString().slice(0, 10)}`,
        companyId,
        clientId,
        companyClientLinkId,
        ...(workspaceId ? { workspaceId } : {}),
        status: "studying",
      });

      const seedRows = build60ItemSampleProject().map((s, idx) => ({
        user_id: userId,
        project_id: proj["id"],
        item_no: s.item_no,
        description_ar: s.description_ar,
        division: s.division,
        unit: s.unit,
        quantity: s.quantity,
        material_cost: s.material_cost,
        labor_cost: s.labor_cost,
        equipment_cost: s.equipment_cost,
        subcontractor_cost: s.subcontractor_cost,
        is_group: false,
        sort_order: idx + 1,
      }));
      const { error: bErr } = await estimationClient.from("boq_items").insert(seedRows as any);
      if (bErr) throw bErr;
      return proj;
    },
    onSuccess: async (proj) => {
      setActiveProjectId(String(proj["id"]));
      await qc.invalidateQueries({ queryKey: ["projects"] });
      toast.success("تم إنشاء المشروع التجريبي (60 بنداً) وتفعيله بنجاح.");
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message || "تعذر إنشاء المشروع التجريبي"),
  });

  const canCreate = Boolean(companyId && clientId && companyClientLinkId);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent dir="rtl" className="max-w-md bg-card text-foreground border-border">
          <DialogHeader>
            <DialogTitle>إنشاء مشروع تجريبي (60 بنداً)</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              اختر الشركة والعميل المرتبط بها لضمان إنشاء المشروع التجريبي في نطاق معزول وصحيح.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1.5">
              <Label>الشركة *</Label>
              <div className="flex items-center gap-1.5">
                <Select value={companyId} onValueChange={handleSelectCompany}>
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder="اختر الشركة…" />
                  </SelectTrigger>
                  <SelectContent>
                    {companies.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  onClick={() => setNestedCompanyOpen(true)}
                >
                  <Plus className="h-4 w-4 text-primary" />
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>العميل المرتبط بالشركة *</Label>
              <div className="flex items-center gap-1.5">
                <Select
                  value={companyClientLinkId}
                  disabled={!companyId}
                  onValueChange={(linkId) => {
                    const matched = links.find((l) => l.id === linkId);
                    setCompanyClientLinkId(linkId);
                    setClientId(matched?.client_id ?? "");
                  }}
                >
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder={companyId ? "اختر العميل…" : "اختر الشركة أولاً…"} />
                  </SelectTrigger>
                  <SelectContent>
                    {links.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.client?.name ?? l.client_id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  disabled={!companyId}
                  onClick={() => setNestedClientOpen(true)}
                >
                  <Plus className="h-4 w-4 text-primary" />
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              إلغاء
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canCreate || createMut.isPending}
              onClick={() => createMut.mutate()}
            >
              {createMut.isPending ? "جاري الإنشاء…" : "إنشاء المشروع التجريبي"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CompanyFormDialog
        open={nestedCompanyOpen}
        onOpenChange={setNestedCompanyOpen}
        {...(workspaceId ? { workspaceId } : {})}
        onSaved={(c) => {
          void qc.invalidateQueries({ queryKey: ["authorized-companies"] });
          handleSelectCompany(c.id);
        }}
      />

      <NewClientDialog
        open={nestedClientOpen}
        onOpenChange={setNestedClientOpen}
        defaultCompanyId={companyId}
        {...(workspaceId ? { workspaceId } : {})}
        onSuccess={(client, link) => {
          if (link) {
            setLinks((prev) => [...prev, { ...link, client }]);
            setClientId(client.id);
            setCompanyClientLinkId(link.id);
          } else {
            void loadLinks(companyId, client.id);
          }
        }}
      />
    </>
  );
}

function LinkLegacyProjectModal({
  project,
  onOpenChange,
  companies,
  clients,
  workspaceId,
}: {
  project: LegacyUnlinkedProject | null;
  onOpenChange: (open: boolean) => void;
  companies: Array<{ id: string; name: string }>;
  clients: Client[];
  workspaceId?: string;
}) {
  const qc = useQueryClient();
  const [companyId, setCompanyId] = useState("");
  const [clientId, setClientId] = useState("");
  const [nestedCompanyOpen, setNestedCompanyOpen] = useState(false);
  const [nestedClientOpen, setNestedClientOpen] = useState(false);

  useEffect(() => {
    if (project) {
      setCompanyId(project.company_id ?? "");
      setClientId(project.client_id ?? "");
    }
  }, [project]);

  const linkMut = useMutation({
    mutationFn: async () => {
      if (!project || !companyId || !clientId) {
        throw new Error("اختر الشركة والعميل لإتمام الربط");
      }
      return linkLegacyProject({
        projectId: project.id,
        companyId,
        clientId,
      });
    },
    onSuccess: async () => {
      toast.success("تم ربط المشروع القديم بالشركة والعميل بنجاح");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["projects"] }),
        qc.invalidateQueries({ queryKey: ["unlinked-legacy-projects"] }),
        qc.invalidateQueries({ queryKey: ["orphan-legacy-clients"] }),
        qc.invalidateQueries({ queryKey: ["project-switcher-projects"] }),
      ]);
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message || "تعذر ربط المشروع"),
  });

  return (
    <>
      <Dialog open={Boolean(project)} onOpenChange={onOpenChange}>
        <DialogContent dir="rtl" className="max-w-md bg-card text-foreground border-border">
          <DialogHeader>
            <DialogTitle>ربط مشروع قديم بالشركة والعميل</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              المشروع: <strong>{project?.name}</strong>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1.5">
              <Label>الشركة المستهدفة *</Label>
              <div className="flex items-center gap-1.5">
                <Select value={companyId} onValueChange={setCompanyId}>
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder="اختر الشركة…" />
                  </SelectTrigger>
                  <SelectContent>
                    {companies.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  onClick={() => setNestedCompanyOpen(true)}
                >
                  <Plus className="h-4 w-4 text-primary" />
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>العميل / المالك *</Label>
              <div className="flex items-center gap-1.5">
                <Select value={clientId} onValueChange={setClientId}>
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder="اختر العميل…" />
                  </SelectTrigger>
                  <SelectContent>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} ({c.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  disabled={!companyId}
                  onClick={() => setNestedClientOpen(true)}
                >
                  <Plus className="h-4 w-4 text-primary" />
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              إلغاء
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!companyId || !clientId || linkMut.isPending}
              onClick={() => linkMut.mutate()}
            >
              {linkMut.isPending ? "جاري الربط…" : "تأكيد الربط"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CompanyFormDialog
        open={nestedCompanyOpen}
        onOpenChange={setNestedCompanyOpen}
        {...(workspaceId ? { workspaceId } : {})}
        onSaved={(c) => setCompanyId(c.id)}
      />

      <NewClientDialog
        open={nestedClientOpen}
        onOpenChange={setNestedClientOpen}
        defaultCompanyId={companyId}
        {...(workspaceId ? { workspaceId } : {})}
        onSuccess={(c) => setClientId(c.id)}
      />
    </>
  );
}

function renderProjectRow(
  p: any,
  t: any,
  language: any,
  ChevronIcon: any,
  updateNoMut: any,
  setActiveProjectIdFn: any,
  delMut: any,
) {
  const m = STATUS_META[p.status as Status] ?? {
    label: p.status ?? "—",
    cls: "bg-muted/60 text-muted-foreground border-border",
  };
  const statusLabel = t(`status.${p.status}`, m.label);

  return (
    <tr key={p.id} className="hover:bg-muted/30">
      <td className="px-3 py-3">
        <NoEditor
          value={p.project_no}
          onSave={(v) => updateNoMut.mutate({ id: p.id, project_no: v })}
        />
      </td>
      <td className="px-3 py-3 font-mono text-[11px]">{p.code || "—"}</td>
      <td className="px-3 py-3 text-foreground font-medium">{p.company_name || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">
        {p.client_id ? (
          <Link
            to="/clients/$clientId"
            params={{ clientId: p.client_id }}
            className="hover:text-primary hover:underline flex items-center gap-1"
          >
            <span>{p.client_name || "—"}</span>
            <ExternalLink className="h-2.5 w-2.5 opacity-50" />
          </Link>
        ) : (
          p.client_name || "—"
        )}
      </td>
      <td className="px-3 py-3 font-medium">
        <Link
          to="/projects/$projectId"
          params={{ projectId: p.id }}
          onClick={() => setActiveProjectIdFn(p.id)}
          className="text-primary hover:underline"
        >
          {p.name}
        </Link>
      </td>
      <td className="px-3 py-3 text-muted-foreground">{p.location || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.area || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.scope_of_work || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.contract_type || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.tender_entry_date || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.last_submit_date || p.submission_date || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.last_rfi_date || "—"}</td>
      <td className="px-3 py-3 text-muted-foreground">{p.duration || "—"}</td>
      <td className="px-3 py-3">
        <Badge variant="outline" className={m.cls}>
          {statusLabel}
        </Badge>
      </td>
      <td className="px-3 py-3 max-w-[200px] truncate text-muted-foreground" title={p.note || ""}>
        {p.note || "—"}
      </td>
      <td className="px-3 py-3 tabular-nums">{fmtSAR(Number(p.estimated_value ?? 0), language)}</td>
      <td className="px-3 py-3">
        <div className="flex items-center justify-end gap-1">
          <Link
            to="/projects/$projectId"
            params={{ projectId: p.id }}
            onClick={() => setActiveProjectIdFn(p.id)}
          >
            <Button size="sm" variant="ghost" className="gap-1">
              {t("common.open", "فتح")}
              <ChevronIcon className="h-3.5 w-3.5" />
            </Button>
          </Link>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => {
              if (confirm(t("projects.confirmDelete", `حذف المشروع "${p.name}" مع كل بياناته؟`))) {
                delMut.mutate(p.id);
              }
            }}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </td>
    </tr>
  );
}

function NoEditor({ value, onSave }: { value: number | null | undefined; onSave: (v: number | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState<string>(value == null ? "" : String(value));
  if (editing) {
    return (
      <Input
        type="number"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const n = val.trim() === "" ? null : Number(val);
          if (n !== (value ?? null)) onSave(n);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            setVal(value == null ? "" : String(value));
            setEditing(false);
          }
        }}
        autoFocus
        className="h-7 w-16 px-1.5 font-mono text-[11px]"
      />
    );
  }
  return (
    <span
      onClick={() => setEditing(true)}
      title="انقر لتعديل رقم المشروع"
      className="cursor-pointer rounded px-1 py-0.5 font-mono text-[11px] text-muted-foreground hover:bg-muted"
    >
      {value ?? "—"}
    </span>
  );
}

export function NewProjectDialog({
  defaultOpen = false,
  defaultCompanyId = null,
  defaultClientId = null,
}: {
  clients?: Client[];
  companies?: Array<{ id: string; name: string; code: string | null }>;
  existingCompanyNames?: string[];
  defaultOpen?: boolean;
  defaultCompanyId?: string | null;
  defaultClientId?: string | null;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  return (
    <>
      <Button className="gap-2" onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" />
        <span>{t("projects.newProject", "مشروع جديد")}</span>
      </Button>
      <ProjectFormDialog
        open={open}
        onOpenChange={setOpen}
        defaultCompanyId={defaultCompanyId}
        defaultClientId={defaultClientId}
      />
    </>
  );
}
