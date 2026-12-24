import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Loader2, ShieldAlert, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

interface MfaFactorRow {
  id: string;
  friendly_name?: string;
  factor_type: string;
  status: string;
}

export function MfaTotpPanel({ onLevelChanged }: { onLevelChanged?: () => void }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [currentLevel, setCurrentLevel] = useState<string>("aal1");
  const [nextLevel, setNextLevel] = useState<string>("aal1");
  const [factors, setFactors] = useState<MfaFactorRow[]>([]);

  // Enrollment state
  const [enrollFactorId, setEnrollFactorId] = useState<string | null>(null);
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  // Verification code (used for both initial enrollment and step-up aal1 -> aal2)
  const [totpCode, setTotpCode] = useState("");

  const refreshMfaState = useCallback(async () => {
    setLoading(true);
    try {
      const [{ data: aalData }, { data: factorData }] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);
      setCurrentLevel(aalData?.currentLevel ?? "aal1");
      setNextLevel(aalData?.nextLevel ?? "aal1");
      const totpFactors = (factorData?.totp ?? []) as MfaFactorRow[];
      setFactors(totpFactors);
    } catch {
      // Unauthenticated or local dev bypass
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMfaState();
  }, [refreshMfaState]);

  const verifiedFactor = factors.find((f) => f.status === "verified") ?? null;

  async function handleStartEnroll() {
    setBusy(true);
    try {
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "Taqdiri Authenticator",
      });
      if (error || !data) throw error ?? new Error("تعذر بدء تفعيل التحقق الثنائي.");
      setEnrollFactorId(data.id);
      setQrCode(data.totp.qr_code);
      setSecret(data.totp.secret);
      setTotpCode("");
      toast.success("امسح رمز QR بتطبيق Google Authenticator ثم أدخل الرمز المكون من 6 أرقام.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "تعذر بدء التفعيل.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyCode(targetFactorId: string) {
    const clean = totpCode.trim().replace(/\s+/g, "");
    if (!/^\d{6}$/.test(clean)) {
      toast.error("أدخل رمزاً رقمياً مكوناً من 6 أرقام.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: targetFactorId,
        code: clean,
      });
      if (error) throw error;
      setEnrollFactorId(null);
      setQrCode(null);
      setSecret(null);
      setTotpCode("");
      await refreshMfaState();
      onLevelChanged?.();
      toast.success("تم التحقق الثنائي بنجاح! جلستك الآن عند المستوى المحمي AAL2.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "رمز التحقق غير صحيح أو منتهي الصلاحية.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnenroll(factorId: string) {
    setBusy(true);
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) throw error;
      await refreshMfaState();
      onLevelChanged?.();
      toast.success("تمت إزالة تطبيق المصادقة.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "تعذرت إزالة تطبيق المصادقة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-border/60">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-primary" />
              التحقق الثنائي (MFA / Google Authenticator)
            </CardTitle>
            <CardDescription className="text-xs">
              اربط تطبيق Google Authenticator أو Microsoft Authenticator أو 1Password لرفع جلستك إلى المستوى <strong>AAL2</strong> المطلوب لعمليات الإدارة.
            </CardDescription>
          </div>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : currentLevel === "aal2" ? (
            <Badge className="gap-1 bg-emerald-600 text-white">
              <ShieldCheck className="h-3 w-3" />
              AAL2 — مفعّل ومحمي
            </Badge>
          ) : (
            <Badge variant="outline" className="gap-1 border-amber-500/40 text-amber-700 dark:text-amber-300">
              <ShieldAlert className="h-3 w-3" />
              AAL1 — يتطلب التحقق الثنائي للإدارة
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Step 1: Enrollment QR Flow */}
        {qrCode && enrollFactorId ? (
          <div className="rounded-lg border border-primary/30 bg-muted/20 p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
              <div className="flex flex-col items-center gap-2">
                <img
                  src={qrCode}
                  alt="رمز QR لربط Google Authenticator"
                  className="h-44 w-44 rounded-md border bg-white p-2"
                />
                <span className="text-[11px] text-muted-foreground">
                  امسح الرمز عبر تطبيق المصادقة على هاتفك
                </span>
              </div>
              <div className="space-y-3">
                {secret ? (
                  <div className="space-y-1">
                    <Label className="text-xs">أو أدخل المفتاح يدوياً:</Label>
                    <div className="flex items-center gap-2">
                      <Input readOnly value={secret} dir="ltr" className="h-8 font-mono text-xs bg-background" />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1 text-xs shrink-0"
                        onClick={() => {
                          void navigator.clipboard.writeText(secret);
                          toast.success("تم نسخ المفتاح.");
                        }}
                      >
                        <Copy className="h-3 w-3" />
                        نسخ
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="mfa-enroll-code" className="text-xs">
                    أدخل الرمز المكون من 6 أرقام للتأكيد:
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="mfa-enroll-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="123456"
                      dir="ltr"
                      className="h-9 text-center font-mono text-base tracking-widest"
                    />
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyCode(enrollFactorId)}
                      className="h-9 gap-1.5 text-xs shrink-0"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                      تأكيد وتفعيل
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Step 2: Existing factor needs step-up (aal1 -> aal2) */}
        {!qrCode && verifiedFactor && currentLevel !== "aal2" ? (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
            <div className="text-xs font-medium text-amber-800 dark:text-amber-200">
              حسابك مربوط بتطبيق المصادقة. أدخل الرمز المكون من 6 أرقام لرفع صلاحية جلستك إلى <strong>AAL2</strong>:
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456"
                dir="ltr"
                className="h-9 w-40 text-center font-mono text-base tracking-widest bg-background"
              />
              <Button
                type="button"
                disabled={busy}
                onClick={() => void handleVerifyCode(verifiedFactor.id)}
                className="h-9 gap-1.5 text-xs"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                تأكيد الرمز (AAL2)
              </Button>
            </div>
          </div>
        ) : null}

        {/* Step 3: No factor yet -> Enroll CTA */}
        {!qrCode && !verifiedFactor ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-3">
            <p className="text-xs text-muted-foreground">
              لم يتم ربط تطبيق مصادقة (TOTP) بهذا الحساب بعد. يجب ربطه قبل إدارة الدعوات والمستخدمين.
            </p>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void handleStartEnroll()}
              className="gap-1.5 text-xs"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Smartphone className="h-3.5 w-3.5" />}
              تفعيل Google Authenticator
            </Button>
          </div>
        ) : null}

        {/* Enrolled factors list */}
        {factors.length > 0 ? (
          <div className="divide-y rounded-md border text-xs">
            {factors.map((f) => (
              <div key={f.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  <span className="font-medium">{f.friendly_name || "TOTP Authenticator"}</span>
                  <Badge variant={f.status === "verified" ? "default" : "secondary"} className="text-[10px]">
                    {f.status}
                  </Badge>
                  {nextLevel === "aal2" && f.status === "verified" ? (
                    <span className="text-[10px] text-muted-foreground">(إلزامي عند الدخول)</span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 text-[11px] text-destructive"
                  disabled={busy || currentLevel !== "aal2"}
                  onClick={() => void handleUnenroll(f.id)}
                  title={currentLevel !== "aal2" ? "أكمل التحقق الثنائي أولاً للإزالة" : "إزالة"}
                >
                  <Trash2 className="h-3 w-3" />
                  إزالة
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
