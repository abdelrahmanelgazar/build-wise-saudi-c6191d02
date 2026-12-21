-- BOQ_REVISION_MANAGEMENT_AR V1.0 — Additive Revision Architecture Migration
-- Creates scopes, revisions, comparisons, match groups, append-only audit events,
-- and idempotency receipts with RLS and frozen-revision immutability triggers.

CREATE TABLE IF NOT EXISTS public.boq_revision_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid,
  owner_id uuid NOT NULL DEFAULT auth.uid(),
  project_id uuid NOT NULL,
  tender_id uuid,
  next_rev_no integer NOT NULL DEFAULT 0 CHECK (next_rev_no >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Separate partial unique indexes for baseline (tender_id IS NULL) vs tender scopes
CREATE UNIQUE INDEX IF NOT EXISTS uq_boq_rev_scope_baseline
  ON public.boq_revision_scopes (project_id)
  WHERE tender_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_boq_rev_scope_tender
  ON public.boq_revision_scopes (project_id, tender_id)
  WHERE tender_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.boq_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_id uuid NOT NULL REFERENCES public.boq_revision_scopes(id) ON DELETE RESTRICT,
  workspace_id uuid,
  owner_id uuid NOT NULL DEFAULT auth.uid(),
  project_id uuid NOT NULL,
  tender_id uuid,
  rev_no integer NOT NULL CHECK (rev_no >= 0),
  parent_revision_id uuid REFERENCES public.boq_revisions(id) ON DELETE RESTRICT,
  creation_mode text NOT NULL CHECK (creation_mode IN ('baseline', 'reprice_same', 'owner_modified', 'fresh_zero', 'from_scenario', 'restore')),
  reason text NOT NULL DEFAULT '',
  owner_ref text,
  owner_ref_date date,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'in_review', 'approved', 'submitted', 'archived')),
  row_version integer NOT NULL DEFAULT 1 CHECK (row_version >= 1),
  content_hash text NOT NULL DEFAULT '',
  calc_engine_version text NOT NULL DEFAULT 'v1',
  currency text NOT NULL DEFAULT 'SAR',
  vat_rate numeric(6,3) NOT NULL DEFAULT 15,
  rounding_policy text NOT NULL DEFAULT 'round_2',
  source_scenario_id uuid,
  owner_file_sha256 text,
  owner_file_name text,
  total_direct_cost numeric(18,2) NOT NULL DEFAULT 0,
  total_selling_price numeric(18,2) NOT NULL DEFAULT 0,
  total_vat numeric(18,2) NOT NULL DEFAULT 0,
  total_gross_price numeric(18,2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  frozen_at timestamptz,
  submitted_at timestamptz,
  CONSTRAINT uq_boq_revisions_scope_rev UNIQUE (scope_id, rev_no)
);

-- At most one active draft or in_review revision per scope in MVP launch policy
CREATE UNIQUE INDEX IF NOT EXISTS uq_boq_revisions_single_active
  ON public.boq_revisions (scope_id)
  WHERE state IN ('draft', 'in_review');

-- Additive nullable lineage & revision linkage on existing boq_items (non-breaking)
ALTER TABLE public.boq_items
  ADD COLUMN IF NOT EXISTS boq_revision_id uuid REFERENCES public.boq_revisions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS lineage_id uuid,
  ADD COLUMN IF NOT EXISTS source_item_id uuid;

CREATE INDEX IF NOT EXISTS idx_boq_items_revision_id
  ON public.boq_items (boq_revision_id)
  WHERE boq_revision_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.boq_revision_comparisons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_id uuid NOT NULL REFERENCES public.boq_revision_scopes(id) ON DELETE CASCADE,
  workspace_id uuid,
  owner_id uuid NOT NULL DEFAULT auth.uid(),
  base_revision_id uuid NOT NULL REFERENCES public.boq_revisions(id) ON DELETE RESTRICT,
  new_revision_id uuid NOT NULL REFERENCES public.boq_revisions(id) ON DELETE RESTRICT,
  base_content_hash text NOT NULL,
  new_content_hash text NOT NULL,
  matcher_version text NOT NULL DEFAULT 'v1',
  currency text NOT NULL DEFAULT 'SAR',
  status text NOT NULL DEFAULT 'computed' CHECK (status IN ('computed', 'reviewed', 'stale')),
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_boq_rev_cmp_distinct CHECK (base_revision_id <> new_revision_id)
);

