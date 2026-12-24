import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  GENERIC_AUTH_RESPONSE,
  INVITE_AUTH_CONSTANTS,
  isValidEmailFormat,
  maskEmail,
  normalizeEmailKey,
} from "./invite-auth-core";

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateSecureToken(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function getAdminSupabase() {
  const url = process.env["VITE_SUPABASE_URL"] || process.env["SUPABASE_URL"];
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !serviceKey) {
    throw new Error("Server auth configuration missing (SUPABASE_SERVICE_ROLE_KEY).");
  }
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function isWithinActiveWindow(row: { starts_at?: string | null; expires_at?: string | null; revoked_at?: string | null }): boolean {
  if (row.revoked_at) return false;
  const now = Date.now();
  if (row.starts_at && new Date(row.starts_at).getTime() > now) return false;
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return false;
  return true;
}

async function requireMfaAdmin(accessToken: string, companyId?: string, workspaceId?: string) {
  const admin = await getAdminSupabase();
  const { data: userData, error: userErr } = await admin.auth.getUser(accessToken);
  if (userErr || !userData.user) {
    throw new Error("غير مصرح: جلسة المستخدم غير صالحة.");
  }

  // Decode JWT claims to check assurance level (aal2 required for admin actions)
  const parts = accessToken.split(".");
  let aal = "aal1";
  if (parts.length === 3 && parts[1]) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
      if (typeof payload?.aal === "string") aal = payload.aal;
    } catch {
      aal = "aal1";
    }
  }
  if (aal !== "aal2") {
    throw new Error("يتطلب تنفيذ عمليات الإدارة التحقق الثنائي (MFA / AAL2).");
  }

  const userId = userData.user.id;
  let targetWorkspaceId = workspaceId;
  if (!targetWorkspaceId && companyId) {
    const { data: compRow } = await admin
      .from("companies")
      .select("workspace_id")
      .eq("id", companyId)
      .maybeSingle();
    targetWorkspaceId = (compRow as { workspace_id?: string } | null)?.workspace_id;
  }

  const { data: roleRows } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin");
  const hasGlobalAdminRole = Boolean(roleRows && roleRows.length > 0);

  let isWorkspaceOwnerOrAdmin = false;
  if (targetWorkspaceId) {
    const { data: wsRow } = await admin
      .from("workspaces")
      .select("id, owner_user_id")
      .eq("id", targetWorkspaceId)
      .maybeSingle();
    if ((wsRow as { owner_user_id?: string | null } | null)?.owner_user_id === userId) {
      isWorkspaceOwnerOrAdmin = true;
    } else {
      const { data: identity } = await admin
        .schema("private")
        .from("approved_identities")
        .select("id, status, disabled_at")
        .eq("auth_user_id", userId)
        .maybeSingle();
      if (identity && identity.status === "active" && !identity.disabled_at) {
        const { data: wsMember } = await admin
          .schema("private")
          .from("workspace_memberships")
          .select("workspace_role, scope_mode, status, starts_at, expires_at, revoked_at")
          .eq("identity_id", identity.id)
          .eq("workspace_id", targetWorkspaceId)
          .eq("status", "active")
          .maybeSingle();
        if (
          wsMember &&
          wsMember.workspace_role === "data_admin" &&
          wsMember.scope_mode === "all_companies" &&
          isWithinActiveWindow(wsMember)
        ) {
          isWorkspaceOwnerOrAdmin = true;
        }
      }
    }
  }

  if (!hasGlobalAdminRole && !isWorkspaceOwnerOrAdmin) {
    throw new Error("غير مصرح: هذه العملية متاحة للمسؤولين فقط.");
  }

  if (companyId) {
    const { data: active } = await admin.rpc("has_active_company_access", {
      _user_id: userId,
      _company_id: companyId,
    });
    if (!active) {
      throw new Error("غير مصرح: ليس لديك عضوية إدارية نشطة في هذه الشركة.");
    }
  }

  if (workspaceId) {
    const { data: wsAccess } = await admin.rpc("has_active_workspace_access", {
      _user_id: userId,
      _workspace_id: workspaceId,
    });
    if (!wsAccess && !isWorkspaceOwnerOrAdmin) {
      throw new Error("غير مصرح: ليس لديك صلاحية إدارة نشطة في مساحة العمل هذه.");
    }
  }

  return { admin, actor: userData.user };
}

