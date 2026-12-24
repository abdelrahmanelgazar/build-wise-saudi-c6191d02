-- =============================================================================
-- Migration 000031: Invite-Only Authentication, Private Access Schema & RLS
-- Target: Taqdiri Production / Staging (aligned with public.companies & workspace_memberships)
-- Reference: docs/INVITE_ONLY_AUTH_AR.md
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

-- ── 1. Helper Functions (Deterministic, Immutable, Safe) ─────────────────────
CREATE OR REPLACE FUNCTION public.normalize_email_key(raw_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  -- Trim surrounding spaces and lowercase ONLY; preserve dots and +tags to avoid collisions.
  SELECT lower(btrim(raw_email));
$$;

CREATE OR REPLACE FUNCTION public.mask_email(raw_email text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_norm text;
  v_local text;
  v_domain text;
  v_at integer;
BEGIN
  IF raw_email IS NULL OR btrim(raw_email) = '' THEN
    RETURN '***';
  END IF;
  v_norm := lower(btrim(raw_email));
  v_at := position('@' IN v_norm);
  IF v_at <= 1 THEN
    RETURN '***';
  END IF;
  v_local := substring(v_norm FROM 1 FOR v_at - 1);
  v_domain := substring(v_norm FROM v_at + 1);
  IF length(v_local) <= 2 THEN
    RETURN left(v_local, 1) || '***@' || v_domain;
  END IF;
  RETURN left(v_local, 2) || '***@' || v_domain;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_email_key(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mask_email(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_email_key(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mask_email(text) TO authenticated, service_role;

-- ── 2. Private Security Tables (Inaccessible to anon/authenticated directly) ─
CREATE TABLE IF NOT EXISTS private.approved_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_raw text NOT NULL,
  email_key text NOT NULL UNIQUE,
  auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'expired')),
  google_linked_at timestamptz,
  disabled_at timestamptz,
  disabled_reason text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.company_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid NOT NULL REFERENCES private.approved_identities(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  role public.app_role NOT NULL DEFAULT 'estimator',
  workspace_role public.workspace_role NOT NULL DEFAULT 'pricing_engineer',
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'expired')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_id, company_id)
);

CREATE TABLE IF NOT EXISTS private.access_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_access_id uuid NOT NULL REFERENCES private.company_access(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.access_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_identity_id uuid REFERENCES private.approved_identities(id) ON DELETE SET NULL,
  company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'denied', 'error')),
  email_masked text,
  request_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_approved_identities_email_key ON private.approved_identities(email_key);
CREATE INDEX IF NOT EXISTS idx_approved_identities_auth_user_id ON private.approved_identities(auth_user_id);
CREATE INDEX IF NOT EXISTS idx_company_access_identity_status ON private.company_access(identity_id, status);
CREATE INDEX IF NOT EXISTS idx_company_access_company_status ON private.company_access(company_id, status);
CREATE INDEX IF NOT EXISTS idx_access_invitations_active ON private.access_invitations(company_access_id) WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_access_events_company_time ON private.access_events(company_id, created_at DESC);

REVOKE ALL ON ALL TABLES IN SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA private TO service_role;

ALTER TABLE private.approved_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.company_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.access_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.access_events ENABLE ROW LEVEL SECURITY;

-- ── 3. Remove Automatic 'estimator' Grant on Signup ──────────────────────────
-- New auth.users rows MUST NOT receive any role automatically.
-- Roles are granted exclusively via atomic invite activation or admin approval.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- ── 4. Live Permission Checks (Used by RLS & App Route Guards) ───────────────
CREATE OR REPLACE FUNCTION public.has_active_company_access(_user_id uuid, _company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM private.approved_identities ai
    JOIN private.company_access ca ON ca.identity_id = ai.id
    WHERE ai.auth_user_id = _user_id
      AND ai.status = 'active'
      AND ai.disabled_at IS NULL
      AND ca.company_id = _company_id
      AND ca.status = 'active'
      AND ca.revoked_at IS NULL
      AND ca.starts_at <= now()
      AND (ca.expires_at IS NULL OR ca.expires_at > now())
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_approved_user(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM private.approved_identities ai
    JOIN private.company_access ca ON ca.identity_id = ai.id
    WHERE ai.auth_user_id = _user_id
      AND ai.status = 'active'
      AND ai.disabled_at IS NULL
      AND ca.status = 'active'
      AND ca.revoked_at IS NULL
      AND ca.starts_at <= now()
      AND (ca.expires_at IS NULL OR ca.expires_at > now())
  );
$$;

CREATE OR REPLACE FUNCTION public.get_my_access_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_identity record;
  v_companies jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'unauthenticated', 'companies', '[]'::jsonb);
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  SELECT id, email_key, status, disabled_at, google_linked_at
    INTO v_identity
    FROM private.approved_identities
   WHERE auth_user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_approved', 'companies', '[]'::jsonb);
  END IF;

  IF v_email IS NOT NULL AND public.normalize_email_key(v_email) <> v_identity.email_key THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'email_mismatch', 'companies', '[]'::jsonb);
  END IF;

  IF v_identity.status <> 'active' OR v_identity.disabled_at IS NOT NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', v_identity.status, 'companies', '[]'::jsonb);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'company_id', ca.company_id,
    'company_name', c.name,
    'role', ca.role,
    'workspace_role', ca.workspace_role,
    'expires_at', ca.expires_at
  )), '[]'::jsonb)
    INTO v_companies
    FROM private.company_access ca
    JOIN public.companies c ON c.id = ca.company_id
   WHERE ca.identity_id = v_identity.id
     AND ca.status = 'active'
     AND ca.revoked_at IS NULL
     AND ca.starts_at <= now()
     AND (ca.expires_at IS NULL OR ca.expires_at > now());

  IF jsonb_array_length(v_companies) = 0 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'no_active_company', 'companies', '[]'::jsonb);
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'reason', 'active',
    'identity_id', v_identity.id,
    'companies', v_companies
  );
