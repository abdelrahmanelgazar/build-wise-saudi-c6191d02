-- ============================================================================
-- Migration 000011: Quote Scan Triage, Technical Translation & BOQ Matching
-- Implements QUOTE_SCAN_TRANSLATION_AND_BOQ_MATCHING_PLAN.md (§3, §4, §5, §6)
-- ============================================================================

-- 1. Idempotency & source provenance columns on supplier_quotes
ALTER TABLE public.supplier_quotes
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS source_sha256 text,
  ADD COLUMN IF NOT EXISTS triage_summary jsonb DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_quotes_project_idempotency
  ON public.supplier_quotes (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 2. Quote Scan Triage Lines (redacted original text + bucket + reviewer decision)
CREATE TABLE IF NOT EXISTS public.quote_scan_triage_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  quote_id uuid REFERENCES public.supplier_quotes(id) ON DELETE CASCADE,
  file_sha256 text NOT NULL,
  file_version integer NOT NULL DEFAULT 1,
  page_number integer,
  row_number integer,
  cell_ref text,
  redacted_original_text text NOT NULL,
  is_bank_redacted boolean NOT NULL DEFAULT false,
  bucket text NOT NULL CHECK (bucket IN (
    'suggested_item',
    'quote_header',
    'terms_and_charges',
    'summary_or_excluded',
    'needs_review'
  )),
  bucket_reason text,
  reviewer_decision text NOT NULL DEFAULT 'pending' CHECK (reviewer_decision IN (
    'pending',
    'approved',
    'merged',
    'corrected',
    'moved',
    'excluded'
  )),
  reviewed_by uuid REFERENCES auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.quote_scan_triage_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "quote_scan_triage_lines_owner_all" ON public.quote_scan_triage_lines;
CREATE POLICY "quote_scan_triage_lines_owner_all"
  ON public.quote_scan_triage_lines
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = quote_scan_triage_lines.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = quote_scan_triage_lines.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 3. Technical & Commercial Translations (with glossary version & numeric lock verification)
CREATE TABLE IF NOT EXISTS public.quote_line_translations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  quote_id uuid REFERENCES public.supplier_quotes(id) ON DELETE CASCADE,
  triage_line_id uuid REFERENCES public.quote_scan_triage_lines(id) ON DELETE CASCADE,
  source_lang text NOT NULL CHECK (source_lang IN ('ar', 'en')),
  target_lang text NOT NULL CHECK (target_lang IN ('ar', 'en')),
  source_text text NOT NULL,
  translated_text text NOT NULL,
  glossary_version text NOT NULL DEFAULT 'glossary-v1.0',
  verification_status text NOT NULL DEFAULT 'verified' CHECK (verification_status IN (
    'verified',
    'numeric_mismatch',
    'needs_review',
    'failed_fallback'
  )),
  reviewed_by uuid REFERENCES auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.quote_line_translations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "quote_line_translations_owner_all" ON public.quote_line_translations;
CREATE POLICY "quote_line_translations_owner_all"
  ON public.quote_line_translations
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = quote_line_translations.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = quote_line_translations.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 4. BOQ Engineering Matching Decisions & Recalled Analysis Provenance
CREATE TABLE IF NOT EXISTS public.boq_matching_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  boq_item_id uuid NOT NULL REFERENCES public.boq_items(id) ON DELETE CASCADE,
  boq_excel_version_id uuid,
  selected_template_code text,
  selected_template_version integer,
  candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
  match_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  conflict_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  decision_status text NOT NULL DEFAULT 'needs_review' CHECK (decision_status IN (
    'auto_recalled',
    'manual_selected',
    'needs_review',
    'library_gap',
    'preserved_manual'
  )),
  applied_by uuid REFERENCES auth.users(id),
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.boq_matching_decisions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "boq_matching_decisions_owner_all" ON public.boq_matching_decisions;
CREATE POLICY "boq_matching_decisions_owner_all"
  ON public.boq_matching_decisions
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_matching_decisions.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = boq_matching_decisions.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 5. Atomic Idempotent Quote + Approved Triage Items Save RPC
CREATE OR REPLACE FUNCTION public.save_quote_with_triage_atomic(
  p_project_id uuid,
  p_idempotency_key text,
  p_quote jsonb,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_triage_lines jsonb DEFAULT '[]'::jsonb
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

  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb))
  LOOP
    INSERT INTO public.supplier_quote_items (
      quote_id, resource_id, specification, pricing_unit,
      pack_size, pack_price, unit_price, waste_pct,
      scope_tag, min_order_charge
    ) VALUES (
      v_quote_id,
      NULLIF(v_item->>'resource_id', '')::uuid,
      COALESCE(NULLIF(trim(v_item->>'specification'), ''), 'بند عرض مورد'),
      COALESCE(NULLIF(trim(v_item->>'pricing_unit'), ''), 'وحدة'),
      GREATEST(0.0001, COALESCE((v_item->>'pack_size')::numeric, 1)),
      COALESCE((v_item->>'pack_price')::numeric, 0),
      COALESCE((v_item->>'unit_price')::numeric, 0),
      COALESCE((v_item->>'waste_pct')::numeric, 0),
      COALESCE(NULLIF(v_item->>'scope_tag', ''), 'material_only')::public.assembly_scope_tag,
      COALESCE((v_item->>'min_order_charge')::numeric, 0)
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

  RETURN jsonb_build_object(
    'quote_id', v_quote_id,
    'saved_items_count', v_saved_items,
    'idempotent_replay', false
  );
END;
$$;
