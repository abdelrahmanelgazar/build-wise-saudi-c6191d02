-- =============================================================================
-- Migration 000033: Multi-Company Freelance Workspace, Explicit RLS Isolation,
--                   Soft Archiving (No Price Bleed), and Staged Legacy Linking
-- Target: Taqdiri Production (djvoyybkeolnenrpklie) & Local Development
-- =============================================================================

-- ── 1. Workspaces & Private Workspace Memberships ────────────────────────────
CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  owner_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  mode text NOT NULL DEFAULT 'freelance' CHECK (mode IN ('freelance', 'enterprise')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspaces_owner_user_id
  ON public.workspaces (owner_user_id)
  WHERE owner_user_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON public.workspaces TO authenticated;
GRANT ALL ON public.workspaces TO service_role;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS private.workspace_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid NOT NULL REFERENCES private.approved_identities(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  workspace_role public.workspace_role NOT NULL DEFAULT 'pricing_engineer',
  scope_mode text NOT NULL DEFAULT 'all_companies' CHECK (scope_mode IN ('all_companies', 'scoped_companies')),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'expired')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_id, workspace_id)
);

CREATE INDEX IF NOT EXISTS idx_private_ws_memberships_identity_status
  ON private.workspace_memberships (identity_id, status);
CREATE INDEX IF NOT EXISTS idx_private_ws_memberships_ws_status
  ON private.workspace_memberships (workspace_id, status);

REVOKE ALL ON TABLE private.workspace_memberships FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.workspace_memberships TO service_role;
ALTER TABLE private.workspace_memberships ENABLE ROW LEVEL SECURITY;

-- Reinforce lock on public.workspace_memberships (managed exclusively via internal sync/service_role)
REVOKE INSERT, UPDATE, DELETE ON public.workspace_memberships FROM anon, authenticated;

-- ── 2. Seed Workspaces & Explicit Ownership Backfill (No Arbitrary Admin Promotion)
WITH candidate_ws AS (
  SELECT DISTINCT workspace_id AS id FROM public.companies WHERE workspace_id IS NOT NULL
  UNION
  SELECT DISTINCT workspace_id AS id FROM public.company_client_links WHERE workspace_id IS NOT NULL
  UNION
  SELECT DISTINCT workspace_id AS id FROM public.workspace_memberships WHERE workspace_id IS NOT NULL
  UNION
  SELECT DISTINCT COALESCE(workspace_id, user_id) AS id FROM public.projects WHERE COALESCE(workspace_id, user_id) IS NOT NULL
  UNION
  SELECT DISTINCT workspace_id AS id FROM public.supplier_quotes WHERE workspace_id IS NOT NULL
  UNION
  SELECT DISTINCT r.user_id AS id
  FROM public.resources r
  WHERE r.user_id IS NOT NULL
    AND r.project_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.workspace_memberships m
      WHERE m.user_id = r.user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.user_id = r.user_id
    )
  UNION
  -- Also ensure fallback workspace exists for users who belong to multiple workspaces without an unambiguous one
  SELECT DISTINCT r.user_id AS id
  FROM public.resources r
  WHERE r.user_id IS NOT NULL
    AND r.project_id IS NULL
    AND (
      SELECT COUNT(DISTINCT m.workspace_id)
      FROM public.workspace_memberships m
      WHERE m.user_id = r.user_id
    ) > 1
),
resolved_owners AS (
  SELECT
    c.id AS workspace_id,
    CASE
      -- Rule 1: workspace id itself matches an existing auth.users row
      WHEN EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.id) THEN c.id
      -- Rule 2: exactly 1 distinct project owner in auth.users and no multi-admin conflict
      WHEN (
        SELECT COUNT(DISTINCT p.user_id)
        FROM public.projects p
        JOIN auth.users u ON u.id = p.user_id
        LEFT JOIN public.companies comp ON comp.id = p.company_id
        WHERE COALESCE(p.workspace_id, comp.workspace_id, p.user_id) = c.id
      ) = 1
      AND (
        SELECT COUNT(DISTINCT m.user_id)
        FROM public.workspace_memberships m
        WHERE m.workspace_id = c.id AND m.role = 'data_admin'
      ) <= 1
      THEN (
        SELECT DISTINCT p.user_id
        FROM public.projects p
        JOIN auth.users u ON u.id = p.user_id
        LEFT JOIN public.companies comp ON comp.id = p.company_id
        WHERE COALESCE(p.workspace_id, comp.workspace_id, p.user_id) = c.id
        LIMIT 1
      )
      -- Rule 3: exactly 1 distinct resource owner in auth.users with zero conflicting memberships
      WHEN (
        SELECT COUNT(DISTINCT r.user_id)
        FROM public.resources r
        JOIN auth.users u ON u.id = r.user_id
        WHERE r.user_id = c.id
      ) = 1
      AND (
        SELECT COUNT(DISTINCT m.user_id)
        FROM public.workspace_memberships m
        WHERE m.workspace_id = c.id
      ) <= 1
      THEN (
        SELECT DISTINCT r.user_id
        FROM public.resources r
        JOIN auth.users u ON u.id = r.user_id
        WHERE r.user_id = c.id
        LIMIT 1
      )
      -- Rule 4: Ambiguous / multi-admin enterprise workspace -> leave owner_user_id NULL
      ELSE NULL
    END AS owner_user_id,
    CASE
      WHEN (
        SELECT COUNT(DISTINCT m.user_id)
        FROM public.workspace_memberships m
        WHERE m.workspace_id = c.id
      ) > 1
      THEN 'enterprise'
      ELSE 'freelance'
    END AS mode
  FROM candidate_ws c
)
INSERT INTO public.workspaces (id, name, owner_user_id, mode)
SELECT
  ro.workspace_id,
  COALESCE(
    (SELECT NULLIF(btrim(comp.name), '') FROM public.companies comp WHERE comp.workspace_id = ro.workspace_id ORDER BY comp.created_at ASC LIMIT 1),
    'مساحة العمل'
  ),
  ro.owner_user_id,
  ro.mode
FROM resolved_owners ro
ON CONFLICT (id) DO UPDATE
  SET owner_user_id = COALESCE(public.workspaces.owner_user_id, EXCLUDED.owner_user_id);

-- Internal trigger to mirror private.workspace_memberships -> public.workspace_memberships
CREATE OR REPLACE FUNCTION private.sync_workspace_membership_to_public()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_identity_id uuid := COALESCE(NEW.identity_id, OLD.identity_id);
  v_ws_id uuid := COALESCE(NEW.workspace_id, OLD.workspace_id);
  v_auth_uid uuid;
  v_is_active boolean := false;
BEGIN
  SELECT auth_user_id INTO v_auth_uid
  FROM private.approved_identities
  WHERE id = v_identity_id;

  IF v_auth_uid IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP <> 'DELETE' THEN
    v_is_active := (
      NEW.status = 'active'
      AND NEW.revoked_at IS NULL
      AND NEW.starts_at <= now()
      AND (NEW.expires_at IS NULL OR NEW.expires_at > now())
    );
  END IF;

  IF v_is_active THEN
    DELETE FROM public.workspace_memberships
    WHERE workspace_id = v_ws_id
      AND user_id = v_auth_uid
      AND role <> NEW.workspace_role;

    INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
    VALUES (v_ws_id, v_auth_uid, NEW.workspace_role)
    ON CONFLICT (workspace_id, user_id, role) DO NOTHING;
  ELSE
    DELETE FROM public.workspace_memberships
    WHERE workspace_id = v_ws_id
      AND user_id = v_auth_uid;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION private.sync_workspace_membership_to_public() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_private_ws_membership ON private.workspace_memberships;
CREATE TRIGGER trg_sync_private_ws_membership
AFTER INSERT OR UPDATE OR DELETE ON private.workspace_memberships
FOR EACH ROW EXECUTE FUNCTION private.sync_workspace_membership_to_public();

-- Seed private.workspace_memberships for unambiguous workspace owners
INSERT INTO private.workspace_memberships (
  identity_id, workspace_id, workspace_role, scope_mode, status
)
SELECT
  ai.id,
  w.id,
  'data_admin'::public.workspace_role,
  'all_companies',
  CASE WHEN ai.status = 'active' AND ai.disabled_at IS NULL THEN 'active' ELSE ai.status END
FROM public.workspaces w
JOIN private.approved_identities ai ON ai.auth_user_id = w.owner_user_id
WHERE w.owner_user_id IS NOT NULL
ON CONFLICT (identity_id, workspace_id) DO UPDATE
  SET scope_mode = 'all_companies',
      status = CASE WHEN EXCLUDED.status = 'active' THEN 'active' ELSE private.workspace_memberships.status END,
      updated_at = now();

-- Seed private.workspace_memberships from existing company_access grants (scoped unless owner)
INSERT INTO private.workspace_memberships (
  identity_id, workspace_id, workspace_role, scope_mode, status, starts_at, expires_at, revoked_at
)
SELECT DISTINCT ON (ca.identity_id, c.workspace_id)
  ca.identity_id,
  c.workspace_id,
  ca.workspace_role,
  CASE WHEN w.owner_user_id = ai.auth_user_id THEN 'all_companies' ELSE 'scoped_companies' END,
  ca.status,
  ca.starts_at,
  ca.expires_at,
  ca.revoked_at
FROM private.company_access ca
JOIN public.companies c ON c.id = ca.company_id
JOIN public.workspaces w ON w.id = c.workspace_id
JOIN private.approved_identities ai ON ai.id = ca.identity_id
ORDER BY ca.identity_id, c.workspace_id, (ca.status = 'active') DESC, ca.created_at ASC
ON CONFLICT (identity_id, workspace_id) DO NOTHING;

-- Seed private.workspace_memberships from legacy public.workspace_memberships without company_access
INSERT INTO private.workspace_memberships (
  identity_id, workspace_id, workspace_role, scope_mode, status
)
SELECT DISTINCT ON (ai.id, m.workspace_id)
  ai.id,
  m.workspace_id,
  m.role,
  CASE WHEN w.owner_user_id = m.user_id THEN 'all_companies' ELSE 'scoped_companies' END,
  CASE WHEN ai.status = 'active' AND ai.disabled_at IS NULL THEN 'active' ELSE ai.status END
FROM public.workspace_memberships m
JOIN public.workspaces w ON w.id = m.workspace_id
JOIN private.approved_identities ai ON ai.auth_user_id = m.user_id
ON CONFLICT (identity_id, workspace_id) DO NOTHING;

-- ── 3. Legacy Migration Audit Table & Stage A Baseline Snapshot ──────────────
CREATE TABLE IF NOT EXISTS public.legacy_migration_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_type text NOT NULL CHECK (record_type IN ('baseline_summary', 'entity_issue')),
  entity_type text CHECK (entity_type IN ('project', 'client', 'resource', 'workspace')),
  entity_id uuid,
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE SET NULL,
  reason text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_projects integer,
  total_estimated_value numeric(18,2),
  total_budget numeric(18,2),
  total_boq_items integer,
  total_clients integer,
  captured_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_legacy_migration_audit_unresolved
  ON public.legacy_migration_audit (record_type, entity_type, workspace_id)
  WHERE resolved_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_legacy_audit_unresolved_entity
  ON public.legacy_migration_audit (entity_type, entity_id)
  WHERE record_type = 'entity_issue' AND resolved_at IS NULL AND entity_id IS NOT NULL;

GRANT SELECT ON public.legacy_migration_audit TO authenticated;
GRANT ALL ON public.legacy_migration_audit TO service_role;
ALTER TABLE public.legacy_migration_audit ENABLE ROW LEVEL SECURITY;

-- Stage A: Capture baseline counts and financial totals before any linking mutations
INSERT INTO public.legacy_migration_audit (
  record_type,
  reason,
  total_projects,
  total_estimated_value,
  total_budget,
  total_boq_items,
  total_clients,
  details
)
SELECT
  'baseline_summary',
  'pre_000033_snapshot',
  (SELECT COUNT(*)::integer FROM public.projects),
  (SELECT COALESCE(SUM(estimated_value), 0)::numeric(18,2) FROM public.projects),
  (SELECT COALESCE(SUM(budget), 0)::numeric(18,2) FROM public.projects),
  (SELECT COUNT(*)::integer FROM public.boq_items),
  (SELECT COUNT(*)::integer FROM public.clients),
  jsonb_build_object(
    'projects_without_company', (SELECT COUNT(*) FROM public.projects WHERE company_id IS NULL),
    'projects_without_link', (SELECT COUNT(*) FROM public.projects WHERE company_client_link_id IS NULL),
    'workspaces_seeded', (SELECT COUNT(*) FROM public.workspaces)
  )
WHERE NOT EXISTS (
  SELECT 1 FROM public.legacy_migration_audit WHERE record_type = 'baseline_summary'
);

-- ── 4. Extend public.companies (Metadata, Soft Archiving & Composite Key) ────
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS cr_number text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS default_indirect_pct numeric(6,2),
  ADD COLUMN IF NOT EXISTS default_overhead_pct numeric(6,2),
  ADD COLUMN IF NOT EXISTS default_profit_pct numeric(6,2),
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.companies'::regclass AND conname = 'companies_workspace_fkey'
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT companies_workspace_fkey
      FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_id_workspace
  ON public.companies (id, workspace_id);

DROP TRIGGER IF EXISTS update_companies_updated_at ON public.companies;
CREATE TRIGGER update_companies_updated_at
  BEFORE UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ── 5. Isolate public.clients by workspace_id & Split Multi-Tenant Collisions ─
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- Handle any rare legacy client linked across >1 distinct workspaces by cloning workspace-local copies
DO $$
DECLARE
  v_rec record;
  v_ws record;
  v_new_client_id uuid;
  v_first boolean;
