-- P0/P2: Full Scenario Application + Estimate Versions + Server-side Hash + External Supplier RFQ Portal

-- ── 1. Estimate Versions Snapshot Table ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pricing_estimate_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  version_no integer NOT NULL,
  source_scenario_id uuid REFERENCES public.pricing_scenarios(id) ON DELETE SET NULL,
  input_hash text NOT NULL,
  server_state_hash text NOT NULL,
  total_direct_cost numeric(16,2) NOT NULL DEFAULT 0,
  total_estimated_cost numeric(16,2) NOT NULL DEFAULT 0,
  net_selling_price numeric(16,2) NOT NULL DEFAULT 0,
  estimated_profit numeric(16,2) NOT NULL DEFAULT 0,
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.pricing_estimate_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pricing_estimate_versions_tenant_all ON public.pricing_estimate_versions;
CREATE POLICY pricing_estimate_versions_tenant_all ON public.pricing_estimate_versions
FOR ALL USING (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_estimate_versions.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_estimate_versions.workspace_id AND m.user_id = auth.uid())
);

-- ── 2. Upgrade approve_pricing_scenario_atomic to ACTUALLY APPLY overrides & snapshot estimate version ──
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
  v_next_ver integer;
  v_server_hash text;
  v_total_direct numeric(16,2) := 0;
  v_total_est_cost numeric(16,2) := 0;
  v_net_selling numeric(16,2) := 0;
  v_est_profit numeric(16,2) := 0;
  v_ov RECORD;
  v_ver_id uuid;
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

  -- Idempotency check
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

  -- Compute independent server-side hash of current BOQ pricing state
  SELECT md5(COALESCE(string_agg(
    concat_ws(':', b.id, COALESCE(b.quantity,0), COALESCE(b.material_cost,0), COALESCE(b.labor_cost,0), COALESCE(b.equipment_cost,0), COALESCE(b.manual_unit_price,0)),
    '|' ORDER BY b.id
  ), 'empty'))
  INTO v_server_hash
  FROM public.boq_items b
  WHERE b.project_id = v_sc.project_id
    AND b.is_group = false
    AND ((v_sc.tender_id IS NULL AND b.tender_id IS NULL) OR b.tender_id = v_sc.tender_id);

  -- Apply markup overrides to price_analysis_markup for this project/tender scope
  UPDATE public.price_analysis_markup m
  SET indirect_pct = COALESCE(v_sc.indirect_pct_override, m.indirect_pct),
      overhead_pct = COALESCE(v_sc.overhead_pct_override, m.overhead_pct),
      risk_pct     = COALESCE(v_sc.risk_pct_override, m.risk_pct),
      profit_pct   = COALESCE(v_sc.profit_pct_override, m.profit_pct),
      updated_at   = now()
  WHERE m.project_id = v_sc.project_id
    AND ((v_sc.tender_id IS NULL AND m.tender_id IS NULL) OR m.tender_id = v_sc.tender_id);

  -- Apply per-item manual unit price overrides from pricing_scenario_overrides
  FOR v_ov IN
    SELECT boq_item_id, manual_unit_price
    FROM public.pricing_scenario_overrides
    WHERE scenario_id = p_scenario_id AND manual_unit_price IS NOT NULL
  LOOP
    UPDATE public.boq_items b
    SET manual_unit_price = v_ov.manual_unit_price,
        updated_at = now()
    WHERE b.id = v_ov.boq_item_id AND b.project_id = v_sc.project_id;
  END LOOP;

  -- Recompute project/tender totals after applying overrides
  SELECT
    COALESCE(SUM(COALESCE(b.quantity,0) * (COALESCE(b.material_cost,0) + COALESCE(b.labor_cost,0) + COALESCE(b.equipment_cost,0) + COALESCE(b.subcontractor_cost,0))), 0),
    COALESCE(SUM(
      COALESCE(b.quantity,0) * (COALESCE(b.material_cost,0) + COALESCE(b.labor_cost,0) + COALESCE(b.equipment_cost,0) + COALESCE(b.subcontractor_cost,0))
      * (1 + (COALESCE(m.indirect_pct,0) + COALESCE(m.overhead_pct,0) + COALESCE(m.risk_pct,0)) / 100.0)
    ), 0),
    COALESCE(SUM(
      CASE
        WHEN b.manual_unit_price IS NOT NULL AND b.manual_unit_price > 0 THEN COALESCE(b.quantity,0) * b.manual_unit_price
        ELSE COALESCE(b.quantity,0) * (COALESCE(b.material_cost,0) + COALESCE(b.labor_cost,0) + COALESCE(b.equipment_cost,0) + COALESCE(b.subcontractor_cost,0))
          * (1 + (COALESCE(m.indirect_pct,0) + COALESCE(m.overhead_pct,0) + COALESCE(m.risk_pct,0) + COALESCE(m.profit_pct,0)) / 100.0)
      END
    ), 0)
  INTO v_total_direct, v_total_est_cost, v_net_selling
  FROM public.boq_items b
  LEFT JOIN public.price_analysis_markup m ON m.boq_item_id = b.id
  WHERE b.project_id = v_sc.project_id
    AND b.is_group = false
    AND COALESCE(b.is_included_elsewhere, false) = false
    AND ((v_sc.tender_id IS NULL AND b.tender_id IS NULL) OR b.tender_id = v_sc.tender_id);

  v_est_profit := ROUND(v_net_selling - v_total_est_cost, 2);

  SELECT COALESCE(MAX(version_no), 0) + 1 INTO v_next_ver
  FROM public.pricing_estimate_versions
  WHERE project_id = v_sc.project_id
    AND ((v_sc.tender_id IS NULL AND tender_id IS NULL) OR tender_id = v_sc.tender_id);

  INSERT INTO public.pricing_estimate_versions (
    workspace_id, project_id, tender_id, version_no, source_scenario_id,
    input_hash, server_state_hash, total_direct_cost, total_estimated_cost,
    net_selling_price, estimated_profit, summary_json, created_by
  )
  VALUES (
    p_workspace_id, v_sc.project_id, v_sc.tender_id, v_next_ver, v_sc.id,
    p_current_input_hash, v_server_hash, v_total_direct, v_total_est_cost,
    v_net_selling, v_est_profit,
    jsonb_build_object(
      'scenario_name', v_sc.name,
      'indirect_pct_override', v_sc.indirect_pct_override,
      'overhead_pct_override', v_sc.overhead_pct_override,
      'risk_pct_override', v_sc.risk_pct_override,
      'profit_pct_override', v_sc.profit_pct_override
    ),
    v_uid
  )
  RETURNING id INTO v_ver_id;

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
    'estimate_version_id', v_ver_id,
    'estimate_version_no', v_next_ver,
    'server_state_hash', v_server_hash,
    'total_direct_cost', v_total_direct,
    'total_estimated_cost', v_total_est_cost,
    'net_selling_price', v_net_selling,
    'estimated_profit', v_est_profit,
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

