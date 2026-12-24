import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { Building2 } from "lucide-react";
import { fetchClientsWithStats } from "@/lib/client-tender-service";
import { CompaniesManager } from "@/components/clients/companies-manager";
import { useRegisterPageActions } from "@/lib/workspace-page-actions";
import { useActiveCompanyId } from "@/lib/active-project";
import { resolveActiveWorkspaceContext } from "@/lib/workspace-company-service";
import {
  clearNewSearchParam,
  subscribeWorkspaceCommand,
} from "@/lib/workspace-nav-commands";

const companiesSearchSchema = z.object({
  companyId: z.string().optional(),
  company: z.string().optional(),
  new: z.union([z.string(), z.number()]).optional(),
  edit: z.union([z.string(), z.number()]).optional(),
});

export const Route = createFileRoute("/_authenticated/companies")({
  head: () => ({
    meta: [
      { title: "إدارة الشركات — تقديري" },
      { name: "description", content: "إدارة الشركات الجهات الدارسة وربط الملاك والمشاريع." },
    ],
  }),
  validateSearch: companiesSearchSchema,
  component: CompaniesPage,
});

function CompaniesPage() {
  const navigate = useNavigate();
  const { companyId: urlCompanyId, company, new: isNew, edit: isEdit } = Route.useSearch();
  const activeCompanyId = useActiveCompanyId();
  const [commandOpenNew, setCommandOpenNew] = useState(false);

  useEffect(() => {
    return subscribeWorkspaceCommand((cmd) => {
      if (cmd.type === "new-company") {
        setCommandOpenNew(true);
      }
    });
  }, []);

  useRegisterPageActions({
    pageKey: "companies",
    hasEditableState: true,
    queryKeys: [["companies"], ["clients"], ["projects"]],
  });

  const { data: workspaceCtx } = useQuery({
    queryKey: ["active-workspace-context"],
    queryFn: () => resolveActiveWorkspaceContext(),
  });

  const effectiveCompanyId = urlCompanyId ?? activeCompanyId ?? undefined;

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", workspaceCtx?.workspaceId ?? "auto", effectiveCompanyId ?? "all"],
    enabled: Boolean(workspaceCtx),
    queryFn: () =>
      fetchClientsWithStats({
        ...(workspaceCtx?.workspaceId ? { workspaceId: workspaceCtx.workspaceId } : {}),
        ...(effectiveCompanyId ? { companyId: effectiveCompanyId } : {}),
      }),
  });

  return (
    <div className="p-6 space-y-6 bg-background text-foreground">
      <div>
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
          <Building2 className="h-7 w-7 text-primary" />
          <span>الشركات (الجهات الدارسة)</span>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          إدارة الشركات التي تدرس المنصة المشاريع لصالحها، وربط العملاء والمشاريع التابعة لكل شركة.
        </p>
      </div>

      <CompaniesManager
        clients={clients}
        {...(effectiveCompanyId ? { selectedCompanyId: effectiveCompanyId } : {})}
        {...(company ? { selectedCompanyName: company } : {})}
        openNewCompany={Boolean(isNew) || commandOpenNew}
        openEditForSelected={Boolean(isEdit)}
        onDialogOpenChange={(kind, isOpen) => {
          if (!isOpen) {
            if (kind === "new") setCommandOpenNew(false);
            clearNewSearchParam({
              navigate: navigate as any,
              pathname: "/companies",
              keys: ["new", "edit", "newCompany", "editCompany"],
            });
          }
        }}
        onClearCompanyFilter={() =>
          void navigate({
            to: "/companies",
            search: {},
            replace: true,
          })
        }
      />
    </div>
  );
}
