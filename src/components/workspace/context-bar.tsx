import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  Layers,
  Lock,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { isLocalDevelopment } from "@/lib/local-development";
import { estimationClient } from "@/lib/estimation-client";
import {
  useActiveCompanyId,
  useActiveProjectId,
  useActiveRevisionId,
  useActiveTenderId,
} from "@/lib/active-project";
import { formatRevLabel, isRevisionFrozen } from "@/lib/boq-revisions/scope";
import type { BoqRevisionState } from "@/lib/boq-revisions/types";
import { listAuthorizedCompanies } from "@/lib/workspace-company-service";
import { useLanguage } from "@/lib/i18n";

export const CONTEXT_BAR_ROUTE_PREFIXES = [
  "/boq",
  "/price-analysis",
  "/financial",
  "/boq-revisions",
  "/boq-revision-compare",
  "/tender-assurance",
  "/pricing-intelligence",
  "/resources",
] as const;

export function shouldShowContextBar(pathname: string): boolean {
  return CONTEXT_BAR_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

type ContextProjectRow = {
  id: string;
  name: string;
  code?: string | null;
  company_id?: string | null;
  company_name?: string | null;
  client_id?: string | null;
  client_name?: string | null;
  company_client_link_id?: string | null;
};

type ContextRevisionRow = {
  id: string;
  rev_no: number;
  state: BoqRevisionState;
  tender_id?: string | null;
};

export function ContextBar({ pathname }: { pathname: string }) {
  const visible = shouldShowContextBar(pathname);
  const { direction } = useLanguage();
  const activeCompanyId = useActiveCompanyId();
  const activeProjectId = useActiveProjectId();
  const activeTenderId = useActiveTenderId();
  const activeRevisionId = useActiveRevisionId();

  const { data: companies = [] } = useQuery({
    queryKey: ["companies"],
    enabled: visible,
    queryFn: () => listAuthorizedCompanies(),
  });

  const { data: activeProject = null } = useQuery({
    queryKey: ["context-bar-project", activeProjectId],
    enabled: visible && Boolean(activeProjectId),
    queryFn: async () => {
      if (!activeProjectId) return null;
      const { data, error } = await estimationClient
        .from("projects")
        .select(
          "id, name, code, company_id, company_name, client_id, client_name, company_client_link_id",
        )
        .eq("id", activeProjectId)
        .maybeSingle();
      if (error) return null;
      return (data as unknown) as ContextProjectRow | null;
    },
  });

  const { data: activeRevision = null } = useQuery({
    queryKey: ["context-bar-revision", activeProjectId, activeTenderId, activeRevisionId],
    enabled: visible && Boolean(activeProjectId) && !isLocalDevelopment(),
    queryFn: async () => {
      if (!activeProjectId) return null;
      try {
        if (activeRevisionId) {
          const { data } = await estimationClient
            .from("boq_revisions")
            .select("id, rev_no, state, tender_id")
            .eq("id", activeRevisionId)
            .maybeSingle();
          if (data) return (data as unknown) as ContextRevisionRow;
        }

        let query = estimationClient
          .from("boq_revisions")
          .select("id, rev_no, state, tender_id")
          .eq("project_id", activeProjectId)
          .order("rev_no", { ascending: false });
        query = activeTenderId
          ? query.eq("tender_id", activeTenderId)
          : query.is("tender_id", null);
        const { data } = await query;
        const rows = ((data as unknown) as ContextRevisionRow[] | null) ?? [];
        return rows[0] ?? null;
      } catch {
        return null;
      }
    },
  });

  if (!visible) return null;

  const resolvedCompanyId = activeProject?.company_id ?? activeCompanyId ?? null;
  const resolvedCompany = resolvedCompanyId
    ? companies.find((c) => c.id === resolvedCompanyId)
    : null;
  const companyLabel =
    resolvedCompany?.name ??
    activeProject?.company_name?.trim() ??
    (activeCompanyId ? "شركة مختارة" : "جميع الشركات");

  const clientLabel = activeProject?.client_name?.trim() || "غير محدد";
  const projectLabel = activeProject?.name?.trim() || "لم يُختر مشروع";
  const revLabel = activeRevision
    ? formatRevLabel(activeRevision.rev_no)
    : activeProject
      ? "REV.00 (أساسي)"
      : "—";

  const isProjectUnlinked = Boolean(
    activeProject &&
      (!activeProject.company_id ||
        !activeProject.client_id ||
        !activeProject.company_client_link_id),
  );
  const isFrozen = Boolean(activeRevision && isRevisionFrozen(activeRevision.state));
  const isCompanyMismatch = Boolean(
    activeCompanyId &&
      activeProject?.company_id &&
      activeProject.company_id !== activeCompanyId,
  );

  const SeparatorIcon = direction === "rtl" ? ChevronLeft : ChevronRight;

  return (
    <div
      dir={direction}
      aria-label="شريط السياق النشط"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/85 px-3 py-2 text-xs backdrop-blur-sm sm:px-6"
    >
      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        {/* Company */}
        <Link
          to="/companies"
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent"
        >
          <Building2 className="h-3.5 w-3.5 shrink-0 text-primary dark:text-blue-400" />
          <span className="max-w-[160px] truncate">{companyLabel}</span>
        </Link>

        <SeparatorIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />

        {/* Client */}
        {activeProject?.client_id ? (
          <Link
            to="/clients/$clientId"
            params={{ clientId: activeProject.client_id }}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent"
          >
            <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-[160px] truncate">{clientLabel}</span>
          </Link>
        ) : (
          <Link
            to="/clients"
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
          >
            <Users className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[160px] truncate">{clientLabel}</span>
          </Link>
        )}

        <SeparatorIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />

        {/* Project */}
        {activeProject ? (
          <Link
            to="/projects/$projectId"
            params={{ projectId: activeProject.id }}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 font-semibold text-foreground transition-colors hover:border-primary/40 hover:bg-accent"
          >
            <FolderKanban className="h-3.5 w-3.5 shrink-0 text-primary dark:text-blue-400" />
            <span className="max-w-[200px] truncate">{projectLabel}</span>
            {activeProject.code ? (
              <span className="font-mono text-[10px] text-muted-foreground">
                ({activeProject.code})
              </span>
            ) : null}
          </Link>
        ) : (
          <Link
            to="/projects"
            className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1 text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
          >
            <FolderKanban className="h-3.5 w-3.5 shrink-0" />
            <span>{projectLabel}</span>
          </Link>
        )}

        <SeparatorIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />

        {/* Revision (REV) */}
        <Link
          to="/boq-revisions"
          className="inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-primary/10 px-2 py-1 font-mono text-[11px] font-semibold text-primary dark:text-blue-300 transition-colors hover:bg-primary/15"
        >
          <Layers className="h-3.5 w-3.5 shrink-0" />
          <span>{revLabel}</span>
        </Link>
      </div>

      {/* Context state badges */}
      <div className="flex flex-wrap items-center gap-1.5">
        {isProjectUnlinked ? (
          <Link to="/projects" search={{ needsLinking: "1" } as any}>
            <Badge
              variant="outline"
              className="gap-1 border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300 hover:bg-amber-500/20"
            >
              <AlertTriangle className="h-3 w-3" />
              <span>غير مربوط بشركة/عميل</span>
            </Badge>
          </Link>
        ) : null}

        {isCompanyMismatch ? (
          <Badge
            variant="outline"
            className="gap-1 border-destructive/40 bg-destructive/10 text-[11px] text-destructive"
          >
            <AlertTriangle className="h-3 w-3" />
            <span>المشروع خارج الشركة المختارة</span>
          </Badge>
        ) : null}

        {isFrozen ? (
          <Badge
            variant="outline"
            className="gap-1 border-blue-500/40 bg-blue-500/10 text-[11px] text-blue-700 dark:text-blue-300"
          >
            <Lock className="h-3 w-3" />
            <span>إصدار معتمد / مجمد</span>
          </Badge>
        ) : null}
      </div>
    </div>
  );
}
