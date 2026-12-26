import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronsUpDown,
  FolderPlus,
  Loader2,
  Plus,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useActiveCompanyId, setActiveProjectId } from "@/lib/active-project";
import {
  createProjectScoped,
  listAuthorizedCompanies,
  listCompanyClientLinks,
  resolveActiveWorkspaceContext,
  type CompanyClientLinkRecord,
  type CompanyRecord,
} from "@/lib/workspace-company-service";
import { CompanyFormDialog } from "@/components/workspace/company-form-dialog";
import { NewClientDialog } from "@/components/clients/new-client-dialog";
import type { Database } from "@/integrations/supabase/types";
import { cn } from "@/lib/utils";

type ProjectStatus = Database["public"]["Enums"]["project_status"];

const STATUS_OPTIONS: Array<{ value: ProjectStatus; label: string }> = [
  { value: "studying", label: "قيد الدراسة" },
  { value: "submitted_to_medial_man", label: "مُرسل للوسيط (GM)" },
  { value: "submitted_to_client", label: "مُرسل للعميل" },
  { value: "waiting_for_reply", label: "بانتظار الرد" },
  { value: "inquiries_sent", label: "استفسارات للعميل" },
  { value: "answers_received", label: "ردود مستلمة - دراسة" },
  { value: "on_hold", label: "مُعلّق" },
  { value: "client_rejected", label: "رفض العميل" },
  { value: "construction_ongoing", label: "تنفيذ جاري" },
  { value: "construction_complete", label: "تنفيذ مكتمل" },
  { value: "finished", label: "منتهي" },
  { value: "closed", label: "مغلق" },
];

const SCOPE_OPTIONS = ["Turnkey", "Civil", "MEP", "Finishing", "Infrastructure", "Other"];
const CONTRACT_OPTIONS = ["Re-Measured", "Lump sum"];

export interface ProjectFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCompanyId?: string | null;
  defaultClientId?: string | null;
  workspaceId?: string;
  onSaved?: (project: Record<string, any>) => void;
}

interface ProjectDraftState {
  project_no: string;
  code: string;
  name: string;
  location: string;
  area: string;
  scope_of_work: string;
  contract_type: string;
  tender_entry_date: string;
  last_submit_date: string;
  last_rfi_date: string;
  duration: string;
  status: ProjectStatus;
  estimatedValue: string;
  budget: string;
  note: string;
  notes: string;
}

const EMPTY_PROJECT_DRAFT: ProjectDraftState = {
  project_no: "",
  code: "",
  name: "",
  location: "",
  area: "",
  scope_of_work: "Turnkey",
  contract_type: "Re-Measured",
  tender_entry_date: "",
  last_submit_date: "",
  last_rfi_date: "",
  duration: "24 شهر",
  status: "studying",
  estimatedValue: "",
  budget: "",
  note: "",
  notes: "",
};

