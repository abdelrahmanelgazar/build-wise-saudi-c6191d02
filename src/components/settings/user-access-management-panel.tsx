import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, RefreshCw, ShieldAlert, ShieldCheck, UserX } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  adminInviteIdentityServerFn,
  adminListAccessOverviewServerFn,
  adminSuspendAccessServerFn,
} from "@/lib/invite-auth-server";
import { isValidEmailFormat } from "@/lib/invite-auth-core";

export function UserAccessManagementPanel({ companyId }: { companyId: string | null }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "estimation_manager" | "estimator" | "viewer">("estimator");
  const [workspaceRole, setWorkspaceRole] = useState<
    "pricing_engineer" | "procurement" | "discipline_reviewer" | "approver" | "data_admin"
  >("pricing_engineer");
  const [ttlHours, setTtlHours] = useState(24);
  const [lastIssuedToken, setLastIssuedToken] = useState<string | null>(null);

  const getToken = async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? "";
  };

  const { data: overview, error: overviewError, refetch } = useQuery({
    queryKey: ["invite_access_overview", companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const accessToken = await getToken();
      if (!accessToken || !companyId) return { memberships: [], events: [] };
      return adminListAccessOverviewServerFn({ data: { accessToken, companyId } });
    },
    retry: false,
  });

  const inviteMut = useMutation({
    mutationFn: async () => {
      if (!companyId) throw new Error("اختر شركة أولاً.");
      if (!isValidEmailFormat(email)) throw new Error("صيغة البريد الإلكتروني غير صحيحة.");
      const accessToken = await getToken();
      return adminInviteIdentityServerFn({
        data: {
          accessToken,
          companyId,
          email: email.trim(),
          role,
          workspaceRole,
          expiresInHours: ttlHours,
        },
      });
    },
    onSuccess: (res) => {
      setLastIssuedToken(res.token);
      setEmail("");
      toast.success("تم إصدار دعوة تفعيل أحادية الاستخدام بنجاح.");
      void qc.invalidateQueries({ queryKey: ["invite_access_overview", companyId] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "تعذر إصدار الدعوة.");
    },
  });

  const suspendMut = useMutation({
    mutationFn: async ({
      companyAccessId,
      revokeAllSessions,
    }: {
      companyAccessId: string;
      revokeAllSessions: boolean;
    }) => {
      if (!companyId) throw new Error("اختر شركة أولاً.");
      const accessToken = await getToken();
      return adminSuspendAccessServerFn({
        data: { accessToken, companyId, companyAccessId, revokeAllSessions },
      });
    },
    onSuccess: () => {
      toast.success("تم إيقاف العضوية وإنهاء الجلسات فوراً.");
      void qc.invalidateQueries({ queryKey: ["invite_access_overview", companyId] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "تعذر إيقاف العضوية.");
    },
  });

  const inviteLink =
    lastIssuedToken && typeof window !== "undefined"
      ? `${window.location.origin}/auth?invite=${encodeURIComponent(lastIssuedToken)}`
      : null;

  return (
    <Card className="border-border/60">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              إدارة المستخدمين والدعوات المعتمدة (Invite-Only)
            </CardTitle>
            <CardDescription className="text-xs">
              التحكم في البريد المعتمد، إصدار الدعوات وإعادة إصدارها، الإيقاف الفوري، وإنهاء الجلسات. يتطلب التحقق الثنائي (MFA / AAL2) للمسؤولين.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={() => void refetch()} className="gap-1.5 text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            تحديث
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!companyId ? (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            يرجى ربط الشركة النشطة (`public.companies`) لإدارة الدعوات والصلاحيات.
          </div>
        ) : null}

        {overviewError ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            {(overviewError as Error).message}
          </div>
        ) : null}

        {/* Issue Invite Form */}
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 rounded-lg border bg-muted/20 p-3 items-end">
          <div className="md:col-span-2 space-y-1">
            <Label htmlFor="invite-email-admin" className="text-xs">
              البريد الإلكتروني المعتمد
            </Label>
            <Input
              id="invite-email-admin"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              dir="ltr"
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">الدور الرئيسي</Label>
            <Select value={role} onValueChange={(v) => setRole(v as typeof role)}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="estimator">مهندس تسعير</SelectItem>
                <SelectItem value="estimation_manager">مدير تسعير</SelectItem>
                <SelectItem value="viewer">مُشاهد</SelectItem>
                <SelectItem value="admin">مسؤول (Admin)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">مدة الصلاحية (ساعة)</Label>
            <Input
              type="number"
              min={1}
              max={720}
              value={ttlHours}
              onChange={(e) => setTtlHours(Number(e.target.value) || 24)}
              className="h-8 text-xs"
            />
          </div>
          <Button
            size="sm"
            disabled={!companyId || inviteMut.isPending}
            onClick={() => inviteMut.mutate()}
            className="h-8 gap-1.5 text-xs"
          >
            <KeyRound className="h-3.5 w-3.5" />
            إصدار دعوة
          </Button>
        </div>

        {inviteLink ? (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 space-y-1.5 text-xs">
            <div className="font-semibold text-emerald-700 dark:text-emerald-300">
              رابط الدعوة (أحادي الاستخدام — انسخه الآن لأنه لن يُعرض مرة أخرى):
            </div>
            <div className="flex items-center gap-2">
              <Input readOnly value={inviteLink} dir="ltr" className="h-7 font-mono text-[11px] bg-background" />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-xs shrink-0"
                onClick={() => {
                  void navigator.clipboard.writeText(inviteLink);
                  toast.success("تم نسخ رابط الدعوة.");
                }}
              >
                <Copy className="h-3 w-3" />
                نسخ
              </Button>
            </div>
          </div>
        ) : null}

        {/* Memberships List */}
        <div className="rounded-md border overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 border-b">
              <tr>
                <th className="p-2 text-right font-semibold">الدور</th>
                <th className="p-2 text-right font-semibold">الحالة</th>
                <th className="p-2 text-right font-semibold">الانتهاء</th>
                <th className="p-2 text-right font-semibold">إجراء</th>
              </tr>
            </thead>
            <tbody>
              {(overview?.memberships ?? []).length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-4 text-center text-muted-foreground">
                    لا توجد سجلات عضوية معتمدة بعد لهذه الشركة.
                  </td>
                </tr>
              ) : (
                (overview?.memberships ?? []).map((m: any) => (
                  <tr key={m.id} className="border-b last:border-b-0">
                    <td className="p-2 font-mono">{m.role} / {m.workspace_role}</td>
                    <td className="p-2">
                      <Badge variant={m.status === "active" ? "default" : "secondary"}>{m.status}</Badge>
                    </td>
                    <td className="p-2 text-muted-foreground font-mono">
                      {m.expires_at ? new Date(m.expires_at).toLocaleString("ar-SA") : "—"}
                    </td>
                    <td className="p-2">
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-6 gap-1 text-[11px]"
                        disabled={m.status === "suspended" || suspendMut.isPending}
                        onClick={() => suspendMut.mutate({ companyAccessId: m.id, revokeAllSessions: true })}
                      >
                        <UserX className="h-3 w-3" />
                        إيقاف وإنهاء الجلسات
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Audit Log */}
        <div className="space-y-1.5">
          <div className="text-xs font-semibold">سجل العمليات ومحاولات الدخول (مُخفى البريد)</div>
          <div className="max-h-48 overflow-y-auto rounded-md border divide-y text-[11px]">
            {(overview?.events ?? []).length === 0 ? (
              <div className="p-3 text-center text-muted-foreground">لا توجد أحداث مسجلة بعد.</div>
            ) : (
              (overview?.events ?? []).map((ev: any) => (
                <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <Badge variant={ev.outcome === "allowed" ? "default" : "destructive"} className="text-[10px]">
                      {ev.outcome}
                    </Badge>
                    <span className="font-mono">{ev.event_type}</span>
                    {ev.email_masked ? <span className="text-muted-foreground font-mono">{ev.email_masked}</span> : null}
                  </div>
                  <span className="text-muted-foreground font-mono">
                    {new Date(ev.created_at).toLocaleString("ar-SA")}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
