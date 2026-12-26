-- =============================================================================
-- Migration 000034: Legacy Project & Client Linking Verification and Final Lock
-- Target: Taqdiri Production (djvoyybkeolnenrpklie) & Local Development
-- Depends on: 20261225000033_freelance_multi_company_workspace.sql
-- =============================================================================

-- ── 1. Verification RPC: Compare Live Counts & Financial Totals vs Baseline ──
CREATE OR REPLACE FUNCTION public.get_legacy_linking_status(
  p_workspace_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_baseline public.legacy_migration_audit%ROWTYPE;
  v_total_projects integer := 0;
  v_linked_projects integer := 0;
  v_unlinked_projects integer := 0;
  v_orphan_clients integer := 0;
  v_total_estimated numeric(18,2) := 0;
  v_total_budget numeric(18,2) := 0;
  v_total_boq_items integer := 0;
  v_unresolved_issues integer := 0;
BEGIN
  IF v_uid IS NOT NULL AND NOT public.is_active_approved_user(v_uid) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: Active approved membership required.';
  END IF;

  SELECT *
    INTO v_baseline
    FROM public.legacy_migration_audit
   WHERE record_type = 'baseline_summary'
   ORDER BY captured_at DESC
   LIMIT 1;

  IF p_workspace_id IS NOT NULL THEN
    IF v_uid IS NOT NULL AND NOT public.can_create_company_in_workspace(v_uid, p_workspace_id) THEN
      RAISE EXCEPTION 'NOT_AUTHORIZED: Workspace inspection denied.';
    END IF;

    SELECT
      COUNT(*)::integer,
      COUNT(*) FILTER (WHERE company_id IS NOT NULL AND client_id IS NOT NULL AND company_client_link_id IS NOT NULL)::integer,
      COUNT(*) FILTER (WHERE company_id IS NULL OR client_id IS NULL OR company_client_link_id IS NULL)::integer,
      COALESCE(SUM(estimated_value), 0)::numeric(18,2),
      COALESCE(SUM(budget), 0)::numeric(18,2)
    INTO
      v_total_projects,
      v_linked_projects,
      v_unlinked_projects,
      v_total_estimated,
      v_total_budget
    FROM public.projects
    WHERE workspace_id = p_workspace_id;

    SELECT COUNT(*)::integer
      INTO v_total_boq_items
      FROM public.boq_items b
      JOIN public.projects p ON p.id = b.project_id
     WHERE p.workspace_id = p_workspace_id;

    SELECT COUNT(*)::integer
      INTO v_orphan_clients
      FROM public.clients
     WHERE workspace_id IS NULL;

    SELECT COUNT(*)::integer
      INTO v_unresolved_issues
      FROM public.legacy_migration_audit
     WHERE record_type = 'entity_issue'
       AND resolved_at IS NULL
       AND (workspace_id = p_workspace_id OR workspace_id IS NULL);
  ELSE
    SELECT
      COUNT(*)::integer,
      COUNT(*) FILTER (WHERE p.company_id IS NOT NULL AND p.client_id IS NOT NULL AND p.company_client_link_id IS NOT NULL)::integer,
      COUNT(*) FILTER (WHERE p.company_id IS NULL OR p.client_id IS NULL OR p.company_client_link_id IS NULL)::integer,
      COALESCE(SUM(p.estimated_value), 0)::numeric(18,2),
      COALESCE(SUM(p.budget), 0)::numeric(18,2)
    INTO
      v_total_projects,
      v_linked_projects,
      v_unlinked_projects,
      v_total_estimated,
      v_total_budget
    FROM public.projects p
    WHERE v_uid IS NULL OR public.can_create_company_in_workspace(v_uid, p.workspace_id);

    SELECT COUNT(*)::integer
      INTO v_total_boq_items
      FROM public.boq_items b
      LEFT JOIN public.projects p ON p.id = b.project_id
     WHERE v_uid IS NULL
        OR (p.id IS NOT NULL AND public.can_create_company_in_workspace(v_uid, p.workspace_id))
        OR (b.project_id IS NULL AND b.user_id = v_uid);

    SELECT COUNT(*)::integer
      INTO v_orphan_clients
      FROM public.clients
     WHERE workspace_id IS NULL;

    SELECT COUNT(*)::integer
      INTO v_unresolved_issues
      FROM public.legacy_migration_audit a
     WHERE a.record_type = 'entity_issue'
       AND a.resolved_at IS NULL
       AND (
         v_uid IS NULL
         OR (a.workspace_id IS NOT NULL AND public.can_create_company_in_workspace(v_uid, a.workspace_id))
         OR (a.workspace_id IS NULL AND EXISTS (SELECT 1 FROM public.workspaces w WHERE w.owner_user_id = v_uid))
       );
  END IF;

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'baseline', CASE WHEN v_baseline.id IS NOT NULL THEN jsonb_build_object(
      'captured_at', v_baseline.captured_at,
      'total_projects', v_baseline.total_projects,
      'total_estimated_value', v_baseline.total_estimated_value,
      'total_budget', v_baseline.total_budget,
      'total_boq_items', v_baseline.total_boq_items,
      'total_clients', v_baseline.total_clients
    ) ELSE NULL END,
    'current', jsonb_build_object(
      'total_projects', v_total_projects,
      'linked_projects', v_linked_projects,
      'unlinked_projects', v_unlinked_projects,
      'orphan_clients', v_orphan_clients,
      'total_estimated_value', v_total_estimated,
      'total_budget', v_total_budget,
      'total_boq_items', v_total_boq_items
    ),
    'deltas', CASE WHEN v_baseline.id IS NOT NULL AND p_workspace_id IS NULL THEN jsonb_build_object(
      'project_count_delta', v_total_projects - COALESCE(v_baseline.total_projects, 0),
      'estimated_value_delta', v_total_estimated - COALESCE(v_baseline.total_estimated_value, 0),
      'budget_delta', v_total_budget - COALESCE(v_baseline.total_budget, 0),
      'boq_items_delta', v_total_boq_items - COALESCE(v_baseline.total_boq_items, 0)
    ) ELSE NULL END,
    'unresolved_issues_count', v_unresolved_issues,
    'ready_for_strict_constraints', (v_unlinked_projects = 0 AND v_orphan_clients = 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_legacy_linking_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_legacy_linking_status(uuid) TO authenticated, service_role;

-- ── 2. Stage D Final Lock: Enforce NOT NULL Only After All Legacy Rows Linked ─
CREATE OR REPLACE FUNCTION public.finalize_legacy_project_constraints()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_unlinked_projects integer := 0;
  v_orphan_clients integer := 0;
  v_mismatch_projects integer := 0;
  v_total_projects integer := 0;
  v_total_clients integer := 0;
BEGIN
  SELECT COUNT(*)::integer
    INTO v_unlinked_projects
    FROM public.projects
   WHERE workspace_id IS NULL
      OR company_id IS NULL
      OR client_id IS NULL
      OR company_client_link_id IS NULL;

  IF v_unlinked_projects > 0 THEN
    RAISE EXCEPTION 'FINALIZE_BLOCKED: % legacy projects still lack (workspace_id, company_id, client_id, company_client_link_id).', v_unlinked_projects;
  END IF;

  SELECT COUNT(*)::integer
    INTO v_orphan_clients
    FROM public.clients
   WHERE workspace_id IS NULL;

  IF v_orphan_clients > 0 THEN
    RAISE EXCEPTION 'FINALIZE_BLOCKED: % orphan clients still lack workspace_id.', v_orphan_clients;
  END IF;

  SELECT COUNT(*)::integer
    INTO v_mismatch_projects
    FROM public.projects p
    LEFT JOIN public.company_client_links l
      ON l.id = p.company_client_link_id
     AND l.workspace_id = p.workspace_id
     AND l.company_id = p.company_id
     AND l.client_id = p.client_id
   WHERE l.id IS NULL;

  IF v_mismatch_projects > 0 THEN
    RAISE EXCEPTION 'FINALIZE_BLOCKED: % projects have mismatched company_client_link_id triple.', v_mismatch_projects;
  END IF;

  ALTER TABLE public.projects
    ALTER COLUMN company_id SET NOT NULL,
    ALTER COLUMN client_id SET NOT NULL,
    ALTER COLUMN company_client_link_id SET NOT NULL;

  ALTER TABLE public.clients
    ALTER COLUMN workspace_id SET NOT NULL;

  UPDATE public.legacy_migration_audit
     SET resolved_at = now()
   WHERE record_type = 'entity_issue'
     AND resolved_at IS NULL
     AND entity_type IN ('project', 'client');

  SELECT COUNT(*)::integer INTO v_total_projects FROM public.projects;
  SELECT COUNT(*)::integer INTO v_total_clients FROM public.clients;

  RETURN jsonb_build_object(
    'ok', true,
    'finalized_at', now(),
    'verified_projects', v_total_projects,
    'verified_clients', v_total_clients
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_legacy_project_constraints() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_legacy_project_constraints() TO service_role;
