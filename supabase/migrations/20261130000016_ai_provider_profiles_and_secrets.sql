-- ============================================================================
-- Migration 000016: Multi-Agent AI Provider Profiles & Server-Only Secrets
-- Keeps raw API keys completely unreadable from browser clients while allowing
-- authenticated estimators to register/switch AI Agents via Server/Edge Functions.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_provider_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  provider text NOT NULL CHECK (provider IN ('gemini', 'openai', 'anthropic', 'openai_compatible')),
  display_label text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  base_url text,
  is_active boolean NOT NULL DEFAULT false,
  has_api_key boolean NOT NULL DEFAULT false,
  key_hint text,
  last_status text,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_provider_profiles_user_provider_uidx UNIQUE (user_id, provider)
);

ALTER TABLE public.ai_provider_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_provider_profiles_owner_all" ON public.ai_provider_profiles;
CREATE POLICY "ai_provider_profiles_owner_all"
  ON public.ai_provider_profiles
  FOR ALL
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Server-only secret vault: NO SELECT/INSERT/UPDATE/DELETE policies granted to anon or authenticated.
-- Only SECURITY DEFINER RPCs write/clear secrets; only service_role reads them on Edge/Server.
CREATE TABLE IF NOT EXISTS public.ai_provider_secrets (
  profile_id uuid PRIMARY KEY REFERENCES public.ai_provider_profiles(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  api_key_secret text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_provider_secrets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_provider_secrets FROM PUBLIC;
REVOKE ALL ON TABLE public.ai_provider_secrets FROM anon;
REVOKE ALL ON TABLE public.ai_provider_secrets FROM authenticated;

CREATE OR REPLACE FUNCTION public.upsert_user_ai_provider_config(
  p_provider text,
  p_model text,
  p_display_label text DEFAULT NULL,
  p_base_url text DEFAULT NULL,
  p_api_key text DEFAULT NULL,
  p_key_hint text DEFAULT NULL,
  p_activate boolean DEFAULT true
)
RETURNS public.ai_provider_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.ai_provider_profiles;
  v_clean_key text := NULLIF(btrim(COALESCE(p_api_key, '')), '');
  v_has_key boolean;
  v_hint text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated user required';
  END IF;

  IF p_provider NOT IN ('gemini', 'openai', 'anthropic', 'openai_compatible') THEN
    RAISE EXCEPTION 'Unsupported AI provider: %', p_provider;
  END IF;

  IF p_activate THEN
    UPDATE public.ai_provider_profiles
      SET is_active = false, updated_at = now()
      WHERE user_id = v_uid AND provider <> p_provider AND is_active = true;
  END IF;

  SELECT * INTO v_profile
  FROM public.ai_provider_profiles
  WHERE user_id = v_uid AND provider = p_provider;

  v_has_key := COALESCE(v_clean_key IS NOT NULL, false) OR COALESCE(v_profile.has_api_key, false);
  v_hint := COALESCE(NULLIF(btrim(COALESCE(p_key_hint, '')), ''), v_profile.key_hint);

  INSERT INTO public.ai_provider_profiles (
    user_id,
    provider,
    display_label,
    model,
    base_url,
    is_active,
    has_api_key,
    key_hint,
    updated_at
  ) VALUES (
    v_uid,
    p_provider,
    COALESCE(NULLIF(btrim(COALESCE(p_display_label, '')), ''), p_provider),
    btrim(COALESCE(p_model, '')),
    NULLIF(btrim(COALESCE(p_base_url, '')), ''),
    p_activate,
    v_has_key,
    v_hint,
    now()
  )
  ON CONFLICT (user_id, provider) DO UPDATE SET
    display_label = COALESCE(NULLIF(btrim(COALESCE(EXCLUDED.display_label, '')), ''), public.ai_provider_profiles.display_label),
    model = CASE WHEN btrim(EXCLUDED.model) <> '' THEN EXCLUDED.model ELSE public.ai_provider_profiles.model END,
    base_url = CASE WHEN EXCLUDED.base_url IS NOT NULL THEN EXCLUDED.base_url ELSE public.ai_provider_profiles.base_url END,
    is_active = CASE WHEN p_activate THEN true ELSE public.ai_provider_profiles.is_active END,
    has_api_key = v_has_key,
    key_hint = COALESCE(v_hint, public.ai_provider_profiles.key_hint),
    updated_at = now()
  RETURNING * INTO v_profile;

  IF v_clean_key IS NOT NULL THEN
    INSERT INTO public.ai_provider_secrets (profile_id, user_id, api_key_secret, updated_at)
    VALUES (v_profile.id, v_uid, v_clean_key, now())
    ON CONFLICT (profile_id) DO UPDATE SET
      api_key_secret = EXCLUDED.api_key_secret,
      updated_at = now();
  END IF;

  RETURN v_profile;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_user_ai_provider_key(p_provider text)
RETURNS public.ai_provider_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.ai_provider_profiles;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated user required';
  END IF;

  UPDATE public.ai_provider_profiles
  SET has_api_key = false,
      key_hint = NULL,
      updated_at = now()
  WHERE user_id = v_uid AND provider = p_provider
  RETURNING * INTO v_profile;

  IF v_profile.id IS NOT NULL THEN
    DELETE FROM public.ai_provider_secrets
    WHERE profile_id = v_profile.id AND user_id = v_uid;
  END IF;

  RETURN v_profile;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_user_ai_provider_config(text, text, text, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_user_ai_provider_config(text, text, text, text, text, text, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.revoke_user_ai_provider_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_user_ai_provider_key(text) TO authenticated;
