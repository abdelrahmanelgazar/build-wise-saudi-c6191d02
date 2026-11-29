-- ============================================================================
-- Migration 000014: Staged Quote Document Cleanup & Legacy Migration Audit
-- Implements TENDER_PRICING_MVP_EXECUTION_PLAN_V1.md (§3 line 25 & §3 line 27)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cleanup_orphaned_quote_documents(
  p_project_id uuid,
  p_older_than_hours integer DEFAULT 24
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cutoff timestamptz := now() - make_interval(hours => GREATEST(1, COALESCE(p_older_than_hours, 24)));
  v_orphaned_keys text[] := '{}'::text[];
  v_marked_count integer := 0;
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

  WITH expired AS (
    UPDATE public.supplier_quote_documents d
    SET upload_status = 'orphaned'
    WHERE d.project_id = p_project_id
      AND d.upload_status = 'staged'
      AND d.created_at < v_cutoff
      AND (
        d.quote_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM public.supplier_quotes q
          WHERE q.id = d.quote_id
        )
      )
    RETURNING d.id, d.object_key
  )
  SELECT
    COALESCE(array_agg(object_key), '{}'::text[]),
    count(*)::integer
  INTO v_orphaned_keys, v_marked_count
  FROM expired;

  IF v_marked_count > 0 THEN
    INSERT INTO public.supplier_quotation_audit_events (
      project_id, entity_type, entity_id, action, actor_id, metadata
    ) VALUES (
      p_project_id,
      'quote_document',
      p_project_id,
      'deleted',
      v_uid,
      jsonb_build_object(
        'marked_orphaned_count', v_marked_count,
        'older_than_hours', p_older_than_hours
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'marked_orphaned_count', v_marked_count,
    'orphaned_object_keys', to_jsonb(v_orphaned_keys)
  );
END;
$$;
