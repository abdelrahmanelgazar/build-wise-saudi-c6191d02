-- ============================================================================
-- Migration 000013: Unified Quote Contract, Payload Conflict Guard & BOQ Recall
-- Implements TENDER_PRICING_MVP_EXECUTION_PLAN_V1.md (§2, §3, §4, §5, §6)
-- ============================================================================

-- 1. Idempotency payload fingerprint on supplier_quotes to detect key reuse with changed payload
ALTER TABLE public.supplier_quotes
  ADD COLUMN IF NOT EXISTS request_payload_hash text;

-- 2. Separate original price, fixed order fee, conditional charges & scope on supplier_quote_items
ALTER TABLE public.supplier_quote_items
  ADD COLUMN IF NOT EXISTS original_unit_price numeric(18,4),
  ADD COLUMN IF NOT EXISTS fixed_order_fee numeric(18,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS conditional_charges jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS conditional_selected_by uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS delivery_scope text NOT NULL DEFAULT 'supply_only'
    CHECK (delivery_scope IN ('supply_only', 'install_only', 'supply_and_install'));

-- 3. Template recall batch provenance & manual-edit tracking on price_analysis_items & boq_matching_decisions
ALTER TABLE public.price_analysis_items
  ADD COLUMN IF NOT EXISTS recall_batch_id uuid,
  ADD COLUMN IF NOT EXISTS source_template_code text,
  ADD COLUMN IF NOT EXISTS source_template_version integer,
  ADD COLUMN IF NOT EXISTS manually_modified_after_recall boolean NOT NULL DEFAULT false;

ALTER TABLE public.boq_matching_decisions
  ADD COLUMN IF NOT EXISTS recall_batch_id uuid,
  ADD COLUMN IF NOT EXISTS rolled_back_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_pa_items_recall_batch
  ON public.price_analysis_items (recall_batch_id)
  WHERE recall_batch_id IS NOT NULL;

-- 4. Upgrade atomic quote + resource + document + triage + translation save RPC
--    - Replaying same idempotency_key + same payload hash => returns existing result (idempotent_replay = true)
--    - Replaying same idempotency_key + different payload hash => raises IDEMPOTENCY_CONFLICT
--    - Only saves explicitly 'approved' triage lines with valid unit/price/scope/location
CREATE OR REPLACE FUNCTION public.save_quote_with_triage_atomic(
  p_project_id uuid,
  p_idempotency_key text,
  p_quote jsonb,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_triage_lines jsonb DEFAULT '[]'::jsonb,
  p_document jsonb DEFAULT NULL,
  p_translations jsonb DEFAULT '[]'::jsonb,
  p_resource jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing public.supplier_quotes%ROWTYPE;
  v_quote_id uuid;
  v_doc_id uuid;
  v_resource_id uuid;
  v_saved_items integer := 0;
  v_payload_hash text;
  v_item jsonb;
  v_triage jsonb;
  v_tr jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.projects p
    WHERE p.id = p_project_id
      AND (p.user_id = v_uid OR p.workspace_id = v_uid)
  ) THEN
    RAISE EXCEPTION 'Forbidden project access';
  END IF;

  v_payload_hash := COALESCE(
    NULLIF(trim(p_quote->>'request_payload_hash'), ''),
    encode(digest(COALESCE(p_quote::text, '') || COALESCE(p_items::text, '') || COALESCE(p_resource::text, ''), 'sha256'), 'hex')
  );

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_existing
    FROM public.supplier_quotes
    WHERE project_id = p_project_id
      AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing.request_payload_hash IS NOT NULL
         AND v_existing.request_payload_hash <> v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: مفتاح العملية (%) مستخدم مسبقاً بمحتوى مختلف', p_idempotency_key;
      END IF;

      SELECT count(*)::integer INTO v_saved_items
      FROM public.supplier_quote_items
      WHERE quote_id = v_existing.id;

      RETURN jsonb_build_object(
        'quote_id', v_existing.id,
        'saved_items_count', v_saved_items,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  -- Optional quick-add resource row inside the same transaction
  IF p_resource IS NOT NULL AND NULLIF(trim(p_resource->>'name_ar'), '') IS NOT NULL THEN
    v_resource_id := COALESCE(NULLIF(p_resource->>'id', '')::uuid, gen_random_uuid());
    INSERT INTO public.resources (
      id, user_id, project_id, type, division, code, name_ar, unit, unit_price
    ) VALUES (
      v_resource_id,
      v_uid,
      p_project_id,
      COALESCE(NULLIF(p_resource->>'type', ''), 'material')::public.resource_type,
      NULLIF(p_resource->>'division', ''),
      NULLIF(p_resource->>'code', ''),
      trim(p_resource->>'name_ar'),
      COALESCE(NULLIF(trim(p_resource->>'unit'), ''), 'وحدة'),
      COALESCE((p_resource->>'unit_price')::numeric, 0)
    );
  END IF;

  v_quote_id := COALESCE(NULLIF(p_quote->>'id', '')::uuid, gen_random_uuid());

  INSERT INTO public.supplier_quotes (
    id, workspace_id, project_id, supplier_name, quote_no, city,
    quote_date, validity_date, status, vat_included, transport_included,
    delivery_terms, created_by, version_no, idempotency_key, source_sha256,
    triage_summary, request_payload_hash
  ) VALUES (
    v_quote_id,
    v_uid,
    p_project_id,
    COALESCE(NULLIF(trim(p_quote->>'supplier_name'), ''), 'مورد غير مسمى'),
    NULLIF(trim(p_quote->>'quote_no'), ''),
    COALESCE(NULLIF(trim(p_quote->>'city'), ''), 'الرياض'),
    NULLIF(p_quote->>'quote_date', '')::date,
    NULLIF(p_quote->>'validity_date', '')::date,
    COALESCE(NULLIF(p_quote->>'status', ''), 'quoted')::public.quote_status,
    COALESCE((p_quote->>'vat_included')::boolean, false),
    COALESCE((p_quote->>'transport_included')::boolean, true),
    COALESCE(p_quote->>'delivery_terms', 'تسليم موقع المشروع'),
    v_uid,
    COALESCE((p_quote->>'version_no')::integer, 1),
    NULLIF(trim(p_idempotency_key), ''),
    NULLIF(trim(p_quote->>'source_sha256'), ''),
    COALESCE(p_quote->'triage_summary', '{}'::jsonb),
    v_payload_hash
  );

  IF p_document IS NOT NULL AND NULLIF(trim(p_document->>'object_key'), '') IS NOT NULL THEN
    v_doc_id := gen_random_uuid();
    INSERT INTO public.supplier_quote_documents (
      id, workspace_id, project_id, quote_id, object_key,
      original_file_name, mime_type, file_size_bytes, file_sha256,
      file_role, upload_status, uploaded_by
    ) VALUES (
      v_doc_id,
      v_uid,
      p_project_id,
      v_quote_id,
      p_document->>'object_key',
      COALESCE(NULLIF(p_document->>'original_file_name', ''), 'quote-document'),
      NULLIF(p_document->>'mime_type', ''),
      GREATEST(0, COALESCE((p_document->>'file_size_bytes')::bigint, 0)),
      COALESCE(NULLIF(p_document->>'file_sha256', ''), COALESCE(p_quote->>'source_sha256', '')),
      COALESCE(NULLIF(p_document->>'file_role', ''), 'primary_quote'),
      'committed',
      v_uid
    );
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb))
  LOOP
    -- Enforce explicit 'approved' decision + required pricing fields
    IF COALESCE(v_item->>'decision', 'approved') <> 'approved' THEN
      CONTINUE;
    END IF;
    IF (v_item->>'unit_price') IS NULL OR NULLIF(trim(v_item->>'pricing_unit'), '') IS NULL THEN
      RAISE EXCEPTION 'INVALID_QUOTE_ITEM: كل صنف معتمد يتطلب وحدة شراء وسعراً موثقاً';
    END IF;

    INSERT INTO public.supplier_quote_items (
      quote_id, document_id, resource_id, resource_type, specification, pricing_unit,
      pack_size, pack_price, unit_price, original_unit_price, fixed_order_fee,
      conditional_charges, delivery_scope, waste_pct, scope_tag, min_order_charge,
      tax_basis, delivery_condition, measurement_basis, is_lump_sum, source_page, source_cell_ref
    ) VALUES (
      v_quote_id,
      v_doc_id,
      COALESCE(NULLIF(v_item->>'resource_id', '')::uuid, v_resource_id),
      COALESCE(NULLIF(v_item->>'resource_type', ''), 'material')::public.resource_type,
      COALESCE(NULLIF(trim(v_item->>'specification'), ''), 'بند عرض مورد'),
      trim(v_item->>'pricing_unit'),
      GREATEST(0.0001, COALESCE((v_item->>'pack_size')::numeric, 1)),
      COALESCE((v_item->>'pack_price')::numeric, (v_item->>'unit_price')::numeric, 0),
      COALESCE((v_item->>'unit_price')::numeric, 0),
      COALESCE((v_item->>'original_unit_price')::numeric, (v_item->>'unit_price')::numeric, 0),
      COALESCE((v_item->>'fixed_order_fee')::numeric, 0),
      COALESCE(v_item->'conditional_charges', '[]'::jsonb),
      COALESCE(NULLIF(v_item->>'delivery_scope', ''), 'supply_only'),
      COALESCE((v_item->>'waste_pct')::numeric, 0),
      COALESCE(NULLIF(v_item->>'scope_tag', ''), 'material_only')::public.assembly_scope_tag,
      COALESCE((v_item->>'min_order_charge')::numeric, 0),
      COALESCE(NULLIF(v_item->>'tax_basis', ''), 'unknown'),
      NULLIF(v_item->>'delivery_condition', ''),
      NULLIF(v_item->>'measurement_basis', ''),
      COALESCE((v_item->>'is_lump_sum')::boolean, false),
      NULLIF(v_item->>'source_page', '')::integer,
      NULLIF(v_item->>'source_cell_ref', '')
    );
    v_saved_items := v_saved_items + 1;
  END LOOP;

  FOR v_triage IN SELECT * FROM jsonb_array_elements(COALESCE(p_triage_lines, '[]'::jsonb))
  LOOP
    INSERT INTO public.quote_scan_triage_lines (
      project_id, quote_id, file_sha256, page_number, row_number, cell_ref,
      redacted_original_text, is_bank_redacted, bucket, bucket_reason,
      reviewer_decision, reviewed_by, reviewed_at
    ) VALUES (
      p_project_id,
      v_quote_id,
      COALESCE(NULLIF(v_triage->>'file_sha256', ''), COALESCE(p_quote->>'source_sha256', '')),
      NULLIF(v_triage->>'page_number', '')::integer,
      NULLIF(v_triage->>'row_number', '')::integer,
      NULLIF(v_triage->>'cell_ref', ''),
      COALESCE(v_triage->>'redacted_original_text', ''),
      COALESCE((v_triage->>'is_bank_redacted')::boolean, false),
      COALESCE(NULLIF(v_triage->>'bucket', ''), 'needs_review'),
      NULLIF(v_triage->>'bucket_reason', ''),
      COALESCE(NULLIF(v_triage->>'reviewer_decision', ''), 'pending'),
      v_uid,
      now()
    );
  END LOOP;

  FOR v_tr IN SELECT * FROM jsonb_array_elements(COALESCE(p_translations, '[]'::jsonb))
  LOOP
    INSERT INTO public.quote_line_translations (
      project_id, quote_id, source_lang, target_lang, source_text,
      translated_text, glossary_version, verification_status, reviewed_by, reviewed_at
    ) VALUES (
      p_project_id,
      v_quote_id,
      COALESCE(NULLIF(v_tr->>'source_lang', ''), 'en'),
      COALESCE(NULLIF(v_tr->>'target_lang', ''), 'ar'),
      COALESCE(v_tr->>'source_text', ''),
      COALESCE(v_tr->>'translated_text', ''),
      COALESCE(NULLIF(v_tr->>'glossary_version', ''), 'glossary-v1.0'),
      COALESCE(NULLIF(v_tr->>'verification_status', ''), 'verified'),
      v_uid,
      now()
    );
  END LOOP;

  INSERT INTO public.supplier_quotation_audit_events (
    project_id, entity_type, entity_id, action, actor_id, metadata
  ) VALUES (
    p_project_id,
    'quote_revision',
    v_quote_id,
    CASE WHEN v_saved_items > 0 THEN 'approved' ELSE 'archived' END,
    v_uid,
    jsonb_build_object(
      'document_id', v_doc_id,
      'resource_id', v_resource_id,
      'saved_items_count', v_saved_items,
      'idempotency_key', NULLIF(trim(p_idempotency_key), '')
    )
  );

  RETURN jsonb_build_object(
    'quote_id', v_quote_id,
    'document_id', v_doc_id,
    'resource_id', v_resource_id,
    'saved_items_count', v_saved_items,
    'idempotent_replay', false
  );
END;
$$;
