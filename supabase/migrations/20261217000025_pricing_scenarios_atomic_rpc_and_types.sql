-- Phase 1C/1D: Atomic Pricing Scenario Persistence, Idempotency Receipts, Stale Input & Frozen Tender Protection

ALTER TABLE public.pricing_scenarios
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.pricing_scenario_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  operation_id text NOT NULL,
  payload_hash text NOT NULL,
  result_payload jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, operation_id)
);

ALTER TABLE public.pricing_scenario_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pricing_scenario_receipts_tenant_all ON public.pricing_scenario_receipts;
CREATE POLICY pricing_scenario_receipts_tenant_all ON public.pricing_scenario_receipts
FOR ALL USING (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_scenario_receipts.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_scenario_receipts.workspace_id AND m.user_id = auth.uid())
);

CREATE OR REPLACE FUNCTION public.approve_pricing_scenario_atomic(
  p_workspace_id uuid,
  p_scenario_id uuid,
  p_expected_revision integer,
  p_operation_id text,
  p_payload_hash text,
  p_current_input_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_receipt public.pricing_scenario_receipts%ROWTYPE;
  v_sc public.pricing_scenarios%ROWTYPE;
  v_frozen_count integer := 0;
  v_next_rev integer;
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

  SELECT * INTO v_receipt
  FROM public.pricing_scenario_receipts r
  WHERE r.workspace_id = p_workspace_id AND r.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_receipt.payload_hash <> p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: معرف العملية مستخدم لسيناريو مختلف.';
    END IF;
    RETURN jsonb_build_object('idempotent_replay', true, 'scenario', v_receipt.result_payload);
  END IF;

  SELECT * INTO v_sc
  FROM public.pricing_scenarios s
  WHERE s.id = p_scenario_id AND s.workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SCENARIO_NOT_FOUND: السيناريو غير موجود.';
  END IF;

  IF public.is_operational_gate_paused('pricedBoqBatchWrite', p_workspace_id, v_sc.project_id) THEN
    RAISE EXCEPTION 'OPERATIONAL_GATE_PAUSED: تعديل التسعير موقوف مؤقتاً.';
  END IF;

  IF v_sc.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'CONCURRENT_EDIT_CONFLICT: تم تعديل السيناريو في جلسة أخرى (الإصدار % مقابل %).',
      v_sc.revision, p_expected_revision;
  END IF;

  IF v_sc.base_input_hash <> p_current_input_hash THEN
    RAISE EXCEPTION 'STALE_SCENARIO_INPUT: تغيرت بيانات التسعير الأساسية منذ إنشاء السيناريو.';
  END IF;

  IF v_sc.tender_id IS NOT NULL THEN
    SELECT count(*) INTO v_frozen_count
    FROM public.tender_submissions ts
    WHERE ts.tender_id = v_sc.tender_id
      AND ts.status IN ('submitted', 'frozen', 'locked');
    IF v_frozen_count > 0 THEN
      RAISE EXCEPTION 'FROZEN_TENDER_IMMUTABLE: لا يمكن اعتماد سيناريو على عطاء مجمد أو مُرسل.';
    END IF;
  END IF;

  v_next_rev := v_sc.revision + 1;

  UPDATE public.pricing_scenarios
  SET status = 'approved',
      revision = v_next_rev,
      updated_at = now()
  WHERE id = p_scenario_id;

  v_result := jsonb_build_object(
    'id', v_sc.id,
    'project_id', v_sc.project_id,
    'tender_id', v_sc.tender_id,
    'name', v_sc.name,
    'status', 'approved',
    'revision', v_next_rev,
    'operation_id', p_operation_id
  );

  INSERT INTO public.pricing_scenario_receipts (
    workspace_id, operation_id, payload_hash, result_payload, created_by
  )
  VALUES (
    p_workspace_id, p_operation_id, p_payload_hash, v_result, v_uid
  );

  RETURN jsonb_build_object('idempotent_replay', false, 'scenario', v_result);
END;
$$;
