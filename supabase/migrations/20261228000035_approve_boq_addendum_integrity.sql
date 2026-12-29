-- V3.2.3 R5: Harden `approve_boq_addendum` RPC with source content-hash guard,
-- project/company isolation (`can_access_project`) alongside legacy owner_id, insertion of newly added
-- addendum items (`action = 'add'`), parent revision immutability, and idempotency receipt.

DROP FUNCTION IF EXISTS public.approve_boq_addendum(uuid, text, text, jsonb, text);

CREATE OR REPLACE FUNCTION public.approve_boq_addendum(
  p_source_revision_id uuid,
  p_owner_ref text,
  p_reason text,
  p_decisions jsonb,
  p_operation_id text DEFAULT NULL,
  p_expected_source_hash text DEFAULT NULL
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
  v_added_count integer := 0;
  v_dec jsonb;
  v_item_code text;
  v_action text;
  v_new_qty numeric;
  v_new_rate numeric;
  v_new_desc_ar text;
  v_new_desc_en text;
  v_new_unit text;
  v_new_section text;
  v_source_item_id uuid;
  v_match_count integer := 0;
  v_next_sort integer := 0;
  v_total_direct numeric(18,2) := 0;
  v_total_selling numeric(18,2) := 0;
  v_total_vat numeric(18,2) := 0;
  v_total_gross numeric(18,2) := 0;
  v_new_content_hash text := '';
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: login required';
  END IF;

  SELECT * INTO v_src
  FROM public.boq_revisions
  WHERE id = p_source_revision_id
    AND (
      (
        project_id IS NOT NULL
        AND public.can_access_project(v_uid, project_id, true)
      )
      OR (
        project_id IS NULL
        AND owner_id = v_uid
        AND public.is_active_approved_user(v_uid)
      )
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_FORBIDDEN: source revision % not accessible', p_source_revision_id;
  END IF;

  SELECT * INTO v_scope
  FROM public.boq_revision_scopes
  WHERE id = v_src.scope_id
    AND (
      (
        project_id IS NOT NULL
        AND public.can_access_project(v_uid, project_id, true)
      )
      OR (
        project_id IS NULL
        AND owner_id = v_uid
        AND public.is_active_approved_user(v_uid)
      )
    )
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SCOPE_NOT_FOUND: revision scope missing or forbidden';
  END IF;

  IF p_expected_source_hash IS NOT NULL
     AND NULLIF(btrim(p_expected_source_hash), '') IS NOT NULL
     AND COALESCE(v_src.content_hash, '') <> btrim(p_expected_source_hash) THEN
    RAISE EXCEPTION 'SOURCE_HASH_MISMATCH: expected %, actual %',
      btrim(p_expected_source_hash),
      COALESCE(v_src.content_hash, '');
  END IF;

  v_req_hash := md5(
    p_source_revision_id::text || '|' ||
    COALESCE(p_owner_ref, '') || '|' ||
    COALESCE(p_reason, '') || '|' ||
    COALESCE(p_decisions::text, '[]') || '|' ||
    COALESCE(btrim(p_expected_source_hash), '')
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

  -- Create new independent draft revision while keeping the parent revision immutable
  INSERT INTO public.boq_revisions (
    id, scope_id, workspace_id, owner_id, project_id, tender_id, rev_no,
    parent_revision_id, creation_mode, reason, owner_ref, state,
    row_version, content_hash, calc_engine_version, currency, vat_rate, rounding_policy,
    total_direct_cost, total_selling_price, total_vat, total_gross_price, created_by
  ) VALUES (
    v_new_id, v_scope.id, v_src.workspace_id, COALESCE(v_src.owner_id, v_uid), v_src.project_id, v_src.tender_id, v_new_rev_no,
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
    unit_price, material_cost, labor_cost, equipment_cost, subcontractor_cost,
    is_group, is_included_elsewhere, section, level,
    sort_order, excel_row_index, cell_styles
  )
  SELECT
    m.new_id, pm.new_id, b.project_id, b.tender_id, v_uid, v_new_id,
    COALESCE(b.lineage_id, b.id), b.id, b.item_no, b.description_ar, b.description_en,
    b.unit, b.quantity, b.unit_price, b.material_cost, b.labor_cost, b.equipment_cost, b.subcontractor_cost,
    b.is_group, b.is_included_elsewhere, b.section, b.level,
    b.sort_order, b.excel_row_index, b.cell_styles
  FROM public.boq_items b
  JOIN _tmp_addendum_map m ON m.old_id = b.id
  LEFT JOIN _tmp_addendum_map pm ON pm.old_id = b.parent_id;

  SELECT COALESCE(MAX(sort_order), 0) INTO v_next_sort
  FROM public.boq_items
  WHERE boq_revision_id = v_new_id;

  -- Apply approved addendum decisions strictly inside the new draft (never mutates parent)
  IF jsonb_typeof(p_decisions) = 'array' THEN
    FOR v_dec IN SELECT * FROM jsonb_array_elements(p_decisions) LOOP
      v_item_code := btrim(COALESCE(v_dec->>'itemCode', ''));
      v_action := COALESCE(v_dec->>'action', '');
      v_new_qty := NULLIF(v_dec->>'quantity', '')::numeric;
      v_new_rate := NULLIF(v_dec->>'unitPrice', '')::numeric;
      v_new_desc_ar := NULLIF(btrim(COALESCE(v_dec->>'descriptionAr', '')), '');
      v_new_desc_en := NULLIF(btrim(COALESCE(v_dec->>'descriptionEn', '')), '');
      v_new_unit := NULLIF(btrim(COALESCE(v_dec->>'unit', '')), '');
      v_new_section := NULLIF(btrim(COALESCE(v_dec->>'section', '')), '');
      v_source_item_id := NULLIF(btrim(COALESCE(v_dec->>'sourceItemId', '')), '')::uuid;

      IF v_action = 'accept_new' AND (v_source_item_id IS NOT NULL OR v_item_code <> '') THEN
        IF v_source_item_id IS NOT NULL THEN
          SELECT COUNT(*) INTO v_match_count
          FROM public.boq_items
          WHERE boq_revision_id = v_new_id
            AND source_item_id = v_source_item_id;
          IF v_match_count > 1 THEN
            RAISE EXCEPTION 'AMBIGUOUS_ITEM_CODE: source_item_id % matched % rows in revision %',
              v_source_item_id, v_match_count, v_new_id;
          END IF;

          UPDATE public.boq_items
          SET quantity = COALESCE(v_new_qty, quantity),
              unit_price = COALESCE(v_new_rate, unit_price),
              description_ar = COALESCE(v_new_desc_ar, description_ar),
              description_en = COALESCE(v_new_desc_en, description_en),
              unit = COALESCE(v_new_unit, unit),
              section = COALESCE(v_new_section, section)
          WHERE boq_revision_id = v_new_id
            AND source_item_id = v_source_item_id;
        ELSE
          SELECT COUNT(*) INTO v_match_count
          FROM public.boq_items
          WHERE boq_revision_id = v_new_id
            AND item_no = v_item_code
            AND (v_new_section IS NULL OR COALESCE(section, '') = v_new_section);
          IF v_match_count > 1 THEN
            RAISE EXCEPTION 'AMBIGUOUS_ITEM_CODE: item_no % matched % rows in revision % (supply sourceItemId or section)',
              v_item_code, v_match_count, v_new_id;
          END IF;

          UPDATE public.boq_items
          SET quantity = COALESCE(v_new_qty, quantity),
              unit_price = COALESCE(v_new_rate, unit_price),
              description_ar = COALESCE(v_new_desc_ar, description_ar),
              description_en = COALESCE(v_new_desc_en, description_en),
              unit = COALESCE(v_new_unit, unit),
              section = COALESCE(v_new_section, section)
          WHERE boq_revision_id = v_new_id
            AND item_no = v_item_code
            AND (v_new_section IS NULL OR COALESCE(section, '') = v_new_section);
        END IF;
        v_applied_count := v_applied_count + 1;
      ELSIF v_action = 'exclude_deleted' AND (v_source_item_id IS NOT NULL OR v_item_code <> '') THEN
        IF v_source_item_id IS NOT NULL THEN
          SELECT COUNT(*) INTO v_match_count
          FROM public.boq_items
          WHERE boq_revision_id = v_new_id
            AND source_item_id = v_source_item_id;
          IF v_match_count > 1 THEN
            RAISE EXCEPTION 'AMBIGUOUS_ITEM_CODE: source_item_id % matched % rows in revision %',
              v_source_item_id, v_match_count, v_new_id;
          END IF;

          DELETE FROM public.boq_items
          WHERE boq_revision_id = v_new_id
            AND source_item_id = v_source_item_id;
        ELSE
          SELECT COUNT(*) INTO v_match_count
          FROM public.boq_items
          WHERE boq_revision_id = v_new_id
            AND item_no = v_item_code
            AND (v_new_section IS NULL OR COALESCE(section, '') = v_new_section);
          IF v_match_count > 1 THEN
            RAISE EXCEPTION 'AMBIGUOUS_ITEM_CODE: item_no % matched % rows in revision % (supply sourceItemId or section)',
              v_item_code, v_match_count, v_new_id;
          END IF;

          DELETE FROM public.boq_items
          WHERE boq_revision_id = v_new_id
            AND item_no = v_item_code
            AND (v_new_section IS NULL OR COALESCE(section, '') = v_new_section);
        END IF;
        v_applied_count := v_applied_count + 1;
      ELSIF v_action = 'add' AND v_item_code <> '' THEN
        v_next_sort := v_next_sort + 1;
        INSERT INTO public.boq_items (
          id, parent_id, project_id, tender_id, user_id, boq_revision_id, lineage_id, source_item_id,
          item_no, description_ar, description_en, unit, quantity,
          unit_price, material_cost, labor_cost, equipment_cost, section, level,
          sort_order, excel_row_index, cell_styles
        ) VALUES (
          gen_random_uuid(),
          NULL,
          v_src.project_id,
          v_src.tender_id,
          v_uid,
          v_new_id,
          gen_random_uuid(),
          NULL,
          v_item_code,
          COALESCE(v_new_desc_ar, v_item_code),
          v_new_desc_en,
          v_new_unit,
          COALESCE(v_new_qty, 0),
          v_new_rate,
          0,
          0,
          0,
          v_new_section,
          0,
          COALESCE(NULLIF(v_dec->>'sortOrder', '')::integer, v_next_sort),
          NULLIF(v_dec->>'excelRowIndex', '')::integer,
          NULL
        );
        v_added_count := v_added_count + 1;
        v_applied_count := v_applied_count + 1;
      END IF;
    END LOOP;
  END IF;

  -- Recompute authoritative revision totals and content_hash from the updated draft boq_items
  SELECT
    COALESCE(ROUND(SUM(
      CASE
        WHEN COALESCE(is_group, false) OR COALESCE(is_included_elsewhere, false) THEN 0
        ELSE ROUND(
          COALESCE(quantity, 0) * (
            COALESCE(material_cost, 0) + COALESCE(labor_cost, 0) + COALESCE(equipment_cost, 0) + COALESCE(subcontractor_cost, 0)
          ),
          2
        )
      END
    ), 2), 0),
    COALESCE(ROUND(SUM(
      CASE
        WHEN COALESCE(is_group, false) OR COALESCE(is_included_elsewhere, false) OR unit_price IS NULL THEN 0
        ELSE ROUND(COALESCE(quantity, 0) * unit_price, 2)
      END
    ), 2), 0),
    md5(COALESCE(string_agg(
      concat_ws('|',
        COALESCE(item_no, ''),
        COALESCE(section, ''),
        COALESCE(description_ar, ''),
        COALESCE(description_en, ''),
        COALESCE(unit, ''),
        COALESCE(quantity::text, ''),
        COALESCE(unit_price::text, ''),
        COALESCE(material_cost::text, ''),
        COALESCE(labor_cost::text, ''),
        COALESCE(equipment_cost::text, ''),
        COALESCE(subcontractor_cost::text, '')
      ),
      E'\n'
      ORDER BY COALESCE(sort_order, 0), COALESCE(item_no, ''), id
    ), ''))
  INTO v_total_direct, v_total_selling, v_new_content_hash
  FROM public.boq_items
  WHERE boq_revision_id = v_new_id;

  v_total_vat := ROUND(v_total_selling * (COALESCE(v_src.vat_rate, 15) / 100.0), 2);
  v_total_gross := ROUND(v_total_selling + v_total_vat, 2);

  UPDATE public.boq_revisions
  SET total_direct_cost = v_total_direct,
      total_selling_price = v_total_selling,
      total_vat = v_total_vat,
      total_gross_price = v_total_gross,
      content_hash = v_new_content_hash,
      updated_at = now()
  WHERE id = v_new_id;

  UPDATE public.boq_revision_scopes
  SET next_rev_no = v_new_rev_no + 1, updated_at = now()
  WHERE id = v_scope.id;

  INSERT INTO public.boq_revision_events (
    revision_id, workspace_id, actor_id, event_type, reason, before_json, after_json
  ) VALUES (
    v_new_id,
    v_src.workspace_id,
    v_uid,
    'import_finalized',
    COALESCE(p_reason, 'اعتماد ملحق المالك'),
    jsonb_build_object(
      'sourceRevisionId', v_src.id,
      'ownerRef', p_owner_ref,
      'sourceContentHash', v_src.content_hash,
      'expectedSourceHash', p_expected_source_hash
    ),
    jsonb_build_object(
      'appliedDecisions', v_applied_count,
      'addedItems', v_added_count,
      'newContentHash', v_new_content_hash,
      'totalDirectCost', v_total_direct,
      'totalSellingPrice', v_total_selling,
      'totalVat', v_total_vat,
      'totalGrossPrice', v_total_gross
    )
  );

  v_existing_receipt := jsonb_build_object(
    'revisionId', v_new_id,
    'revNo', v_new_rev_no,
    'appliedDecisions', v_applied_count,
    'addedItems', v_added_count,
    'sourceContentHash', v_src.content_hash,
    'newContentHash', v_new_content_hash,
    'totalDirectCost', v_total_direct,
    'totalSellingPrice', v_total_selling,
    'totalVat', v_total_vat,
    'totalGrossPrice', v_total_gross
  );

  INSERT INTO public.boq_revision_receipts (scope_id, operation_id, request_hash, result_json, created_by)
  VALUES (v_scope.id, v_op_id, v_req_hash, v_existing_receipt, v_uid);

  RETURN v_existing_receipt;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_boq_addendum(uuid, text, text, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_boq_addendum(uuid, text, text, jsonb, text, text) TO authenticated;

-- Update RLS policies on BOQ revision tables so project-scoped workspace collaborators
-- can read/write alongside legacy owner_id rows without multi-user workspace lockout.

-- 1. public.boq_revision_scopes
DROP POLICY IF EXISTS boq_rev_scopes_owner ON public.boq_revision_scopes;
DROP POLICY IF EXISTS boq_rev_scopes_select_scoped ON public.boq_revision_scopes;
DROP POLICY IF EXISTS boq_rev_scopes_insert_scoped ON public.boq_revision_scopes;
DROP POLICY IF EXISTS boq_rev_scopes_update_scoped ON public.boq_revision_scopes;
DROP POLICY IF EXISTS boq_rev_scopes_delete_scoped ON public.boq_revision_scopes;

CREATE POLICY boq_rev_scopes_select_scoped ON public.boq_revision_scopes
  FOR SELECT TO authenticated
  USING (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, false))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

CREATE POLICY boq_rev_scopes_insert_scoped ON public.boq_revision_scopes
  FOR INSERT TO authenticated
  WITH CHECK (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

CREATE POLICY boq_rev_scopes_update_scoped ON public.boq_revision_scopes
  FOR UPDATE TO authenticated
  USING (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  )
  WITH CHECK (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

CREATE POLICY boq_rev_scopes_delete_scoped ON public.boq_revision_scopes
  FOR DELETE TO authenticated
  USING (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

-- 2. public.boq_revisions
DROP POLICY IF EXISTS boq_revs_owner ON public.boq_revisions;
DROP POLICY IF EXISTS boq_revs_select_scoped ON public.boq_revisions;
DROP POLICY IF EXISTS boq_revs_insert_scoped ON public.boq_revisions;
DROP POLICY IF EXISTS boq_revs_update_scoped ON public.boq_revisions;
DROP POLICY IF EXISTS boq_revs_delete_scoped ON public.boq_revisions;

CREATE POLICY boq_revs_select_scoped ON public.boq_revisions
  FOR SELECT TO authenticated
  USING (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, false))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

CREATE POLICY boq_revs_insert_scoped ON public.boq_revisions
  FOR INSERT TO authenticated
  WITH CHECK (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

CREATE POLICY boq_revs_update_scoped ON public.boq_revisions
  FOR UPDATE TO authenticated
  USING (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  )
  WITH CHECK (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

CREATE POLICY boq_revs_delete_scoped ON public.boq_revisions
  FOR DELETE TO authenticated
  USING (
    (project_id IS NOT NULL AND public.can_access_project(auth.uid(), project_id, true))
    OR (project_id IS NULL AND owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
  );

-- 3. public.boq_revision_comparisons
DROP POLICY IF EXISTS boq_rev_cmp_owner ON public.boq_revision_comparisons;
DROP POLICY IF EXISTS boq_rev_cmp_select_scoped ON public.boq_revision_comparisons;
DROP POLICY IF EXISTS boq_rev_cmp_insert_scoped ON public.boq_revision_comparisons;
DROP POLICY IF EXISTS boq_rev_cmp_update_scoped ON public.boq_revision_comparisons;
DROP POLICY IF EXISTS boq_rev_cmp_delete_scoped ON public.boq_revision_comparisons;

CREATE POLICY boq_rev_cmp_select_scoped ON public.boq_revision_comparisons
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, false))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_cmp_insert_scoped ON public.boq_revision_comparisons
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_cmp_update_scoped ON public.boq_revision_comparisons
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_cmp_delete_scoped ON public.boq_revision_comparisons
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

-- 4. public.boq_revision_events
DROP POLICY IF EXISTS boq_rev_events_owner ON public.boq_revision_events;
DROP POLICY IF EXISTS boq_rev_events_insert ON public.boq_revision_events;
DROP POLICY IF EXISTS boq_rev_events_select_scoped ON public.boq_revision_events;
DROP POLICY IF EXISTS boq_rev_events_insert_scoped ON public.boq_revision_events;

CREATE POLICY boq_rev_events_select_scoped ON public.boq_revision_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revisions r
      WHERE r.id = revision_id
        AND (
          (r.project_id IS NOT NULL AND public.can_access_project(auth.uid(), r.project_id, false))
          OR (r.project_id IS NULL AND r.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_events_insert_scoped ON public.boq_revision_events
  FOR INSERT TO authenticated
  WITH CHECK (
    actor_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.boq_revisions r
      WHERE r.id = revision_id
        AND (
          (r.project_id IS NOT NULL AND public.can_access_project(auth.uid(), r.project_id, true))
          OR (r.project_id IS NULL AND r.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

-- 5. public.boq_revision_receipts
DROP POLICY IF EXISTS boq_rev_receipts_owner ON public.boq_revision_receipts;
DROP POLICY IF EXISTS boq_rev_receipts_select_scoped ON public.boq_revision_receipts;
DROP POLICY IF EXISTS boq_rev_receipts_insert_scoped ON public.boq_revision_receipts;
DROP POLICY IF EXISTS boq_rev_receipts_update_scoped ON public.boq_revision_receipts;
DROP POLICY IF EXISTS boq_rev_receipts_delete_scoped ON public.boq_revision_receipts;

CREATE POLICY boq_rev_receipts_select_scoped ON public.boq_revision_receipts
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, false))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_receipts_insert_scoped ON public.boq_revision_receipts
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_receipts_update_scoped ON public.boq_revision_receipts
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY boq_rev_receipts_delete_scoped ON public.boq_revision_receipts
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id
        AND (
          (s.project_id IS NOT NULL AND public.can_access_project(auth.uid(), s.project_id, true))
          OR (s.project_id IS NULL AND s.owner_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );
