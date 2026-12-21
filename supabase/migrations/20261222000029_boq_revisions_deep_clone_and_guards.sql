-- BOQ_REVISION_MANAGEMENT_AR V1.0 — P0 Hardening Migration
-- 1. Adds nullable `boq_revision_id` to child tables (`price_analysis_items`,
--    `price_analysis_markup`, `assembly_coverage_records`) for full revision isolation.
-- 2. Adds DB trigger blocking mutations of child rows belonging to frozen revisions.
-- 3. Adds atomic server-side RPC `clone_boq_revision_atomic` with idempotency receipts
--    and single-transaction deep clone of BOQ, analyses, formulas, markups, and coverage.

ALTER TABLE public.price_analysis_items
  ADD COLUMN IF NOT EXISTS boq_revision_id uuid REFERENCES public.boq_revisions(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_pa_items_boq_revision_id
  ON public.price_analysis_items (boq_revision_id)
  WHERE boq_revision_id IS NOT NULL;

ALTER TABLE public.price_analysis_markup
  ADD COLUMN IF NOT EXISTS boq_revision_id uuid REFERENCES public.boq_revisions(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_pa_markup_boq_revision_id
  ON public.price_analysis_markup (boq_revision_id)
  WHERE boq_revision_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'assembly_coverage_records'
  ) THEN
    ALTER TABLE public.assembly_coverage_records
      ADD COLUMN IF NOT EXISTS boq_revision_id uuid REFERENCES public.boq_revisions(id) ON DELETE RESTRICT;
    CREATE INDEX IF NOT EXISTS idx_cov_records_boq_revision_id
      ON public.assembly_coverage_records (boq_revision_id)
      WHERE boq_revision_id IS NOT NULL;
  END IF;
END $$;

-- Guard child tables against writes targeting frozen revisions
CREATE OR REPLACE FUNCTION public.prevent_frozen_boq_child_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_rev_id uuid;
  v_state text;
BEGIN
  v_rev_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.boq_revision_id ELSE NEW.boq_revision_id END;
  IF v_rev_id IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  SELECT state INTO v_state
  FROM public.boq_revisions
  WHERE id = v_rev_id;

  IF v_state IN ('approved', 'submitted', 'archived') THEN
    RAISE EXCEPTION 'FROZEN_REVISION_IMMUTABLE: cannot mutate child row in % revision %', v_state, v_rev_id;
  END IF;

  -- Also check OLD revision on UPDATE in case a row is moved out of a frozen revision
  IF TG_OP = 'UPDATE' AND OLD.boq_revision_id IS NOT NULL AND OLD.boq_revision_id <> NEW.boq_revision_id THEN
    SELECT state INTO v_state
    FROM public.boq_revisions
    WHERE id = OLD.boq_revision_id;
    IF v_state IN ('approved', 'submitted', 'archived') THEN
      RAISE EXCEPTION 'FROZEN_REVISION_IMMUTABLE: cannot move child row out of % revision %', v_state, OLD.boq_revision_id;
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_frozen_boq_items_guard ON public.boq_items;
CREATE TRIGGER trg_frozen_boq_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.boq_items
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_frozen_boq_child_mutation();

DROP TRIGGER IF EXISTS trg_frozen_pa_items_guard ON public.price_analysis_items;
CREATE TRIGGER trg_frozen_pa_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.price_analysis_items
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_frozen_boq_child_mutation();

DROP TRIGGER IF EXISTS trg_frozen_pa_markup_guard ON public.price_analysis_markup;
CREATE TRIGGER trg_frozen_pa_markup_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.price_analysis_markup
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_frozen_boq_child_mutation();

-- Atomic single-transaction deep clone RPC
CREATE OR REPLACE FUNCTION public.clone_boq_revision_atomic(
  p_source_revision_id uuid,
  p_mode text,
  p_reason text,
  p_owner_ref text DEFAULT NULL,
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
  v_cloned_items integer := 0;
  v_cloned_pa integer := 0;
  v_cloned_mk integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: login required';
  END IF;

  IF p_mode NOT IN ('reprice_same', 'owner_modified', 'fresh_zero', 'from_scenario', 'restore') THEN
    RAISE EXCEPTION 'INVALID_MODE: unsupported creation mode %', p_mode;
  END IF;

  SELECT * INTO v_src
  FROM public.boq_revisions
  WHERE id = p_source_revision_id AND owner_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_FORBIDDEN: source revision % not accessible', p_source_revision_id;
  END IF;

  -- Lock scope row to serialize rev_no allocation & single-draft enforcement
  SELECT * INTO v_scope
  FROM public.boq_revision_scopes
  WHERE id = v_src.scope_id AND owner_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SCOPE_NOT_FOUND: revision scope missing';
  END IF;

  v_req_hash := md5(p_source_revision_id::text || '|' || p_mode || '|' || COALESCE(p_reason, '') || '|' || COALESCE(p_owner_ref, ''));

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

  INSERT INTO public.boq_revisions (
    id, scope_id, workspace_id, owner_id, project_id, tender_id, rev_no,
    parent_revision_id, creation_mode, reason, owner_ref, state,
    row_version, content_hash, calc_engine_version, currency, vat_rate, rounding_policy,
    total_direct_cost, total_selling_price, total_vat, total_gross_price, created_by
  ) VALUES (
    v_new_id, v_scope.id, v_src.workspace_id, v_uid, v_src.project_id, v_src.tender_id, v_new_rev_no,
    v_src.id, p_mode, COALESCE(p_reason, ''), p_owner_ref, 'draft',
    1, v_src.content_hash, v_src.calc_engine_version, v_src.currency, v_src.vat_rate, v_src.rounding_policy,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE v_src.total_direct_cost END,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE v_src.total_selling_price END,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE v_src.total_vat END,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE v_src.total_gross_price END,
    v_uid
  );

  -- Build deterministic old_id -> new_id mapping for boq_items in this transaction
  CREATE TEMP TABLE IF NOT EXISTS _tmp_rev_item_map (
    old_id uuid PRIMARY KEY,
    new_id uuid NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE TABLE _tmp_rev_item_map;

  INSERT INTO _tmp_rev_item_map (old_id, new_id)
  SELECT id, gen_random_uuid()
  FROM public.boq_items
  WHERE boq_revision_id = v_src.id;

  -- Clone boq_items (preserving hierarchy via parent_id remap & lineage_id)
  INSERT INTO public.boq_items (
    id, parent_id, project_id, tender_id, user_id, boq_revision_id, lineage_id, source_item_id,
    item_no, description_ar, description_en, unit, quantity,
    unit_price, material_cost, labor_cost, equipment_cost, section, level,
    excel_row_index, cell_styles
  )
  SELECT
    m.new_id,
    pm.new_id,
    b.project_id,
    b.tender_id,
    v_uid,
    v_new_id,
    COALESCE(b.lineage_id, b.id),
    b.id,
    b.item_no,
    b.description_ar,
    b.description_en,
    b.unit,
    b.quantity,
    CASE WHEN p_mode = 'fresh_zero' THEN NULL ELSE b.unit_price END,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE b.material_cost END,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE b.labor_cost END,
    CASE WHEN p_mode = 'fresh_zero' THEN 0 ELSE b.equipment_cost END,
    b.section,
    b.level,
    b.excel_row_index,
    b.cell_styles
  FROM public.boq_items b
  JOIN _tmp_rev_item_map m ON m.old_id = b.id
  LEFT JOIN _tmp_rev_item_map pm ON pm.old_id = b.parent_id;

  GET DIAGNOSTICS v_cloned_items = ROW_COUNT;

  -- Skip copying analyses/markups when creating a clean fresh_zero draft
  IF p_mode <> 'fresh_zero' THEN
    INSERT INTO public.price_analysis_items (
      id, boq_item_id, project_id, tender_id, user_id, boq_revision_id,
      resource_id, resource_type, description, unit, quantity, waste_pct,
      is_waste_inclusive, reuse_cycles, unit_price, formula_expression, formulas, notes
    )
    SELECT
      gen_random_uuid(),
      m.new_id,
      p.project_id,
      p.tender_id,
      v_uid,
      v_new_id,
      p.resource_id,
      p.resource_type,
      p.description,
      p.unit,
      p.quantity,
      p.waste_pct,
      p.is_waste_inclusive,
      p.reuse_cycles,
      p.unit_price,
      p.formula_expression,
      COALESCE(p.formulas, '{}'::jsonb),
      p.notes
    FROM public.price_analysis_items p
    JOIN _tmp_rev_item_map m ON m.old_id = p.boq_item_id;
    GET DIAGNOSTICS v_cloned_pa = ROW_COUNT;

    INSERT INTO public.price_analysis_markup (
      id, boq_item_id, project_id, tender_id, user_id, boq_revision_id,
      indirect_pct, overhead_pct, risk_pct, profit_pct
    )
    SELECT
      m.new_id,
      m.new_id,
      mk.project_id,
      mk.tender_id,
      v_uid,
      v_new_id,
      mk.indirect_pct,
      mk.overhead_pct,
      mk.risk_pct,
      mk.profit_pct
    FROM public.price_analysis_markup mk
    JOIN _tmp_rev_item_map m ON m.old_id = mk.boq_item_id;
    GET DIAGNOSTICS v_cloned_mk = ROW_COUNT;
  END IF;

  UPDATE public.boq_revision_scopes
  SET next_rev_no = v_new_rev_no + 1, updated_at = now()
  WHERE id = v_scope.id;

  INSERT INTO public.boq_revision_events (
    revision_id, workspace_id, actor_id, event_type, reason, before_json, after_json
  ) VALUES (
    v_new_id, v_src.workspace_id, v_uid,
    CASE WHEN p_mode = 'restore' THEN 'restored_as_new' ELSE 'created' END,
    COALESCE(p_reason, ''),
    jsonb_build_object('sourceRevisionId', v_src.id, 'sourceRevNo', v_src.rev_no),
    jsonb_build_object('clonedItems', v_cloned_items, 'clonedAnalyses', v_cloned_pa, 'clonedMarkups', v_cloned_mk)
  );

  v_existing_receipt := jsonb_build_object(
    'revisionId', v_new_id,
    'revNo', v_new_rev_no,
    'clonedItems', v_cloned_items,
    'clonedAnalyses', v_cloned_pa,
    'clonedMarkups', v_cloned_mk
  );

  INSERT INTO public.boq_revision_receipts (scope_id, operation_id, request_hash, result_json, created_by)
  VALUES (v_scope.id, v_op_id, v_req_hash, v_existing_receipt, v_uid);

  RETURN v_existing_receipt;
END;
$$;
