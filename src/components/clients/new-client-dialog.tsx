import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Plus,
  Building2,
  UserPlus,
  AlertCircle,
  Link2,
  Search,
  Check,
  ChevronsUpDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "sonner";
import { useActiveCompanyId } from "@/lib/active-project";
import {
  createClientAndLink,
  findDuplicateClientsInWorkspace,
  linkExistingClientToCompany,
  listAuthorizedCompanies,
  resolveActiveWorkspaceContext,
  type CompanyClientLinkRecord,
  type CompanyRecord,
  type WorkspaceClientMatch,
} from "@/lib/workspace-company-service";
import { CompanyFormDialog } from "@/components/workspace/company-form-dialog";
import type { Client, ClientType } from "@/types/client-tender";
import { cn } from "@/lib/utils";

export interface NewClientDialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultCompanyId?: string | null;
  workspaceId?: string;
  onSuccess?: (client: Client, link?: CompanyClientLinkRecord) => void;
  onCompanyCreated?: (company: CompanyRecord) => void;
  trigger?: React.ReactNode;
}

interface ClientDraftState {
  code: string;
  name: string;
  type: ClientType;
  sector: string;
  contactName: string;
  contactRole: string;
  contactEmail: string;
  contactPhone: string;
  notes: string;
}

const EMPTY_CLIENT_DRAFT: ClientDraftState = {
  code: "",
  name: "",
  type: "government",
  sector: "إنشاءات عامة",
  contactName: "",
  contactRole: "مسؤول المنافسات",
  contactEmail: "",
  contactPhone: "",
  notes: "",
};

