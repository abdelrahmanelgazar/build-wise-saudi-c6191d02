import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { isLocalDevelopment } from "@/lib/local-development";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Building2, KeyRound, Loader2, Moon, ShieldCheck, Sun } from "lucide-react";
import { TaqdiriBrand } from "@/components/taqdiri-brand";
import { toast } from "sonner";
import { useLanguage } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { LanguageSwitcher } from "@/components/ui/language-switcher";
import { clearActiveWorkspaceContext } from "@/lib/active-project";
import {
  GENERIC_AUTH_RESPONSE,
  GENERIC_SIGNIN_ERROR,
  INVITE_AUTH_CONSTANTS,
  type MyAccessStatusResult,
} from "@/lib/invite-auth-core";
import {
  activateInvitationServerFn,
  requestOtpIfEligibleServerFn,
} from "@/lib/invite-auth-server";

export const Route = createFileRoute("/auth")({
  ssr: import.meta.env.DEV ? false : undefined,
  beforeLoad: () => {
    if (isLocalDevelopment()) throw redirect({ to: "/boq" });
  },
  head: () => ({
    meta: [
      { title: "تسجيل الدخول — تقديري | Taqdiri Sign In" },
      { name: "description", content: "منصة تقديري لتسعير المقاولات وإدارة المشاريع والمناقصات وتحليل الأسعار في السوق السعودي." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const [mode, setMode] = useState<"signin" | "otp" | "activate">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteToken, setInviteToken] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [loading, setLoading] = useState(false);

  const genericMsg = language === "en" ? GENERIC_AUTH_RESPONSE.en : GENERIC_AUTH_RESPONSE.ar;
  const genericErr = language === "en" ? GENERIC_SIGNIN_ERROR.en : GENERIC_SIGNIN_ERROR.ar;

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tokenParam = params.get("invite");
      if (tokenParam) {
        setInviteToken(tokenParam);
        setMode("activate");
      }
    }
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  async function verifyApprovedAccessAndRedirect() {
    const { data, error } = await supabase.rpc("get_my_access_status" as never);
    const status = data as MyAccessStatusResult | null;
    if (error || !status?.allowed) {
      clearActiveWorkspaceContext();
      await supabase.auth.signOut();
      toast.error(genericErr);
      return false;
    }

    // If the user has an enrolled TOTP factor and session is still AAL1, require step-up first.
    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aalData?.nextLevel === "aal2" && aalData.currentLevel !== "aal2") {
      const { data: factorData } = await supabase.auth.mfa.listFactors();
      const verifiedTotp = factorData?.totp?.find((f) => f.status === "verified");
      if (verifiedTotp) {
        setMfaFactorId(verifiedTotp.id);
        return false;
      }
    }

    navigate({ to: "/boq", replace: true });
    return true;
  }

  async function handleVerifyMfaStepUp(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaFactorId) return;
    const clean = mfaCode.trim().replace(/\s+/g, "");
    if (!/^\d{6}$/.test(clean)) {
      toast.error("أدخل رمزاً رقمياً مكوناً من 6 أرقام من تطبيق المصادقة.");
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaFactorId,
        code: clean,
      });
      if (error) {
        toast.error("رمز التحقق الثنائي غير صحيح أو منتهي الصلاحية.");
        return;
      }
      setMfaFactorId(null);
      setMfaCode("");
      navigate({ to: "/boq", replace: true });
    } catch {
      toast.error("تعذر التحقق من الرمز الثنائي.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) {
        void verifyApprovedAccessAndRedirect();
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        void verifyApprovedAccessAndRedirect();
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) {
      toast.error(t("auth.errorFill", "يرجى تعبئة البريد الإلكتروني وكلمة المرور"));
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        toast.error(genericErr);
        return;
      }
      await verifyApprovedAccessAndRedirect();
    } catch {
      toast.error(genericErr);
    } finally {
      setLoading(false);
    }
  }

  async function handleSendOtp(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!email) {
      toast.error(t("auth.enterEmailFirst", "يرجى كتابة البريد الإلكتروني أولاً"));
      return;
    }
    if (resendCooldown > 0) return;

    setLoading(true);
    try {
      await requestOtpIfEligibleServerFn({
        data: {
          email: email.trim(),
          redirectTo: `${window.location.origin}/auth`,
        },
      });
      setOtpSent(true);
      setResendCooldown(INVITE_AUTH_CONSTANTS.RESEND_COOLDOWN_SECONDS);
      toast.success(genericMsg);
    } catch {
      toast.success(genericMsg);
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !otpCode) {
      toast.error(t("auth.enterOtpCode", "يرجى إدخال رمز التحقق المكون من 6 أرقام"));
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim(),
        token: otpCode.trim(),
        type: "email",
      });
      if (error || !data.session) {
        toast.error(genericErr);
        return;
      }
      await verifyApprovedAccessAndRedirect();
    } catch {
      toast.error(genericErr);
    } finally {
      setLoading(false);
    }
  }

  async function handleActivateInvitation(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteToken.trim() || !email.trim() || password.length < 8) {
      toast.error("يرجى إدخال رمز الدعوة والبريد المعتمد وكلمة مرور من 8 أحرف على الأقل.");
      return;
    }
    setLoading(true);
    try {
      const result = await activateInvitationServerFn({
        data: {
          token: inviteToken.trim(),
          email: email.trim(),
          password,
        },
      });
      if (!result.ok) {
        toast.error(result.error || genericErr);
        return;
      }
      toast.success("تم تفعيل الدعوة بنجاح! يمكنك تسجيل الدخول الآن.");
      setMode("signin");
      setInviteToken("");
    } catch {
      toast.error(genericErr);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background bg-[radial-gradient(ellipse_at_top,rgba(29,78,216,0.10),transparent_65%)] dark:bg-[radial-gradient(ellipse_at_top,rgba(37,99,235,0.22),transparent_65%)] px-4 py-16">
      <div className="absolute top-4 left-4 flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "التبديل إلى الوضع الفاتح" : "التبديل إلى الوضع الداكن"}
          title={theme === "dark" ? "الوضع الفاتح" : "الوضع الداكن"}
          className="h-8 gap-1.5 text-xs"
        >
          {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">{theme === "dark" ? "فاتح" : "داكن"}</span>
        </Button>
        <LanguageSwitcher />
      </div>

      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <h1>
            <TaqdiriBrand hero />
          </h1>
          <p className="mt-4 text-lg font-bold text-foreground">
            {t("auth.brandTagline", "دقة في التسعير، ثقة في القرار")}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("auth.brandSubtitle", "منصة تسعير المقاولات وإدارة المناقصات")}
          </p>
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-0.5 text-[11px] font-medium text-primary dark:text-blue-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            الدخول مقتصر على الحسابات المعتمدة بالدعوة فقط
          </p>
        </div>

        <Card className="border-border bg-card p-6 shadow-lg">
          {mfaFactorId ? (
            <form onSubmit={handleVerifyMfaStepUp} className="space-y-4">
              <div className="space-y-1 text-center">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary mx-auto">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <h2 className="text-sm font-bold">التحقق الثنائي (تطبيق المصادقة MFA)</h2>
                <p className="text-[11px] text-muted-foreground">
                  أدخل الرمز المكون من 6 أرقام من تطبيق المصادقة لاستكمال الدخول.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mfa-login-code">رمز التحقق (6 أرقام)</Label>
                <Input
                  id="mfa-login-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  dir="ltr"
                  className="text-center font-mono text-lg tracking-widest"
                  autoFocus
                  required
                />
              </div>
              <Button type="submit" disabled={loading} className="w-full">
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "تأكيد الدخول (AAL2)"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full text-xs text-muted-foreground"
                onClick={async () => {
                  setMfaFactorId(null);
                  setMfaCode("");
                  await supabase.auth.signOut();
                }}
              >
                إلغاء وتسجيل الخروج
              </Button>
            </form>
          ) : (
            <Tabs value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="signin">{t("auth.signInTab", "دخول")}</TabsTrigger>
              <TabsTrigger value="otp">{t("auth.otpTab", "كود التحقق (OTP)")}</TabsTrigger>
              <TabsTrigger value="activate">{t("auth.activateTab", "تفعيل دعوة")}</TabsTrigger>
            </TabsList>

            {/* Email + Password */}
            <TabsContent value="signin" className="mt-5">
              <form onSubmit={handleSignIn} className="space-y-4">
                <FormFields
                  email={email}
                  password={password}
                  setEmail={setEmail}
                  setPassword={setPassword}
                />
                <Button type="submit" disabled={loading} className="w-full">
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : t("auth.signInButton", "تسجيل الدخول")}
                </Button>
              </form>
            </TabsContent>

            {/* OTP Tab */}
            <TabsContent value="otp" className="mt-5">
              {!otpSent ? (
                <form onSubmit={handleSendOtp} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="otp-email">{t("auth.emailLabel", "البريد الإلكتروني")}</Label>
                    <Input
                      id="otp-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={t("auth.emailPlaceholder", "name@company.com")}
                      dir="ltr"
                      required
                    />
                    <p className="text-[11px] text-muted-foreground">{genericMsg}</p>
                  </div>
                  <Button type="submit" disabled={loading || resendCooldown > 0} className="w-full">
                    {loading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : resendCooldown > 0 ? (
                      `إعادة المحاولة بعد ${resendCooldown} ثانية`
                    ) : (
                      t("auth.sendOtp", "إرسال كود التحقق للبريد")
                    )}
                  </Button>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="otp-code">{t("auth.otpLabel", "رمز التحقق (6 أرقام)")}</Label>
                    <Input
                      id="otp-code"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={8}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      className="text-center font-mono text-lg tracking-widest"
                      dir="ltr"
                      autoFocus
                      required
                    />
                    <p className="text-[11px] text-muted-foreground text-center">{genericMsg}</p>
                  </div>
                  <Button type="submit" disabled={loading} className="w-full">
                    {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : t("auth.verifyOtp", "تأكيد الكود والدخول")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loading || resendCooldown > 0}
                    onClick={() => {
                      setOtpSent(false);
                      setOtpCode("");
                    }}
                    className="w-full text-xs text-muted-foreground"
                  >
                    {resendCooldown > 0
                      ? `تغيير البريد أو إعادة الإرسال (${resendCooldown}ث)`
                      : t("auth.changeEmailOrResend", "تغيير البريد أو إعادة الإرسال")}
                  </Button>
                </form>
              )}
            </TabsContent>

            {/* Invite Activation Tab */}
            <TabsContent value="activate" className="mt-5">
              <form onSubmit={handleActivateInvitation} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="invite-token" className="flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-primary" />
                    رمز الدعوة
                  </Label>
                  <Input
                    id="invite-token"
                    type="text"
                    value={inviteToken}
                    onChange={(e) => setInviteToken(e.target.value)}
                    placeholder="أدخل رمز الدعوة الوارد من الإدارة"
                    dir="ltr"
                    required
                  />
                </div>
                <FormFields
                  email={email}
                  password={password}
                  setEmail={setEmail}
                  setPassword={setPassword}
                  minPasswordLength={8}
                />
                <Button type="submit" disabled={loading} className="w-full">
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "تفعيل الدعوة وتعيين كلمة المرور"}
                </Button>
              </form>
            </TabsContent>
          </Tabs>
          )}

          {!INVITE_AUTH_CONSTANTS.GOOGLE_OAUTH_ENABLED ? (
            <div className="mt-5 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-center text-[11px] text-muted-foreground">
              تم تعطيل الدخول عبر Google مؤقتاً لحين استكمال اختبارات ربط الحسابات المعتمدة.
            </div>
          ) : null}
        </Card>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <Building2 className="h-3.5 w-3.5 shrink-0" />
          {t("auth.footerNote", "مُصمَّم لشركات المقاولات في المملكة العربية السعودية")}
        </p>
      </div>
    </div>
  );
}

function FormFields({
  email,
  password,
  setEmail,
  setPassword,
  minPasswordLength = 6,
}: {
  email: string;
  password: string;
  setEmail: (v: string) => void;
  setPassword: (v: string) => void;
  minPasswordLength?: number;
}) {
  const { t } = useLanguage();

  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="email">{t("auth.emailLabel", "البريد الإلكتروني")}</Label>
        <Input
          id="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("auth.emailPlaceholder", "name@company.com")}
          dir="ltr"
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">{t("auth.passwordLabel", "كلمة المرور")}</Label>
        <Input
          id="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
          dir="ltr"
          required
          minLength={minPasswordLength}
        />
      </div>
    </>
  );
}