/**
 * Non-enumerating OTP request gate.
 * Always returns the exact same generic message for valid email syntax.
 * Only sends OTP with shouldCreateUser=false when identity is active and linked.
 */
export const requestOtpIfEligibleServerFn = createServerFn({ method: "POST" })
  .validator((raw: unknown) =>
    z.object({ email: z.string().min(3).max(320), redirectTo: z.string().url().optional() }).parse(raw),
  )
  .handler(async ({ data }) => {
    const emailRaw = data.email.trim();
    if (!isValidEmailFormat(emailRaw)) {
      return { ok: true, message: GENERIC_AUTH_RESPONSE.ar, messageEn: GENERIC_AUTH_RESPONSE.en };
    }

    const emailKey = normalizeEmailKey(emailRaw);
    const masked = maskEmail(emailRaw);

    try {
      const admin = await getAdminSupabase();

      const { data: identity } = await admin
        .schema("private")
        .from("approved_identities")
        .select("id, auth_user_id, status, disabled_at")
        .eq("email_key", emailKey)
        .maybeSingle();

      if (!identity || identity.status !== "active" || identity.disabled_at || !identity.auth_user_id) {
        await admin.schema("private").from("access_events").insert({
          target_identity_id: identity?.id ?? null,
          event_type: "otp_request",
          outcome: "denied",
          email_masked: masked,
          metadata: { reason: !identity ? "not_approved" : identity.status },
        });
        return { ok: true, message: GENERIC_AUTH_RESPONSE.ar, messageEn: GENERIC_AUTH_RESPONSE.en };
      }

      const [{ data: activeCompanyMemberships }, { data: activeWorkspaceMemberships }, { data: ownedWorkspaces }] =
        await Promise.all([
          admin
            .schema("private")
            .from("company_access")
            .select("id, starts_at, expires_at, revoked_at")
            .eq("identity_id", identity.id)
            .eq("status", "active")
            .is("revoked_at", null),
          admin
            .schema("private")
            .from("workspace_memberships")
            .select("id, starts_at, expires_at, revoked_at")
            .eq("identity_id", identity.id)
            .eq("status", "active")
            .is("revoked_at", null),
          admin
            .from("workspaces")
            .select("id")
            .eq("owner_user_id", identity.auth_user_id)
            .limit(1),
        ]);

      const hasActiveCompany = (activeCompanyMemberships ?? []).some((m) => isWithinActiveWindow(m));
      const hasActiveWorkspace = (activeWorkspaceMemberships ?? []).some((m) => isWithinActiveWindow(m));
      const ownsWorkspace = Boolean(ownedWorkspaces && ownedWorkspaces.length > 0);

      if (!hasActiveCompany && !hasActiveWorkspace && !ownsWorkspace) {
        await admin.schema("private").from("access_events").insert({
          target_identity_id: identity.id,
          event_type: "otp_request",
          outcome: "denied",
          email_masked: masked,
          metadata: { reason: "no_active_workspace_or_company" },
        });
        return { ok: true, message: GENERIC_AUTH_RESPONSE.ar, messageEn: GENERIC_AUTH_RESPONSE.en };
      }

      const { error: otpErr } = await admin.auth.signInWithOtp({
        email: emailKey,
        options: {
          shouldCreateUser: false,
          ...(data.redirectTo ? { emailRedirectTo: data.redirectTo } : {}),
        },
      });

      await admin.schema("private").from("access_events").insert({
        target_identity_id: identity.id,
        event_type: "otp_request",
        outcome: otpErr ? "error" : "allowed",
        email_masked: masked,
        metadata: otpErr ? { code: otpErr.name } : {},
      });
    } catch {
      // Fail-closed: never leak internal errors or account existence.
    }

    return { ok: true, message: GENERIC_AUTH_RESPONSE.ar, messageEn: GENERIC_AUTH_RESPONSE.en };
  });

/**
 * Atomic single-use invitation activation.
 * Creates/links the Auth user ONLY after validating the invitation token hash & email match.
 */
