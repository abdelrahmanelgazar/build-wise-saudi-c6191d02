import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  GENERIC_AUTH_RESPONSE,
  INVITE_AUTH_CONSTANTS,
  isValidEmailFormat,
  maskEmail,
  normalizeEmailKey,
} from "../lib/invite-auth-core";

describe("Invite-Only Auth Core & Security Invariants", () => {
  it("normalizes email keys by trimming and lowercasing while preserving dots and +tags", () => {
    expect(normalizeEmailKey("  User.Name+Tag@Company.COM  ")).toBe("user.name+tag@company.com");
    expect(normalizeEmailKey("a.b@example.com")).not.toBe(normalizeEmailKey("ab@example.com"));
    expect(normalizeEmailKey("user+1@example.com")).not.toBe(normalizeEmailKey("user@example.com"));
  });

  it("masks email addresses for audit logs without exposing the full address", () => {
    expect(maskEmail("abdelrahman@company.com")).toBe("ab***@company.com");
    expect(maskEmail("a@company.com")).toBe("a***@company.com");
    expect(maskEmail("invalid-email")).toBe("***");
    expect(maskEmail(null)).toBe("***");
  });

  it("validates email syntax strictly", () => {
    expect(isValidEmailFormat("name@company.com")).toBe(true);
    expect(isValidEmailFormat("not-an-email")).toBe(false);
    expect(isValidEmailFormat("missing@domain")).toBe(false);
  });

  it("enforces approved security constants and temporarily disables Google OAuth", () => {
    expect(INVITE_AUTH_CONSTANTS.GOOGLE_OAUTH_ENABLED).toBe(false);
    expect(INVITE_AUTH_CONSTANTS.RESEND_COOLDOWN_SECONDS).toBe(60);
    expect(INVITE_AUTH_CONSTANTS.OTP_TTL_SECONDS).toBe(300);
    expect(INVITE_AUTH_CONSTANTS.OTP_MAX_ATTEMPTS).toBe(5);
    expect(INVITE_AUTH_CONSTANTS.INVITE_DEFAULT_TTL_HOURS).toBe(24);
    expect(GENERIC_AUTH_RESPONSE.ar).toContain("إذا كان البريد مخوّلًا");
  });

  it("removes open signUp, direct signInWithOtp, and automatic seed_demo_data from auth.tsx", () => {
    const authPath = path.resolve(process.cwd(), "src/routes/auth.tsx");
    const content = fs.readFileSync(authPath, "utf8");
    expect(content).not.toContain("supabase.auth.signUp");
    expect(content).not.toContain("supabase.auth.signInWithOtp");
    expect(content).not.toContain("seed_demo_data");
    expect(content).toContain("requestOtpIfEligibleServerFn");
    expect(content).toContain("activateInvitationServerFn");
    expect(content).toContain("get_my_access_status");
  });

  it("enforces live get_my_access_status check in _authenticated/route.tsx", () => {
    const routePath = path.resolve(process.cwd(), "src/routes/_authenticated/route.tsx");
    const content = fs.readFileSync(routePath, "utf8");
    expect(content).toContain("get_my_access_status");
    expect(content).toContain("signOut");
  });

  it("migration 000031 removes automatic estimator grant and restricts private schema", () => {
    const migPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261224000031_invite_only_auth_schema.sql",
    );
    const sql = fs.readFileSync(migPath, "utf8");
    expect(sql).toContain("REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;");
    expect(sql).not.toMatch(/INSERT INTO public\.user_roles\(user_id,\s*role\)\s*VALUES\s*\(NEW\.id,\s*'estimator'\)/i);
    expect(sql).toContain("private.activate_invitation_atomic");
    expect(sql).toContain("public.has_active_company_access");
    expect(sql).toContain("REVOKE INSERT, UPDATE, DELETE ON public.workspace_memberships FROM anon, authenticated;");
  });

  it("wires TOTP MFA enrollment (QR/secret) and step-up verification (aal1 -> aal2) in settings and auth", () => {
    const mfaPath = path.resolve(process.cwd(), "src/components/settings/mfa-totp-panel.tsx");
    const mfaCode = fs.readFileSync(mfaPath, "utf8");
    expect(mfaCode).toContain("supabase.auth.mfa.enroll");
    expect(mfaCode).toContain("supabase.auth.mfa.challengeAndVerify");
    expect(mfaCode).toContain("qr_code");
    expect(mfaCode).toContain("AAL2");

    const settingsCode = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/settings.tsx"),
      "utf8",
    );
    expect(settingsCode).toContain("MfaTotpPanel");

    const authCode = fs.readFileSync(path.resolve(process.cwd(), "src/routes/auth.tsx"), "utf8");
    expect(authCode).toContain("getAuthenticatorAssuranceLevel");
    expect(authCode).toContain("challengeAndVerify");
  });

  it("migration 000033 & invite-auth-server allow company-less independent engineers via workspace_memberships", () => {
    const mig33Path = path.resolve(
      process.cwd(),
      "supabase/migrations/20261225000033_freelance_multi_company_workspace.sql",
    );
    const sql33 = fs.readFileSync(mig33Path, "utf8");
    expect(sql33).toContain("CREATE TABLE IF NOT EXISTS private.workspace_memberships");
    expect(sql33).toContain("public.get_or_bootstrap_my_workspace()");
    expect(sql33).toContain("public.has_active_company_access");
    expect(sql33).toContain("FROM private.workspace_memberships wm");
    expect(sql33).toContain("INSERT INTO private.workspace_memberships");

    const serverAuthCode = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/invite-auth-server.ts"),
      "utf8",
    );
    expect(serverAuthCode).toContain('.from("workspace_memberships")');
    expect(serverAuthCode).toContain('.from("workspaces")');
    expect(serverAuthCode).toContain("hasActiveCompany && !hasActiveWorkspace && !ownsWorkspace");
    expect(serverAuthCode).toContain("manageWorkspaceMembershipServerFn");
  });
});
