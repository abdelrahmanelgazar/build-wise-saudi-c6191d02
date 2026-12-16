-- P2 & P4: Server-side Template Drafts, Atomic Idempotency Receipts, Calc Alignment, and Central Operational Gates / AI Quotas

-- ── 1. Align knowledge_template_components & knowledge_price_evidence with quality_control & waste/reuse fields ──
ALTER TABLE public.knowledge_template_components
  ADD COLUMN IF NOT EXISTS is_waste_inclusive boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reuse_cycles integer NOT NULL DEFAULT 1 CHECK (reuse_cycles >= 1),
  ADD COLUMN IF NOT EXISTS unit_conversion_factor numeric(14,6) NOT NULL DEFAULT 1.0 CHECK (unit_conversion_factor > 0);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'knowledge_template_components_resource_type_check'
      AND conrelid = 'public.knowledge_template_components'::regclass
  ) THEN
    ALTER TABLE public.knowledge_template_components DROP CONSTRAINT knowledge_template_components_resource_type_check;
  END IF;
  ALTER TABLE public.knowledge_template_components
    ADD CONSTRAINT knowledge_template_components_resource_type_check
    CHECK (resource_type IN ('material', 'labor', 'equipment', 'subcontractor', 'quality_control'));
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'knowledge_price_evidence_resource_type_check'
      AND conrelid = 'public.knowledge_price_evidence'::regclass
  ) THEN
    ALTER TABLE public.knowledge_price_evidence DROP CONSTRAINT knowledge_price_evidence_resource_type_check;
  END IF;
  ALTER TABLE public.knowledge_price_evidence
    ADD CONSTRAINT knowledge_price_evidence_resource_type_check
    CHECK (resource_type IN ('material', 'labor', 'equipment', 'subcontractor', 'quality_control'));
END $$;

-- ── 2. Central Operational Kill-Switches (P4) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS public.operational_gates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_key text NOT NULL CHECK (gate_key IN (
    'pricedBoqBatchWrite',
    'ownerOoxmlExport',
    'comparisonDraftCreate',
    'ownerSheetTotalsAndSummary',
    'templateLibraryWrite',
    'aiExternalCall'
  )),
  scope_type text NOT NULL CHECK (scope_type IN ('platform', 'workspace', 'project')),
  scope_id uuid,
  is_paused boolean NOT NULL DEFAULT false,
  reason text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gate_key, scope_type, scope_id)
);

ALTER TABLE public.operational_gates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS operational_gates_read_authenticated ON public.operational_gates;
CREATE POLICY operational_gates_read_authenticated ON public.operational_gates
FOR SELECT USING (
  auth.uid() IS NOT NULL AND (
    scope_type = 'platform'
    OR scope_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = operational_gates.scope_id AND m.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.projects p WHERE p.id = operational_gates.scope_id AND p.user_id = auth.uid())
  )
);

DROP POLICY IF EXISTS operational_gates_manage_owner ON public.operational_gates;
CREATE POLICY operational_gates_manage_owner ON public.operational_gates
FOR ALL USING (
  auth.uid() IS NOT NULL AND (
    scope_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.workspace_memberships m
      WHERE m.workspace_id = operational_gates.scope_id
        AND m.user_id = auth.uid()
        AND m.role IN ('owner', 'admin')
    )
  )
)
WITH CHECK (
  auth.uid() IS NOT NULL AND (
    scope_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.workspace_memberships m
      WHERE m.workspace_id = operational_gates.scope_id
        AND m.user_id = auth.uid()
        AND m.role IN ('owner', 'admin')
    )
  )
);

CREATE OR REPLACE FUNCTION public.is_operational_gate_paused(
  p_gate_key text,
  p_workspace_id uuid DEFAULT NULL,
  p_project_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.operational_gates g
    WHERE g.gate_key = p_gate_key
      AND g.is_paused = true
      AND (
        g.scope_type = 'platform'
        OR (g.scope_type = 'workspace' AND p_workspace_id IS NOT NULL AND g.scope_id = p_workspace_id)
        OR (g.scope_type = 'project' AND p_project_id IS NOT NULL AND g.scope_id = p_project_id)
      )
  );
$$;

-- ── 3. Template Drafts & Idempotency Receipts (P2 / P2-AC01) ──────────────────
CREATE TABLE IF NOT EXISTS public.template_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  template_id text NOT NULL,
  base_template_id text,
  base_version_no integer NOT NULL DEFAULT 1,
  owner_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, template_id)
);

ALTER TABLE public.template_drafts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS template_drafts_tenant_all ON public.template_drafts;
CREATE POLICY template_drafts_tenant_all ON public.template_drafts
FOR ALL USING (
  workspace_id = auth.uid()
  OR owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    WHERE m.workspace_id = template_drafts.workspace_id AND m.user_id = auth.uid()
  )
)
WITH CHECK (
  workspace_id = auth.uid()
  OR owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    WHERE m.workspace_id = template_drafts.workspace_id AND m.user_id = auth.uid()
  )
);

CREATE TABLE IF NOT EXISTS public.template_operation_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  operation_id text NOT NULL,
  payload_hash text NOT NULL,
  result_payload jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, operation_id)
);

ALTER TABLE public.template_operation_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS template_operation_receipts_tenant_all ON public.template_operation_receipts;
CREATE POLICY template_operation_receipts_tenant_all ON public.template_operation_receipts
FOR ALL USING (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    WHERE m.workspace_id = template_operation_receipts.workspace_id AND m.user_id = auth.uid()
  )
)
WITH CHECK (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    WHERE m.workspace_id = template_operation_receipts.workspace_id AND m.user_id = auth.uid()
  )
);

CREATE OR REPLACE FUNCTION public.save_template_draft_atomic(
  p_workspace_id uuid,
  p_template_id text,
  p_base_template_id text,
  p_base_version_no integer,
  p_expected_revision integer,
  p_operation_id text,
  p_payload_hash text,
  p_approve boolean,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing_receipt public.template_operation_receipts%ROWTYPE;
  v_existing_draft public.template_drafts%ROWTYPE;
  v_next_revision integer;
  v_next_version integer;
  v_next_status text;
  v_saved_payload jsonb;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: user session required.';
  END IF;

  IF NOT (
    p_workspace_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.workspace_memberships m
      WHERE m.workspace_id = p_workspace_id AND m.user_id = v_uid
    )
  ) THEN
    RAISE EXCEPTION 'Forbidden: workspace access denied.';
  END IF;

  IF public.is_operational_gate_paused('templateLibraryWrite', p_workspace_id, NULL) THEN
    RAISE EXCEPTION 'OPERATIONAL_GATE_PAUSED: تم إيقاف تعديل مكتبة النماذج مؤقتاً من قبل الإدارة.';
  END IF;

  -- Idempotency check
  SELECT * INTO v_existing_receipt
  FROM public.template_operation_receipts r
  WHERE r.workspace_id = p_workspace_id AND r.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_existing_receipt.payload_hash <> p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: معرف العملية مستخدم بمحتوى مختلف.';
    END IF;
    RETURN jsonb_build_object(
      'idempotent_replay', true,
      'saved_draft', v_existing_receipt.result_payload
    );
  END IF;

  -- Lock draft row if present and check revision
  SELECT * INTO v_existing_draft
  FROM public.template_drafts d
  WHERE d.workspace_id = p_workspace_id AND d.template_id = p_template_id
  FOR UPDATE;

  IF FOUND AND v_existing_draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'CONCURRENT_EDIT_CONFLICT: تم تعديل النموذج في جلسة أخرى (الإصدار % مقابل %).',
      v_existing_draft.revision, p_expected_revision;
  END IF;

  v_next_revision := COALESCE(v_existing_draft.revision, p_expected_revision) + 1;
  v_next_status := CASE WHEN p_approve THEN 'approved' ELSE 'draft' END;
  v_next_version := CASE WHEN p_approve THEN COALESCE(p_base_version_no, 1) + 1 ELSE COALESCE(p_base_version_no, 1) END;

  v_saved_payload := p_payload || jsonb_build_object(
    'status', v_next_status,
    'baseVersionNo', v_next_version,
    'revision', v_next_revision,
    'lastOperationId', p_operation_id,
    'updatedAt', now()
  );

  INSERT INTO public.template_drafts (
    workspace_id, template_id, base_template_id, base_version_no,
    owner_id, revision, status, payload, updated_at
  )
  VALUES (
    p_workspace_id, p_template_id, p_base_template_id, v_next_version,
    v_uid, v_next_revision, v_next_status, v_saved_payload, now()
  )
  ON CONFLICT (workspace_id, template_id) DO UPDATE
  SET base_template_id = EXCLUDED.base_template_id,
      base_version_no = EXCLUDED.base_version_no,
      revision = EXCLUDED.revision,
      status = EXCLUDED.status,
      payload = EXCLUDED.payload,
      updated_at = now();

  v_result := v_saved_payload;

  INSERT INTO public.template_operation_receipts (
    workspace_id, operation_id, payload_hash, result_payload, created_by
  )
  VALUES (
    p_workspace_id, p_operation_id, p_payload_hash, v_result, v_uid
  );

  RETURN jsonb_build_object(
    'idempotent_replay', false,
    'saved_draft', v_result
  );