CREATE TABLE IF NOT EXISTS public.boq_revision_match_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comparison_id uuid NOT NULL REFERENCES public.boq_revision_comparisons(id) ON DELETE CASCADE,
  group_type text NOT NULL CHECK (group_type IN ('one_to_one', 'one_to_many', 'many_to_one', 'added', 'deleted', 'ambiguous')),
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN (
    'pending', 'confirm_identity', 'transfer_full', 'transfer_selected',
    'transfer_analysis_only', 'reprice', 'split', 'merge', 'new_item', 'deleted', 'request_rfi'
  )),
  diff_tags text[] NOT NULL DEFAULT '{}',
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  variance_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision_reason text,
  decided_by uuid,
  decided_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.boq_revision_match_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.boq_revision_match_groups(id) ON DELETE CASCADE,
  comparison_id uuid NOT NULL REFERENCES public.boq_revision_comparisons(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('base', 'new')),
  boq_item_id uuid NOT NULL,
  allocation_pct numeric(7,4),
  UNIQUE (comparison_id, side, boq_item_id)
);

CREATE TABLE IF NOT EXISTS public.boq_revision_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES public.boq_revisions(id) ON DELETE RESTRICT,
  workspace_id uuid,
  actor_id uuid NOT NULL DEFAULT auth.uid(),
  event_type text NOT NULL,
  reason text,
  before_json jsonb,
  after_json jsonb,
  attachment_sha256 text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.boq_revision_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_id uuid NOT NULL REFERENCES public.boq_revision_scopes(id) ON DELETE CASCADE,
  operation_id text NOT NULL,
  request_hash text NOT NULL,
  result_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope_id, operation_id)
);

-- Immutability guard: prevent mutations of frozen revision content
CREATE OR REPLACE FUNCTION public.prevent_frozen_boq_revision_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.state IN ('approved', 'submitted', 'archived') THEN
    -- Allow state-only transition from approved -> submitted/archived
    IF TG_OP = 'UPDATE'
       AND OLD.state = 'approved'
       AND NEW.state IN ('submitted', 'archived')
       AND NEW.content_hash = OLD.content_hash
       AND NEW.total_selling_price = OLD.total_selling_price THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'FROZEN_REVISION_IMMUTABLE: cannot mutate % revision %', OLD.state, OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_frozen_boq_revision_mutation ON public.boq_revisions;
CREATE TRIGGER trg_prevent_frozen_boq_revision_mutation
  BEFORE UPDATE OR DELETE ON public.boq_revisions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_frozen_boq_revision_mutation();

-- Enable RLS across all revision tables
ALTER TABLE public.boq_revision_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boq_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boq_revision_comparisons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boq_revision_match_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boq_revision_match_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boq_revision_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boq_revision_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS boq_rev_scopes_owner ON public.boq_revision_scopes;
CREATE POLICY boq_rev_scopes_owner ON public.boq_revision_scopes
  FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS boq_revs_owner ON public.boq_revisions;
CREATE POLICY boq_revs_owner ON public.boq_revisions
  FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS boq_rev_cmp_owner ON public.boq_revision_comparisons;
CREATE POLICY boq_rev_cmp_owner ON public.boq_revision_comparisons
  FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS boq_rev_groups_owner ON public.boq_revision_match_groups;
CREATE POLICY boq_rev_groups_owner ON public.boq_revision_match_groups
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_comparisons c
      WHERE c.id = comparison_id AND c.owner_id = auth.uid()
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_comparisons c
      WHERE c.id = comparison_id AND c.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS boq_rev_members_owner ON public.boq_revision_match_members;
CREATE POLICY boq_rev_members_owner ON public.boq_revision_match_members
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_comparisons c
      WHERE c.id = comparison_id AND c.owner_id = auth.uid()
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_comparisons c
      WHERE c.id = comparison_id AND c.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS boq_rev_events_owner ON public.boq_revision_events;
CREATE POLICY boq_rev_events_owner ON public.boq_revision_events
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.boq_revisions r
      WHERE r.id = revision_id AND r.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS boq_rev_events_insert ON public.boq_revision_events;
CREATE POLICY boq_rev_events_insert ON public.boq_revision_events
  FOR INSERT WITH CHECK (actor_id = auth.uid());

DROP POLICY IF EXISTS boq_rev_receipts_owner ON public.boq_revision_receipts;
CREATE POLICY boq_rev_receipts_owner ON public.boq_revision_receipts
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id AND s.owner_id = auth.uid()
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.boq_revision_scopes s
      WHERE s.id = scope_id AND s.owner_id = auth.uid()
    )
  );