-- ── 3. External Supplier RFQ Portal Tokens & Scoped RPCs (Phase 4) ────────────
CREATE TABLE IF NOT EXISTS public.rfq_supplier_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id uuid NOT NULL REFERENCES public.rfq_requests(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  supplier_name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.rfq_supplier_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rfq_supplier_tokens_tenant_all ON public.rfq_supplier_tokens;
CREATE POLICY rfq_supplier_tokens_tenant_all ON public.rfq_supplier_tokens
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = rfq_supplier_tokens.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = rfq_supplier_tokens.workspace_id AND m.user_id = auth.uid())
);

CREATE OR REPLACE FUNCTION public.get_rfq_by_supplier_token(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tok public.rfq_supplier_tokens%ROWTYPE;
  v_rfq public.rfq_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_tok
  FROM public.rfq_supplier_tokens
  WHERE token_hash = p_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RFQ_TOKEN_INVALID: رابط عرض السعر غير صالح.';
  END IF;
  IF v_tok.expires_at < now() THEN
    RAISE EXCEPTION 'RFQ_TOKEN_EXPIRED: انتهت صلاحية رابط عرض السعر.';
  END IF;

  SELECT * INTO v_rfq FROM public.rfq_requests WHERE id = v_tok.rfq_id;
  IF NOT FOUND OR v_rfq.status <> 'open' THEN
    RAISE EXCEPTION 'RFQ_CLOSED: طلب عرض السعر مغلق.';
  END IF;

  -- Never exposes competitor quotes or owner name if hidden
  RETURN jsonb_build_object(
    'rfq_id', v_rfq.id,
    'title', v_rfq.title,
    'due_date', v_rfq.due_date,
    'supplier_name', v_tok.supplier_name,
    'submitted_at', v_tok.submitted_at,
    'items', v_rfq.items_json
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_rfq_quote_by_token(
  p_token_hash text,
  p_unit_prices_json jsonb,
  p_transport_cost_sar numeric,
  p_delivery_days integer,
  p_payment_terms text,
  p_validity_days integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tok public.rfq_supplier_tokens%ROWTYPE;
  v_rfq public.rfq_requests%ROWTYPE;
  v_quote_id uuid;
BEGIN
  SELECT * INTO v_tok
  FROM public.rfq_supplier_tokens
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RFQ_TOKEN_INVALID: رابط عرض السعر غير صالح.';
  END IF;
  IF v_tok.expires_at < now() THEN
    RAISE EXCEPTION 'RFQ_TOKEN_EXPIRED: انتهت صلاحية رابط عرض السعر.';
  END IF;

  SELECT * INTO v_rfq FROM public.rfq_requests WHERE id = v_tok.rfq_id;
  IF NOT FOUND OR v_rfq.status <> 'open' THEN
    RAISE EXCEPTION 'RFQ_CLOSED: طلب عرض السعر مغلق.';
  END IF;

  INSERT INTO public.rfq_quotes (
    rfq_id, workspace_id, supplier_name, unit_prices_json,
    transport_cost_sar, delivery_days, payment_terms, validity_days
  )
  VALUES (
    v_rfq.id, v_tok.workspace_id, v_tok.supplier_name, COALESCE(p_unit_prices_json, '{}'::jsonb),
    COALESCE(p_transport_cost_sar, 0), COALESCE(p_delivery_days, 7), p_payment_terms, COALESCE(p_validity_days, 30)
  )
  RETURNING id INTO v_quote_id;

  UPDATE public.rfq_supplier_tokens
  SET submitted_at = now()
  WHERE id = v_tok.id;

  RETURN jsonb_build_object('quote_id', v_quote_id, 'supplier_name', v_tok.supplier_name, 'submitted_at', now());
END;
$$;
