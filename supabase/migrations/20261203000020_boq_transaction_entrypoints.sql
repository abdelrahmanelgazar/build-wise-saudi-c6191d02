-- Scope mutations share the project row lock. Receipts are written only by server operations.
DROP POLICY IF EXISTS "boq_operation_receipts_owner_insert" ON public.boq_operation_receipts;

CREATE FUNCTION public.commit_boq_scope(
  p_project_id uuid, p_tender_id uuid, p_operation_id text, p_expected_ids uuid[],
  p_rows jsonb DEFAULT NULL, p_workbook jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hash text := md5(jsonb_build_array(p_tender_id, p_expected_ids, p_rows, p_workbook)::text);
  v_previous public.boq_operation_receipts%ROWTYPE;
  v_version uuid;
  v_boq_count integer;
  v_locked_ids uuid[];
  v_analysis_count integer;
  v_added integer := 0;
  v_result jsonb;
BEGIN
  PERFORM 1 FROM public.projects WHERE id = p_project_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROJECT_ACCESS_DENIED'; END IF;
  SELECT * INTO v_previous FROM public.boq_operation_receipts
    WHERE project_id = p_project_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_previous.input_hash <> v_hash THEN RAISE EXCEPTION 'OPERATION_INPUT_CHANGED'; END IF;
    RETURN v_previous.receipt_payload;
  END IF;
  IF p_tender_id IS NOT NULL AND (
    NOT EXISTS (SELECT 1 FROM public.tenders WHERE id = p_tender_id AND project_id = p_project_id)
    OR EXISTS (SELECT 1 FROM public.tender_submissions WHERE tender_id = p_tender_id)
  ) THEN RAISE EXCEPTION 'TENDER_UNAVAILABLE_OR_SUBMITTED'; END IF;
  IF (p_rows IS NULL) <> (p_workbook IS NULL) THEN RAISE EXCEPTION 'INVALID_REPLACEMENT'; END IF;
  IF p_rows IS NOT NULL AND (jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0) THEN
    RAISE EXCEPTION 'EMPTY_REPLACEMENT';
  END IF;
  PERFORM 1 FROM public.boq_items
    WHERE project_id = p_project_id AND tender_id IS NOT DISTINCT FROM p_tender_id FOR UPDATE;
  GET DIAGNOSTICS v_boq_count = ROW_COUNT;
  SELECT COALESCE(array_agg(id ORDER BY id), '{}'::uuid[]) INTO v_locked_ids
    FROM public.boq_items WHERE project_id = p_project_id AND tender_id IS NOT DISTINCT FROM p_tender_id;
  IF cardinality(v_locked_ids) <> v_boq_count OR v_locked_ids IS DISTINCT FROM p_expected_ids THEN
    RAISE EXCEPTION 'BOQ_SCOPE_CHANGED';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.boq_items WHERE parent_id = ANY(v_locked_ids) AND id <> ALL(v_locked_ids)
  ) THEN RAISE EXCEPTION 'BOQ_CHILD_OUTSIDE_SCOPE'; END IF;

  DELETE FROM public.price_analysis_items WHERE boq_item_id = ANY(v_locked_ids);
  GET DIAGNOSTICS v_analysis_count = ROW_COUNT;
  DELETE FROM public.boq_items WHERE id = ANY(v_locked_ids);
  GET DIAGNOSTICS v_boq_count = ROW_COUNT;
  IF v_boq_count <> cardinality(v_locked_ids) THEN RAISE EXCEPTION 'BOQ_SCOPE_CHANGED'; END IF;
  UPDATE public.boq_excel_versions SET status = 'archived'
    WHERE project_id = p_project_id AND tender_id IS NOT DISTINCT FROM p_tender_id AND status = 'active';

  IF p_rows IS NOT NULL THEN
    INSERT INTO public.boq_excel_versions (
      project_id, tender_id, user_id, file_name, file_sha256, sheet_names,
      writeback_map, original_workbook_b64, imported_count
    ) VALUES (
      p_project_id, p_tender_id, v_uid, p_workbook->>'file_name', p_workbook->>'file_sha256',
      p_workbook->'sheet_names', p_workbook->'writeback_map', p_workbook->>'original_workbook_b64',
      jsonb_array_length(p_rows)
    ) RETURNING id INTO v_version;

    INSERT INTO public.boq_items (
      id, project_id, tender_id, user_id, excel_version_id, sheet_name, parent_id, item_no,
      description_ar, description_en, unit, quantity, material_cost, labor_cost, equipment_cost,
      subcontractor_cost, note, is_group, row_kind, excel_row_index, rate_cell_ref,
      total_cell_ref, note_cell_ref, level, sort_order, raw_row
    )
    SELECT r.id, p_project_id, p_tender_id, v_uid, v_version, r.sheet_name, r.parent_id, r.item_no,
      r.description_ar, r.description_en, r.unit, COALESCE(r.quantity, 0), COALESCE(r.material_cost, 0),
      COALESCE(r.labor_cost, 0), COALESCE(r.equipment_cost, 0), COALESCE(r.subcontractor_cost, 0),
      r.note, r.is_group, r.row_kind, r.excel_row_index, r.rate_cell_ref, r.total_cell_ref, r.note_cell_ref,
      r.level, r.sort_order, r.raw_row
    FROM jsonb_populate_recordset(NULL::public.boq_items, p_rows) r;
    GET DIAGNOSTICS v_added = ROW_COUNT;
    IF EXISTS (
      SELECT 1 FROM public.boq_items child
      JOIN public.boq_items parent ON parent.id = child.parent_id
      WHERE child.excel_version_id = v_version AND parent.excel_version_id IS DISTINCT FROM v_version
    ) THEN RAISE EXCEPTION 'INVALID_PARENT_SCOPE'; END IF;
  END IF;
  v_result := jsonb_build_object('deleted_boq_count', v_boq_count, 'deleted_pa_count', v_analysis_count,
    'imported_count', v_added, 'excel_version_id', v_version);
  INSERT INTO public.boq_operation_receipts (
    operation_id, user_id, project_id, tender_id, operation_type, input_hash, receipt_payload
  ) VALUES (p_operation_id, v_uid, p_project_id, p_tender_id,
    CASE WHEN p_rows IS NULL THEN 'clear_scope' ELSE 'replace_scope' END, v_hash, v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_boq_scope(uuid, uuid, text, uuid[], jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commit_boq_scope(uuid, uuid, text, uuid[], jsonb, jsonb) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.clear_boq_scope_atomic(uuid, uuid, text, integer, text) FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.save_priced_boq_batch_atomic(uuid, text, text, jsonb) FROM PUBLIC, authenticated;

CREATE FUNCTION public.commit_priced_boq_batch(
  p_project_id uuid, p_tender_id uuid, p_operation_id text, p_items jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hash text := md5(jsonb_build_array(p_tender_id, p_items)::text);
  v_previous public.boq_operation_receipts%ROWTYPE;
  v_entry jsonb;
  v_item public.boq_items%ROWTYPE;
  v_selling numeric;
  v_pricing jsonb;
  v_result jsonb;
BEGIN
  PERFORM 1 FROM public.projects WHERE id = p_project_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROJECT_ACCESS_DENIED'; END IF;
  SELECT * INTO v_previous FROM public.boq_operation_receipts
    WHERE project_id = p_project_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_previous.input_hash <> v_hash THEN RAISE EXCEPTION 'OPERATION_INPUT_CHANGED'; END IF;
    RETURN v_previous.receipt_payload;
  END IF;
  IF p_tender_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.tender_submissions WHERE tender_id = p_tender_id) THEN
    RAISE EXCEPTION 'TENDER_SUBMITTED';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'EMPTY_ANALYSIS_BATCH';
  END IF;
  FOR v_entry IN SELECT entry FROM jsonb_array_elements(p_items) AS entries(entry) ORDER BY entry->>'id'
  LOOP
    SELECT * INTO STRICT v_item FROM public.boq_items
      WHERE id = (v_entry->>'id')::uuid AND project_id = p_project_id
      AND tender_id IS NOT DISTINCT FROM p_tender_id AND NOT is_group FOR UPDATE;
    IF COALESCE(v_item.analysis_revision, 1) IS DISTINCT FROM (v_entry->>'revision')::integer
       OR COALESCE(v_item.is_included_elsewhere, false) THEN
      RAISE EXCEPTION 'BOQ_ANALYSIS_CHANGED';
    END IF;
    v_selling := (v_entry->>'selling')::numeric;
    IF v_selling IS NOT NULL THEN
      IF v_selling <= 0 OR v_selling::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'INVALID_SELLING_RATE';
      END IF;
      UPDATE public.boq_items SET manual_unit_price = v_selling WHERE id = v_item.id;
    ELSE
      IF (COALESCE(v_item.manual_unit_price, 0) > 0 OR EXISTS (
        SELECT 1 FROM public.price_analysis_items WHERE boq_item_id = v_item.id
      )) AND NOT COALESCE((v_entry->>'replace')::boolean, false) THEN
        RAISE EXCEPTION 'REPLACEMENT_APPROVAL_REQUIRED';
      END IF;
      IF jsonb_typeof(v_entry->'resources') IS DISTINCT FROM 'array'
        OR jsonb_array_length(v_entry->'resources') = 0 THEN RAISE EXCEPTION 'EMPTY_ANALYSIS'; END IF;
      DELETE FROM public.price_analysis_items WHERE boq_item_id = v_item.id;
      INSERT INTO public.price_analysis_items (
        boq_item_id, project_id, tender_id, user_id, resource_type, material_category,
        description_ar, unit, quantity, unit_price, waste_pct, source_ref, sort_order
      )
      SELECT v_item.id, p_project_id, p_tender_id, v_uid, (r->>'resource_type')::public.resource_type,
        COALESCE(r->>'material_category','primary'), r->>'description_ar', r->>'unit',
        (r->>'quantity')::numeric, (r->>'unit_price')::numeric, COALESCE((r->>'waste_pct')::numeric, 0),
        COALESCE(r->'source_ref', '{}'::jsonb), n - 1
      FROM jsonb_array_elements(v_entry->'resources') WITH ORDINALITY AS resources(r,n);
      UPDATE public.boq_items SET manual_unit_price = NULL WHERE id = v_item.id;
      INSERT INTO public.assembly_coverage_records (
        project_id, boq_item_id, tender_id, user_id, assembly_id, assembly_code, coverage_status
      ) VALUES (p_project_id, v_item.id, p_tender_id, v_uid, 'manual-analysis', 'MANUAL-PA', 'matched')
      ON CONFLICT (project_id, boq_item_id) DO UPDATE SET coverage_status = 'matched', updated_at = now();
    END IF;
    v_pricing := public.save_price_analysis_atomic(v_item.id, COALESCE(v_item.analysis_revision, 1));
    IF v_selling IS NULL AND ((v_entry->>'expected_direct') IS NULL OR
      abs((v_pricing->>'directUnitCost')::numeric - (v_entry->>'expected_direct')::numeric) > 0.01)
    THEN RAISE EXCEPTION 'DIRECT_COST_DOES_NOT_RECONCILE'; END IF;
  END LOOP;
  v_result := jsonb_build_object('saved_count', jsonb_array_length(p_items));
  INSERT INTO public.boq_operation_receipts (
    operation_id, user_id, project_id, tender_id, operation_type, input_hash, receipt_payload
  ) VALUES (p_operation_id, v_uid, p_project_id, p_tender_id, 'save_pa_batch', v_hash, v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_priced_boq_batch(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commit_priced_boq_batch(uuid, uuid, text, jsonb) TO authenticated;

CREATE FUNCTION public.commit_reviewed_boq_analysis(
  p_review_id uuid, p_review_updated_at timestamptz, p_revision integer,
  p_resources jsonb, p_expected_direct numeric, p_incomplete boolean
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_review public.boq_comparison_items%ROWTYPE;
  v_batch public.boq_comparison_batches%ROWTYPE;
BEGIN
  SELECT * INTO STRICT v_review FROM public.boq_comparison_items WHERE id = p_review_id FOR UPDATE;
  IF v_review.apply_status = 'applied' THEN RETURN; END IF;
  IF v_review.updated_at IS DISTINCT FROM p_review_updated_at
     OR v_review.review_decision IS DISTINCT FROM 'approved' OR v_review.uom_conflict
     OR (p_incomplete AND NOT COALESCE(v_review.allow_incomplete_pricing, false))
  THEN RAISE EXCEPTION 'COMPARISON_REVIEW_CHANGED'; END IF;
  SELECT * INTO STRICT v_batch FROM public.boq_comparison_batches WHERE id = v_review.batch_id;
  PERFORM public.commit_priced_boq_batch(v_review.project_id, v_batch.tender_id, 'review:' || v_review.id,
    jsonb_build_array(jsonb_build_object('id', v_review.boq_item_id, 'revision', p_revision,
      'replace', v_review.replace_existing_analysis, 'resources', p_resources, 'expected_direct', p_expected_direct)));
  UPDATE public.boq_items SET
    pricing_status = CASE WHEN p_incomplete THEN 'incomplete' ELSE 'draft' END,
    rate_source = CASE WHEN p_incomplete THEN 'incomplete_template' ELSE 'comparison_review_batch' END
    WHERE id = v_review.boq_item_id;
  UPDATE public.boq_comparison_items SET apply_status = 'applied',
    apply_idempotency_key = v_review.batch_id || ':' || v_review.boq_item_id,
    applied_recall_batch_id = v_review.batch_id, applied_at = now(), apply_error = NULL, updated_at = now()
    WHERE id = v_review.id;
END;
$$;
REVOKE ALL ON FUNCTION public.commit_reviewed_boq_analysis(uuid, timestamptz, integer, jsonb, numeric, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commit_reviewed_boq_analysis(uuid, timestamptz, integer, jsonb, numeric, boolean) TO authenticated;