END;
$$;

REVOKE ALL ON FUNCTION public.has_active_company_access(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_approved_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_access_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_company_access(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_approved_user(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_access_status() TO authenticated, service_role;

-- ── 5. Atomic Single-Use Invitation Activation (Service Role Only) ───────────
CREATE OR REPLACE FUNCTION private.activate_invitation_atomic(
  p_token_hash text,
  p_auth_user_id uuid,
  p_verified_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email_key text := public.normalize_email_key(p_verified_email);
  v_inv record;
  v_access record;
  v_identity record;
  v_workspace_id uuid;
BEGIN
  SELECT * INTO v_inv
    FROM private.access_invitations
   WHERE token_hash = p_token_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_invitation');
  END IF;

  IF v_inv.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_consumed');
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'revoked');
  END IF;

  IF v_inv.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'expired');
  END IF;

  SELECT * INTO v_access
    FROM private.company_access
   WHERE id = v_inv.company_access_id
   FOR UPDATE;

  SELECT * INTO v_identity
    FROM private.approved_identities
   WHERE id = v_access.identity_id
   FOR UPDATE;

  IF v_identity.email_key <> v_email_key THEN
    RETURN jsonb_build_object('ok', false, 'error', 'email_mismatch');
  END IF;

  IF v_identity.auth_user_id IS NOT NULL AND v_identity.auth_user_id <> p_auth_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'identity_collision');
  END IF;

  IF v_identity.status = 'suspended' OR v_identity.disabled_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'suspended');
  END IF;

  UPDATE private.access_invitations
     SET consumed_at = now()
   WHERE id = v_inv.id;

  UPDATE private.approved_identities
     SET auth_user_id = p_auth_user_id,
         status = 'active',
         updated_at = now()
   WHERE id = v_identity.id;

  UPDATE private.company_access
     SET status = 'active',
         row_version = row_version + 1,
         updated_at = now()
   WHERE id = v_access.id;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (p_auth_user_id, v_access.role)
  ON CONFLICT (user_id, role) DO NOTHING;

  SELECT workspace_id INTO v_workspace_id FROM public.companies WHERE id = v_access.company_id;
  IF v_workspace_id IS NOT NULL THEN
    INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
    VALUES (v_workspace_id, p_auth_user_id, v_access.workspace_role)
    ON CONFLICT (workspace_id, user_id, role) DO NOTHING;
  END IF;

  INSERT INTO private.access_events (
    actor_user_id, target_identity_id, company_id, event_type, outcome, email_masked, metadata
  ) VALUES (
    p_auth_user_id, v_identity.id, v_access.company_id, 'invitation_activated', 'allowed',
    public.mask_email(p_verified_email), jsonb_build_object('operation_id', v_inv.operation_id)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'identity_id', v_identity.id,
    'company_id', v_access.company_id,
    'role', v_access.role
  );
END;
$$;

REVOKE ALL ON FUNCTION private.activate_invitation_atomic(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.activate_invitation_atomic(text, uuid, text) TO service_role;

-- ── 6. Harden Existing public.companies RLS with Live Approval Check ─────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'companies' AND policyname = 'companies_workspace_read') THEN
    DROP POLICY companies_workspace_read ON public.companies;
  END IF;
  CREATE POLICY companies_workspace_read ON public.companies
    FOR SELECT TO authenticated
    USING (
      public.has_active_company_access(auth.uid(), companies.id)
      AND EXISTS (
        SELECT 1 FROM public.workspace_memberships m
        WHERE m.workspace_id = companies.workspace_id AND m.user_id = auth.uid()
      )
    );
END $$;

-- Prevent users from self-modifying public.workspace_memberships or public.user_roles
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.workspace_memberships FROM anon, authenticated;
