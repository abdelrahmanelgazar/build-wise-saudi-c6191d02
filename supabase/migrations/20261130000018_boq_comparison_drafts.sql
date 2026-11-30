ALTER TABLE public.boq_comparison_items
  ADD COLUMN IF NOT EXISTS comparison_draft jsonb;

CREATE OR REPLACE FUNCTION public.apply_boq_comparison_draft(
  p_item_id uuid, p_expected_updated_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_item public.boq_comparison_items%ROWTYPE;
  v_owner public.boq_items%ROWTYPE;
  v_rows jsonb;
  v_key text;
BEGIN
  SELECT * INTO STRICT v_item FROM public.boq_comparison_items WHERE id = p_item_id FOR UPDATE;
  IF v_item.apply_status = 'applied' THEN RETURN; END IF;
  IF v_item.updated_at IS DISTINCT FROM p_expected_updated_at OR v_item.review_decision <> 'approved'
     OR v_item.comparison_draft IS NULL THEN
    RAISE EXCEPTION 'Draft approval changed. Reload and review the current revision.';
  END IF;

  SELECT * INTO STRICT v_owner FROM public.boq_items
    WHERE id = v_item.boq_item_id AND project_id = v_item.project_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = v_item.project_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Project access denied.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.boq_comparison_batches b
    JOIN public.tender_submissions s ON s.tender_id = b.tender_id AND s.version_no = b.estimate_version_no
    WHERE b.id = v_item.batch_id
  ) THEN RAISE EXCEPTION 'This estimate version has already been submitted.'; END IF;
  IF v_owner.updated_at IS DISTINCT FROM (v_item.comparison_draft->>'boqUpdatedAt')::timestamptz
     OR COALESCE(v_owner.analysis_revision, 1) IS DISTINCT FROM (v_item.comparison_draft->>'analysisRevision')::integer THEN
    RAISE EXCEPTION 'The BOQ item changed. Review the current analysis before applying.';
  END IF;
  IF COALESCE(v_owner.manual_unit_price, 0) > 0 OR COALESCE(v_owner.is_included_elsewhere, false) THEN
    RAISE EXCEPTION 'Resolve the manual rate or included-elsewhere status before application.';
  END IF;
  IF NOT v_item.replace_existing_analysis AND EXISTS (
    SELECT 1 FROM public.price_analysis_items WHERE boq_item_id = v_owner.id
  ) THEN RAISE EXCEPTION 'Explicit approval to replace the existing analysis is required.'; END IF;
  IF (v_item.uom_conflict OR v_item.scope_conflict OR v_item.match_status <> 'EXACT_MATCH')
     AND length(trim(COALESCE(v_item.comparison_draft->>'scopeNote', ''))) = 0 THEN
    RAISE EXCEPTION 'Document how the unit or scope difference was resolved.';
  END IF;

  v_rows := v_item.comparison_draft->'rows';
  IF jsonb_typeof(v_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(v_rows) = 0 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rows) r
    WHERE COALESCE(r->>'resource_type', '') NOT IN ('material', 'labor', 'equipment', 'subcontractor', 'quality_control')
       OR trim(COALESCE(r->>'description_ar','')) = '' OR trim(COALESCE(r->>'unit','')) = ''
       OR COALESCE((r->>'quantity')::numeric, 0) <= 0 OR COALESCE((r->>'unit_price')::numeric, 0) <= 0
       OR COALESCE((r->>'waste_pct')::numeric, 0) < 0
       OR (r->>'resource_type' <> 'material' AND COALESCE((r->>'waste_pct')::numeric, 0) <> 0)
  ) THEN RAISE EXCEPTION 'Complete the resource quantities, units and prices before application.'; END IF;
  v_key := v_item.batch_id || ':' || v_item.boq_item_id;

  DELETE FROM public.price_analysis_items WHERE boq_item_id = v_owner.id AND project_id = v_item.project_id;
  INSERT INTO public.price_analysis_items (
    project_id, boq_item_id, user_id, resource_type, description_ar, unit, quantity, unit_price, waste_pct,
    cell_styles, recall_batch_id, material_category, line_note, sort_order
  )
  SELECT v_item.project_id, v_owner.id, auth.uid(), (r->>'resource_type')::public.resource_type,
    r->>'description_ar', r->>'unit', (r->>'quantity')::numeric, (r->>'unit_price')::numeric,
    COALESCE((r->>'waste_pct')::numeric, 0),
    jsonb_build_object('is_waste_inclusive', COALESCE((r->>'is_waste_inclusive')::boolean, false)),
    v_item.id, CASE WHEN r->>'material_category' = 'accessory' THEN 'accessory' ELSE 'primary' END, r->>'notes', n
  FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS resources(r, n);

  PERFORM public.save_price_analysis_atomic(v_owner.id, COALESCE(v_owner.analysis_revision, 1), NULL, NULL, 'comparison-draft:' || v_item.id);
  UPDATE public.boq_comparison_items SET
    apply_status = 'applied', apply_idempotency_key = v_key,
    applied_recall_batch_id = v_item.id, applied_at = now(), apply_error = NULL, updated_at = now()
    WHERE id = v_item.id;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_boq_comparison_draft(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_boq_comparison_draft(uuid, timestamptz) TO authenticated;