BEGIN
  FOR v_rec IN
    SELECT
      cl.id AS client_id,
      array_agg(DISTINCT l.workspace_id ORDER BY l.workspace_id) AS link_workspaces
    FROM public.clients cl
    JOIN public.company_client_links l ON l.client_id = cl.id
    GROUP BY cl.id
    HAVING COUNT(DISTINCT l.workspace_id) > 1
  LOOP
    v_first := true;
    FOR v_ws IN
      SELECT unnest(v_rec.link_workspaces) AS ws_id
    LOOP
      IF v_first THEN
        UPDATE public.clients
        SET workspace_id = v_ws.ws_id
        WHERE id = v_rec.client_id AND workspace_id IS NULL;
        v_first := false;
      ELSE
        v_new_client_id := gen_random_uuid();
        INSERT INTO public.clients (
          id, code, name, type, sector, status, contacts, notes, workspace_id, archived_at, created_at, updated_at
        )
        SELECT
          v_new_client_id, code, name, type, sector, status, contacts, notes, v_ws.ws_id, archived_at, created_at, now()
        FROM public.clients
        WHERE id = v_rec.client_id;

        UPDATE public.company_client_links
        SET client_id = v_new_client_id
        WHERE client_id = v_rec.client_id AND workspace_id = v_ws.ws_id;

        UPDATE public.tenders t
        SET client_id = v_new_client_id
        FROM public.projects p
        WHERE t.project_id = p.id
          AND t.client_id = v_rec.client_id
          AND COALESCE(p.workspace_id, p.user_id) = v_ws.ws_id;

        INSERT INTO public.legacy_migration_audit (
          record_type, entity_type, entity_id, workspace_id, reason, details, resolved_at
        ) VALUES (
          'entity_issue', 'client', v_new_client_id, v_ws.ws_id, 'multi_workspace_client',
          jsonb_build_object('cloned_from_client_id', v_rec.client_id), now()
        );
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- Backfill clients.workspace_id from single-workspace company_client_links
UPDATE public.clients cl
SET workspace_id = sub.ws_id
FROM (
  SELECT l.client_id, MIN(l.workspace_id::text)::uuid AS ws_id
  FROM public.company_client_links l
  GROUP BY l.client_id
  HAVING COUNT(DISTINCT l.workspace_id) = 1
) sub
WHERE cl.id = sub.client_id
  AND cl.workspace_id IS NULL;

-- Backfill clients.workspace_id from single-workspace projects/tenders
UPDATE public.clients cl
SET workspace_id = sub.ws_id
FROM (
  SELECT
    t.client_id,
    MIN(COALESCE(p.workspace_id, c.workspace_id, p.user_id)::text)::uuid AS ws_id
  FROM public.tenders t
  JOIN public.projects p ON p.id = t.project_id
  LEFT JOIN public.companies c ON c.id = p.company_id
  WHERE t.client_id IS NOT NULL
  GROUP BY t.client_id
  HAVING COUNT(DISTINCT COALESCE(p.workspace_id, c.workspace_id, p.user_id)) = 1
) sub
WHERE cl.id = sub.client_id
  AND cl.workspace_id IS NULL;

-- Record remaining orphan or multi-workspace clients in legacy_migration_audit
INSERT INTO public.legacy_migration_audit (
  record_type, entity_type, entity_id, workspace_id, reason, details
)
SELECT
  'entity_issue',
  'client',
  cl.id,
  NULL,
  CASE
    WHEN (
      SELECT COUNT(DISTINCT COALESCE(p.workspace_id, p.user_id))
      FROM public.tenders t
      JOIN public.projects p ON p.id = t.project_id
      WHERE t.client_id = cl.id
    ) > 1 THEN 'multi_workspace_client'
    ELSE 'orphan_unlinked_client'
  END,
  jsonb_build_object('code', cl.code, 'name', cl.name, 'type', cl.type)
FROM public.clients cl
WHERE cl.workspace_id IS NULL
ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS uq_clients_id_workspace
  ON public.clients (id, workspace_id);

DROP TRIGGER IF EXISTS update_clients_updated_at ON public.clients;
CREATE TRIGGER update_clients_updated_at
  BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ── 6. Company-Client Links Composite Integrity & RESTRICT FKs ───────────────
ALTER TABLE public.company_client_links
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS contact_email text,
  ADD COLUMN IF NOT EXISTS contact_phone text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- Drop legacy CASCADE FKs on company_client_links
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.company_client_links'::regclass
      AND contype = 'f'
  LOOP
    EXECUTE format('ALTER TABLE public.company_client_links DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.company_client_links
  ADD CONSTRAINT company_client_links_workspace_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  ADD CONSTRAINT company_client_links_company_fkey
    FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE RESTRICT,
  ADD CONSTRAINT company_client_links_client_fkey
    FOREIGN KEY (client_id) REFERENCES public.clients(id) ON DELETE RESTRICT,
  ADD CONSTRAINT company_client_links_company_ws_fkey
    FOREIGN KEY (company_id, workspace_id) REFERENCES public.companies(id, workspace_id) ON DELETE RESTRICT,
  ADD CONSTRAINT company_client_links_client_ws_fkey
    FOREIGN KEY (client_id, workspace_id) REFERENCES public.clients(id, workspace_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ccl_id_company_client
  ON public.company_client_links (id, company_id, client_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ccl_id_workspace_company_client
  ON public.company_client_links (id, workspace_id, company_id, client_id);

-- ── 7. Projects Triple Integrity, Stage B Auto-Link & Trigger Guard ──────────
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS client_id uuid;

-- Backfill projects.workspace_id deterministically
UPDATE public.projects p
SET workspace_id = COALESCE(
  p.workspace_id,
  (SELECT c.workspace_id FROM public.companies c WHERE c.id = p.company_id),
  p.user_id
)
WHERE p.workspace_id IS NULL;

ALTER TABLE public.projects
  ALTER COLUMN workspace_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.projects'::regclass AND conname = 'projects_workspace_fkey'
  ) THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT projects_workspace_fkey
      FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Align existing projects that already carry company_client_link_id
UPDATE public.projects p
SET
  company_id = l.company_id,
  client_id = l.client_id,
  workspace_id = l.workspace_id
FROM public.company_client_links l
WHERE p.company_client_link_id = l.id
  AND (
    p.company_id IS DISTINCT FROM l.company_id
    OR p.client_id IS DISTINCT FROM l.client_id
    OR p.workspace_id IS DISTINCT FROM l.workspace_id
  );

-- Stage B1: Unambiguous 1:1 company match within workspace by exact normalized name
UPDATE public.projects p
SET company_id = sub.matched_company_id
FROM (
  SELECT
    p2.id AS project_id,
    MIN(c.id::text)::uuid AS matched_company_id
  FROM public.projects p2
  JOIN public.companies c
    ON c.workspace_id = p2.workspace_id
   AND lower(btrim(c.name)) = lower(btrim(p2.company_name))
  WHERE p2.company_id IS NULL
    AND NULLIF(btrim(p2.company_name), '') IS NOT NULL
  GROUP BY p2.id
  HAVING COUNT(DISTINCT c.id) = 1
) sub
WHERE p.id = sub.project_id
  AND p.company_id IS NULL;

-- Stage B2a: Unambiguous 1:1 client match from tenders.client_id in same workspace
UPDATE public.projects p
SET client_id = sub.matched_client_id
FROM (
  SELECT
    t.project_id,
    MIN(t.client_id::text)::uuid AS matched_client_id
  FROM public.tenders t
  JOIN public.projects p2 ON p2.id = t.project_id
  JOIN public.clients cl ON cl.id = t.client_id
  WHERE p2.client_id IS NULL
    AND t.client_id IS NOT NULL
    AND (cl.workspace_id = p2.workspace_id OR cl.workspace_id IS NULL)
  GROUP BY t.project_id
  HAVING COUNT(DISTINCT t.client_id) = 1
) sub
WHERE p.id = sub.project_id
  AND p.client_id IS NULL;

-- Stage B2b: Unambiguous 1:1 client match within workspace by exact normalized client_name
UPDATE public.projects p
SET client_id = sub.matched_client_id
FROM (
  SELECT
    p2.id AS project_id,
    MIN(cl.id::text)::uuid AS matched_client_id
  FROM public.projects p2
  JOIN public.clients cl
    ON cl.workspace_id = p2.workspace_id
   AND lower(btrim(cl.name)) = lower(btrim(p2.client_name))
  WHERE p2.client_id IS NULL
    AND NULLIF(btrim(p2.client_name), '') IS NOT NULL
  GROUP BY p2.id
  HAVING COUNT(DISTINCT cl.id) = 1
) sub
WHERE p.id = sub.project_id
  AND p.client_id IS NULL;

-- Claim orphan client workspace if unambiguously matched via Stage B2a project
UPDATE public.clients cl
SET workspace_id = sub.ws_id
FROM (
  SELECT p.client_id, MIN(p.workspace_id::text)::uuid AS ws_id
  FROM public.projects p
  WHERE p.client_id IS NOT NULL
  GROUP BY p.client_id
  HAVING COUNT(DISTINCT p.workspace_id) = 1
) sub
WHERE cl.id = sub.client_id
  AND cl.workspace_id IS NULL;

UPDATE public.legacy_migration_audit a
SET resolved_at = now()
FROM public.clients cl
WHERE a.record_type = 'entity_issue'
  AND a.entity_type = 'client'
  AND a.entity_id = cl.id
  AND cl.workspace_id IS NOT NULL
  AND a.resolved_at IS NULL;

-- Stage B3: Create missing company_client_links for projects where both company_id & client_id match workspace
INSERT INTO public.company_client_links (workspace_id, company_id, client_id)
SELECT DISTINCT
  p.workspace_id,
  p.company_id,
  p.client_id
FROM public.projects p
JOIN public.companies c ON c.id = p.company_id AND c.workspace_id = p.workspace_id
JOIN public.clients cl ON cl.id = p.client_id AND cl.workspace_id = p.workspace_id
WHERE p.company_id IS NOT NULL
  AND p.client_id IS NOT NULL
  AND p.company_client_link_id IS NULL
ON CONFLICT (workspace_id, company_id, client_id) DO NOTHING;

UPDATE public.projects p
SET company_client_link_id = l.id
FROM public.company_client_links l
WHERE p.company_client_link_id IS NULL
  AND p.company_id IS NOT NULL
  AND p.client_id IS NOT NULL
  AND l.workspace_id = p.workspace_id
  AND l.company_id = p.company_id
  AND l.client_id = p.client_id;

-- Stage C: Audit any remaining unlinked or ambiguous legacy projects
INSERT INTO public.legacy_migration_audit (
  record_type, entity_type, entity_id, workspace_id, reason, details
)
SELECT
  'entity_issue',
  'project',
  p.id,
  p.workspace_id,
  CASE
    WHEN p.company_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.companies c WHERE c.id = p.company_id AND c.workspace_id <> p.workspace_id
    ) THEN 'cross_workspace_mismatch'
    WHEN p.client_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.clients cl WHERE cl.id = p.client_id AND cl.workspace_id IS NOT NULL AND cl.workspace_id <> p.workspace_id
    ) THEN 'cross_workspace_mismatch'
    WHEN p.company_id IS NULL AND NULLIF(btrim(p.company_name), '') IS NOT NULL AND (
      SELECT COUNT(*) FROM public.companies c
      WHERE c.workspace_id = p.workspace_id AND lower(btrim(c.name)) = lower(btrim(p.company_name))
    ) > 1 THEN 'ambiguous_company_match'
    WHEN p.client_id IS NULL AND NULLIF(btrim(p.client_name), '') IS NOT NULL AND (
      SELECT COUNT(*) FROM public.clients cl
      WHERE cl.workspace_id = p.workspace_id AND lower(btrim(cl.name)) = lower(btrim(p.client_name))
    ) > 1 THEN 'ambiguous_client_match'
    WHEN p.company_id IS NULL THEN 'missing_company'
    ELSE 'missing_client'
  END,
  jsonb_build_object(
    'project_name', p.name,
    'company_name', p.company_name,
    'client_name', p.client_name,
    'company_id', p.company_id,
    'client_id', p.client_id,
    'company_client_link_id', p.company_client_link_id
  )
FROM public.projects p
WHERE p.company_id IS NULL
   OR p.client_id IS NULL
   OR p.company_client_link_id IS NULL
ON CONFLICT DO NOTHING;

