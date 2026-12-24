/**
 * Pure, browser-safe core helpers and security constants for Taqdiri Invite-Only Auth.
 * Rules match docs/INVITE_ONLY_AUTH_AR.md exactly.
 */

export const INVITE_AUTH_CONSTANTS = {
  /** Resend cooldown in seconds for OTP and email instructions */
  RESEND_COOLDOWN_SECONDS: 60,
  /** Target OTP expiration window in seconds (5 minutes) */
  OTP_TTL_SECONDS: 300,
  /** Max verification attempts per OTP challenge */
  OTP_MAX_ATTEMPTS: 5,
  /** Default invitation link lifetime in hours */
  INVITE_DEFAULT_TTL_HOURS: 24,
  /** Google OAuth temporarily disabled per approved security decision until staging tests pass */
  GOOGLE_OAUTH_ENABLED: false,
} as const;

export const GENERIC_AUTH_RESPONSE = {
  ar: "إذا كان البريد مخوّلًا، ستصلك تعليمات الدخول.",
  en: "If this email is authorized, you will receive sign-in instructions.",
} as const;

export const GENERIC_SIGNIN_ERROR = {
  ar: "تعذر إتمام تسجيل الدخول. تأكد من البيانات أو تواصل مع إدارة المنصة.",
  en: "Unable to complete sign-in. Verify your credentials or contact platform administration.",
} as const;

/**
 * Normalizes email for exact-key matching: trim surrounding whitespace and lowercase only.
 * Explicitly preserves dots and `+tag` suffixes to avoid silent identity collisions.
 */
export function normalizeEmailKey(rawEmail: string): string {
  return rawEmail.trim().toLowerCase();
}

export function isValidEmailFormat(rawEmail: string): boolean {
  const norm = normalizeEmailKey(rawEmail);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(norm);
}

/**
 * Masks an email address before writing to audit/attempt logs.
 * Example: "abdelrahman@company.com" -> "ab***@company.com"
 */
export function maskEmail(rawEmail: string | null | undefined): string {
  if (!rawEmail) return "***";
  const norm = normalizeEmailKey(rawEmail);
  const atIndex = norm.indexOf("@");
  if (atIndex <= 0) return "***";
  const local = norm.slice(0, atIndex);
  const domain = norm.slice(atIndex + 1);
  if (!domain) return "***";
  if (local.length <= 2) return `${local.slice(0, 1)}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

export type AccessStatus = "invited" | "active" | "suspended" | "expired";

export interface ApprovedCompanyEntry {
  company_id: string;
  company_name: string;
  role: string;
  workspace_role: string;
  expires_at: string | null;
}

export interface ApprovedWorkspaceEntry {
  workspace_id: string;
  name: string;
  role: string;
  scope_mode: string;
}

export interface MyAccessStatusResult {
  allowed: boolean;
  reason: string;
  identity_id?: string;
  companies: ApprovedCompanyEntry[];
  workspaces?: ApprovedWorkspaceEntry[];
  can_create_company?: boolean;
}