export const activateInvitationServerFn = createServerFn({ method: "POST" })
  .validator((raw: unknown) =>
    z
      .object({
        token: z.string().min(16).max(256),
        email: z.string().email().max(320),
        password: z.string().min(8).max(128),
      })
      .parse(raw),
  )
  .handler(async ({ data }) => {
    const admin = await getAdminSupabase();
    const emailKey = normalizeEmailKey(data.email);
    const tokenHash = await sha256Hex(data.token.trim());

    const { data: inv } = await admin
      .schema("private")
      .from("access_invitations")
      .select("id, company_access_id, expires_at, consumed_at, revoked_at")
      .eq("token_hash", tokenHash)
      .maybeSingle();

    if (!inv || inv.consumed_at || inv.revoked_at || new Date(inv.expires_at).getTime() <= Date.now()) {
      return { ok: false, error: "الدعوة غير صالحة أو منتهية الصلاحية." };
    }

    const { data: access } = await admin
      .schema("private")
      .from("company_access")
      .select("id, identity_id")
      .eq("id", inv.company_access_id)
      .single();

    const { data: identity } = await admin
      .schema("private")
      .from("approved_identities")
      .select("id, email_key, auth_user_id, status")
      .eq("id", access?.identity_id)
      .single();

    if (!identity || identity.email_key !== emailKey || identity.status === "suspended") {
      return { ok: false, error: "الدعوة غير مطابقة لهذا البريد الإلكتروني." };
    }

    let authUserId = identity.auth_user_id as string | null;
    if (!authUserId) {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: emailKey,
        password: data.password,
        email_confirm: true,
      });
      if (createErr || !created.user) {
        return { ok: false, error: "تعذر تفعيل الحساب. تواصل مع الإدارة." };
      }
      authUserId = created.user.id;
    } else {
      await admin.auth.admin.updateUserById(authUserId, { password: data.password });
    }

    const { data: result, error: rpcErr } = await admin
      .schema("private")
      .rpc("activate_invitation_atomic", {
        p_token_hash: tokenHash,
        p_auth_user_id: authUserId,
        p_verified_email: emailKey,
      });

    if (rpcErr || !result?.ok) {
      return { ok: false, error: "تعذر إتمام التفعيل. ربما استُخدمت الدعوة مسبقاً." };
    }

    return { ok: true, companyId: result.company_id as string };
  });

export const adminInviteIdentityServerFn = createServerFn({ method: "POST" })
  .validator((raw: unknown) =>
    z
      .object({
        accessToken: z.string().min(10),
        companyId: z.string().uuid(),
        email: z.string().email().max(320),
        role: z.enum(["admin", "estimation_manager", "estimator", "viewer"]),
        workspaceRole: z.enum([
          "pricing_engineer",
          "procurement",
          "discipline_reviewer",
          "approver",
          "data_admin",
        ]),
        expiresInHours: z.number().int().min(1).max(720).default(INVITE_AUTH_CONSTANTS.INVITE_DEFAULT_TTL_HOURS),
      })
      .parse(raw),
  )
  .handler(async ({ data }) => {
    const { admin, actor } = await requireMfaAdmin(data.accessToken, data.companyId);
    const emailKey = normalizeEmailKey(data.email);

    if (actor.email && normalizeEmailKey(actor.email) === emailKey) {
      throw new Error("لا يمكن للمسؤول دعوة نفسه أو ترقية صلاحياته ذاتياً.");
    }

    const { data: identity, error: idErr } = await admin
      .schema("private")
      .from("approved_identities")
      .upsert(
        {
          email_raw: data.email.trim(),
          email_key: emailKey,
          status: "invited",
          created_by: actor.id,
        },
        { onConflict: "email_key" },
      )
      .select("id")
      .single();
    if (idErr || !identity) throw idErr ?? new Error("Failed to create approved identity");

    const { data: access, error: accErr } = await admin
      .schema("private")
      .from("company_access")
      .upsert(
        {
          identity_id: identity.id,
          company_id: data.companyId,
          role: data.role,
          workspace_role: data.workspaceRole,
          status: "invited",
          approved_by: actor.id,
          expires_at: new Date(Date.now() + data.expiresInHours * 3600_000).toISOString(),
        },
        { onConflict: "identity_id,company_id" },
      )
      .select("id")
      .single();
    if (accErr || !access) throw accErr ?? new Error("Failed to create company access");

    // Revoke any previous unconsumed invitations for this membership
    await admin
      .schema("private")
      .from("access_invitations")
      .update({ revoked_at: new Date().toISOString() })
      .eq("company_access_id", access.id)
      .is("consumed_at", null)
      .is("revoked_at", null);

    const rawToken = generateSecureToken();
    const tokenHash = await sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + data.expiresInHours * 3600_000).toISOString();

    await admin.schema("private").from("access_invitations").insert({
      company_access_id: access.id,
      token_hash: tokenHash,
      expires_at: expiresAt,
      created_by: actor.id,
    });

    await admin.schema("private").from("access_events").insert({
      actor_user_id: actor.id,
      target_identity_id: identity.id,
      company_id: data.companyId,
      event_type: "invitation_issued",
      outcome: "allowed",
      email_masked: maskEmail(data.email),
      metadata: { role: data.role, expires_at: expiresAt },
    });

    return { ok: true, token: rawToken, expiresAt, companyAccessId: access.id };
  });

