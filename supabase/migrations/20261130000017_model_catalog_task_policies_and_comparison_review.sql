-- ============================================================================
-- Migration 000017: AI Model Catalog Cache, Task Routing Policies &
-- Full BOQ Comparison Review Workflow (AI_MODEL_CATALOG_AND_BOQ_ROUTING_PLAN)
-- ============================================================================

-- 0. Expand ai_provider_profiles & RPC to include dedicated 'openrouter' key
ALTER TABLE public.ai_provider_profiles
  DROP CONSTRAINT IF EXISTS ai_provider_profiles_provider_check;
ALTER TABLE public.ai_provider_profiles
  ADD CONSTRAINT ai_provider_profiles_provider_check
  CHECK (provider IN ('gemini', 'openrouter', 'openai', 'anthropic', 'openai_compatible'));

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

  IF p_provider NOT IN ('gemini', 'openrouter', 'openai', 'anthropic', 'openai_compatible') THEN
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

-- 1. Cached Provider Model Catalog Entries
CREATE TABLE IF NOT EXISTS public.ai_model_catalog_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  provider text NOT NULL CHECK (provider IN ('gemini', 'openrouter', 'openai', 'anthropic', 'openai_compatible')),
  scope_key text NOT NULL DEFAULT 'workspace',
  model_id text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  pricing_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_available boolean NOT NULL DEFAULT true,
  deprecated_reason text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '12 hours'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_model_catalog_entries_uidx UNIQUE (user_id, provider, scope_key, model_id)
);

ALTER TABLE public.ai_model_catalog_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_model_catalog_owner_all" ON public.ai_model_catalog_entries;
CREATE POLICY "ai_model_catalog_owner_all"
  ON public.ai_model_catalog_entries
  FOR ALL
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- 2. Task Routing Policies (Draft -> Qualified -> Active -> Rollback)
CREATE TABLE IF NOT EXISTS public.ai_task_routing_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  workspace_id uuid,
  task_type text NOT NULL CHECK (task_type IN ('general_chat', 'quote_ocr_translation', 'boq_matching', 'pricing_apply')),
  version_no integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'qualified', 'active', 'superseded')),
  allowed_providers jsonb NOT NULL DEFAULT '["gemini","openrouter"]'::jsonb,
  primary_provider text NOT NULL DEFAULT 'gemini',
  primary_model_id text NOT NULL DEFAULT 'gemini-2.5-flash',
  fallback_provider text,
  fallback_model_id text,
  free_only_mode boolean NOT NULL DEFAULT false,
  allow_data_sharing_with_provider boolean NOT NULL DEFAULT true,
  anonymize_parties boolean NOT NULL DEFAULT true,
  budget_cap_sar numeric(12,4),
  prompt_version text NOT NULL DEFAULT 'v1.0',
  schema_version text NOT NULL DEFAULT 'boq-match-v1',
  last_qualification_result jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_active_policy_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_task_policies_user_task
  ON public.ai_task_routing_policies (user_id, task_type, status);

ALTER TABLE public.ai_task_routing_policies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_task_policies_owner_all" ON public.ai_task_routing_policies;
CREATE POLICY "ai_task_policies_owner_all"
  ON public.ai_task_routing_policies
  FOR ALL
  USING (user_id = auth.uid() OR workspace_id = auth.uid())
  WITH CHECK (user_id = auth.uid() OR workspace_id = auth.uid());