-- Replace old ON DELETE SET NULL FKs on projects.(company_id, client_id, company_client_link_id) with ON DELETE RESTRICT
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.projects'::regclass
      AND contype = 'f'
      AND confrelid IN ('public.companies'::regclass, 'public.clients'::regclass, 'public.company_client_links'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.projects
  ADD CONSTRAINT projects_company_fkey
    FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE RESTRICT,
  ADD CONSTRAINT projects_client_fkey
    FOREIGN KEY (client_id) REFERENCES public.clients(id) ON DELETE RESTRICT,
  ADD CONSTRAINT projects_company_client_link_fkey
    FOREIGN KEY (company_client_link_id) REFERENCES public.company_client_links(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_projects_link_triple
    FOREIGN KEY (company_client_link_id, company_id, client_id)
    REFERENCES public.company_client_links(id, company_id, client_id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_projects_workspace_company_client
  ON public.projects (workspace_id, company_id, client_id);

-- Trigger enforcing strict linking on new INSERTs and link edits while keeping unlinked legacy rows editable
CREATE OR REPLACE FUNCTION public.enforce_project_company_client_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_link record;
BEGIN
  IF NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'PROJECT_WORKSPACE_REQUIRED: workspace_id is required on projects.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.company_id IS NULL OR NEW.client_id IS NULL OR NEW.company_client_link_id IS NULL THEN
      RAISE EXCEPTION 'PROJECT_LINK_REQUIRED: New projects require (company_id, client_id, company_client_link_id).';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.company_client_link_id IS NOT NULL THEN
      IF NEW.company_id IS NULL OR NEW.client_id IS NULL OR NEW.company_client_link_id IS NULL THEN
        RAISE EXCEPTION 'PROJECT_LINK_IMMUTABLE_NULL: Linked project cannot clear company_id, client_id, or company_client_link_id.';
      END IF;
    ELSE
      -- Legacy unlinked row: allow unrelated edits if none of the 3 linking columns changed
      IF NEW.company_id IS NOT DISTINCT FROM OLD.company_id
         AND NEW.client_id IS NOT DISTINCT FROM OLD.client_id
         AND NEW.company_client_link_id IS NOT DISTINCT FROM OLD.company_client_link_id THEN
        RETURN NEW;
      END IF;

      -- Linking columns modified -> require full valid triple
      IF NEW.company_id IS NULL OR NEW.client_id IS NULL OR NEW.company_client_link_id IS NULL THEN
        RAISE EXCEPTION 'PROJECT_LINK_REQUIRED: Linking a legacy project requires all three of (company_id, client_id, company_client_link_id).';
      END IF;
    END IF;
  END IF;

  SELECT id, workspace_id, company_id, client_id
    INTO v_link
    FROM public.company_client_links
   WHERE id = NEW.company_client_link_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROJECT_LINK_NOT_FOUND: company_client_link_id (%) does not exist.', NEW.company_client_link_id;
  END IF;

  IF v_link.workspace_id <> NEW.workspace_id
     OR v_link.company_id <> NEW.company_id
     OR v_link.client_id <> NEW.client_id THEN
    RAISE EXCEPTION 'PROJECT_LINK_MISMATCH: company_client_link_id (%) does not match project (workspace_id, company_id, client_id).', NEW.company_client_link_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_project_company_client_link ON public.projects;
CREATE TRIGGER trg_enforce_project_company_client_link
  BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.enforce_project_company_client_link();

-- ── 8. Resources & Supplier Quotes Isolation + Price-Bleed Protection ────────
-- CRITICAL: company_id uses ON DELETE RESTRICT (NEVER ON DELETE SET NULL) + archived_at
ALTER TABLE public.resources
  ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES public.companies(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE public.resources
  ALTER COLUMN unit_price DROP NOT NULL,
  ALTER COLUMN unit_price DROP DEFAULT;

-- Backfill resources attached to projects
UPDATE public.resources r
SET
  workspace_id = p.workspace_id,
  company_id = COALESCE(r.company_id, p.company_id)
FROM public.projects p
WHERE r.project_id = p.id
  AND (r.workspace_id IS NULL OR (r.company_id IS NULL AND p.company_id IS NOT NULL));

-- Backfill base/catalog resources without project_id
UPDATE public.resources r
SET workspace_id = COALESCE(
  -- 1. Unambiguous owned workspace
  (
    SELECT w.id
    FROM public.workspaces w
    WHERE w.owner_user_id = r.user_id
    LIMIT 1
  ),
  -- 2. Single unambiguous membership workspace
  (
    SELECT MIN(m.workspace_id::text)::uuid
    FROM public.workspace_memberships m
    WHERE m.user_id = r.user_id
    GROUP BY m.user_id
    HAVING COUNT(DISTINCT m.workspace_id) = 1
  ),
  -- 3. Seeded personal fallback workspace
  r.user_id
)
WHERE r.workspace_id IS NULL;

-- Log any multi-workspace base resource whose workspace required fallback
INSERT INTO public.legacy_migration_audit (
  record_type, entity_type, entity_id, workspace_id, reason, details
)
SELECT
  'entity_issue',
  'resource',
  r.id,
  r.workspace_id,
  'ambiguous_resource_workspace',
  jsonb_build_object('user_id', r.user_id, 'name_ar', r.name_ar)
FROM public.resources r
WHERE r.project_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.owner_user_id = r.user_id)
  AND (
    SELECT COUNT(DISTINCT m.workspace_id)
    FROM public.workspace_memberships m
    WHERE m.user_id = r.user_id
  ) > 1
ON CONFLICT DO NOTHING;

ALTER TABLE public.resources
  ALTER COLUMN workspace_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_resources_ws_company_project
  ON public.resources (workspace_id, company_id, project_id);

ALTER TABLE public.supplier_quotes
  ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES public.companies(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

UPDATE public.supplier_quotes sq
SET
  workspace_id = COALESCE(p.workspace_id, sq.workspace_id),
  company_id = COALESCE(sq.company_id, p.company_id)
FROM public.projects p
WHERE sq.project_id = p.id
  AND (sq.company_id IS NULL AND p.company_id IS NOT NULL);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.supplier_quotes'::regclass AND conname = 'supplier_quotes_workspace_fkey'
  ) THEN
    ALTER TABLE public.supplier_quotes
      ADD CONSTRAINT supplier_quotes_workspace_fkey
      FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_supplier_quotes_ws_company_project
  ON public.supplier_quotes (workspace_id, company_id, project_id);

-- ── 9. Immutable workspace_id Guard on UPDATE ────────────────────────────────
CREATE OR REPLACE FUNCTION public.lock_workspace_id_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.workspace_id IS NOT NULL AND NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
    RAISE EXCEPTION 'WORKSPACE_ID_IMMUTABLE: workspace_id cannot be modified after creation on %.', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_companies_workspace_id ON public.companies;
CREATE TRIGGER trg_lock_companies_workspace_id
  BEFORE UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.lock_workspace_id_immutable();

DROP TRIGGER IF EXISTS trg_lock_clients_workspace_id ON public.clients;
CREATE TRIGGER trg_lock_clients_workspace_id
  BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.lock_workspace_id_immutable();

DROP TRIGGER IF EXISTS trg_lock_ccl_workspace_id ON public.company_client_links;
CREATE TRIGGER trg_lock_ccl_workspace_id
  BEFORE UPDATE ON public.company_client_links
  FOR EACH ROW EXECUTE FUNCTION public.lock_workspace_id_immutable();

DROP TRIGGER IF EXISTS trg_lock_projects_workspace_id ON public.projects;
CREATE TRIGGER trg_lock_projects_workspace_id
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.lock_workspace_id_immutable();

DROP TRIGGER IF EXISTS trg_lock_resources_workspace_id ON public.resources;
CREATE TRIGGER trg_lock_resources_workspace_id
  BEFORE UPDATE ON public.resources
  FOR EACH ROW EXECUTE FUNCTION public.lock_workspace_id_immutable();

DROP TRIGGER IF EXISTS trg_lock_supplier_quotes_workspace_id ON public.supplier_quotes;
CREATE TRIGGER trg_lock_supplier_quotes_workspace_id
  BEFORE UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.lock_workspace_id_immutable();

-- ── 10. Auth & Scoped Access Helper Functions ────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_active_approved_user(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT _user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM private.approved_identities ai
    WHERE ai.auth_user_id = _user_id
      AND ai.status = 'active'
      AND ai.disabled_at IS NULL
      AND (
        EXISTS (
          SELECT 1 FROM private.company_access ca
          WHERE ca.identity_id = ai.id
            AND ca.status = 'active'
            AND ca.revoked_at IS NULL
            AND ca.starts_at <= now()
            AND (ca.expires_at IS NULL OR ca.expires_at > now())
        )
        OR EXISTS (
          SELECT 1 FROM private.workspace_memberships wm
          WHERE wm.identity_id = ai.id
            AND wm.status = 'active'
            AND wm.revoked_at IS NULL
            AND wm.starts_at <= now()
            AND (wm.expires_at IS NULL OR wm.expires_at > now())
        )
        OR EXISTS (
          SELECT 1 FROM public.workspaces w
          WHERE w.owner_user_id = _user_id
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.has_active_workspace_access(
  _user_id uuid,
  _workspace_id uuid,
  _required_roles public.workspace_role[] DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    _user_id IS NOT NULL
    AND _workspace_id IS NOT NULL
    AND public.is_active_approved_user(_user_id)
    AND (
      EXISTS (
        SELECT 1 FROM public.workspaces w
        WHERE w.id = _workspace_id
          AND w.owner_user_id = _user_id
      )
      OR EXISTS (
        SELECT 1
        FROM private.approved_identities ai
        JOIN private.workspace_memberships wm ON wm.identity_id = ai.id
        WHERE ai.auth_user_id = _user_id
          AND ai.status = 'active'
          AND ai.disabled_at IS NULL
          AND wm.workspace_id = _workspace_id
          AND wm.status = 'active'
          AND wm.revoked_at IS NULL
          AND wm.starts_at <= now()
          AND (wm.expires_at IS NULL OR wm.expires_at > now())
          AND (_required_roles IS NULL OR wm.workspace_role = ANY(_required_roles))
      )
      OR EXISTS (
        SELECT 1
        FROM private.approved_identities ai
        JOIN private.company_access ca ON ca.identity_id = ai.id
        JOIN public.companies c ON c.id = ca.company_id
        WHERE ai.auth_user_id = _user_id
          AND ai.status = 'active'
          AND ai.disabled_at IS NULL
          AND c.workspace_id = _workspace_id
          AND ca.status = 'active'
          AND ca.revoked_at IS NULL
          AND ca.starts_at <= now()
          AND (ca.expires_at IS NULL OR ca.expires_at > now())
          AND (_required_roles IS NULL OR ca.workspace_role = ANY(_required_roles))
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.can_create_company_in_workspace(_user_id uuid, _workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    _user_id IS NOT NULL
    AND _workspace_id IS NOT NULL
    AND public.is_active_approved_user(_user_id)
    AND (
      EXISTS (
        SELECT 1 FROM public.workspaces w
        WHERE w.id = _workspace_id
          AND w.owner_user_id = _user_id
      )
      OR EXISTS (
        SELECT 1
        FROM private.approved_identities ai
        JOIN private.workspace_memberships wm ON wm.identity_id = ai.id
        WHERE ai.auth_user_id = _user_id
          AND ai.status = 'active'
          AND ai.disabled_at IS NULL
          AND wm.workspace_id = _workspace_id
          AND wm.scope_mode = 'all_companies'
          AND wm.workspace_role IN ('data_admin', 'approver', 'pricing_engineer')
          AND wm.status = 'active'
          AND wm.revoked_at IS NULL
          AND wm.starts_at <= now()
          AND (wm.expires_at IS NULL OR wm.expires_at > now())
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.can_access_company(
  _user_id uuid,
  _company_id uuid,
  _require_write boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_workspace_id uuid;
  v_is_owner boolean := false;
BEGIN
  IF _user_id IS NULL OR _company_id IS NULL THEN
    RETURN false;
  END IF;

  IF NOT public.is_active_approved_user(_user_id) THEN
    RETURN false;
  END IF;

  SELECT c.workspace_id, (w.owner_user_id = _user_id)
    INTO v_workspace_id, v_is_owner
    FROM public.companies c
    JOIN public.workspaces w ON w.id = c.workspace_id
   WHERE c.id = _company_id;

  IF v_workspace_id IS NULL THEN
    RETURN false;
  END IF;

  IF COALESCE(v_is_owner, false) THEN
    RETURN true;
  END IF;

  -- Unconstrained all_companies workspace membership
  IF EXISTS (
    SELECT 1
    FROM private.approved_identities ai
    JOIN private.workspace_memberships wm ON wm.identity_id = ai.id
    WHERE ai.auth_user_id = _user_id
      AND ai.status = 'active'
      AND ai.disabled_at IS NULL
      AND wm.workspace_id = v_workspace_id
      AND wm.scope_mode = 'all_companies'
      AND wm.status = 'active'
      AND wm.revoked_at IS NULL
      AND wm.starts_at <= now()
      AND (wm.expires_at IS NULL OR wm.expires_at > now())
      AND (NOT _require_write OR wm.workspace_role IN ('data_admin', 'approver', 'pricing_engineer'))
  ) THEN
    RETURN true;
  END IF;

  -- Strictly company-scoped enterprise grant
  RETURN EXISTS (
    SELECT 1
    FROM private.approved_identities ai
    JOIN private.company_access ca ON ca.identity_id = ai.id
    WHERE ai.auth_user_id = _user_id
      AND ai.status = 'active'
      AND ai.disabled_at IS NULL
      AND ca.company_id = _company_id
      AND ca.status = 'active'
      AND ca.revoked_at IS NULL
      AND ca.starts_at <= now()
      AND (ca.expires_at IS NULL OR ca.expires_at > now())
      AND (NOT _require_write OR ca.workspace_role IN ('data_admin', 'approver', 'pricing_engineer'))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.has_active_company_access(_user_id uuid, _company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.can_access_company(_user_id, _company_id, false);
$$;

CREATE OR REPLACE FUNCTION public.can_access_project(
  _user_id uuid,
  _project_id uuid,
  _require_write boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ws_id uuid;
  v_company_id uuid;
  v_owner_uid uuid;
BEGIN
  IF _user_id IS NULL OR _project_id IS NULL THEN
    RETURN false;
  END IF;

  IF NOT public.is_active_approved_user(_user_id) THEN
    RETURN false;
  END IF;

  SELECT p.workspace_id, p.company_id, p.user_id
    INTO v_ws_id, v_company_id, v_owner_uid
    FROM public.projects p
   WHERE p.id = _project_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_company_id IS NOT NULL THEN
    RETURN public.can_access_company(_user_id, v_company_id, _require_write);
  END IF;

  -- Legacy unlinked project: accessible to its owner or workspace all_companies creators
  RETURN v_owner_uid = _user_id OR public.can_create_company_in_workspace(_user_id, v_ws_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_access_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_identity record;
  v_companies jsonb := '[]'::jsonb;
  v_workspaces jsonb := '[]'::jsonb;
  v_can_create boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'unauthenticated',
      'companies', '[]'::jsonb,
      'workspaces', '[]'::jsonb,
      'can_create_company', false
    );
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  SELECT id, email_key, status, disabled_at, google_linked_at
    INTO v_identity
    FROM private.approved_identities
   WHERE auth_user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'not_approved',
      'companies', '[]'::jsonb,
      'workspaces', '[]'::jsonb,
      'can_create_company', false
    );
  END IF;

  IF v_email IS NOT NULL AND public.normalize_email_key(v_email) <> v_identity.email_key THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'email_mismatch',
      'companies', '[]'::jsonb,
      'workspaces', '[]'::jsonb,
      'can_create_company', false
    );
  END IF;

  IF v_identity.status <> 'active' OR v_identity.disabled_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', v_identity.status,
      'companies', '[]'::jsonb,
      'workspaces', '[]'::jsonb,
      'can_create_company', false
    );
  END IF;

  -- Active workspaces (owned, all_companies/scoped_companies memberships, or via active company_access)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'workspace_id', ws_sub.workspace_id,
    'name', ws_sub.name,
    'mode', ws_sub.mode,
    'is_owner', ws_sub.is_owner,
    'role', ws_sub.role,
    'scope_mode', ws_sub.scope_mode,
    'expires_at', ws_sub.expires_at
  ) ORDER BY ws_sub.is_owner DESC, ws_sub.name ASC), '[]'::jsonb)
  INTO v_workspaces
  FROM (
    SELECT DISTINCT ON (w.id)
      w.id AS workspace_id,
      w.name,
      w.mode,
      (w.owner_user_id = v_uid) AS is_owner,
      COALESCE(wm.workspace_role::text, ca.workspace_role::text, 'data_admin') AS role,
      CASE
        WHEN w.owner_user_id = v_uid THEN 'all_companies'
        WHEN wm.id IS NOT NULL THEN wm.scope_mode
        ELSE 'scoped_companies'
      END AS scope_mode,
      wm.expires_at
    FROM public.workspaces w
    LEFT JOIN private.workspace_memberships wm
      ON wm.workspace_id = w.id
     AND wm.identity_id = v_identity.id
     AND wm.status = 'active'
     AND wm.revoked_at IS NULL
     AND wm.starts_at <= now()
     AND (wm.expires_at IS NULL OR wm.expires_at > now())
    LEFT JOIN public.companies c ON c.workspace_id = w.id
    LEFT JOIN private.company_access ca
      ON ca.company_id = c.id
     AND ca.identity_id = v_identity.id
     AND ca.status = 'active'
     AND ca.revoked_at IS NULL
     AND ca.starts_at <= now()
     AND (ca.expires_at IS NULL OR ca.expires_at > now())
    WHERE w.owner_user_id = v_uid
       OR wm.id IS NOT NULL
       OR ca.id IS NOT NULL
    ORDER BY w.id, (w.owner_user_id = v_uid) DESC
  ) ws_sub;

  -- Accessible companies (both company_access and all_companies workspace scope)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'company_id', comp_sub.company_id,
    'company_name', comp_sub.company_name,
    'workspace_id', comp_sub.workspace_id,
    'role', comp_sub.role,
    'workspace_role', comp_sub.workspace_role,
    'expires_at', comp_sub.expires_at
  ) ORDER BY comp_sub.company_name ASC), '[]'::jsonb)
  INTO v_companies
  FROM (
    SELECT DISTINCT ON (c.id)
      c.id AS company_id,
      c.name AS company_name,
      c.workspace_id,
      COALESCE(ca.role::text, 'admin') AS role,
      COALESCE(ca.workspace_role::text, wm.workspace_role::text, 'data_admin') AS workspace_role,
      ca.expires_at
    FROM public.companies c
    JOIN public.workspaces w ON w.id = c.workspace_id
    LEFT JOIN private.company_access ca
      ON ca.company_id = c.id
     AND ca.identity_id = v_identity.id
     AND ca.status = 'active'
     AND ca.revoked_at IS NULL
     AND ca.starts_at <= now()
     AND (ca.expires_at IS NULL OR ca.expires_at > now())
    LEFT JOIN private.workspace_memberships wm
      ON wm.workspace_id = c.workspace_id
     AND wm.identity_id = v_identity.id
     AND wm.scope_mode = 'all_companies'
     AND wm.status = 'active'
     AND wm.revoked_at IS NULL
     AND wm.starts_at <= now()
     AND (wm.expires_at IS NULL OR wm.expires_at > now())
    WHERE c.archived_at IS NULL
      AND (w.owner_user_id = v_uid OR wm.id IS NOT NULL OR ca.id IS NOT NULL)
    ORDER BY c.id
  ) comp_sub;

  v_can_create := EXISTS (
    SELECT 1 FROM public.workspaces w
    WHERE w.owner_user_id = v_uid
  ) OR EXISTS (
    SELECT 1
    FROM private.workspace_memberships wm
    WHERE wm.identity_id = v_identity.id
      AND wm.scope_mode = 'all_companies'
      AND wm.workspace_role IN ('data_admin', 'approver', 'pricing_engineer')
      AND wm.status = 'active'
      AND wm.revoked_at IS NULL
      AND wm.starts_at <= now()
      AND (wm.expires_at IS NULL OR wm.expires_at > now())
  );

  IF jsonb_array_length(v_workspaces) = 0 AND jsonb_array_length(v_companies) = 0 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'no_active_access',
      'companies', '[]'::jsonb,
      'workspaces', '[]'::jsonb,
      'can_create_company', false
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'reason', 'active',
    'identity_id', v_identity.id,
    'companies', v_companies,
    'workspaces', v_workspaces,
    'can_create_company', v_can_create
  );
END;
$$;

REVOKE ALL ON FUNCTION public.is_active_approved_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.has_active_workspace_access(uuid, uuid, public.workspace_role[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_create_company_in_workspace(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_access_company(uuid, uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.has_active_company_access(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_access_project(uuid, uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_access_status() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_active_approved_user(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_active_workspace_access(uuid, uuid, public.workspace_role[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_create_company_in_workspace(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_company(uuid, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_active_company_access(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_project(uuid, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_access_status() TO authenticated, service_role;

-- Update activate_invitation_atomic to also activate private.workspace_memberships
CREATE OR REPLACE FUNCTION private.activate_invitation_atomic(
  p_token_hash text,
  p_auth_user_id uuid,
  p_verified_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email_key text := public.normalize_email_key(p_verified_email);
  v_inv record;
  v_access record;
  v_identity record;
  v_workspace_id uuid;
BEGIN
  SELECT * INTO v_inv
    FROM private.access_invitations
   WHERE token_hash = p_token_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_invitation');
  END IF;

  IF v_inv.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_consumed');
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'revoked');
  END IF;

  IF v_inv.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'expired');
  END IF;

  SELECT * INTO v_access
    FROM private.company_access
   WHERE id = v_inv.company_access_id
   FOR UPDATE;

  SELECT * INTO v_identity
    FROM private.approved_identities
   WHERE id = v_access.identity_id
   FOR UPDATE;

  IF v_identity.email_key <> v_email_key THEN
    RETURN jsonb_build_object('ok', false, 'error', 'email_mismatch');
  END IF;

  IF v_identity.auth_user_id IS NOT NULL AND v_identity.auth_user_id <> p_auth_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'identity_collision');
  END IF;

  IF v_identity.status = 'suspended' OR v_identity.disabled_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'suspended');
  END IF;

  UPDATE private.access_invitations
     SET consumed_at = now()
   WHERE id = v_inv.id;

  UPDATE private.approved_identities
     SET auth_user_id = p_auth_user_id,
         status = 'active',
         updated_at = now()
   WHERE id = v_identity.id;

  UPDATE private.company_access
     SET status = 'active',
         row_version = row_version + 1,
         updated_at = now()
   WHERE id = v_access.id;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (p_auth_user_id, v_access.role)
  ON CONFLICT (user_id, role) DO NOTHING;

  SELECT workspace_id INTO v_workspace_id FROM public.companies WHERE id = v_access.company_id;
  IF v_workspace_id IS NOT NULL THEN
    INSERT INTO private.workspace_memberships (
      identity_id, workspace_id, workspace_role, scope_mode, status, starts_at, expires_at, revoked_at
    ) VALUES (
      v_identity.id, v_workspace_id, v_access.workspace_role, 'scoped_companies', 'active', now(), v_access.expires_at, NULL
    )
    ON CONFLICT (identity_id, workspace_id) DO UPDATE
      SET status = 'active',
          revoked_at = NULL,
          expires_at = EXCLUDED.expires_at,
          updated_at = now();
  END IF;

  INSERT INTO private.access_events (
    actor_user_id, target_identity_id, company_id, event_type, outcome, email_masked, metadata
  ) VALUES (
    p_auth_user_id, v_identity.id, v_access.company_id, 'invitation_activated', 'allowed',
    public.mask_email(p_verified_email), jsonb_build_object('operation_id', v_inv.operation_id)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'identity_id', v_identity.id,
    'company_id', v_access.company_id,
    'role', v_access.role
  );
END;
$$;

REVOKE ALL ON FUNCTION private.activate_invitation_atomic(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.activate_invitation_atomic(text, uuid, text) TO service_role;

-- ── 11. Explicit Non-Overlapping Per-Operation RLS Policies ──────────────────

-- 11.1 public.workspaces
DROP POLICY IF EXISTS workspaces_select_scoped ON public.workspaces;
DROP POLICY IF EXISTS workspaces_insert_scoped ON public.workspaces;
DROP POLICY IF EXISTS workspaces_update_scoped ON public.workspaces;
DROP POLICY IF EXISTS workspaces_delete_scoped ON public.workspaces;

CREATE POLICY workspaces_select_scoped ON public.workspaces
  FOR SELECT TO authenticated
  USING (public.has_active_workspace_access(auth.uid(), id));

CREATE POLICY workspaces_insert_scoped ON public.workspaces
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_approved_user(auth.uid())
    AND owner_user_id = auth.uid()
  );

CREATE POLICY workspaces_update_scoped ON public.workspaces
  FOR UPDATE TO authenticated
  USING (
    public.is_active_approved_user(auth.uid())
    AND owner_user_id = auth.uid()
  )
  WITH CHECK (owner_user_id = auth.uid());

CREATE POLICY workspaces_delete_scoped ON public.workspaces
  FOR DELETE TO authenticated
  USING (false);

-- 11.2 public.workspace_memberships (read-only for authenticated, managed via private trigger/service_role)
DROP POLICY IF EXISTS workspace_memberships_self_or_admin_read ON public.workspace_memberships;
DROP POLICY IF EXISTS workspace_memberships_admin_write ON public.workspace_memberships;
DROP POLICY IF EXISTS workspace_memberships_select_scoped ON public.workspace_memberships;
DROP POLICY IF EXISTS workspace_memberships_insert_denied ON public.workspace_memberships;
DROP POLICY IF EXISTS workspace_memberships_update_denied ON public.workspace_memberships;
DROP POLICY IF EXISTS workspace_memberships_delete_denied ON public.workspace_memberships;

CREATE POLICY workspace_memberships_select_scoped ON public.workspace_memberships
  FOR SELECT TO authenticated
  USING (
    public.is_active_approved_user(auth.uid())
    AND (
      user_id = auth.uid()
      OR public.can_create_company_in_workspace(auth.uid(), workspace_id)
    )
  );

CREATE POLICY workspace_memberships_insert_denied ON public.workspace_memberships
  FOR INSERT TO authenticated WITH CHECK (false);

CREATE POLICY workspace_memberships_update_denied ON public.workspace_memberships
  FOR UPDATE TO authenticated USING (false) WITH CHECK (false);

CREATE POLICY workspace_memberships_delete_denied ON public.workspace_memberships
  FOR DELETE TO authenticated USING (false);

-- 11.3 public.legacy_migration_audit
DROP POLICY IF EXISTS legacy_migration_audit_select_scoped ON public.legacy_migration_audit;
CREATE POLICY legacy_migration_audit_select_scoped ON public.legacy_migration_audit
  FOR SELECT TO authenticated
  USING (
    public.is_active_approved_user(auth.uid())
    AND (
      (workspace_id IS NOT NULL AND public.can_create_company_in_workspace(auth.uid(), workspace_id))
      OR (workspace_id IS NULL AND EXISTS (SELECT 1 FROM public.workspaces w WHERE w.owner_user_id = auth.uid()))
    )
  );

-- 11.4 public.companies (Drop FOR ALL and overlapping policies!)
DROP POLICY IF EXISTS companies_workspace_read ON public.companies;
DROP POLICY IF EXISTS companies_data_admin_write ON public.companies;
DROP POLICY IF EXISTS companies_select_scoped ON public.companies;
DROP POLICY IF EXISTS companies_insert_scoped ON public.companies;
DROP POLICY IF EXISTS companies_update_scoped ON public.companies;
DROP POLICY IF EXISTS companies_delete_scoped ON public.companies;

CREATE POLICY companies_select_scoped ON public.companies
  FOR SELECT TO authenticated
  USING (public.can_access_company(auth.uid(), id, false));

CREATE POLICY companies_insert_scoped ON public.companies
  FOR INSERT TO authenticated
  WITH CHECK (public.can_create_company_in_workspace(auth.uid(), workspace_id));

CREATE POLICY companies_update_scoped ON public.companies
  FOR UPDATE TO authenticated
  USING (
    public.can_create_company_in_workspace(auth.uid(), workspace_id)
    OR (
      public.can_access_company(auth.uid(), id, true)
      AND EXISTS (
        SELECT 1
        FROM private.approved_identities ai
        JOIN private.company_access ca ON ca.identity_id = ai.id
        WHERE ai.auth_user_id = auth.uid()
          AND ai.status = 'active'
          AND ai.disabled_at IS NULL
          AND ca.company_id = companies.id
          AND ca.workspace_role IN ('data_admin', 'approver')
          AND ca.status = 'active'
          AND ca.revoked_at IS NULL
          AND ca.starts_at <= now()
          AND (ca.expires_at IS NULL OR ca.expires_at > now())
      )
    )
  )
  WITH CHECK (
    public.has_active_workspace_access(auth.uid(), workspace_id)
    AND (
      public.can_create_company_in_workspace(auth.uid(), workspace_id)
      OR (
        public.can_access_company(auth.uid(), id, true)
        AND EXISTS (
          SELECT 1
          FROM private.approved_identities ai
          JOIN private.company_access ca ON ca.identity_id = ai.id
          WHERE ai.auth_user_id = auth.uid()
            AND ai.status = 'active'
            AND ai.disabled_at IS NULL
            AND ca.company_id = companies.id
            AND ca.workspace_role IN ('data_admin', 'approver')
            AND ca.status = 'active'
            AND ca.revoked_at IS NULL
            AND ca.starts_at <= now()
            AND (ca.expires_at IS NULL OR ca.expires_at > now())
        )
      )
    )
  );

CREATE POLICY companies_delete_scoped ON public.companies
  FOR DELETE TO authenticated
  USING (
    public.can_create_company_in_workspace(auth.uid(), workspace_id)
    AND (
      EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = companies.workspace_id AND w.owner_user_id = auth.uid())
      OR public.has_active_workspace_access(auth.uid(), workspace_id, ARRAY['data_admin']::public.workspace_role[])
    )
  );

-- 11.5 public.clients (Drop USING(true) FOR ALL policy!)
DROP POLICY IF EXISTS clients_authenticated_rw ON public.clients;
DROP POLICY IF EXISTS clients_select_scoped ON public.clients;
DROP POLICY IF EXISTS clients_insert_scoped ON public.clients;
DROP POLICY IF EXISTS clients_update_scoped ON public.clients;
DROP POLICY IF EXISTS clients_delete_scoped ON public.clients;

CREATE POLICY clients_select_scoped ON public.clients
  FOR SELECT TO authenticated
  USING (
    (
      workspace_id IS NOT NULL
      AND public.has_active_workspace_access(auth.uid(), workspace_id)
      AND (
        public.can_create_company_in_workspace(auth.uid(), workspace_id)
        OR EXISTS (
          SELECT 1 FROM public.company_client_links l
          WHERE l.client_id = clients.id
            AND public.can_access_company(auth.uid(), l.company_id, false)
        )
      )
    )
    OR (
      workspace_id IS NULL
      AND public.is_active_approved_user(auth.uid())
      AND EXISTS (SELECT 1 FROM public.workspaces w WHERE w.owner_user_id = auth.uid())
    )
  );

CREATE POLICY clients_insert_scoped ON public.clients
  FOR INSERT TO authenticated
  WITH CHECK (
    workspace_id IS NOT NULL
    AND public.has_active_workspace_access(
      auth.uid(),
      workspace_id,
      ARRAY['pricing_engineer','approver','data_admin']::public.workspace_role[]
    )
  );

CREATE POLICY clients_update_scoped ON public.clients
  FOR UPDATE TO authenticated
  USING (
    (
      workspace_id IS NOT NULL
      AND public.has_active_workspace_access(
        auth.uid(),
        workspace_id,
        ARRAY['pricing_engineer','approver','data_admin']::public.workspace_role[]
      )
      AND (
        public.can_create_company_in_workspace(auth.uid(), workspace_id)
        OR EXISTS (
          SELECT 1 FROM public.company_client_links l
          WHERE l.client_id = clients.id
            AND public.can_access_company(auth.uid(), l.company_id, true)
        )
      )
    )
    OR (
      workspace_id IS NULL
      AND public.is_active_approved_user(auth.uid())
      AND EXISTS (SELECT 1 FROM public.workspaces w WHERE w.owner_user_id = auth.uid())
    )
  )
  WITH CHECK (
    workspace_id IS NOT NULL
    AND public.has_active_workspace_access(
      auth.uid(),
      workspace_id,
      ARRAY['pricing_engineer','approver','data_admin']::public.workspace_role[]
    )
  );

CREATE POLICY clients_delete_scoped ON public.clients
  FOR DELETE TO authenticated
  USING (
    workspace_id IS NOT NULL
    AND public.can_create_company_in_workspace(auth.uid(), workspace_id)
  );

-- 11.6 public.company_client_links
DROP POLICY IF EXISTS company_client_links_workspace_read ON public.company_client_links;
DROP POLICY IF EXISTS company_client_links_data_admin_write ON public.company_client_links;
DROP POLICY IF EXISTS company_client_links_select_scoped ON public.company_client_links;
DROP POLICY IF EXISTS company_client_links_insert_scoped ON public.company_client_links;
DROP POLICY IF EXISTS company_client_links_update_scoped ON public.company_client_links;
DROP POLICY IF EXISTS company_client_links_delete_scoped ON public.company_client_links;

CREATE POLICY company_client_links_select_scoped ON public.company_client_links
  FOR SELECT TO authenticated
  USING (public.can_access_company(auth.uid(), company_id, false));

CREATE POLICY company_client_links_insert_scoped ON public.company_client_links
  FOR INSERT TO authenticated
  WITH CHECK (
    public.can_access_company(auth.uid(), company_id, true)
    AND EXISTS (
      SELECT 1 FROM public.companies c
      WHERE c.id = company_client_links.company_id
        AND c.workspace_id = company_client_links.workspace_id
    )
    AND EXISTS (
      SELECT 1 FROM public.clients cl
      WHERE cl.id = company_client_links.client_id
        AND cl.workspace_id = company_client_links.workspace_id
    )
  );

CREATE POLICY company_client_links_update_scoped ON public.company_client_links
  FOR UPDATE TO authenticated
  USING (public.can_access_company(auth.uid(), company_id, true))
  WITH CHECK (public.can_access_company(auth.uid(), company_id, true));

CREATE POLICY company_client_links_delete_scoped ON public.company_client_links
  FOR DELETE TO authenticated
  USING (public.can_access_company(auth.uid(), company_id, true));

-- 11.7 public.projects
DROP POLICY IF EXISTS own_projects ON public.projects;
DROP POLICY IF EXISTS projects_select_scoped ON public.projects;
DROP POLICY IF EXISTS projects_insert_scoped ON public.projects;
DROP POLICY IF EXISTS projects_update_scoped ON public.projects;
DROP POLICY IF EXISTS projects_delete_scoped ON public.projects;

CREATE POLICY projects_select_scoped ON public.projects
  FOR SELECT TO authenticated
  USING (public.can_access_project(auth.uid(), id, false));

CREATE POLICY projects_insert_scoped ON public.projects
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id IS NOT NULL
    AND public.can_access_company(auth.uid(), company_id, true)
  );

CREATE POLICY projects_update_scoped ON public.projects
  FOR UPDATE TO authenticated
  USING (public.can_access_project(auth.uid(), id, true))
  WITH CHECK (
    (company_id IS NULL AND public.can_create_company_in_workspace(auth.uid(), workspace_id))
    OR (company_id IS NOT NULL AND public.can_access_company(auth.uid(), company_id, true))
  );

CREATE POLICY projects_delete_scoped ON public.projects
  FOR DELETE TO authenticated
  USING (public.can_access_project(auth.uid(), id, true));

-- 11.8 public.resources
DROP POLICY IF EXISTS own_resources ON public.resources;
DROP POLICY IF EXISTS resources_select_scoped ON public.resources;
DROP POLICY IF EXISTS resources_insert_scoped ON public.resources;
DROP POLICY IF EXISTS resources_update_scoped ON public.resources;
DROP POLICY IF EXISTS resources_delete_scoped ON public.resources;

CREATE POLICY resources_select_scoped ON public.resources
  FOR SELECT TO authenticated
  USING (
    CASE
      WHEN company_id IS NOT NULL THEN public.can_access_company(auth.uid(), company_id, false)
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, false)
      ELSE public.has_active_workspace_access(auth.uid(), workspace_id)
    END
  );

CREATE POLICY resources_insert_scoped ON public.resources
  FOR INSERT TO authenticated
  WITH CHECK (
    CASE
      WHEN company_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.companies c
        WHERE c.id = resources.company_id
          AND c.workspace_id = resources.workspace_id
          AND public.can_access_company(auth.uid(), resources.company_id, true)
      )
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  );

CREATE POLICY resources_update_scoped ON public.resources
  FOR UPDATE TO authenticated
  USING (
    CASE
      WHEN company_id IS NOT NULL THEN public.can_access_company(auth.uid(), company_id, true)
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  )
  WITH CHECK (
    CASE
      WHEN company_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.companies c
        WHERE c.id = resources.company_id
          AND c.workspace_id = resources.workspace_id
          AND public.can_access_company(auth.uid(), resources.company_id, true)
      )
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  );

CREATE POLICY resources_delete_scoped ON public.resources
  FOR DELETE TO authenticated
  USING (
    CASE
      WHEN company_id IS NOT NULL THEN public.can_access_company(auth.uid(), company_id, true)
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  );

-- 11.9 public.supplier_quotes
DROP POLICY IF EXISTS supplier_quotes_scoped_read ON public.supplier_quotes;
DROP POLICY IF EXISTS supplier_quotes_scoped_write ON public.supplier_quotes;
DROP POLICY IF EXISTS supplier_quotes_select_scoped ON public.supplier_quotes;
DROP POLICY IF EXISTS supplier_quotes_insert_scoped ON public.supplier_quotes;
DROP POLICY IF EXISTS supplier_quotes_update_scoped ON public.supplier_quotes;
DROP POLICY IF EXISTS supplier_quotes_delete_scoped ON public.supplier_quotes;

CREATE POLICY supplier_quotes_select_scoped ON public.supplier_quotes
  FOR SELECT TO authenticated
  USING (
    CASE
      WHEN company_id IS NOT NULL THEN public.can_access_company(auth.uid(), company_id, false)
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, false)
      ELSE public.has_active_workspace_access(auth.uid(), workspace_id)
    END
  );

CREATE POLICY supplier_quotes_insert_scoped ON public.supplier_quotes
  FOR INSERT TO authenticated
  WITH CHECK (
    CASE
      WHEN company_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.companies c
        WHERE c.id = supplier_quotes.company_id
          AND c.workspace_id = supplier_quotes.workspace_id
          AND public.can_access_company(auth.uid(), supplier_quotes.company_id, true)
      )
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  );

CREATE POLICY supplier_quotes_update_scoped ON public.supplier_quotes
  FOR UPDATE TO authenticated
  USING (
    CASE
      WHEN company_id IS NOT NULL THEN public.can_access_company(auth.uid(), company_id, true)
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  )
  WITH CHECK (
    CASE
      WHEN company_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.companies c
        WHERE c.id = supplier_quotes.company_id
          AND c.workspace_id = supplier_quotes.workspace_id
          AND public.can_access_company(auth.uid(), supplier_quotes.company_id, true)
      )
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  );

CREATE POLICY supplier_quotes_delete_scoped ON public.supplier_quotes
  FOR DELETE TO authenticated
  USING (
    CASE
      WHEN company_id IS NOT NULL THEN public.can_access_company(auth.uid(), company_id, true)
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE public.can_create_company_in_workspace(auth.uid(), workspace_id)
    END
  );

-- 11.10 public.supplier_quote_items (inherits strictly from parent supplier_quotes)
DROP POLICY IF EXISTS supplier_quote_items_scoped_all ON public.supplier_quote_items;
DROP POLICY IF EXISTS supplier_quote_items_select_scoped ON public.supplier_quote_items;
DROP POLICY IF EXISTS supplier_quote_items_insert_scoped ON public.supplier_quote_items;
DROP POLICY IF EXISTS supplier_quote_items_update_scoped ON public.supplier_quote_items;
DROP POLICY IF EXISTS supplier_quote_items_delete_scoped ON public.supplier_quote_items;

CREATE POLICY supplier_quote_items_select_scoped ON public.supplier_quote_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.supplier_quotes sq
      WHERE sq.id = supplier_quote_items.quote_id
        AND (
          CASE
            WHEN sq.company_id IS NOT NULL THEN public.can_access_company(auth.uid(), sq.company_id, false)
            WHEN sq.project_id IS NOT NULL THEN public.can_access_project(auth.uid(), sq.project_id, false)
            ELSE public.has_active_workspace_access(auth.uid(), sq.workspace_id)
          END
        )
    )
  );

CREATE POLICY supplier_quote_items_insert_scoped ON public.supplier_quote_items
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.supplier_quotes sq
      WHERE sq.id = supplier_quote_items.quote_id
        AND (
          CASE
            WHEN sq.company_id IS NOT NULL THEN public.can_access_company(auth.uid(), sq.company_id, true)
            WHEN sq.project_id IS NOT NULL THEN public.can_access_project(auth.uid(), sq.project_id, true)
            ELSE public.can_create_company_in_workspace(auth.uid(), sq.workspace_id)
          END
        )
    )
  );

CREATE POLICY supplier_quote_items_update_scoped ON public.supplier_quote_items
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.supplier_quotes sq
      WHERE sq.id = supplier_quote_items.quote_id
        AND (
          CASE
            WHEN sq.company_id IS NOT NULL THEN public.can_access_company(auth.uid(), sq.company_id, true)
            WHEN sq.project_id IS NOT NULL THEN public.can_access_project(auth.uid(), sq.project_id, true)
            ELSE public.can_create_company_in_workspace(auth.uid(), sq.workspace_id)
          END
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.supplier_quotes sq
      WHERE sq.id = supplier_quote_items.quote_id
        AND (
          CASE
            WHEN sq.company_id IS NOT NULL THEN public.can_access_company(auth.uid(), sq.company_id, true)
            WHEN sq.project_id IS NOT NULL THEN public.can_access_project(auth.uid(), sq.project_id, true)
            ELSE public.can_create_company_in_workspace(auth.uid(), sq.workspace_id)
          END
        )
    )
  );

CREATE POLICY supplier_quote_items_delete_scoped ON public.supplier_quote_items
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.supplier_quotes sq
      WHERE sq.id = supplier_quote_items.quote_id
        AND (
          CASE
            WHEN sq.company_id IS NOT NULL THEN public.can_access_company(auth.uid(), sq.company_id, true)
            WHEN sq.project_id IS NOT NULL THEN public.can_access_project(auth.uid(), sq.project_id, true)
            ELSE public.can_create_company_in_workspace(auth.uid(), sq.workspace_id)
          END
        )
    )
  );

-- 11.11 public.tenders
DROP POLICY IF EXISTS own_tenders ON public.tenders;
DROP POLICY IF EXISTS tenders_select_scoped ON public.tenders;
DROP POLICY IF EXISTS tenders_insert_scoped ON public.tenders;
DROP POLICY IF EXISTS tenders_update_scoped ON public.tenders;
DROP POLICY IF EXISTS tenders_delete_scoped ON public.tenders;

CREATE POLICY tenders_select_scoped ON public.tenders
  FOR SELECT TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, false));