export const adminSuspendAccessServerFn = createServerFn({ method: "POST" })
  .validator((raw: unknown) =>
    z
      .object({
        accessToken: z.string().min(10),
        companyId: z.string().uuid(),
        companyAccessId: z.string().uuid(),
        revokeAllSessions: z.boolean().default(true),
      })
      .parse(raw),
  )
  .handler(async ({ data }) => {
    const { admin, actor } = await requireMfaAdmin(data.accessToken, data.companyId);

    const { data: access } = await admin
      .schema("private")
      .from("company_access")
      .select("id, identity_id, company_id, role")
      .eq("id", data.companyAccessId)
      .eq("company_id", data.companyId)
      .single();

    if (!access) throw new Error("لم يتم العثور على سجل العضوية.");

    const { data: identity } = await admin
      .schema("private")
      .from("approved_identities")
      .select("id, auth_user_id, email_raw")
      .eq("id", access.identity_id)
      .single();

    if (identity?.auth_user_id === actor.id) {
      throw new Error("لا يمكن للمسؤول إيقاف حسابه الحالي.");
    }

    await admin
      .schema("private")
      .from("company_access")
      .update({
        status: "suspended",
        revoked_by: actor.id,
        revoked_at: new Date().toISOString(),
      })
      .eq("id", data.companyAccessId);

    if (data.revokeAllSessions && identity) {
      await admin
        .schema("private")
        .from("approved_identities")
        .update({ status: "suspended", disabled_at: new Date().toISOString() })
        .eq("id", identity.id);

      if (identity.auth_user_id) {
        await admin.auth.admin.signOut(identity.auth_user_id, "global");
      }
    }

    await admin.schema("private").from("access_events").insert({
      actor_user_id: actor.id,
      target_identity_id: identity?.id ?? null,
      company_id: data.companyId,
      event_type: data.revokeAllSessions ? "identity_suspended" : "company_access_suspended",
      outcome: "allowed",
      email_masked: maskEmail(identity?.email_raw),
    });

    return { ok: true };
  });

