-- Taqdiri Atomic Rate Analysis Save, Server-Side 28-digit NUMERIC Calculation, and Outbox Events
-- Ensures single-transaction revision locking, idempotency, BOQ identity protection, and cross-tab outbox logging.

CREATE TABLE IF NOT EXISTS public.domain_outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text UNIQUE,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  project_id uuid REFERENCES public.projects(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.domain_outbox_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own outbox events"
  ON public.domain_outbox_events FOR SELECT
  USING (
    auth.uid() = created_by
    OR EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = domain_outbox_events.project_id AND p.user_id = auth.uid()
    )
  );

CREATE POLICY "Users can insert their own outbox events"
  ON public.domain_outbox_events FOR INSERT
  WITH CHECK (auth.uid() = created_by);

CREATE OR REPLACE FUNCTION public.save_price_analysis_atomic(
  p_boq_item_id uuid,
  p_expected_revision integer,
  p_parameters jsonb DEFAULT NULL,
  p_execution_mode text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_boq public.boq_items%ROWTYPE;
  v_existing_event public.domain_outbox_events%ROWTYPE;
  v_mat numeric(38,12) := 0;
  v_lab numeric(38,12) := 0;
  v_eqp numeric(38,12) := 0;
  v_sub numeric(38,12) := 0;
  v_direct numeric(38,12) := 0;
  v_next_rev integer;
  v_row_count integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: يجب تسجيل الدخول';
  END IF;

  -- Idempotency short-circuit
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_existing_event
    FROM public.domain_outbox_events
    WHERE idempotency_key = p_idempotency_key
    LIMIT 1;
    IF FOUND THEN
      RETURN v_existing_event.payload;
    END IF;
  END IF;

  -- Lock BOQ item and verify ownership
  SELECT b.* INTO v_boq
  FROM public.boq_items b
  JOIN public.projects p ON p.id = b.project_id
  WHERE b.id = p_boq_item_id AND p.user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_FORBIDDEN: البند غير موجود أو لا تملك صلاحية تعديله';
  END IF;

  IF COALESCE(v_boq.analysis_revision, 1) <> p_expected_revision THEN
    RAISE EXCEPTION 'CONCURRENT_EDIT_CONFLICT: تم تعديل هذا البند في جلسة أخرى (v% مقابل v%)',
      COALESCE(v_boq.analysis_revision, 1), p_expected_revision;
  END IF;

  -- Server-side authoritative NUMERIC(38,12) sum from saved price_analysis_items
  SELECT
    COALESCE(SUM(CASE WHEN resource_type = 'material'
      THEN ((quantity::numeric(38,12) * (1 + COALESCE(waste_pct, 0)::numeric(38,12) / 100))
            / GREATEST(1, COALESCE((cell_styles->>'reuse_cycles')::numeric(38,12), 1))) * unit_price::numeric(38,12)
      ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN resource_type = 'labor'
      THEN CASE WHEN COALESCE(productivity, 0) > 0 THEN unit_price::numeric(38,12) / productivity::numeric(38,12)
                ELSE quantity::numeric(38,12) * unit_price::numeric(38,12) END
      ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN resource_type = 'equipment'
      THEN CASE WHEN COALESCE(productivity, 0) > 0 THEN unit_price::numeric(38,12) / productivity::numeric(38,12)
                ELSE quantity::numeric(38,12) * unit_price::numeric(38,12) END
      ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN resource_type = 'subcontractor'
      THEN quantity::numeric(38,12) * unit_price::numeric(38,12)
      ELSE 0 END), 0),
    COUNT(*)
  INTO v_mat, v_lab, v_eqp, v_sub, v_row_count
  FROM public.price_analysis_items
  WHERE boq_item_id = p_boq_item_id;

  v_direct := v_mat + v_lab + v_eqp + v_sub;
  v_next_rev := COALESCE(v_boq.analysis_revision, 1) + 1;

  -- Update ONLY calculated costs & analysis metadata; NEVER touch item_no, description_ar, description_en, or unit
  UPDATE public.boq_items
  SET
    material_cost = ROUND(v_mat, 4),
    labor_cost = ROUND(v_lab, 4),
    equipment_cost = ROUND(v_eqp, 4),
    subcontractor_cost = ROUND(v_sub, 4),
    rate_source = CASE WHEN COALESCE(manual_unit_price, 0) > 0 THEN 'manual' ELSE 'analysis' END,
    pricing_status = CASE
      WHEN COALESCE(is_included_elsewhere, false) THEN 'included'
      WHEN COALESCE(manual_unit_price, 0) > 0 OR (v_row_count > 0 AND v_direct > 0) THEN 'priced'
      ELSE 'unpriced'
    END,
    analysis_revision = v_next_rev,
    analysis_parameters = COALESCE(p_parameters, analysis_parameters),
    execution_mode = COALESCE(p_execution_mode, execution_mode),
    updated_at = now()
  WHERE id = p_boq_item_id;

  -- Record atomic outbox event
  INSERT INTO public.domain_outbox_events (
    idempotency_key, entity_type, entity_id, project_id, revision, payload, created_by
  ) VALUES (
    p_idempotency_key,
    'rate_analysis',
    p_boq_item_id,
    v_boq.project_id,
    v_next_rev,
    jsonb_build_object(
      'newRevision', v_next_rev,
      'directUnitCost', ROUND(v_direct, 4),
      'materialCost', ROUND(v_mat, 4),
      'laborCost', ROUND(v_lab, 4),
      'equipmentCost', ROUND(v_eqp, 4),
      'subcontractorCost', ROUND(v_sub, 4)
    ),
    v_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN jsonb_build_object(
    'newRevision', v_next_rev,
    'directUnitCost', ROUND(v_direct, 4)
  );
END;
$$;