CREATE POLICY tenders_insert_scoped ON public.tenders
  FOR INSERT TO authenticated
  WITH CHECK (public.can_access_project(auth.uid(), project_id, true));

CREATE POLICY tenders_update_scoped ON public.tenders
  FOR UPDATE TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, true))
  WITH CHECK (public.can_access_project(auth.uid(), project_id, true));

CREATE POLICY tenders_delete_scoped ON public.tenders
  FOR DELETE TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, true));

-- 11.12 public.tender_transitions
DROP POLICY IF EXISTS own_tender_transitions ON public.tender_transitions;
DROP POLICY IF EXISTS tender_transitions_select_scoped ON public.tender_transitions;
DROP POLICY IF EXISTS tender_transitions_insert_scoped ON public.tender_transitions;
DROP POLICY IF EXISTS tender_transitions_update_scoped ON public.tender_transitions;
DROP POLICY IF EXISTS tender_transitions_delete_scoped ON public.tender_transitions;

CREATE POLICY tender_transitions_select_scoped ON public.tender_transitions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenders t
      WHERE t.id = tender_transitions.tender_id
        AND public.can_access_project(auth.uid(), t.project_id, false)
    )
  );

CREATE POLICY tender_transitions_insert_scoped ON public.tender_transitions
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenders t
      WHERE t.id = tender_transitions.tender_id
        AND public.can_access_project(auth.uid(), t.project_id, true)
    )
  );

