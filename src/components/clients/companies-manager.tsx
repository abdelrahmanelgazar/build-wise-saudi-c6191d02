import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Plus,
  Pencil,
  Archive,
  UserPlus,
  FolderKanban,
  ExternalLink,
  Layers,
  X,
  AlertTriangle,
} from "lucide-react";
import { estimationClient } from "@/lib/estimation-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { toast } from "sonner";
import { fmtSAR } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { setActiveProjectId, useActiveCompanyId } from "@/lib/active-project";
import {
  archiveCompany,
  createClientAndLink,
  createProjectScoped,
  linkExistingClientToCompany,
  linkLegacyProject,
  listAuthorizedCompanies,
  listOrphanLegacyClients,
  listUnlinkedLegacyProjects,
  resolveActiveWorkspaceContext,
  type CompanyRecord,
} from "@/lib/workspace-company-service";
import { CompanyFormDialog } from "@/components/workspace/company-form-dialog";
import type { Client } from "@/types/client-tender";

export type CompanyRow = CompanyRecord;

interface ProjectRow {
  id: string;
  name: string;
  code?: string | null;
  workspace_id?: string | null;
  client_id: string | null;
  client_name: string | null;
  company_id: string | null;
  company_name: string | null;
  company_client_link_id?: string | null;
  estimated_value: number | null;
}

export interface CompaniesManagerProps {
  clients: Client[];
  selectedCompanyId?: string;
  selectedCompanyName?: string;
  openNewCompany?: boolean;
  openEditForSelected?: boolean;
  onClearCompanyFilter?: () => void;
  onDialogOpenChange?: (kind: "new" | "edit", open: boolean) => void;
}