-- 3. BOQ Comparison Batches & Human-in-the-Loop Comparison Items
CREATE TABLE IF NOT EXISTS public.boq_comparison_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  estimate_version_no integer NOT NULL DEFAULT 1,
  source text NOT NULL DEFAULT 'chat' CHECK (source IN ('chat', 'boq_import')),
  task_policy_id uuid,
  task_policy_version integer NOT NULL DEFAULT 1,
  pinned_provider text NOT NULL DEFAULT 'taqdiri-server-engine',
  pinned_model_id text NOT NULL DEFAULT 'deterministic-matcher-v1',
  execution_model_id text,
  status text NOT NULL DEFAULT 'awaiting_review' CHECK (status IN (
    'running',
    'awaiting_review',
    'partially_applied',
    'applied',
    'paused_quota',
    'failed'
  )),
  total_items integer NOT NULL DEFAULT 0,
  requests_planned integer NOT NULL DEFAULT 0,
  requests_completed integer NOT NULL DEFAULT 0,
  quota_remaining_hint text,
  parent_batch_id uuid,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_boq_comparison_batches_project
  ON public.boq_comparison_batches (project_id, created_at DESC);

ALTER TABLE public.boq_comparison_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "boq_comparison_batches_owner_all" ON public.boq_comparison_batches;
CREATE POLICY "boq_comparison_batches_owner_all"
  ON public.boq_comparison_batches
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_comparison_batches.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_comparison_batches.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

CREATE TABLE IF NOT EXISTS public.boq_comparison_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.boq_comparison_batches(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  boq_item_id uuid NOT NULL,
  sheet_order integer NOT NULL DEFAULT 0,
  item_no text NOT NULL DEFAULT '',
  owner_description text NOT NULL DEFAULT '',
  owner_unit text NOT NULL DEFAULT '',
  owner_quantity numeric(18,4) NOT NULL DEFAULT 0,
  owner_spec text NOT NULL DEFAULT '',
  section_name text NOT NULL DEFAULT '',
  match_status text NOT NULL DEFAULT 'NO_MATCH_FOUND' CHECK (match_status IN (
    'EXACT_MATCH',
    'PARTIAL_MATCH',
    'UNIT_MISMATCH',
    'NO_MATCH_FOUND'
  )),
  proposed_candidate_id text,
  proposed_candidate_version_id text,
  proposed_candidate_code text,
  proposed_candidate_title text,
  alternatives jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  differences_ar jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence_score numeric(5,4) NOT NULL DEFAULT 0,
  uom_conflict boolean NOT NULL DEFAULT false,
  scope_conflict boolean NOT NULL DEFAULT false,
  direct_unit_cost numeric(18,4),
  proposed_unit_rate numeric(18,4),
  line_total_selling numeric(18,2),
  existing_direct_unit_cost numeric(18,4),
  existing_unit_rate numeric(18,4),
  existing_line_total numeric(18,2),
  missing_price_count integer NOT NULL DEFAULT 0,
  incomplete_pricing boolean NOT NULL DEFAULT false,
  price_sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  snapshot_hash text NOT NULL DEFAULT '',
  review_decision text NOT NULL DEFAULT 'pending_decision' CHECK (review_decision IN (
    'pending_decision',
    'approved',
    'rejected',
    'deferred'
  )),
  selected_candidate_id text,
  selected_candidate_version_id text,
  replace_existing_analysis boolean NOT NULL DEFAULT false,
  allow_incomplete_pricing boolean NOT NULL DEFAULT false,
  decided_by uuid,
  decided_at timestamptz,
  apply_status text NOT NULL DEFAULT 'not_applied' CHECK (apply_status IN (
    'not_applied',
    'applied',
    'stale_needs_re_review',
    'failed'
  )),
  apply_idempotency_key text,
  applied_recall_batch_id uuid,
  applied_at timestamptz,
  apply_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT boq_comparison_items_batch_item_uidx UNIQUE (batch_id, boq_item_id),
  CONSTRAINT boq_comparison_items_idempotency_uidx UNIQUE (batch_id, apply_idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_boq_comparison_items_batch_order
  ON public.boq_comparison_items (batch_id, sheet_order);

ALTER TABLE public.boq_comparison_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "boq_comparison_items_owner_all" ON public.boq_comparison_items;
CREATE POLICY "boq_comparison_items_owner_all"
  ON public.boq_comparison_items
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_comparison_items.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_comparison_items.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );
