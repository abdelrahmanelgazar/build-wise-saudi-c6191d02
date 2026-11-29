-- ============================================================================
-- Migration 000012: Supplier Quote Documents, Audit Trail & Pricing Contract
-- Implements docs/design/supplier-quotation-data-model.svg & Plan §8-§10
-- ============================================================================

-- 1. Unique revision number per quote series within a project (§8 line 94)
CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_quotes_series_version
  ON public.supplier_quotes (project_id, COALESCE(quote_no, id::text), version_no);

-- 2. Private Multi-Document Registry per Quote Revision (§8 line 95 & §9 line 109)
CREATE TABLE IF NOT EXISTS public.supplier_quote_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  quote_id uuid REFERENCES public.supplier_quotes(id) ON DELETE CASCADE,
  object_key text NOT NULL,
  original_file_name text NOT NULL,
  mime_type text,
  file_size_bytes bigint NOT NULL DEFAULT 0,
  file_sha256 text NOT NULL,
  file_role text NOT NULL DEFAULT 'primary_quote' CHECK (file_role IN (
    'primary_quote',
    'stamped_pdf',
    'boq_breakdown_xlsx',
    'supporting_evidence',
    'legacy_migrated'
  )),
  upload_status text NOT NULL DEFAULT 'staged' CHECK (upload_status IN (
    'staged',
    'committed',
    'missing_original',
    'orphaned'
  )),
  uploaded_by uuid REFERENCES auth.users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_supplier_quote_docs_lookup
  ON public.supplier_quote_documents (workspace_id, quote_id, file_sha256);

ALTER TABLE public.supplier_quote_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "supplier_quote_documents_owner_all" ON public.supplier_quote_documents;
CREATE POLICY "supplier_quote_documents_owner_all"
  ON public.supplier_quote_documents
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = supplier_quote_documents.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = supplier_quote_documents.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 3. Immutable Supplier Quotation Audit Trail (§8 line 98)
-- Actor derived exclusively from auth.uid(); no direct UPDATE or DELETE permitted.
CREATE TABLE IF NOT EXISTS public.supplier_quotation_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN (
    'quote_revision',
    'quote_document',
    'quote_item',
    'triage_line',
    'resource_rate'
  )),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN (
    'created',
    'issued',
    'approved',
    'archived',
    'attached_document',
    'extracted_line',
    'deleted'
  )),
  actor_id uuid NOT NULL DEFAULT auth.uid(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.supplier_quotation_audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sq_audit_events_select" ON public.supplier_quotation_audit_events;
CREATE POLICY "sq_audit_events_select"
  ON public.supplier_quotation_audit_events
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = supplier_quotation_audit_events.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "sq_audit_events_insert" ON public.supplier_quotation_audit_events;
CREATE POLICY "sq_audit_events_insert"
  ON public.supplier_quotation_audit_events
  FOR INSERT
  WITH CHECK (
    actor_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = supplier_quotation_audit_events.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 4. Rich quote-item & resource evidence columns (Data Model SVG & §8-§9)
ALTER TABLE public.supplier_quote_items
  ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES public.supplier_quote_documents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resource_type public.resource_type NOT NULL DEFAULT 'material',
  ADD COLUMN IF NOT EXISTS tax_basis text NOT NULL DEFAULT 'unknown'
    CHECK (tax_basis IN ('included', 'excluded', 'unknown')),
  ADD COLUMN IF NOT EXISTS delivery_condition text,
  ADD COLUMN IF NOT EXISTS measurement_basis text,
  ADD COLUMN IF NOT EXISTS is_lump_sum boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS source_page integer,
  ADD COLUMN IF NOT EXISTS source_cell_ref text;

ALTER TABLE public.price_analysis_items
  ADD COLUMN IF NOT EXISTS quote_document_id uuid REFERENCES public.supplier_quote_documents(id) ON DELETE SET NULL;

-- 5. Update atomic quote + document + triage save RPC (idempotent & audited)
CREATE OR REPLACE FUNCTION public.save_quote_with_triage_atomic(
  p_project_id uuid,
  p_idempotency_key text,
  p_quote jsonb,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_triage_lines jsonb DEFAULT '[]'::jsonb,
  p_document jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing_id uuid;
  v_quote_id uuid;
  v_doc_id uuid;
  v_saved_items integer := 0;
  v_item jsonb;
  v_triage jsonb;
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

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT id INTO v_existing_id
    FROM public.supplier_quotes
    WHERE project_id = p_project_id
      AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      SELECT count(*)::integer INTO v_saved_items
      FROM public.supplier_quote_items
      WHERE quote_id = v_existing_id;
      RETURN jsonb_build_object(
        'quote_id', v_existing_id,
        'saved_items_count', v_saved_items,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  v_quote_id := COALESCE(NULLIF(p_quote->>'id', '')::uuid, gen_random_uuid());

  INSERT INTO public.supplier_quotes (
    id, workspace_id, project_id, supplier_name, quote_no, city,
    quote_date, validity_date, status, vat_included, transport_included,
    delivery_terms, created_by, version_no, idempotency_key, source_sha256, triage_summary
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
    COALESCE(p_quote->'triage_summary', '{}'::jsonb)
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
    INSERT INTO public.supplier_quote_items (
      quote_id, document_id, resource_id, resource_type, specification, pricing_unit,
      pack_size, pack_price, unit_price, waste_pct, scope_tag, min_order_charge,
      tax_basis, delivery_condition, measurement_basis, is_lump_sum, source_page, source_cell_ref
    ) VALUES (
      v_quote_id,
      v_doc_id,
      NULLIF(v_item->>'resource_id', '')::uuid,
      COALESCE(NULLIF(v_item->>'resource_type', ''), 'material')::public.resource_type,
      COALESCE(NULLIF(trim(v_item->>'specification'), ''), 'بند عرض مورد'),
      COALESCE(NULLIF(trim(v_item->>'pricing_unit'), ''), 'وحدة'),
      GREATEST(0.0001, COALESCE((v_item->>'pack_size')::numeric, 1)),
      COALESCE((v_item->>'pack_price')::numeric, 0),
      COALESCE((v_item->>'unit_price')::numeric, 0),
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
      COALESCE(NULLIF(v_triage->>'reviewer_decision', ''), 'approved'),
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
      'saved_items_count', v_saved_items,
      'idempotency_key', NULLIF(trim(p_idempotency_key), '')
    )
  );

  RETURN jsonb_build_object(
    'quote_id', v_quote_id,
    'document_id', v_doc_id,
    'saved_items_count', v_saved_items,
    'idempotent_replay', false
  );
END;
$$;