CREATE POLICY tender_transitions_update_scoped ON public.tender_transitions
  FOR UPDATE TO authenticated USING (false) WITH CHECK (false);

CREATE POLICY tender_transitions_delete_scoped ON public.tender_transitions
  FOR DELETE TO authenticated USING (false);

-- 11.13 public.tender_submissions
DROP POLICY IF EXISTS tender_submissions_read ON public.tender_submissions;
DROP POLICY IF EXISTS tender_submissions_approver_insert ON public.tender_submissions;
DROP POLICY IF EXISTS tender_submissions_select_scoped ON public.tender_submissions;
DROP POLICY IF EXISTS tender_submissions_insert_scoped ON public.tender_submissions;
DROP POLICY IF EXISTS tender_submissions_update_denied ON public.tender_submissions;
DROP POLICY IF EXISTS tender_submissions_delete_denied ON public.tender_submissions;

CREATE POLICY tender_submissions_select_scoped ON public.tender_submissions
  FOR SELECT TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, false));

CREATE POLICY tender_submissions_insert_scoped ON public.tender_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    public.can_access_project(auth.uid(), project_id, true)
    AND EXISTS (
      SELECT 1
      FROM public.projects p
      JOIN public.workspaces w ON w.id = p.workspace_id
      WHERE p.id = tender_submissions.project_id
        AND (
          w.owner_user_id = auth.uid()
          OR EXISTS (
            SELECT 1
            FROM private.approved_identities ai
            JOIN private.workspace_memberships wm ON wm.identity_id = ai.id
            WHERE ai.auth_user_id = auth.uid()
              AND ai.status = 'active'
              AND ai.disabled_at IS NULL
              AND wm.workspace_id = p.workspace_id
              AND wm.scope_mode = 'all_companies'
              AND wm.workspace_role IN ('approver', 'data_admin')
              AND wm.status = 'active'
              AND wm.revoked_at IS NULL
              AND wm.starts_at <= now()
              AND (wm.expires_at IS NULL OR wm.expires_at > now())
          )
          OR (
            p.company_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM private.approved_identities ai
              JOIN private.company_access ca ON ca.identity_id = ai.id
              WHERE ai.auth_user_id = auth.uid()
                AND ai.status = 'active'
                AND ai.disabled_at IS NULL
                AND ca.company_id = p.company_id
                AND ca.workspace_role IN ('approver', 'data_admin')
                AND ca.status = 'active'
                AND ca.revoked_at IS NULL
                AND ca.starts_at <= now()
                AND (ca.expires_at IS NULL OR ca.expires_at > now())
            )
          )
        )
    )
  );

