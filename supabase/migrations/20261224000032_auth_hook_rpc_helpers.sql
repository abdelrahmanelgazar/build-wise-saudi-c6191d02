-- =============================================================================
-- Migration 000032: Service-Role-Only RPC Helpers for Supabase Auth Hooks
-- Fixes PostgREST "Invalid schema: private" error when Edge Functions call
-- private.approved_identities without exposing the private schema in Data API.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.hook_check_approved_identity(
  p_email text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
BEGIN
  IF p_user_id IS NOT NULL THEN
    SELECT id, status, disabled_at
      INTO v_row
      FROM private.approved_identities
     WHERE auth_user_id = p_user_id
     LIMIT 1;
  ELSIF p_email IS NOT NULL AND btrim(p_email) <> '' THEN
    SELECT id, status, disabled_at
      INTO v_row
      FROM private.approved_identities
     WHERE email_key = public.normalize_email_key(p_email)
     LIMIT 1;
  ELSE
    RETURN jsonb_build_object('found', false);
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_row.id,
    'status', v_row.status,
    'disabled', (v_row.disabled_at IS NOT NULL)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hook_check_approved_identity(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hook_check_approved_identity(text, uuid) TO service_role;
