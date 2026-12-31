import { TaqdiriBrand } from "@/components/taqdiri-brand";
import { ContextBar } from "@/components/workspace/context-bar";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { clearAllWorkspaceViewStates } from "@/lib/workspace-view-state";
import {
  Calculator,
  LayoutDashboard,
  FileText,
  TrendingUp,
  Layers,
  Database,
  ShieldCheck,
  BarChart3,
  Sparkles,
  Settings,
  LogOut,
  Search,
  Building2,
  Check,
  ChevronsUpDown,
  FolderKanban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Save,
  RefreshCw,
  Plus,
  Users,
  Briefcase,
  Boxes,
  Hammer,
  Truck,
  Menu,
  Moon,
  Sun,
  AlertTriangle,
} from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { GlobalHeaderSearch } from "@/components/layout/global-header-search";
import { supabase } from "@/integrations/supabase/client";
import { estimationClient } from "@/lib/estimation-client";
import { isLocalDevelopment } from "@/lib/local-development";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useActiveCompanyId,
  useActiveProjectId,
  setActiveProjectId,
  switchActiveCompany,
  clearActiveWorkspaceContext,
} from "@/lib/active-project";
import { useLanguage } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { LanguageSwitcher } from "@/components/ui/language-switcher";
import { WorkspaceActionsProvider, useWorkspaceActions } from "@/lib/workspace-page-actions";
import { queryKnowledgeTemplatesTree, type KnowledgeTemplateCategory } from "@/lib/knowledge-library-service";
import {
  listAuthorizedCompanies,
  listCompanyClientLinks,
  listUnlinkedLegacyProjects,
  type CompanyRecord,
} from "@/lib/workspace-company-service";
import {
  openNewClientCommand,
  openNewCompanyCommand,
  openNewProjectCommand,
} from "@/lib/workspace-nav-commands";

type SidebarProject = {
  id: string;
  name: string;
  company_id: string | null;
  company_name?: string | null;
  client_id: string | null;
  client_name: string | null;
  company_client_link_id?: string | null;
  created_at?: string;
};

const SECONDARY_NAV_ITEMS = [
  { to: "/boq", translationKey: "nav.boq", defaultLabel: "جدول الكميات", icon: Calculator },
  { to: "/boq-revisions", translationKey: "nav.boqRevisions", defaultLabel: "إصدارات المقايسة", icon: FolderKanban },
  { to: "/boq-revision-compare", translationKey: "nav.boqRevisionCompare", defaultLabel: "مركز مقارنة الملفات", icon: BarChart3 },
  { to: "/price-analysis", translationKey: "nav.priceAnalysis", defaultLabel: "تحليل الأسعار", icon: TrendingUp },
  { to: "/tender-assurance", translationKey: "nav.tenderAssurance", defaultLabel: "جاهزية العطاء والتعليقات", icon: ShieldCheck },
  { to: "/financial", translationKey: "nav.financial", defaultLabel: "المراجعة المالية", icon: ShieldCheck },
  { to: "/pricing-intelligence", translationKey: "nav.pricingIntelligence", defaultLabel: "مركز ذكاء التسعير", icon: BarChart3 },
  { to: "/enterprise-hub", translationKey: "nav.enterpriseHub", defaultLabel: "القرارات والموردون", icon: Briefcase },
  { to: "/reports", translationKey: "nav.reports", defaultLabel: "التقارير", icon: BarChart3 },
  { to: "/ai-assistant", translationKey: "nav.aiAssistant", defaultLabel: "مساعد الذكاء الاصطناعي", icon: Sparkles },
  { to: "/settings", translationKey: "nav.settings", defaultLabel: "الإعدادات والصلاحيات", icon: Settings },
] as const;

const TEMPLATE_LIBRARY_SUB_ITEMS: Array<{ view: KnowledgeTemplateCategory; labelKey: string; defaultLabel: string }> = [
  { view: "overview", labelKey: "knowledge.viewOverview", defaultLabel: "عام" },
  { view: "by_section", labelKey: "knowledge.viewBySection", defaultLabel: "نماذج البنود حسب الأقسام" },
  { view: "by_project", labelKey: "knowledge.viewByProject", defaultLabel: "نماذج البنود حسب المشاريع" },
  { view: "indirect_cost", labelKey: "knowledge.viewIndirectCost", defaultLabel: "التكلفة غير المباشرة" },
  { view: "typical_assemblies", labelKey: "knowledge.viewTypicalAssemblies", defaultLabel: "نماذج تسعير نمطية" },
];

const RESOURCE_SUB_ITEMS = [
  { tab: "all", label: "عام", icon: Database },
  { tab: "supplier_quotes", label: "عروض الموردين الفعلية", icon: FileText },
  { tab: "price_evidence", label: "الأسعار المرجعية (من تحليل)", icon: TrendingUp },
  { tab: "by_project", label: "عروض حسب المشروع", icon: FolderKanban },
  { tab: "typical_assembly_offers", label: "عروض النماذج النمطية", icon: Layers },
  { tab: "material", label: "مواد", icon: Boxes },
  { tab: "labor", label: "العمالة", icon: Hammer },
  { tab: "equipment", label: "المعدات", icon: Truck },
  { tab: "subcontractor", label: "مقاول الباطن", icon: Briefcase },
  { tab: "general_requirements", label: "المتطلبات العامة", icon: FileText },
] as const;