CREATE POLICY tender_submissions_update_denied ON public.tender_submissions
  FOR UPDATE TO authenticated USING (false) WITH CHECK (false);

CREATE POLICY tender_submissions_delete_denied ON public.tender_submissions
  FOR DELETE TO authenticated USING (false);

-- 11.14 public.boq_items
DROP POLICY IF EXISTS own_boq ON public.boq_items;
DROP POLICY IF EXISTS boq_items_select_scoped ON public.boq_items;
DROP POLICY IF EXISTS boq_items_insert_scoped ON public.boq_items;
DROP POLICY IF EXISTS boq_items_update_scoped ON public.boq_items;
DROP POLICY IF EXISTS boq_items_delete_scoped ON public.boq_items;

CREATE POLICY boq_items_select_scoped ON public.boq_items
  FOR SELECT TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, false)
      ELSE (user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
    END
  );

CREATE POLICY boq_items_insert_scoped ON public.boq_items
  FOR INSERT TO authenticated
  WITH CHECK (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE (user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
    END
  );

CREATE POLICY boq_items_update_scoped ON public.boq_items
  FOR UPDATE TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE (user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
    END
  )
  WITH CHECK (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE (user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
    END
  );

CREATE POLICY boq_items_delete_scoped ON public.boq_items
  FOR DELETE TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE (user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
    END
  );

-- 11.15 public.price_analysis_items
DROP POLICY IF EXISTS own_pa ON public.price_analysis_items;
DROP POLICY IF EXISTS price_analysis_items_select_scoped ON public.price_analysis_items;
DROP POLICY IF EXISTS price_analysis_items_insert_scoped ON public.price_analysis_items;
DROP POLICY IF EXISTS price_analysis_items_update_scoped ON public.price_analysis_items;
DROP POLICY IF EXISTS price_analysis_items_delete_scoped ON public.price_analysis_items;

CREATE POLICY price_analysis_items_select_scoped ON public.price_analysis_items
  FOR SELECT TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, false)
      ELSE EXISTS (
        SELECT 1 FROM public.boq_items b
        WHERE b.id = price_analysis_items.boq_item_id
          AND (
            (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, false))
            OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
          )
      )
    END
  );

CREATE POLICY price_analysis_items_insert_scoped ON public.price_analysis_items
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_items b
      WHERE b.id = price_analysis_items.boq_item_id
        AND (
          (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
          OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY price_analysis_items_update_scoped ON public.price_analysis_items
  FOR UPDATE TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE EXISTS (
        SELECT 1 FROM public.boq_items b
        WHERE b.id = price_analysis_items.boq_item_id
          AND (
            (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
            OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
          )
      )
    END
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_items b
      WHERE b.id = price_analysis_items.boq_item_id
        AND (
          (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
          OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY price_analysis_items_delete_scoped ON public.price_analysis_items
  FOR DELETE TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE EXISTS (
        SELECT 1 FROM public.boq_items b
        WHERE b.id = price_analysis_items.boq_item_id
          AND (
            (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
            OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
          )
      )
    END
  );

-- 11.16 public.price_analysis_markup
DROP POLICY IF EXISTS own_markup ON public.price_analysis_markup;
DROP POLICY IF EXISTS price_analysis_markup_select_scoped ON public.price_analysis_markup;
DROP POLICY IF EXISTS price_analysis_markup_insert_scoped ON public.price_analysis_markup;
DROP POLICY IF EXISTS price_analysis_markup_update_scoped ON public.price_analysis_markup;
DROP POLICY IF EXISTS price_analysis_markup_delete_scoped ON public.price_analysis_markup;

CREATE POLICY price_analysis_markup_select_scoped ON public.price_analysis_markup
  FOR SELECT TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, false)
      ELSE EXISTS (
        SELECT 1 FROM public.boq_items b
        WHERE b.id = price_analysis_markup.boq_item_id
          AND (
            (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, false))
            OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
          )
      )
    END
  );

CREATE POLICY price_analysis_markup_insert_scoped ON public.price_analysis_markup
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_items b
      WHERE b.id = price_analysis_markup.boq_item_id
        AND (
          (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
          OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY price_analysis_markup_update_scoped ON public.price_analysis_markup
  FOR UPDATE TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE EXISTS (
        SELECT 1 FROM public.boq_items b
        WHERE b.id = price_analysis_markup.boq_item_id
          AND (
            (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
            OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
          )
      )
    END
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_items b
      WHERE b.id = price_analysis_markup.boq_item_id
        AND (
          (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
          OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
        )
    )
  );

CREATE POLICY price_analysis_markup_delete_scoped ON public.price_analysis_markup
  FOR DELETE TO authenticated
  USING (
    CASE
      WHEN project_id IS NOT NULL THEN public.can_access_project(auth.uid(), project_id, true)
      ELSE EXISTS (
        SELECT 1 FROM public.boq_items b
        WHERE b.id = price_analysis_markup.boq_item_id
          AND (
            (b.project_id IS NOT NULL AND public.can_access_project(auth.uid(), b.project_id, true))
            OR (b.project_id IS NULL AND b.user_id = auth.uid() AND public.is_active_approved_user(auth.uid()))
          )
      )
    END
  );

-- 11.17 public.project_files
DROP POLICY IF EXISTS own_files ON public.project_files;
DROP POLICY IF EXISTS project_files_select_scoped ON public.project_files;
DROP POLICY IF EXISTS project_files_insert_scoped ON public.project_files;
DROP POLICY IF EXISTS project_files_update_scoped ON public.project_files;
DROP POLICY IF EXISTS project_files_delete_scoped ON public.project_files;

CREATE POLICY project_files_select_scoped ON public.project_files
  FOR SELECT TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, false));

CREATE POLICY project_files_insert_scoped ON public.project_files
  FOR INSERT TO authenticated
  WITH CHECK (public.can_access_project(auth.uid(), project_id, true));

CREATE POLICY project_files_update_scoped ON public.project_files
  FOR UPDATE TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, true))
  WITH CHECK (public.can_access_project(auth.uid(), project_id, true));

CREATE POLICY project_files_delete_scoped ON public.project_files
  FOR DELETE TO authenticated
  USING (public.can_access_project(auth.uid(), project_id, true));

-- ── 12. Atomic Workspace, Client, Linking, Archiving & Hardened RPCs ───────

-- 12.1 get_or_bootstrap_my_workspace()
CREATE OR REPLACE FUNCTION public.get_or_bootstrap_my_workspace()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_identity record;
  v_ws public.workspaces%ROWTYPE;
  v_scope_mode text := 'scoped_companies';
  v_role text := 'pricing_engineer';
  v_can_create boolean := false;
  v_allowed_companies jsonb := '[]'::jsonb;
  v_new_ws_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  SELECT id, email_raw, status, disabled_at
    INTO v_identity
    FROM private.approved_identities
   WHERE auth_user_id = v_uid
     AND status = 'active'
     AND disabled_at IS NULL;

  IF NOT FOUND OR NOT public.is_active_approved_user(v_uid) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: User is not an active approved account.';
  END IF;

  -- Priority 1: Owned workspace
  SELECT w.* INTO v_ws
    FROM public.workspaces w
   WHERE w.owner_user_id = v_uid
   ORDER BY w.created_at ASC
   LIMIT 1;

  -- Priority 2: Active workspace_memberships (preferring all_companies)
  IF NOT FOUND THEN
    SELECT w.*
      INTO v_ws
      FROM private.workspace_memberships wm
      JOIN public.workspaces w ON w.id = wm.workspace_id
     WHERE wm.identity_id = v_identity.id
       AND wm.status = 'active'
       AND wm.revoked_at IS NULL
       AND wm.starts_at <= now()
       AND (wm.expires_at IS NULL OR wm.expires_at > now())
     ORDER BY (wm.scope_mode = 'all_companies') DESC, wm.created_at ASC
     LIMIT 1;
  END IF;

  -- Priority 3: Active company_access -> company.workspace_id
  IF NOT FOUND THEN
    SELECT w.*
      INTO v_ws
      FROM private.company_access ca
      JOIN public.companies c ON c.id = ca.company_id
      JOIN public.workspaces w ON w.id = c.workspace_id
     WHERE ca.identity_id = v_identity.id
       AND ca.status = 'active'
       AND ca.revoked_at IS NULL
       AND ca.starts_at <= now()
       AND (ca.expires_at IS NULL OR ca.expires_at > now())
     ORDER BY ca.created_at ASC
     LIMIT 1;
  END IF;

  -- Bootstrap personal workspace if none exists yet
  IF v_ws.id IS NULL THEN
    v_new_ws_id := gen_random_uuid();
    INSERT INTO public.workspaces (id, name, owner_user_id, mode)
    VALUES (v_new_ws_id, 'مساحة عملي', v_uid, 'freelance')
    RETURNING * INTO v_ws;

    INSERT INTO private.workspace_memberships (
      identity_id, workspace_id, workspace_role, scope_mode, status
    ) VALUES (
      v_identity.id, v_ws.id, 'data_admin', 'all_companies', 'active'
    )
    ON CONFLICT (identity_id, workspace_id) DO UPDATE
      SET scope_mode = 'all_companies',
          status = 'active',
          revoked_at = NULL,
          updated_at = now();
  END IF;

  IF v_ws.owner_user_id = v_uid THEN
    v_scope_mode := 'all_companies';
    v_role := 'data_admin';
    v_can_create := true;
  ELSE
    SELECT wm.scope_mode, wm.workspace_role::text
      INTO v_scope_mode, v_role
      FROM private.workspace_memberships wm
     WHERE wm.identity_id = v_identity.id
       AND wm.workspace_id = v_ws.id
       AND wm.status = 'active'
       AND wm.revoked_at IS NULL
       AND wm.starts_at <= now()
       AND (wm.expires_at IS NULL OR wm.expires_at > now())
     LIMIT 1;

    v_scope_mode := COALESCE(v_scope_mode, 'scoped_companies');
    v_role := COALESCE(v_role, 'pricing_engineer');
    v_can_create := public.can_create_company_in_workspace(v_uid, v_ws.id);
  END IF;

  SELECT COALESCE(jsonb_agg(c.id ORDER BY c.name ASC), '[]'::jsonb)
    INTO v_allowed_companies
    FROM public.companies c
   WHERE c.workspace_id = v_ws.id
     AND c.archived_at IS NULL
     AND public.can_access_company(v_uid, c.id, false);

  RETURN jsonb_build_object(
    'workspace_id', v_ws.id,
    'workspace_name', v_ws.name,
    'mode', v_ws.mode,
    'owner_user_id', v_ws.owner_user_id,
    'is_owner', (v_ws.owner_user_id = v_uid),
    'can_create_company', v_can_create,
    'scope_mode', v_scope_mode,
    'role', v_role,
    'allowed_company_ids', v_allowed_companies
  );
