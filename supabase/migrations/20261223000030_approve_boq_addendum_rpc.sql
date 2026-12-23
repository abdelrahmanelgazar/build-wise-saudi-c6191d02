-- UNIFIED_BOQ_COMPARE_AR — Phase 4A: Atomic `approve_boq_addendum` RPC
-- Creates a new independent BOQ revision (`owner_modified`) from an approved addendum
-- merge decision list while keeping the parent revision immutable.

CREATE OR REPLACE FUNCTION public.approve_boq_addendum(
  p_source_revision_id uuid,
  p_owner_ref text,
  p_reason text,
  p_decisions jsonb,
  p_operation_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_src public.boq_revisions%ROWTYPE;
  v_scope public.boq_revision_scopes%ROWTYPE;
  v_new_id uuid := gen_random_uuid();
  v_new_rev_no integer;
  v_op_id text := COALESCE(NULLIF(p_operation_id, ''), gen_random_uuid()::text);
  v_req_hash text;
  v_existing_receipt jsonb;
  v_active_draft_id uuid;
  v_applied_count integer := 0;
  v_dec jsonb;
  v_item_code text;
  v_action text;
  v_new_qty numeric;
  v_new_rate numeric;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: login required';
  END IF;

  SELECT * INTO v_src
  FROM public.boq_revisions
  WHERE id = p_source_revision_id AND owner_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_FORBIDDEN: source revision % not accessible', p_source_revision_id;
  END IF;

  SELECT * INTO v_scope
  FROM public.boq_revision_scopes
  WHERE id = v_src.scope_id AND owner_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SCOPE_NOT_FOUND: revision scope missing';
  END IF;

  v_req_hash := md5(
    p_source_revision_id::text || '|' ||
    COALESCE(p_owner_ref, '') || '|' ||
    COALESCE(p_reason, '') || '|' ||
    COALESCE(p_decisions::text, '[]')
  );

  SELECT result_json INTO v_existing_receipt
  FROM public.boq_revision_receipts
  WHERE scope_id = v_scope.id AND operation_id = v_op_id AND request_hash = v_req_hash;
  IF FOUND THEN
    RETURN v_existing_receipt;
  END IF;

  SELECT id INTO v_active_draft_id
  FROM public.boq_revisions
  WHERE scope_id = v_scope.id AND state IN ('draft', 'in_review')
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ACTIVE_DRAFT_EXISTS: close or archive active draft % first', v_active_draft_id;
  END IF;

  v_new_rev_no := v_scope.next_rev_no;

  -- Clone baseline into new draft first using existing deep-clone logic via direct inserts
  INSERT INTO public.boq_revisions (
    id, scope_id, workspace_id, owner_id, project_id, tender_id, rev_no,
    parent_revision_id, creation_mode, reason, owner_ref, state,
    row_version, content_hash, calc_engine_version, currency, vat_rate, rounding_policy,
    total_direct_cost, total_selling_price, total_vat, total_gross_price, created_by
  ) VALUES (
    v_new_id, v_scope.id, v_src.workspace_id, v_uid, v_src.project_id, v_src.tender_id, v_new_rev_no,
    v_src.id, 'owner_modified', COALESCE(p_reason, 'اعتماد ملحق المالك'), p_owner_ref, 'draft',
    1, v_src.content_hash, v_src.calc_engine_version, v_src.currency, v_src.vat_rate, v_src.rounding_policy,
    v_src.total_direct_cost, v_src.total_selling_price, v_src.total_vat, v_src.total_gross_price, v_uid
  );

  CREATE TEMP TABLE IF NOT EXISTS _tmp_addendum_map (
    old_id uuid PRIMARY KEY,
    new_id uuid NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE TABLE _tmp_addendum_map;

  INSERT INTO _tmp_addendum_map (old_id, new_id)
  SELECT id, gen_random_uuid()
  FROM public.boq_items
  WHERE boq_revision_id = v_src.id;

  INSERT INTO public.boq_items (
    id, parent_id, project_id, tender_id, user_id, boq_revision_id, lineage_id, source_item_id,
    item_no, description_ar, description_en, unit, quantity,
    unit_price, material_cost, labor_cost, equipment_cost, section, level,
    excel_row_index, cell_styles
  )
  SELECT
    m.new_id, pm.new_id, b.project_id, b.tender_id, v_uid, v_new_id,
    COALESCE(b.lineage_id, b.id), b.id, b.item_no, b.description_ar, b.description_en,
    b.unit, b.quantity, b.unit_price, b.material_cost, b.labor_cost, b.equipment_cost,
    b.section, b.level, b.excel_row_index, b.cell_styles
  FROM public.boq_items b
  JOIN _tmp_addendum_map m ON m.old_id = b.id
  LEFT JOIN _tmp_addendum_map pm ON pm.old_id = b.parent_id;

  -- Apply only explicit approved decisions inside the new draft (never touches parent)
  IF jsonb_typeof(p_decisions) = 'array' THEN
    FOR v_dec IN SELECT * FROM jsonb_array_elements(p_decisions) LOOP
      v_item_code := COALESCE(v_dec->>'itemCode', '');
      v_action := COALESCE(v_dec->>'action', '');
      IF v_action = 'accept_new' AND v_item_code <> '' THEN
        v_new_qty := NULLIF(v_dec->>'quantity', '')::numeric;
        v_new_rate := NULLIF(v_dec->>'unitPrice', '')::numeric;
        UPDATE public.boq_items
        SET quantity = COALESCE(v_new_qty, quantity),
            unit_price = COALESCE(v_new_rate, unit_price)
        WHERE boq_revision_id = v_new_id AND item_no = v_item_code;
        v_applied_count := v_applied_count + 1;
      ELSIF v_action = 'exclude_deleted' AND v_item_code <> '' THEN
        DELETE FROM public.boq_items
        WHERE boq_revision_id = v_new_id AND item_no = v_item_code;
        v_applied_count := v_applied_count + 1;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.boq_revision_scopes
  SET next_rev_no = v_new_rev_no + 1, updated_at = now()
  WHERE id = v_scope.id;

  INSERT INTO public.boq_revision_events (
    revision_id, workspace_id, actor_id, event_type, reason, before_json, after_json
  ) VALUES (
    v_new_id, v_src.workspace_id, v_uid, 'import_finalized', COALESCE(p_reason, 'اعتماد ملحق المالك'),
    jsonb_build_object('sourceRevisionId', v_src.id, 'ownerRef', p_owner_ref),
    jsonb_build_object('appliedDecisions', v_applied_count)
  );

  v_existing_receipt := jsonb_build_object(
    'revisionId', v_new_id,
    'revNo', v_new_rev_no,
    'appliedDecisions', v_applied_count
  );

  INSERT INTO public.boq_revision_receipts (scope_id, operation_id, request_hash, result_json, created_by)
  VALUES (v_scope.id, v_op_id, v_req_hash, v_existing_receipt, v_uid);

  RETURN v_existing_receipt;
END;
$$;