export const adminListAccessOverviewServerFn = createServerFn({ method: "POST" })
  .validator((raw: unknown) =>
    z.object({ accessToken: z.string().min(10), companyId: z.string().uuid() }).parse(raw),
  )
  .handler(async ({ data }) => {
    const { admin } = await requireMfaAdmin(data.accessToken, data.companyId);

    const [{ data: memberships }, { data: events }] = await Promise.all([
      admin
        .schema("private")
        .from("company_access")
        .select("id, identity_id, company_id, role, workspace_role, status, expires_at, created_at")
        .eq("company_id", data.companyId)
        .order("created_at", { ascending: false }),
      admin
        .schema("private")
        .from("access_events")
        .select("id, event_type, outcome, email_masked, metadata, created_at")
        .eq("company_id", data.companyId)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    return { memberships: memberships ?? [], events: events ?? [] };
  });

export type WorkspaceMembershipRole =
  | "pricing_engineer"
  | "procurement"
  | "discipline_reviewer"
  | "approver"
  | "data_admin";

export const manageWorkspaceMembershipServerFn = createServerFn({ method: "POST" })
  .validator((raw: unknown) =>
    z
      .object({
        accessToken: z.string().min(10),
        workspaceId: z.string().uuid(),
        action: z.enum(["list", "assign", "remove"]),
        targetUserId: z.string().uuid().optional(),
        role: z
          .enum(["pricing_engineer", "procurement", "discipline_reviewer", "approver", "data_admin"])
          .optional(),
        scopeMode: z.enum(["all_companies", "scoped_companies"]).default("all_companies"),
        membershipId: z.string().uuid().optional(),
      })
      .parse(raw),
  )
  .handler(async ({ data }) => {
    const { admin, actor } = await requireMfaAdmin(data.accessToken, undefined, data.workspaceId);

    if (data.action === "list") {
      const { data: memberships, error } = await admin
        .from("workspace_memberships")
        .select("id, workspace_id, user_id, role, created_at")
        .eq("workspace_id", data.workspaceId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return { ok: true, memberships: memberships ?? [] };
    }

    if (data.action === "assign") {
      const targetUserId = data.targetUserId ?? actor.id;
      const role = data.role ?? "pricing_engineer";
      if (targetUserId === actor.id) {
        const { data: ws } = await admin
          .from("workspaces")
          .select("owner_user_id")
          .eq("id", data.workspaceId)
          .maybeSingle();
        if ((ws as { owner_user_id?: string | null } | null)?.owner_user_id !== actor.id) {
          throw new Error("لا يمكن للمسؤول تعديل دوره ذاتياً إلا لمالك مساحة العمل.");
        }
      }

      const { data: targetIdentity } = await admin
        .schema("private")
        .from("approved_identities")
        .select("id")
        .eq("auth_user_id", targetUserId)
        .maybeSingle();

      if (targetIdentity?.id) {
        const { error: privErr } = await admin
          .schema("private")
          .from("workspace_memberships")
          .upsert(
            {
              identity_id: targetIdentity.id,
              workspace_id: data.workspaceId,
              workspace_role: role,
              scope_mode: data.scopeMode,
              status: "active",
              revoked_at: null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "identity_id,workspace_id" },
          );
        if (privErr) throw privErr;
      }

      const { data: row, error: pubErr } = await admin
        .from("workspace_memberships")
        .upsert(
          {
            workspace_id: data.workspaceId,
            user_id: targetUserId,
            role,
          },
          { onConflict: "workspace_id,user_id,role" },
        )
        .select("id, workspace_id, user_id, role, created_at")
        .single();
      if (pubErr) throw pubErr;

      await admin.schema("private").from("access_events").insert({
        actor_user_id: actor.id,
        target_identity_id: targetIdentity?.id ?? null,
        event_type: "workspace_membership_assigned",
        outcome: "allowed",
        metadata: { workspace_id: data.workspaceId, target_user_id: targetUserId, role, scope_mode: data.scopeMode },
      });

      return { ok: true, membership: row };
    }

    // action === "remove"
    if (!data.membershipId) {
      throw new Error("معرّف العضوية مطلوب للحذف.");
    }

    const { data: existing, error: findErr } = await admin
      .from("workspace_memberships")
      .select("id, workspace_id, user_id, role")
      .eq("id", data.membershipId)
      .eq("workspace_id", data.workspaceId)
      .maybeSingle();
    if (findErr) throw findErr;
    if (!existing) {
      throw new Error("لم يتم العثور على سجل العضوية في مساحة العمل.");
    }

    const { data: ws } = await admin
      .from("workspaces")
      .select("owner_user_id")
      .eq("id", data.workspaceId)
      .maybeSingle();
    if ((ws as { owner_user_id?: string | null } | null)?.owner_user_id === existing.user_id && existing.role === "data_admin") {
      throw new Error("لا يمكن إزالة صلاحية مالك مساحة العمل.");
    }

    const { error: delErr } = await admin
      .from("workspace_memberships")
      .delete()
      .eq("id", data.membershipId)
      .eq("workspace_id", data.workspaceId);
    if (delErr) throw delErr;

    const { data: remainingPub } = await admin
      .from("workspace_memberships")
      .select("id")
      .eq("workspace_id", data.workspaceId)
      .eq("user_id", existing.user_id)
      .limit(1);

    if (!remainingPub || remainingPub.length === 0) {
      const { data: targetIdentity } = await admin
        .schema("private")
        .from("approved_identities")
        .select("id")
        .eq("auth_user_id", existing.user_id)
        .maybeSingle();
      if (targetIdentity?.id) {
        await admin
          .schema("private")
          .from("workspace_memberships")
          .update({
            status: "suspended",
            revoked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("identity_id", targetIdentity.id)
          .eq("workspace_id", data.workspaceId);
      }
    }

    await admin.schema("private").from("access_events").insert({
      actor_user_id: actor.id,
      event_type: "workspace_membership_removed",
      outcome: "allowed",
      metadata: { workspace_id: data.workspaceId, target_user_id: existing.user_id, role: existing.role },
    });

    return { ok: true };
  });
