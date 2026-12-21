import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Copy,
  Database,
  GitBranch,
  GitCompare,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { useActiveProjectId, useActiveTenderId } from "@/lib/active-project";
import { fmtSAR } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
  createSupabaseRevisionFromSource,
  freezeSupabaseRevision,
  initializeBaselineRevisionFromProject,
  listSupabaseBoqRevisions,
  type BoqRevisionCreationMode,
  type BoqRevisionRecord,
} from "@/lib/boq-revisions";

export const Route = createFileRoute("/_authenticated/boq-revisions")({
  head: () => ({
    meta: [{ title: "إصدارات المقايسة — تقديري | BOQ Revisions" }],
  }),
  component: BoqRevisionsPage,
});

const STATE_LABELS: Record<BoqRevisionRecord["state"], { label: string; cls: string }> = {
  draft: { label: "مسودة قابلة للتعديل", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-400" },
  in_review: { label: "مراجعة مقفلة", cls: "bg-sky-500/15 text-sky-700 dark:text-sky-400" },
  approved: { label: "اعتماد داخلي مجمّد", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
  submitted: { label: "مقدّم للعميل", cls: "bg-primary/15 text-primary" },
  archived: { label: "مؤرشف", cls: "bg-muted text-muted-foreground" },
};

const MODE_LABELS: Record<Exclude<BoqRevisionCreationMode, "baseline">, string> = {
  reprice_same: "إعادة تسعير نفس المقايسة",
  owner_modified: "مقايسة معدّلة من المالك",
  fresh_zero: "تسعير جديد من الصفر (غير مسعّر)",
  from_scenario: "تحويل سيناريو تسعير",
  restore: "استعادة كإصدار جديد",
};

function BoqRevisionsPage() {
  const projectId = useActiveProjectId();
  const tenderId = useActiveTenderId() || null;
  const queryClient = useQueryClient();

  const [createOpen, setCreateOpen] = useState(false);
  const [sourceRev, setSourceRev] = useState<BoqRevisionRecord | null>(null);
  const [mode, setMode] = useState<Exclude<BoqRevisionCreationMode, "baseline">>("reprice_same");
  const [reason, setReason] = useState("تحديث أسعار الموردين ومراجعة الكميات");
  const [ownerRef, setOwnerRef] = useState("");

  const queryKey = ["boq-revisions", projectId, tenderId ?? "baseline"];
  const { data: revisions = [], isLoading, error } = useQuery({
    queryKey,
    enabled: Boolean(projectId),
    queryFn: () =>
      listSupabaseBoqRevisions({
        projectId: projectId!,
        tenderId,
      }),
  });

  const initBaselineMut = useMutation({
    mutationFn: () =>
      initializeBaselineRevisionFromProject({
        projectId: projectId!,
        tenderId,
      }),
    onSuccess: (rev) => {
      void queryClient.invalidateQueries({ queryKey });
      toast.success(`تم إنشاء خط الأساس ${rev.revLabel} وربط بنود المقايسة الحالية.`);
    },
    onError: (err: any) => toast.error(err?.message || "تعذر تهيئة خط الأساس"),
  });

  const createMut = useMutation({
    mutationFn: () =>
      createSupabaseRevisionFromSource({
        source: sourceRev!,
        mode,
        reason: reason.trim() || "إنشاء إصدار جديد",
        ownerRef: ownerRef.trim() || null,
      }),
    onSuccess: (rev) => {
      void queryClient.invalidateQueries({ queryKey });
      setCreateOpen(false);
      toast.success(`تم إنشاء ${rev.revLabel} كمسودة مستقلة في Supabase.`);
    },
    onError: (err: any) => toast.error(err?.message || "تعذر إنشاء الإصدار"),
  });

  const freezeMut = useMutation({
    mutationFn: (rev: BoqRevisionRecord) => freezeSupabaseRevision(rev.id),
    onSuccess: (_, rev) => {
      void queryClient.invalidateQueries({ queryKey });
      toast.success(`تم اعتماد وتجميد ${rev.revLabel} (للقراءة فقط).`);
    },
    onError: (err: any) => toast.error(err?.message || "تعذر تجميد الإصدار"),
  });

  const openCreateFrom = (rev: BoqRevisionRecord, nextMode: Exclude<BoqRevisionCreationMode, "baseline">) => {
    setSourceRev(rev);
    setMode(nextMode);
    setReason(nextMode === "restore" ? `استعادة من ${rev.revLabel}` : "تحديث التسعير");
    setCreateOpen(true);
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-primary" />
            سجل إصدارات المقايسة (BOQ Revisions)
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-emerald-600" />
            متصل مباشرة بقاعدة البيانات Supabase (عزل RLS كامل لكل مشروع ومنافسة).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/boq-revision-compare">
              <GitCompare className="h-4 w-4 ms-1" />
              مقارنة إصدارين
            </Link>
          </Button>
          {revisions.length > 0 ? (
            <Button size="sm" onClick={() => openCreateFrom(revisions[revisions.length - 1]!, "reprice_same")}>
              <Plus className="h-4 w-4 ms-1" />
              إنشاء إصدار جديد
            </Button>
          ) : null}
        </div>
      </div>

      {!projectId ? (
        <Card>
          <CardContent className="p-6 text-center text-sm text-muted-foreground">
            اختر مشروعاً نشطاً من القائمة العلوية لعرض وإدارة إصدارات المقايسة الخاصة به.
          </CardContent>
        </Card>
      ) : (
        <Card className="border-border/70">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">النطاق النشط</CardTitle>
            <CardDescription className="text-xs">
              المشروع: <span className="font-mono">{projectId}</span> ·{" "}
              {tenderId ? `المنافسة: ${tenderId}` : "الدراسة الأساسية للمشروع (بلا منافسة)"}
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {isLoading ? (
              <div className="p-6 text-center text-xs text-muted-foreground">جاري تحميل الإصدارات من Supabase...</div>
            ) : error ? (
              <div className="p-4 text-xs text-destructive rounded border border-destructive/30 bg-destructive/5">
                تعذر قراءة الإصدارات: {(error as any)?.message}
              </div>
            ) : revisions.length === 0 ? (
              <div className="p-6 text-center space-y-3">
                <div className="text-sm font-medium">لا توجد إصدارات مسجلة لهذا المشروع بعد.</div>
                <div className="text-xs text-muted-foreground">
                  يمكنك تهيئة `REV.00` الآن لربط بنود المقايسة الحالية كخط أساس مجمّد دون تعديل أي سعر.
                </div>
                <Button size="sm" disabled={initBaselineMut.isPending} onClick={() => initBaselineMut.mutate()}>
                  <Plus className="h-4 w-4 ms-1" />
                  {initBaselineMut.isPending ? "جاري التهيئة..." : "تهيئة خط الأساس REV.00"}
                </Button>
              </div>
            ) : (
              <table className="w-full text-xs">
                <thead className="border-b bg-muted/40">
                  <tr>
                    <th className="p-2 text-start">الإصدار</th>
                    <th className="p-2 text-start">الحالة</th>
                    <th className="p-2 text-start">الطريقة / السبب</th>
                    <th className="p-2 text-end">سعر البيع (قبل الضريبة)</th>
                    <th className="p-2 text-end">الشامل (VAT)</th>
                    <th className="p-2 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {revisions.map((rev) => {
                    const st = STATE_LABELS[rev.state];
                    const parent = revisions.find((r) => r.id === rev.parentRevisionId);
                    return (
                      <tr key={rev.id} className="hover:bg-muted/20">
                        <td className="p-2 font-mono font-bold">
                          {rev.revLabel}
                          {parent ? (
                            <span className="block text-[10px] font-normal text-muted-foreground">
                              الأصل: {parent.revLabel}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">
                          <Badge className={st.cls} variant="secondary">
                            {st.label}
                          </Badge>
                        </td>
                        <td className="p-2">
                          <div className="font-medium">{rev.reason}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">{rev.contentHash}</div>
                        </td>
                        <td className="p-2 text-end font-mono font-semibold">{fmtSAR(rev.totalSellingPrice)}</td>
                        <td className="p-2 text-end font-mono">{fmtSAR(rev.totalGrossPrice)}</td>
                        <td className="p-2">
                          <div className="flex items-center justify-center gap-1 flex-wrap">
                            {rev.state === "draft" ? (
                              <Button
                                size="sm"
                                variant="default"
                                className="h-7 text-[11px]"
                                disabled={freezeMut.isPending}
                                onClick={() => freezeMut.mutate(rev)}
                              >
                                <Lock className="h-3 w-3 ms-1" />
                                اعتماد وتجميد
                              </Button>
                            ) : (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-[11px]"
                                  onClick={() => openCreateFrom(rev, "reprice_same")}
                                >
                                  <Copy className="h-3 w-3 ms-1" />
                                  نسخ كمسودة
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 text-[11px]"
                                  onClick={() => openCreateFrom(rev, "restore")}
                                >
                                  <RotateCcw className="h-3 w-3 ms-1" />
                                  استعادة
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <Card>
          <CardContent className="p-3 flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>مشغّل قاعدة البيانات يمنع أي تعديل على الإصدار المجمّد أو المقدّم.</span>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 flex items-center gap-2.5">
            <Archive className="h-4 w-4 text-sky-600 shrink-0" />
            <span>قيد فريد في PostgreSQL يسمح بمسودة عمل واحدة فقط لكل نطاق.</span>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 flex items-center gap-2.5">
            <GitCompare className="h-4 w-4 text-primary shrink-0" />
            <span>افتح شاشة المقارنة لفحص أثر الكمية والسعر والفروق الفنية حتى الهللة.</span>
          </CardContent>
        </Card>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>إنشاء إصدار مقايسة جديد</DialogTitle>
            <DialogDescription>
              الأصل: {sourceRev?.revLabel}. يتم حفظ المسودة الجديدة مباشرة في Supabase دون تعديل الأصل.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="space-y-1">
              <Label>طريقة الإنشاء</Label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as Exclude<BoqRevisionCreationMode, "baseline">)}
                className="h-9 w-full rounded border border-border bg-background px-2 text-xs"
              >
                {(Object.keys(MODE_LABELS) as Array<Exclude<BoqRevisionCreationMode, "baseline">>).map((k) => (
                  <option key={k} value={k}>
                    {MODE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label>سبب الإنشاء</Label>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} className="h-9 text-xs" />
            </div>
            <div className="space-y-1">
              <Label>مرجع مراجعة المالك (اختياري)</Label>
              <Input
                value={ownerRef}
                onChange={(e) => setOwnerRef(e.target.value)}
                placeholder="مثال: Addendum-02"
                className="h-9 text-xs"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
              إلغاء
            </Button>
            <Button size="sm" disabled={createMut.isPending} onClick={() => createMut.mutate()}>
              {createMut.isPending ? "جاري الإنشاء..." : "تأكيد وإنشاء المسودة"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