END;
$$;

-- 12.2 create_client_with_company_link_atomic(...)
CREATE OR REPLACE FUNCTION public.create_client_with_company_link_atomic(
  p_workspace_id uuid,
  p_company_id uuid,
  p_code text,
  p_name text,
  p_type text DEFAULT 'government',
  p_sector text DEFAULT NULL,
  p_contacts jsonb DEFAULT '[]'::jsonb,
  p_notes text DEFAULT NULL,
  p_contact_name text DEFAULT NULL,
  p_contact_email text DEFAULT NULL,
  p_contact_phone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_company_ws uuid;
  v_client public.clients%ROWTYPE;
  v_link public.company_client_links%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  IF NULLIF(btrim(p_name), '') IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Client name is required.';
  END IF;

  SELECT workspace_id INTO v_company_ws
    FROM public.companies
   WHERE id = p_company_id AND archived_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND: Target company (%) not found or archived.', p_company_id;
  END IF;

  IF v_company_ws <> p_workspace_id THEN
    RAISE EXCEPTION 'WORKSPACE_MISMATCH: Company (%) does not belong to workspace (%).', p_company_id, p_workspace_id;
  END IF;

  IF NOT public.can_access_company(v_uid, p_company_id, true) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: Caller lacks write access to company (%).', p_company_id;
  END IF;

  INSERT INTO public.clients (
    workspace_id, code, name, type, sector, status, contacts, notes
  ) VALUES (
    p_workspace_id,
    COALESCE(NULLIF(btrim(p_code), ''), 'CL-' || upper(substring(replace(gen_random_uuid()::text, '-', '') FROM 1 FOR 6))),
    btrim(p_name),
    COALESCE(NULLIF(btrim(p_type), ''), 'government'),
    NULLIF(btrim(p_sector), ''),
    'active',
    COALESCE(p_contacts, '[]'::jsonb),
    NULLIF(btrim(p_notes), '')
  )
  RETURNING * INTO v_client;

  INSERT INTO public.company_client_links (
    workspace_id, company_id, client_id, contact_name, contact_email, contact_phone
  ) VALUES (
    p_workspace_id,
    p_company_id,
    v_client.id,
    NULLIF(btrim(p_contact_name), ''),
    NULLIF(btrim(p_contact_email), ''),
    NULLIF(btrim(p_contact_phone), '')
  )
  RETURNING * INTO v_link;

  RETURN jsonb_build_object(
    'client', to_jsonb(v_client),
    'link', to_jsonb(v_link)
  );
END;
$$;

-- 12.3 link_legacy_project_atomic(p_project_id, p_company_id, p_client_id)
CREATE OR REPLACE FUNCTION public.link_legacy_project_atomic(
  p_project_id uuid,
  p_company_id uuid,
  p_client_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_project public.projects%ROWTYPE;
  v_company public.companies%ROWTYPE;
  v_client public.clients%ROWTYPE;
  v_link public.company_client_links%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  IF NOT public.can_access_project(v_uid, p_project_id, true) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: Caller lacks write access to project (%).', p_project_id;
  END IF;

  IF NOT public.can_access_company(v_uid, p_company_id, true) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: Caller lacks write access to company (%).', p_company_id;
  END IF;

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROJECT_NOT_FOUND: Project (%) not found.', p_project_id;
  END IF;

  SELECT * INTO v_company FROM public.companies WHERE id = p_company_id;
  IF NOT FOUND OR v_company.workspace_id <> v_project.workspace_id THEN
    RAISE EXCEPTION 'WORKSPACE_MISMATCH: Company (%) does not belong to project workspace (%).', p_company_id, v_project.workspace_id;
  END IF;

  SELECT * INTO v_client FROM public.clients WHERE id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: Client (%) not found.', p_client_id;
  END IF;

  IF v_client.workspace_id IS NULL THEN
    UPDATE public.clients
    SET workspace_id = v_project.workspace_id, updated_at = now()
    WHERE id = v_client.id
    RETURNING * INTO v_client;

    UPDATE public.legacy_migration_audit
    SET resolved_at = now(), resolved_by = v_uid
    WHERE record_type = 'entity_issue'
      AND entity_type = 'client'
      AND entity_id = v_client.id
      AND resolved_at IS NULL;
  ELSIF v_client.workspace_id <> v_project.workspace_id THEN
    RAISE EXCEPTION 'WORKSPACE_MISMATCH: Client (%) belongs to another workspace.', p_client_id;
  END IF;

  INSERT INTO public.company_client_links (workspace_id, company_id, client_id)
  VALUES (v_project.workspace_id, p_company_id, p_client_id)
  ON CONFLICT (workspace_id, company_id, client_id) DO UPDATE
    SET archived_at = NULL
  RETURNING * INTO v_link;

  UPDATE public.projects
  SET
    company_id = p_company_id,
    client_id = p_client_id,
    company_client_link_id = v_link.id,
    company_name = v_company.name,
    client_name = v_client.name,
    updated_at = now()
  WHERE id = p_project_id
  RETURNING * INTO v_project;

  UPDATE public.legacy_migration_audit
  SET resolved_at = now(), resolved_by = v_uid
  WHERE record_type = 'entity_issue'
    AND entity_type = 'project'
    AND entity_id = p_project_id
    AND resolved_at IS NULL;

  RETURN jsonb_build_object(
    'project', to_jsonb(v_project),
    'link', to_jsonb(v_link)
  );
END;
$$;

-- 12.4 archive_company_atomic(p_company_id) — Never clears resources/supplier_quotes company_id
CREATE OR REPLACE FUNCTION public.archive_company_atomic(
  p_company_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_company public.companies%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  SELECT * INTO v_company FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND: Company (%) not found.', p_company_id;
  END IF;

  IF NOT (
    public.can_create_company_in_workspace(v_uid, v_company.workspace_id)
    AND (
      EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = v_company.workspace_id AND w.owner_user_id = v_uid)
      OR public.has_active_workspace_access(v_uid, v_company.workspace_id, ARRAY['data_admin','approver']::public.workspace_role[])
    )
  ) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: Caller lacks permission to archive company (%).', p_company_id;
  END IF;

  UPDATE public.companies
  SET archived_at = COALESCE(archived_at, now()),
      updated_at = now()
  WHERE id = p_company_id
  RETURNING * INTO v_company;

  RETURN jsonb_build_object(
    'ok', true,
    'company', to_jsonb(v_company)
  );
END;
$$;

-- 12.5 Update submit_tender_version RPC authorization (preserve exact signature from 000007)
CREATE OR REPLACE FUNCTION public.submit_tender_version(
  p_tender_id uuid,
  p_project_id uuid,
  p_idempotency_key text,
  p_request_hash text DEFAULT NULL,
  p_estimate_version_id uuid DEFAULT NULL,
  p_staging_id uuid DEFAULT NULL,
  p_readiness_run_id uuid DEFAULT NULL,
  p_expected_row_version integer DEFAULT NULL,
  p_currency text DEFAULT 'SAR',
  p_pricing_policy text DEFAULT 'additive_v2',
  p_document_ref text DEFAULT NULL,
  p_vat_rate numeric DEFAULT 15,
  p_holds_snapshot jsonb DEFAULT '[]'::jsonb,
  p_qualifications jsonb DEFAULT '[]'::jsonb,
  p_fallback_items_snapshot jsonb DEFAULT '[]'::jsonb
)
RETURNS public.tender_submissions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing public.tender_submissions;
  v_authorized boolean := false;
  v_prev_status text := 'review';
  v_next_version integer := 1;
  v_inserted public.tender_submissions;
  v_est_ver public.estimate_versions;
  v_staging public.submission_stagings;
  v_readiness public.readiness_runs;
  v_ws_id uuid;
  v_server_item_count integer := 0;
  v_server_direct numeric := 0;
  v_server_selling numeric := 0;
  v_unpriced_count integer := 0;
  v_server_items jsonb := '[]'::jsonb;
  v_final_vat numeric;
  v_final_grand numeric;
  v_storage_exists boolean := false;
  v_resolved_doc_ref text;
  v_resolved_sha text;
  v_resolved_path text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required to submit tender version.';
  END IF;

  SELECT
    p.workspace_id,
    (
      public.can_access_project(v_uid, p.id, true)
      AND (
        w.owner_user_id = v_uid
        OR EXISTS (
          SELECT 1
          FROM private.approved_identities ai
          JOIN private.workspace_memberships wm ON wm.identity_id = ai.id
          WHERE ai.auth_user_id = v_uid
            AND ai.status = 'active'
            AND ai.disabled_at IS NULL
            AND wm.workspace_id = p.workspace_id
            AND wm.scope_mode = 'all_companies'
            AND wm.workspace_role IN ('approver', 'data_admin')
            AND wm.status = 'active'
            AND wm.revoked_at IS NULL
            AND wm.starts_at <= now()
            AND (wm.expires_at IS NULL OR wm.expires_at > now())
        )
        OR (
          p.company_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM private.approved_identities ai
            JOIN private.company_access ca ON ca.identity_id = ai.id
            WHERE ai.auth_user_id = v_uid
              AND ai.status = 'active'
              AND ai.disabled_at IS NULL
              AND ca.company_id = p.company_id
              AND ca.workspace_role IN ('approver', 'data_admin')
              AND ca.status = 'active'
              AND ca.revoked_at IS NULL
              AND ca.starts_at <= now()
              AND (ca.expires_at IS NULL OR ca.expires_at > now())
          )
        )
      )
    )
  INTO v_ws_id, v_authorized
  FROM public.projects p
  JOIN public.workspaces w ON w.id = p.workspace_id
  WHERE p.id = p_project_id;

  IF NOT COALESCE(v_authorized, false) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: Caller lacks project approval rights.';
  END IF;

  SELECT * INTO v_existing
  FROM public.tender_submissions
  WHERE tender_id = p_tender_id AND idempotency_key = p_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    IF p_request_hash IS NOT NULL AND v_existing.request_hash IS NOT NULL AND v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Idempotency key (%) already used with different submission payload.', p_idempotency_key;
    END IF;
    RETURN v_existing;
  END IF;

  SELECT status INTO v_prev_status
  FROM public.tenders
  WHERE id = p_tender_id AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Tender (%) not found under project (%).', p_tender_id, p_project_id;
  END IF;

  IF p_estimate_version_id IS NOT NULL THEN
    SELECT * INTO v_est_ver
    FROM public.estimate_versions
    WHERE id = p_estimate_version_id AND project_id = p_project_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'STALE_VERSION: Linked estimate version (%) not found.', p_estimate_version_id;
    END IF;
    IF v_est_ver.tender_id IS NOT NULL AND v_est_ver.tender_id <> p_tender_id THEN
      RAISE EXCEPTION 'SCOPE_MISMATCH: Estimate version does not belong to tender.';
    END IF;
    IF p_expected_row_version IS NOT NULL AND v_est_ver.row_version <> p_expected_row_version THEN
      RAISE EXCEPTION 'STALE_VERSION: Estimate version was modified concurrently (expected row_version %, actual %).', p_expected_row_version, v_est_ver.row_version;
    END IF;
  END IF;

  IF p_staging_id IS NOT NULL THEN
    SELECT * INTO v_staging
    FROM public.submission_stagings
    WHERE id = p_staging_id AND project_id = p_project_id AND tender_id = p_tender_id
    FOR UPDATE;

    IF NOT FOUND OR v_staging.status <> 'staged' THEN
      RAISE EXCEPTION 'STAGING_INVALID: Staging record (%) missing or no longer active.', p_staging_id;
    END IF;

    IF v_staging.storage_path NOT LIKE 'local://%' THEN
      SELECT EXISTS (
        SELECT 1 FROM storage.objects
        WHERE bucket_id = 'tender-documents' AND name = v_staging.storage_path
      ) INTO v_storage_exists;
      IF NOT v_storage_exists THEN
        RAISE EXCEPTION 'STORAGE_MISSING: Staged file (%) not found in private storage.', v_staging.storage_path;
      END IF;
    END IF;

    v_resolved_sha := v_staging.export_sha256;
    v_resolved_path := v_staging.storage_path;
    v_resolved_doc_ref := COALESCE(p_document_ref, 'SHA256:' || v_staging.export_sha256);
  ELSE
    v_resolved_doc_ref := p_document_ref;
  END IF;

  IF p_readiness_run_id IS NOT NULL THEN
    SELECT * INTO v_readiness
    FROM public.readiness_runs
    WHERE id = p_readiness_run_id AND project_id = p_project_id AND tender_id = p_tender_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'READINESS_MISSING: Readiness run (%) not found for this project/tender.', p_readiness_run_id;
    END IF;
    IF v_readiness.overall_state = 'NOT_READY' THEN
      RAISE EXCEPTION 'READINESS_BLOCKED: Cannot lock submission while readiness run is NOT_READY.';
    END IF;
    IF p_staging_id IS NOT NULL AND v_readiness.input_hash <> v_staging.readiness_input_hash THEN
      RAISE EXCEPTION 'STALE_READINESS: Readiness hash mismatch against staged estimate inputs.';
    END IF;
  END IF;

  WITH calc AS (
    SELECT
      b.id AS boq_item_id,
      b.item_no,
      b.description_ar,
      b.unit,
      COALESCE(b.quantity, 0) AS qty,
      COALESCE(b.is_included_elsewhere, false) AS is_inc,
      CASE
        WHEN COALESCE(b.is_included_elsewhere, false) THEN 0::numeric
        WHEN b.rate_source = 'analysis' THEN COALESCE(pa.pa_direct, 0)::numeric
        WHEN COALESCE(pa.pa_count, 0) > 0 THEN pa.pa_direct::numeric
        ELSE (COALESCE(b.material_cost, 0) + COALESCE(b.labor_cost, 0) + COALESCE(b.equipment_cost, 0) + COALESCE(b.subcontractor_cost, 0))::numeric
      END AS direct_unit,
      CASE
        WHEN COALESCE(b.is_included_elsewhere, false) THEN 0::numeric
        WHEN COALESCE(b.manual_unit_price, 0) > 0 THEN CEIL(b.manual_unit_price)::numeric
        ELSE CEIL(
          (
            CASE
              WHEN b.rate_source = 'analysis' THEN COALESCE(pa.pa_direct, 0)::numeric
              WHEN COALESCE(pa.pa_count, 0) > 0 THEN pa.pa_direct::numeric
              ELSE (COALESCE(b.material_cost, 0) + COALESCE(b.labor_cost, 0) + COALESCE(b.equipment_cost, 0) + COALESCE(b.subcontractor_cost, 0))::numeric
            END
          ) * (1 + (COALESCE(mk.indirect_pct, 0) + COALESCE(mk.overhead_pct, 0) + COALESCE(mk.risk_pct, 0) + COALESCE(mk.profit_pct, 0)) / 100.0)
        )::numeric
      END AS approved_rate
    FROM public.boq_items b
    LEFT JOIN (
      SELECT
        boq_item_id,
        COUNT(*) AS pa_count,
        SUM(
          CASE WHEN resource_type = 'material'
            THEN quantity * (1 + COALESCE(waste_pct, 0) / 100.0) * unit_price
            ELSE CASE WHEN COALESCE(productivity, 0) > 0 THEN unit_price / productivity ELSE quantity * unit_price END
          END
        ) AS pa_direct
      FROM public.price_analysis_items
      GROUP BY boq_item_id
    ) pa ON pa.boq_item_id = b.id
    LEFT JOIN public.price_analysis_markup mk ON mk.boq_item_id = b.id
    WHERE b.project_id = p_project_id
      AND COALESCE(b.is_group, false) = false
      AND (b.tender_id = p_tender_id OR (b.tender_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.boq_items x WHERE x.tender_id = p_tender_id AND x.project_id = p_project_id)))
  )
  SELECT
    COUNT(*),
    COALESCE(ROUND(SUM(qty * direct_unit), 2), 0),
    COALESCE(ROUND(SUM(qty * approved_rate), 2), 0),
    COUNT(*) FILTER (WHERE NOT is_inc AND approved_rate <= 0),
    COALESCE(jsonb_agg(jsonb_build_object(
      'boqItemId', boq_item_id,
      'itemNo', item_no,
      'descriptionAr', description_ar,
      'unit', unit,
      'quantity', qty,
      'directUnitCost', ROUND(direct_unit, 4),
      'approvedUnitRate', approved_rate,
      'lineDirectCost', ROUND(qty * direct_unit, 2),
      'lineSellingPrice', ROUND(qty * approved_rate, 2)
    )), '[]'::jsonb)
  INTO v_server_item_count, v_server_direct, v_server_selling, v_unpriced_count, v_server_items
  FROM calc;

  IF v_server_item_count > 0 AND v_unpriced_count > 0 THEN
    RAISE EXCEPTION 'READINESS_BLOCKED: Server found % unpriced BOQ items.', v_unpriced_count;
  END IF;

  v_final_vat := ROUND(v_server_selling * COALESCE(p_vat_rate, 15) / 100.0, 2);
  v_final_grand := ROUND(v_server_selling + v_final_vat, 2);

  SELECT COALESCE(MAX(version_no), 0) + 1
  INTO v_next_version
  FROM public.tender_submissions
  WHERE tender_id = p_tender_id;

  INSERT INTO public.tender_submissions (
    tender_id, project_id, estimate_version_id, estimate_version_no, staging_id,
    version_no, idempotency_key, request_hash, currency, pricing_policy,
    document_ref, storage_path, total_direct_cost, net_selling_price,
    vat_rate, vat_amount, grand_total_with_vat, items_snapshot, submitted_by,
    readiness_run_id, readiness_input_hash, export_sha256, export_reconciliation,
    holds_snapshot, qualifications, approved_by, has_verified_file_proof
  )
  VALUES (
    p_tender_id, p_project_id, p_estimate_version_id, COALESCE(v_est_ver.version_no, v_staging.estimate_version_no, 1), p_staging_id,
    v_next_version, p_idempotency_key, p_request_hash, COALESCE(p_currency, 'SAR'), COALESCE(p_pricing_policy, 'additive_v2'),
    v_resolved_doc_ref, v_resolved_path, v_server_direct, v_server_selling,
    ROUND(COALESCE(p_vat_rate, 15), 2), v_final_vat, v_final_grand,
    CASE WHEN v_server_item_count > 0 THEN v_server_items ELSE COALESCE(p_fallback_items_snapshot, '[]'::jsonb) END,
    v_uid, p_readiness_run_id, COALESCE(v_readiness.input_hash, v_staging.readiness_input_hash),
    v_resolved_sha, v_staging.reconciliation_report,
    COALESCE(p_holds_snapshot, '[]'::jsonb), COALESCE(p_qualifications, '[]'::jsonb), v_uid,
    (v_resolved_sha IS NOT NULL AND v_resolved_path IS NOT NULL)
  )
  RETURNING * INTO v_inserted;

  IF p_staging_id IS NOT NULL THEN
    UPDATE public.submission_stagings
    SET status = 'committed', updated_at = now()
    WHERE id = p_staging_id;
  END IF;

  IF p_estimate_version_id IS NOT NULL THEN
    UPDATE public.estimate_versions
    SET state = 'submitted',
        row_version = row_version + 1,
        approved_by = v_uid,
        last_readiness_hash = COALESCE(v_readiness.input_hash, last_readiness_hash),
        updated_at = now()
    WHERE id = p_estimate_version_id;
  END IF;

  UPDATE public.tenders
  SET
    status = 'submitted',
    submitted_at = v_inserted.submitted_at,
    submitted_amount = v_inserted.net_selling_price,
    updated_at = now()
  WHERE id = p_tender_id;

  INSERT INTO public.tender_transitions (tender_id, from_status, to_status, reason, changed_by)
  VALUES (
    p_tender_id,
    COALESCE(v_prev_status, 'review'),
    'submitted',
    'تقديم الإصدار #' || v_next_version || COALESCE(' (' || v_resolved_doc_ref || ')', ''),
    v_uid::text
  );

  INSERT INTO public.knowledge_audit_logs (workspace_id, actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    v_ws_id, v_uid, 'submission_locked', 'tender_submission', v_inserted.id::text,
    jsonb_build_object('tender_id', p_tender_id, 'version_no', v_next_version, 'staging_id', p_staging_id, 'export_sha256', v_resolved_sha)
  );

  RETURN v_inserted;
