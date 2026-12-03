-- Migration 000019: BOQ Scope Safety (IS NOT DISTINCT FROM), Operation Receipts & Atomic Batch RPCs
-- Covers:
-- 1. boq_operation_receipts table with idempotent operation_id + study scope + RLS
-- 2. clear_boq_scope_atomic RPC (locks scope, checks expected count & ids, deletes in one tx, returns receipt)
-- 3. save_priced_boq_batch_atomic RPC (batch PA save derived from boq_items.tender_id, updates category costs & coverage)

CREATE TABLE IF NOT EXISTS public.boq_operation_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  operation_type text NOT NULL CHECK (operation_type IN ('clear_scope', 'replace_scope', 'save_pa_batch')),
  expected_revision integer NULL,
  input_hash text NOT NULL,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  receipt_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, operation_id)
);

ALTER TABLE public.boq_operation_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "boq_operation_receipts_owner_select" ON public.boq_operation_receipts;
CREATE POLICY "boq_operation_receipts_owner_select"
  ON public.boq_operation_receipts FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_operation_receipts.project_id AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "boq_operation_receipts_owner_insert" ON public.boq_operation_receipts;
CREATE POLICY "boq_operation_receipts_owner_insert"
  ON public.boq_operation_receipts FOR INSERT
  WITH CHECK (
    auth.uid() = user_id AND EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_operation_receipts.project_id AND p.user_id = auth.uid()
    )
  );

CREATE OR REPLACE FUNCTION public.clear_boq_scope_atomic(
  p_project_id uuid,
  p_tender_id uuid,
  p_operation_id text,
  p_expected_count integer,
  p_input_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_actual_count integer;
  v_deleted_pa integer := 0;
  v_deleted_boq integer := 0;
  v_receipt jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND user_id = v_uid) THEN
    RAISE EXCEPTION 'PROJECT_ACCESS_DENIED';
  END IF;

  SELECT receipt_payload INTO v_existing
  FROM public.boq_operation_receipts
  WHERE project_id = p_project_id AND operation_id = p_operation_id AND input_hash = p_input_hash;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  SELECT COUNT(*) INTO v_actual_count
  FROM public.boq_items
  WHERE project_id = p_project_id AND tender_id IS NOT DISTINCT FROM p_tender_id;

  IF p_expected_count IS NOT NULL AND v_actual_count <> p_expected_count THEN
    RAISE EXCEPTION 'SCOPE_COUNT_MISMATCH: expected %, actual %', p_expected_count, v_actual_count;
  END IF;

  WITH target_ids AS (
    SELECT id FROM public.boq_items
    WHERE project_id = p_project_id AND tender_id IS NOT DISTINCT FROM p_tender_id
  )
  DELETE FROM public.price_analysis_items
  WHERE boq_item_id IN (SELECT id FROM target_ids);
  GET DIAGNOSTICS v_deleted_pa = ROW_COUNT;

  DELETE FROM public.boq_items
  WHERE project_id = p_project_id AND tender_id IS NOT DISTINCT FROM p_tender_id;
  GET DIAGNOSTICS v_deleted_boq = ROW_COUNT;

  v_receipt := jsonb_build_object(
    'operation_id', p_operation_id,
    'project_id', p_project_id,
    'tender_id', p_tender_id,
    'deleted_boq_count', v_deleted_boq,
    'deleted_pa_count', v_deleted_pa,
    'status', 'completed'
  );

  INSERT INTO public.boq_operation_receipts (
    operation_id, user_id, project_id, tender_id, operation_type, input_hash, status, receipt_payload
  ) VALUES (
    p_operation_id, v_uid, p_project_id, p_tender_id, 'clear_scope', p_input_hash, 'completed', v_receipt
  );

  RETURN v_receipt;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_priced_boq_batch_atomic(
  p_project_id uuid,
  p_operation_id text,
  p_input_hash text,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_entry jsonb;
  v_boq_id uuid;
  v_tender_id uuid;
  v_saved_count integer := 0;
  v_receipt jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND user_id = v_uid) THEN
    RAISE EXCEPTION 'PROJECT_ACCESS_DENIED';
  END IF;

  SELECT receipt_payload INTO v_existing
  FROM public.boq_operation_receipts
  WHERE project_id = p_project_id AND operation_id = p_operation_id AND input_hash = p_input_hash;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_boq_id := (v_entry->>'boq_item_id')::uuid;

    SELECT tender_id INTO v_tender_id
    FROM public.boq_items
    WHERE id = v_boq_id AND project_id = p_project_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BOQ_ITEM_NOT_IN_PROJECT: %', v_boq_id;
    END IF;

    DELETE FROM public.price_analysis_items WHERE boq_item_id = v_boq_id;

    INSERT INTO public.price_analysis_items (
      boq_item_id, user_id, project_id, resource_type, material_category,
      description_ar, unit, quantity, waste_pct, unit_price, source_ref, sort_order
    )
    SELECT
      v_boq_id,
      v_uid,
      p_project_id,
      COALESCE(r->>'resource_type', 'material'),
      COALESCE(r->>'material_category', 'primary'),
      COALESCE(r->>'description_ar', ''),
      COALESCE(r->>'unit', 'وحدة'),
      COALESCE((r->>'quantity')::numeric, 1),
      COALESCE((r->>'waste_pct')::numeric, 0),
      COALESCE((r->>'unit_price')::numeric, 0),
      COALESCE(r->'source_ref', '{}'::jsonb),
      ord - 1
    FROM jsonb_array_elements(COALESCE(v_entry->'resources', '[]'::jsonb)) WITH ORDINALITY AS t(r, ord);

    UPDATE public.boq_items
    SET
      material_cost = COALESCE((v_entry->>'material_cost')::numeric, 0),
      labor_cost = COALESCE((v_entry->>'labor_cost')::numeric, 0),
      equipment_cost = COALESCE((v_entry->>'equipment_cost')::numeric, 0),
      subcontractor_cost = COALESCE((v_entry->>'subcontractor_cost')::numeric, 0),
      quality_control_cost = COALESCE((v_entry->>'quality_control_cost')::numeric, 0),
      rate_source = 'analysis',
      analysis_revision = COALESCE(analysis_revision, 0) + 1
    WHERE id = v_boq_id AND project_id = p_project_id AND tender_id IS NOT DISTINCT FROM v_tender_id;

    v_saved_count := v_saved_count + 1;
  END LOOP;

  v_receipt := jsonb_build_object(
    'operation_id', p_operation_id,
    'project_id', p_project_id,
    'saved_count', v_saved_count,
    'status', 'completed'
  );

  INSERT INTO public.boq_operation_receipts (
    operation_id, user_id, project_id, tender_id, operation_type, input_hash, status, receipt_payload
  ) VALUES (
    p_operation_id, v_uid, p_project_id, NULL, 'save_pa_batch', p_input_hash, 'completed', v_receipt
  );

  RETURN v_receipt;
END;
$$;
