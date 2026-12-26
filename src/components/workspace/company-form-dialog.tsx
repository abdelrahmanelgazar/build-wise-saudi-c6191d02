import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  createCompany,
  updateCompany,
  type CompanyRecord,
} from "@/lib/workspace-company-service";

export interface CompanyFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "create" | "edit";
  initialCompany?: CompanyRecord | null;
  workspaceId?: string;
  onSaved?: (company: CompanyRecord) => void;
}

interface CompanyFormState {
  name: string;
  code: string;
  crNumber: string;
  email: string;
  phone: string;
  defaultIndirectPct: string;
  defaultOverheadPct: string;
  defaultProfitPct: string;
}

function makeInitialState(company?: CompanyRecord | null): CompanyFormState {
  return {
    name: company?.name ?? "",
    code: company?.code ?? "",
    crNumber: company?.cr_number ?? "",
    email: company?.email ?? "",
    phone: company?.phone ?? "",
    defaultIndirectPct:
      company?.default_indirect_pct != null ? String(company.default_indirect_pct) : "",
    defaultOverheadPct:
      company?.default_overhead_pct != null ? String(company.default_overhead_pct) : "",
    defaultProfitPct:
      company?.default_profit_pct != null ? String(company.default_profit_pct) : "",
  };
}

function parseOptionalPct(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function CompanyFormDialog({
  open,
  onOpenChange,
  mode = "create",
  initialCompany = null,
  workspaceId,
  onSaved,
}: CompanyFormDialogProps) {
  const qc = useQueryClient();
  const isEdit = mode === "edit" && Boolean(initialCompany?.id);
  const [form, setForm] = useState<CompanyFormState>(() => makeInitialState(initialCompany));

  useEffect(() => {
    if (open) {
      setForm(makeInitialState(isEdit ? initialCompany : null));
    }
  }, [open, isEdit, initialCompany]);

  const setField = <K extends keyof CompanyFormState>(key: K, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const saveMut = useMutation({
    mutationFn: async () => {
      const trimmedName = form.name.trim();
      if (!trimmedName) {
        throw new Error("اسم الشركة مطلوب.");
      }

      if (isEdit && initialCompany) {
        return updateCompany(initialCompany.id, {
          name: trimmedName,
          code: form.code.trim() || null,
          crNumber: form.crNumber.trim() || null,
          email: form.email.trim() || null,
          phone: form.phone.trim() || null,
          defaultIndirectPct: parseOptionalPct(form.defaultIndirectPct),
          defaultOverheadPct: parseOptionalPct(form.defaultOverheadPct),
          defaultProfitPct: parseOptionalPct(form.defaultProfitPct),
        });
      }

      return createCompany({
        ...(workspaceId ? { workspaceId } : {}),
        name: trimmedName,
        code: form.code.trim() || null,
        crNumber: form.crNumber.trim() || null,
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        defaultIndirectPct: parseOptionalPct(form.defaultIndirectPct),
        defaultOverheadPct: parseOptionalPct(form.defaultOverheadPct),
        defaultProfitPct: parseOptionalPct(form.defaultProfitPct),
      });
    },
    onSuccess: async (saved) => {
      toast.success(isEdit ? `تم تحديث بيانات شركة "${saved.name}"` : `تمت إضافة شركة "${saved.name}" بنجاح`);
      qc.setQueriesData<CompanyRecord[]>(
        { queryKey: ["authorized-companies"] },
        (prev) => {
          if (!prev) return [saved];
          const exists = prev.some((c) => c.id === saved.id);
          return exists ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev, saved];
        },
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["active-workspace-context"] }),
        qc.invalidateQueries({ queryKey: ["companies"] }),
        qc.invalidateQueries({ queryKey: ["authorized-companies"] }),
        qc.invalidateQueries({ queryKey: ["projects"] }),
        qc.invalidateQueries({ queryKey: ["project-switcher-projects"] }),
        qc.invalidateQueries({ queryKey: ["dashboard-projects"] }),
      ]);
      onOpenChange(false);
      setForm(makeInitialState(null));
      onSaved?.(saved);
    },
    onError: (err: Error) => {
      toast.error(err.message || "تعذر حفظ بيانات الشركة");
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-lg max-h-[90vh] overflow-y-auto bg-card text-foreground border-border">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <Building2 className="h-5 w-5 text-primary" />
            <span>{isEdit ? "تعديل بيانات الشركة" : "إضافة شركة جديدة"}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {isEdit
              ? "عدّل بيانات الشركة والنسب الافتراضية للتسعير. ستبقى جميع المشاريع والعروض مرتبطة بها."
              : "أنشئ شركة مستقلة لإدارة عملائها ومشاريعها وأسعارها المخصصة وعروض الموردين الخاصة بها."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3.5 py-2 text-xs">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 grid gap-1.5">
              <Label htmlFor="company-form-name">اسم الشركة *</Label>
              <Input
                id="company-form-name"
                value={form.name}
                onChange={(e) => setField("name", e.target.value)}
                placeholder="مثال: شركة أوتاد الفهد للمقاولات"
                required
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="company-form-code">كود الشركة</Label>
              <Input
                id="company-form-code"
                value={form.code}
                onChange={(e) => setField("code", e.target.value)}
                placeholder="AWTAD"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="company-form-cr">السجل التجاري (CR)</Label>
              <Input
                id="company-form-cr"
                value={form.crNumber}
                onChange={(e) => setField("crNumber", e.target.value)}
                placeholder="1010XXXXXX"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="company-form-email">البريد الإلكتروني</Label>
              <Input
                id="company-form-email"
                type="email"
                value={form.email}
                onChange={(e) => setField("email", e.target.value)}
                placeholder="tenders@company.sa"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="company-form-phone">رقم الهاتف</Label>
              <Input
                id="company-form-phone"
                value={form.phone}
                onChange={(e) => setField("phone", e.target.value)}
                placeholder="+966 50 000 0000"
              />
            </div>
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2.5">
            <div className="text-xs font-semibold text-foreground">
              نسب التحميل والربح الافتراضية للشركة (اختياري)
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1">
                <Label htmlFor="company-form-indirect" className="text-[11px] text-muted-foreground">
                  غير مباشر % (Indirect)
                </Label>
                <Input
                  id="company-form-indirect"
                  type="number"
                  step="0.1"
                  min={0}
                  value={form.defaultIndirectPct}
                  onChange={(e) => setField("defaultIndirectPct", e.target.value)}
                  placeholder="10"
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="company-form-overhead" className="text-[11px] text-muted-foreground">
                  مصاريف إدارية % (Overhead)
                </Label>
                <Input
                  id="company-form-overhead"
                  type="number"
                  step="0.1"
                  min={0}
                  value={form.defaultOverheadPct}
                  onChange={(e) => setField("defaultOverheadPct", e.target.value)}
                  placeholder="5"
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="company-form-profit" className="text-[11px] text-muted-foreground">
                  هامش الربح % (Profit)
                </Label>
                <Input
                  id="company-form-profit"
                  type="number"
                  step="0.1"
                  min={0}
                  value={form.defaultProfitPct}
                  onChange={(e) => setField("defaultProfitPct", e.target.value)}
                  placeholder="12"
                />
              </div>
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
            disabled={!form.name.trim() || saveMut.isPending}
            onClick={() => saveMut.mutate()}
          >
            {saveMut.isPending ? "جاري الحفظ…" : isEdit ? "حفظ التعديلات" : "حفظ الشركة"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