END;
$$;

-- 12.6 Update save_quote_with_triage_atomic to enforce company/workspace isolation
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
  v_ws_id uuid;
  v_company_id uuid;
  v_explicit_resource_company_id uuid;
  v_resolved_resource_company_id uuid;
  v_explicit_quote_company_id uuid;
  v_resolved_quote_company_id uuid;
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

  IF NOT public.can_access_project(v_uid, p_project_id, true) THEN
    RAISE EXCEPTION 'Forbidden project access';
  END IF;

  SELECT workspace_id, company_id
    INTO v_ws_id, v_company_id
    FROM public.projects
   WHERE id = p_project_id;

  v_explicit_resource_company_id := CASE
    WHEN p_resource IS NOT NULL THEN NULLIF(p_resource->>'company_id', '')::uuid
    ELSE NULL
  END;
  v_explicit_quote_company_id := NULLIF(p_quote->>'company_id', '')::uuid;

  IF p_resource IS NOT NULL AND NULLIF(trim(p_resource->>'name_ar'), '') IS NOT NULL THEN
    IF v_company_id IS NOT NULL AND v_explicit_resource_company_id IS NOT NULL AND v_explicit_resource_company_id <> v_company_id THEN
      RAISE EXCEPTION 'CROSS_COMPANY_VIOLATION: Resource company_id (%) does not match project company_id (%).', v_explicit_resource_company_id, v_company_id
        USING ERRCODE = '42501';
    END IF;
    v_resolved_resource_company_id := COALESCE(v_explicit_resource_company_id, v_company_id);
    IF v_resolved_resource_company_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.companies c
      WHERE c.id = v_resolved_resource_company_id
        AND c.workspace_id = v_ws_id
        AND public.can_access_company(v_uid, v_resolved_resource_company_id, true)
    ) THEN
      RAISE EXCEPTION 'CROSS_COMPANY_VIOLATION: Unauthorized or cross-workspace resource company_id (%).', v_resolved_resource_company_id
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_company_id IS NOT NULL AND v_explicit_quote_company_id IS NOT NULL AND v_explicit_quote_company_id <> v_company_id THEN
    RAISE EXCEPTION 'CROSS_COMPANY_VIOLATION: Quote company_id (%) does not match project company_id (%).', v_explicit_quote_company_id, v_company_id
      USING ERRCODE = '42501';
  END IF;
  v_resolved_quote_company_id := COALESCE(v_explicit_quote_company_id, v_company_id);
  IF v_resolved_quote_company_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.companies c
    WHERE c.id = v_resolved_quote_company_id
      AND c.workspace_id = v_ws_id
      AND public.can_access_company(v_uid, v_resolved_quote_company_id, true)
  ) THEN
    RAISE EXCEPTION 'CROSS_COMPANY_VIOLATION: Unauthorized or cross-workspace quote company_id (%).', v_resolved_quote_company_id
      USING ERRCODE = '42501';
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

  IF p_resource IS NOT NULL AND NULLIF(trim(p_resource->>'name_ar'), '') IS NOT NULL THEN
    v_resource_id := COALESCE(NULLIF(p_resource->>'id', '')::uuid, gen_random_uuid());
    INSERT INTO public.resources (
      id, user_id, workspace_id, company_id, project_id, type, division, code, name_ar, unit, unit_price
    ) VALUES (
      v_resource_id,
      v_uid,
      v_ws_id,
      v_resolved_resource_company_id,
      p_project_id,
      COALESCE(NULLIF(p_resource->>'type', ''), 'material')::public.resource_type,
      NULLIF(p_resource->>'division', ''),
      NULLIF(p_resource->>'code', ''),
      trim(p_resource->>'name_ar'),
      COALESCE(NULLIF(trim(p_resource->>'unit'), ''), 'وحدة'),
      (p_resource->>'unit_price')::numeric
    );
  END IF;

  v_quote_id := COALESCE(NULLIF(p_quote->>'id', '')::uuid, gen_random_uuid());

  INSERT INTO public.supplier_quotes (
    id, workspace_id, company_id, project_id, supplier_name, quote_no, city,
    quote_date, validity_date, status, vat_included, transport_included,
    delivery_terms, created_by, version_no, idempotency_key, source_sha256,
    triage_summary, request_payload_hash
  ) VALUES (
    v_quote_id,
    v_ws_id,
    v_resolved_quote_company_id,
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
      v_ws_id,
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

-- Grant execute permissions on new atomic RPCs
REVOKE ALL ON FUNCTION public.get_or_bootstrap_my_workspace() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_client_with_company_link_atomic(uuid, uuid, text, text, text, text, jsonb, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_legacy_project_atomic(uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_company_atomic(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_tender_version(uuid, uuid, text, text, uuid, uuid, uuid, integer, text, text, text, numeric, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_quote_with_triage_atomic(uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_or_bootstrap_my_workspace() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_client_with_company_link_atomic(uuid, uuid, text, text, text, text, jsonb, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.link_legacy_project_atomic(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.archive_company_atomic(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_tender_version(uuid, uuid, text, text, uuid, uuid, uuid, integer, text, text, text, numeric, jsonb, jsonb, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_quote_with_triage_atomic(uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) TO authenticated, service_role;