export function CompaniesManager({
  clients,
  selectedCompanyId,
  selectedCompanyName,
  openNewCompany = false,
  openEditForSelected = false,
  onClearCompanyFilter,
  onDialogOpenChange,
}: CompaniesManagerProps) {
  const qc = useQueryClient();
  const { language } = useLanguage();
  const activeCompanyId = useActiveCompanyId();

  const [newCompanyOpen, setNewCompanyOpen] = useState(openNewCompany);
  const [editingCompany, setEditingCompany] = useState<CompanyRecord | null>(null);
  const [linkingCompany, setLinkingCompany] = useState<CompanyRecord | null>(null);

  // Link client + projects state
  const [clientMode, setClientMode] = useState<"existing" | "new">("existing");
  const [selectedClientId, setSelectedClientId] = useState("");
  const [newClientName, setNewClientName] = useState("");
  const [newClientSector, setNewClientSector] = useState("إنشاءات عامة");
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<string>>(new Set());
  const [newProjectTitle, setNewProjectTitle] = useState("");

  useEffect(() => {
    if (openNewCompany) setNewCompanyOpen(true);
  }, [openNewCompany]);

  const { data: workspaceCtx } = useQuery({
    queryKey: ["active-workspace-context"],
    queryFn: () => resolveActiveWorkspaceContext(),
  });

  const workspaceId = workspaceCtx?.workspaceId;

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

  const { data: projects = [] } = useQuery({
    queryKey: ["projects", workspaceId ?? "auto"],
    queryFn: async () => {
      let query = estimationClient
        .from("projects")
        .select(
          "id, name, code, workspace_id, client_id, client_name, company_id, company_name, company_client_link_id, estimated_value",
        )
        .order("created_at", { ascending: false });
      if (workspaceId) {
        query = query.eq("workspace_id", workspaceId);
      }
      const { data, error } = await query;
      if (error) return [] as ProjectRow[];
      return ((data as unknown) as ProjectRow[] | null) ?? [];
    },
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

  const effectiveCompanyFilterId = selectedCompanyId ?? (!selectedCompanyName ? activeCompanyId : null);

  const visibleCompanies = useMemo(() => {
    return companies.filter((c) => {
      if (effectiveCompanyFilterId) return c.id === effectiveCompanyFilterId;
      if (selectedCompanyName) return c.name === selectedCompanyName;
      return true;
    });
  }, [companies, effectiveCompanyFilterId, selectedCompanyName]);

  const projectsByCompanyId = useMemo(() => {
    const map = new Map<
      string,
      {
        projects: ProjectRow[];
        owners: Map<string, { ownerName: string; clientId: string | null; projects: ProjectRow[] }>;
      }
    >();

    for (const c of companies) {
      map.set(c.id, { projects: [], owners: new Map() });
    }

    for (const p of projects) {
      if (!p.company_id || !map.has(p.company_id)) continue;
      const entry = map.get(p.company_id)!;
      entry.projects.push(p);
      const ownerName = (p.client_name || "عميل غير محدد").trim();
      const ownerKey = p.client_id || ownerName;
      if (!entry.owners.has(ownerKey)) {
        entry.owners.set(ownerKey, { ownerName, clientId: p.client_id, projects: [] });
      }
      entry.owners.get(ownerKey)!.projects.push(p);
    }

    return map;
  }, [companies, projects]);

  useEffect(() => {
    if (openEditForSelected) {
      const target =
        companies.find((c) =>
          effectiveCompanyFilterId
            ? c.id === effectiveCompanyFilterId
            : selectedCompanyName
              ? c.name === selectedCompanyName
              : false,
        ) ?? null;
      if (target) {
        setEditingCompany(target);
      }
    }
  }, [openEditForSelected, companies, effectiveCompanyFilterId, selectedCompanyName]);

  const invalidateAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["companies"] }),
      qc.invalidateQueries({ queryKey: ["authorized-companies"] }),
      qc.invalidateQueries({ queryKey: ["projects"] }),
      qc.invalidateQueries({ queryKey: ["clients"] }),
      qc.invalidateQueries({ queryKey: ["unlinked-legacy-projects"] }),
      qc.invalidateQueries({ queryKey: ["orphan-legacy-clients"] }),
      qc.invalidateQueries({ queryKey: ["project-switcher-projects"] }),
      qc.invalidateQueries({ queryKey: ["dashboard-projects"] }),
    ]);
  };

  const archiveCompanyMut = useMutation({
    mutationFn: async (comp: CompanyRecord) => {
      return archiveCompany(comp.id);
    },
    onSuccess: async () => {
      toast.success("تمت أرشفة الشركة بنجاح مع الحفاظ على سجلات المشاريع والأسعار التاريخية.");
      await invalidateAll();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const linkClientAndProjectsMut = useMutation({
    mutationFn: async () => {
      if (!linkingCompany) return;

      let targetClientId = selectedClientId;
      let linkId = "";

      if (clientMode === "new") {
        const trimmedClient = newClientName.trim();
        if (!trimmedClient) throw new Error("يرجى إدخال اسم العميل (المالك)");
        const res = await createClientAndLink({
          workspaceId: linkingCompany.workspace_id,
          companyId: linkingCompany.id,
          name: trimmedClient,
          type: "private",
          sector: newClientSector.trim() || "إنشاءات عامة",
        });
        targetClientId = res.client.id;
        linkId = res.link.id;
      } else {
        if (!targetClientId) throw new Error("اختر عميلاً أو أنشئ عميلاً جديداً");
        const link = await linkExistingClientToCompany({
          workspaceId: linkingCompany.workspace_id,
          companyId: linkingCompany.id,
          clientId: targetClientId,
        });
        linkId = link.id;
      }

      for (const pid of selectedProjectIds) {
        await linkLegacyProject({
          projectId: pid,
          companyId: linkingCompany.id,
          clientId: targetClientId,
        });
      }

      if (newProjectTitle.trim()) {
        await createProjectScoped({
          name: newProjectTitle.trim(),
          workspaceId: linkingCompany.workspace_id,
          companyId: linkingCompany.id,
          clientId: targetClientId,
          companyClientLinkId: linkId,
          status: "studying",
        });
      }
    },
    onSuccess: async () => {
      toast.success("تم ربط العميل ومشاريعه بالشركة بنجاح");
      setLinkingCompany(null);
      setSelectedProjectIds(new Set());
      setNewClientName("");
      setNewProjectTitle("");
      await invalidateAll();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const hasActiveFilter = Boolean(selectedCompanyName || effectiveCompanyFilterId);
  const activeFilterLabel = useMemo(() => {
    if (selectedCompanyName) return selectedCompanyName;
    if (effectiveCompanyFilterId) {
      return companies.find((c) => c.id === effectiveCompanyFilterId)?.name ?? "الشركة النشطة";
    }
    return null;
  }, [selectedCompanyName, effectiveCompanyFilterId, companies]);

  return (
    <div className="space-y-4">
      {(unlinkedProjects.length > 0 || orphanClients.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
          <div className="flex items-center gap-2.5 text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              يوجد{" "}
              {unlinkedProjects.length > 0 && (
                <strong>{unlinkedProjects.length} مشروع بحاجة إلى ربط</strong>
              )}
              {unlinkedProjects.length > 0 && orphanClients.length > 0 && " و "}
              {orphanClients.length > 0 && (
                <strong>{orphanClients.length} عميل غير مرتبط بشركة</strong>
              )}
              {" "}لإكمال الربط بالشركات والعملاء.
            </span>
          </div>
          <Link to="/projects" search={{ needsLinking: "1" } as any}>
            <Button size="sm" variant="outline" className="h-7 text-xs border-amber-500/40 bg-background">
              مراجعة «مشاريع بحاجة إلى ربط»
            </Button>
          </Link>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
        <div className="flex items-center gap-2.5">
          <Layers className="h-5 w-5 text-primary" />
          <div>
            <h2 className="text-base font-bold text-foreground">
              {activeFilterLabel ? `شركة: ${activeFilterLabel}` : "إدارة الشركات (الجهات الدارسة) وعملائها"}
            </h2>
            <p className="text-xs text-muted-foreground">
              أضف شركة، عدّل بياناتها ونسبها الافتراضية، أرشفها بأمان، أو اربط بها عملاء ومشاريع.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasActiveFilter && onClearCompanyFilter && (
            <Button
              size="sm"
              variant="outline"
              onClick={onClearCompanyFilter}
              className="gap-1.5"
            >
              <X className="h-3.5 w-3.5" />
              عرض عام (كل الشركات)
            </Button>
          )}
          <Button
            size="sm"
            disabled={workspaceCtx ? !workspaceCtx.canCreateCompany : false}
            onClick={() => {
              setNewCompanyOpen(true);
              onDialogOpenChange?.("new", true);
            }}
            className="gap-1.5"
          >
            <Plus className="h-4 w-4" />
            إضافة شركة جديدة
          </Button>
        </div>
      </div>

      {/* Companies Grid */}
      {visibleCompanies.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center space-y-3">
          <Building2 className="mx-auto h-10 w-10 text-muted-foreground opacity-40" />
          <div className="text-sm font-semibold text-foreground">
            لا توجد شركات مسجلة في هذا النطاق بعد
          </div>
          <p className="text-xs text-muted-foreground">
            أنشئ شركتك الأولى للبدء في ربط العملاء والمشاريع وعروض الأسعار المستقلة.
          </p>
          <Button
            size="sm"
            onClick={() => setNewCompanyOpen(true)}
            disabled={workspaceCtx ? !workspaceCtx.canCreateCompany : false}
            className="gap-1.5"
          >
            <Plus className="h-4 w-4" />
            إضافة شركة جديدة
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {visibleCompanies.map((comp) => {
            const compEntry = projectsByCompanyId.get(comp.id);
            const compProjects = compEntry?.projects ?? [];
            const ownersList = Array.from(compEntry?.owners.values() ?? []);
            const totalVal = compProjects.reduce((s, p) => s + Number(p.estimated_value ?? 0), 0);

            return (
              <Card key={comp.id} className="border-border bg-card">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Building2 className="h-4 w-4" />
                      </div>
                      <div>
                        <CardTitle className="text-base font-bold text-foreground flex items-center gap-2">
                          <span>{comp.name}</span>
                          {comp.code && (
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {comp.code}
                            </Badge>
                          )}
                        </CardTitle>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {ownersList.length} عميل/مالك · {compProjects.length} مشروع ·{" "}
                          {fmtSAR(totalVal, language)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs gap-1"
                        onClick={() => {
                          setLinkingCompany(comp);
                          setSelectedClientId(clients[0]?.id ?? "");
                        }}
                      >
                        <UserPlus className="h-3.5 w-3.5 text-primary" />
                        <span>إضافة عميل ومشاريع</span>
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        title="تعديل بيانات الشركة"
                        onClick={() => {
                          setEditingCompany(comp);
                          onDialogOpenChange?.("edit", true);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        title="أرشفة الشركة"
                        onClick={() => {
                          if (
                            confirm(
                              `هل أنت متأكد من أرشفة شركة "${comp.name}"؟ تبقى جميع المشاريع والأسعار التاريخية محفوظة ومحمية.`,
                            )
                          ) {
                            archiveCompanyMut.mutate(comp);
                          }
                        }}
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-2.5 pt-0">
                  {ownersList.length === 0 ? (
                    <div className="rounded-md border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                      لا يوجد عملاء أو مشاريع مرتبطة بهذه الشركة بعد.
                    </div>
                  ) : (
                    ownersList.map((owner) => (
                      <div
                        key={owner.ownerName}
                        className="rounded-md border border-border bg-muted/30 p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                          <span>{owner.ownerName}</span>
                          {owner.clientId && (
                            <Link
                              to="/clients/$clientId"
                              params={{ clientId: owner.clientId }}
                              search={{ companyId: comp.id } as any}
                              className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline font-normal"
                            >
                              ملف العميل <ExternalLink className="h-3 w-3" />
                            </Link>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {owner.projects.map((p) => (
                            <Link
                              key={p.id}
                              to="/projects/$projectId"
                              params={{ projectId: p.id }}
                              onClick={() => setActiveProjectId(p.id)}
                            >
                              <Badge
                                variant="secondary"
                                className="gap-1 text-[11px] hover:bg-primary/15 hover:text-primary cursor-pointer"
                              >
                                <FolderKanban className="h-3 w-3" />
                                {p.name}
                              </Badge>
                            </Link>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Company Dialog */}
      <CompanyFormDialog
        open={newCompanyOpen}
        onOpenChange={(next) => {
          setNewCompanyOpen(next);
          if (!next) onDialogOpenChange?.("new", false);
        }}
        mode="create"
        {...(workspaceId ? { workspaceId } : {})}
      />

      {/* Edit Company Dialog */}
      <CompanyFormDialog
        open={Boolean(editingCompany)}
        onOpenChange={(next) => {
          if (!next) {
            setEditingCompany(null);
            onDialogOpenChange?.("edit", false);
          }
        }}
        mode="edit"
        initialCompany={editingCompany}
        {...(workspaceId ? { workspaceId } : {})}
      />

      {/* Link Client & Projects to Company Dialog */}
      <Dialog
        open={Boolean(linkingCompany)}
        onOpenChange={(o) => {
          if (!o) setLinkingCompany(null);
        }}
      >
        <DialogContent dir="rtl" className="max-w-lg bg-card text-foreground border-border">
          <DialogHeader>
            <DialogTitle>إضافة عميل ومشاريع للشركة ({linkingCompany?.name})</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              اختر عميلاً حالياً أو أنشئ عميلاً جديداً، واربط به مشاريع غير مربوطة أو أنشئ مشروعاً جديداً.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2 text-xs">
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={clientMode === "existing" ? "default" : "outline"}
                onClick={() => setClientMode("existing")}
              >
                اختيار عميل حالي
              </Button>
              <Button
                type="button"
                size="sm"
                variant={clientMode === "new" ? "default" : "outline"}
                onClick={() => setClientMode("new")}
              >
                إنشاء عميل جديد
              </Button>
            </div>

            {clientMode === "existing" ? (
              <div className="space-y-1.5">
                <Label>العميل (المالك)</Label>
                <Select value={selectedClientId} onValueChange={setSelectedClientId}>
                  <SelectTrigger>
                    <SelectValue placeholder="اختر عميلاً…" />
                  </SelectTrigger>
                  <SelectContent>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} ({c.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>اسم العميل الجديد</Label>
                  <Input
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    placeholder="مثال: وزارة الصحة / شركة المطور"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>القطاع</Label>
                  <Input
                    value={newClientSector}
                    onChange={(e) => setNewClientSector(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>ربط مشاريع قائمة أو غير مربوطة بهذا العميل والشركة</Label>
              <div className="max-h-40 overflow-y-auto rounded-md border border-border p-2 space-y-1.5">
                {projects.length === 0 ? (
                  <div className="text-muted-foreground text-center py-2">لا توجد مشاريع قائمة</div>
                ) : (
                  projects.map((p) => {
                    const checked = selectedProjectIds.has(p.id);
                    return (
                      <label
                        key={p.id}
                        className="flex items-center gap-2 cursor-pointer hover:bg-muted/40 rounded px-1.5 py-1"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) => {
                            const next = new Set(selectedProjectIds);
                            if (v) next.add(p.id);
                            else next.delete(p.id);
                            setSelectedProjectIds(next);
                          }}
                        />
                        <span className="flex-1 truncate font-medium">{p.name}</span>
                        <span className="text-[10px] text-muted-foreground">
                          {p.company_name || "بحاجة إلى ربط"}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>أو إنشاء مشروع جديد مباشرة داخل الشركة (اختياري)</Label>
              <Input
                value={newProjectTitle}
                onChange={(e) => setNewProjectTitle(e.target.value)}
                placeholder="اكتب اسم المشروع الجديد لإنشائه وربطه تلقائياً…"
              />
            </div>

            {selectedProjectIds.size > 0 && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1 text-[11px]">
                <div className="font-semibold text-amber-800 dark:text-amber-200">
                  معاينة أثر الربط ({selectedProjectIds.size} مشروع محدد):
                </div>
                {projects
                  .filter((p) => selectedProjectIds.has(p.id))
                  .map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 text-muted-foreground"
                    >
                      <span className="truncate font-medium text-foreground">{p.name}</span>
                      <span className="shrink-0">
                        {p.company_name || "غير مربوط"} ←{" "}
                        <strong className="text-primary">{linkingCompany?.name}</strong>
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setLinkingCompany(null)}>
              إلغاء
            </Button>
            <Button
              size="sm"
              disabled={linkClientAndProjectsMut.isPending}
              onClick={() => linkClientAndProjectsMut.mutate()}
            >
              {linkClientAndProjectsMut.isPending ? "جاري الربط…" : "حفظ وربط بالشركة"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