export function ProjectFormDialog({
  open,
  onOpenChange,
  defaultCompanyId,
  defaultClientId,
  workspaceId: propWorkspaceId,
  onSaved,
}: ProjectFormDialogProps) {
  const qc = useQueryClient();
  const activeCompanyId = useActiveCompanyId();

  const [form, setForm] = useState<ProjectDraftState>(EMPTY_PROJECT_DRAFT);
  const [companyId, setCompanyId] = useState<string>(defaultCompanyId ?? activeCompanyId ?? "");
  const [clientId, setClientId] = useState<string>(defaultClientId ?? "");
  const [companyClientLinkId, setCompanyClientLinkId] = useState<string>("");

  const [companyPopoverOpen, setCompanyPopoverOpen] = useState(false);
  const [companySearch, setCompanySearch] = useState("");
  const [clientPopoverOpen, setClientPopoverOpen] = useState(false);
  const [clientSearch, setClientSearch] = useState("");

  const [nestedCompanyOpen, setNestedCompanyOpen] = useState(false);
  const [nestedClientOpen, setNestedClientOpen] = useState(false);

  const [extraCompanies, setExtraCompanies] = useState<CompanyRecord[]>([]);
  const [companyLinks, setCompanyLinks] = useState<CompanyClientLinkRecord[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestTokenRef = useRef<number>(0);
  const prevOpenRef = useRef<boolean>(false);

  const { data: workspaceCtx } = useQuery({
    queryKey: ["active-workspace-context"],
    enabled: open && !propWorkspaceId,
    queryFn: () => resolveActiveWorkspaceContext(),
  });

  const resolvedWorkspaceId = propWorkspaceId ?? workspaceCtx?.workspaceId;

  const { data: authorizedCompanies = [] } = useQuery({
    queryKey: ["authorized-companies", resolvedWorkspaceId ?? "auto"],
    enabled: open,
    queryFn: () =>
      listAuthorizedCompanies({
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
        ...(workspaceCtx?.scopeMode === "scoped_companies" && workspaceCtx.allowedCompanyIds
          ? { allowedCompanyIds: workspaceCtx.allowedCompanyIds }
          : {}),
      }),
  });

  const companies = useMemo(() => {
    const map = new Map<string, CompanyRecord>();
    for (const c of authorizedCompanies) map.set(c.id, c);
    for (const c of extraCompanies) map.set(c.id, c);
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [authorizedCompanies, extraCompanies]);

  const loadLinksForCompany = useCallback(
    async (nextCompanyId: string, preferredClientId?: string | null) => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      if (!nextCompanyId) {
        requestTokenRef.current += 1;
        setCompanyLinks([]);
        setLinksLoading(false);
        setLinksError(null);
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      requestTokenRef.current += 1;
      const myToken = requestTokenRef.current;

      setLinksLoading(true);
      setLinksError(null);

      try {
        const links = await listCompanyClientLinks(nextCompanyId, {
          signal: controller.signal,
          requestToken: myToken,
          getLatestToken: () => requestTokenRef.current,
        });

        if (controller.signal.aborted || myToken !== requestTokenRef.current) {
          return;
        }

        setCompanyLinks(links);
        if (preferredClientId) {
          const matched = links.find((l) => l.client_id === preferredClientId);
          if (matched) {
            setClientId(matched.client_id);
            setCompanyClientLinkId(matched.id);
          }
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        if (myToken !== requestTokenRef.current) return;
        setCompanyLinks([]);
        setLinksError(err instanceof Error ? err.message : "تعذر تحميل عملاء الشركة.");
      } finally {
        if (myToken === requestTokenRef.current) {
          setLinksLoading(false);
        }
      }
    },
    [],
  );

  // Sync defaults cleanly on open and reset selection on close so reopens reflect current defaults
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      const preferredCompany = defaultCompanyId ?? activeCompanyId ?? "";
      const preferredClient = defaultClientId ?? null;
      setCompanyId(preferredCompany);
      setClientId("");
      setCompanyClientLinkId("");
      setCompanyLinks([]);
      if (preferredCompany) {
        void loadLinksForCompany(preferredCompany, preferredClient);
      }
    } else if (!open && wasOpen) {
      abortControllerRef.current?.abort();
      requestTokenRef.current += 1;
      setCompanyId("");
      setClientId("");
      setCompanyClientLinkId("");
      setCompanyLinks([]);
      setCompanySearch("");
      setClientSearch("");
    }
  }, [open, defaultCompanyId, defaultClientId, activeCompanyId, loadLinksForCompany]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleSelectCompany = (nextCompanyId: string) => {
    if (nextCompanyId === companyId) {
      setCompanyPopoverOpen(false);
      return;
    }
    // Immediately clear client selection & link ID before async load
    setCompanyId(nextCompanyId);
    setClientId("");
    setCompanyClientLinkId("");
    setCompanyLinks([]);
    setCompanyPopoverOpen(false);
    setCompanySearch("");
    void loadLinksForCompany(nextCompanyId, null);
  };

  const selectedCompany = useMemo(
    () => companies.find((c) => c.id === companyId) ?? null,
    [companies, companyId],
  );

  const selectedLink = useMemo(
    () => companyLinks.find((l) => l.client_id === clientId && l.id === companyClientLinkId) ?? null,
    [companyLinks, clientId, companyClientLinkId],
  );

  const filteredCompanies = useMemo(() => {
    const q = companySearch.trim().toLowerCase();
    if (!q) return companies;
    return companies.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.code ?? "").toLowerCase().includes(q),
    );
  }, [companies, companySearch]);

  const filteredLinks = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return companyLinks;
    return companyLinks.filter(
      (l) =>
        (l.client?.name ?? "").toLowerCase().includes(q) ||
        (l.client?.code ?? "").toLowerCase().includes(q),
    );
  }, [companyLinks, clientSearch]);

  const setField = <K extends keyof ProjectDraftState>(k: K, v: ProjectDraftState[K]) => {
    setForm((prev) => ({ ...prev, [k]: v }));
  };

  const canSave = Boolean(
    form.name.trim() && companyId && clientId && companyClientLinkId,
  );

  const saveMut = useMutation({
    mutationFn: async () => {
      if (!form.name.trim()) throw new Error("اسم المشروع مطلوب");
      if (!companyId || !clientId || !companyClientLinkId) {
        throw new Error("يجب اختيار الشركة والعميل المرتبط بها قبل حفظ المشروع");
      }

      const project = await createProjectScoped({
        name: form.name.trim(),
        companyId,
        clientId,
        companyClientLinkId,
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
        code: form.code.trim() || null,
        status: form.status,
        estimatedValue: form.estimatedValue.trim() ? Number(form.estimatedValue) : null,
        budget: form.budget.trim() ? Number(form.budget) : null,
        location: form.location.trim() || null,
        area: form.area.trim() || null,
        duration: form.duration.trim() || null,
        contractType: form.contract_type || null,
        scopeOfWork: form.scope_of_work || null,
        tenderEntryDate: form.tender_entry_date || null,
        lastRfiDate: form.last_rfi_date || null,
        lastSubmitDate: form.last_submit_date || null,
        note: form.note.trim() || null,
        notes: form.notes.trim() || null,
      });

      if (form.project_no.trim()) {
        // Optional numeric project_no update if user entered one
        const parsedNo = Number(form.project_no.trim());
        if (Number.isFinite(parsedNo)) {
          const { estimationClient } = await import("@/lib/estimation-client");
          await estimationClient
            .from("projects")
            .update({ project_no: parsedNo } as any)
            .eq("id", String(project["id"]));
          project["project_no"] = parsedNo;
        }
      }

      return project;
    },
    onSuccess: async (project) => {
      toast.success(`تم إنشاء المشروع "${String(project["name"] ?? "")}" بنجاح`);
      setActiveProjectId(String(project["id"]));
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["projects"] }),
        qc.invalidateQueries({ queryKey: ["project-switcher-projects"] }),
        qc.invalidateQueries({ queryKey: ["dashboard-projects"] }),
        qc.invalidateQueries({ queryKey: ["clients"] }),
      ]);
      setForm(EMPTY_PROJECT_DRAFT);
      setClientId("");
      setCompanyClientLinkId("");
      onOpenChange(false);
      onSaved?.(project);
    },
    onError: (e: Error) => toast.error(e.message || "تعذر إنشاء المشروع"),
  });

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          dir="rtl"
          className="max-w-2xl max-h-[90vh] overflow-y-auto bg-card text-foreground border-border"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <FolderPlus className="h-5 w-5 text-primary" />
              <span>إضافة مشروع جديد</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              اختر الشركة والعميل المرتبط بها لربط المشروع بالتسعير وعروض الأسعار بشكل معزول.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 py-2 text-xs">
            {/* Company & Client (Strictly Linked) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* 1. Company Selector + [+] */}
              <div className="grid gap-1.5">
                <Label>الشركة (الجهة الدارسة) *</Label>
                <div className="flex items-center gap-1.5">
                  <Popover open={companyPopoverOpen} onOpenChange={setCompanyPopoverOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        role="combobox"
                        aria-expanded={companyPopoverOpen}
                        className="flex-1 justify-between font-normal text-xs h-9"
                      >
                        <span className={cn(!selectedCompany && "text-muted-foreground")}>
                          {selectedCompany
                            ? `${selectedCompany.name}${selectedCompany.code ? ` (${selectedCompany.code})` : ""}`
                            : "اختر الشركة *…"}
                        </span>
                        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      className="w-72 p-2 bg-popover text-popover-foreground border-border"
                      align="start"
                      dir="rtl"
                    >
                      <div className="relative mb-2">
                        <Search className="pointer-events-none absolute start-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          value={companySearch}
                          onChange={(e) => setCompanySearch(e.target.value)}
                          placeholder="ابحث عن شركة…"
                          className="h-8 ps-8 text-xs"
                        />
                      </div>
                      <div className="max-h-48 overflow-y-auto space-y-1">
                        {filteredCompanies.length === 0 ? (
                          <div className="py-4 text-center text-xs text-muted-foreground">
                            لا توجد شركات مطابقة
                          </div>
                        ) : (
                          filteredCompanies.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => handleSelectCompany(c.id)}
                              className={cn(
                                "flex w-full items-center justify-between rounded px-2 py-1.5 text-xs text-start hover:bg-accent hover:text-accent-foreground",
                                companyId === c.id && "bg-primary/10 text-primary font-semibold",
                              )}
                            >
                              <span className="truncate">
                                {c.name}
                                {c.code ? ` (${c.code})` : ""}
                              </span>
                              {companyId === c.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                          ))
                        )}
                      </div>
                    </PopoverContent>
                  </Popover>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-9 w-9 shrink-0"
                    title="إضافة شركة جديدة"
                    aria-label="إضافة شركة جديدة"
                    onClick={() => setNestedCompanyOpen(true)}
                  >
                    <Plus className="h-4 w-4 text-primary" />
                  </Button>
                </div>
              </div>

              {/* 2. Client Selector (Filtered strictly by company_client_links) + [+] */}
              <div className="grid gap-1.5">
                <Label>العميل / مالك المشروع *</Label>
                <div className="flex items-center gap-1.5">
                  <Popover open={clientPopoverOpen} onOpenChange={setClientPopoverOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        role="combobox"
                        disabled={!companyId}
                        aria-expanded={clientPopoverOpen}
                        className="flex-1 justify-between font-normal text-xs h-9"
                      >
                        <span className={cn(!selectedLink && "text-muted-foreground")}>
                          {linksLoading ? (
                            <span className="inline-flex items-center gap-1.5">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              جاري تحميل العملاء…
                            </span>
                          ) : selectedLink?.client ? (
                            `${selectedLink.client.name}${selectedLink.client.code ? ` (${selectedLink.client.code})` : ""}`
                          ) : companyId ? (
                            "اختر العميل المرتبط بالشركة *…"
                          ) : (
                            "اختر الشركة أولاً…"
                          )}
                        </span>
                        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      className="w-72 p-2 bg-popover text-popover-foreground border-border"
                      align="start"
                      dir="rtl"
                    >
                      <div className="relative mb-2">
                        <Search className="pointer-events-none absolute start-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          value={clientSearch}
                          onChange={(e) => setClientSearch(e.target.value)}
                          placeholder="ابحث عن عميل…"
                          className="h-8 ps-8 text-xs"
                        />
                      </div>
                      <div className="max-h-48 overflow-y-auto space-y-1">
                        {linksError ? (
                          <div className="py-3 text-center text-xs text-destructive">
                            {linksError}
                          </div>
                        ) : filteredLinks.length === 0 ? (
                          <div className="py-4 text-center text-xs text-muted-foreground">
                            لا يوجد عملاء مرتبطون بهذه الشركة بعد — أضف عميلاً عبر (+).
                          </div>
                        ) : (
                          filteredLinks.map((link) => (
                            <button
                              key={link.id}
                              type="button"
                              onClick={() => {
                                setClientId(link.client_id);
                                setCompanyClientLinkId(link.id);
                                setClientPopoverOpen(false);
                                setClientSearch("");
                              }}
                              className={cn(
                                "flex w-full items-center justify-between rounded px-2 py-1.5 text-xs text-start hover:bg-accent hover:text-accent-foreground",
                                companyClientLinkId === link.id &&
                                  "bg-primary/10 text-primary font-semibold",
                              )}
                            >
                              <span className="truncate">
                                {link.client?.name ?? link.client_id}
                                {link.client?.code ? ` (${link.client.code})` : ""}
                              </span>
                              {companyClientLinkId === link.id && (
                                <Check className="h-3.5 w-3.5 shrink-0" />
                              )}
                            </button>
                          ))
                        )}
                      </div>
                    </PopoverContent>
                  </Popover>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-9 w-9 shrink-0"
                    disabled={!companyId}
                    title="إضافة عميل جديد للشركة"
                    aria-label="إضافة عميل جديد"
                    onClick={() => setNestedClientOpen(true)}
                  >
                    <Plus className="h-4 w-4 text-primary" />
                  </Button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5">
                <Label>رقم المشروع (No)</Label>
                <Input
                  type="number"
                  value={form.project_no}
                  onChange={(e) => setField("project_no", e.target.value)}
                  placeholder="675"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>Code</Label>
                <Input
                  value={form.code}
                  onChange={(e) => setField("code", e.target.value)}
                  placeholder="AFC-MAS-26-01"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>الحالة</Label>
                <Select
                  value={form.status}
                  onValueChange={(v) => setField("status", v as ProjectStatus)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_OPTIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label>اسم المشروع *</Label>
              <Input
                value={form.name}
                onChange={(e) => setField("name", e.target.value)}
                placeholder="مثال: إنشاء مستشفى عام - 50 سرير"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>الموقع</Label>
                <Input
                  value={form.location}
                  onChange={(e) => setField("location", e.target.value)}
                  placeholder="الرياض / جازان"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>المنطقة</Label>
                <Input
                  value={form.area}
                  onChange={(e) => setField("area", e.target.value)}
                  placeholder="فيفا / المنطقة الجنوبية"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>نطاق العمل</Label>
                <Select
                  value={form.scope_of_work}
                  onValueChange={(v) => setField("scope_of_work", v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCOPE_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>نوع التعاقد</Label>
                <Select
                  value={form.contract_type}
                  onValueChange={(v) => setField("contract_type", v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CONTRACT_OPTIONS.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5">
                <Label>دخول المناقصة</Label>
                <Input
                  type="date"
                  value={form.tender_entry_date}
                  onChange={(e) => setField("tender_entry_date", e.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>آخر موعد للتقديم</Label>
                <Input
                  type="date"
                  value={form.last_submit_date}
                  onChange={(e) => setField("last_submit_date", e.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>آخر استفسارات</Label>
                <Input
                  type="date"
                  value={form.last_rfi_date}
                  onChange={(e) => setField("last_rfi_date", e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5">
                <Label>مدة المشروع</Label>
                <Input
                  value={form.duration}
                  onChange={(e) => setField("duration", e.target.value)}
                  placeholder="24 شهر"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>القيمة التقديرية (ر.س)</Label>
                <Input
                  type="number"
                  value={form.estimatedValue}
                  onChange={(e) => setField("estimatedValue", e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>الميزانية (ر.س)</Label>
                <Input
                  type="number"
                  value={form.budget}
                  onChange={(e) => setField("budget", e.target.value)}
                  placeholder="0"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>ملاحظة مختصرة</Label>
                <Input
                  value={form.note}
                  onChange={(e) => setField("note", e.target.value)}
                  placeholder="ملاحظة…"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>ملاحظات إضافية</Label>
                <Textarea
                  rows={1}
                  value={form.notes}
                  onChange={(e) => setField("notes", e.target.value)}
                  placeholder="تفاصيل إضافية…"
                />
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              إلغاء
            </Button>
            <Button
              type="button"
              disabled={!canSave || saveMut.isPending}
              onClick={() => saveMut.mutate()}
            >
              {saveMut.isPending ? "جاري الحفظ…" : "حفظ المشروع"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Nested + Company Dialog (Preserves project draft state) */}
      <CompanyFormDialog
        open={nestedCompanyOpen}
        onOpenChange={setNestedCompanyOpen}
        mode="create"
        {...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {})}
        onSaved={(newCompany) => {
          setExtraCompanies((prev) => [
            ...prev.filter((c) => c.id !== newCompany.id),
            newCompany,
          ]);
          handleSelectCompany(newCompany.id);
        }}
      />

      {/* Nested + Client Dialog (Preserves project draft state) */}
      <NewClientDialog
        open={nestedClientOpen}
        onOpenChange={setNestedClientOpen}
        defaultCompanyId={companyId}
        {...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {})}
        onCompanyCreated={(newCompany) => {
          setExtraCompanies((prev) => [
            ...prev.filter((c) => c.id !== newCompany.id),
            newCompany,
          ]);
        }}
        onSuccess={(createdClient, link) => {
          const targetCompanyId = link?.company_id ?? companyId;
          if (targetCompanyId && targetCompanyId !== companyId) {
            setCompanyId(targetCompanyId);
            void qc.invalidateQueries({ queryKey: ["authorized-companies"] });
          }
          if (link && targetCompanyId === link.company_id) {
            setCompanyLinks((prev) => {
              const filtered = prev.filter((l) => l.id !== link.id && l.company_id === targetCompanyId);
              return [...filtered, { ...link, client: createdClient }];
            });
            setClientId(createdClient.id);
            setCompanyClientLinkId(link.id);
            if (targetCompanyId !== companyId) {
              void loadLinksForCompany(targetCompanyId, createdClient.id);
            }
          } else {
            void loadLinksForCompany(targetCompanyId, createdClient.id);
          }
        }}
      />
    </>
  );
}