END;
$$;

-- ── 4. Central AI Quotas & Concurrency Leases (P4, Asia/Riyadh daily reset) ───
CREATE TABLE IF NOT EXISTS public.ai_quota_daily_usage (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  usage_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Riyadh')::date),
  chat_requests integer NOT NULL DEFAULT 0,
  match_requests integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id, usage_date)
);

ALTER TABLE public.ai_quota_daily_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_quota_daily_usage_self ON public.ai_quota_daily_usage;
CREATE POLICY ai_quota_daily_usage_self ON public.ai_quota_daily_usage
FOR SELECT USING (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.ai_concurrency_leases (
  lease_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  task_type text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_concurrency_leases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_concurrency_leases_self ON public.ai_concurrency_leases;
CREATE POLICY ai_concurrency_leases_self ON public.ai_concurrency_leases
FOR SELECT USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.reserve_ai_quota_and_lease(
  p_workspace_id uuid,
  p_task_type text,
  p_daily_limit integer DEFAULT 100,
  p_max_concurrent integer DEFAULT 2,
  p_lease_ttl_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_active_leases integer;
  v_current_count integer;
  v_lease_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: user session required.';
  END IF;

  IF public.is_operational_gate_paused('aiExternalCall', p_workspace_id, NULL) THEN
    RAISE EXCEPTION 'OPERATIONAL_GATE_PAUSED: تم إيقاف استدعاءات المساعد الذكي مؤقتاً.';
  END IF;

  DELETE FROM public.ai_concurrency_leases
  WHERE user_id = v_uid AND expires_at < now();

  SELECT count(*) INTO v_active_leases
  FROM public.ai_concurrency_leases
  WHERE workspace_id = p_workspace_id AND user_id = v_uid AND expires_at >= now();

  IF v_active_leases >= p_max_concurrent THEN
    RAISE EXCEPTION 'CONCURRENCY_LIMIT_EXCEEDED: تم بلوغ الحد الأقصى للطلبات المتزامنة (%).', p_max_concurrent;
  END IF;

  INSERT INTO public.ai_quota_daily_usage (workspace_id, user_id, usage_date, chat_requests, match_requests)
  VALUES (p_workspace_id, v_uid, v_today, 0, 0)
  ON CONFLICT (workspace_id, user_id, usage_date) DO NOTHING;

  IF p_task_type = 'chat' THEN
    SELECT chat_requests INTO v_current_count
    FROM public.ai_quota_daily_usage
    WHERE workspace_id = p_workspace_id AND user_id = v_uid AND usage_date = v_today
    FOR UPDATE;
    IF v_current_count >= p_daily_limit THEN
      RAISE EXCEPTION 'DAILY_QUOTA_EXCEEDED: تم استهلاك الحصة اليومية للمحادثة (%).', p_daily_limit;
    END IF;
    UPDATE public.ai_quota_daily_usage
    SET chat_requests = chat_requests + 1, updated_at = now()
    WHERE workspace_id = p_workspace_id AND user_id = v_uid AND usage_date = v_today;
  ELSE
    SELECT match_requests INTO v_current_count
    FROM public.ai_quota_daily_usage
    WHERE workspace_id = p_workspace_id AND user_id = v_uid AND usage_date = v_today
    FOR UPDATE;
    IF v_current_count >= p_daily_limit THEN
      RAISE EXCEPTION 'DAILY_QUOTA_EXCEEDED: تم استهلاك الحصة اليومية للمطابقة (%).', p_daily_limit;
    END IF;
    UPDATE public.ai_quota_daily_usage
    SET match_requests = match_requests + 1, updated_at = now()
    WHERE workspace_id = p_workspace_id AND user_id = v_uid AND usage_date = v_today;
  END IF;

  INSERT INTO public.ai_concurrency_leases (workspace_id, user_id, task_type, expires_at)
  VALUES (p_workspace_id, v_uid, p_task_type, now() + make_interval(secs => p_lease_ttl_seconds))
  RETURNING lease_id INTO v_lease_id;

  RETURN jsonb_build_object(
    'lease_id', v_lease_id,
    'remaining_today', GREATEST(0, p_daily_limit - (v_current_count + 1)),
    'reset_timezone', 'Asia/Riyadh'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_ai_concurrency_lease(p_lease_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.ai_concurrency_leases
  WHERE lease_id = p_lease_id AND user_id = auth.uid();
$$;