function CompanySwitcher({
  companies,
  projects,
  onNavigateDone,
}: {
  companies: CompanyRecord[];
  projects: SidebarProject[];
  onNavigateDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const activeCompanyId = useActiveCompanyId();
  const activeProjectId = useActiveProjectId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const actions = useWorkspaceActions();

  const activeCompany = companies.find((c) => c.id === activeCompanyId) ?? null;
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const filteredCompanies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return companies;
    return companies.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.code && c.code.toLowerCase().includes(q)),
    );
  }, [companies, search]);

  const handleSelectCompany = (nextCompanyId: string | null) => {
    switchActiveCompany(nextCompanyId, {
      currentProjectCompanyId: activeProject?.company_id ?? null,
      ...(actions?.guardNavigation ? { guardNavigation: actions.guardNavigation } : {}),
      queryClient,
      onAfterSwitch: () => {
        setOpen(false);
        setSearch("");
      },
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          aria-label="تبديل الشركة النشطة"
          className="h-9 w-full justify-between gap-2 border-sidebar-border bg-card px-3 text-start hover:bg-sidebar-accent"
        >
          <Building2 className="h-3.5 w-3.5 shrink-0 text-primary dark:text-blue-400" />
          <span className="flex-1 truncate text-xs font-semibold">
            {activeCompany?.name ?? "جميع الشركات"}
          </span>
          <ChevronsUpDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-1.5" align="start">
        <div className="mb-1.5 px-1">
          <div className="relative">
            <Search className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث عن شركة…"
              className="h-7 ps-7 text-xs"
            />
          </div>
        </div>
        <div className="max-h-60 space-y-0.5 overflow-auto">
          <button
            type="button"
            onClick={() => handleSelectCompany(null)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start text-xs hover:bg-accent",
              activeCompanyId === null && "bg-primary/10 font-semibold text-primary dark:text-blue-300",
            )}
          >
            <span className="truncate">جميع الشركات</span>
            {activeCompanyId === null && <Check className="h-3.5 w-3.5 shrink-0" />}
          </button>

          {filteredCompanies.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => handleSelectCompany(c.id)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start text-xs hover:bg-accent",
                c.id === activeCompanyId && "bg-primary/10 font-semibold text-primary dark:text-blue-300",
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.name}</div>
                {c.code ? (
                  <div className="truncate font-mono text-[10px] text-muted-foreground">{c.code}</div>
                ) : null}
              </div>
              {c.id === activeCompanyId && <Check className="h-3.5 w-3.5 shrink-0" />}
            </button>
          ))}

          {filteredCompanies.length === 0 && (
            <div className="p-2 text-center text-[11px] text-muted-foreground">
              لا توجد شركات مطابقة
            </div>
          )}
        </div>
        <div className="mt-1.5 border-t border-border pt-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-full justify-start gap-1.5 text-xs font-semibold text-primary dark:text-blue-400"
            onClick={() => {
              setOpen(false);
              onNavigateDone?.();
              openNewCompanyCommand({
                navigate: (opts) => void navigate(opts as any),
                ...(actions?.guardNavigation ? { guardNavigation: actions.guardNavigation } : {}),
                actionLabel: "إضافة شركة جديدة",
              });
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>+ إضافة شركة</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ProjectSwitcher({ projects }: { projects: SidebarProject[] }) {
  const [open, setOpen] = useState(false);
  const activeId = useActiveProjectId();
  const activeCompanyId = useActiveCompanyId();
  const qc = useQueryClient();
  const { t } = useLanguage();
  const actions = useWorkspaceActions();

  const scopedProjects = useMemo(
    () => (activeCompanyId ? projects.filter((p) => p.company_id === activeCompanyId) : projects),
    [projects, activeCompanyId],
  );

  useEffect(() => {
    const firstProject = scopedProjects[0];
    if (!activeId && firstProject) setActiveProjectId(firstProject.id);
  }, [activeId, scopedProjects]);

  const active = projects.find((p) => p.id === activeId);

  const selectProject = (id: string) => {
    const proceed = () => {
      setActiveProjectId(id);
      qc.invalidateQueries({ queryKey: ["active-project-data"] });
      setOpen(false);
    };
    if (actions && id !== activeId) {
      actions.guardNavigation("تغيير المشروع النشط", proceed);
    } else {
      proceed();
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="h-9 w-full justify-between gap-2 px-3 text-start"
        >
          <FolderKanban className="h-3.5 w-3.5 text-primary dark:text-blue-400 shrink-0" />
          <span className="flex-1 truncate text-xs font-medium">
            {active?.name ??
              (scopedProjects.length === 0
                ? t("nav.newProject", "أنشئ مشروعاً")
                : t("nav.selectProject", "اختر مشروعاً للبدء"))}
          </span>
          <ChevronsUpDown className="h-3 w-3 text-muted-foreground shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-1" align="start">
        <div className="max-h-72 overflow-auto">
          {scopedProjects.length === 0 && (
            <div className="p-3 text-center text-xs text-muted-foreground">
              {t("projects.empty", "لا توجد مشاريع بعد")}
            </div>
          )}
          {scopedProjects.map((p) => (
            <button
              key={p.id}
              onClick={() => selectProject(p.id)}
              className={cn(
                "flex w-full items-start justify-between gap-2 rounded-md px-2.5 py-2 text-start text-xs hover:bg-accent",
                p.id === activeId && "bg-primary/10 text-primary dark:text-blue-300",
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{p.name}</div>
                {p.client_name && (
                  <div className="truncate text-[10px] text-muted-foreground">{p.client_name}</div>
                )}
              </div>
              {p.id === activeId && <Check className="h-3.5 w-3.5 shrink-0" />}
            </button>
          ))}
        </div>
        <div className="mt-1 border-t border-border pt-1">
          <Link
            to="/projects"
            onClick={() => setOpen(false)}
            className="block rounded-md px-2.5 py-2 text-center text-xs text-primary dark:text-blue-400 hover:bg-accent"
          >
            {t("nav.manageAllProjects", "إدارة كل المشاريع ←")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TreeToggleArrow({
  isOpen,
  onToggle,
  direction,
  label,
}: {
  isOpen: boolean;
  onToggle: () => void;
  direction: "rtl" | "ltr";
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      aria-label={label}
      aria-expanded={isOpen}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground transition-colors"
    >
      {isOpen ? (
        <ChevronDown className="h-3.5 w-3.5" />
      ) : direction === "rtl" ? (
        <ChevronLeft className="h-3.5 w-3.5" />
      ) : (
        <ChevronRight className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

function CompanyClientsBranch({
  companyId,
  projects,
  expanded,
  toggleNode,
  direction,
  pathname,
  onGuardedNavigate,
  onAddClient,
  onAddProject,
}: {
  companyId: string;
  projects: SidebarProject[];
  expanded: Record<string, boolean>;
  toggleNode: (key: string) => void;
  direction: "rtl" | "ltr";
  pathname: string;
  onGuardedNavigate: (to: string, label: string) => void;
  onAddClient: (companyId: string) => void;
  onAddProject: (companyId: string, clientId: string) => void;
}) {
  const { data: links = [], isLoading } = useQuery({
    queryKey: ["company-client-links", companyId],
    queryFn: ({ signal }) => listCompanyClientLinks(companyId, { signal }),
  });

  return (
    <ul className="ms-2 space-y-0.5 border-s border-border/60 ps-2 text-[11px]">
      <li>
        <button
          type="button"
          onClick={() => onAddClient(companyId)}
          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-start font-medium text-primary dark:text-blue-400 hover:bg-sidebar-accent"
        >
          <Plus className="h-3 w-3 shrink-0" />
          <span>+ إضافة عميل</span>
        </button>
      </li>

      {isLoading ? (
        <li className="px-2 py-1 text-[10px] text-muted-foreground">جاري التحميل…</li>
      ) : links.length === 0 ? (
        <li className="px-2 py-1 text-[10px] text-muted-foreground">لا يوجد عملاء بعد</li>
      ) : (
        links.map((link) => {
          const clientKey = `tree:company:${companyId}:client:${link.client_id}`;
          const clientOpen = Boolean(expanded[clientKey]);
          const clientProjects = projects.filter(
            (p) =>
              p.company_id === companyId &&
              (p.client_id === link.client_id || p.company_client_link_id === link.id),
          );
          const clientName = link.client?.name ?? "عميل";

          return (
            <li key={link.id}>
              <div className="flex items-center justify-between gap-0.5 rounded px-1.5 py-1 hover:bg-sidebar-accent">
                <button
                  type="button"
                  onClick={() => onGuardedNavigate(`/clients/${link.client_id}`, clientName)}
                  className={cn(
                    "flex flex-1 items-center gap-1.5 truncate text-start",
                    pathname === `/clients/${link.client_id}` && "font-medium text-primary dark:text-blue-300",
                  )}
                >
                  <Users className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">{clientName}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddProject(companyId, link.client_id);
                  }}
                  title={`إضافة مشروع لـ ${clientName}`}
                  aria-label={`إضافة مشروع لـ ${clientName}`}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-primary dark:text-blue-400 hover:bg-background"
                >
                  <Plus className="h-3 w-3" />
                </button>
                <TreeToggleArrow
                  isOpen={clientOpen}
                  onToggle={() => toggleNode(clientKey)}
                  direction={direction}
                  label={`توسيع مشاريع ${clientName}`}
                />
              </div>

              {clientOpen && (
                <ul className="ms-2 space-y-0.5 border-s border-border/50 ps-2">
                  <li>
                    <button
                      type="button"
                      onClick={() => onAddProject(companyId, link.client_id)}
                      className="flex w-full items-center gap-1 rounded px-2 py-0.5 text-start text-[10px] font-medium text-primary dark:text-blue-400 hover:bg-sidebar-accent"
                    >
                      <Plus className="h-2.5 w-2.5 shrink-0" />
                      <span>+ إضافة مشروع</span>
                    </button>
                  </li>
                  {clientProjects.length === 0 ? (
                    <li className="px-2 py-0.5 text-[10px] text-muted-foreground">
                      لا توجد مشاريع بعد
                    </li>
                  ) : (
                    clientProjects.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveProjectId(p.id);
                            onGuardedNavigate(`/projects/${p.id}`, p.name);
                          }}
                          className={cn(
                            "flex w-full items-center gap-1.5 rounded px-2 py-0.5 text-start hover:bg-sidebar-accent",
                            pathname === `/projects/${p.id}`
                              ? "font-medium text-primary dark:text-blue-300"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <FileText className="h-3 w-3 shrink-0" />
                          <span className="truncate">{p.name}</span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              )}
            </li>
          );
        })
      )}
    </ul>
  );
}

function AppShellInner({ children }: { children: ReactNode }) {
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr || "" });
  const [email, setEmail] = useState<string>("");
  const { t, direction: langDirection } = useLanguage();
  const [dirOverride, setDirOverride] = useState<"auto" | "rtl" | "ltr">("auto");
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("taqdiri_dir_override_v1");
      if (saved === "rtl" || saved === "ltr" || saved === "auto") {
        setDirOverride(saved);
      }
    } catch {
      // ignore storage errors
    }
  }, []);
  const direction: "rtl" | "ltr" = dirOverride === "auto" ? langDirection : dirOverride;
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dir = direction;
    }
  }, [direction]);
  const handleDirOverrideChange = (next: "auto" | "rtl" | "ltr") => {
    setDirOverride(next);
    try {
      window.localStorage.setItem("taqdiri_dir_override_v1", next);
    } catch {
      // ignore storage errors
    }
  };
  const { theme, toggleTheme } = useTheme();
  const localDevelopment = isLocalDevelopment();
  const actions = useWorkspaceActions();
  const activeCompanyId = useActiveCompanyId();
  const activeProjectId = useActiveProjectId();

  const searchParams = useMemo(() => new URLSearchParams(searchStr), [searchStr]);
  const urlTab = searchParams.get("tab") ?? "";
  const urlView = searchParams.get("view") ?? "";

  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    projects: true,
    resources: false,
    libraries: false,
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const templateLibrarySummary = useMemo(
    () => queryKnowledgeTemplatesTree({ view: "overview" }),
    [pathname, urlView],
  );

  // Restore active branch automatically from URL
  useEffect(() => {
    setExpanded((prev) => {
      const next = { ...prev };
      if (pathname.startsWith("/projects")) next["projects"] = true;
      if (pathname.startsWith("/resources")) next["resources"] = true;
      if (pathname.startsWith("/item-breakdown-library")) next["libraries"] = true;
      if (activeCompanyId) next[`tree:company:${activeCompanyId}`] = true;
      return next;
    });
  }, [pathname, activeCompanyId]);

  const toggleNode = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  useEffect(() => {
    if (localDevelopment) return;
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ""));
  }, [localDevelopment]);

  const { data: projects = [] } = useQuery({
    queryKey: ["project-switcher-projects"],
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("projects")
        .select(
          "id, name, company_id, company_name, client_id, client_name, company_client_link_id, created_at",
        )
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data as SidebarProject[]) ?? [];
    },
  });

  const { data: companiesList = [] } = useQuery({
    queryKey: ["companies"],
    queryFn: () => listAuthorizedCompanies(),
  });

  const { data: unlinkedProjects = [] } = useQuery({
    queryKey: ["unlinked-legacy-projects"],
    queryFn: () => listUnlinkedLegacyProjects(),
  });

  async function handleSignOut() {
    clearActiveWorkspaceContext();
    clearAllWorkspaceViewStates();
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    router.navigate({ to: "/auth", replace: true });
  }

  const guardedNavigate = (to: string, label: string) => {
    const go = () => {
      void navigate({ to: to as any });
    };
    if (actions) {
      actions.guardNavigation(label, go);
    } else {
      go();
    }
  };

  const navInvoke = (opts: unknown) => {
    void navigate(opts as any);
  };

  const handleNewCompany = () => {
    openNewCompanyCommand({
      navigate: navInvoke,
      ...(actions?.guardNavigation ? { guardNavigation: actions.guardNavigation } : {}),
      actionLabel: "إضافة شركة جديدة",
    });
  };

  const handleNewClient = (companyId?: string | null) => {
    openNewClientCommand({
      navigate: navInvoke,
      ...(companyId ? { companyId } : {}),
      ...(actions?.guardNavigation ? { guardNavigation: actions.guardNavigation } : {}),
      actionLabel: "إضافة عميل جديد",
    });
  };

  const handleNewProject = (companyId?: string | null, clientId?: string | null) => {
    openNewProjectCommand({
      navigate: navInvoke,
      ...(companyId ? { companyId } : {}),
      ...(clientId ? { clientId } : {}),
      ...(actions?.guardNavigation ? { guardNavigation: actions.guardNavigation } : {}),
      actionLabel: "إضافة مشروع جديد",
    });
  };

  const activeCompanyRecord = activeCompanyId
    ? companiesList.find((c) => c.id === activeCompanyId) ?? null
    : null;

  const scopedProjects = useMemo(
    () => (activeCompanyId ? projects.filter((p) => p.company_id === activeCompanyId) : projects),
    [projects, activeCompanyId],
  );

  const isStandaloneCompare =
    pathname.startsWith("/boq-revision-compare") && searchParams.get("fullscreen") === "1";

  if (isStandaloneCompare) {
    return (
      <div dir={direction} className="h-screen w-screen overflow-auto bg-background text-foreground">
        {children}
      </div>
    );
  }

  return (
    <div dir={direction} className="flex min-h-screen w-full bg-background text-foreground">
      {/* Directional Hierarchical Sidebar (desktop) */}
      <aside
        dir={direction}
        className="sticky top-0 hidden md:flex h-screen w-68 shrink-0 flex-col border-e border-sidebar-border bg-sidebar"
      >
        <button
          type="button"
          onClick={() => guardedNavigate("/dashboard", t("nav.dashboard", "لوحة التحكم"))}
          aria-label={t("nav.dashboard", "الصفحة الرئيسية — لوحة التحكم")}
          className="flex h-14 w-full cursor-pointer items-center gap-2.5 border-b border-sidebar-border px-4 text-start transition-colors hover:bg-sidebar-accent/50"
        >
          <TaqdiriBrand />
        </button>

        {/* Top Company Switcher & Scoped Project Switcher */}
        <div className="space-y-1.5 border-b border-sidebar-border p-2">
          <CompanySwitcher companies={companiesList} projects={projects} />
          <ProjectSwitcher projects={projects} />
        </div>

        <nav className="flex-1 overflow-y-auto p-2 text-xs">
          <ul className="space-y-1">
            {/* 1. لوحة التحكم (Clean flat link) */}
            <li>
              <button
                type="button"
                onClick={() => guardedNavigate("/dashboard", t("nav.dashboard", "لوحة التحكم"))}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-start text-sm transition-colors",
                  pathname.startsWith("/dashboard")
                    ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                    : "text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <LayoutDashboard className="h-4 w-4 shrink-0" />
                <span className="truncate">{t("nav.dashboard", "لوحة التحكم")}</span>
              </button>
            </li>

            {/* 2. الشركات (Clean flat link + inline + button) */}
            <li>
              <div
                className={cn(
                  "flex items-center justify-between gap-1 rounded-md px-2.5 py-1.5 transition-colors",
                  pathname.startsWith("/companies")
                    ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                    : "text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <button
                  type="button"
                  onClick={() => guardedNavigate("/companies", "الشركات")}
                  className="flex flex-1 items-center gap-2 text-start text-sm"
                >
                  <Briefcase className="h-4 w-4 shrink-0" />
                  <span className="truncate">الشركات</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleNewCompany();
                  }}
                  aria-label="إضافة شركة"
                  title="إضافة شركة"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-primary dark:text-blue-400 hover:bg-background"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>

            {/* 3. العملاء (Clean flat link + inline + button) */}
            <li>
              <div
                className={cn(
                  "flex items-center justify-between gap-1 rounded-md px-2.5 py-1.5 transition-colors",
                  pathname.startsWith("/clients")
                    ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                    : "text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <button
                  type="button"
                  onClick={() => guardedNavigate("/clients", t("nav.clients", "العملاء"))}
                  className="flex flex-1 items-center gap-2 text-start text-sm"
                >
                  <Building2 className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t("nav.clients", "العملاء")}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleNewClient(activeCompanyId);
                  }}
                  aria-label="إضافة عميل"
                  title="إضافة عميل"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-primary dark:text-blue-400 hover:bg-background"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>

            {/* 4. المشاريع — Single Lazy-Expanded Hierarchical Tree (Company -> Client -> Project) */}
            <li>
              <div
                className={cn(
                  "flex items-center justify-between gap-1 rounded-md px-2.5 py-1.5 transition-colors",
                  pathname.startsWith("/projects")
                    ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                    : "text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <button
                  type="button"
                  onClick={() => guardedNavigate("/projects", t("nav.projects", "المشاريع"))}
                  className="flex flex-1 items-center gap-2 text-start text-sm"
                >
                  <FileText className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t("nav.projects", "المشاريع")}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleNewProject(activeCompanyId, null);
                  }}
                  aria-label="إضافة مشروع"
                  title="إضافة مشروع"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-primary dark:text-blue-400 hover:bg-background"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <TreeToggleArrow
                  isOpen={Boolean(expanded["projects"])}
                  onToggle={() => toggleNode("projects")}
                  direction={direction}
                  label="توسيع شجرة المشاريع"
                />
              </div>

              {unlinkedProjects.length > 0 && (
                <button
                  type="button"
                  onClick={() => guardedNavigate("/projects?needsLinking=1", "مشاريع بحاجة إلى ربط")}
                  className="mt-1 flex w-full items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-start text-[11px] font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/15"
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">مشاريع بحاجة إلى ربط</span>
                  </span>
                  <Badge variant="outline" className="h-4 border-amber-500/40 px-1.5 font-mono text-[10px]">
                    {unlinkedProjects.length}
                  </Badge>
                </button>
              )}

              {expanded["projects"] && (
                <div className="mt-1 space-y-0.5 border-s border-border/60 ms-3 ps-2">
                  {activeCompanyId && activeCompanyRecord ? (
                    /* Specific company selected -> collapses directly to Client -> Project */
                    <CompanyClientsBranch
                      companyId={activeCompanyRecord.id}
                      projects={projects}
                      expanded={expanded}
                      toggleNode={toggleNode}
                      direction={direction}
                      pathname={pathname}
                      onGuardedNavigate={guardedNavigate}
                      onAddClient={(cid) => handleNewClient(cid)}
                      onAddProject={(cid, clid) => handleNewProject(cid, clid)}
                    />
                  ) : companiesList.length === 0 ? (
                    <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
                      لا توجد شركات بعد —{" "}
                      <button
                        type="button"
                        onClick={handleNewCompany}
                        className="font-semibold text-primary dark:text-blue-400 hover:underline"
                      >
                        أضف شركة أولى
                      </button>
                    </div>
                  ) : (
                    /* All companies mode -> Company -> Client -> Project */
                    <ul className="space-y-0.5">
                      {companiesList.map((c) => {
                        const compKey = `tree:company:${c.id}`;
                        const compOpen = Boolean(expanded[compKey]);
                        return (
                          <li key={c.id}>
                            <div className="flex items-center justify-between gap-0.5 rounded px-2 py-1 hover:bg-sidebar-accent">
                              <button
                                type="button"
                                onClick={() => {
                                  switchActiveCompany(c.id, {
                                    currentProjectCompanyId:
                                      projects.find((p) => p.id === activeProjectId)?.company_id ??
                                      null,
                                    ...(actions?.guardNavigation
                                      ? { guardNavigation: actions.guardNavigation }
                                      : {}),
                                    queryClient,
                                    onAfterSwitch: () => {
                                      void navigate({ to: "/projects" as any });
                                    },
                                  });
                                }}
                                className="flex flex-1 items-center gap-1.5 truncate text-start text-[11px] font-medium"
                              >
                                <Building2 className="h-3 w-3 shrink-0 text-primary dark:text-blue-400" />
                                <span className="truncate">{c.name}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleNewClient(c.id);
                                }}
                                title={`إضافة عميل في ${c.name}`}
                                aria-label={`إضافة عميل في ${c.name}`}
                                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-primary dark:text-blue-400 hover:bg-background"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                              <TreeToggleArrow
                                isOpen={compOpen}
                                onToggle={() => toggleNode(compKey)}
                                direction={direction}
                                label={`توسيع ${c.name}`}
                              />
                            </div>
                            {compOpen && (
                              <CompanyClientsBranch
                                companyId={c.id}
                                projects={projects}
                                expanded={expanded}
                                toggleNode={toggleNode}
                                direction={direction}
                                pathname={pathname}
                                onGuardedNavigate={guardedNavigate}
                                onAddClient={(cid) => handleNewClient(cid)}
                                onAddProject={(cid, clid) => handleNewProject(cid, clid)}
                              />
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </li>

            {/* 5. عروض الأسعار */}
            <li>
              <div
                className={cn(
                  "flex items-center justify-between gap-1 rounded-md px-2.5 py-1.5 transition-colors",
                  pathname.startsWith("/resources")
                    ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                    : "text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <button
                  type="button"
                  onClick={() => guardedNavigate("/resources", "عروض الأسعار")}
                  className="flex flex-1 items-center gap-2 text-start text-sm"
                >
                  <Database className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t("nav.resources", "عروض الأسعار")}</span>
                </button>
                <TreeToggleArrow
                  isOpen={Boolean(expanded["resources"])}
                  onToggle={() => toggleNode("resources")}
                  direction={direction}
                  label="توسيع قائمة عروض الأسعار"
                />
              </div>

              {expanded["resources"] && (
                <ul className="mt-1 space-y-0.5 border-s border-border/60 ms-3 ps-2">
                  {RESOURCE_SUB_ITEMS.map((sub) => {
                    const SubIcon = sub.icon;
                    const isSubActive =
                      pathname.startsWith("/resources") &&
                      (urlTab === sub.tab || (sub.tab === "all" && !urlTab));
                    return (
                      <li key={sub.tab}>
                        <button
                          type="button"
                          onClick={() =>
                            guardedNavigate(`/resources?tab=${sub.tab}`, `عروض الأسعار — ${sub.label}`)
                          }
                          className={cn(
                            "flex w-full items-center gap-2 rounded px-2 py-1 text-start hover:bg-sidebar-accent",
                            isSubActive ? "text-primary dark:text-blue-300 font-medium" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <SubIcon className="h-3 w-3 shrink-0" />
                          <span>{sub.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>

            {/* 6. مكتبة نماذج البنود */}
            <li>
              <div
                className={cn(
                  "flex items-center justify-between gap-1 rounded-md px-2.5 py-1.5 transition-colors",
                  pathname.startsWith("/item-breakdown-library")
                    ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                    : "text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <button
                  type="button"
                  onClick={() =>
                    guardedNavigate("/item-breakdown-library", t("nav.itemBreakdownLibrary", "مكتبة نماذج البنود"))
                  }
                  className="flex flex-1 items-center gap-2 text-start text-sm"
                >
                  <Layers className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t("nav.itemBreakdownLibrary", "مكتبة نماذج البنود")}</span>
                </button>
                <TreeToggleArrow
                  isOpen={Boolean(expanded["libraries"])}
                  onToggle={() => toggleNode("libraries")}
                  direction={direction}
                  label="توسيع مكتبة نماذج البنود"
                />
              </div>

              {expanded["libraries"] && (
                <ul className="mt-1 space-y-0.5 border-s border-border/60 ms-3 ps-2">
                  {TEMPLATE_LIBRARY_SUB_ITEMS.map((sub) => {
                    const isSubActive =
                      pathname.startsWith("/item-breakdown-library") &&
                      (urlView === sub.view || (sub.view === "overview" && !urlView));
                    return (
                      <li key={sub.view}>
                        <button
                          type="button"
                          onClick={() =>
                            guardedNavigate(
                              `/item-breakdown-library?view=${sub.view}`,
                              t(sub.labelKey as any, sub.defaultLabel),
                            )
                          }
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-start hover:bg-sidebar-accent",
                            isSubActive ? "text-primary dark:text-blue-300 font-medium" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <span className="truncate">{t(sub.labelKey as any, sub.defaultLabel)}</span>
                          <Badge variant="secondary" className="h-4 px-1 text-[9px] font-mono">
                            {templateLibrarySummary.countsByView[sub.view]}
                          </Badge>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>

            {/* Secondary Workspace Links */}
            <li className="pt-2 mt-2 border-t border-sidebar-border/60" />
            {SECONDARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = pathname.startsWith(item.to);
              const label = t(item.translationKey, item.defaultLabel);
              return (
                <li key={item.to}>
                  <button
                    type="button"
                    onClick={() => guardedNavigate(item.to, label)}
                    className={cn(
                      "group flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-sm transition-colors text-start",
                      active
                        ? "bg-primary/15 text-primary dark:text-blue-300 ring-1 ring-primary/20 font-medium"
                        : "text-sidebar-foreground hover:bg-sidebar-accent",
                    )}
                  >
                    <div className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{label}</span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {!localDevelopment && (
          <div className="border-t border-sidebar-border p-3">
            <div className="mb-2 flex items-center gap-2 rounded-md bg-muted/50 px-2.5 py-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary dark:text-blue-300">
                {email.charAt(0).toUpperCase() || "U"}
              </div>
              <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate text-xs font-medium text-sidebar-foreground">
                  {email || t("common.user", "مستخدم")}
                </div>
                <div className="text-[10px] text-muted-foreground">{t("common.pricingManager", "مدير التسعير")}</div>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSignOut}
              className="w-full justify-start gap-2 text-muted-foreground hover:text-foreground"
            >
              <LogOut className="h-4 w-4" />
              {t("nav.signOut", "تسجيل الخروج")}
            </Button>
          </div>
        )}
      </aside>

      {/* Main area */}
      <div dir={direction} className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-border bg-background/85 px-3 sm:px-6 backdrop-blur min-w-0">
          <div className="flex items-center gap-1.5 sm:gap-2 flex-1 min-w-0 max-w-md">
            <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden shrink-0" aria-label="فتح القائمة">
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent
                side={direction === "rtl" ? "right" : "left"}
                dir={direction}
                className="w-72 p-3 overflow-y-auto"
              >
                <SheetTitle className="sr-only">{t("nav.brand", "تقديري")}</SheetTitle>
                <SheetDescription className="sr-only">{t("nav.dashboard", "لوحة التحكم")}</SheetDescription>
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    guardedNavigate("/dashboard", t("nav.dashboard", "لوحة التحكم"));
                  }}
                  aria-label={t("nav.dashboard", "الصفحة الرئيسية — لوحة التحكم")}
                  className="mb-3 flex w-full cursor-pointer items-center gap-2 border-b border-border pb-3 text-start transition-opacity hover:opacity-85"
                >
                  <TaqdiriBrand />
                </button>
                <div className="mb-3 space-y-1.5">
                  <CompanySwitcher
                    companies={companiesList}
                    projects={projects}
                    onNavigateDone={() => setMobileNavOpen(false)}
                  />
                  <ProjectSwitcher projects={projects} />
                </div>
                <div className="space-y-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false);
                      guardedNavigate("/dashboard", "لوحة التحكم");
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-start hover:bg-accent"
                  >
                    <LayoutDashboard className="h-4 w-4" /> <span>{t("nav.dashboard", "لوحة التحكم")}</span>
                  </button>
                  <div className="flex items-center justify-between rounded-md px-1 hover:bg-accent">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        guardedNavigate("/companies", "الشركات");
                      }}
                      className="flex flex-1 items-center gap-2 px-2 py-2 text-start"
                    >
                      <Briefcase className="h-4 w-4" /> <span>الشركات</span>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-primary dark:text-blue-400"
                      onClick={() => {
                        setMobileNavOpen(false);
                        handleNewCompany();
                      }}
                      aria-label="إضافة شركة"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <div className="flex items-center justify-between rounded-md px-1 hover:bg-accent">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        guardedNavigate("/clients", "العملاء");
                      }}
                      className="flex flex-1 items-center gap-2 px-2 py-2 text-start"
                    >
                      <Building2 className="h-4 w-4" /> <span>{t("nav.clients", "العملاء")}</span>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-primary dark:text-blue-400"
                      onClick={() => {
                        setMobileNavOpen(false);
                        handleNewClient(activeCompanyId);
                      }}
                      aria-label="إضافة عميل"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <div className="flex items-center justify-between rounded-md px-1 hover:bg-accent">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        guardedNavigate("/projects", "المشاريع");
                      }}
                      className="flex flex-1 items-center gap-2 px-2 py-2 text-start"
                    >
                      <FileText className="h-4 w-4" /> <span>{t("nav.projects", "المشاريع")}</span>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-primary dark:text-blue-400"
                      onClick={() => {
                        setMobileNavOpen(false);
                        handleNewProject(activeCompanyId, null);
                      }}
                      aria-label="إضافة مشروع"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  {unlinkedProjects.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        guardedNavigate("/projects?needsLinking=1", "مشاريع بحاجة إلى ربط");
                      }}
                      className="flex w-full items-center justify-between rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-start text-amber-800 dark:text-amber-300"
                    >
                      <span>مشاريع بحاجة إلى ربط</span>
                      <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                        {unlinkedProjects.length}
                      </Badge>
                    </button>
                  )}
                  <div className="space-y-0.5 rounded-md border border-border/60 p-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        guardedNavigate("/resources", "عروض الأسعار");
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start font-medium hover:bg-accent"
                    >
                      <Database className="h-4 w-4 text-primary" /> <span>{t("nav.resources", "عروض الأسعار")}</span>
                    </button>
                    <div className="ms-3 space-y-0.5 border-s border-border/60 ps-2">
                      {RESOURCE_SUB_ITEMS.slice(0, 5).map((sub) => (
                        <button
                          key={`mob-res-${sub.tab}`}
                          type="button"
                          onClick={() => {
                            setMobileNavOpen(false);
                            guardedNavigate(`/resources?tab=${sub.tab}`, sub.label);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1 text-start text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <span className="truncate">{sub.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-0.5 rounded-md border border-border/60 p-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        guardedNavigate("/item-breakdown-library", t("nav.itemBreakdownLibrary", "مكتبة نماذج البنود"));
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start font-medium hover:bg-accent"
                    >
                      <Layers className="h-4 w-4 text-primary" />
                      <span>{t("nav.itemBreakdownLibrary", "مكتبة نماذج البنود")}</span>
                    </button>
                    <div className="ms-3 space-y-0.5 border-s border-border/60 ps-2">
                      {TEMPLATE_LIBRARY_SUB_ITEMS.map((sub) => (
                        <button
                          key={`mob-lib-${sub.view}`}
                          type="button"
                          onClick={() => {
                            setMobileNavOpen(false);
                            guardedNavigate(
                              `/item-breakdown-library?view=${sub.view}`,
                              t(sub.labelKey as any, sub.defaultLabel),
                            );
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-start text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <span className="truncate">{t(sub.labelKey as any, sub.defaultLabel)}</span>
                          <Badge variant="secondary" className="h-4 px-1 text-[9px] font-mono">
                            {templateLibrarySummary.countsByView[sub.view]}
                          </Badge>
                        </button>
                      ))}
                    </div>
                  </div>
                  {SECONDARY_NAV_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const label = t(item.translationKey, item.defaultLabel);
                    return (
                      <button
                        key={`mob-${item.to}`}
                        type="button"
                        onClick={() => {
                          setMobileNavOpen(false);
                          guardedNavigate(item.to, label);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-start hover:bg-accent"
                      >
                        <Icon className="h-4 w-4" /> <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </SheetContent>
            </Sheet>
            <GlobalHeaderSearch projects={scopedProjects} onNavigate={guardedNavigate} />
          </div>

          {/* Global Save & Refresh + Theme Toggle + Language Switcher */}
          <div className="flex items-center gap-2">
            {actions && (
              <div className="flex items-center gap-1.5 me-1">
                {actions.lastSavedAt && (
                  <span className="hidden lg:inline text-[11px] text-muted-foreground">
                    آخر حفظ: {actions.lastSavedAt.toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
                <Button
                  size="sm"
                  variant={actions.config?.isDirty ? "default" : "outline"}
                  className="h-8 gap-1.5"
                  disabled={
                    actions.isSaving ||
                    (actions.config?.hasEditableState === false && !actions.config?.isDirty)
                  }
                  onClick={() => void actions.triggerSave()}
                  title="حفظ تعديلات الصفحة الحالية"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{actions.isSaving ? "جاري الحفظ…" : "حفظ"}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5"
                  disabled={actions.isRefreshing}
                  onClick={() => void actions.triggerRefresh()}
                  title="تحديث بيانات الصفحة الحالية"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", actions.isRefreshing && "animate-spin")} />
                  <span className="hidden sm:inline">{actions.isRefreshing ? "جاري التحديث…" : "تحديث"}</span>
                </Button>
              </div>
            )}

            <Badge
              variant="outline"
              className="hidden h-7 gap-1.5 border-primary/30 bg-primary/10 text-primary dark:text-blue-300 lg:flex"
            >
              <Sparkles className="h-3 w-3" />
              {t("nav.aiAssistant", "مساعد الذكاء الاصطناعي")}
            </Badge>
            <Badge variant="outline" className="hidden h-7 gap-1.5 border-border/60 xl:flex">
              <Building2 className="h-3 w-3" />
              {t("nav.saudiMarket", "السوق السعودي")}
            </Badge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "التبديل إلى الوضع الفاتح" : "التبديل إلى الوضع الداكن"}
              title={theme === "dark" ? "الوضع الفاتح" : "الوضع الداكن"}
              className="h-8 gap-1.5 px-2.5 text-xs"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{theme === "dark" ? "فاتح" : "داكن"}</span>
            </Button>
            <Select value={dirOverride} onValueChange={(v) => handleDirOverrideChange(v as "auto" | "rtl" | "ltr")}>
              <SelectTrigger
                className="h-8 w-[108px] text-[11px] bg-background"
                title="اتجاه العرض العام للمنصة"
                aria-label="اتجاه العرض العام للمنصة"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">تلقائي</SelectItem>
                <SelectItem value="rtl">عربي RTL</SelectItem>
                <SelectItem value="ltr">LTR English</SelectItem>
              </SelectContent>
            </Select>
            <LanguageSwitcher />
          </div>
        </header>

        <ContextBar pathname={pathname} />

        <main className="flex-1 overflow-auto">{children}</main>
      </div>

      {/* Pending Unsaved Changes Guard Dialog */}
      <Dialog
        open={Boolean(actions?.pendingDirtyPrompt)}
        onOpenChange={(open) => {
          if (!open) void actions?.resolveDirtyPrompt("cancel");
        }}
      >
        <DialogContent dir={direction} className="max-w-md">
          <DialogHeader>
            <DialogTitle>تغييرات غير محفوظة</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed pt-1">
              يوجد تعديلات معلّقة في هذه الصفحة قبل تنفيذ ({actions?.pendingDirtyPrompt?.actionLabel}). ماذا تفضل؟
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void actions?.resolveDirtyPrompt("cancel")}
            >
              متابعة التحرير
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void actions?.resolveDirtyPrompt("discard")}
            >
              تجاهل التعديلات
            </Button>
            <Button
              size="sm"
              onClick={() => void actions?.resolveDirtyPrompt("save_and_proceed")}
            >
              حفظ ثم متابعة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <WorkspaceActionsProvider>
      <AppShellInner>{children}</AppShellInner>
    </WorkspaceActionsProvider>
  );
}