export function NewClientDialog({
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  defaultCompanyId,
  workspaceId: propWorkspaceId,
  onSuccess,
  onCompanyCreated,
  trigger,
}: NewClientDialogProps) {
  const qc = useQueryClient();
  const activeCompanyId = useActiveCompanyId();
  const [internalOpen, setInternalOpen] = useState(false);

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (!isControlled) setInternalOpen(next);
    controlledOnOpenChange?.(next);
  };

  const [companyId, setCompanyId] = useState<string>(
    defaultCompanyId ?? activeCompanyId ?? "",
  );
  const [companyPopoverOpen, setCompanyPopoverOpen] = useState(false);
  const [companySearch, setCompanySearch] = useState("");
  const [nestedCompanyOpen, setNestedCompanyOpen] = useState(false);

  const [form, setForm] = useState<ClientDraftState>(EMPTY_CLIENT_DRAFT);
  const [duplicateMatches, setDuplicateMatches] = useState<WorkspaceClientMatch[]>([]);
  const prevOpenRef = useRef<boolean>(false);

  // Sync defaultCompanyId / activeCompanyId cleanly on open and reset on close
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      const preferred = defaultCompanyId ?? activeCompanyId ?? "";
      setCompanyId(preferred);
      setDuplicateMatches([]);
    } else if (!open && wasOpen) {
      setCompanyId("");
      setCompanySearch("");
      setDuplicateMatches([]);
    }
  }, [open, defaultCompanyId, activeCompanyId]);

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

  const [extraCompanies, setExtraCompanies] = useState<CompanyRecord[]>([]);

  const companies = useMemo(() => {
    const map = new Map<string, CompanyRecord>();
    for (const c of authorizedCompanies) map.set(c.id, c);
    for (const c of extraCompanies) map.set(c.id, c);
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [authorizedCompanies, extraCompanies]);

  const selectedCompany = useMemo(
    () => companies.find((c) => c.id === companyId) ?? null,
    [companies, companyId],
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

  const set = <K extends keyof ClientDraftState>(k: K, v: ClientDraftState[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (k === "name") setDuplicateMatches([]);
  };

  const checkDuplicates = async (nameVal = form.name, compId = companyId) => {
    const trimmed = nameVal.trim();
    if (!trimmed) {
      setDuplicateMatches([]);
      return;
    }
    try {
      const matches = await findDuplicateClientsInWorkspace(trimmed, {
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
        ...(compId ? { excludeCompanyId: compId } : {}),
      });
      setDuplicateMatches(matches);
    } catch {
      // Non-fatal check
    }
  };

  const linkExistingMut = useMutation({
    mutationFn: async (match: WorkspaceClientMatch) => {
      if (!companyId) throw new Error("يرجى اختيار الشركة أولاً.");
      const link = await linkExistingClientToCompany({
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
        companyId,
        clientId: match.id,
        contactName: form.contactName.trim() || null,
        contactEmail: form.contactEmail.trim() || null,
        contactPhone: form.contactPhone.trim() || null,
      });
      return { client: match, link };
    },
    onSuccess: async ({ client, link }) => {
      toast.success(`تم ربط العميل "${client.name}" بالشركة بعلاقة مستقلة`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["clients"] }),
        qc.invalidateQueries({ queryKey: ["company-client-links"] }),
        qc.invalidateQueries({ queryKey: ["companies"] }),
      ]);
      setOpen(false);
      setForm(EMPTY_CLIENT_DRAFT);
      setDuplicateMatches([]);
      onSuccess?.(client, link);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createMut = useMutation({
    mutationFn: async () => {
      if (!companyId) throw new Error("يجب اختيار الشركة المرتبط بها العميل");
      if (!form.name.trim()) throw new Error("اسم العميل أو الجهة مطلوب");

      const contacts = form.contactName.trim()
        ? [
            {
              id: "1",
              name: form.contactName.trim(),
              role: form.contactRole.trim() || "جهة اتصال",
              ...(form.contactEmail.trim() ? { email: form.contactEmail.trim() } : {}),
              ...(form.contactPhone.trim() ? { phone: form.contactPhone.trim() } : {}),
              is_primary: true,
            },
          ]
        : [];

      return createClientAndLink({
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
        companyId,
        name: form.name.trim(),
        ...(form.code.trim() ? { code: form.code.trim() } : {}),
        type: form.type,
        sector: form.sector.trim() || null,
        contacts,
        notes: form.notes.trim() || null,
        contactName: form.contactName.trim() || null,
        contactEmail: form.contactEmail.trim() || null,
        contactPhone: form.contactPhone.trim() || null,
      });
    },
    onSuccess: async ({ client, link }) => {
      toast.success(`تمت إضافة العميل "${client.name}" وربطه بالشركة بنجاح`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["clients"] }),
        qc.invalidateQueries({ queryKey: ["company-client-links"] }),
        qc.invalidateQueries({ queryKey: ["companies"] }),
      ]);
      setOpen(false);
      setForm(EMPTY_CLIENT_DRAFT);
      setDuplicateMatches([]);
      onSuccess?.(client, link);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const unlinkedMatches = duplicateMatches.filter((m) => !m.isLinkedToTargetCompany);
  const alreadyLinkedMatches = duplicateMatches.filter((m) => m.isLinkedToTargetCompany);

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        {!isControlled && (
          <DialogTrigger asChild>
            {trigger || (
              <Button className="gap-2">
                <Plus className="h-4 w-4" />
                <span>عميل جديد</span>
              </Button>
            )}
          </DialogTrigger>
        )}
        <DialogContent
          className="max-w-xl max-h-[90vh] overflow-y-auto bg-card text-foreground border-border"
          dir="rtl"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <Building2 className="h-5 w-5 text-primary" />
              <span>إضافة عميل أو جهة مالكة جديدة</span>
            </DialogTitle>
          </DialogHeader>

          <div className="grid gap-3.5 py-2">
            {/* Required Company Selector + Inline [+] */}
            <div className="grid gap-1.5">
              <Label>الشركة (الجهة الدارسة) *</Label>
              <div className="flex items-center gap-2">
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
                          : "اختر الشركة المرتبط بها العميل…"}
                      </span>
                      <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-80 p-2 bg-popover text-popover-foreground border-border" align="start" dir="rtl">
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
                          لا توجد شركات مطابقة — استخدم زر (+) لإضافة شركة.
                        </div>
                      ) : (
                        filteredCompanies.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setCompanyId(c.id);
                              setCompanyPopoverOpen(false);
                              setCompanySearch("");
                              void checkDuplicates(form.name, c.id);
                            }}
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

            {alreadyLinkedMatches.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  تنبيه: يوجد عميل بنفس الاسم ("{alreadyLinkedMatches[0]?.name}") مرتبط بالفعل بهذه الشركة.
                </span>
              </div>
            )}

            {unlinkedMatches.length > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
                <div className="flex items-start gap-2 text-amber-800 dark:text-amber-200">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    يوجد عميل قائم في مساحة العمل بنفس الاسم ("{unlinkedMatches[0]?.name}"). يمكنك ربطه بهذه الشركة بعلاقة مستقلة بدلاً من إنشاء سجل مكرر:
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {unlinkedMatches.map((m) => (
                    <Button
                      key={m.id}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1.5 text-xs border-primary/40 bg-background text-primary hover:bg-primary/10"
                      disabled={!companyId || linkExistingMut.isPending}
                      onClick={() => linkExistingMut.mutate(m)}
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>ربط العميل القائم بهذه الشركة بعلاقة مستقلة</span>
                      <span className="font-mono text-[10px] text-muted-foreground">({m.code})</span>
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5">
                <Label>كود العميل (Code)</Label>
                <Input
                  value={form.code}
                  onChange={(e) => set("code", e.target.value)}
                  placeholder="MOH-SA"
                />
              </div>
              <div className="col-span-2 grid gap-1.5">
                <Label>اسم العميل / الجهة *</Label>
                <Input
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  onBlur={() => void checkDuplicates()}
                  placeholder="مثال: وزارة الصحة — الديوان العام"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>نوع الجهة</Label>
                <Select value={form.type} onValueChange={(v) => set("type", v as ClientType)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="government">حكومي</SelectItem>
                    <SelectItem value="semi_gov">شبه حكومي</SelectItem>
                    <SelectItem value="private">قطاع خاص</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>القطاع</Label>
                <Input
                  value={form.sector}
                  onChange={(e) => set("sector", e.target.value)}
                  placeholder="صحي، تعليمي، تجاري…"
                />
              </div>
            </div>

            <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <UserPlus className="h-4 w-4 text-primary" />
                <span>جهة الاتصال الرئيسية الخاصة بهذه الشركة (اختياري)</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1">
                  <Label className="text-xs">اسم المسؤول</Label>
                  <Input
                    className="h-8 text-xs"
                    value={form.contactName}
                    onChange={(e) => set("contactName", e.target.value)}
                    placeholder="م. عبد الله المحمد"
                  />
                </div>
                <div className="grid gap-1">
                  <Label className="text-xs">المسمى الوظيفي</Label>
                  <Input
                    className="h-8 text-xs"
                    value={form.contactRole}
                    onChange={(e) => set("contactRole", e.target.value)}
                    placeholder="مدير العقود والمشتريات"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1">
                  <Label className="text-xs">البريد الإلكتروني</Label>
                  <Input
                    className="h-8 text-xs"
                    type="email"
                    value={form.contactEmail}
                    onChange={(e) => set("contactEmail", e.target.value)}
                    placeholder="contracts@client.gov.sa"
                  />
                </div>
                <div className="grid gap-1">
                  <Label className="text-xs">رقم الهاتف</Label>
                  <Input
                    className="h-8 text-xs"
                    value={form.contactPhone}
                    onChange={(e) => set("contactPhone", e.target.value)}
                    placeholder="+966 11 000 0000"
                  />
                </div>
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label>ملاحظات</Label>
              <Textarea
                rows={2}
                value={form.notes}
                onChange={(e) => set("notes", e.target.value)}
                placeholder="شروط خاصة، متطلبات التقديم، معلومات الاعتماد…"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              إلغاء
            </Button>
            <Button
              type="button"
              onClick={() => createMut.mutate()}
              disabled={!companyId || !form.name.trim() || createMut.isPending}
            >
              {createMut.isPending ? "جاري الحفظ…" : "حفظ العميل"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
          setCompanyId(newCompany.id);
          onCompanyCreated?.(newCompany);
          void checkDuplicates(form.name, newCompany.id);
        }}
      />
    </>
  );
}
